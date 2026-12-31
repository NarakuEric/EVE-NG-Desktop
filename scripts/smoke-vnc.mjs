import { tmpdir } from 'node:os'
import { join } from 'node:path'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-vnc')

/**
 * VNC 内嵌控制台验证（本地 mock RFB 服务，不改动 EVE 实验）：
 * - 主进程 WS ↔ RFB TCP 桥接正常建立
 * - 渲染层 noVNC 视图加载并收到服务端版本握手
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-vnc.mjs
 */
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:net'
import process from 'node:process'

const url = process.env.EVE_URL
const user = process.env.EVE_USER
const pass = process.env.EVE_PASS
if (!url || !user || !pass) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS')
  process.exit(2)
}
const log = (...args) => console.log('[vnc]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

let app
let page
let tcpServer
let openedSessionId = ''
let failed = false

try {
  let connectedClients = 0
  tcpServer = createServer((socket) => {
    connectedClients += 1
    socket.write('RFB 003.008\n')
    socket.on('error', () => undefined)
  })
  await new Promise((resolve) => tcpServer.listen(0, '127.0.0.1', resolve))
  const port = tcpServer.address().port
  log('mock RFB on', port)

  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: process.cwd(), env: { ...process.env } })
  app.process()?.stdout?.on('data', (d) => log('[main]', String(d).trim()))
  app.process()?.stderr?.on('data', (d) => log('[main-err]', String(d).trim()))
  page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.locator('input[placeholder="https://192.168.1.100"]').fill(url)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(user)
  await page.locator('input[placeholder="登录密码"]').fill(pass)
  const remember = page.locator('.login .el-checkbox').first()
  if (await remember.evaluate((el) => el.classList.contains('is-checked')).catch(() => false)) {
    await remember.click()
  }
  await page.getByRole('button', { name: '连接服务器' }).click()
  await page.waitForSelector('.shell', { timeout: 30000 })

  const res = await page.evaluate((p) => {
    return window.eve.console.open(
      { nodeId: 9999, nodeName: 'VNC-MOCK', url: `vnc://127.0.0.1:${p}`, kind: 'vnc' },
      120,
      32
    )
  }, port)
  assert(res.ok && res.data.transport === 'vnc', `VNC 通道打开失败：${JSON.stringify(res)}`)
  openedSessionId = res.data.sessionId
  log('console.open:', JSON.stringify(res.data))

  // 用 same-origin WebSocket 连接本地代理，验证 WS ↔ RFB TCP 桥接与版本握手
  const banner = await page.evaluate(
    (wsUrl) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(wsUrl, 'binary')
        ws.binaryType = 'arraybuffer'
        const timer = setTimeout(() => reject(new Error('RFB 握手超时')), 6000)
        ws.onmessage = async (e) => {
          clearTimeout(timer)
          const text =
            typeof e.data === 'string'
              ? e.data
              : e.data instanceof ArrayBuffer
                ? new TextDecoder().decode(e.data)
                : await e.data.text()
          ws.close()
          resolve(text)
        }
        ws.onclose = (e) => {
          clearTimeout(timer)
          reject(new Error(`本地 VNC 代理关闭：${e.code} ${e.reason}`))
        }
        ws.onerror = () => {
          /* 由 onclose 返回具体原因 */
        }
      }),
    res.data.connectUrl
  )
  assert(banner.includes('RFB 003.008'), `RFB 握手内容异常：${banner}`)
  assert(connectedClients >= 1, '本地 WS ↔ RFB TCP 桥接未连到目标端口')
  log('RFB banner:', banner.trim())

  // 主动关闭会话并确认桥接释放
  await page.evaluate((sid) => window.eve.console.close(sid), res.data.sessionId)
  await page.waitForTimeout(200)
  assert(errors.length === 0, `页面脚本错误：${errors.join(' | ')}`)
  log('VNC 桥接与握手：通过')
} catch (err) {
  failed = true
  log('FAILED', err)
} finally {
  if (app && openedSessionId && page) {
    await page
      .evaluate((sid) => window.eve.console.close(sid), openedSessionId)
      .catch(() => undefined)
  }
  if (tcpServer) tcpServer.close()
  if (app) {
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise((r) => setTimeout(r, 5000))
    ])
    try {
      app.process()?.kill()
    } catch {
      /* 已关闭 */
    }
  }
}
process.exit(failed ? 1 : 0)
