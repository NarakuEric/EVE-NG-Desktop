/**
 * v2 界面验证（只读实验，不改 EVE 节点位置）：
 * - 登录页控制台模式文案（Direct Console / HTML5 Console）、顶栏不再显示模式 chip
 * - 合并后的视图（拓扑 / 逻辑拓扑）与“拖动写回 EVE”提示、侧边栏双向收起展开
 * - 检查器按钮精简（无“独立窗口”）、无镜像行、清空→擦除配置文案
 * - 外观面板只保留主题/字体/字号（控制台模式只在登录页）
 * - 主题与字体设置（深空黑 / 字体 / 字号）
 * - 逻辑拓扑本地导入（通过拦截打开文件对话框）、重进后仍从本地读取、移除
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-v2.mjs <实验路径> <本地示例图片>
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
const sampleImage = process.argv[3] || process.env.EVE_SMOKE_IMAGE || ''
if (!url || !user || !pass || !labPath || !sampleImage) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS / 实验路径 / 本地图片路径')
  process.exit(2)
}
const log = (...args) => console.log('[v2]', ...args)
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

  // 1) 登录页：控制台模式文案
  await page.locator('.login .el-select').first().click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 8000 })
  await page.waitForTimeout(350)
  const modeOptions = (await page.locator('.el-select-dropdown__item:visible').allInnerTexts()).map((t) => t.trim())
  log('登录页控制台模式选项：', modeOptions.join(' / '))
  assert(modeOptions.includes('Direct Console'), '登录页缺少 Direct Console 选项')
  assert(modeOptions.includes('HTML5 Console'), '登录页缺少 HTML5 Console 选项')
  await page.locator('.el-select-dropdown__item:visible', { hasText: 'Direct Console' }).first().click()
  await page.waitForTimeout(300)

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

  // 2) 顶栏不再显示控制台模式 chip，新增外观设置入口
  assert((await page.locator('.mode-chip').count()) === 0, '顶栏仍显示控制台模式 chip')
  assert((await page.locator('.appearance-btn').count()) === 1, '顶栏缺少外观设置按钮')
  log('顶栏：已无控制台模式 chip，存在外观设置入口')

  // 3) 进入实验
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

  const viewTabs = (await page.locator('.view-switch .view-tab').allInnerTexts()).map((t) => t.trim())
  log('视图切换：', viewTabs.join(' / '), '| 激活：', await page.locator('.view-switch .view-tab.active').innerText())
  assert(viewTabs.join('/') === '拓扑/逻辑拓扑', '视图切换应只有 拓扑 / 逻辑拓扑')
  assert(viewTabs.length === 2, '视图数量不为 2')
  // 侧边栏可以收起也可以再展开（侧栏内折叠按钮 + 顶栏按钮）
  await page.locator('.sidebar .sb-collapse').click()
  await page.waitForTimeout(450)
  const sbCollapsed = await page.evaluate(() => {
    const el = document.querySelector('.sidebar')
    return { collapsed: el?.classList.contains('collapsed'), w: el?.getBoundingClientRect().width ?? -1 }
  })
  await page.locator('.topbar .sidebar-btn').click()
  await page.waitForTimeout(450)
  const sbExpanded = await page.evaluate(() => {
    const el = document.querySelector('.sidebar')
    return { collapsed: el?.classList.contains('collapsed'), w: el?.getBoundingClientRect().width ?? -1 }
  })
  log('侧边栏收起/展开：', JSON.stringify(sbCollapsed), '→', JSON.stringify(sbExpanded))
  assert(sbCollapsed.collapsed && sbCollapsed.w < 2, '侧边栏未收起')
  assert(!sbExpanded.collapsed && sbExpanded.w > 250, '侧边栏未重新展开')


  assert((await page.locator('.layout-banner').count()) === 0, '不应再显示拖动写回提示条')
  assert((await page.locator('.canvas-toolbar .lock-btn').count()) === 1, '缺少拓扑锁定按钮')
  log('画布：已移除写回提示条，存在锁定按钮')

  // 预配按钮当前值（该实验全部节点为默认配置）
  const presetText = (await page.locator('.lab-actions .preset-text').innerText()).trim()
  log('预配按钮：', presetText)
  assert(presetText !== '预配：混合预配', '初始预配不应显示混合预配')

  // 4) 该脚本只读验证：不在真实实验上拖动（拖动会写回 EVE），仅点击节点检查
  const frame = page.frames().find((f) => f.url().includes('topology-kernel'))
  assert(frame, '未找到拓扑内核 iframe')
  const nodeLoc = frame.locator('.topology-node:not(.topology-network)').first()

  // 单击节点选中并查看检查器按钮
  await nodeLoc.click()
  await page.waitForSelector('.inspector .node-title h2', { timeout: 8000 })
  await page.waitForTimeout(300)
  const gridText = (await page.locator('.inspector .action-grid').innerText()).replace(/\s+/g, ' ')
  log('检查器操作按钮：', gridText)
  assert(gridText.includes('打开控制台'), '检查器缺少打开控制台按钮')
  assert(!gridText.includes('独立窗口'), '检查器仍显示独立窗口按钮')
  assert(gridText.includes('擦除配置'), '检查器仍使用清空配置文案')
  const infoText = (await page.locator('.inspector .info-list').innerText()).replace(/\s+/g, ' ')
  assert(!infoText.includes('镜像'), '检查器仍显示镜像信息行')
  const tip = (await page.locator('.inspector .tip-box').innerText()).replace(/\s+/g, ' ')
  log('检查器提示：', tip.slice(0, 80))
  assert(tip.includes('Wipe') && tip.includes('不会改动实验预配'), '擦除配置提示文案未更新')
  await page.screenshot({ path: join(outDir, '40-topology-merged.png') })

  // 5) 主题与字体
  await page.locator('.appearance-btn').click()
  await page.waitForSelector('.appearance-panel', { timeout: 8000 })
  const panelLabels = (await page.locator('.appearance-panel .ap-label').allInnerTexts()).map((t) => t.trim())
  const panelSelects = await page.locator('.appearance-panel .el-select').count()
  log('外观面板：', panelLabels.join(' / '), '| 下拉数：', panelSelects)
  assert(!panelLabels.some((t) => t.includes('控制台模式')), '外观面板仍显示控制台模式')
  assert(panelSelects === 4, '外观面板应有 4 个下拉（界面字体/终端语法高亮/等宽字体/字号）')
  assert(panelLabels.includes('终端语法高亮'), '外观面板缺少终端语法高亮')
  const themeNames = (await page.locator('.appearance-panel .ap-theme-name').allInnerTexts()).map((t) => t.trim())
  log('可选主题：', themeNames.join(' / '))
  assert(themeNames.length >= 4, '主题数量不足 4 个')
  await page.locator('.appearance-panel .ap-theme', { hasText: '深空黑' }).click()
  await page.waitForTimeout(500)
  const darkState = await page.evaluate(() => {
    const root = document.documentElement
    const inspector = document.querySelector('.inspector')
    const head = document.querySelector('.lab-head')
    return {
      theme: root.dataset.theme,
      dark: root.classList.contains('dark'),
      inspectorBg: inspector ? getComputedStyle(inspector).backgroundColor : '',
      headBg: head ? getComputedStyle(head).backgroundColor : ''
    }
  })
  log('深空黑主题：', JSON.stringify(darkState))
  assert(darkState.theme === 'dark' && darkState.dark, '深色主题未生效')
  assert(!darkState.inspectorBg.includes('255, 255, 255'), '检查器背景仍为白色')

  // 字体 / 字号
  const selects = page.locator('.appearance-panel .el-select')
  await selects.nth(0).click()
  await page.locator('.el-select-dropdown__item:visible', { hasText: '宋体' }).first().click()
  await page.waitForTimeout(250)
  await selects.nth(2).click()
  await page.locator('.el-select-dropdown__item:visible', { hasText: 'Consolas' }).first().click()
  await page.waitForTimeout(250)
  await selects.nth(3).click()
  await page.locator('.el-select-dropdown__item:visible', { hasText: '15 px' }).first().click()
  await page.waitForTimeout(300)
  const fontState = await page.evaluate(() => {
    const root = document.documentElement
    return {
      sans: root.style.getPropertyValue('--font-sans'),
      mono: root.style.getPropertyValue('--font-mono'),
      size: root.style.getPropertyValue('--term-size')
    }
  })
  log('字体设置：', JSON.stringify(fontState))
  assert(fontState.sans.includes('SimSun'), '界面字体未切换为宋体')
  assert(fontState.mono.includes('Consolas'), '代码/终端字体未切换为 Consolas')
  assert(fontState.size === '15px', '终端字号未切换为 15px')
  await page.screenshot({ path: join(outDir, '41-dark-theme.png') })
  await page.keyboard.press('Escape')
  await page.mouse.click(500, 90)
  await page.waitForTimeout(300)

  // 深色主题下拓扑内核也跟随（内核文字/底色由主题消息设置）
  const kernelTheme = await frame.locator('body').evaluate((el) => ({
    dark: el.classList.contains('k-dark'),
    bg: getComputedStyle(document.documentElement).getPropertyValue('--k-bg').trim()
  }))
  log('内核主题：', JSON.stringify(kernelTheme))
  assert(kernelTheme.dark, '拓扑内核未切换到深色主题')

  // 6) 逻辑拓扑：本机导入、重进本地读取、移除
  await page.locator('.view-switch .view-tab', { hasText: '逻辑拓扑' }).click()
  await page.waitForSelector('.lt-view', { timeout: 10000 })
  await page.waitForFunction(() => !document.querySelector('.lt-view .lt-overlay'), null, { timeout: 10000 })
  const emptyVisible = await page.locator('.lt-empty').isVisible()
  log('逻辑拓扑空状态：', emptyVisible ? '是' : '否（已有本地图片）')
  assert(emptyVisible, '逻辑拓扑应显示空状态（本实验尚未导入）')

  // 拦截主进程打开文件对话框
  await app.evaluate(({ dialog }, imagePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [imagePath] })
  }, sampleImage)
  await page.locator('.lt-empty-actions .el-button', { hasText: '导入本地图片' }).click()
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.lt-image')
      return (
        document.querySelectorAll('.lt-tab').length >= 1 &&
        img &&
        img.complete &&
        img.naturalWidth > 0 &&
        !document.querySelector('.lt-view .lt-overlay')
      )
    },
    null,
    { timeout: 20000 }
  )
  await page.waitForTimeout(700)
  const imported = {
    tabs: (await page.locator('.lt-tab').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()),
    heading: (await page.locator('.lt-heading').innerText()).replace(/\s+/g, ' '),
    tag: await page.locator('.lt-tab-tag').first().innerText(),
    img: await page.locator('.lt-image').evaluate((el) => ({ w: el.naturalWidth, h: el.naturalHeight }))
  }
  log('本地导入结果：', JSON.stringify(imported))
  assert(imported.tabs.length === 1, '本地导入后应有 1 张图片')
  assert(imported.tag.includes('本地'), '本地导入的图片标签应为“本地”')
  assert(imported.img.w > 0, '本地导入图片未加载')
  await page.screenshot({ path: join(outDir, '42-logical-local.png') })

  // 切回拓扑再切回逻辑拓扑：应重新从本地读取（无需再导入）
  await page.getByRole('tab', { name: '拓扑', exact: true }).click()
  await page.waitForTimeout(600)
  await page.locator('.view-switch .view-tab', { hasText: '逻辑拓扑' }).click()
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.lt-image')
      return (
        document.querySelectorAll('.lt-tab').length === 1 &&
        img &&
        img.complete &&
        img.naturalWidth > 0 &&
        !document.querySelector('.lt-view .lt-overlay')
      )
    },
    null,
    { timeout: 15000 }
  )
  log('重新进入逻辑拓扑：从本地读取成功')

  // 移除本地图片，恢复空状态
  await page.locator('.lt-tool.danger').click()
  await page.waitForSelector('.el-message-box', { timeout: 8000 })
  await page.locator('.el-message-box__btns .el-button--primary').click()
  await page.waitForSelector('.lt-empty', { timeout: 8000 })
  log('移除本地逻辑拓扑后恢复空状态')

  // 切回拓扑视图并截一张最终图
  await page.getByRole('tab', { name: '拓扑', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('.canvas-mask'), null, { timeout: 30000 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(outDir, '43-final-topology.png') })

  log('全部检查通过')
} catch (err) {
  failed = true
  console.error('[v2] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  if (app) {
    try {
      const windows = app.windows()
      if (windows[0]) await windows[0].screenshot({ path: join(outDir, '99-v2-failure.png') })
    } catch {
      /* 忽略截图失败 */
    }
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  process.exit(failed ? 1 : 0)
}
