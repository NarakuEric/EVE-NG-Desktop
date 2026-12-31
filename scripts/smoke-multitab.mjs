/**
 * 控制台模式（Direct Console / HTML5 Console）与多标签独立控制台验证。
 * 仅用于已启动 VPCS 节点的临时实验。EVE_CONSOLE_MODE=direct|h5-only 选择登录页控制台模式。
 * 流程：底栏打开 PC1 → 弹出为独立窗口（1 标签）→ 底栏打开 PC2 再弹出（复用同一窗口，第 2 个标签）
 *      → 切标签 / 关闭单个标签 / 关闭最后一个标签自动关窗 → 重新打开新窗口
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... EVE_CONSOLE_MODE=h5-only node scripts/smoke-multitab.mjs <实验路径>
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
const mode = process.env.EVE_CONSOLE_MODE === 'h5-only' ? 'h5-only' : 'direct'
const labPath = process.argv[2] || process.env.EVE_SMOKE_LAB || ''
if (!url || !user || !pass || !labPath) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS / 实验路径')
  process.exit(2)
}
const log = (...args) => console.log('[multitab:' + mode + ']', ...args)
const tag = mode === 'h5-only' ? 'h5' : 'direct'

let app
let failed = false
try {
  app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env } })
  const page = await app.firstWindow()
  page.on('pageerror', (err) => log('pageerror', err.message))
  await page.waitForSelector('.login', { timeout: 20000 })

  // 选择控制台模式（登录页）
  await page.locator('.login .el-select').first().click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 8000 })
  const optionText = mode === 'h5-only' ? 'HTML5 Console' : 'Direct Console'
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click()
  log('登录页控制台模式：', optionText)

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
  if ((await page.locator('.mode-chip').count()) !== 0) throw new Error('顶栏不应再显示控制台模式 chip')
  log('顶栏：无控制台模式 chip')

  const parts = labPath.split('/').filter(Boolean)
  await page.locator('.sidebar .crumb').first().click()
  await page.waitForTimeout(500)
  for (const part of parts.slice(0, -1)) {
    const folder = page.locator('.sidebar .sb-item.folder', { hasText: part }).first()
    await folder.waitFor({ timeout: 12000 })
    await folder.click()
    await page.waitForTimeout(450)
  }
  const title = parts[parts.length - 1].replace(/\.unl$/i, '')
  await page.locator('.sidebar .sb-item.lab', { hasText: title }).first().click()
  await page.waitForSelector('.lab-workspace', { timeout: 20000 })
  await page.waitForSelector('.view-switch', { timeout: 20000 })
  const topoActive = await page
    .getByRole('tab', { name: '拓扑', exact: true })
    .evaluate((el) => el.classList.contains('active'))
    .catch(() => false)
  if (!topoActive) {
    await page.getByRole('tab', { name: '拓扑', exact: true }).click()
    await page.waitForTimeout(500)
  }
  await page.waitForFunction(() => !document.querySelector('.canvas-mask'), null, { timeout: 45000 })
  await page.waitForTimeout(900)
  const frame = page.frames().find((f) => f.url().includes('topology-kernel'))
  const boxes = frame.locator('.topology-node:not(.topology-network)')

  // 1) 底栏打开 PC1
  await boxes.nth(0).click()
  await page.waitForSelector('.inspector .node-title h2', { timeout: 8000 })
  await page.locator('.inspector .action-grid .el-button', { hasText: '打开控制台' }).click()
  await page.waitForSelector('.console-dock', { timeout: 15000 })
  await page.waitForFunction(
    () => (document.querySelector('.console-dock .xterm-rows')?.textContent || '').includes('VPCS'),
    null,
    { timeout: 20000 }
  )
  const dockText = await page.locator('.console-dock .xterm-rows').first().innerText()
  log('底栏控制台输出：', dockText.replace(/\s+/g, ' ').trim().slice(0, 80))
  await page.screenshot({ path: join(outDir, `33-dock-console-${tag}.png`) })

  // 2) 弹出为独立窗口（1 个标签）
  const [cw] = await Promise.all([
    app.waitForEvent('window', { timeout: 15000 }),
    page.locator('.console-dock .dock-icon-btn[title="弹出为独立窗口"]').click()
  ])
  await cw.waitForSelector('.console-window', { timeout: 15000 })
  await cw.waitForFunction(
    () =>
      document.querySelectorAll('.cw-tab').length === 1 &&
      (document.querySelector('.cw-pane .xterm-rows')?.textContent || '').includes('VPCS'),
    null,
    { timeout: 20000 }
  )
  log('独立窗口打开，标签数：', await cw.locator('.cw-tab').count(), '| 应用窗口数：', app.windows().length)

  // 3) 底栏打开 PC2 再弹出：应复用同一窗口，成为第 2 个标签
  await boxes.nth(1).click()
  await page.waitForTimeout(500)
  await page.locator('.inspector .action-grid .el-button', { hasText: '打开控制台' }).click()
  await page.waitForSelector('.console-dock', { timeout: 15000 })
  await page.waitForFunction(
    () =>
      (document.querySelector('.console-dock .dock-tab .tab-name')?.textContent || '') === 'PC2' &&
      (document.querySelector('.console-dock .xterm-rows')?.textContent || '').includes('VPCS'),
    null,
    { timeout: 20000 }
  )
  await page.locator('.console-dock .dock-icon-btn[title="弹出为独立窗口"]').click()
  await cw.waitForFunction(
    () =>
      document.querySelectorAll('.cw-tab').length === 2 &&
      (document.querySelector('.cw-tab.active .tab-name')?.textContent || '') === 'PC2' &&
      (document.querySelector('.cw-pane:not([style*="display: none"]) .xterm-rows')?.textContent || '').includes('VPCS'),
    null,
    { timeout: 20000 }
  )
  const tabNames = (await cw.locator('.cw-tab .tab-name').allInnerTexts()).map((t) => t.trim())
  log('复用同一窗口后的标签：', tabNames.join(' / '), '| 应用窗口数：', app.windows().length)
  if (app.windows().length !== 2) throw new Error('第二个标签未复用同一独立窗口')
  await cw.waitForTimeout(1200)
  await cw.screenshot({ path: join(outDir, `34-multitab-console-${tag}.png`) })

  // 4) 切回第一个标签
  await cw.locator('.cw-tab').first().click()
  await cw.waitForTimeout(600)
  const activeName = (await cw.locator('.cw-tab.active .tab-name').innerText()).trim()
  log('切换后激活标签：', activeName)
  if (activeName !== 'PC1') throw new Error('切换标签失败')

  // 5) 关闭 PC1 标签，窗口保留且只剩 1 个标签
  await cw.locator('.cw-tab').first().locator('.tab-close').click()
  await cw.waitForFunction(() => document.querySelectorAll('.cw-tab').length === 1, null, { timeout: 10000 })
  log('关闭一个标签后剩余：', (await cw.locator('.cw-tab .tab-name').allInnerTexts()).join(' / '))

  // 6) 关闭最后一个标签，独立窗口应自动关闭
  const closePromise = cw.waitForEvent('close', { timeout: 10000 }).catch(() => null)
  await cw.locator('.cw-tab .tab-close').first().click({ timeout: 4000 }).catch(() => null)
  await closePromise
  await page.waitForTimeout(800)
  log('关闭最后一个标签后应用窗口数：', app.windows().length)
  if (app.windows().length !== 1) throw new Error('最后一个标签关闭后独立窗口未关闭')

  // 7) 再次打开独立窗口，应新建窗口
  await boxes.nth(0).click()
  await page.waitForTimeout(400)
  await page.locator('.inspector .action-grid .el-button', { hasText: '打开控制台' }).click()
  await page.waitForSelector('.console-dock', { timeout: 15000 })
  await page.waitForFunction(
    () => (document.querySelector('.console-dock .xterm-rows')?.textContent || '').includes('VPCS'),
    null,
    { timeout: 20000 }
  )
  const [cw2] = await Promise.all([
    app.waitForEvent('window', { timeout: 15000 }),
    page.locator('.console-dock .dock-icon-btn[title="弹出为独立窗口"]').click()
  ])
  await cw2.waitForSelector('.console-window', { timeout: 15000 })
  await cw2.waitForFunction(
    () => document.querySelectorAll('.cw-tab').length === 1 && (document.querySelector('.cw-pane .xterm-rows')?.textContent || '').includes('VPCS'),
    null,
    { timeout: 20000 }
  )
  log('重新打开独立窗口标签数：', await cw2.locator('.cw-tab').count())
  await cw2.locator('.cw-btn.close').click()
  await page.waitForTimeout(500)
  log('MULTITAB OK')
} catch (err) {
  failed = true
  log('MULTITAB FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  try {
    const pages = app.windows()
    const w = pages[pages.length - 1]
    if (w) await w.screenshot({ path: join(outDir, `99-multitab-failure-${tag}.png`) })
  } catch {
    /* 忽略 */
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  process.exit(failed ? 1 : 0)
}
