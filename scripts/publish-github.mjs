/**
 * 把当前版本的 exe 安装版与 latest.json 上传到 GitHub Releases。
 *
 * 前提：
 *   1) 已执行 npm run release（生成 dist/EVE-NG Desktop Setup <version>.exe 与 updates/latest.json）
 *   2) 源码已 push 到 update-source.json 指定的官方仓库
 *   3) 提供 GitHub token（fine-grained PAT，对目标仓库 Contents: Read and write）：
 *        GITHUB_TOKEN / GH_TOKEN 环境变量，或
 *        EVE_DESKTOP_GITHUB_TOKEN_FILE 指定文件，或
 *        ~/eve-ng-desktop-signing/github-token.txt
 *
 *   node scripts/publish-github.mjs --check   # 只做本地准备度检查，不联网
 *   npm run publish:github                    # 创建草稿 → 上传资产 → 正式发布 → 回读校验
 */
import { createPublicKey, verify as cryptoVerify, createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = JSON.parse(readFileSync(join(root, 'update-source.json'), 'utf8'))
const repo = source.githubRepo
const apiBase = (process.env.EVE_DESKTOP_GITHUB_API || source.githubApi || 'https://api.github.com').replace(/\/+$/, '')
const uploadBase = apiBase === 'https://api.github.com' ? 'https://uploads.github.com' : apiBase
const latest = JSON.parse(readFileSync(join(root, 'updates', 'latest.json'), 'utf8'))
const tag = process.env.EVE_DESKTOP_RELEASE_TAG || `v${latest.version}`
const branch = process.env.EVE_DESKTOP_RELEASE_BRANCH || source.rawBranch || 'main'
const checkOnly = process.argv.includes('--check')

const tokenFile =
  process.env.EVE_DESKTOP_GITHUB_TOKEN_FILE || join(homedir(), 'eve-ng-desktop-signing', 'github-token.txt')
let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''
if (!token && existsSync(tokenFile)) token = readFileSync(tokenFile, 'utf8').trim()
token = token.trim()

const assets = [
  { name: latest.fileName, assetName: latest.fileName.replace(/\s+/g, '.'), path: join(root, 'dist', latest.fileName) },
  { name: 'latest.json', assetName: 'latest.json', path: join(root, 'updates', 'latest.json') }
]

// ---------- 本地准备度检查 ----------
function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep)
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]))
  }
  return v
}
function canonicalManifest(manifest) {
  const { signature, keyId, downloadUrl, releaseUrl, ...rest } = manifest
  void signature
  void keyId
  void downloadUrl
  void releaseUrl
  return Buffer.from(JSON.stringify(sortDeep(rest)), 'utf8')
}
const pub = JSON.parse(readFileSync(join(root, 'signing', 'public-key.json'), 'utf8'))
const pubKey = createPublicKey({ key: Buffer.from(pub.publicKey, 'base64'), format: 'der', type: 'spki' })
const signatureOk = Boolean(latest.signature) && cryptoVerify(null, canonicalManifest(latest), pubKey, Buffer.from(latest.signature, 'base64'))

console.log(`[prep] 仓库        : ${repo} (${branch})`)
console.log(`[prep] Release     : ${tag}`)
console.log(`[prep] 清单签名    : ${signatureOk ? `已验证（${latest.keyId || pub.keyId}）` : '未签名 / 签名无效!'}`)
for (const a of assets) {
  console.log(`[prep] 资产        : ${a.assetName} (${existsSync(a.path) ? (statSync(a.path).size / 1048576).toFixed(1) + ' MB' : '缺失!'})`)
}
console.log(`[prep] Token       : ${token ? '已找到（内容不显示）' : `未找到（${tokenFile}）`}`)

const missing = assets.filter((a) => !existsSync(a.path))
if (!repo || missing.length) {
  console.error('[prep] 缺少资产或未配置 githubRepo，请先执行 npm run release')
  process.exit(1)
}
if (!signatureOk) {
  console.error('[prep] latest.json 未通过 Ed25519 验签，拒绝发布（请检查私钥与 scripts/sign-manifest.mjs）')
  process.exit(1)
}
if (checkOnly) {
  console.log('\n[check] 本地准备度检查完成；未联网、未改动远端内容。')
  process.exit(0)
}
if (!token) {
  console.error(`\n[publish] 未找到 token。请设置 GITHUB_TOKEN 或保存到 ${tokenFile}`)
  process.exit(1)
}

