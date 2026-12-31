import assert from 'node:assert/strict'
import { _electron as electron } from 'playwright-core'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log('[v9-filters]', ...a)
const profile = join(tmpdir(), 'eve-desktop-smoke-v9-filters')
const LAB = '/Caigou/Huawei/Huawei ICT Competition_YunShan OS/2019-2020 Huawei ICT Competition China.unl'

function icmpFrame(sM, dM, sI, dI, type, seq) {
  const mac = (s) => Buffer.from(s.split(':').map((x) => parseInt(x, 16)))
  const ip = (s) => Buffer.from(s.split('.').map(Number))
  const eth = Buffer.concat([mac(dM), mac(sM), Buffer.from([0x08, 0x00])])
  const h = Buffer.alloc(20)
  h[0] = 0x45; h[3] = 28; h[7] = 64; h[8] = 64; h[9] = 1
  ip(sI).copy(h, 12); ip(dI).copy(h, 16)
  let s = 0; for (let i = 0; i < 20; i += 2) s += h.readUInt16BE(i)
  while (s >> 16) s = (s & 0xffff) + (s >> 16)
  h.writeUInt16BE((~s) & 0xffff, 10)
  const c = Buffer.alloc(16)
  c[0] = type; c.writeUInt16BE(0x1234, 4); c.writeUInt16BE(seq, 6)
  Buffer.from('abcdefgh').copy(c, 8)
  let k = 0; for (let i = 0; i < c.length; i += 2) k += c.readUInt16BE(i)
  while (k >> 16) k = (k & 0xffff) + (k >> 16)
  c.writeUInt16BE((~k) & 0xffff, 2)
  return Buffer.concat([eth, h, c]).toString('base64')
}

let app
try {
  app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    cwd: process.cwd(),
    env: { ...process.env }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await page.waitForSelector('.login')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('.login')
  await page.locator('input[placeholder="https://192.168.1.100"]').fill(process.env.EVE_URL)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(process.env.EVE_USER)
  await page.locator('input[placeholder="登录密码"]').fill(process.env.EVE_PASS)
  await page.getByRole('button', { name: '连接服务器' }).click()
  await page.waitForSelector('.shell')
  for (const n of ['Caigou', 'Huawei', 'Huawei ICT Competition_YunShan OS']) {
    await page.locator('.sb-item.folder', { hasText: n }).first().click()
    await sleep(250)
  }
  await page.locator('.sb-item.lab', { hasText: '2019-2020 Huawei ICT Competition China' }).first().click()
  await page.waitForSelector('.lab-workspace')
  await sleep(1000)

  const filters = await page.evaluate((p) => window.eve.traffic.filters(p), LAB)
  log('EVE 过滤规则：', JSON.stringify(filters.data?.map((f) => `${f.title}:${f.expr}:${f.color}`)))
  assert(filters.ok && filters.data?.length, '实验中没有过滤规则')

  // 开启流量：连接 /traffic-ws?lab_id=...&tenant_id=...
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '流量' }).click()
  await sleep(1000)
  await page.evaluate(() => {
    window.__v9Matches = []
    window.eve.traffic.onMatches((m) => {
      window.__v9Matches.push(m)
    })
  })

  // 用报文捕获窗口的会话注入 ICMP 帧产生实验链路流量
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '报文捕获' }).click()
  await sleep(1300)
  const cap = app.windows().find((w) => w !== page)
  await cap.waitForSelector('.capture-dialog')
  await sleep(1500)
  log('capture health:', await cap.evaluate(() => window.eve.capture.agentHealth()))
  await cap.waitForSelector('.capx-badge.ok', { timeout: 15000 })
  await cap.locator('.capx-toolbar .el-select').first().locator('.el-select__wrapper').click()
  await cap.locator('.el-select-dropdown__item:visible', { hasText: 'AR1' }).first().click()
  await sleep(500)
  await cap.locator('.capx-toolbar .el-select').nth(1).locator('.el-select__wrapper').click()
  await cap.locator('.el-select-dropdown__item:visible', { hasText: 'GE0/0/1' }).first().click()
  await cap.getByRole('button', { name: '开始捕获' }).click()
  await sleep(1000)
  const sid = await cap.locator('.capx-body').getAttribute('data-session-id')
  assert(sid, '报文捕获会话未建立')
  const req = icmpFrame('50:03:00:01:00:02', '50:03:00:02:00:00', '12.1.1.1', '12.1.1.2', 8, 1)
  const rep = icmpFrame('50:03:00:02:00:00', '50:03:00:01:00:02', '12.1.1.2', '12.1.1.1', 0, 1)
  for (let i = 0; i < 6; i++) {
    await cap.evaluate(({ id, data }) => window.eve.capture.replay(id, { data }), { id: sid, data: i % 2 ? rep : req })
    await sleep(220)
  }
  await sleep(1500)
  const matches = await page.evaluate(() => window.__v9Matches)
  log('EVE /traffic-ws 命中次数：', matches.length)
  assert(matches.length > 0, 'EVE /traffic-ws 未推送过滤规则命中')
  const hitColors = matches.flatMap((m) => m.filters?.map((f) => f.color) || [])
  log('命中颜色：', [...new Set(hitColors)])
  const overlayColors = await page
    .frameLocator('iframe')
    .first()
    .locator('#traffic-overlay .tf-line')
    .evaluateAll((els) => els.map((e) => e.getAttribute('stroke')))
  log('线缆流光颜色：', overlayColors)
  assert(overlayColors.length > 0, '过滤规则命中未在线缆上渲染流光')
  await page.screenshot({ path: join(process.cwd(), 'logs', '97-v9-filter-hits.png') })
  log('FILTER RULES OK')
} finally {
  if (app) await app.close().catch(() => {})
}
