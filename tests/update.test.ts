import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UpdateManifest, UpdateSourceConfig } from '@shared/types'
import {
  canonicalManifest,
  checkAllSources,
  compareVersion,
  fetchOfficialCandidates,
  setNetworkFetch,
  verifyManifest
} from '../src/main/update-source'
import {
  downloadVerifiedInstaller,
  verifyInstallerFile,
  type FetchResponseLike
} from '../src/main/update-download'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const publicDer = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const keyId = 'test-key-2027'

function signManifest(manifest: UpdateManifest): UpdateManifest {
  const key = createPrivateKey({
    key: privateKey.export({ format: 'der', type: 'pkcs8' }),
    format: 'der',
    type: 'pkcs8'
  })
  const body = { ...manifest }
  delete body.signature
  delete body.keyId
  delete body.downloadUrl
  delete body.releaseUrl
  const signature = cryptoSign(null, canonicalManifest(body), key).toString('base64')
  return { ...body, keyId, signature }
}

function makeSource(over: Partial<UpdateSourceConfig> = {}): UpdateSourceConfig {
  return {
    githubRepo: 'test/repo',
    githubApi: 'https://api.mock',
    releaseTagPrefix: 'v',
    officialUrl: 'https://github.com/test/repo',
    publicKey: publicDer,
    keyId,
    rawBranch: 'main',
    manifestPath: 'updates/latest.json',
    rawBase: 'https://raw.mock',
    ...over
  }
}

function makeJsonResponse(body: unknown, status = 200): FetchResponseLike {
  const text = JSON.stringify(body)
  const bytes = new TextEncoder().encode(text)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
    text: async () => text,
    body: {
      getReader: () => {
        let done = false
        return {
          read: async () => {
            if (done) return { done: true }
            done = true
            return { done: false, value: bytes }
          }
        }
      }
    }
  } as unknown as Response
}

function makeBinaryResponse(bytes: Uint8Array, status = 200): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => {
        if (name.toLowerCase() === 'content-length') return String(bytes.length)
        return null
      }
    },
    body: {
      getReader: () => {
        let offset = 0
        return {
          read: async () => {
            if (offset >= bytes.length) return { done: true }
            const chunk = bytes.slice(offset, offset + 1024)
            offset += chunk.length
            return { done: false, value: chunk }
          }
        }
      }
    }
  }
}

function mockNetwork(manifest: UpdateManifest, tag = 'v1.0.1') {
  const signed = signManifest({ ...manifest, downloadUrl: undefined, releaseUrl: undefined })
  const release = {
    tag_name: tag,
    html_url: `https://github.com/test/repo/releases/tag/${tag}`,
    published_at: '2027-01-01T00:00:00Z',
    body: 'release notes',
    assets: [
      { name: 'latest.json', browser_download_url: 'https://api.mock/latest.json', size: 100 },
      {
        name: 'EVE-NG.Desktop.Setup.1.0.1.exe',
        browser_download_url: 'https://github.com/test/repo/releases/download/v1.0.1/EVE-NG.Desktop.Setup.1.0.1.exe',
        size: 100
      }
    ]
  }
  setNetworkFetch(async (url) => {
    if (url === 'https://api.mock/repos/test/repo/releases/latest') return makeJsonResponse(release)
    if (url === 'https://api.mock/latest.json') return makeJsonResponse(signed)
    if (url === 'https://raw.mock/test/repo/main/updates/latest.json') return makeJsonResponse(signed)
    if (url.includes('/assets/')) return makeBinaryResponse(new Uint8Array([1, 2, 3]))
    return makeJsonResponse({ message: 'not found' }, 404)
  })
  return signed
}

const baseManifest: UpdateManifest = {
  version: '1.0.1',
  buildId: '1.0.1+20270101-0100',
  builtAt: '2026-12-31T17:00:00.000Z',
  fileName: 'EVE-NG Desktop Setup 1.0.1.exe',
  size: 42,
  sha512: 'a'.repeat(128),
  notes: '**变更**\n- 新版本测试'
}

