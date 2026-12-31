/**
 * 真实服务器冒烟测试（不写入项目文件，只在 logs/ 下保存截图）。
 * 用法：
 *   EVE_URL=https://10.255.255.5 EVE_USER=xxx EVE_PASS=xxx node scripts/smoke.mjs [实验路径]
 * 可选环境变量：
 *   EVE_SMOKE_LAB  例如 Caigou/Huawei/finance-backbone-srv6_policy_AR6700.unl
 *   EVE_SMOKE_CONSOLE=1  选中运行中 telnet 节点后尝试打开控制台并截图
 *   EVE_SMOKE_ACTIONS=1  在一次性测试实验上走「全部启动 → 打开控制台 → 全部停止 → 导出 → 擦除配置」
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
const labPath = process.argv[2] || process.env.EVE_SMOKE_LAB || ''
const testConsole = process.env.EVE_SMOKE_CONSOLE === '1'
const actionsMode = process.env.EVE_SMOKE_ACTIONS === '1'

function log(...args) {
  console.log('[smoke]', ...args)
}

async function waitToast(page, text, timeout = 20000) {
  await page.waitForFunction(
    (needle) =>
      [...document.querySelectorAll('.el-message')].some(
        (el) => (el.textContent || '').includes(needle)
      ),
    text,
    { timeout }
  )
}

async function runActions(page, frame) {
  log('开始节点控制流程验证（仅用于一次性测试实验）')
  const summaryText = () => page.locator('.summary-pill').innerText().catch(() => '')

  await page.locator('.lab-head .lab-actions .el-button', { hasText: '全部启动' }).click()
  const confirmAll = page.locator('.el-message-box__btns .el-button--primary')
  if (await confirmAll.isVisible().catch(() => false)) await confirmAll.click()
  await page.waitForFunction(
    () => (document.querySelector('.summary-pill')?.textContent || '').includes('全部运行中'),
    null,
    { timeout: 120000 }
  )
  await page.waitForTimeout(700)
  await page.screenshot({ path: join(outDir, '05-all-running.png') })
  log('全部启动完成：', (await summaryText()).replace(/\s+/g, ' '))

  const boxes = frame.locator('.topology-node:not(.topology-network)')
  await boxes.first().click()
  await page.waitForTimeout(500)
  await page.locator('.inspector .action-grid .el-button', { hasText: '打开控制台' }).click()
  await page.waitForSelector('.console-dock', { timeout: 15000 })
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.console-dock')).display !== 'none',
    null,
    { timeout: 10000 }
  )
  await page.waitForTimeout(3500)
  await page.screenshot({ path: join(outDir, '06-console.png') })
  const termText = await page
    .locator('.terminal-pane .xterm-rows') 
    .first()
    .innerText()
    .catch(() => '')
  log('控制台输出片段：', termText.replace(/\s+/g, ' ').trim().slice(0, 160) || '(空)')
  await page.locator('.console-dock .dock-tab .tab-close').first().click()
  await page.waitForTimeout(500)

  await page.locator('.lab-head .lab-actions .el-button', { hasText: '全部停止' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.summary-pill')?.textContent || '').includes('全部已停止'),
    null,
    { timeout: 90000 }
  )
  await page.waitForTimeout(600)
  log('全部停止完成：', (await summaryText()).replace(/\s+/g, ' '))

  await boxes.first().click()
  await page.waitForTimeout(500)
  await page.locator('.inspector .action-grid .el-button', { hasText: '导出配置' }).click()
  await waitToast(page, '导出')
  log('单节点导出配置成功')

  await page.locator('.inspector .action-grid .el-button', { hasText: '擦除配置' }).click()
  await page.waitForSelector('.el-message-box__btns', { timeout: 8000 })
  await page.locator('.el-message-box__btns .el-button', { hasText: '擦除配置' }).click()
  await waitToast(page, '擦除')
  log('单节点擦除配置成功')
  await page.waitForTimeout(900)
  await page.screenshot({ path: join(outDir, '07-actions-done.png') })
}

const app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env } })
app.process().stderr?.on('data', (chunk) => {
  const text = String(chunk).trim()
  if (text) console.log('[main:stderr]', text)
})

const page = await app.firstWindow()
page.on('console', (msg) => {
  if (msg.type() === 'error' || msg.type() === 'warning') log(`renderer:${msg.type()}`, msg.text())
})
page.on('pageerror', (err) => log('pageerror', err.message))

let failed = false
try {
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.screenshot({ path: join(outDir, '01-login.png') })

  await page.locator('input[placeholder="https://192.168.1.100"]').fill(url)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(user)
  await page.locator('input[placeholder="登录密码"]').fill(pass)
  const remember = page.locator('.login .el-checkbox').first()
  if (await remember.evaluate((el) => el.classList.contains('is-checked')).catch(() => false)) {
    await remember.click()
  }
  await page.getByRole('button', { name: '连接服务器' }).click()

  try {
    await page.waitForSelector('.shell', { timeout: 30000 })
  } catch (err) {
    const alert = await page.locator('.login .el-alert__title').innerText().catch(() => '')
    await page.screenshot({ path: join(outDir, '01-login-failed.png') })
    throw new Error(`登录失败：${alert || (err instanceof Error ? err.message : String(err))}`)
  }

  await page.waitForFunction(
    () =>
      !!document.querySelector('.sidebar .sb-state') ||
      document.querySelectorAll('.sidebar .sb-item').length > 0,
    null,
    { timeout: 15000 }
  )
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(outDir, '02-dashboard.png') })
  log('已登录，侧边栏条目：', await page.locator('.sidebar .sb-item').count())

  if (!labPath) {
    log('未指定实验路径，跳过实验页验证')
  } else {
    const parts = labPath.split('/').filter(Boolean)
    await page.locator('.sidebar .crumb').first().click()
    await page.waitForTimeout(500)
    for (const part of parts.slice(0, -1)) {
      const folder = page.locator('.sidebar .sb-item.folder', { hasText: part }).first()
      await folder.waitFor({ timeout: 12000 })
      await folder.click()
      await page.waitForTimeout(500)
    }
    const labTitle = parts[parts.length - 1].replace(/\.unl$/i, '')
    const lab = page.locator('.sidebar .sb-item.lab', { hasText: labTitle }).first()
    await lab.waitFor({ timeout: 12000 })
    await lab.click()
    await page.waitForSelector('.lab-workspace', { timeout: 20000 })

    await page.waitForFunction(
      () =>
        !!document.querySelector('.lab-workspace .lab-state') ||
        document.querySelectorAll('.topology-pane').length > 0,
      null,
      { timeout: 45000 }
    )
    const stateError = await page.locator('.lab-workspace .state-card.error p').innerText().catch(() => '')
    if (stateError) {
      await page.screenshot({ path: join(outDir, '03-lab-error.png') })
      throw new Error(`实验加载失败：${stateError}`)
    }
    await page.waitForFunction(
      () => !document.querySelector('.canvas-mask'),
      null,
      { timeout: 45000 }
    )
    await page.waitForTimeout(900)
    await page.screenshot({ path: join(outDir, '03-lab.png') })

    const frame = page.frameLocator('iframe.kernel-frame')
    const nodeBoxes = frame.locator('.topology-node:not(.topology-network)')
    const count = await nodeBoxes.count()
    log('渲染内核节点数：', count)
    const stats = await page.locator('.lab-workspace .chips').innerText().catch(() => '')
    log('实验统计：', stats.replace(/\s+/g, ' '))

    const firstBox = nodeBoxes.first()
    await firstBox.click()
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(outDir, '04-lab-node.png') })
    const inspectorName = await page.locator('.inspector .node-title h2').innerText().catch(() => '')
    log('检查器选中节点：', inspectorName, '| 内核高亮：', await firstBox.evaluate((el) => el.classList.contains('selected')))

    if (actionsMode) {
      await runActions(page, frame)
    }

    if (testConsole) {
      const openButton = page.locator('.inspector .action-grid .el-button', { hasText: '打开控制台' })
      if (await openButton.isEnabled()) {
        await openButton.click()
        await page.waitForSelector('.console-dock', { timeout: 15000 })
        await page.waitForTimeout(2500)
        await page.screenshot({ path: join(outDir, '05-console.png') })
        log('控制台标签数：', await page.locator('.console-dock .dock-tab').count())
      } else {
        log('当前选中节点不可用控制台（未运行或非 telnet），跳过')
      }
    }
  }
  log('SMOKE OK')
} catch (err) {
  failed = true
  log('SMOKE FAILED:', err instanceof Error ? err.message : String(err))
  await page.screenshot({ path: join(outDir, '99-failure.png') }).catch(() => {})
} finally {
  await app.close().catch(() => {})
}
process.exit(failed ? 1 : 0)
