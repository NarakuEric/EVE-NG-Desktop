// 实验级全局抓包回归（真机可选）：
//   EVE_URL=https://10.255.255.5 EVE_USER=... EVE_PASS=... EVE_LAB_UUID=... EVE_LAB_PATH=... \
//     node scripts/smoke-agent-global.mjs
// 需要 EVE 主机安装 capture-agent 1.5.0+ 且目标实验有运行中的节点。
import axios from 'axios'
import https from 'node:https'
import WebSocket from 'ws'

const BASE = process.env.EVE_URL || ''
const USER = process.env.EVE_USER || ''
const PASS = process.env.EVE_PASS || ''
const LAB_UUID = process.env.EVE_LAB_UUID || ''
const LAB_PATH = process.env.EVE_LAB_PATH || ''
if (!BASE || !USER || !PASS || !LAB_UUID) {
  console.error('需要 EVE_URL / EVE_USER / EVE_PASS / EVE_LAB_UUID')
  process.exit(2)
}

const jar = new Map()
const http = axios.create({
  baseURL: BASE.replace(/\/+$/, '') + '/api',
  httpsAgent: new https.Agent({ rejectUnauthorized: false }),
  proxy: false,
  validateStatus: () => true,
  timeout: 20000
})
http.interceptors.request.use((c) => {
  if (jar.size) c.headers.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ')
  return c
})
http.interceptors.response.use((res) => {
  const sc = res.headers['set-cookie']
  if (sc) {
    for (const line of Array.isArray(sc) ? sc : [sc]) {
      const pair = String(line).split(';')[0]
      const eq = pair.indexOf('=')
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
  }
  return res
})
const cookie = () => [...jar].map(([k, v]) => k + '=' + v).join('; ')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const check = (cond, msg) => {
  if (!cond) throw new Error(msg)
}

const login = await http.post('/auth/login', { username: USER, password: PASS, html5: '1' })
check(login.data?.status === 'success', `登录失败：${login.data?.message || login.status}`)

const health = await http.get('/capture-web/v1/health')
check(health.status === 200 && health.data?.features?.global, 'capture-agent 未启用全局抓包（需 1.5.0+）')

const start = await http.post('/capture-web/v1/global/start', {
  labId: LAB_UUID,
  labPath: LAB_PATH,
  filter: ''
})
check(start.status === 200 && start.data?.data?.global, `全局抓包启动失败：${JSON.stringify(start.data)}`)
const session = start.data.data
check(session.tapCount > 0, '没有可用 tap')
console.log('[global] started', session.id, 'taps', session.tapCount, 'setupMs', session.setupMs)

let received = 0
let withTapMeta = 0
const wsUrl = BASE.replace(/^http/i, 'ws').replace(/\/+$/, '') + `/api/capture-web/ws/capture/${session.id}`
const ws = new WebSocket(wsUrl, { headers: { Cookie: cookie() }, rejectUnauthorized: false })
ws.on('message', (raw) => {
  let msg = {}
  try {
    msg = JSON.parse(String(raw))
  } catch {
    return
  }
  if (msg.type !== 'packets') return
  for (const item of msg.items || []) {
    received++
    if (item.nodeId && item.ifaceId !== undefined && item.tap) withTapMeta++
  }
})
await sleep(3000)
const pcap = await http.get(`/capture-web/v1/capture/${session.id}/pcap`, { responseType: 'arraybuffer' })
check(pcap.status === 200 && pcap.data?.byteLength > 24, 'pcap 导出失败')
check(Buffer.from(pcap.data).readUInt32LE(0) === 0xa1b2c3d4, 'pcap 文件头无效')
const stop = await http.delete(`/capture-web/v1/capture/${session.id}`)
check(stop.status === 200, '停止全局抓包失败')
try {
  ws.close()
} catch {
  /* ignore */
}
console.log('[global] OK', {
  tapCount: session.tapCount,
  received,
  withTapMeta,
  pcapBytes: pcap.data.byteLength,
  packets: stop.data?.data?.packets
})
process.exit(0)
