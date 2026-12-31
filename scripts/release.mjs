/**
 * 发布 Windows exe 安装版：类型检查 + 构建 + electron-builder NSIS + 生成签名更新清单。
 *
 *   npm run release
 *   EVE_DESKTOP_VERSION=1.0.0 npm run release   （指定发布版本）
 *   EVE_DESKTOP_BUILD_ID=... npm run release    （指定构建号复现）
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { getBuildMeta, writeBuildInfo, getUpdateSource } = require('../build-meta.cjs')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const pkgPath = resolve(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))

function parseVersion(v) {
  const m = String(v || '')
    .trim()
    .match(/^[vV]?(\d+)\.(\d+)\.(\d+)$/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}
function cmpVersion(a, b) {
  const pa = parseVersion(a) || [0, 0, 0]
  const pb = parseVersion(b) || [0, 0, 0]
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2]
}

async function remoteLatestVersion() {
  const repo = getUpdateSource().githubRepo
  if (!repo) return ''
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'eve-ng-desktop-release' }
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(8000)
    })
    if (!r.ok) return ''
    const m = String((await r.json()).tag_name || '').match(/^v?(\d+\.\d+\.\d+)$/)
    return m ? m[1] : ''
  } catch {
    return ''
  }
}

const remote = await remoteLatestVersion()
if (remote) console.log(`[release] 远端已发布版本：${remote}`)
const exact = process.env.EVE_DESKTOP_VERSION
if (exact) {
  if (!parseVersion(exact)) {
    console.error(`[release] EVE_DESKTOP_VERSION 格式无效：${exact}（应为 x.y.z）`)
    process.exit(1)
  }
  if (remote && cmpVersion(exact, remote) <= 0) {
    console.error(`[release] 指定版本 ${exact} 未高于远端已发布版本 ${remote}，拒绝降级发布`)
    process.exit(1)
  }
  pkg.version = exact.replace(/^v/i, '')
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
} else if (remote && cmpVersion(remote, pkg.version) >= 0) {
  console.error(`[release] package.json 版本 ${pkg.version} 不高于远端已发布版本 ${remote}，请先提升版本号或设置 EVE_DESKTOP_VERSION`)
  process.exit(1)
}

/** 开源发版卫生检查：禁止把本地凭据、实验缓存、抓包与测试日志纳入 Git / 安装包 */
function checkRepoHygiene() {
  let tracked = ''
  try {
    tracked = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).stdout || ''
  } catch {
    return
  }
  const banned = [
    /(^|\/)(logs|cache|\.cache|userData|secrets|logical-topology|topology-cache)\//i,
    /\.(pcap|pcapng|rdp|vnc|unl|unl\.lock|pem|key)$/i,
    /(^|\/)(profile\.json|token\.txt|github-token\.txt)$/i
  ]
  const offenders = tracked
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((file) => banned.some((re) => re.test(file)))
  if (offenders.length) {
    console.error('[release] 发现被跟踪的缓存/凭据文件，拒绝发版：\n' + offenders.slice(0, 30).join('\n'))
    process.exit(1)
  }
  // 安装包只允许打包 out/**/*、package.json 与白名单 extraResources
  const files = (pkg.build && pkg.build.files) || []
  const unsafe = files.filter((f) => /(logs|cache|userData|secrets|\*\*\/\*)/i.test(f) && f !== 'out/**/*')
  if (unsafe.length) {
    console.error(`[release] build.files 含不安全打包规则：${unsafe.join(', ')}`)
    process.exit(1)
  }
  console.log('[release] 仓库卫生检查通过：无凭据、实验缓存、pcap 或测试日志入库')
}

checkRepoHygiene()

const version = pkg.version
const exeName = `EVE-NG Desktop Setup ${version}.exe`
const buildId = process.env.EVE_DESKTOP_BUILD_ID || getBuildMeta().buildId
process.env.EVE_DESKTOP_BUILD_ID = buildId
console.log(`\n=== EVE-NG Desktop 安装版发布 ${buildId} ===\n`)

const run = (cmd) => {
  console.log(`\n>>> ${cmd}`)
  const r = spawnSync(cmd, { cwd: root, shell: true, stdio: 'inherit', env: process.env })
  if (r.status !== 0) {
    console.error(`\n[release] 失败：${cmd} (exit ${r.status})`)
    process.exit(r.status || 1)
  }
}

run('npm run typecheck')
run('npx electron-vite build')
writeBuildInfo('dist')
run('npx electron-builder --win')

const exePath = resolve(root, 'dist', exeName)
if (!existsSync(exePath)) {
  console.error(`[release] 找不到安装包：${exePath}`)
  process.exit(1)
}

let releaseNotes = ''
try {
  const changelog = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8')
  const m = changelog.match(/##[^\n]*\n([\s\S]*?)(?=\n## |$)/)
  releaseNotes = m ? m[1].trim() : ''
} catch {
  /* ignore */
}

{
  const updateDir = resolve(root, 'updates')
  mkdirSync(updateDir, { recursive: true })
  const setupBuf = readFileSync(exePath)
  const latest = {
    version,
    buildId,
    builtAt: new Date().toISOString(),
    fileName: exeName,
    size: setupBuf.length,
    sha512: createHash('sha512').update(setupBuf).digest('hex'),
    notes: releaseNotes
  }
  writeFileSync(resolve(updateDir, 'latest.json'), JSON.stringify(latest, null, 2) + '\n')
  console.log('[updater] GitHub 更新清单已生成：updates/latest.json（仅 exe 安装版）')
}

run('node scripts/sign-manifest.mjs')

// 只保留最新版本的 exe 安装包
{
  const distDir = resolve(root, 'dist')
  const keep = new Set([exeName, `${exeName}.blockmap`])
  const artifact = /^EVE-NG Desktop Setup \d+\.\d+\.\d+\.exe(\.blockmap)?$/
  let removed = 0
  for (const name of readdirSync(distDir)) {
    if (!artifact.test(name) || keep.has(name)) continue
    try {
      unlinkSync(resolve(distDir, name))
      removed += 1
      console.log(`[clean] 已清理历史包 dist/${name}`)
    } catch (e) {
      console.warn(`[clean] 清理失败 dist/${name}: ${e.message}`)
    }
  }
  console.log(`[clean] 仅保留最新版本 ${version}，共清理 ${removed} 个历史包`)
}

console.log(`\n=== 发布构建完成 ${buildId} ===`)
console.log(`exe 安装版：dist/${exeName}`)
console.log(`在线清单：updates/latest.json（npm run publish:github 上传到 GitHub Release）`)
