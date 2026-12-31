import { tmpdir } from 'node:os'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-capture-advanced')

/**
 * 应用内抓包（v2）界面验证：BPF 过滤、深层协议树 + Hex 高亮、追踪流、报文重放。
 * 仅用于带两个运行中 VPCS（已互连）的一次性临时实验。
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-capture-advanced.mjs <临时实验路径>
 */
import { _electron as electron } from 'playwright-core'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import process from 'node:process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'logs')
mkdirSync(outDir, { recursive: true })
const url = process.env.EVE_URL
const user = process.env.EVE_USER
const pass = process.env.EVE_PASS
const labPath = process.argv[2] || process.env.EVE_SMOKE_LAB || ''
const exportPath = join(root, 'tmp-capture-export.pcap')
if (!url || !user || !pass || !labPath) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS / 实验路径')
  process.exit(2)
}
const log = (...args) => console.log('[capture2]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ---------------- 构造测试帧（原始以太网帧） ---------------- */
const cat = (...parts) => Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))))
const u16 = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff])
const u24 = (n) => Buffer.from([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff])
const u32 = (n) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
const ip4 = (s) => Buffer.from(s.split('.').map(Number))
const MAC_A = '001122334455'
const MAC_B = '66778899aabb'

function eth(dstHex, srcHex, type, payload) {
  return cat(Buffer.from(dstHex, 'hex'), Buffer.from(srcHex, 'hex'), u16(type), payload)
}
function ipv4(src, dst, proto, payload) {
  const ip = Buffer.alloc(20)
  ip[0] = 0x45
  ip.writeUInt16BE(20 + payload.length, 2)
  ip.writeUInt16BE(0x4000, 6)
  ip[8] = 64
  ip[9] = proto
  ip4(src).copy(ip, 12)
  ip4(dst).copy(ip, 16)
  return cat(ip, payload)
}
function tcp(sport, dport, seq, flags, payload) {
  const h = Buffer.alloc(20)
  h.writeUInt16BE(sport, 0)
  h.writeUInt16BE(dport, 2)
  h.writeUInt32BE(seq >>> 0, 4)
  h[12] = 0x50
  h[13] = flags
  h.writeUInt16BE(65535, 14)
  return cat(h, payload)
}
function udp(sport, dport, payload) {
  return cat(u16(sport), u16(dport), u16(8 + payload.length), u16(0), payload)
}

function buildDnsResponse() {
  const q = cat([7], Buffer.from('example'), [3], Buffer.from('com'), [0], u16(1), u16(1))
  const a1 = cat([0xc0, 0x0c], u16(5), u16(1), u32(60), u16(6), [3], Buffer.from('www'), [0xc0, 0x0c])
  const a2 = cat([0xc0, 0x0c], u16(1), u16(1), u32(60), u16(4), [93, 184, 216, 34])
  const dns = cat(u16(0x1a2b), u16(0x8180), u16(1), u16(2), u16(0), u16(0), q, a1, a2)
  return eth(MAC_A, MAC_B, 0x0800, ipv4('8.8.8.8', '10.0.0.1', 17, udp(53, 53000, dns)))
}
function buildHttpRequest() {
  const text = 'GET /index.html HTTP/1.1\r\nHost: example.com\r\nUser-Agent: smoke-agent\r\nContent-Length: 0\r\n\r\n'
  return eth(MAC_B, MAC_A, 0x0800, ipv4('10.0.0.1', '10.0.0.2', 6, tcp(50000, 80, 1000, 0x18, Buffer.from(text))))
}
function buildTlsClientHello() {
  const name = 'example.com'
  const sniEntry = cat([0], u16(name.length), Buffer.from(name))
  const sniList = cat(u16(sniEntry.length), sniEntry)
  const sniExt = cat(u16(0), u16(sniList.length), sniList)
  const helloBody = cat(u16(0x0303), Buffer.alloc(32, 0x11).fill(0x11), [0], u16(4), u16(0x1301), u16(0xc02f), [1, 0], u16(sniExt.length), sniExt)
  const hs = cat([1], u24(helloBody.length), helloBody)
  const record = cat([0x16], u16(0x0301), u16(hs.length), hs)
  return eth(MAC_B, MAC_A, 0x0800, ipv4('10.0.0.1', '10.0.0.2', 6, tcp(50001, 443, 2000, 0x18, record)))
}
function buildUdpStream(texts) {
  return texts.map((t) => eth(MAC_B, MAC_A, 0x0800, ipv4('10.0.0.1', '10.0.0.2', 17, udp(40000, 9999, Buffer.from(t)))))
}

