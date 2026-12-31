import { tmpdir } from 'node:os'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-ui-polish')

/**
 * UI 复核回归（只读，不创建/修改 EVE 实验）：
 * - 登录页移除冗余「非官方项目 · CC BY-NC-SA 4.0 · 不隶属 EVE-NG 官方」文案
 * - 关于 / 更新中心仅保留 Element Plus 自带的单一关闭按钮
 * - 默认目录为根目录 /
 * - 侧边栏跟随四套主题配色
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-ui-polish.mjs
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
const log = (...args) => console.log('[ui-polish]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

let app
let page
let failed = false

try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: root, env: { ...process.env } })
  page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  page.on('pageerror', (err) => log('pageerror', err.message))
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('.login', { timeout: 20000 })

  // 1. 登录页冗余文案已移除
  const heroFoot = await page.locator('.hero-foot').count()
  assert(heroFoot === 0, '登录页仍存在 .hero-foot')
  assert(!(await page.locator('.login').innerText()).includes('不隶属 EVE-NG 官方'), '登录页仍有非官方声明串')
  log('登录页冗余文案：已移除')

  // 2. 关于 / 更新中心关闭按钮各只有一个
  await page.getByRole('button', { name: '关于' }).first().click()
  await page.waitForSelector('.about-dialog', { state: 'visible' })
  await page.waitForTimeout(350)
  assert((await page.locator('.about-dialog .el-dialog__headerbtn').count()) === 1, '关于面板关闭按钮不止一个')
  assert((await page.locator('.about-dialog .about-close').count()) === 0, '关于面板仍存在自定义关闭按钮')
  assert((await page.locator('.about-dialog .el-button', { hasText: '关闭' }).count()) === 0, '关于面板底部仍有「关闭」按钮')
  await page.screenshot({ path: join(outDir, '80-about-single-close.png') })
  await page.locator('.about-dialog .el-dialog__headerbtn').click()
  await page.waitForSelector('.about-dialog', { state: 'hidden' })
  log('关于面板关闭按钮：单一')

  await page.getByRole('button', { name: '更新中心' }).first().click()
  await page.waitForSelector('.update-dialog', { state: 'visible' })
  await page.waitForTimeout(350)
  assert((await page.locator('.update-dialog .el-dialog__headerbtn').count()) === 1, '更新中心关闭按钮不止一个')
  assert((await page.locator('.update-dialog .uc-close').count()) === 0, '更新中心仍存在自定义关闭按钮')
  assert((await page.locator('.update-dialog .el-button', { hasText: '关闭' }).count()) === 0, '更新中心底部仍有「关闭」按钮')
  await page.screenshot({ path: join(outDir, '81-update-single-close.png') })
  await page.locator('.update-dialog .el-dialog__headerbtn').click()
  await page.waitForSelector('.update-dialog', { state: 'hidden' })
  log('更新中心关闭按钮：单一')

  // 3. 登录
  await page.locator('input[placeholder="https://192.168.1.100"]').fill(url)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(user)
  await page.locator('input[placeholder="登录密码"]').fill(pass)
  const remember = page.locator('.login .el-checkbox').first()
  if (await remember.evaluate((el) => el.classList.contains('is-checked')).catch(() => false)) {
    await remember.click()
  }
  await page.getByRole('button', { name: '连接服务器' }).click()
  await page.waitForSelector('.shell', { timeout: 30000 })
  await page.waitForTimeout(800)

  // 4. 默认目录为根目录
  const crumbs = await page.locator('.sb-path .crumb').allInnerTexts()
  assert(crumbs.length === 1 && crumbs[0] === '根目录', `默认目录不是根目录：${JSON.stringify(crumbs)}`)
  assert(await page.locator('.home-folder').innerText().then((t) => t.includes('/')), '首页未显示默认目录')
  log('默认目录：', JSON.stringify(crumbs))

  // 5. 侧边栏跟随主题
  const sidebarStyle = () =>
    page.locator('.sidebar').evaluate((el) => ({
      bg: getComputedStyle(el).backgroundImage,
      color: getComputedStyle(el).color
    }))
  const results = {}
  for (const [theme, label, expectLight] of [
    ['light', '极简白', true],
    ['dark', '深空黑', false],
    ['ocean', '海盐', true],
    ['warm', '暖砂', true]
  ]) {
    await page.locator('.appearance-btn').click()
    await page.waitForSelector('.appearance-popper:visible', { timeout: 8000 })
    await page.locator('.ap-theme', { hasText: label }).first().click()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(180)
    const info = await sidebarStyle()
    const [r, g, b] = (info.color.match(/\d+/g) || []).map(Number)
    const isLight = r * 0.299 + g * 0.587 + b * 0.114 < 140
    results[theme] = info
    assert(expectLight ? isLight : !isLight, `${theme} 主题侧栏配色未跟随：${JSON.stringify(info)}`)
    await page.screenshot({ path: join(outDir, `82-sidebar-${theme}.png`) })
  }
  assert(new Set(Object.values(results).map((v) => v.bg)).size === 4, '四套主题侧栏背景没有区分')
  log('侧边栏主题配色：', JSON.stringify(results, null, 2))

  // 还原极简白主题
  await page.locator('.appearance-btn').click()
  await page.locator('.ap-theme', { hasText: '极简白' }).first().click()
  await page.keyboard.press('Escape')

  log('全部通过')
} catch (err) {
  failed = true
  log('FAILED', err)
  if (page) await page.screenshot({ path: join(outDir, '89-ui-polish-fail.png') }).catch(() => {})
} finally {
  if (app) await app.close().catch(() => {})
}
process.exit(failed ? 1 : 0)
