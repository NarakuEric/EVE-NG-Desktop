/**
 * 桌面端自更新：只认官方 GitHub 在线源（Release 清单 + 官方仓库分支清单）。
 * 用户数据（%APPDATA%\eve-ng-desktop）不参与更新，连接配置、主题与逻辑拓扑缓存始终保留。
 */
import { app, BrowserWindow, net } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join, parse } from 'node:path'
import { tmpdir } from 'node:os'
import type {
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateManifest,
  UpdateProgress
} from '../shared/types'
import { downloadVerifiedInstaller, verifyInstallerFile, type DownloadFetch } from './update-download'
import {
  checkAllSources,
  compareVersion,
  fetchOfficialCandidates,
  fetchOfficialManifest,
  resolveUpdateSource,
  SETUP_ASSET_RE,
  verifyManifest
} from './update-source'

export type { UpdateCheckResult, UpdateInstallResult }

/** 最近一次通过 Ed25519 验签的最高版本清单：浏览器手动下载后、GitHub 暂时不可达时仍能校验本地安装包 */
let cachedTrustedManifest: UpdateManifest | null = null

/** 当前运行版本；未打包状态允许测试环境覆盖，便于验证「发现新版本」流程（打包后忽略） */
export function currentAppVersion(): string {
  if (!app.isPackaged && process.env.EVE_DESKTOP_UPDATE_TEST_VERSION) {
    return String(process.env.EVE_DESKTOP_UPDATE_TEST_VERSION).trim() || app.getVersion()
  }
  return app.getVersion()
}

function emit(progress: UpdateProgress): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('updater:progress', progress)
  }
}

/** 检查官方在线源，返回当前版本与最高可用版本 */
export async function checkUpdate(currentVersion: string): Promise<UpdateCheckResult> {
  const r = await checkAllSources(currentVersion)
  if (r.signatureVerified && r.manifest && compareVersion(r.manifest.version, currentVersion) > 0) {
    cachedTrustedManifest = r.manifest
  }
  return r
}

/** 读取官方更新源信息（更新中心展示「本构建只认这个源」） */
export function getUpdateSourceInfo(): { githubRepo: string; officialUrl: string; keyId: string } {
  const s = resolveUpdateSource()
  return { githubRepo: s.githubRepo, officialUrl: s.officialUrl, keyId: s.keyId }
}

/** Chromium 网络栈：遵循系统代理 / WPAD / PAC，与浏览器访问 Release 页面走同一套网络配置 */
const fetchViaChromium = ((url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) =>
  net.fetch(url, init)) as unknown as DownloadFetch

/**
 * 官方下载通道（按优先级）：清单直链 → GitHub API 资产端点（api.github.com）→ API 返回的直链。
 */
