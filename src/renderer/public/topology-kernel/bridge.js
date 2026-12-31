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

  function repaintNow() {
    if (repaintPending) return
    repaintPending = true
    requestAnimationFrame(function () {
      repaintPending = false
      try {
        if (instance && typeof instance.repaintEverything === 'function') instance.repaintEverything()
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
    }
  })

  installDrag()

  document.addEventListener('DOMContentLoaded', function () {
    var world = document.getElementById('world')
    if (!world) return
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
  })

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      send({ type: 'ready' })
    })
  } else {
    send({ type: 'ready' })
  }
})()
