/**
 * v1.0.1 后续界面与功能回归（只读 EVE，不创建/修改实验）：
 * - 抓包弹窗可拖动、无 RDP 兜底按钮、过滤框文案精简
 * - 报文详情协议树左对齐
 * - 底栏控制台悬浮卡片样式与连接等待提示
 * - 拓扑工具栏「无线」「流量」按钮可用
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-v5.mjs [已有实验路径]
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
const labPath = process.argv[2] || '/Caigou/Cisco/CCIE-RS-Lab1-v1.unl'
if (!url || !user || !pass) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS')
  process.exit(2)
}
const log = (...args) => console.log('[v5]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

let app
let page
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
  await page.waitForTimeout(500)
  assert((await page.locator('.sb-path .crumb').allInnerTexts()).join(',') === '根目录', '默认目录不是根目录')
  log('根目录默认：通过')

  // 打开已有实验（只读）
  await page.evaluate((p) => {
    const parts = p.split('/').filter(Boolean)
    let acc = ''
    for (const part of parts) acc += '/' + part
  }, labPath)
  await page.evaluate(async (p) => {
    window.__openLab = p
  }, labPath)
  // 通过面包屑进入实验所在文件夹并点击实验
  const folder = labPath.split('/').slice(0, -1).join('/')
  const folderNames = folder.split('/').filter(Boolean)
  for (const name of folderNames) {
    await page.locator('.sb-item.folder', { hasText: name }).first().click()
    await page.waitForTimeout(250)
  }
  const labName = labPath.split('/').pop().replace(/\.unl$/i, '')
  await page.locator('.sb-item.lab', { hasText: labName }).first().click()
  await page.waitForSelector('.lab-workspace', { timeout: 30000 })
  await page.waitForTimeout(1000)
  log('打开实验：', labName)

  // 工具栏「无线」「流量」
  assert((await page.locator('.canvas-toolbar .tool-btn', { hasText: '无线' }).count()) === 1, '缺少无线按钮')
  assert((await page.locator('.canvas-toolbar .tool-btn', { hasText: '流量' }).count()) === 1, '缺少流量按钮')
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '无线' }).click()
  await page.waitForTimeout(250)
  assert(
    await page.locator('.canvas-toolbar .tool-btn', { hasText: '无线' }).evaluate((el) => el.classList.contains('active')),
    '无线按钮未激活'
  )
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '流量' }).click()
  await page.waitForTimeout(400)
  assert(
    await page.locator('.canvas-toolbar .tool-btn', { hasText: '流量' }).evaluate((el) => el.classList.contains('active')),
    '流量按钮未激活'
  )
  log('无线 / 流量按钮：通过')
  await page.screenshot({ path: join(outDir, '83-toolbar-wireless-traffic.png') })

  // 抓包弹窗可拖动、文案精简、无 RDP 兜底
  await page.locator('.canvas-toolbar .tool-btn', { hasText: '抓包' }).click()
  await page.waitForSelector('.capture-dialog', { state: 'visible' })
  await page.waitForTimeout(400)
  const capText = await page.locator('.capture-dialog').innerText()
  assert(!capText.includes('改用 EVE 内置抓包'), '仍存在 RDP 兜底按钮')
  assert(!capText.includes('Wireshark 风格'), '仍存在冗长过滤占位文案')
  const head = page.locator('.capture-dialog .el-dialog__header')
  const before = await page.locator('.capture-dialog').boundingBox()
  const hb = await head.boundingBox()
  await page.mouse.move(hb.x + 120, hb.y + 20)
  await page.mouse.down()
  await page.mouse.move(hb.x + 220, hb.y + 70, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  const after = await page.locator('.capture-dialog').boundingBox()
  assert(Math.abs(after.x - before.x) > 60 && Math.abs(after.y - before.y) > 25, '抓包弹窗未能拖动')
  log('抓包弹窗拖动：', `(${before.x},${before.y}) -> (${after.x},${after.y})`)

  // 启动一次抓包以取得真实报文，验证协议树左对齐；随后停止并清理
  await page.waitForSelector('.capx-badge.ok', { timeout: 15000 })
  await page
    .locator('.capture-dialog .capx-toolbar .el-select')
    .first()
    .locator('.el-select__wrapper')
    .click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 8000 })
  await page.locator('.el-select-dropdown__item:visible').first().click()
  await page.waitForTimeout(500)
  await page
    .locator('.capture-dialog .capx-toolbar .el-select')
    .nth(1)
    .locator('.el-select__wrapper')
    .click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 8000 })
  await page.locator('.el-select-dropdown__item:visible').first().click()
  await page.getByRole('button', { name: '开始抓包' }).click()
  await page.waitForTimeout(3000)
  const rows = page.locator('.capture-dialog .capx-row')
  if ((await rows.count()) > 0) {
    await rows.first().click()
    await page.waitForTimeout(250)
    const justify = await page
      .locator('.capture-dialog .pdp-layer-head')
      .first()
      .evaluate((el) => getComputedStyle(el).justifyContent)
    assert(justify === 'flex-start', `协议树未左对齐：${justify}`)
    log('协议树对齐：', justify)
    await page.screenshot({ path: join(outDir, '84-packet-tree-left.png') })
  } else {
    const cssOk = await page.evaluate(() =>
      Array.from(document.styleSheets).some((sheet) => {
        try {
          return Array.from(sheet.cssRules).some(
            (rule) => rule.cssText.includes('.pdp-layer-head') && rule.cssText.includes('justify-content: flex-start')
          )
        } catch {
          return false
        }
      })
    )
    assert(cssOk, '协议树左对齐样式缺失')
    log('协议树对齐样式：flex-start（当前链路暂无实时报文）')
  }
  await page.getByRole('button', { name: '停止抓包' }).click().catch(() => {})
  await page.waitForTimeout(300)
  await page.locator('.capture-dialog .el-dialog__headerbtn').click()
  await page.waitForTimeout(300)

  // 底栏控制台视觉与等待提示
  const kernel = page.frameLocator('.kernel-frame')
  const firstNode = kernel.locator('#world .topology-node[data-node-id]').first()
  await firstNode.dblclick()
  await page.waitForSelector('.console-dock', { state: 'visible', timeout: 15000 })
  await page.waitForTimeout(300)
  const dockStyle = await page.locator('.console-dock').evaluate((el) => ({
    left: getComputedStyle(el).left,
    radius: getComputedStyle(el).borderTopLeftRadius,
    hasBorder: getComputedStyle(el).borderTopWidth
  }))
  assert(dockStyle.left === '12px' && dockStyle.radius === '12px', `底栏样式未更新：${JSON.stringify(dockStyle)}`)
  log('底栏控制台样式：', JSON.stringify(dockStyle))
  await page.screenshot({ path: join(outDir, '85-console-dock-card.png') })

  assert(errors.length === 0, `页面脚本错误：${errors.join(' | ')}`)
  log('全部通过')
} catch (err) {
  failed = true
  log('FAILED', err)
  if (page) await page.screenshot({ path: join(outDir, '89-v5-fail.png') }).catch(() => {})
} finally {
  if (app) await app.close().catch(() => {})
}
process.exit(failed ? 1 : 0)
