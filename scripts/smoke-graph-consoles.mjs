import { tmpdir } from 'node:os'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-graph-consoles')

/**
 * 真实 RDP / VNC 节点控制台与线缆流量覆盖层验证（只读连接，不改动实验）：
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-graph-consoles.mjs
 */
import { _electron as electron } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'logs')
mkdirSync(outDir, { recursive: true })
const url = process.env.EVE_URL
const user = process.env.EVE_USER
const pass = process.env.EVE_PASS
if (!url || !user || !pass) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS')
  process.exit(2)
}
const log = (...args) => console.log('[graph]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let app
let page
let failed = false

try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: root, env: { ...process.env } })
  page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.locator('input[placeholder="https://192.168.1.100"]').fill(url)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(user)
  await page.locator('input[placeholder="登录密码"]').fill(pass)
  await page.getByRole('button', { name: '连接服务器' }).click()
  await page.waitForSelector('.shell', { timeout: 30000 })
  for (const n of ['Caigou', 'Huawei', 'Huawei ICT Competition_YunShan OS']) {
    await page.locator('.sb-item.folder', { hasText: n }).first().click()
    await sleep(220)
  }
  await page.locator('.sb-item.lab', { hasText: '2019-2020 Huawei ICT Competition China' }).first().click()
  await page.waitForSelector('.lab-workspace', { timeout: 30000 })
  await sleep(800)
  const kernel = page.frameLocator('.kernel-frame')

  // 1) 线缆流量方向覆盖层（注入一条真实链路结构匹配的流，验证 SVG 流光与移动光点）
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '流量' }).click()
  await page.evaluate(() => {
    const frame = document.querySelector('.kernel-frame')
    frame?.contentWindow?.postMessage(
      {
        source: 'eve-shell',
        type: 'traffic',
        enabled: true,
        flows: [
          {
            ingressNodeId: 1,
            ingressIface: 'GE0/0/1',
            egressNodeId: 2,
            egressIface: 'GE0/0/0',
            color: '#22c55e',
            title: 'TCP',
            packets: 10
          }
        ]
      },
      '*'
    )
  })
  await sleep(400)
  const lines = await kernel.locator('#traffic-overlay .tf-line').count()
  const dots = await kernel.locator('#traffic-overlay .tf-dot').count()
  log('流量覆盖层:', lines, 'lines,', dots, 'dots')
  assert(lines >= 1 && dots >= 2, '线缆流量方向覆盖层未渲染')
  await page.screenshot({ path: join(outDir, '87-traffic-overlay.png') })

  // 2) RDP 节点 #17 (FTP_Server)
  await kernel.locator('#world .topology-node[data-node-id="17"]').dblclick()
  await sleep(5000)
  let cw = app.windows().find((w) => w !== page)
  assert(cw, '独立控制台窗口未打开')
  const rdpStatus = await cw.locator('.guac-view .guac-status').innerText().catch(() => '')
  log('RDP 状态:', rdpStatus || '已连接（状态层消失）')
  assert(!rdpStatus.includes('已关闭') && !rdpStatus.includes('错误'), `RDP 连接失败：${rdpStatus}`)
  await cw.screenshot({ path: join(outDir, '88-rdp-console.png') })
  await cw.locator('.cw-btn.close').click()
  await sleep(400)

  // 3) VNC 节点 #12 (STA)
  await kernel.locator('#world .topology-node[data-node-id="12"]').dblclick()
  await sleep(4000)
  cw = app.windows().find((w) => w !== page)
  assert(cw, 'VNC 独立控制台窗口未打开')
  const vncStatus = await cw.locator('.vnc-view .vnc-status').innerText().catch(() => '')
  log('VNC 状态:', vncStatus || '已连接（状态层消失）')
  assert(!vncStatus.includes('中断') && !vncStatus.includes('安全协商失败'), `VNC 连接失败：${vncStatus}`)
  await cw.screenshot({ path: join(outDir, '89-vnc-console.png') })
  await cw.locator('.cw-btn.close').click()

  log('全部通过')
} catch (err) {
  failed = true
  log('FAILED', err)
  if (page) await page.screenshot({ path: join(outDir, '90-graph-fail.png') }).catch(() => {})
} finally {
  if (app) await app.close().catch(() => {})
}
process.exit(failed ? 1 : 0)
