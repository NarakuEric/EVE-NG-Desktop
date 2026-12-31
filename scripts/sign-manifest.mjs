/**
 * 用维护者私钥给更新清单签名（Ed25519）。
 *
 *   node scripts/sign-manifest.mjs
 *   EVE_DESKTOP_SIGN_KEY=<私钥 json 路径> node scripts/sign-manifest.mjs
 *
 * 私钥默认位于 ~/eve-ng-desktop-signing/private-key.json，绝不放进开源仓库；
 * 公钥 signing/public-key.json 随源码分发并在编译期固化进主进程产物。
 * 签名对象是「去掉 signature / keyId / downloadUrl / releaseUrl 后按键排序的规范 JSON」，
 * 验签端（src/main/update-source.ts）使用完全相同的规范化函数。
 */
import { createPrivateKey, sign } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const keyPath = process.env.EVE_DESKTOP_SIGN_KEY || join(homedir(), 'eve-ng-desktop-signing', 'private-key.json')
const pubPath = join(root, 'signing', 'public-key.json')

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep)
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortDeep(v[k])])
    )
  }
  return v
}

export function canonicalManifest(manifest) {
  const { signature, keyId, downloadUrl, releaseUrl, ...rest } = manifest
  void signature
  void keyId
  void downloadUrl
  void releaseUrl
  return Buffer.from(JSON.stringify(sortDeep(rest)), 'utf8')
}

if (!existsSync(keyPath)) {
  const p = join(root, 'updates', 'latest.json')
  if (existsSync(p)) {
    const m = JSON.parse(readFileSync(p, 'utf8'))
    delete m.signature
    delete m.keyId
    writeFileSync(p, JSON.stringify(m, null, 2) + '\n')
  }
  console.warn(`[sign] 未找到签名私钥（${keyPath}），清单保持未签名；应用不会自动安装未验签的更新包`)
  process.exit(0)
}

const priv = JSON.parse(readFileSync(keyPath, 'utf8'))
const pub = existsSync(pubPath) ? JSON.parse(readFileSync(pubPath, 'utf8')) : null
if (priv.algorithm !== 'Ed25519') throw new Error('私钥算法不是 Ed25519')
if (!pub || pub.keyId !== priv.keyId) throw new Error('公钥与私钥 keyId 不匹配，请检查 signing/public-key.json')
const key = createPrivateKey({ key: Buffer.from(priv.privateKey, 'base64'), format: 'der', type: 'pkcs8' })

const p = join(root, 'updates', 'latest.json')
if (existsSync(p)) {
  const manifest = JSON.parse(readFileSync(p, 'utf8'))
  delete manifest.signature
  delete manifest.keyId
  const signature = sign(null, canonicalManifest(manifest), key).toString('base64')
  writeFileSync(p, JSON.stringify({ ...manifest, keyId: priv.keyId, signature }, null, 2) + '\n')
  console.log(`[sign] latest.json 已签名（${priv.keyId}，${signature.length} 字节 base64）`)
}
