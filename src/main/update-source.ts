/**
 * 更新源公共逻辑（主进程）：只认官方 GitHub 在线源（Release 清单 + 官方仓库分支清单）。
 *
 * 渠道设计：
 *   1) GitHub Releases 的 latest.json 资产（官方在线源，含 API 动态下载地址）
 *   2) 官方仓库 main 分支上的 updates/latest.json（无 Release 时也可检测更新）
 * 取版本更高的候选；官方清单必须通过内置公钥的 Ed25519 验签才允许自动安装，
 * 防止第三方 fork 或镜像站点冒名分发安装包。
 */
import { createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  UpdateChannelResult,
  UpdateCheckResult,
  UpdateManifest,
  UpdateSourceConfig
} from '../shared/types'

declare const __UPDATE_CONFIG__: UpdateSourceConfig | undefined

const DEFAULT_SOURCE: UpdateSourceConfig = {
  githubRepo: '',
  githubApi: 'https://api.github.com',
  releaseTagPrefix: 'v',
  officialUrl: '',
  publicKey: '',
  keyId: '',
  rawBranch: 'main',
  manifestPath: 'updates/latest.json',
  rawBase: 'https://raw.githubusercontent.com'
}

/** 编译期注入优先（官方构建固化），其次环境变量，最后配置文件 */
export function resolveUpdateSource(): UpdateSourceConfig {
  let injected: UpdateSourceConfig | undefined
  try {
    injected = typeof __UPDATE_CONFIG__ !== 'undefined' ? __UPDATE_CONFIG__ : undefined
  } catch {
    injected = undefined
  }
  let file: Partial<UpdateSourceConfig> = {}
  try {
    const p = join(__dirname, '..', 'update-source.json')
    if (existsSync(p)) file = JSON.parse(readFileSync(p, 'utf8')) as Partial<UpdateSourceConfig>
  } catch {
    /* ignore */
  }
  const githubRepo = process.env.EVE_DESKTOP_GITHUB_REPO || injected?.githubRepo || file.githubRepo || ''
  const githubApi =
    process.env.EVE_DESKTOP_GITHUB_API || injected?.githubApi || file.githubApi || DEFAULT_SOURCE.githubApi
  return {
    githubRepo,
    githubApi: githubApi.replace(/\/+$/, ''),
    releaseTagPrefix: file.releaseTagPrefix || injected?.releaseTagPrefix || DEFAULT_SOURCE.releaseTagPrefix,
    officialUrl:
      injected?.officialUrl || file.officialUrl || (githubRepo ? `https://github.com/${githubRepo}` : ''),
    publicKey: injected?.publicKey || file.publicKey || '',
    keyId: injected?.keyId || file.keyId || '',
    rawBranch: file.rawBranch || injected?.rawBranch || DEFAULT_SOURCE.rawBranch,
    manifestPath: file.manifestPath || injected?.manifestPath || DEFAULT_SOURCE.manifestPath,
    rawBase: (
      process.env.EVE_DESKTOP_GITHUB_RAW ||
      injected?.rawBase ||
      file.rawBase ||
      DEFAULT_SOURCE.rawBase
    ).replace(/\/+$/, '')
  }
}

/** 语义化版本比较（最多三段数字，忽略前缀 v 与预发布后缀），返回 a-b 的符号 */
export function compareVersion(a: string, b: string): number {
  const parse = (value: string): [number, number, number] => {
    const m = String(value ?? '')
      .trim()
      .match(/^[vV]?(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
    if (!m) return [0, 0, 0]
    return [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0]
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

// ---------- 官方清单签名 ----------

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep)
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, sortDeep((v as Record<string, unknown>)[k])])
    )
  }
  return v
}

/** 与 scripts/sign-manifest.mjs 完全一致的规范序列化：
 *  去掉签名自身与运行时由 GitHub API 动态填充的字段后按键排序 */
export function canonicalManifest(manifest: UpdateManifest): Buffer {
  const { signature, keyId, downloadUrl, releaseUrl, ...rest } = manifest
  void signature
  void keyId
  void downloadUrl
  void releaseUrl
  return Buffer.from(JSON.stringify(sortDeep(rest)), 'utf8')
}

