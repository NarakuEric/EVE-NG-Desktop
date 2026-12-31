/**
 * 拖动节点时线缆流光 / 无线覆盖层跟随的离线回归（不连接 EVE、不修改实验）：
 * 在独立 Electron 窗口里加载 bridge.js 与最小拓扑桩，模拟拖动并断言覆盖层几何同步。
 * 用法：node scripts/smoke-traffic-drag.mjs
 */
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'package.json'))
const { _electron: electron } = require('playwright-core')
const bridge = readFileSync(join(root, 'src/renderer/public/topology-kernel/bridge.js'), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'eve-bridge-'))
const htmlPath = join(dir, 'test.html')
const mainPath = join(dir, 'main.cjs')

const html = `<!doctype html><html><body>
<div id="world">
  <div class="topology-node" data-node-id="1" style="left:100px;top:100px"></div>
  <div class="topology-node" data-node-id="2" style="left:300px;top:100px"></div>
  <svg class="jtk-connector" style="left:0px;top:0px"><path d="M 132 132 L 332 132"></path></svg>
</div>
<div id="status">已载入拓扑</div>
<script>
window.nodes = [{ id: 1 }, { id: 2 }]
window.nets = []
window.scale = 1
window.connectionGraph = function () {
  return { edges: [{ a: { id: 1 }, b: { id: 2 }, pa: { name: 'Gi0/0' }, pb: { name: 'Gi0/0' } }] }
}
window.fit = function () {}
window.instance = {
  repaintEverything: function () {
    var box = document.querySelector('.topology-node[data-node-id="1"]')
    var conn = document.querySelector('svg.jtk-connector')
    var x = (parseFloat(box.style.left) || 0) + 32
    var y = (parseFloat(box.style.top) || 0) + 32
    conn.querySelector('path').setAttribute('d', 'M ' + x + ' ' + y + ' L 332 132')
  }
}
</script>
<script>${bridge}</script>
<script>window.__bridgeReady = true</script>
</body></html>`

writeFileSync(htmlPath, html, 'utf8')
writeFileSync(
  mainPath,
  `const { app, BrowserWindow } = require('electron')
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: true, width: 1000, height: 700 })
  w.loadFile(process.env.EVE_BRIDGE_HTML)
})
`,
  'utf8'
)

let app
try {
  app = await electron.launch({
    args: [mainPath],
    cwd: root,
    env: { ...process.env, EVE_BRIDGE_HTML: htmlPath }
  })
  const page = await app.firstWindow()
  page.on('pageerror', (err) => console.error('[pageerror]', err.message))
  await page.waitForFunction(() => window.__bridgeReady === true)

  const result = await page.evaluate(async () => {
    const waitFrames = () => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 80))
    const post = (msg) => window.postMessage({ source: 'eve-shell', ...msg }, '*')
    post({ type: 'layout-edit', enabled: true })
    post({
      type: 'traffic',
      enabled: true,
      flows: [{ ingressNodeId: 1, ingressIface: 'Gi0/0', egressNodeId: 2, color: '#ef6529' }]
    })
    post({
      type: 'wireless',
      enabled: true,
      coverages: [{ apId: 1, name: 'AP1', x: 132, y: 132, core: 40, mid: 90, outer: 140 }],
      signals: [{ staId: 2, apId: 1, rssi: -72, zone: 'mid' }]
    })
    await waitFrames()
    const overlay = document.getElementById('traffic-overlay')
    if (!overlay) return { error: 'traffic-overlay 未创建' }
    overlay.setAttribute('data-marker', 'keep')
    const beforeD = overlay.querySelector('g[data-edge-index] path.tf-line').getAttribute('d')
    const beforeCx = document.querySelector('#wireless-overlay circle[data-ap-id="1"]').getAttribute('cx')

    const box = document.querySelector('.topology-node[data-node-id="1"]')
    box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 7, clientX: 100, clientY: 100 }))
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, pointerId: 7, clientX: 160, clientY: 140 }))
    await waitFrames()
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 7, clientX: 160, clientY: 140 }))
    await waitFrames()

    const after = document.getElementById('traffic-overlay')
    const g = after.querySelector('g[data-edge-index="0"]')
    const conn = document.querySelector('svg.jtk-connector')
    const wireless = document.getElementById('wireless-overlay')
    const badge = wireless.querySelector('[data-sta-id="2"]')
    const node2 = document.querySelector('.topology-node[data-node-id="2"]')
    node2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 8, clientX: 300, clientY: 100 }))
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, pointerId: 8, clientX: 350, clientY: 160 }))
    await waitFrames()
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 8, clientX: 350, clientY: 160 }))
    await waitFrames()

    return {
      beforeD,
      beforeCx,
      afterD: g.querySelector('path.tf-line').getAttribute('d'),
      connD: conn.querySelector('path').getAttribute('d'),
      transform: g.getAttribute('transform'),
      sameOverlay: after.getAttribute('data-marker') === 'keep',
      dotCount: after.querySelectorAll('.tf-dot').length,
      apCx: wireless.querySelector('circle[data-ap-id="1"]').getAttribute('cx'),
      apCy: wireless.querySelector('circle[data-ap-id="1"]').getAttribute('cy'),
      staRectX: badge.tagName.toLowerCase() === 'rect' ? badge.getAttribute('x') : null
    }
  })

  const ok =
    result.beforeD === 'M 132 132 L 332 132' &&
    result.afterD === 'M 192 172 L 332 132' &&
    result.afterD === result.connD &&
    result.transform === 'translate(0,0)' &&
    result.sameOverlay &&
    result.dotCount === 2 &&
    result.beforeCx === '132' &&
    result.apCx === '192' &&
    result.apCy === '172' &&
    result.staRectX === '358'
  if (!ok) throw new Error(`几何同步断言失败：${JSON.stringify(result)}`)
  console.log('[traffic-drag] OK', JSON.stringify(result))
} finally {
  await app?.close()
  rmSync(dir, { recursive: true, force: true })
}
