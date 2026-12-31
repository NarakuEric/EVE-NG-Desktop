import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { _electron as electron } from 'playwright-core'
import axios from 'axios'
import https from 'node:https'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-v7')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const EVE_URL = process.env.EVE_URL
const EVE_USER = process.env.EVE_USER
const EVE_PASS = process.env.EVE_PASS
const LAB = '/Caigou/Huawei/Huawei ICT Competition_YunShan OS/2019-2020 Huawei ICT Competition China.unl'
const enc = LAB.split('/').filter(Boolean).map(encodeURIComponent).join('/')
const outDir = join(process.cwd(), 'logs')
const log = (...args) => console.log('[smoke-v7]', ...args)

/** 构造 Ethernet II + IPv4 + ICMP 帧，用于验证双向流光 */
function icmpFrame(srcMac, dstMac, srcIp, dstIp, type, seq) {
  const mac = (s) => Buffer.from(s.split(':').map((x) => parseInt(x, 16)))
  const ip = (s) => Buffer.from(s.split('.').map(Number))
  const eth = Buffer.concat([mac(dstMac), mac(srcMac), Buffer.from([0x08, 0x00])])
  const ipHdr = Buffer.alloc(20)
  ipHdr[0] = 0x45
  ipHdr[2] = 0
  ipHdr[3] = 28
  ipHdr[4] = 0
  ipHdr[5] = 0
  ipHdr[6] = 0x40
  ipHdr[7] = 0
  ipHdr[8] = 64
  ipHdr[9] = 1
  ip(srcIp).copy(ipHdr, 12)
  ip(dstIp).copy(ipHdr, 16)
  ipHdr.writeUInt16BE(0, 10)
  let sum = 0
  for (let i = 0; i < 20; i += 2) sum += ipHdr.readUInt16BE(i)
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16)
  ipHdr.writeUInt16BE((~sum) & 0xffff, 10)
  const icmp = Buffer.alloc(16)
  icmp[0] = type
  icmp[1] = 0
  icmp.writeUInt16BE(0, 2)
  icmp.writeUInt16BE(0x1234, 4)
  icmp.writeUInt16BE(seq, 6)
  Buffer.from('abcdefgh').copy(icmp, 8)
  let csum = 0
  for (let i = 0; i < icmp.length; i += 2) csum += icmp.readUInt16BE(i)
  while (csum >> 16) csum = (csum & 0xffff) + (csum >> 16)
  icmp.writeUInt16BE((~csum) & 0xffff, 2)
  return Buffer.concat([eth, ipHdr, icmp]).toString('base64')
}

const http = axios.create({
  baseURL: `${EVE_URL}/api`,
  proxy: false,
  httpsAgent: new https.Agent({ rejectUnauthorized: false }),
  validateStatus: () => true,
  timeout: 15000
})

async function setNodeStatus(id, action) {
  const r = await http.get(`/labs/${enc}/nodes/${id}/${action}`)
  assert(r.status >= 200 && r.status < 300 && r.data?.status === 'success', `EVE ${action} #${id} 失败: ${JSON.stringify(r.data)}`)
}

