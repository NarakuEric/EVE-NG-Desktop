/**
 * 外壳桥接层：与 EVE-NG Desktop 渲染进程通过 postMessage 通信。
 * 不改动 app.js 的解析/渲染逻辑，只在其上层做：
 * - 接收外壳合成的 UNL XML 并调用内核的 load(file)
 * - 等待内核绘制完成（监听 #status 文本），再给节点盒子补上 nodeId / 网络 id / 状态徽标 / 选中态
 * - 逻辑视图下接管节点与可见网络的拖拽（pointer 事件 + 手动更新定位 + repaint），把新坐标回传外壳持久化
 * - 转发节点点击、双击、加载结果
 */
(function () {
  var loadToken = 0
  var queue = Promise.resolve()
  var statuses = {}
  var selectedId = null
  var labelsVisible = true
  var layoutEdit = false
  var dragging = null
  var lastDragEnd = 0
  var repaintPending = false

  function send(message) {
    message.source = 'eve-topology'
    try {
      window.parent.postMessage(message, '*')
    } catch (err) {
      /* 忽略跨域发送失败 */
    }
  }

  function statusElement() {
    return document.getElementById('status')
  }

  function waitForStatus(timeoutMs) {
    return new Promise(function (resolve, reject) {
      var el = statusElement()
      if (!el) {
        reject(new Error('渲染内核缺少状态节点'))
        return
      }
      var finished = false
      function cleanup() {
        observer.disconnect()
        clearTimeout(timer)
      }
      function check() {
        if (finished) return
        var text = el.textContent || ''
        if (text.indexOf('已载入') === 0) {
          finished = true
          cleanup()
          resolve(text)
        } else if (text.indexOf('导入失败') === 0) {
          finished = true
          cleanup()
          reject(new Error(text.replace('导入失败：', '')))
        }
      }
      var observer = new MutationObserver(check)
      observer.observe(el, { childList: true, characterData: true, subtree: true })
      var timer = setTimeout(function () {
        if (finished) return
        finished = true
        cleanup()
        reject(new Error('拓扑渲染超时'))
      }, timeoutMs || 15000)
      check()
    })
  }

  function nodeBoxes() {
    var world = document.getElementById('world')
    if (!world) return []
    return Array.prototype.slice.call(world.querySelectorAll('.topology-node:not(.topology-network)'))
  }

  function hubBoxes() {
    var world = document.getElementById('world')
    if (!world) return []
    return Array.prototype.slice.call(world.querySelectorAll('.topology-node.topology-network'))
  }

  /** 与 app.js 的 connectionGraph 相同顺序推导出网络节点 DOM 对应的网络 id */
  function hubNetworkIds() {
    var list = typeof nodes !== 'undefined' ? nodes : []
    var netsList = typeof nets !== 'undefined' ? nets : []
    var groups = new Map()
    var hubs = []
    for (var i = 0; i < list.length; i++) {
      var ports = list[i].ports || []
      for (var j = 0; j < ports.length; j++) {
        var p = ports[j]
        if (p.network_id && p.network_id !== '0') {
          if (!groups.has(p.network_id)) groups.set(p.network_id, [])
          groups.get(p.network_id).push({ n: list[i], p: p })
        }
      }
    }
    groups.forEach(function (ends, id) {
      var net = null
      for (var k = 0; k < netsList.length; k++) {
        if (netsList[k].id === id) {
          net = netsList[k]
          break
        }
      }
      if (!net) net = { id: id, name: 'Net ' + id }
      if (ends.length === 2 && net.visibility !== '1') return
      hubs.push(net)
    })
    for (var m = 0; m < netsList.length; m++) {
      var net2 = netsList[m]
      if (net2.visibility === '1' && !groups.has(net2.id)) hubs.push(net2)
    }
    return hubs.map(function (item) {
      return item ? item.id : null
    })
  }

  function statusLabel(status) {
    if (status === 2) return '运行中'
    if (status === 1) return '启动中'
    if (status === 3) return '异常'
    return '已停止'
  }

  function applyStatuses() {
    nodeBoxes().forEach(function (box) {
      var id = box.getAttribute('data-node-id')
      if (!id) return
      var has = Object.prototype.hasOwnProperty.call(statuses, id)
      ;['st-0', 'st-1', 'st-2', 'st-3'].forEach(function (cls) {
        box.classList.remove(cls)
      })
      if (!has) {
        box.classList.remove('has-status')
        return
      }
      var code = Number(statuses[id])
      box.classList.add('has-status', 'st-' + code)
      box.setAttribute('title', (box.getAttribute('aria-label') || '') + ' · ' + statusLabel(code))
    })
  }

  function applySelection() {
    var boxes = document.querySelectorAll('#world .topology-node.selected')
    Array.prototype.forEach.call(boxes, function (box) {
      box.classList.remove('selected')
    })
    if (selectedId === null || selectedId === undefined || selectedId === '') return
    var target = document.querySelector('#world .topology-node[data-node-id="' + selectedId + '"]')
    if (target) target.classList.add('selected')
  }

  function applyLabels() {
    var world = document.getElementById('world')
    if (!world) return
    world.classList.toggle('no-labels', !labelsVisible)
  }

  function interfaceLabelClass(text) {
    var value = String(text || '').trim()
    if (!value) return ''
    if (/^pos\s*\d/i.test(value)) return 'iface-pos'
    if (/^(?:serial|se|s)\s*\d/i.test(value)) return 'iface-serial'
    return ''
  }

  /** 接口标签配色：Serial 与 POS 接口使用不同颜色，其余保持链路原色 */
  function applyInterfaceColors() {
    var labels = document.querySelectorAll('#world .eve-interface')
    Array.prototype.forEach.call(labels, function (label) {
      label.classList.remove('iface-serial', 'iface-pos')
      var cls = interfaceLabelClass(label.textContent)
      if (cls) label.classList.add(cls)
    })
  }

  function decorate() {
    var list = typeof nodes !== 'undefined' ? nodes : []
    nodeBoxes().forEach(function (box, index) {
      var node = list[index]
      if (node && node.id !== undefined) box.setAttribute('data-node-id', String(node.id))
    })
    var ids = hubNetworkIds()
    hubBoxes().forEach(function (box, index) {
      if (ids[index] !== undefined && ids[index] !== null) {
        box.setAttribute('data-net-id', String(ids[index]))
      }
    })
    applyStatuses()
    applySelection()
    applyLabels()
    applyInterfaceColors()
    try {
      if (typeof fit === 'function') fit()
    } catch (err) {
      /* 空画布无需适应 */
    }
  }

  /** 拖动或画布重绘后，把流光/无线覆盖层对齐到连接器与节点的新坐标（不重建 SVG，保留光点动画连续性） */
  function syncOverlayGeometry() {
    var world = document.getElementById('world')
    if (!world) return
    var connectors = Array.prototype.slice.call(world.querySelectorAll('svg.jtk-connector'))

    var trafficSvg = document.getElementById('traffic-overlay')
    if (trafficSvg) {
      var groups = trafficSvg.querySelectorAll('g[data-edge-index]')
      for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi]
        var conn = connectors[Number(g.getAttribute('data-edge-index'))]
        if (!conn) continue
        var connPath = conn.querySelector('path')
        var line = g.querySelector('path.tf-line')
        if (connPath && line) {
          var d = connPath.getAttribute('d')
          if (d) line.setAttribute('d', d)
        }
        var offX = parseFloat(conn.style.left) || 0
        var offY = parseFloat(conn.style.top) || 0
        g.setAttribute('transform', 'translate(' + offX + ',' + offY + ')')
      }
    }

    var wirelessSvg = document.getElementById('wireless-overlay')
    if (wirelessSvg) {
      var circles = wirelessSvg.querySelectorAll('circle[data-ap-id]')
      for (var ci = 0; ci < circles.length; ci++) {
        var apBox = world.querySelector('.topology-node[data-node-id="' + circles[ci].getAttribute('data-ap-id') + '"]')
        if (!apBox) continue
        circles[ci].setAttribute('cx', String((parseFloat(apBox.style.left) || 0) + 32))
        circles[ci].setAttribute('cy', String((parseFloat(apBox.style.top) || 0) + 32))
      }
      var badges = wirelessSvg.querySelectorAll('[data-sta-id]')
      for (var bi = 0; bi < badges.length; bi++) {
        var staBox = world.querySelector('.topology-node[data-node-id="' + badges[bi].getAttribute('data-sta-id') + '"]')
        if (!staBox) continue
        var left = parseFloat(staBox.style.left) || 0
        var top = parseFloat(staBox.style.top) || 0
        if (badges[bi].tagName.toLowerCase() === 'rect') {
          badges[bi].setAttribute('x', String(left + 8))
          badges[bi].setAttribute('y', String(top + 74))
        } else {
          badges[bi].setAttribute('x', String(left + 14))
          badges[bi].setAttribute('y', String(top + 86))
        }
      }
    }
  }

  function repaintNow() {
    if (repaintPending) return
    repaintPending = true
    requestAnimationFrame(function () {
      repaintPending = false
      try {
        if (instance && typeof instance.repaintEverything === 'function') instance.repaintEverything()
        syncOverlayGeometry()
      } catch (err) {
        /* 忽略重绘异常 */
      }
    })
  }

  function dragHit(event) {
    if (!layoutEdit) return null
    var target = event.target
    var box = target && target.closest ? target.closest('.topology-node') : null
    if (!box) return null
    var nodeId = box.getAttribute('data-node-id')
    var netId = box.getAttribute('data-net-id')
    if (nodeId) return { box: box, kind: 'node', id: Number(nodeId) }
    if (netId) return { box: box, kind: 'network', id: Number(netId) }
    return null
  }

  function endDrag(event) {
    if (!dragging) return
    if (event && event.type === 'pointerup' && dragging.pointerId !== event.pointerId) return
    var d = dragging
    dragging = null
    d.box.classList.remove('dragging')
    if (!d.moved) return
    lastDragEnd = Date.now()
    send({
      type: d.kind === 'node' ? 'node-moved' : 'network-moved',
      id: d.id,
      left: d.left,
      top: d.top
    })
  }

  function installDrag() {
    document.addEventListener(
      'pointerdown',
      function (event) {
        if (!layoutEdit || event.button !== 0) return
        var hit = dragHit(event)
        if (!hit) return
        // 不立刻 preventDefault：保留节点的 click / dblclick 语义；
        // 拖动超过阈值后才更新位置，拖动结束的 click 由 lastDragEnd 抑制。
        var box = hit.box
        var left = parseFloat(box.style.left)
        var top = parseFloat(box.style.top)
        dragging = {
          box: box,
          kind: hit.kind,
          id: hit.id,
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          origLeft: Number.isFinite(left) ? left : 0,
          origTop: Number.isFinite(top) ? top : 0,
          left: Number.isFinite(left) ? left : 0,
          top: Number.isFinite(top) ? top : 0,
          moved: false
        }
        box.classList.add('dragging')
      },
      true
    )
    window.addEventListener(
      'pointermove',
      function (event) {
        if (!dragging) return
        var zoom = typeof scale === 'number' && scale > 0 ? scale : 1
        var dx = (event.clientX - dragging.startX) / zoom
        var dy = (event.clientY - dragging.startY) / zoom
        if (!dragging.moved && Math.abs(event.clientX - dragging.startX) + Math.abs(event.clientY - dragging.startY) < 3) {
          return
        }
        dragging.moved = true
        dragging.left = Math.round(dragging.origLeft + dx)
        dragging.top = Math.round(dragging.origTop + dy)
        dragging.box.style.left = dragging.left + 'px'
        dragging.box.style.top = dragging.top + 'px'
        repaintNow()
      },
      true
    )
    window.addEventListener('pointerup', endDrag, true)
    window.addEventListener('pointercancel', endDrag, true)
  }

  function applyTheme(data) {
    var root = document.documentElement
    var bg = data.bg || '#f7f9fc'
    var dot = data.dot || '#d9e0ec'
    var dark = Boolean(data.dark)
    root.style.setProperty('--k-bg', bg)
    root.style.setProperty('--k-dot', dot)
    // 画布底色/文字颜色随外壳主题变化（链路与图标本身保持原色）
    root.style.setProperty('--k-label', dark ? data.text || '#e7eefb' : '#18354a')
    root.style.setProperty('--k-port', dark ? data.text2 || '#a9bad2' : '#4b687d')
    document.body.classList.toggle('k-dark', dark)
  }

  function setLayoutEdit(enabled) {
    layoutEdit = Boolean(enabled)
    document.body.classList.toggle('layout-editing', layoutEdit)
    document.body.classList.toggle('layout-locked', !layoutEdit)
    if (!layoutEdit && dragging) {
      dragging.box.classList.remove('dragging')
      dragging = null
    }
  }

  function doLoad(xml) {
    var token = ++loadToken
    return new Promise(function (resolve) {
      var statusEl = statusElement()
      if (typeof load !== 'function' || !statusEl) {
        send({ type: 'error', message: '渲染内核未就绪' })
        resolve()
        return
      }
      statusEl.textContent = '正在准备…'
      var prevOverlay = document.getElementById('traffic-overlay')
      if (prevOverlay) prevOverlay.remove()
      var prevWireless = document.getElementById('wireless-overlay')
      if (prevWireless) prevWireless.remove()
      waitForStatus(15000)
        .then(function () {
          if (token !== loadToken) return
          decorate()
          var list = typeof nodes !== 'undefined' ? nodes : []
          send({
            type: 'loaded',
            nodes: list.length,
            name: (document.getElementById('title') || {}).textContent || ''
          })
        })
        .catch(function (err) {
          if (token !== loadToken) return
          send({ type: 'error', message: (err && err.message) || '拓扑加载失败' })
        })
        .then(function () {
          resolve()
        })
      try {
        load(new File([String(xml || '')], 'lab.unl', { type: 'text/xml' }))
      } catch (err) {
        if (token !== loadToken) return
        send({ type: 'error', message: (err && err.message) || '拓扑加载失败' })
        resolve()
      }
    })
  }

  function enqueue(xml) {
    queue = queue.then(
      function () {
        return doLoad(xml)
      },
      function () {
        return doLoad(xml)
      }
    )
    return queue
  }

  var SVG_NS = 'http://www.w3.org/2000/svg'

  /** 按 EVE 流量洞察命中在原生线缆上叠加带方向的流光与移动光点 */
  function applyTraffic(data) {
    var world = document.getElementById('world')
    if (!world) return
    var old = document.getElementById('traffic-overlay')
    if (old) old.remove()
    var flows = data.enabled && Array.isArray(data.flows) ? data.flows : []
    if (!flows.length || typeof connectionGraph !== 'function') return
    var edges = connectionGraph(
      typeof nodes !== 'undefined' ? nodes : [],
      typeof nets !== 'undefined' ? nets : []
    ).edges
    var connectors = Array.prototype.slice.call(world.querySelectorAll('svg.jtk-connector'))
    var svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('id', 'traffic-overlay')
    var drawn = 0

    for (var fi = 0; fi < flows.length; fi++) {
      var flow = flows[fi]
      var color = /^#[0-9a-f]{3,8}$/i.test(flow.color || '') ? flow.color : '#38bdf8'
      var ingressId = Number(flow.ingressNodeId)
      var ingressIface = String(flow.ingressIface || flow.ingressLabel || '')
      var egressId = Number(flow.egressNodeId)
      var egressIface = String(flow.egressIface || flow.egressLabel || '')
      var reverse = false
      var edgeIndex = -1

      for (var ei = 0; ei < edges.length; ei++) {
        var edge = edges[ei]
        var aId = Number(edge.a && edge.a.id)
        var bId = Number(edge.b && edge.b.id)
        var aName = String((edge.pa && edge.pa.name) || '')
        var bName = String((edge.pb && edge.pb.name) || '')
        var hitA = aId === ingressId && (!ingressIface || aName === ingressIface)
        var hitB = bId === ingressId && (!ingressIface || bName === ingressIface)
        if (!hitA && !hitB) continue
        if (egressId > 0) {
          var outA = aId === egressId && (!egressIface || aName === egressIface)
          var outB = bId === egressId && (!egressIface || bName === egressIface)
          if (!outA && !outB) continue
        }
        edgeIndex = ei
        reverse = hitA
        break
      }
      if (edgeIndex < 0 || !connectors[edgeIndex]) continue
      var srcPath = connectors[edgeIndex].querySelector('path')
      if (!srcPath) continue
      var d = srcPath.getAttribute('d')
      if (!d) continue

      // jsPlumb 连接器 path 的 d 坐标相对于连接器的 SVG 原点，必须平移到世界坐标
      var conn = connectors[edgeIndex]
      var g = document.createElementNS(SVG_NS, 'g')
      g.setAttribute('data-edge-index', String(edgeIndex))
      var offX = parseFloat(conn.style.left) || 0
      var offY = parseFloat(conn.style.top) || 0
      g.setAttribute('transform', 'translate(' + offX + ',' + offY + ')')
      svg.appendChild(g)

      var line = document.createElementNS(SVG_NS, 'path')
      line.setAttribute('d', d)
      line.setAttribute('class', 'tf-line' + (egressId > 0 ? (reverse ? ' rev' : '') : ' undir'))
      line.setAttribute('stroke', color)
      line.setAttribute('style', 'color:' + color)
      g.appendChild(line)

      if (egressId > 0) {
        var pid = 'tf-path-' + fi
        line.setAttribute('id', pid)
        for (var dIdx = 0; dIdx < 2; dIdx++) {
          var dot = document.createElementNS(SVG_NS, 'circle')
          dot.setAttribute('r', '3.6')
          dot.setAttribute('fill', color)
          dot.setAttribute('class', 'tf-dot')
          dot.setAttribute('style', 'color:' + color)
          var motion = document.createElementNS(SVG_NS, 'animateMotion')
          motion.setAttribute('dur', '1.6s')
          motion.setAttribute('begin', dIdx ? '-0.8s' : '0s')
          motion.setAttribute('repeatCount', 'indefinite')
          motion.setAttribute('calcMode', 'linear')
          if (reverse) {
            motion.setAttribute('keyPoints', '1;0')
            motion.setAttribute('keyTimes', '0;1')
          }
          var mpath = document.createElementNS(SVG_NS, 'mpath')
          mpath.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#' + pid)
          mpath.setAttribute('href', '#' + pid)
          motion.appendChild(mpath)
          dot.appendChild(motion)
          g.appendChild(dot)
        }
      }
      drawn++
    }

    if (drawn) world.appendChild(svg)
  }

  /** 在画布上叠加 AP 覆盖环与终端信号徽标（只读，不改动 EVE 实验） */
  function applyWireless(data) {
    var world = document.getElementById('world')
    if (!world) return
    var old = document.getElementById('wireless-overlay')
    if (old) old.remove()
    if (!data.enabled) return
    var coverages = Array.isArray(data.coverages) ? data.coverages : []
    var signals = Array.isArray(data.signals) ? data.signals : []
    if (!coverages.length && !signals.length) return
    var svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('id', 'wireless-overlay')

    for (var ci = 0; ci < coverages.length; ci++) {
      var c = coverages[ci]
      var rings = [
        ['wl-outer', Number(c.outer) || 0],
        ['wl-mid', Number(c.mid) || 0],
        ['wl-core', Number(c.core) || 0]
      ]
      for (var ri = 0; ri < rings.length; ri++) {
        var circle = document.createElementNS(SVG_NS, 'circle')
        circle.setAttribute('cx', String(c.x))
        circle.setAttribute('cy', String(c.y))
        circle.setAttribute('r', String(rings[ri][1]))
        circle.setAttribute('class', 'wl-ring ' + rings[ri][0])
        circle.setAttribute('data-ap-id', String(c.apId))
        svg.appendChild(circle)
      }
    }

    for (var si = 0; si < signals.length; si++) {
      var s = signals[si]
      var box = world.querySelector('.topology-node[data-node-id="' + s.staId + '"]')
      if (!box) continue
      var left = parseFloat(box.style.left) || 0
      var top = parseFloat(box.style.top) || 0
      var text = s.rssi + ' dBm · ' + s.zone.toUpperCase()
      var rect = document.createElementNS(SVG_NS, 'rect')
      rect.setAttribute('x', String(left + 8))
      rect.setAttribute('y', String(top + 74))
      rect.setAttribute('width', String(Math.max(76, text.length * 6.4 + 12)))
      rect.setAttribute('height', '17')
      rect.setAttribute('rx', '5')
      rect.setAttribute('class', 'wl-pill')
      rect.setAttribute('data-sta-id', String(s.staId))
      var label = document.createElementNS(SVG_NS, 'text')
      label.setAttribute('x', String(left + 14))
      label.setAttribute('y', String(top + 86))
      label.setAttribute('class', 'wl-badge')
      label.setAttribute('data-sta-id', String(s.staId))
      label.textContent = text
      svg.appendChild(rect)
      svg.appendChild(label)
    }
    world.appendChild(svg)
  }

  window.addEventListener('message', function (event) {
    var data = event.data
    if (!data || data.source !== 'eve-shell' || typeof data.type !== 'string') return
    if (data.type === 'load') {
      statuses = {}
      selectedId = null
      if (data.statuses && typeof data.statuses === 'object') statuses = data.statuses
      enqueue(data.xml)
    } else if (data.type === 'statuses') {
      statuses = data.statuses && typeof data.statuses === 'object' ? data.statuses : {}
      applyStatuses()
    } else if (data.type === 'select') {
      selectedId = data.id === undefined ? null : data.id
      applySelection()
    } else if (data.type === 'fit') {
      try {
        if (typeof fit === 'function') fit()
        syncOverlayGeometry()
      } catch (err) {
        /* 忽略 */
      }
    } else if (data.type === 'labels') {
      labelsVisible = Boolean(data.visible)
      applyLabels()
      var toggle = document.getElementById('labels')
      if (toggle) toggle.checked = labelsVisible
    } else if (data.type === 'layout-edit') {
      setLayoutEdit(data.enabled)
    } else if (data.type === 'theme') {
      applyTheme(data)
    } else if (data.type === 'traffic') {
      applyTraffic(data)
    } else if (data.type === 'wireless') {
      applyWireless(data)
    }
  })

  installDrag()

  document.addEventListener('DOMContentLoaded', function () {
    var world = document.getElementById('world')
    if (!world) return
    var stage = document.getElementById('stage')
    if (stage) {
      stage.addEventListener('click', function (event) {
        if (Date.now() - lastDragEnd < 300) return
        var target = event.target
        if (target && target.closest && target.closest('.topology-node')) return
        send({ type: 'canvas-blank' })
      })
    }
    world.addEventListener('click', function (event) {
      if (Date.now() - lastDragEnd < 300) return
      var target = event.target
      var box = target && target.closest ? target.closest('.topology-node') : null
      if (!box) return
      var id = box.getAttribute('data-node-id')
      if (!id) return
      send({ type: 'node-click', id: Number(id), name: box.getAttribute('aria-label') || '' })
    })
    world.addEventListener('dblclick', function (event) {
      if (Date.now() - lastDragEnd < 300) return
      var target = event.target
      var box = target && target.closest ? target.closest('.topology-node') : null
      if (!box) return
      var id = box.getAttribute('data-node-id')
      if (!id) return
      send({ type: 'node-dblclick', id: Number(id), name: box.getAttribute('aria-label') || '' })
    })
    world.addEventListener('contextmenu', function (event) {
      var target = event.target
      var box = target && target.closest ? target.closest('.topology-node') : null
      if (!box) return
      var id = box.getAttribute('data-node-id')
      if (!id) return
      event.preventDefault()
      send({
        type: 'node-contextmenu',
        id: Number(id),
        name: box.getAttribute('aria-label') || '',
        x: event.clientX,
        y: event.clientY
      })
    })
  })

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      send({ type: 'ready' })
    })
  } else {
    send({ type: 'ready' })
  }
})()