describe('updater version and signature', () => {
  it('compares semantic versions', () => {
    expect(compareVersion('1.0.1', '1.0.0')).toBeGreaterThan(0)
    expect(compareVersion('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersion('v0.9.9', '1.0.0')).toBeLessThan(0)
    expect(compareVersion('1.10.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareVersion('bad', '0.0.0')).toBe(0)
  })

  it('verifies manifest signatures and rejects tampering', () => {
    const source = makeSource()
    const signed = signManifest({ ...baseManifest })
    expect(verifyManifest(signed, source)).toBe(true)
    expect(verifyManifest({ ...signed, version: '9.9.9' }, source)).toBe(false)
    expect(verifyManifest({ ...signed, keyId: 'other' }, source)).toBe(false)
    expect(verifyManifest(signed, makeSource({ publicKey: '' }))).toBe(false)
  })

  it('keeps canonical manifest stable and ignores runtime fields', () => {
    const a = canonicalManifest({ ...baseManifest, downloadUrl: 'x', releaseUrl: 'y' }).toString()
    const b = canonicalManifest({ ...baseManifest }).toString()
    expect(a).toBe(b)
    expect(a.startsWith('{"buildId"')).toBe(true)
  })
})

describe('update source checks', () => {
  afterEach(() => {
    setNetworkFetch((url, init) => fetch(url, init))
  })

  it('finds a newer signed release and reports available', async () => {
    mockNetwork(baseManifest)
    const result = await checkAllSources('1.0.0', makeSource())
    expect(result.available).toBe(true)
    expect(result.channel).toBe('github')
    expect(result.signatureVerified).toBe(true)
    expect(result.manifest?.version).toBe('1.0.1')
    expect(result.manifest?.downloadUrl).toContain('EVE-NG.Desktop.Setup.1.0.1.exe')
    expect(result.channels[0].state).toBe('ok')
  })

  it('reports same version as not available', async () => {
    mockNetwork(baseManifest)
    const result = await checkAllSources('1.0.1', makeSource())
    expect(result.available).toBe(false)
    expect(result.channel).toBeNull()
    expect(result.signatureVerified).toBe(true)
    expect(result.channels[0].state).toBe('same')
  })

  it('still exposes newer manifest when signature is invalid but marks it untrusted', async () => {
    const source = makeSource()
    const unsigned = { ...baseManifest }
    setNetworkFetch(async (url) => {
      if (url.includes('/releases/latest')) {
        return makeJsonResponse({
          tag_name: 'v1.0.1',
          html_url: 'https://github.com/test/repo/releases/tag/v1.0.1',
          assets: [{ name: 'latest.json', browser_download_url: 'https://api.mock/latest.json', size: 1 }]
        })
      }
      if (url.includes('latest.json')) return makeJsonResponse(unsigned)
      return makeJsonResponse({}, 404)
    })
    const result = await checkAllSources('1.0.0', source)
    expect(result.available).toBe(true)
    expect(result.signatureVerified).toBe(false)
  })

  it('reports channel error when both sources are unreachable', async () => {
    setNetworkFetch(async () => makeJsonResponse({ message: 'offline' }, 500))
    const result = await checkAllSources('1.0.0', makeSource())
    expect(result.available).toBe(false)
    expect(result.error).toBeTruthy()
    expect(result.channels[0].state).toBe('error')
  })

  it('deduplicates candidates and prefers release download url', async () => {
    mockNetwork(baseManifest)
    const list = await fetchOfficialCandidates(makeSource())
    expect(list.length).toBeGreaterThanOrEqual(1)
    expect(list[0].origin).toBe('release')
    expect(list[0].manifest.downloadUrl).toContain('/releases/download/')
  })
})

function sha512(buf: Buffer): string {
  return createHash('sha512').update(buf).digest('hex')
}

describe('installer download and verification', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eve-desktop-update-test-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('verifies matching file and rejects wrong size/hash', () => {
    const buf = Buffer.from('fake-installer-bytes')
    const file = join(dir, 'setup.exe')
    writeFileSync(file, buf)
    const manifest = { ...baseManifest, size: buf.length, sha512: sha512(buf) }
    expect(verifyInstallerFile(file, manifest).ok).toBe(true)
    expect(verifyInstallerFile(file, { ...manifest, size: 1 }).ok).toBe(false)
    expect(verifyInstallerFile(file, { ...manifest, sha512: 'b'.repeat(128) }).ok).toBe(false)
    expect(verifyInstallerFile(join(dir, 'missing.exe'), manifest).ok).toBe(false)
  })

  it('downloads via fallback url, reports progress and verifies sha512', async () => {
    const payload = Buffer.alloc(4096, 7)
    const manifest = { ...baseManifest, size: payload.length, sha512: sha512(payload) }
    const progress: string[] = []
    const file = await downloadVerifiedInstaller({
      urls: ['https://api.mock/repos/test/repo/releases/assets/1', 'https://cdn.mock/setup.exe'],
      manifest,
      destDir: join(dir, 'dl'),
      fetchImpl: async (url, init) => {
        if (url.includes('/assets/')) {
          expect(init?.headers?.Accept).toBe('application/octet-stream')
          return makeBinaryResponse(new Uint8Array(payload))
        }
        return makeBinaryResponse(new Uint8Array(payload))
      },
      emit: (p) => progress.push(p.phase)
    })
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file).equals(payload)).toBe(true)
    expect(progress).toContain('downloading')
    expect(progress).toContain('verifying')
  })

  it('rejects a download whose sha512 does not match and cleans file', async () => {
    const payload = Buffer.alloc(1024, 1)
    const manifest = { ...baseManifest, size: payload.length, sha512: 'c'.repeat(128) }
    await expect(
      downloadVerifiedInstaller({
        urls: ['https://cdn.mock/setup.exe'],
        manifest,
        destDir: join(dir, 'dl'),
        attemptsPerUrl: 1,
        timeoutMs: 5000,
        fetchImpl: async () => makeBinaryResponse(new Uint8Array(payload)),
        emit: () => undefined
      })
    ).rejects.toThrow(/无法下载 GitHub 安装包/)
    expect(existsSync(join(dir, 'dl', manifest.fileName))).toBe(false)
  })
})
