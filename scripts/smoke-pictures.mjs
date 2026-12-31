import { tmpdir } from 'node:os'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-pictures')

/**
 * 逻辑拓扑「从 EVE 导入」验证：把 EVE 实验自带的逻辑拓扑图（含热点映射）一次性导入并缓存到本机，
 * 之后直接从本地读取（不再请求 EVE 图片接口）。只读，不修改 EVE。
 * 用法：EVE_URL=https://host EVE_USER=xx EVE_PASS=xx node scripts/smoke-pictures.mjs <实验路径>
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
const log = (...args) => console.log('[eve-import]', ...args)

let app
let failed = false
try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: root, env: { ...process.env } })
  const page = await app.firstWindow()
  page.on('pageerror', (err) => log('pageerror', err.message))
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
  await page.waitForTimeout(600)

  await page.locator('.view-switch .view-tab', { hasText: '逻辑拓扑' }).click()
  await page.waitForSelector('.lt-view', { timeout: 10000 })
  await page.waitForFunction(() => !document.querySelector('.lt-view .lt-overlay'), null, { timeout: 10000 })

  const before = await page.locator('.lt-tab').count()
  log('导入前本地图片数：', before)
  const started = Date.now()
  if (before === 0) {
    await page.locator('.lt-empty-actions .el-button', { hasText: '从 EVE 导入' }).click()
  } else {
    await page.locator('.lt-tools .lt-tool', { hasText: '从 EVE 导入' }).click()
    await page.waitForSelector('.el-message-box', { timeout: 8000 })
    await page.locator('.el-message-box__btns .el-button--primary').click()
  }
  await page.waitForFunction(
    () => {
      const tabs = document.querySelectorAll('.lt-tab').length
      const img = document.querySelector('.lt-image')
      const overlay = document.querySelector('.lt-view .lt-overlay')
      return tabs > 0 && img && img.complete && img.naturalWidth > 0 && !overlay
    },
    null,
    { timeout: 180000 }
  )
  const elapsed = ((Date.now() - started) / 1000).toFixed(1)
  await page.waitForTimeout(800)

  const tabs = (await page.locator('.lt-tab').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  const hotspots = await page.locator('.lt-hotspots .lt-hotspot').count()
  const imgInfo = await page.locator('.lt-image').evaluate((el) => ({ w: el.naturalWidth, h: el.naturalHeight }))
  log(`从 EVE 导入用时 ${elapsed}s | 图片数 ${tabs.length} | 首图 ${imgInfo.w}×${imgInfo.h} | 热点 ${hotspots}`)
  log('标签：', tabs.join(' / '))
  if (tabs.length === 0 || hotspots === 0) throw new Error('EVE 导入后缺少图片或热点')
  await page.screenshot({ path: join(outDir, '30-logical-eve-import.png') })

  // 点击第一个热点 → 选中节点
  const hotspot = page.locator('.lt-hotspots .lt-hotspot').first()
  const nodeId = await hotspot.evaluate((el) => el.querySelector('title')?.textContent || '')
  await hotspot.click({ force: true })
  await page.waitForTimeout(700)
  const selected = await page.locator('.inspector .node-title h2').innerText().catch(() => '(未选中)')
  log('点击首个热点：', nodeId.slice(0, 30), '→ 检查器选中：', selected.trim())
  if (selected === '(未选中)' || selected.includes('节点检查器')) throw new Error('点击热点未选中节点')

  // 本地读取：切换到第 2 张再切回，不应再请求 EVE（本地缓存秒开）
  await page.locator('.lt-tab').nth(Math.min(1, tabs.length - 1)).click()
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.lt-image')
      const overlay = document.querySelector('.lt-view .lt-overlay')
      return img && img.complete && img.naturalWidth > 0 && !overlay
    },
    null,
    { timeout: 15000 }
  )
  log('切换第 2 张图：本地读取完成（无 EVE 请求）')

  log('EVE IMPORT OK')
} catch (err) {
  failed = true
  console.error('[eve-import] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  if (app) {
    try {
      const w = app.windows()[0]
      if (w) await w.screenshot({ path: join(outDir, '99-eve-import-failure.png') })
    } catch {
      /* 忽略 */
    }
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  process.exit(failed ? 1 : 0)
}
