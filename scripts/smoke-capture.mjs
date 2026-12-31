import { tmpdir } from 'node:os'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-capture')

/**
 * 应用内抓包（capture-agent）界面验证：仅用于带运行中 VPCS 节点的一次性临时实验。
 * 验证：打开抓包对话框 → 检测 capture-agent → 开始抓包 → VPCS 产生 ARP/ICMP 流量 → 实时包列表 →
 *      过滤、协议详情/十六进制 → 停止 → 导出 pcap（文件头校验）→ 关闭。
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-capture.mjs <临时实验路径>
 */
import { _electron as electron } from 'playwright-core'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import process from 'node:process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'logs')
mkdirSync(outDir, { recursive: true })
const url = process.env.EVE_URL
const user = process.env.EVE_USER
const pass = process.env.EVE_PASS
const labPath = process.argv[2] || process.env.EVE_SMOKE_LAB || ''
const exportPath = join(root, 'tmp-capture-export.pcap')
if (!url || !user || !pass || !labPath) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS / 实验路径')
  process.exit(2)
}
const log = (...args) => console.log('[capture]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

let app
let failed = false
try {
  // 拦截保存对话框，固定导出路径
  rmSync(exportPath, { force: true })
  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: root, env: { ...process.env } })
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
  }, exportPath)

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
  await page.waitForFunction(() => !document.querySelector('.canvas-mask') && !!document.querySelector('.view-switch'), null, { timeout: 45000 })
  await page.waitForTimeout(800)

  const frame = page.frames().find((f) => f.url().includes('topology-kernel'))
  assert(frame, '未找到拓扑内核 iframe')
  await frame.locator('.topology-node:not(.topology-network)').first().click()
  await page.waitForSelector('.inspector .state-url', { timeout: 8000 })
  const consoleUrl = (await page.locator('.inspector .state-url').innerText()).trim()
  const portMatch = /:(\d+)\s*$/.exec(consoleUrl)
  assert(portMatch, `无法从控制台地址解析端口：${consoleUrl}`)
  const consolePort = Number(portMatch[1])
  log('运行中节点控制台：', consoleUrl)

  // 打开应用内抓包
  await page.locator('.inspector .action-grid .el-button', { hasText: '报文捕获' }).click()
  await page.waitForSelector('.capture-agent-dialog', { timeout: 10000 })
  await page.waitForSelector('.capture-agent-dialog .capx-badge.ok', { timeout: 15000 })
  const badge = (await page.locator('.capture-agent-dialog .capx-badge').innerText()).replace(/\s+/g, ' ')
  log('抓包服务：', badge)
  await page.waitForFunction(
    () => {
      const btns = [...document.querySelectorAll('.capture-agent-dialog .capx-toolbar .el-select')]
      return btns.length === 2
    },
    null,
    { timeout: 8000 }
  )
  await page.waitForTimeout(700)

  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '开始捕获' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.capture-agent-dialog .capx-state.live')?.textContent || '').includes('捕获中'),
    null,
    { timeout: 15000 }
  )
  await page.waitForTimeout(400)
  const statusAfterStart = (await page.locator('.capture-agent-dialog .capx-status').innerText()).replace(/\s+/g, ' ')
  log('开始状态：', statusAfterStart)
  assert(statusAfterStart.includes('vun'), '状态栏未显示 tap 名称')

  // 通过 VPCS 控制台产生 ARP / ICMP 流量
  await new Promise((resolvePromise, rejectPromise) => {
    const socket = net.connect({ host: new URL(url).hostname, port: consolePort })
    let closed = false
    const done = () => {
      if (closed) return
      closed = true
      socket.end()
      resolvePromise()
    }
    socket.on('error', rejectPromise)
    socket.on('connect', () => {
      setTimeout(() => socket.write('ip 10.0.0.1/24\r\n'), 600)
      setTimeout(() => socket.write('ping 10.0.0.2\r\n'), 1300)
      setTimeout(done, 4200)
    })
  })

  await page.waitForFunction(
    () => document.querySelectorAll('.capture-agent-dialog .capx-row').length > 0,
    null,
    { timeout: 15000 }
  )
  await page.waitForTimeout(1500)
  const rowCount = await page.locator('.capture-agent-dialog .capx-row').count()
  const rows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  const statusLive = (await page.locator('.capture-agent-dialog .capx-status').innerText()).replace(/\s+/g, ' ')
  log('实时报文行数：', rowCount)
  log('状态：', statusLive)
  log('前几行：\n' + rows.slice(0, 5).map((r) => '  ' + r).join('\n'))
  assert(rows.some((r) => r.includes('ARP') || r.includes('ICMP')), '未捕获到 ARP / ICMP 报文')

  // 过滤：只显示 ICMP
  const filterInput = page.locator('.capture-agent-dialog .capx-filter input').first()
  await filterInput.fill('icmp')
  await page.waitForTimeout(500)
  const icmpRows = (await page.locator('.capture-agent-dialog .capx-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  log('过滤 icmp 后行数：', icmpRows.length)
  assert(icmpRows.length > 0 && icmpRows.every((r) => r.includes('ICMP')), '显示过滤器 icmp 未生效')
  await filterInput.fill('')
  await page.waitForTimeout(400)

  // 选中一行查看协议详情与十六进制
  const firstRow = page.locator('.capture-agent-dialog .capx-row').first()
  await firstRow.click()
  await page.waitForTimeout(300)
  const detailText = (await page.locator('.capture-agent-dialog .capx-detail').innerText()).replace(/\s+/g, ' ')
  log('详情片段：', detailText.slice(0, 150))
  assert(detailText.includes('十六进制'), '报文详情未显示十六进制')
  assert(detailText.includes('以太网'), '报文详情未显示协议分层')
  await page.screenshot({ path: join(outDir, '57-app-capture-live.png') })

  // 停止抓包
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '停止捕获' }).click()
  await page.waitForFunction(
    () => (document.querySelector('.capture-agent-dialog .capx-state')?.textContent || '').includes('已结束'),
    null,
    { timeout: 15000 }
  )
  const endedText = (await page.locator('.capture-agent-dialog .capx-status').innerText()).replace(/\s+/g, ' ')
  log('停止后状态：', endedText)
  await page.waitForTimeout(300)

  // 导出 pcap
  await page.locator('.capture-agent-dialog .capx-toolbar .el-button', { hasText: '导出 pcap' }).click()
  await page.waitForTimeout(1500)
  assert(existsSync(exportPath), '未导出 pcap 文件')
  const buf = readFileSync(exportPath)
  const magic = buf.subarray(0, 4).toString('hex')
  log('导出 pcap：', statSync(exportPath).size, '字节，magic', magic)
  assert(buf.length > 24, 'pcap 文件为空')
  assert(['d4c3b2a1', 'a1b2c3d4', '4d3cb2a1', 'a1b23c4d'].includes(magic), 'pcap 文件头不正确')
  await page.screenshot({ path: join(outDir, '58-app-capture-exported.png') })

  // 关闭对话框
  await page.locator('.capture-agent-dialog .capx-foot-btns .el-button', { hasText: '关闭' }).click()
  await page.waitForTimeout(400)
  log('应用内抓包验证通过')
} catch (err) {
  failed = true
  console.error('[capture] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  if (app) {
    try {
      const w = app.windows()[0]
      if (w) await w.screenshot({ path: join(outDir, '99-capture-failure.png') })
    } catch {
      /* 忽略 */
    }
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  rmSync(exportPath, { force: true })
  process.exit(failed ? 1 : 0)
}
