/**
 * v4 界面验证（临时实验，含 Image information 描述与 Serial/POS 接口）：
 * - 外观/顶栏/侧栏/拓扑工具栏/逻辑拓扑按钮全部为 Element Plus 组件
 * - 实验说明不显示 Image information；无写回提示条
 * - Serial 与 POS 接口标签颜色不同
 * - 拓扑锁定后拖动不生效，解锁后可拖动并写回 EVE（刷新保持）
 * - 底栏控制台浮层不改变拓扑画布尺寸与视角
 * - 独立控制台窗口标题栏可拖动区域
 * - 控制台终端厂商语法高亮（Cisco 自动识别）
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-v4.mjs <临时实验路径>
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
const log = (...args) => console.log('[v4]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let app
let page
let failed = false
try {
  app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env } })
  page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  page.on('pageerror', (err) => log('pageerror', err.message))
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('.login', { timeout: 20000 })

  // 登录（Direct Console）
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
  await page.waitForTimeout(800)

  // 外观按钮必须是 Element Plus 按钮（不再出现 Windows 原生按钮样式）
  const appearanceInfo = await page.locator('.appearance-btn').evaluate((el) => ({
    tag: el.tagName,
    cls: el.className,
    bg: getComputedStyle(el).backgroundColor,
    border: getComputedStyle(el).borderTopWidth
  }))
  log('外观按钮：', JSON.stringify(appearanceInfo))
  assert(String(appearanceInfo.cls).includes('el-button'), '外观按钮不是 Element Plus 按钮')
  const nativeButtons = await page.evaluate(() =>
    [...document.querySelectorAll('button')].filter((el) => !el.classList.contains('el-button')).length
  )
  assert(nativeButtons === 0, `仍有 ${nativeButtons} 个非 Element Plus 按钮`)
  await page.screenshot({ path: join(outDir, '60-topbar-elbuttons.png') })

  // 进入临时实验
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
  await page.waitForFunction(() => !document.querySelector('.canvas-mask'), null, { timeout: 45000 })
  await page.waitForTimeout(900)

  // 1) Image information 描述不显示
  const descCount = await page.locator('.lab-desc').count()
  const headText = (await page.locator('.lab-head').innerText()).replace(/\s+/g, ' ')
  log('实验头部：', headText.slice(0, 120))
  assert(descCount === 0 && !headText.includes('Image information'), '实验说明仍显示 Image information')
  assert((await page.locator('.layout-banner').count()) === 0, '仍显示拖动写回提示条')
  assert((await page.locator('.view-switch .view-tab.el-button').count()) === 2, '视图切换不是 Element Plus 按钮')

  // 2) 接口标签配色（Serial / POS）
  const frame = page.frames().find((f) => f.url().includes('topology-kernel'))
  assert(frame, '未找到拓扑内核 iframe')
  await page.waitForTimeout(600)
  const labels = await frame.locator('.eve-interface').evaluateAll((els) =>
    els.map((el) => ({
      text: (el.textContent || '').trim(),
      cls: el.className,
      color: getComputedStyle(el).color,
      border: getComputedStyle(el).borderTopColor
    }))
  )
  log('接口标签：', JSON.stringify(labels))
  const serialLabel = labels.find((l) => /^s\d/i.test(l.text))
  const posLabel = labels.find((l) => /^pos\d/i.test(l.text))
  const ethLabel = labels.find((l) => /^e\d/i.test(l.text))
  assert(serialLabel && serialLabel.cls.includes('iface-serial'), 'Serial 接口标签未分类')
  assert(posLabel && posLabel.cls.includes('iface-pos'), 'POS 接口标签未分类（检查接口是否被 EVE 保留）')
  assert(serialLabel.color !== posLabel.color && serialLabel.color !== ethLabel.color, 'Serial/POS/以太网接口颜色未区分')
  await page.screenshot({ path: join(outDir, '61-topology-labels-lock.png') })

  // 3) 锁定后无法拖动，解锁后可以拖动并写回
  const lockBtn = page.locator('.canvas-toolbar .lock-btn')
  assert((await lockBtn.count()) === 1, '缺少锁定按钮')
  await lockBtn.click()
  await page.waitForTimeout(250)
  assert((await lockBtn.innerText()).includes('已锁定'), '锁定按钮文案未切换')
  const readNodeStyle = async (index = 0) => {
    const el = frame.locator('.topology-node:not(.topology-network)').nth(index)
    return el.evaluate((node) => ({
      left: Math.round(parseFloat(node.style.left)),
      top: Math.round(parseFloat(node.style.top))
    }))
  }
  const nodeBox = await frame.locator('.topology-node:not(.topology-network)').first().boundingBox()
  assert(nodeBox, '无法获取节点位置')
  const lockedBefore = await readNodeStyle(0)
  await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(nodeBox.x + nodeBox.width / 2 + 70, nodeBox.y + nodeBox.height / 2 + 40, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(700)
  const lockedAfter = await readNodeStyle(0)
  log('锁定拖动：', JSON.stringify(lockedBefore), '→', JSON.stringify(lockedAfter))
  assert(lockedAfter.left === lockedBefore.left && lockedAfter.top === lockedBefore.top, '锁定状态下节点仍被拖动')

  await lockBtn.click()
  await page.waitForTimeout(250)
  assert((await lockBtn.innerText()).trim() === '锁定', '解锁按钮文案未切换')
  const unlockedBefore = await readNodeStyle(0)
  const box2 = await frame.locator('.topology-node:not(.topology-network)').first().boundingBox()
  await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2)
  await page.mouse.down()
  await page.mouse.move(box2.x + box2.width / 2 + 64, box2.y + box2.height / 2 + 30, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(1500)
  const unlockedAfter = await readNodeStyle(0)
  log('解锁拖动：', JSON.stringify(unlockedBefore), '→', JSON.stringify(unlockedAfter))
  assert(unlockedAfter.left !== unlockedBefore.left || unlockedAfter.top !== unlockedBefore.top, '解锁后节点未移动')
  // 锁定状态按实验持久化：锁定后刷新页面（重新进入实验）应仍然锁定
  await lockBtn.click()
  await page.waitForTimeout(200)
  await page.locator('.lab-actions .el-button', { hasText: '刷新' }).click()
  await page.waitForFunction(() => !document.querySelector('.canvas-mask'), null, { timeout: 45000 })
  await page.waitForTimeout(700)
  assert((await page.locator('.canvas-toolbar .lock-btn').innerText()).includes('已锁定'), '锁定状态未持久化')
  await page.locator('.canvas-toolbar .lock-btn').click()
  await page.waitForTimeout(200)

  // 4) 外观面板：Element Plus 按钮 + 终端高亮下拉
  await page.locator('.appearance-btn').click()
  await page.waitForSelector('.appearance-panel', { timeout: 8000 })
  await page.waitForTimeout(450)
  const labelsInPanel = (await page.locator('.appearance-panel .ap-label').allInnerTexts()).map((t) => t.trim())
  log('外观面板标签：', labelsInPanel.join(' / '))
  assert(labelsInPanel.includes('终端语法高亮'), '外观面板缺少终端语法高亮设置')
  assert((await page.locator('.appearance-panel .ap-theme.el-button').count()) >= 4, '主题选项不是 Element Plus 按钮')
  await page.screenshot({ path: join(outDir, '62-appearance-highlight.png') })
  await page.keyboard.press('Escape')
  await page.mouse.click(520, 100)
  await page.waitForTimeout(300)

  // 5) 启动 R1，打开控制台，验证底栏浮层不影响拓扑 + 终端高亮 + 独立窗口拖动区域
  await frame.locator('.topology-node:not(.topology-network)').first().click()
  await page.waitForSelector('.inspector .node-title h2', { timeout: 8000 })
  const startState = (await page.locator('.inspector .state-text').innerText()).trim()
  if (!startState.includes('运行中')) {
    await page.locator('.inspector .action-grid .el-button', { hasText: '启动节点' }).click()
    await page.waitForFunction(
      () => (document.querySelector('.inspector .state-text')?.textContent || '').includes('运行中'),
      null,
      { timeout: 45000 }
    )
    log('R1 已启动')
  } else {
    log('R1 已在运行中')
  }
  const canvasBefore = await page.evaluate(() => {
    const pane = document.querySelector('.canvas-pane')
    const iframe = document.querySelector('.kernel-frame')
    const r = pane?.getBoundingClientRect()
    const f = iframe?.getBoundingClientRect()
    return {
      pane: r ? { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) } : null,
      iframe: f ? { w: Math.round(f.width), h: Math.round(f.height), top: Math.round(f.top) } : null
    }
  })
  await page.locator('.inspector .action-grid .el-button', { hasText: '打开控制台' }).click()
  await page.waitForSelector('.console-dock', { timeout: 15000 })
  await page.waitForTimeout(1200)
  const canvasAfter = await page.evaluate(() => {
    const pane = document.querySelector('.canvas-pane')
    const iframe = document.querySelector('.kernel-frame')
    const r = pane?.getBoundingClientRect()
    const f = iframe?.getBoundingClientRect()
    const dock = document.querySelector('.console-dock')?.getBoundingClientRect()
    return {
      pane: r ? { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) } : null,
      iframe: f ? { w: Math.round(f.width), h: Math.round(f.height), top: Math.round(f.top) } : null,
      dock: dock ? { top: Math.round(dock.top), h: Math.round(dock.height), bottom: Math.round(dock.bottom) } : null
    }
  })
  log('控制台前后画布：', JSON.stringify(canvasBefore), '→', JSON.stringify(canvasAfter))
  assert(JSON.stringify(canvasBefore.pane) === JSON.stringify(canvasAfter.pane), '底栏控制台改变了拓扑画布尺寸')
  assert(JSON.stringify(canvasBefore.iframe) === JSON.stringify(canvasAfter.iframe), '底栏控制台改变了拓扑 iframe 尺寸')
  assert(canvasAfter.dock && canvasAfter.dock.bottom >= (await page.evaluate(() => window.innerHeight)) - 2, '底栏未贴合窗口底部')

  const tailTerm = () =>
    page.evaluate(() => {
      const raw = document.querySelector('.console-dock .xterm-rows')?.textContent || ''
      let clean = ''
      for (const ch of raw) clean += ch.charCodeAt(0) < 32 ? ' ' : ch
      return clean.replace(/\s+/g, ' ').slice(-260)
    })
  await page.locator('.console-dock .dock-body').click({ position: { x: 60, y: 60 } })
  await page.keyboard.press('Enter')
  let sentNo = false
  let sentReturn = false
  let promptSeen = false
  for (let i = 0; i < 90; i += 1) {
    const text = await tailTerm()
    if (/\[yes\/no\]:/.test(text)) {
      if (!sentNo) {
        sentNo = true
        await page.keyboard.type('no')
        await page.keyboard.press('Enter')
        log('已跳过 IOL 初始配置向导')
      }
    } else if (/Press RETURN/i.test(text)) {
      if (!sentReturn) {
        sentReturn = true
        await page.keyboard.press('Enter')
        log('已响应 Press RETURN')
      }
    } else if (/(?:Router|R1)[#>]/.test(text)) {
      promptSeen = true
      break
    }
    await page.waitForTimeout(1000)
  }
  if (!promptSeen) {
    log('终端尾部：', JSON.stringify(await tailTerm()))
    throw new Error('等待 R1 提示符超时')
  }
  await page.waitForTimeout(500)
  await page.locator('.console-dock .dock-body').click({ position: { x: 60, y: 60 } })
  await page.keyboard.type('terminal length 0')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  await page.keyboard.type('show running-config')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1500)
  const termInfo = await page.evaluate(() => {
    const rows = document.querySelector('.console-dock .xterm-rows')
    if (!rows) return { text: '', colors: [] }
    const colors = new Set()
    for (const el of rows.querySelectorAll('span')) {
      const st = el.getAttribute('style') || ''
      const m = st.match(/color:\s*([^;]+)/)
      if (m) colors.add('style:' + m[1].trim())
      for (const cls of el.classList) {
        if (cls.startsWith('xterm-fg-') || cls.startsWith('xterm-bg-')) colors.add(cls)
      }
    }
    return { text: rows.innerText || rows.textContent || '', colors: [...colors] }
  })
  log('终端文本片段：', termInfo.text.replace(/\s+/g, ' ').slice(-320))
  log('终端颜色：', termInfo.colors.join(' | '))
  assert(termInfo.colors.length >= 3, `终端语法高亮未生效（颜色数 ${termInfo.colors.length}）`)
  await page.screenshot({ path: join(outDir, '63-dock-highlight.png') })

  // 独立窗口：检查标题栏拖动区域 CSS
  const [cw] = await Promise.all([
    app.waitForEvent('window', { timeout: 15000 }),
    page.locator('.console-dock .dock-icon-btn[title="弹出为独立窗口"]').click()
  ])
  await cw.waitForSelector('.console-window', { timeout: 15000 })
  await cw.waitForTimeout(900)
  const dragInfo = await cw.evaluate(() => {
    const head = document.querySelector('.cw-head')
    const tabs = document.querySelector('.cw-tabs')
    const tab = document.querySelector('.cw-tab')
    const btn = document.querySelector('.cw-btn')
    const prop = (el, p) => (el ? getComputedStyle(el).getPropertyValue(p) : '')
    return {
      head: prop(head, '-webkit-app-region') || prop(head, 'app-region'),
      tabs: prop(tabs, '-webkit-app-region') || prop(tabs, 'app-region'),
      tab: prop(tab, '-webkit-app-region') || prop(tab, 'app-region'),
      btn: prop(btn, '-webkit-app-region') || prop(btn, 'app-region'),
      native: [...document.querySelectorAll('button')].filter((el) => !el.classList.contains('el-button')).length
    }
  })
  log('独立窗口拖动区域：', JSON.stringify(dragInfo))
  assert(dragInfo.head === 'drag' && dragInfo.tab === 'no-drag' && dragInfo.btn === 'no-drag', '独立窗口标题栏拖动区域不正确')
  assert(dragInfo.native === 0, '独立窗口仍有非 Element Plus 按钮')
  await cw.locator('.cw-btn.close').click()
  await page.waitForTimeout(600)

  // 逻辑拓扑工具按钮为 Element Plus
  await page.locator('.view-switch .view-tab', { hasText: '逻辑拓扑' }).click()
  await page.waitForSelector('.lt-view', { timeout: 10000 })
  await page.waitForTimeout(400)
  const ltNative = await page.evaluate(
    () => [...document.querySelectorAll('.lt-view button')].filter((el) => !el.classList.contains('el-button')).length
  )
  assert(ltNative === 0, '逻辑拓扑视图仍有非 Element Plus 按钮')
  await page.getByRole('tab', { name: '拓扑', exact: true }).click()
  await page.waitForTimeout(400)

  log('V4 SMOKE OK')
} catch (err) {
  failed = true
  console.error('[v4] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  try {
    if (app) {
      const pages = app.windows()
      const w = pages[pages.length - 1]
      if (w) await w.screenshot({ path: join(outDir, '99-v4-failure.png') })
    }
  } catch {
    /* 忽略 */
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  process.exit(failed ? 1 : 0)
}