let app
let failed = false
let pc1 = null
let pc2 = null
function connectConsole(consoleUrl) {
  const u = new URL(consoleUrl)
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = net.connect({ host: u.hostname, port: Number(u.port) })
    let out = ''
    socket.on('data', (d) => (out += d.toString('utf8')))
    socket.on('connect', () => resolvePromise({ socket, read: () => out, clear: () => (out = '') }))
    socket.on('error', rejectPromise)
  })
}

try {
  rmSync(exportPath, { force: true })
  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: root, env: { ...process.env } })
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
  }, exportPath)

  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (err) => log('pageerror', err.message))
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.locator('.login .el-select').first().click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 8000 })
  await page.locator('.el-select-dropdown__item:visible', { hasText: 'Direct Console' }).first().click()
  await page.locator('input[placeholder="https://192.168.1.100"]').fill(url)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(user)
  await page.locator('input[placeholder="登录密码"]').fill(pass)
  const remember = page.locator('.login .el-checkbox').first()
  if (await remember.evaluate((el) => el.classList.contains('is-checked')).catch(() => false)) {
    await remember.click()
  }
  await page.getByRole('button', { name: '连接服务器' }).click()
  await page.waitForSelector('.shell', { timeout: 30000 })
  await page.waitForTimeout(700)

  const parts = labPath.split('/').filter(Boolean)
  await page.locator('.sidebar .crumb').first().click()
  await page.waitForTimeout(500)
  for (const part of parts.slice(0, -1)) {
    const folder = page.locator('.sidebar .sb-item.folder', { hasText: part }).first()
    await folder.waitFor({ timeout: 12000 })
    await folder.click()
    await page.waitForTimeout(500)
  }
  const title = parts[parts.length - 1].replace(/\.unl$/i, '')
  await page.locator('.sidebar .sb-item.lab', { hasText: title }).first().click()
  await page.waitForSelector('.lab-workspace', { timeout: 20000 })
  await page.waitForFunction(() => !document.querySelector('.canvas-mask') && !!document.querySelector('.view-switch'), null, { timeout: 45000 })
  await page.waitForTimeout(700)

  // 通过桥接 API 读取节点与控制台地址（使用应用自身会话，不额外登录）
  const nodesRes = await page.evaluate(async (p) => await window.eve.labNodes(p), labPath)
  const nodes = nodesRes && nodesRes.ok ? nodesRes.data : []
  log('节点接口返回：', nodesRes && nodesRes.ok ? `${nodes.length} 个` : JSON.stringify(nodesRes))
  const running = nodes.filter((n) => n.status === 2)
  log('运行中节点：', running.map((n) => `${n.id}:${n.name}`).join(' | '))
  assert(running.length >= 2, '临时实验需要至少两个运行中的节点')
  const pc1Node = running.find((n) => /PC1/i.test(n.name)) || running[0]
  const pc2Node = running.find((n) => /PC2/i.test(n.name)) || running.find((n) => n.id !== pc1Node.id)
  pc1 = await connectConsole(pc1Node.url)
  pc2 = await connectConsole(pc2Node.url)
  await sleep(700)
  pc1.socket.write('ip 10.0.0.1/24\r\n')
  pc2.socket.write('ip 10.0.0.2/24\r\n')
  await sleep(500)

  // 打开应用内抓包（先点选一个拓扑节点，检查器出现抓包按钮）
  const frame = page.frames().find((f) => f.url().includes('topology-kernel'))
  assert(frame, '未找到拓扑内核 iframe')
  await frame.locator('.topology-node:not(.topology-network)').first().click()
  await page.waitForSelector('.inspector .action-grid', { timeout: 8000 })
  await page.locator('.inspector .action-grid .el-button', { hasText: '报文捕获' }).click()
  await page.waitForSelector('.capture-agent-dialog', { timeout: 10000 })
  await page.waitForSelector('.capture-agent-dialog .capx-badge.ok', { timeout: 15000 })
  const badge = (await page.locator('.capture-agent-dialog .capx-badge').innerText()).replace(/\s+/g, ' ')
  log('抓包服务：', badge)
  assert(badge.includes('1.4'), 'capture-agent 版本不是 1.4.x（请重新部署 agent）')
  await page.waitForTimeout(800)

  // 选择抓包节点/接口为 PC1
  const toolbarSelects = page.locator('.capture-agent-dialog .capx-toolbar .el-select')
  await toolbarSelects.nth(0).click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 5000 })
  await page.locator('.el-select-dropdown__item:visible', { hasText: pc1Node.name }).first().click()
  await page.waitForTimeout(600)

  // ---------- Phase A：BPF = icmp ----------
  const bpfInput = page.locator('.capture-agent-dialog .capx-bpf input')
  await bpfInput.fill('icmp')
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '开始捕获' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.capture-agent-dialog .capx-state.live')?.textContent || '').includes('捕获中'),
    null,
    { timeout: 15000 }
  )
  await page.waitForTimeout(500)
  const statusAfterStart = (await page.locator('.capture-agent-dialog .capx-status').innerText()).replace(/\s+/g, ' ')
  log('Phase A 状态：', statusAfterStart)
  assert(statusAfterStart.includes('BPF') && statusAfterStart.includes('icmp'), '状态栏未显示 BPF 过滤器')
  assert(statusAfterStart.includes('完整报文'), '状态栏未显示“完整报文”（liveSnaplen 应为 0）')

  // 产生 ICMP 流量
  pc1.socket.write('ping 10.0.0.2 -c 2\r\n')
  await page.waitForFunction(
    () => document.querySelectorAll('.capture-agent-dialog .capx-row').length >= 2,
    null,
    { timeout: 12000 }
  )
  await page.waitForTimeout(600)
  const rows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  log('Phase A 前几行：', rows.slice(0, 3).join(' || '))
  assert(rows.some((r) => r.includes('ICMP')), 'BPF=icmp 未捕获到 ICMP 报文')
  assert(rows.every((r) => r.includes('ICMP')), 'BPF=icmp 过滤不严：出现了非 ICMP 报文')

  // 显示过滤器：只显示请求
  const dispInput = page.locator('.capture-agent-dialog .capx-filter input').first()
  await dispInput.fill('icmp and ip.src == 10.0.0.1')
  await page.waitForTimeout(500)
  const reqRows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert(reqRows.length > 0 && reqRows.every((r) => r.includes('Echo (ping) request')), '显示过滤器 icmp and ip.src == 10.0.0.1 未生效')
  await page.locator('.capture-agent-dialog .capx-row').first().click()
  await page.waitForSelector('.capture-agent-dialog .pdp', { timeout: 6000 })
  const pdpText = (await page.locator('.capture-agent-dialog .pdp').innerText()).replace(/\s+/g, ' ')
  log('协议树片段：', pdpText.slice(0, 160))
  assert(pdpText.includes('互联网协议版本 4 (IPv4)'), '协议树缺少 IPv4 层')
  assert(pdpText.includes('Echo (ping) request'), '协议树缺少 ICMP 详情')
  // 点击字段高亮十六进制
  const selectableField = page.locator('.capture-agent-dialog .pdp-field.selectable').first()
  await selectableField.click()
  await page.waitForTimeout(250)
  const hlCount = await page.locator('.capture-agent-dialog .pdp-hex .hl').count()
  log('字段点击后 Hex 高亮字节数：', hlCount)
  assert(hlCount > 0, '点击协议字段后十六进制未高亮')
  await page.screenshot({ path: join(outDir, '56-app-capture-deep.png') })
  await dispInput.fill('')
  await page.waitForTimeout(400)

  // 负向验证：BPF=icmp 时注入 UDP 帧不应进入列表
  const udpFrames = buildUdpStream(['GET /hello ', 'world', ' from follow'])
  async function getSessionId() {
    return await page.evaluate(() => document.querySelector('.capture-agent-dialog .capx-body')?.getAttribute('data-session-id') || '')
  }
  async function replayRaw(base64, nodeId) {
    return await page.evaluate(
      async ({ data, nodeId: nid }) => await window.eve.capture.replay(document.querySelector('.capture-agent-dialog .capx-body')?.getAttribute('data-session-id') || '', { data, nodeId: nid, ifaceId: 0 }),
      { data: base64, nodeId }
    )
  }
  const sidA = await getSessionId()
  assert(sidA, '未读取到抓包会话 ID')
  const negRes = await replayRaw(udpFrames[0].toString('base64'), pc1Node.id)
  assert(negRes && negRes.ok, '注入测试帧失败：' + JSON.stringify(negRes))
  await sleep(600)
  const rowsAfterNeg = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert(rowsAfterNeg.every((r) => r.includes('ICMP')), 'BPF=icmp 时不应出现注入的 UDP 报文')
  log('BPF 负向验证通过：注入的 UDP 帧未进入抓包列表')

  // ---------- 报文重放 ----------
  await dispInput.fill('icmp and ip.src == 10.0.0.1')
  await page.waitForTimeout(500)
  await page.locator('.capture-agent-dialog .capx-row').first().click()
  await page.waitForSelector('.capture-agent-dialog .pdp', { timeout: 6000 })
  const receivedBefore = Number((/已捕获 (\d+) 包/.exec((await page.locator('.capture-agent-dialog .capx-status').innerText()).replace(/\s+/g, ' ')) || [0, '0'])[1])
  await page.locator('.capture-agent-dialog .pdp-bar-actions .pdp-btn', { hasText: '重放' }).click()
  await page.waitForSelector('.capture-replay-dialog', { timeout: 6000 })
  await page.locator('.capture-replay-dialog .el-select').click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 5000 })
  await page.locator('.el-select-dropdown__item:visible', { hasText: pc2Node.name }).first().click()
  await page.waitForTimeout(250)
  await page.locator('.capture-replay-dialog .el-dialog__footer .el-button', { hasText: '重放' }).click()
  await page.waitForFunction(() => !document.querySelector('.capture-replay-dialog'), null, { timeout: 8000 }).catch(() => null)
  await sleep(1300)
  const receivedAfter = Number((/已捕获 (\d+) 包/.exec((await page.locator('.capture-agent-dialog .capx-status').innerText()).replace(/\s+/g, ' ')) || [0, '0'])[1])
  log('重放后已捕获包数：', receivedBefore, '→', receivedAfter)
  assert(receivedAfter > receivedBefore, '重放后未观察到新的 ICMP 报文（PC2 未回复重放的请求）')
  await dispInput.fill('')
  await page.waitForTimeout(300)

  // 停止抓包并导出 pcap
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '停止捕获' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.capture-agent-dialog .capx-state')?.textContent || '').includes('已结束'),
    null,
    { timeout: 15000 }
  )
  await page.waitForTimeout(400)
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '导出 pcap' }).click()
  await sleep(1500)
  assert(existsSync(exportPath), '未导出 pcap 文件')
  const pcapBuf = readFileSync(exportPath)
  const magic = pcapBuf.subarray(0, 4).toString('hex')
  log('导出 pcap：', statSync(exportPath).size, '字节，magic', magic)
  assert(['d4c3b2a1', 'a1b2c3d4', '4d3cb2a1', 'a1b23c4d'].includes(magic), 'pcap 文件头不正确')

  // ---------- Phase B：非法 BPF + 深层协议树 + 追踪流 ----------
  await bpfInput.fill('tcp and port (((')
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '开始捕获' }).click()
  await page.waitForTimeout(900)
  const errText = (await page.locator('.capture-agent-dialog .capx-status').innerText()).replace(/\s+/g, ' ')
  const liveAfterBad = (await page.locator('.capture-agent-dialog .capx-state.live').count()) > 0
  log('非法 BPF 后状态：', errText.slice(0, 120))
  assert(!liveAfterBad, '非法 BPF 不应开始抓包')
  assert(/BPF/.test(errText) || /BPF/.test(await page.locator('body').innerText()), '未提示 BPF 过滤器错误')

  await bpfInput.fill('udp or tcp')
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '开始捕获' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.capture-agent-dialog .capx-state.live')?.textContent || '').includes('捕获中'),
    null,
    { timeout: 15000 }
  )
  await page.waitForTimeout(500)

  // 注入 5 个构造帧（DNS 应答 / HTTP GET / TLS ClientHello / 3× UDP 流）
  const frames = [buildDnsResponse(), buildHttpRequest(), buildTlsClientHello(), ...udpFrames]
  for (const f of frames) {
    const res = await replayRaw(f.toString('base64'), pc1Node.id)
    assert(res && res.ok, '注入测试帧失败：' + JSON.stringify(res))
    await sleep(80)
  }
  await page.waitForFunction(
    () => document.querySelectorAll('.capture-agent-dialog .capx-row').length >= 5,
    null,
    { timeout: 8000 }
  )
  await sleep(500)
  const allRows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  log('Phase B 报文：', allRows.map((r) => r.slice(0, 60)).join(' || '))
  assert(allRows.some((r) => r.includes('DNS')), '未捕获到注入的 DNS 应答')
  assert(allRows.some((r) => r.includes('HTTP')), '未捕获到注入的 HTTP 请求')
  assert(allRows.some((r) => r.includes('TLS')), '未捕获到注入的 TLS ClientHello')
  assert(allRows.some((r) => r.includes('UDP')), '未捕获到注入的 UDP 报文')

  // DNS 深层过滤 + 协议树
  await dispInput.fill('dns.a == 93.184.216.34')
  await page.waitForTimeout(500)
  let viewRows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert(viewRows.length === 1 && viewRows[0].includes('DNS'), '显示过滤器 dns.a == 93.184.216.34 未生效')
  await page.locator('.capture-agent-dialog .capx-row').first().click()
  await page.waitForSelector('.capture-agent-dialog .pdp', { timeout: 6000 })
  let tree = (await page.locator('.capture-agent-dialog .pdp').innerText()).replace(/\s+/g, ' ')
  log('DNS 协议树片段：', tree.slice(0, 180))
  assert(tree.includes('域名系统 (DNS)') && tree.includes('回答 2') && tree.includes('93.184.216.34'), 'DNS 协议树内容不完整')

  // HTTP
  await dispInput.fill('http.host == example.com and http.request.method == GET')
  await page.waitForTimeout(500)
  viewRows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert(viewRows.length === 1 && viewRows[0].includes('HTTP'), '显示过滤器 http.host/http.request.method 未生效')
  await page.locator('.capture-agent-dialog .capx-row').first().click()
  await page.waitForTimeout(300)
  tree = (await page.locator('.capture-agent-dialog .pdp').innerText()).replace(/\s+/g, ' ')
  assert(tree.includes('HTTP 请求') && tree.includes('Host') && tree.includes('example.com'), 'HTTP 协议树内容不完整')

  // TLS
  await dispInput.fill('tls.handshake.extensions_server_name == example.com')
  await page.waitForTimeout(500)
  viewRows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert(viewRows.length === 1 && viewRows[0].includes('TLS'), '显示过滤器 tls.handshake.extensions_server_name 未生效')
  await page.locator('.capture-agent-dialog .capx-row').first().click()
  await page.waitForTimeout(300)
  tree = (await page.locator('.capture-agent-dialog .pdp').innerText()).replace(/\s+/g, ' ')
  log('TLS 协议树片段：', tree.slice(0, 200))
  assert(tree.includes('ClientHello') && tree.includes('SNI (server_name)') && tree.includes('example.com'), 'TLS 协议树未显示 SNI')
  await page.locator('.capture-agent-dialog .pdp-field.selectable', { hasText: 'SNI' }).first().click()
  await page.waitForTimeout(250)
  assert((await page.locator('.capture-agent-dialog .pdp-hex .hl').count()) > 0, 'TLS SNI 字段未高亮十六进制')
  await page.screenshot({ path: join(outDir, '56b-app-capture-tls.png') })

  // 追踪 UDP 流
  await dispInput.fill('udp.port == 9999')
  await page.waitForTimeout(500)
  viewRows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert(viewRows.length === 3, `udp.port == 9999 应匹配 3 条，实际 ${viewRows.length}`)
  await page.locator('.capture-agent-dialog .capx-row').first().click()
  await page.waitForSelector('.capture-agent-dialog .pdp', { timeout: 6000 })
  await page.locator('.capture-agent-dialog .pdp-bar-actions .pdp-btn', { hasText: '追踪流' }).click()
  await page.waitForSelector('.capture-agent-dialog .fsp', { timeout: 6000 })
  await page.waitForTimeout(300)
  const fspText = (await page.locator('.capture-agent-dialog .fsp').innerText()).replace(/\s+/g, ' ')
  log('追踪流片段：', fspText.slice(0, 200))
  assert(fspText.includes('追踪 UDP 流') && fspText.includes('40000') && fspText.includes('9999'), '追踪流标题未显示 5 元组信息')
  assert(fspText.includes('GET /hello') && fspText.includes('world') && fspText.includes('from follow'), '追踪流未重组出 3 个 UDP 载荷')
  await page.locator('.capture-agent-dialog .fsp-mode .el-radio-button', { hasText: '十六进制' }).click()
  await page.waitForTimeout(250)
  assert((await page.locator('.capture-agent-dialog .fsp-hexrow').count()) > 0, '追踪流十六进制模式无内容')
  await page.screenshot({ path: join(outDir, '58-app-capture-follow.png') })
  await page.locator('.capture-agent-dialog .fsp-btn', { hasText: '关闭' }).click()
  await page.waitForSelector('.capture-agent-dialog .pdp', { timeout: 5000 })
  await dispInput.fill('')
  await page.waitForTimeout(300)

  // 停止抓包并关闭
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '停止捕获' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.capture-agent-dialog .capx-state')?.textContent || '').includes('已结束'),
    null,
    { timeout: 15000 }
  )
  await page.locator('.capture-agent-dialog .capx-foot-btns .el-button', { hasText: '关闭' }).click()
  await page.waitForTimeout(400)
  log('应用内抓包 v2 验证通过')
} catch (err) {
  failed = true
  console.error('[capture2] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  if (app) {
    try {
      const w = app.windows()[0]
      if (w) await w.screenshot({ path: join(outDir, '99-capture2-failure.png') })
    } catch {
      /* 忽略 */
    }
  }
} finally {
  try {
    pc1?.socket.end()
  } catch {
    /* 忽略 */
  }
  try {
    pc2?.socket.end()
  } catch {
    /* 忽略 */
  }
  if (app) await app.close().catch(() => undefined)
  rmSync(exportPath, { force: true })
  process.exit(failed ? 1 : 0)
}
