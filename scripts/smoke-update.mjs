import { tmpdir } from 'node:os'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-update')

/**
 * 关于 / 更新中心界面验证（不依赖 EVE 服务器，使用本地 mock GitHub API）。
 *
 * 启动本地 HTTP 服务模拟：
 *   GET /repos/NarakuEric/EVE-NG-Desktop/releases/latest  → v1.0.0 Release + assets
 *   GET /latest.json                                       → 已签名的 updates/latest.json
 *   GET /NarakuEric/EVE-NG-Desktop/main/updates/latest.json → 已签名的 updates/latest.json
 * 以未打包测试版本 0.9.0 启动应用，验证发现新版本界面、下载失败提示、本地安装包校验失败提示与关于面板。
 *
 * 用法：node scripts/smoke-update.mjs
 */
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'logs')
mkdirSync(outDir, { recursive: true })
const latestPath = join(root, 'updates', 'latest.json')
if (!existsSync(latestPath)) {
  console.error('缺少 updates/latest.json，请先运行 npm run release')
  process.exit(2)
}
const manifest = JSON.parse(readFileSync(latestPath, 'utf8'))
const log = (...args) => console.log('[update-ui]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

let server
let baseUrl = ''
let app
let failed = false
const fakeExe = join(root, 'logs', '_fake-installer.exe')

try {
  server = createServer((req, res) => {
    const url = new URL(req.url || '/', baseUrl)
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (url.pathname === `/repos/NarakuEric/EVE-NG-Desktop/releases/latest`) {
      return send(200, {
        tag_name: `v${manifest.version}`,
        html_url: `https://github.com/NarakuEric/EVE-NG-Desktop/releases/tag/v${manifest.version}`,
        published_at: '2027-01-01T00:00:00Z',
        body: manifest.notes,
        assets: [
          { name: 'latest.json', browser_download_url: `${baseUrl}/latest.json`, size: 1 },
          {
            name: manifest.fileName.replace(/\s+/g, '.'),
            browser_download_url: `${baseUrl}/setup.exe`,
            url: `${baseUrl}/repos/NarakuEric/EVE-NG-Desktop/releases/assets/1`,
            size: manifest.size
          }
        ]
      })
    }
    if (url.pathname === `/latest.json`) return send(200, manifest)
    if (url.pathname === `/NarakuEric/EVE-NG-Desktop/main/updates/latest.json`) return send(200, manifest)
    return send(404, { message: 'not found' })
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const addr = server.address()
  baseUrl = `http://127.0.0.1:${addr.port}`
  log('mock GitHub API:', baseUrl)

  writeFileSync(fakeExe, 'not-a-real-installer')
  app = await electron.launch({
    args: ['.', `--user-data-dir=${__smokeProfile}`],
    cwd: root,
    env: {
      ...process.env,
      EVE_DESKTOP_UPDATE_TEST_VERSION: '0.9.0',
      EVE_DESKTOP_GITHUB_API: baseUrl,
      EVE_DESKTOP_GITHUB_RAW: baseUrl
    }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (err) => log('pageerror', err.message))
  await page.waitForSelector('.login', { timeout: 20000 })

  // 登录页底部入口打开更新中心
  await page.locator('.login .foot-link', { hasText: '更新中心' }).click()
  await page.waitForSelector('.update-dialog', { timeout: 10000 })
  await page.waitForFunction(
    () => (document.querySelector('.update-dialog')?.innerText || '').includes('发现新版本'),
    null,
    { timeout: 15000 }
  )
  await page.waitForTimeout(450)
  const updateText = (await page.locator('.update-dialog').innerText()).replace(/\s+/g, ' ')
  log('更新中心：', updateText.slice(0, 220))
  assert(updateText.includes(`发现新版本 v${manifest.version}`), '更新中心未显示发现新版本')
  assert(updateText.includes('已验证'), '更新中心未显示清单签名已验证')
  assert(updateText.includes('narakueric-2027-01'), '更新中心未显示 keyId')
  assert(updateText.includes('NarakuEric/EVE-NG-Desktop'), '更新中心未显示官方更新源')
  const installBtn = page.locator('.update-dialog .uc-foot-actions .el-button', { hasText: '下载并安装更新' })
  const localBtn = page.locator('.update-dialog .uc-foot-actions .el-button', { hasText: '选择本地安装包' })
  assert(await installBtn.isEnabled(), '下载并安装更新按钮不可用')
  assert(await localBtn.isEnabled(), '选择本地安装包按钮不可用')
  await page.screenshot({ path: join(outDir, '70-update-center-available.png') })

  // 本地安装包校验失败提示（mock 文件对话框选择伪造的 exe，不会真正启动安装器）
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
  }, fakeExe)
  await localBtn.click()
  await page.waitForFunction(
    () => (document.querySelector('.update-dialog .uc-message.bad')?.textContent || '').includes('更新失败'),
    null,
    { timeout: 15000 }
  )
  const localMsg = (await page.locator('.update-dialog .uc-message').innerText()).replace(/\s+/g, ' ')
  log('本地安装包校验：', localMsg)
  assert(/更新失败：/.test(localMsg), '本地安装包校验失败未显示错误')
  assert(/大小|SHA512|校验/.test(localMsg), '本地安装包校验失败原因不明确')

  // 应用内下载失败提示（mock 地址为 http，不满足 https 校验，会安全失败且不会启动安装器）
  await installBtn.click()
  await page.waitForSelector('.el-message-box', { timeout: 8000 })
  await page.locator('.el-message-box__btns .el-button--primary').click()
  await page.waitForFunction(
    () => (document.querySelector('.update-dialog .uc-message.bad')?.textContent || '').includes('更新失败'),
    null,
    { timeout: 15000 }
  )
  const dlMsg = (await page.locator('.update-dialog .uc-message').innerText()).replace(/\s+/g, ' ')
  log('下载升级失败提示：', dlMsg)
  assert(await installBtn.isEnabled(), '下载失败后更新按钮未恢复可用')
  await page.locator('.update-dialog .el-dialog__headerbtn').click()
  await page.waitForTimeout(350)

  // 关于面板
  await page.locator('.login .foot-link', { hasText: '关于' }).click()
  await page.waitForSelector('.about-dialog', { timeout: 10000 })
  await page.waitForTimeout(400)
  const aboutText = (await page.locator('.about-dialog').innerText()).replace(/\s+/g, ' ')
  log('关于面板：', aboutText.slice(0, 220))
  assert(aboutText.includes('关于 EVE-NG Desktop'), '关于面板标题不正确')
  assert(aboutText.includes(`v${manifest.version}`), `关于面板未显示版本号 v${manifest.version}`)
  assert(aboutText.includes('NarakuEric/EVE-NG-Desktop'), '关于面板未显示官方仓库')
  assert(aboutText.includes('CC BY-NC-SA 4.0'), '关于面板未显示许可协议')
  for (const credit of ['EVE-NG Lab Exam', 'Caigou / NarakuEric', 'wamoyu', 'Emulatedlab 论坛', 'UNL-topology', 'hbugs001']) {
    assert(aboutText.includes(credit), `关于面板未显示致谢项：${credit}`)
  }
  assert(!aboutText.includes('eml 论坛'), '关于面板仍保留多余的（eml 论坛）表述')
  await page.screenshot({ path: join(outDir, '71-about-dialog.png') })
  await page.locator('.about-dialog .el-dialog__headerbtn').click()
  await page.waitForTimeout(300)

  log('UPDATE UI OK')
} catch (err) {
  failed = true
  console.error('[update-ui] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  try {
    if (app) {
      const pages = app.windows()
      const w = pages[0]
      if (w) await w.screenshot({ path: join(outDir, '99-update-ui-failure.png') })
    }
  } catch {
    /* 忽略 */
  }
} finally {
  try {
    if (server) server.close()
  } catch {
    /* ignore */
  }
  try {
    if (existsSync(fakeExe)) unlinkSync(fakeExe)
  } catch {
    /* ignore */
  }
  if (app) await app.close().catch(() => undefined)
  process.exit(failed ? 1 : 0)
}