const started = []
let app
try {
  const lr = await http.post('/auth/login', {
    username: EVE_USER,
    password: EVE_PASS,
    html5: '0'
  })
  assert(lr.data.status === 'success', 'EVE API 登录失败')
  http.defaults.headers.Cookie = (lr.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ')

  // 确保 AR1 / AR2 开机用于双向流量实测（结束时恢复关机）
  for (const id of [1, 2]) {
    const nodes = await http.get(`/labs/${enc}/nodes`)
    const st = Object.values(nodes.data.data || {}).find((n) => n.id === id)?.status
    if (st !== 2) {
      await setNodeStatus(id, 'start')
      started.push(id)
    }
  }
  await sleep(3000)

  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: process.cwd(), env: { ...process.env } })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await page.waitForSelector('.login')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('.login')
  await page.locator('input[placeholder="https://192.168.1.100"]').fill(EVE_URL)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(EVE_USER)
  await page.locator('input[placeholder="登录密码"]').fill(EVE_PASS)
  await page.getByRole('button', { name: '连接服务器' }).click()
  await page.waitForSelector('.shell')
  for (const n of ['Caigou', 'Huawei', 'Huawei ICT Competition_YunShan OS']) {
    await page.locator('.sb-item.folder', { hasText: n }).first().click()
    await sleep(250)
  }
  await page.locator('.sb-item.lab', { hasText: '2019-2020 Huawei ICT Competition China' }).first().click()
  await page.waitForSelector('.lab-workspace')
  await sleep(900)

  // 1) 关于面板致谢与借鉴
  await page.locator('.topbar .icon-btn', { hasText: '' }).first().count()
  await page.getByRole('button', { name: '关于' }).click()
  await page.waitForSelector('.about-dialog')
  const aboutText = (await page.locator('.about-dialog').innerText()).replace(/\s+/g, ' ')
  for (const name of ['EVE-NG Lab Exam', 'Caigou / NarakuEric', 'wamoyu', 'Emulatedlab 论坛', 'UNL-topology', 'hbugs001']) {
    assert(aboutText.includes(name), `关于面板缺少致谢项：${name}`)
  }
  log('关于面板致谢：', aboutText.slice(aboutText.indexOf('致谢与借鉴'), aboutText.indexOf('致谢与借鉴') + 260))
  await page.locator('.about-dialog .el-dialog__headerbtn').click()

  // 2) 无线覆盖：单一半径且无档位下拉
  const wirelessBtn = page.locator('.canvas-toolbar .tool-btn', { hasText: '无线' })
  await wirelessBtn.click()
  await sleep(400)
  assert((await page.locator('.canvas-toolbar .wireless-scale').count()) === 0, '无线档位下拉未移除')
  const frame = page.frameLocator('iframe').first()
  assert((await frame.locator('#wireless-overlay .wl-ring').count()) >= 3, '无线覆盖环未渲染')
  log('无线覆盖环数量：', await frame.locator('#wireless-overlay .wl-ring').count())

  // 3) 右键节点卡片：出现在鼠标右侧，点击空白消失
  const canvasBox = await page.locator('iframe').first().boundingBox()
  const ar5 = frame.locator('#world .topology-node[data-node-id="5"]')
  await ar5.click({ button: 'right' })
  await page.waitForSelector('.inspector-floating')
  const cardBox = await page.locator('.inspector-floating').boundingBox()
  log('节点卡片位置：', cardBox, 'iframe:', canvasBox)
  assert(cardBox.x >= canvasBox.x + 20, '节点卡片未出现在鼠标偏右位置')
  await page.screenshot({ path: join(outDir, '94-v7-node-card-right.png') })
  await page.mouse.click(canvasBox.x + 25, canvasBox.y + 25)
  await sleep(300)
  assert((await page.locator('.inspector-floating').count()) === 0, '点击空白后节点卡片未消失')
  log('节点卡片空白点击关闭：通过')

  // 4) 抓包独立窗口 + 控制台独立窗口双屏共存（不手动开启「流量」，验证开始抓包自动联动）
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '报文捕获' }).click()
  await page.waitForTimeout(1200)
  const captureWin = app.windows().find((w) => w !== page)
  assert(captureWin, '抓包独立窗口未打开')
  await captureWin.waitForSelector('.capture-dialog')
  await captureWin.waitForSelector('.capx-badge.ok', { timeout: 15000 })
  log('抓包独立窗口已打开，窗口总数：', app.windows().length)
  const headRegion = await captureWin
    .locator('.el-dialog__header')
    .evaluate((el) => getComputedStyle(el).webkitAppRegion)
  const btnRegion = await captureWin
    .locator('.capx-head-actions .capx-min')
    .first()
    .evaluate((el) => getComputedStyle(el).webkitAppRegion)
  log('抓包标题栏拖动区 / 按钮区：', headRegion, btnRegion)
  assert(headRegion === 'drag' && btnRegion === 'no-drag', '抓包窗口拖动区或按钮 no-drag 失效')

  // 选择 AR1 的 GE0/0/1 并开始抓包
  const sel1 = captureWin.locator('.capture-dialog .capx-toolbar .el-select').first()
  await sel1.locator('.el-select__wrapper').click()
  await captureWin.waitForSelector('.el-select-dropdown__item:visible')
  await captureWin.locator('.el-select-dropdown__item:visible', { hasText: 'AR1' }).first().click()
  await sleep(600)
  const sel2 = captureWin.locator('.capture-dialog .capx-toolbar .el-select').nth(1)
  await sel2.locator('.el-select__wrapper').click()
  await captureWin.waitForSelector('.el-select-dropdown__item:visible')
  const ifaces = await captureWin.locator('.el-select-dropdown__item:visible').allInnerTexts()
  log('AR1 接口：', ifaces)
  await captureWin.locator('.el-select-dropdown__item:visible', { hasText: 'GE0/0/1' }).first().click()
  await captureWin.getByRole('button', { name: '开始捕获' }).click()
  await sleep(1200)
  log('抓包状态：', (await captureWin.locator('.capx-status').innerText().catch(() => '')).replace(/\s+/g, ' '))
  log('抓包窗口消息：', await captureWin.locator('.el-message').allInnerTexts())
  assert(
    (await page.locator('.canvas-toolbar .tool-btn', { hasText: '流量' }).getAttribute('class')).includes('active'),
    '开始抓包后未自动开启线缆流量'
  )
  log('抓包联动流量开关：通过')

  // 打开 AR1 控制台并 ping AR2，产生双向 ICMP
  await frame.locator('#world .topology-node[data-node-id="1"]').dblclick()
  await sleep(2500)
  let consoleWin = app.windows().find((w) => w !== page && w !== captureWin)
  if (!consoleWin) {
    log('打开控制台失败，消息：', await page.locator('.el-message').allInnerTexts())
    log('当前窗口数：', app.windows().length)
  }
  assert(consoleWin, '独立控制台窗口未打开')
  await consoleWin.waitForSelector('.cw-term')
  await sleep(1500)
  // 用 capture-agent 重放在 AR1 GE0/0/1 上注入真实 ICMP 请求与回复帧，
  // 覆盖 12.1.1.1 ↔ 12.1.1.2 双向通信（无需依赖设备 Console 密码）
  const sessionId = await captureWin.locator('.capx-body').getAttribute('data-session-id')
  assert(sessionId, '抓包会话未建立')
  const AR1_MAC = '50:03:00:01:00:02'
  const AR2_MAC = '50:03:00:02:00:00'
  const req = icmpFrame(AR1_MAC, AR2_MAC, '12.1.1.1', '12.1.1.2', 8, 1)
  const rep = icmpFrame(AR2_MAC, AR1_MAC, '12.1.1.2', '12.1.1.1', 0, 1)
  for (const data of [req, rep, req, rep, req, rep]) {
    const r = await captureWin.evaluate(
      ({ id, frame }) => window.eve.capture.replay(id, { data: frame }),
      { id: sessionId, frame: data }
    )
    assert(r?.ok, `ICMP 帧重放失败：${JSON.stringify(r)}`)
    await sleep(250)
  }
  await sleep(1500)
  log('控制台窗口保持可见：', await consoleWin.locator('body').isVisible())

  await captureWin.screenshot({ path: join(outDir, '91-v7-capture-window.png') })
  await consoleWin.screenshot({ path: join(outDir, '92-v7-console-window.png') })
  const rows = await captureWin.locator('.capx-row').count()
  log('抓包行数：', rows)
  assert(rows >= 4, '抓包未收到 ICMP 请求与回复')
  const rowTexts = await captureWin.locator('.capx-row').allInnerTexts()
  assert(rowTexts.some((t) => /Echo \(ping\) request/.test(t)), '缺少 ICMP 请求')
  assert(rowTexts.some((t) => /Echo \(ping\) reply/.test(t)), '缺少 ICMP 回复')

  // 5) 线缆流量方向：同一条 AR1—AR2 线缆出现正/反两个方向流光
  const overlay = frame.locator('#traffic-overlay')
  const overlayCount = await overlay.count()
  log('流量覆盖层：', overlayCount)
  assert(overlayCount === 1, '线缆流量覆盖层未渲染')
  const classes = await frame.locator('#traffic-overlay .tf-line').evaluateAll((els) =>
    els.map((e) => e.getAttribute('class'))
  )
  log('流光方向类别：', classes)
  assert(classes.length >= 2, '仅显示单向流光')
  assert(
    classes.some((c) => c.includes('tf-line') && !c.includes('rev')) &&
      classes.some((c) => c.includes('rev')),
    '未同时显示去往与回复两个方向'
  )
  const dots = await frame.locator('#traffic-overlay .tf-dot').count()
  log('移动光点数量：', dots)
  assert(dots >= 2, '缺少移动光点')
  await page.screenshot({ path: join(outDir, '90-v7-traffic-overlay.png') })

  // 6) 抓包窗口缩小到胶囊，控制台仍可操作，随后还原
  await captureWin.locator('.capx-min').first().click()
  await sleep(500)
  assert((await page.locator('.dock-capsule .capsule-pill', { hasText: '报文捕获' }).count()) === 1, '抓包胶囊未出现')
  assert(await consoleWin.locator('body').isVisible(), '控制台窗口受抓包最小化影响')
  await page.locator('.dock-capsule .capsule-pill', { hasText: '报文捕获' }).click()
  await sleep(500)
  assert((await page.locator('.dock-capsule .capsule-pill', { hasText: '报文捕获' }).count()) === 0, '抓包窗口未从胶囊还原')
  await page.screenshot({ path: join(outDir, '90-v7-traffic-overlay.png') })
  await captureWin.screenshot({ path: join(outDir, '91-v7-capture-window.png') })
  await consoleWin.screenshot({ path: join(outDir, '92-v7-console-window.png') })
  assert(existsSync(join(outDir, '90-v7-traffic-overlay.png')), '截图缺失')
  await captureWin.locator('.capx-head-actions .capx-min').last().click()
  await sleep(400)
  assert(app.windows().length === 2, '抓包窗口右上角关闭按钮未生效')
  log('胶囊缩小/还原、右上角关闭与控制台共存：通过')
  log('全部通过')
} finally {
  if (app) await app.close().catch(() => {})
  for (const id of started.reverse()) {
    await setNodeStatus(id, 'stop').catch((e) => log('恢复节点开机状态失败', id, e.message))
  }
  await http.get('/auth/logout').catch(() => undefined)
}