async function officialInstallerUrls(manifest: { downloadUrl?: string }): Promise<string[]> {
  const s = resolveUpdateSource()
  const urls: string[] = []
  if (manifest.downloadUrl) urls.push(manifest.downloadUrl)
  try {
    const r = await net.fetch(`${s.githubApi}/repos/${s.githubRepo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EVE-NG-Desktop' },
      signal: AbortSignal.timeout(8000)
    })
    if (r.ok) {
      const rel = (await r.json()) as {
        assets?: { name: string; url?: string; browser_download_url?: string }[]
      }
      for (const a of rel.assets || []) {
        if (!SETUP_ASSET_RE.test(a.name)) continue
        if (a.url) urls.push(a.url)
        if (a.browser_download_url) urls.push(a.browser_download_url)
      }
    }
  } catch (e) {
    console.error('[updater] 获取官方备用下载通道失败：', (e as Error).message)
  }
  // GitHub 会把 releases/download 302 到 release-assets.githubusercontent.com；
  // 在直连 / VPN / 代理混用网络里，两者可达性可能不同，取真实 CDN 地址作为额外通道。
  if (manifest.downloadUrl) {
    try {
      const r = await net.fetch(manifest.downloadUrl, {
        redirect: 'manual',
        signal: AbortSignal.timeout(8000)
      })
      const loc = r.headers.get('location')
      if (
        (r.status === 301 || r.status === 302 || r.status === 307 || r.status === 308) &&
        loc &&
        /^https:\/\//.test(loc)
      ) {
        urls.push(loc)
      }
    } catch (e) {
      console.error('[updater] 解析官方 CDN 下载地址失败：', (e as Error).message)
    }
  }
  return urls
}

/** 下载到临时目录并按官方清单校验 SHA512；清单签名由调用方先验证 */
async function downloadVerified(manifest: UpdateManifest): Promise<string> {
  const urls = await officialInstallerUrls(manifest)
  return downloadVerifiedInstaller({
    urls,
    manifest,
    destDir: join(app.getPath('temp'), 'eve-ng-desktop-update'),
    fetchImpl: fetchViaChromium,
    emit
  })
}

/**
 * 把安装器及其调用的旧卸载器的临时目录放到应用安装盘：
 * electron-builder 升级时旧卸载器会把安装目录里的文件重命名到 $PLUGINSDIR，
 * Windows 的 Rename 不能跨盘符（应用装 D 盘、%TEMP% 在 C 盘会报退出码 2）。
 */
function installerTempEnv(): NodeJS.ProcessEnv {
  try {
    const root = parse(dirname(app.getPath('exe'))).root
    if (root && root !== parse(tmpdir()).root) {
      const dir = join(root, 'eve-ng-desktop-update-tmp')
      mkdirSync(dir, { recursive: true })
      return { ...process.env, TEMP: dir, TMP: dir }
    }
  } catch {
    /* 无法创建时退回系统临时目录 */
  }
  return process.env
}

/** 启动 NSIS 静默安装并退出应用；延迟 2 秒释放正在运行的程序文件 */
function launchInstaller(dst: string): void {
  emit({ phase: 'installing', percent: 100, text: '正在启动升级安装，应用即将退出…' })
  setTimeout(() => {
    // 直接启动 NSIS 安装器并传 /S，避免 cmd 解析引号导致弹窗「找不到路径」
    const child = spawn(dst, ['/S'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: installerTempEnv()
    })
    child.once('error', (err) => console.error('[updater] 启动安装程序失败：', err))
    child.unref()
    app.quit()
  }, 2000)
}

/**
 * 校验并静默安装；成功后应用会在 2 秒后退出，由安装程序完成升级。
 * 只使用官方清单：签名验证 + SHA512 都在下载完成后强制执行。
 */
export async function installUpdate(currentVersion: string): Promise<UpdateInstallResult> {
  try {
    const manifest = await fetchOfficialManifest(resolveUpdateSource())
    if (compareVersion(manifest.version, currentVersion) <= 0) {
      return { ok: false, error: '已是最新版本，无需更新' }
    }
    cachedTrustedManifest = manifest
    const dst = await downloadVerified(manifest)
    if (!isAbsolute(dst) || !existsSync(dst)) throw new Error('安装包不存在，更新已取消')
    launchInstaller(dst)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/**
 * 用浏览器从官方 Release 页面手动下载的安装包完成升级。
 * 清单必须来自已验签的官方源（优先复用检查更新时缓存的清单），
 * 安装包字节必须与清单 SHA512 完全一致，校验通过才执行静默安装。
 */
export async function installLocalInstaller(
  filePath: string,
  currentVersion: string
): Promise<UpdateInstallResult> {
  try {
    let manifest = cachedTrustedManifest
    if (!manifest || compareVersion(manifest.version, currentVersion) <= 0) {
      const candidates = await fetchOfficialCandidates(resolveUpdateSource())
      const trusted = candidates.find((c) => verifyManifest(c.manifest, resolveUpdateSource()))
      manifest = trusted?.manifest || null
    }
    if (!manifest) {
      return { ok: false, error: '尚未取得已验证的官方更新清单，请先点「重新检查」后再试' }
    }
    if (compareVersion(manifest.version, currentVersion) <= 0) {
      return { ok: false, error: '本地清单版本不高于当前版本，无需升级' }
    }

    emit({ phase: 'verifying', percent: 100, text: '正在校验本地安装包…' })
    const check = verifyInstallerFile(filePath, manifest)
    if (!check.ok) return { ok: false, error: check.error || '本地安装包校验失败' }
    if (!isAbsolute(filePath)) return { ok: false, error: '无法读取安装包路径' }

    launchInstaller(filePath)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}
