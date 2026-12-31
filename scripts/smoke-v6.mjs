/**
 * v1.2.0 综合真机回归（只读 EVE，抓包会话结束后会停止）：
 * - 无线覆盖半径合理且可调；右键节点弹出卡片；无 Serial/POS 图例；无右侧常驻检查器
 * - 抓包 agent 1.4.2 十六进制节点号 tap 定位；线缆流量方向覆盖层
 * - 抓包 / 控制台缩小到右下角胶囊并可还原；控制台右键菜单
 * - EVE 412/90001 会话失效自动续期（不弹回登录页）
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-v6.mjs
 */
import { _electron as electron } from 'playwright-core'
import axios from 'axios'
import https from 'node:https'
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
const log = (...args) => console.log('[v6]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let app
let page
let captureStarted = false
let failed = false

try {
  app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env } })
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
  assert((await page.locator('.console-dock').count()) === 0, '底栏控制台仍被挂载')
  log('底栏控制台已移除：通过')

  // 打开华为无线/防火墙实验
  for (const name of ['Caigou', 'Huawei', 'Huawei ICT Competition_YunShan OS']) {
    await page.locator('.sb-item.folder', { hasText: name }).first().click()
    await sleep(250)
  }
  await page.locator('.sb-item.lab', { hasText: '2019-2020 Huawei ICT Competition China' }).first().click()
  await page.waitForSelector('.lab-workspace', { timeout: 30000 })
  await sleep(900)
  assert((await page.locator('.inspector-floating').count()) === 0, '未选节点时仍显示检查器卡片')
  const legend = await page.locator('.canvas-legend').innerText()
  assert(!legend.includes('Serial') && !legend.includes('POS'), `图例仍含 Serial/POS：${legend}`)
  log('画布图例与检查器：通过')

  // 无线覆盖大小
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '无线' }).click()
  await sleep(300)
  const kernel = page.frameLocator('.kernel-frame')
  const radii = await kernel.locator('#wireless-overlay circle.wl-ring').evaluateAll((els) =>
    els.map((el) => Number(el.getAttribute('r')))
  )
  assert(radii.length > 0 && Math.max(...radii) < 300, `无线覆盖环过大：${JSON.stringify(radii)}`)
  assert((await page.locator('.wireless-scale').count()) === 1, '缺少无线范围选择器')
  await page.locator('.wireless-scale .el-select__wrapper').click()
  await page.locator('.el-select-dropdown__item:visible', { hasText: '紧凑' }).click()
  await sleep(250)
  const compactRadii = await kernel.locator('#wireless-overlay circle.wl-ring').evaluateAll((els) =>
    els.map((el) => Number(el.getAttribute('r')))
  )
  assert(Math.max(...compactRadii) < Math.max(...radii), '紧凑档未缩小覆盖环')
  log('无线覆盖半径：', radii.slice(0, 3), '-> 紧凑', compactRadii.slice(0, 3))

  // 右键节点 -> 卡片
  await kernel.locator('#world .topology-node[data-node-id]').first().click({ button: 'right' })
  await page.waitForSelector('.inspector-floating', { state: 'visible' })
  log('右键节点卡片：', (await page.locator('.inspector-floating h2').innerText()).trim())
  await page.locator('.inspector-floating .close-btn').click()
  await sleep(200)

  // 流量开关 + 抓包（节点 #24 huaweiusg6000，iface 1）
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '流量' }).click()
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '抓包' }).click()
  await page.waitForSelector('.capture-dialog', { state: 'visible' })
  await page.waitForSelector('.capx-badge.ok', { timeout: 15000 })
  const badge = await page.locator('.capx-badge.ok').innerText()
  assert(badge.includes('1.4.2'), `capture-agent 未升级：${badge}`)
  log('agent：', badge)
  const nodeSel = page.locator('.capture-dialog .capx-toolbar .el-select').first()
  await nodeSel.locator('.el-select__wrapper').click()
  const nodeOption = page.locator('.el-select-dropdown__item:visible', { hasText: '#24' })
  await nodeOption.first().click()
  await sleep(500)
  await page.locator('.capture-dialog .capx-toolbar .el-select').nth(1).locator('.el-select__wrapper').click()
  await page.locator('.el-select-dropdown__item:visible', { hasText: 'GE0/0/0' }).first().click()
  await page.getByRole('button', { name: '开始抓包' }).click()
  await sleep(2500)
  const capErr = (await page.locator('.capture-dialog').innerText()).includes('无法定位抓包接口')
  assert(!capErr, '抓包接口定位仍失败')
  captureStarted = true
  log('QEMU 十六进制节点号 tap 定位：通过')

  // 等待数据包出现并验证线缆流量方向覆盖层
  let flowShown = false
  for (let i = 0; i < 12; i++) {
    if ((await page.locator('.capx-row').count()) > 0) {
      await sleep(400)
      if ((await kernel.locator('#traffic-overlay .tf-line').count()) > 0) {
        flowShown = true
        break
      }
    }
    await sleep(500)
  }
  log('线缆流量方向覆盖层：', flowShown ? '已显示' : `当前链路暂无报文（捕获 ${await page.locator('.capx-row').count()} 包）`)
  await page.screenshot({ path: join(outDir, '86-capture-traffic-flow.png') })

  // 抓包缩小到胶囊并还原
  await page.locator('.capx-min').click()
  await page.waitForSelector('.capture-dialog', { state: 'hidden', timeout: 5000 })
  assert((await page.locator('.dock-capsule .capsule-pill', { hasText: '抓包' }).count()) === 1, '抓包胶囊未出现')
  await page.locator('.dock-capsule .capsule-pill', { hasText: '抓包' }).click()
  await page.waitForSelector('.capture-dialog', { state: 'visible' })
  log('抓包胶囊缩小/还原：通过')
  await page.getByRole('button', { name: '停止抓包' }).click().catch(() => {})
  captureStarted = false
  await page.locator('.capture-dialog .el-dialog__headerbtn').click()
  await sleep(250)

  // 打开独立控制台窗口 -> 右键菜单 -> 缩小到胶囊 -> 还原
  await kernel.locator('#world .topology-node[data-node-id]').first().dblclick()
  await sleep(1200)
  const consoleWin = app.windows().find((w) => w !== page)
  assert(consoleWin, '独立控制台窗口未打开')
  await consoleWin.locator('.cw-term').first().click({ button: 'right' })
  await consoleWin.locator('.term-menu').waitFor({ state: 'visible' })
  const menuText = await consoleWin.locator('.term-menu').innerText()
  assert(menuText.includes('复制') && menuText.includes('粘贴') && menuText.includes('全部选中'), `右键菜单不完整：${menuText}`)
  log('控制台右键菜单：通过')
  await consoleWin.locator('.cw-btn[title="缩小到右下角胶囊"]').click()
  await sleep(400)
  assert((await page.locator('.dock-capsule .capsule-pill', { hasText: '控制台' }).count()) === 1, '控制台胶囊未出现')
  await page.locator('.dock-capsule .capsule-pill', { hasText: '控制台' }).click()
  await sleep(500)
  assert(await consoleWin.locator('.console-window').isVisible(), '控制台窗口未还原')
  log('控制台胶囊缩小/还原：通过')

  // 模拟另一终端登录触发 412/90001，验证自动续期不弹回登录页
  const h = axios.create({
    baseURL: `${url.replace(/\/+$/, '')}/api`,
    proxy: false,
    httpsAgent: new https.Agent({ rejectUnauthorized: false }),
    validateStatus: () => true,
    timeout: 10000
  })
  const lr = await h.post('/auth/login', { username: user, password: pass, html5: '0' })
  assert(lr.data.status === 'success', '模拟登录失败')
  await sleep(5000)
  assert(await page.locator('.shell').isVisible(), '412/90001 后仍被弹出到登录页')
  assert((await page.locator('.login').count()) === 0, '会话失效后显示登录页')
  log('412/90001 自动续期：通过（未弹回登录页）')

  assert(errors.length === 0, `页面脚本错误：${errors.join(' | ')}`)
  log('全部通过')
} catch (err) {
  failed = true
  log('FAILED', err)
  if (page) await page.screenshot({ path: join(outDir, '89-v6-fail.png') }).catch(() => {})
} finally {
  if (app && page && captureStarted) {
    await page.evaluate(() => window.eve.capture.stopAgent('')).catch(() => undefined)
  }
  if (app) await app.close().catch(() => {})
}
process.exit(failed ? 1 : 0)
