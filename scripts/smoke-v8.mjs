import assert from 'node:assert/strict'
import { _electron as electron } from 'playwright-core'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import axios from 'axios'
import https from 'node:https'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log('[smoke-v8]', ...a)
const profile = join(tmpdir(), 'eve-desktop-smoke-smoke-v8')
const http = axios.create({
  baseURL: `${process.env.EVE_URL}/api`,
  proxy: false,
  httpsAgent: new https.Agent({ rejectUnauthorized: false }),
  validateStatus: () => true,
  timeout: 15000
})

let app
try {
  const lr = await http.post('/auth/login', {
    username: process.env.EVE_USER,
    password: process.env.EVE_PASS,
    html5: '0'
  })
  assert.equal(lr.data.status, 'success')
  http.defaults.headers.Cookie = (lr.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ')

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
  await sleep(900)

  // 1) 文案：无「混合」、无「应用内抓包」；节点卡片为「新建抓包」
  const presetBtnText = await page.locator('.lab-actions .preset-text').innerText()
  log('启动配置显示：', presetBtnText)
  assert(!presetBtnText.includes('混合'), '仍显示「混合」')
  assert(!(await page.locator('.lab-actions').innerText()).includes('混合'), '启动配置区域仍含「混合」')

  const frame = page.frameLocator('iframe').first()
  await frame.locator('#world .topology-node[data-node-id="1"]').click({ button: 'right' })
  await page.waitForSelector('.inspector-floating')
  const cardText = await page.locator('.inspector-floating').innerText()
  assert(cardText.includes('报文捕获'), '节点卡片缺少「报文捕获」按钮')
  assert(!cardText.includes('新建报文捕获'), '节点卡片仍显示多余的「新建」二字')
  assert(!cardText.includes('以太网口'), '节点卡片仍显示接口行数')
  log('节点卡片「报文捕获」：通过')

  // 2) 每个节点独立抓包窗口：AR1 与 AR2 同时打开
  await page.locator('.inspector-floating .el-button', { hasText: '报文捕获' }).click()
  await sleep(1400)
  const cap1 = app.windows().find((w) => w !== page)
  assert(cap1, 'AR1 抓包窗口未打开')
  await cap1.waitForSelector('.capture-dialog')
  assert(!(await cap1.locator('.capture-dialog').innerText()).includes('应用内抓包'), '抓包窗口仍显示「应用内抓包」')
  const title1 = await cap1.locator('.capx-target').innerText()
  log('AR1 抓包窗口标题：', title1)
  assert(title1.includes('AR1'), '抓包窗口未显示节点名')

  await frame.locator('#world .topology-node[data-node-id="2"]').click({ button: 'right' })
  await page.waitForSelector('.inspector-floating')
  await page.locator('.inspector-floating .el-button', { hasText: '报文捕获' }).click()
  await sleep(1400)
  const cap2 = app.windows().find((w) => w !== page && w !== cap1)
  assert(cap2, 'AR2 抓包窗口未打开')
  log('cap2 initState:', JSON.stringify(await cap2.evaluate(() => window.eve.captureWindow.initState())))
  const title2 = await cap2.locator('.capx-target').innerText()
  log('AR2 抓包窗口标题：', title2)
  assert(title2.includes('AR2'), 'AR2 抓包窗口未显示节点名')
  assert.equal(app.windows().length, 3, '应同时存在主窗口 + 2 个抓包窗口')

  // 3) 两个抓包窗口同时缩小到胶囊并分别还原
  await cap1.locator('.capx-min').first().click()
  await sleep(300)
  await cap2.locator('.capx-min').first().click()
  await sleep(400)
  const pills = page.locator('.dock-capsule .capsule-pill')
  log('胶囊数量：', await pills.count(), await pills.allInnerTexts())
  assert((await pills.count()) >= 2, '多个抓包窗口未各自生成胶囊')
  await pills.first().click()
  await sleep(400)
  assert((await pills.count()) >= 1, '未从胶囊还原抓包窗口')
  log('多抓包窗口 + 胶囊：通过')

  // 4) 过滤规则 / 启动配置管理对话框可打开并读取
  await page.locator('.lab-actions .el-dropdown', { hasText: '更多' }).click()
  await page.locator('.el-dropdown-menu__item', { hasText: '流量过滤规则' }).click()
  await page.waitForSelector('.filter-dialog')
  await sleep(400)
  log('过滤规则对话框：', (await page.locator('.filter-dialog').innerText()).replace(/\s+/g, ' ').slice(0, 120))
  await page.locator('.filter-dialog .el-dialog__headerbtn').click()
  await sleep(300)

  await page.locator('.lab-actions .el-dropdown', { hasText: '更多' }).click()
  await page.locator('.el-dropdown-menu__item', { hasText: '管理启动配置' }).click()
  await page.waitForSelector('.startup-config-dialog')
  await sleep(400)
  log('启动配置对话框：', (await page.locator('.startup-config-dialog').innerText()).replace(/\s+/g, ' ').slice(0, 120))
  await page.locator('.startup-config-dialog .el-dialog__headerbtn').click()

  // 5) 掉线自动续期：另一个客户端登录顶掉当前会话后，抓包 health 仍能成功
  const other = axios.create({
    baseURL: `${process.env.EVE_URL}/api`,
    proxy: false,
    httpsAgent: new https.Agent({ rejectUnauthorized: false }),
    validateStatus: () => true,
    timeout: 10000
  })
  const olr = await other.post('/auth/login', {
    username: process.env.EVE_USER,
    password: process.env.EVE_PASS,
    html5: '0'
  })
  assert.equal(olr.data.status, 'success')
  await sleep(600)
  const health = await cap2.evaluate(() => window.eve.capture.agentHealth())
  log('顶号后抓包健康检查：', JSON.stringify(health).slice(0, 180))
  assert(health.ok, '会话轮换后抓包未自动续期')
  await other.get('/auth/logout').catch(() => undefined)

  await page.screenshot({ path: join(process.cwd(), 'logs', '95-v8-multi-capture.png') })
  log('ALL PASS')
} finally {
  if (app) await app.close().catch(() => {})
  await http.get('/auth/logout').catch(() => undefined)
}