// ---------- GitHub REST ----------
const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'eve-ng-desktop-publisher'
}
async function api(method, path, { body, base = apiBase, raw, contentType } = {}) {
  const url = path.startsWith('http') ? path : `${base}${path}`
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(15 * 60 * 1000) }
  if (body !== undefined) {
    init.body = raw ? body : JSON.stringify(body)
    if (!raw) init.headers['Content-Type'] = 'application/json'
  }
  if (contentType) init.headers['Content-Type'] = contentType
  const res = await fetch(url, init)
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!res.ok) {
    const msg = typeof data === 'string' ? data : data?.message || JSON.stringify(data)
    throw new Error(`${method} ${path.replace(/^https?:\/\/[^/]+/, '')} → ${res.status}: ${String(msg).replaceAll(token, '<token>')}`)
  }
  return data
}
const enc = encodeURIComponent

let notes = `EVE-NG Desktop ${tag}（${latest.buildId}）\n\n${latest.notes || ''}`
try {
  const log = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  const m = log.match(/##[^\n]*\n([\s\S]*?)(?=\n## |$)/)
  if (m) notes = m[1].trim()
} catch {
  /* ignore */
}

console.log('\n[1/4] 准备 Release')
const allReleases = await api('GET', `/repos/${repo}/releases?per_page=100`)
let release = allReleases.find((r) => r.tag_name === tag)
if (release?.immutable && (release.assets?.length || 0) === 0) {
  console.log(`         已发布的不可变空 Release #${release.id} 无法补传资产，删除后改用草稿流程`)
  await api('DELETE', `/repos/${repo}/releases/${release.id}`)
  release = null
}
if (!release) {
  release = await api('POST', `/repos/${repo}/releases`, {
    body: { tag_name: tag, name: `EVE-NG Desktop ${tag}`, body: notes, draft: true, prerelease: false }
  })
  console.log(`         已创建草稿 Release #${release.id}`)
} else {
  console.log(`         复用已有 Release #${release.id}${release.draft ? '（草稿）' : ''}`)
}
const sealed = !!release.immutable && (release.assets?.length || 0) > 0

console.log('\n[2/4] 上传资产')
if (sealed) {
  console.log('         Release 已发布且不可变、资产齐全，跳过上传')
} else {
  const current = await api('GET', `/repos/${repo}/releases/${release.id}/assets?per_page=100`)
  for (const a of assets) {
    const old = current.find((x) => x.name === a.assetName)
    if (old) await api('DELETE', `/repos/${repo}/releases/assets/${old.id}`)
    const buf = readFileSync(a.path)
    process.stdout.write(`         ↑ ${a.assetName} (${(buf.length / 1048576).toFixed(1)} MB) ... `)
    const endpoint = `${uploadBase}/repos/${repo}/releases/${release.id}/assets?name=${enc(a.assetName)}`
    const out = await api('POST', endpoint, { body: buf, raw: true, contentType: 'application/octet-stream' })
    console.log(`${out.state || 'uploaded'} (${out.size} bytes)`)
  }
}

console.log('\n[3/4] 发布 Release')
if (release.draft) {
  await api('PATCH', `/repos/${repo}/releases/${release.id}`, { body: { draft: false, make_latest: 'true' } })
  console.log('         草稿已发布并标记为 Latest')
} else {
  await api('PATCH', `/repos/${repo}/releases/${release.id}`, { body: { make_latest: 'true' } }).catch(() => null)
  console.log('         Release 已是发布状态')
}

console.log('\n[4/4] 回读校验')
const finalRelease = await api('GET', `/repos/${repo}/releases/tags/${enc(tag)}`)
const finalAssets = await api('GET', `/repos/${repo}/releases/${finalRelease.id}/assets?per_page=100`)
for (const a of assets) {
  const hit = finalAssets.find((x) => x.name === a.assetName)
  const digest = hit?.digest || ''
  const localSha = createHash('sha256').update(readFileSync(a.path)).digest('hex')
  const sizeOk = Boolean(hit && hit.size === statSync(a.path).size)
  const digestOk = !digest || digest.toLowerCase() === `sha256:${localSha}`
  console.log(`         ${sizeOk && digestOk ? 'OK  ' : 'FAIL'} ${a.assetName}${hit ? ` (${hit.size} bytes${digest ? `, ${digest.slice(0, 23)}…` : ''})` : ' (缺失)'}`)
  if (!sizeOk || !digestOk) process.exitCode = 1
}
console.log(`\n[publish] 完成：https://github.com/${repo}/releases/tag/${tag}`)
console.log('[publish] 应用启动后会检查该 Release；验签 + SHA512 通过后自动升级到 exe 安装版。')
