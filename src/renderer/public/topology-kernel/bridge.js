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
        var guide = g.querySelector('path.tf-guide')
        if (connPath && guide) {
          var d = connPath.getAttribute('d')
          if (d) {
            guide.setAttribute('d', d)
            var trackD = buildTrackD(
              guide,
              g.getAttribute('data-reverse') === '1',
              parseFloat(g.getAttribute('data-lane')) || 0
            )
            if (trackD) {
              var track = g.querySelector('path.tf-track')
              if (track) track.setAttribute('d', trackD)
              var lanes = g.querySelectorAll('path.tf-halo, path.tf-dash')
              for (var li = 0; li < lanes.length; li++) lanes[li].setAttribute('d', trackD)
            }
          }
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
  var XLink_NS = 'http://www.w3.org/1999/xlink'
  var FLOW_STYLES = ['meteor', 'packet', 'arrow', 'dash']

  function svgEl(tag) {
    return document.createElementNS(SVG_NS, tag)
  }

  function flowColorOf(value) {
    return /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : '#38bdf8'
  }

  /**
   * 把连接器路径采样为折线轨迹：
   * - reverse：按反向行进重新排列采样点（供 animateMotion 沿轨迹正向运动即可反向流动）；
   * - lane：沿路径法线平移的车道偏移（像素），让同一条链路上的去程 / 回程分居两侧不重叠。
   */
  function buildTrackD(pathEl, reverse, lane) {
    var total = 0
    try {
      total = pathEl.getTotalLength()
    } catch (err) {
      return ''
    }
    if (!(total > 0)) return ''
    var count = Math.max(8, Math.min(64, Math.round(total / 16)))
    var raw = []
    for (var i = 0; i <= count; i++) {
      try {
        var pt = pathEl.getPointAtLength((total * i) / count)
        raw.push({ x: pt.x, y: pt.y })
      } catch (err) {
        return ''
      }
    }
    var points = []
    for (var k = 0; k <= count; k++) {
      var prev = raw[Math.max(0, k - 1)]
      var next = raw[Math.min(count, k + 1)]
      var tx = next.x - prev.x
      var ty = next.y - prev.y
      var len = Math.hypot(tx, ty) || 1
      var nx = -ty / len
      var ny = tx / len
      points.push({ x: raw[k].x + nx * lane, y: raw[k].y + ny * lane })
    }
    if (reverse) points.reverse()
    var parts = []
    for (var j = 0; j < points.length; j++) {
      parts.push((j ? 'L' : 'M') + points[j].x.toFixed(2) + ' ' + points[j].y.toFixed(2))
    }
    return parts.join(' ')
  }

  var trafficState = { seen: {}, laneNext: {} }
  var PULSE_GAP = { meteor: 0.16, arrow: 0.12, packet: 0.22, dash: 0.16 }

  /** 给运动元素挂上一次性沿轨迹动画（不循环）：begin 为相对当前时刻的延迟秒数 */
  function addMotion(el, trackId, dur, begin) {
    var motion = svgEl('animateMotion')
    motion.setAttribute('dur', dur + 's')
    motion.setAttribute('begin', 'indefinite')
    motion.setAttribute('data-begin', begin.toFixed(3) + 's')
    motion.setAttribute('repeatCount', '1')
    motion.setAttribute('fill', 'freeze')
    motion.setAttribute('rotate', 'auto')
    motion.setAttribute('calcMode', 'linear')
    var mpath = svgEl('mpath')
    mpath.setAttributeNS(XLink_NS, 'xlink:href', '#' + trackId)
    mpath.setAttribute('href', '#' + trackId)
    motion.appendChild(mpath)
    el.appendChild(motion)
    return motion
  }

  /** 淡入淡出：动画开始前透明，飞越途中可见，抵达终点后淡出（保证每个报文只出现一次） */
  function addFade(el, dur, begin) {
    var fade = svgEl('animate')
    fade.setAttribute('attributeName', 'opacity')
    fade.setAttribute('values', '0;1;1;0')
    fade.setAttribute('keyTimes', '0;0.06;0.88;1')
    fade.setAttribute('dur', dur + 's')
    fade.setAttribute('begin', 'indefinite')
    fade.setAttribute('data-begin', begin.toFixed(3) + 's')
    fade.setAttribute('fill', 'freeze')
    el.appendChild(fade)
  }

  /** 多层次拖尾：由内到外逐层变长、变淡，代替渐变实现流星尾迹 */
  function addCometTail(node, color, phase) {
    var layers =
      phase === 'reply'
        ? [[-30, 3.1, 0.2], [-21, 3.5, 0.4], [-11, 3.8, 0.68]]
        : [[-46, 4.5, 0.16], [-33, 5.1, 0.32], [-19, 5.6, 0.56], [-8, 6, 0.85]]
    for (var i = 0; i < layers.length; i++) {
      var len = layers[i][0]
      var halfW = layers[i][1]
      var tail = svgEl('path')
      tail.setAttribute(
        'd',
        'M 2 -' + halfW + ' Q ' + len / 2 + ' -' + (halfW * 0.72) + ' ' + len + ' 0 Q ' + len / 2 + ' ' + (halfW * 0.72) + ' 2 ' + halfW + ' Z'
      )
      tail.setAttribute('fill', color)
      tail.setAttribute('opacity', String(layers[i][2]))
      tail.setAttribute('class', 'tf-comet-tail')
      node.appendChild(tail)
    }
  }

  /** 单个报文的动画元素：流星 / 箭头 / 虚线 / 数据包信封 */
  function createPulseShape(style, color, phase) {
    if (style === 'meteor') {
      var comet = svgEl('g')
      comet.setAttribute('class', 'tf-flow tf-meteor tf-' + phase + ' tf-pulse')
      addCometTail(comet, color, phase)
      var head = svgEl('circle')
      head.setAttribute('r', phase === 'reply' ? '4.3' : '5.2')
      head.setAttribute('class', 'tf-dot tf-comet-head tf-' + phase + '-head')
      if (phase === 'reply') head.setAttribute('stroke', color)
      else head.setAttribute('fill', color)
      comet.appendChild(head)
      return comet
    }
    if (style === 'arrow') {
      var chevron = svgEl('path')
      chevron.setAttribute('class', 'tf-flow tf-chevron tf-' + phase + ' tf-pulse')
      chevron.setAttribute(
        'd',
        phase === 'reply' ? 'M -4.5 -5.5 L 3 -0 L -4.5 5.5' : 'M -3.5 -6 L 4 0 L -3.5 6 L -0.5 0 Z'
      )
      chevron.setAttribute('stroke', color)
      if (phase === 'reply') chevron.setAttribute('fill', 'none')
      else chevron.setAttribute('fill', color)
      return chevron
    }
    if (style === 'dash') {
      var seg = svgEl('path')
      seg.setAttribute('class', 'tf-flow tf-dash-seg tf-' + phase + ' tf-pulse')
      seg.setAttribute('d', 'M -12 0 H 12')
      seg.setAttribute('fill', 'none')
      seg.setAttribute('stroke', color)
      seg.setAttribute('stroke-width', '2.6')
      seg.setAttribute('stroke-linecap', 'round')
      seg.setAttribute('stroke-dasharray', '6 5')
      return seg
    }
    var wrap = svgEl('g')
    wrap.setAttribute('class', 'tf-flow tf-packet tf-' + phase + ' tf-pulse')
    var body = svgEl('rect')
    body.setAttribute('x', '-12')
    body.setAttribute('y', '-8')
    body.setAttribute('width', '24')
    body.setAttribute('height', '16')
    body.setAttribute('rx', '3.6')
    body.setAttribute('stroke', color)
    body.setAttribute('stroke-width', '1.6')
    body.setAttribute('fill', phase === 'reply' ? '#ffffff' : color)
    body.setAttribute('class', 'tf-packet-body')
    wrap.appendChild(body)
    var flap = svgEl('path')
    flap.setAttribute('d', 'M -9 -5.4 L 0 1.8 L 9 -5.4')
    flap.setAttribute('fill', 'none')
    flap.setAttribute('stroke', phase === 'reply' ? color : '#ffffff')
    flap.setAttribute('stroke-width', '1.6')
    flap.setAttribute('stroke-linecap', 'round')
    flap.setAttribute('stroke-linejoin', 'round')
    flap.setAttribute('class', 'tf-packet-flap')
    wrap.appendChild(flap)
    return wrap
  }

  /** 单次穿越链路的时长：放慢一些便于数清报文个数 */
  function pulseDuration(style, len) {
    if (style === 'meteor') return Math.max(1.8, Math.min(4.2, len / 90))
    if (style === 'arrow') return Math.max(1.5, Math.min(3.6, len / 100))
    if (style === 'packet') return Math.max(2.4, Math.min(5.2, len / 65))
    return Math.max(2.0, Math.min(4.2, len / 85))
  }

  /**
   * 按真实报文绘制线缆流动画：pulses 中每一项代表一个真实报文，只播放一次，不循环。
   * - 每个流向一条车道，去程 / 回程分居两侧且使用不同颜色；
   * - 同车道连续到达的报文自动错开起步，便于数清个数；
   * - 动画样式由 data.style 指定：meteor / packet / arrow / dash。
   */
  function applyTraffic(data) {
    var world = document.getElementById('world')
    if (!world) return
    var svg = document.getElementById('traffic-overlay')
    if (!data || !data.enabled) {
      if (svg) svg.remove()
      trafficState = { seen: {}, laneNext: {} }
      return
    }
    var pulses = Array.isArray(data.pulses) ? data.pulses : []
    var style = FLOW_STYLES.indexOf(data.style) >= 0 ? data.style : 'meteor'
    if (!svg) {
      if (!pulses.length) return
      svg = svgEl('svg')
      svg.setAttribute('id', 'traffic-overlay')
      world.appendChild(svg)
      trafficState.laneNext = {}
    }
    svg.setAttribute('data-style', style)
    if (!pulses.length || typeof connectionGraph !== 'function') return
    var edges = connectionGraph(
      typeof nodes !== 'undefined' ? nodes : [],
      typeof nets !== 'undefined' ? nets : []
    ).edges
    var connectors = Array.prototype.slice.call(world.querySelectorAll('svg.jtk-connector'))
    var alive = {}

    for (var pi = 0; pi < pulses.length; pi++) {
      var pulse = pulses[pi] || {}
      var pid = String(pulse.id || '')
      if (!pid) continue
      alive[pid] = true
      if (trafficState.seen[pid]) continue

      var color = flowColorOf(pulse.color)
      var ingressId = Number(pulse.ingressNodeId)
      var ingressIface = String(pulse.ingressIface || pulse.ingressLabel || '')
      var egressId = Number(pulse.egressNodeId)
      var egressIface = String(pulse.egressIface || pulse.egressLabel || '')
      var hitA = false
      var edgeIndex = -1

      for (var ei = 0; ei < edges.length; ei++) {
        var edge = edges[ei]
        var aId = Number(edge.a && edge.a.id)
        var bId = Number(edge.b && edge.b.id)
        var aName = String((edge.pa && edge.pa.name) || '')
        var bName = String((edge.pb && edge.pb.name) || '')
        var aHit = aId === ingressId && (!ingressIface || aName === ingressIface)
        var bHit = bId === ingressId && (!ingressIface || bName === ingressIface)
        if (!aHit && !bHit) continue
        if (egressId > 0) {
          var outA = aId === egressId && (!egressIface || aName === egressIface)
          var outB = bId === egressId && (!egressIface || bName === egressIface)
          if (!outA && !outB) continue
        }
        edgeIndex = ei
        hitA = aHit
        break
      }
      if (edgeIndex < 0 || !connectors[edgeIndex]) continue
      var conn = connectors[edgeIndex]
      var srcPath = conn.querySelector('path')
      if (!srcPath) continue
      var d = srcPath.getAttribute('d')
      if (!d) continue

      var directed = egressId > 0
      var phase = pulse.phase === 'reply' ? 'reply' : 'request'
      // 流向：命中 / 发起节点即报文的发出方（沿连接器 a→b 或 b→a）
      var reverse = directed ? !hitA : false
      var lane = directed ? (phase === 'reply' ? -2.6 : 2.6) : 0

      // jsPlumb 连接器 path 的 d 坐标相对于连接器的 SVG 原点，必须平移到世界坐标
      var g = svgEl('g')
      g.setAttribute('data-edge-index', String(edgeIndex))
      g.setAttribute('data-pulse-id', pid)
      g.setAttribute('data-phase', phase)
      g.setAttribute('data-reverse', reverse ? '1' : '0')
      g.setAttribute('data-lane', String(lane))
      g.setAttribute('style', 'color:' + color)
      var offX = parseFloat(conn.style.left) || 0
      var offY = parseFloat(conn.style.top) || 0
      g.setAttribute('transform', 'translate(' + offX + ',' + offY + ')')
      svg.appendChild(g)

      // 隐藏参照路径：保留连接器原始 d，拖动后由 syncOverlayGeometry 同步并重新采样轨迹
      var guide = svgEl('path')
      guide.setAttribute('d', d)
      guide.setAttribute('class', 'tf-line tf-guide')
      g.appendChild(guide)

      var totalLen = 0
      try {
        totalLen = guide.getTotalLength()
      } catch (err) {
        totalLen = 0
      }
      var trackD = buildTrackD(guide, reverse, lane) || d
      var trackId = 'tf-pulse-' + pid
      var track = svgEl('path')
      track.setAttribute('d', trackD)
      track.setAttribute('class', 'tf-track')
      track.setAttribute('id', trackId)
      g.appendChild(track)

      var dur = pulseDuration(style, Math.max(totalLen, 100))
      var laneKey = edgeIndex + '|' + phase
      var nowMs = Date.now()
      var startMs = Math.max(nowMs, trafficState.laneNext[laneKey] || 0)
      var begin = (startMs - nowMs) / 1000
      trafficState.laneNext[laneKey] = startMs + (PULSE_GAP[style] || 0.16) * 1000

      var shape = createPulseShape(style, color, phase)
      shape.setAttribute('opacity', '0')
      addFade(shape, dur, begin)
      addMotion(shape, trackId, dur, begin)
      g.appendChild(shape)
      // 动态插入的 SVG 动画必须显式启动：begin='indefinite' + beginElementAt(延迟)，否则 begin='0s' 会被当作已结束
      var anims = shape.querySelectorAll('animateMotion, animate')
      for (var ai = 0; ai < anims.length; ai++) {
        try {
          if (typeof anims[ai].beginElementAt === 'function') anims[ai].beginElementAt(begin)
          else anims[ai].beginElement()
        } catch (err) {
          try {
            anims[ai].beginElement()
          } catch (err2) {
            /* 忽略动画启动异常 */
          }
        }
      }
      trafficState.seen[pid] = true

      window.setTimeout(
        (function (group) {
          return function () {
            if (group.parentNode) group.parentNode.removeChild(group)
          }
        })(g),
        (begin + dur + 0.8) * 1000
      )
    }

    for (var sid in trafficState.seen) {
      if (!alive[sid]) delete trafficState.seen[sid]
    }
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
