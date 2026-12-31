/**
 * 桌面端安装包下载：多官方通道回退 + SHA512 强校验。
 *
 * 使用 Chromium 网络栈（Electron net.fetch），遵循系统代理 / PAC，与浏览器访问
 * GitHub Release 走同一套网络配置；失败时自动切换其它官方通道。
 */
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateManifest, UpdateProgress } from '../shared/types'

export interface FetchResponseLike {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  body: {
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> }
  } | null
}

export type DownloadFetch = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> }
) => Promise<FetchResponseLike>

export interface DownloadOptions {
  urls: string[]
  manifest: UpdateManifest
  destDir: string
  fetchImpl: DownloadFetch
  emit: (p: UpdateProgress) => void
  timeoutMs?: number
  attemptsPerUrl?: number
}

/** GitHub API 资产端点需要显式 Accept，否则返回 JSON 元数据而不是安装包 */
const API_ASSET_RE = /\/releases\/assets\/\d+(?:[?/#]|$)/

export const DOWNLOAD_UNREACHABLE =
  '更新清单已验证，但当前网络无法下载 GitHub 安装包。可在浏览器打开「官方 Release 页面」下载安装包，再点「选择本地安装包」完成升级。'

/** 校验本地安装包（自动下载或浏览器手动下载后选用）与官方清单的 SHA512 一致 */
export function verifyInstallerFile(
  filePath: string,
  manifest: UpdateManifest
): { ok: boolean; error?: string } {
  if (!manifest.sha512) return { ok: false, error: '官方清单缺少 SHA512，已拒绝安装' }
  if (!existsSync(filePath)) return { ok: false, error: '安装包不存在' }
  try {
    if (manifest.size > 0 && statSync(filePath).size !== manifest.size) {
      return { ok: false, error: '文件大小与官方清单不符，可能未下载完整' }
    }
    const hash = createHash('sha512').update(readFileSync(filePath)).digest('hex')
    if (hash !== manifest.sha512) return { ok: false, error: '安装包 SHA512 与官方清单不符，已拒绝安装' }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `读取安装包失败：${reason(e)}` }
  }
}

function reason(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.replace(/\s+/g, ' ').slice(0, 160)
}

async function writeBody(
  res: FetchResponseLike,
  dst: string,
  manifest: UpdateManifest,
  emit: (p: UpdateProgress) => void,
  signal: AbortSignal
): Promise<void> {
  if (!res.body) throw new Error('响应没有可读内容')
  const total = Number(res.headers.get('content-length')) || manifest.size || 0
  const reader = res.body.getReader()
  const out = createWriteStream(dst)
  let received = 0
  try {
    for (;;) {
      if (signal.aborted) throw new Error('下载已取消')
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      out.write(Buffer.from(value))
      received += value.length
      emit({
        phase: 'downloading',
        percent: total ? Math.min(99, Math.round((received / total) * 100)) : 0,
        text: `正在下载安装包… ${(received / 1024 / 1024).toFixed(1)} MB${total ? ` / ${(total / 1024 / 1024).toFixed(1)} MB` : ''}`
      })
    }
    await new Promise<void>((resolve, reject) => {
      out.once('error', reject)
      out.end(() => resolve())
    })
  } catch (e) {
    try {
      out.destroy()
    } catch {
      /* 忽略 */
    }
    throw e
  }
}

/** 逐个官方通道下载并校验 SHA512；全部失败才抛出统一的可读错误 */
export async function downloadVerifiedInstaller(opts: DownloadOptions): Promise<string> {
  const { urls, manifest, destDir, fetchImpl, emit } = opts
  if (!manifest.sha512) throw new Error('官方清单缺少 SHA512，请在 Release 页面手动下载')
  const candidates = [...new Set(urls.filter((u) => typeof u === 'string' && /^https:\/\//.test(u)))].slice(0, 4)
  if (!candidates.length) throw new Error('该版本没有提供桌面安装包下载地址')

  mkdirSync(destDir, { recursive: true })
  const dst = join(destDir, manifest.fileName || `EVE-NG Desktop Setup ${manifest.version}.exe`)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10 * 60 * 1000)
  const attempts = Math.max(1, opts.attemptsPerUrl ?? 2)
  const failures: string[] = []

  emit({ phase: 'downloading', percent: 0, text: '正在从官方 Release 下载安装包…' })
  try {
    for (let i = 0; i < candidates.length; i += 1) {
      const url = candidates[i]
      if (i > 0) emit({ phase: 'downloading', percent: 0, text: '正在切换官方下载通道…' })
      for (let k = 0; k < attempts; k += 1) {
        if (ctrl.signal.aborted) break
        try {
          const init = API_ASSET_RE.test(url)
            ? {
                signal: ctrl.signal,
                headers: { Accept: 'application/octet-stream', 'User-Agent': 'EVE-NG-Desktop' }
              }
            : { signal: ctrl.signal }
          const res = await fetchImpl(url, init)
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          await writeBody(res, dst, manifest, emit, ctrl.signal)

          emit({ phase: 'verifying', percent: 100, text: '正在校验安装包 SHA512…' })
          const hash = createHash('sha512').update(readFileSync(dst)).digest('hex')
          if (hash !== manifest.sha512) throw new Error('安装包 SHA512 与官方清单不符')
          return dst
        } catch (e) {
          failures.push(`${new URL(url).host}: ${reason(e)}`)
          try {
            rmSync(dst, { force: true })
          } catch {
            /* 忽略 */
          }
          if (ctrl.signal.aborted) break
          await new Promise((r) => setTimeout(r, 400 * (k + 1)))
        }
      }
      if (ctrl.signal.aborted) break
    }
  } finally {
    clearTimeout(timer)
  }
  console.error('[updater] 官方下载通道全部失败：', failures.join(' | '))
  throw new Error(DOWNLOAD_UNREACHABLE)
}