/** 用编译期固化的官方公钥验证清单；公钥未配置或签名不匹配一律判为不可信 */
export function verifyManifest(manifest: UpdateManifest, source?: UpdateSourceConfig): boolean {
  const cfg = source || resolveUpdateSource()
  if (!cfg.publicKey || !manifest.signature) return false
  if (cfg.keyId && manifest.keyId && manifest.keyId !== cfg.keyId) return false
  try {
    const key = createPublicKey({
      key: Buffer.from(cfg.publicKey, 'base64'),
      format: 'der',
      type: 'spki'
    })
    return cryptoVerify(null, canonicalManifest(manifest), key, Buffer.from(manifest.signature, 'base64'))
  } catch {
    return false
  }
}

/** 可注入的网络实现：桌面端注入 Electron net.fetch（遵循系统代理 / PAC），单测可注入 mock */
export type UpdateFetchLike = (url: string, init?: RequestInit) => Promise<Response>
let networkFetch: UpdateFetchLike = (url, init) => fetch(url, init)
export function setNetworkFetch(fn: UpdateFetchLike): void {
  networkFetch = fn
}

async function fetchWithTimeout(url: string, ms: number, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    return await networkFetch(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

interface GithubAsset {
  name: string
  browser_download_url: string
  size: number
}

/** GitHub 会把 asset 名中的空格规范化为点（"EVE-NG Desktop Setup 1.0.0.exe"
 *  → "EVE-NG.Desktop.Setup.1.0.0.exe"），匹配时允许空格 / 点 / 下划线 / 连字符 */
export const SETUP_ASSET_RE = /^EVE-NG[ ._-]+Desktop[ ._-]+Setup[ ._-]+.*\.exe$/i

export interface OfficialCandidate {
  manifest: UpdateManifest
  releaseUrl: string
  origin: 'release' | 'repo'
}

/** 读取官方 GitHub Release 的 latest.json 清单；无清单时给出「仅可前往下载」的最小信息 */
export async function fetchGithubRelease(source: UpdateSourceConfig): Promise<OfficialCandidate> {
  if (!source.githubRepo) throw new Error('未配置官方 GitHub 更新源')
  const url = `${source.githubApi}/repos/${source.githubRepo}/releases/latest`
  const res = await fetchWithTimeout(url, 8000, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EVE-NG-Desktop' }
  })
  if (res.status === 404) throw new Error('官方仓库尚未发布 Release')
  if (!res.ok) throw new Error(`GitHub 更新源返回 ${res.status}`)
  const rel = (await res.json()) as {
    tag_name?: string
    html_url?: string
    published_at?: string
    body?: string
    assets?: GithubAsset[]
  }
  const prefix = source.releaseTagPrefix || 'v'
  const rawVersion = String(rel.tag_name || '').replace(new RegExp(`^${prefix}`, 'i'), '')
  const version = rawVersion.match(/^\d+\.\d+\.\d+/)?.[0] || ''
  if (!version) throw new Error('Release 版本号格式无法识别')

  const assets = rel.assets || []
  const listAsset = assets.find((a) => a.name === 'latest.json')
  const setup = assets.find((a) => SETUP_ASSET_RE.test(a.name))

  let manifest: UpdateManifest
  if (listAsset) {
    const r = await fetchWithTimeout(listAsset.browser_download_url, 15000)
    if (!r.ok) throw new Error('更新清单下载失败')
    manifest = (await r.json()) as UpdateManifest
    if (!manifest.sha512) throw new Error('官方更新清单缺少 SHA512，已拒绝自动安装')
    // tag 与清单版本必须一致；不改写清单内容，否则会破坏 Ed25519 签名
    if (manifest.version !== version) throw new Error('Release 标签与更新清单版本不一致，已拒绝使用')
  } else {
    manifest = {
      version,
      buildId: version,
      builtAt: rel.published_at || '',
      fileName: setup?.name || '',
      size: setup?.size || 0,
      sha512: '',
      notes: String(rel.body || '').slice(0, 500)
    }
  }
  manifest.downloadUrl = setup?.browser_download_url
  manifest.releaseUrl = rel.html_url
  return { manifest, releaseUrl: rel.html_url || '', origin: 'release' }
}

/** 读取官方仓库分支上的清单：上传 Release 之前也能检测更新 */
export async function fetchGithubRepoManifest(source: UpdateSourceConfig): Promise<OfficialCandidate> {
  if (!source.githubRepo) throw new Error('未配置官方 GitHub 更新源')
  const branch = source.rawBranch || 'main'
  const path = (source.manifestPath || 'updates/latest.json').replace(/^\/+/, '')
  const raw = `${source.rawBase}/${source.githubRepo}/${branch}/${path}`
  const res = await fetchWithTimeout(raw, 10000)
  if (!res.ok) throw new Error(`官方仓库清单返回 ${res.status}`)
  const manifest = (await res.json()) as UpdateManifest
  if (!manifest.version || !manifest.sha512) throw new Error('官方仓库清单不完整')

  let tag = `${source.releaseTagPrefix || 'v'}${manifest.version}`
  try {
    const r = await fetchWithTimeout(
      `${source.githubApi}/repos/${source.githubRepo}/releases/latest`,
      6000,
      { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EVE-NG-Desktop' } }
    )
    if (r.ok) {
      const rel = (await r.json()) as { tag_name?: string; assets?: GithubAsset[]; html_url?: string }
      if (rel.tag_name) tag = String(rel.tag_name)
      const setup = (rel.assets || []).find((a) => SETUP_ASSET_RE.test(a.name))
      if (setup) manifest.downloadUrl = setup.browser_download_url
      if (rel.html_url) manifest.releaseUrl = rel.html_url
    }
  } catch {
    /* 官方 API 不可达时回退为按版本构造的地址 */
  }
  const base = `https://github.com/${source.githubRepo}/releases/download/${tag}`
  if (!manifest.downloadUrl) {
    manifest.downloadUrl = `${base}/${encodeURIComponent(manifest.fileName || `EVE-NG Desktop Setup ${manifest.version}.exe`)}`
  }
  if (!manifest.releaseUrl) manifest.releaseUrl = `https://github.com/${source.githubRepo}/releases/tag/${tag}`
  return { manifest, releaseUrl: manifest.releaseUrl, origin: 'repo' }
}

/** 两个官方在线入口都试一遍；同版本时优先 Release（含真实 assets 下载地址） */
export async function fetchOfficialCandidates(source: UpdateSourceConfig): Promise<OfficialCandidate[]> {
  const tasks: Promise<OfficialCandidate>[] = [fetchGithubRelease(source)]
  if (source.githubRepo && source.manifestPath) tasks.push(fetchGithubRepoManifest(source))
  const settled = await Promise.allSettled(tasks)
  const list = settled
    .filter((r): r is PromiseFulfilledResult<OfficialCandidate> => r.status === 'fulfilled')
    .map((r) => r.value)
  if (!list.length) {
    const first = settled[0] as PromiseRejectedResult | undefined
    throw new Error((first?.reason as Error | undefined)?.message || '官方更新源不可用')
  }
  list.sort(
    (a, b) =>
      compareVersion(b.manifest.version, a.manifest.version) ||
      (a.origin === 'release' ? -1 : 1)
  )
  return list
}

/** 安装入口：只接受版本最高且验签通过的官方清单 */
export async function fetchOfficialManifest(source: UpdateSourceConfig): Promise<UpdateManifest> {
  const list = await fetchOfficialCandidates(source)
  const trusted = list.find((c) => verifyManifest(c.manifest, source))
  if (!trusted) {
    throw new Error('官方更新清单未通过签名验证，为避免非官方安装包，已拒绝自动更新')
  }
  return trusted.manifest
}

/** 全渠道检查：取版本更高者；桌面端与单测返回同一结构 */
export async function checkAllSources(
  currentVersion: string,
  sourceOverride?: UpdateSourceConfig
): Promise<UpdateCheckResult> {
  const source = sourceOverride || resolveUpdateSource()
  const channels: UpdateChannelResult[] = []
  const candidates: UpdateManifest[] = []
  let channelError = ''

  if (source.githubRepo) {
    try {
      const official = await fetchOfficialCandidates(source)
      for (const c of official) candidates.push(c.manifest)
      const top = official[0].manifest
      channels.push({
        channel: 'github',
        state: compareVersion(top.version, currentVersion) > 0 ? 'ok' : 'same',
        version: top.version
      })
    } catch (e) {
      channelError = (e as Error).message
      channels.push({ channel: 'github', state: 'error', error: channelError })
    }
  } else {
    channelError = '未配置官方 GitHub 更新源'
    channels.push({ channel: 'github', state: 'unavailable', error: channelError })
  }

  candidates.sort((a, b) => compareVersion(b.version, a.version))
  const best = candidates[0] || null
  const available = !!best && compareVersion(best.version, currentVersion) > 0
  const signatureVerified = best ? verifyManifest(best, source) : false

  return {
    currentVersion,
    available,
    channel: available ? 'github' : null,
    manifest: best,
    channels,
    sourceConfigured: !!source.githubRepo,
    officialUrl: source.officialUrl,
    signatureVerified,
    error: !best && channelError ? channelError : undefined
  }
}
