/**
 * 构建元信息与官方更新源配置（单一来源）。
 *
 * - 被 electron.vite.config.ts require 后在编译期通过 define 注入：
 *   主进程 __UPDATE_CONFIG__，渲染进程 __BUILD_META__ / __AUTHOR_INFO__
 * - 可在发布脚本中调用 writeBuildInfo() 落盘 dist/build-info.json
 * - 需要复现某次构建时可用环境变量 EVE_DESKTOP_BUILD_ID 覆盖构建号
 */
const fs = require('node:fs')
const path = require('node:path')

const root = __dirname
const pkgPath = path.join(root, 'package.json')

function getBuildMeta() {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  // 面向国内用户，统一以 UTC+8 标记构建时间
  const local = new Date(Date.now() + 8 * 60 * 60 * 1000)
  const p = (n) => String(n).padStart(2, '0')
  const y = local.getUTCFullYear()
  const mo = p(local.getUTCMonth() + 1)
  const d = p(local.getUTCDate())
  const hh = p(local.getUTCHours())
  const mm = p(local.getUTCMinutes())
  const ss = p(local.getUTCSeconds())
  const stamp = `${y}${mo}${d}-${hh}${mm}`
  return {
    version: pkg.version,
    buildId: process.env.EVE_DESKTOP_BUILD_ID || `${pkg.version}+${stamp}`,
    stamp,
    builtAt: `${y}-${mo}-${d} ${hh}:${mm}:${ss} +08:00`
  }
}

/** 写 build-info.json，便于在安装包目录直接确认这一版是什么 */
function writeBuildInfo(dir) {
  const target = path.resolve(root, dir || 'dist')
  fs.mkdirSync(target, { recursive: true })
  const meta = {
    product: 'EVE-NG Desktop',
    ...getBuildMeta(),
    generatedAt: new Date().toISOString()
  }
  const file = path.join(target, 'build-info.json')
  fs.writeFileSync(file, JSON.stringify(meta, null, 2) + '\n')
  console.log(`[build-info] ${meta.buildId} ${meta.builtAt} -> ${file}`)
}

/**
 * 官方更新源：编译期固化进主进程 bundle，运行时可用环境变量覆盖（仅用于调试 / 测试）。
 * 不放在用户数据目录，避免被随意改写成第三方更新源。
 * publicKey / keyId 随官方构建固化，用于验证更新清单的 Ed25519 签名。
 */
function getUpdateSource() {
  let file = {}
  try {
    file = JSON.parse(fs.readFileSync(path.join(root, 'update-source.json'), 'utf8'))
  } catch {
    /* ignore */
  }
  let pub = {}
  try {
    pub = JSON.parse(fs.readFileSync(path.join(root, 'signing', 'public-key.json'), 'utf8'))
  } catch {
    /* ignore */
  }
  const githubRepo = process.env.EVE_DESKTOP_GITHUB_REPO || file.githubRepo || ''
  return {
    githubRepo,
    githubApi: process.env.EVE_DESKTOP_GITHUB_API || file.githubApi || 'https://api.github.com',
    releaseTagPrefix: file.releaseTagPrefix || 'v',
    officialUrl: file.officialUrl || (githubRepo ? `https://github.com/${githubRepo}` : ''),
    publicKey: pub.publicKey || file.publicKey || '',
    keyId: pub.keyId || file.keyId || '',
    rawBranch: file.rawBranch || 'main',
    manifestPath: file.manifestPath || 'updates/latest.json',
    rawBase: process.env.EVE_DESKTOP_GITHUB_RAW || file.rawBase || 'https://raw.githubusercontent.com'
  }
}

/** 作者 / 官方渠道信息：编译期注入前端「关于」面板，单一来源 author.json */
function getIdentity() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'author.json'), 'utf8'))
  } catch {
    return {}
  }
}

module.exports = { getBuildMeta, writeBuildInfo, getUpdateSource, getIdentity }

if (require.main === module && process.argv.includes('--write')) {
  writeBuildInfo(process.argv[process.argv.indexOf('--write') + 1] || 'dist')
}
