/**
 * 临时实验验证：
 * 1) 检查器只有一个「打开控制台」入口 → 底部控制台
 * 2) 底部控制台「弹出为独立窗口」→ 独立窗口「停靠回主窗口底栏」→ 底栏恢复并连上节点
 * 3) 预配切换：切换中显示「切换中…」不出现「混合预配」，结束后标签与实际 config 一致
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-console-preset.mjs <临时实验路径>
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
const labPath = process.argv[2] || process.env.EVE_SMOKE_LAB || ''
if (!url || !user || !pass || !labPath) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS / 实验路径')
  process.exit(2)
}
const log = (...args) => console.log('[console-preset]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

let app
let failed = false
try {
  app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env } })
  const page = await app.firstWindow()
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
  await page.waitForSelector('.view-switch', { timeout: 20000 })
  await page.waitForFunction(() => !document.querySelector('.canvas-mask'), null, { timeout: 45000 })
  await page.waitForTimeout(900)

  const frame = page.frames().find((f) => f.url().includes('topology-kernel'))
  const boxes = frame.locator('.topology-node:not(.topology-network)')

  // 1) 检查器 -> 打开控制台（底栏）
  await boxes.nth(0).click()
  await page.waitForSelector('.inspector .node-title h2', { timeout: 8000 })
  const gridButtons = (await page.locator('.inspector .action-grid').innerText()).replace(/\s+/g, ' ')
  log('检查器按钮：', gridButtons)
  assert(!gridButtons.includes('独立窗口'), '检查器不应再有独立窗口按钮')
  await page.locator('.inspector .action-grid .el-button', { hasText: '打开控制台' }).click()
  await page.waitForSelector('.console-dock', { timeout: 15000 })
  await page.waitForFunction(
    () => (document.querySelector('.console-dock .xterm-rows')?.textContent || '').includes('VPCS'),
    null,
    { timeout: 20000 }
  )
  log('底部控制台已连接：', (await page.locator('.console-dock .dock-tab .tab-name').first().innerText()).trim())

  // 2) 底部控制台弹出为独立窗口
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
  log('独立窗口标签：', (await cw.locator('.cw-tab .tab-name').allInnerTexts()).join(' / '))
  await cw.waitForTimeout(500)
  await cw.screenshot({ path: join(outDir, '50-console-window-dock.png') })

  // 3) 独立窗口停靠回底栏
  const closePromise = cw.waitForEvent('close', { timeout: 15000 }).catch(() => null)
  await cw.locator('button[title="停靠回主窗口底栏"]').click()
  await closePromise
  await page.waitForTimeout(800)
  await page.waitForSelector('.console-dock', { timeout: 15000 })
  await page.waitForFunction(
    () => {
      const dock = document.querySelector('.console-dock')
      if (!dock || !dock.offsetParent) return false
      return (
        document.querySelectorAll('.console-dock .dock-tab').length === 1 &&
        (document.querySelector('.console-dock .xterm-rows')?.textContent || '').includes('VPCS')
      )
    },
    null,
    { timeout: 20000 }
  )
  log('已停靠回底栏，标签：', (await page.locator('.console-dock .dock-tab .tab-name').allInnerTexts()).join(' / '), '| 应用窗口数：', app.windows().length)
  assert(app.windows().length === 1, '停靠后独立窗口应已关闭')
  await page.screenshot({ path: join(outDir, '51-console-docked-back.png') })

  // 4) 预配切换：0（未配置）→ 1（默认配置）
  const presetText = () => page.locator('.lab-actions .preset-text').innerText()
  log('切换前预配：', (await presetText()).trim())
  const switchPreset = async (label, expectText) => {
    await page.locator('.lab-actions button:has(.preset-text)').click()
    await page.waitForSelector('.el-dropdown-menu__item:visible', { timeout: 8000 })
    const items = (await page.locator('.el-dropdown-menu__item:visible').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
    const target = page.locator('.el-dropdown-menu__item:visible').filter({ hasText: label }).first()
    await target.click()
    await page.waitForSelector('.el-message-box', { timeout: 8000 })
    const boxText = (await page.locator('.el-message-box').innerText()).replace(/\s+/g, ' ')
    log('确认框片段：', boxText.slice(0, 110))
    assert(boxText.includes('启动预配') || boxText.includes('预配'), '确认框未说明预配')
    await page.locator('.el-message-box__btns .el-button--primary').click()
    const seen = []
    const start = Date.now()
    let ok = false
    while (Date.now() - start < 40000) {
      const text = (await presetText()).trim()
      if (seen[seen.length - 1] !== text) seen.push(text)
      if (text === expectText) {
        ok = true
        break
      }
      await page.waitForTimeout(120)
    }
    log(`切到「${label}」过程标签：`, seen.join(' → '))
    assert(ok, `预配切换后标签未变为 ${expectText}，实际 ${(await presetText()).trim()}`)
    assert(!seen.includes('预配：混合预配'), '切换过程中出现了“混合预配”')
    return items
  }
  await switchPreset('默认配置', '预配：默认配置（无预配）')
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(outDir, '52-preset-default.png') })
  await switchPreset('未配置', '预配：未配置')
  await page.waitForTimeout(500)

  // 刷新后仍一致
  await page.locator('.lab-actions .el-button', { hasText: '刷新' }).click()
  await page.waitForTimeout(1600)
  const afterRefresh = (await presetText()).trim()
  log('刷新后预配标签：', afterRefresh)
  assert(afterRefresh === '预配：未配置', '刷新后预配标签不一致')

  log('CONSOLE & PRESET OK')
} catch (err) {
  failed = true
  console.error('[console-preset] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  if (app) {
    try {
      const windows = app.windows()
      const w = windows[windows.length - 1]
      if (w) await w.screenshot({ path: join(outDir, '99-console-preset-failure.png') })
    } catch {
      /* 忽略 */
    }
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  process.exit(failed ? 1 : 0)
}
