import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ConsoleMode, ProfileRecord, SavedServer } from '@shared/types'

/** 单个服务器的持久化结构（密码仅在勾选记住密码且系统安全存储可用时加密保存） */
interface StoredServer {
  url: string
  username: string
  remember: boolean
  passwordEnc?: string
  consoleMode?: ConsoleMode
}

interface StoredProfiles {
  activeUrl?: string
  servers?: StoredServer[]
  /** 兼容 v1.4.7 及更早版本的单服务器结构 */
  url?: string
  username?: string
  remember?: boolean
  passwordEnc?: string
  consoleMode?: ConsoleMode
}

function profilePath(): string {
  return join(app.getPath('userData'), 'profile.json')
}

function normalizeMode(value: unknown): ConsoleMode {
  return value === 'h5-only' ? 'h5-only' : 'direct'
}

/** 服务器地址归一化：去掉首尾空白与末尾斜杠，用于匹配已保存记录 */
export function normalizeServerUrl(url: unknown): string {
  const text = String(url ?? '').trim()
  return text.replace(/\/+$/, '')
}

function serverKey(url: unknown): string {
  return normalizeServerUrl(url).toLowerCase()
}

function isEncryptionUsable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function readStored(): StoredProfiles {
  const file = profilePath()
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as StoredProfiles
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed
  } catch {
    return {}
  }
}

/** 把磁盘结构统一成服务器数组（含从旧版单服务器结构迁移） */
function storedServers(data: StoredProfiles): StoredServer[] {
  const list: StoredServer[] = []
  const seen = new Set<string>()
  const push = (raw: Partial<StoredServer> | undefined): void => {
    if (!raw || typeof raw.url !== 'string' || typeof raw.username !== 'string') return
    const url = normalizeServerUrl(raw.url)
    if (!url) return
    const key = serverKey(url)
    if (seen.has(key)) return
    seen.add(key)
    const entry: StoredServer = {
      url,
      username: raw.username,
      remember: Boolean(raw.remember),
      consoleMode: normalizeMode(raw.consoleMode)
    }
    if (typeof raw.passwordEnc === 'string' && raw.passwordEnc) entry.passwordEnc = raw.passwordEnc
    list.push(entry)
  }
  if (Array.isArray(data.servers)) {
    for (const item of data.servers) push(item)
  }
  // 旧版单服务器配置：迁移为列表中的第一条
  if (!list.length && typeof data.url === 'string') {
    push({
      url: data.url,
      username: typeof data.username === 'string' ? data.username : '',
      remember: Boolean(data.remember),
      passwordEnc: data.passwordEnc,
      consoleMode: data.consoleMode
    })
  }
  return list
}

function decryptPassword(entry: StoredServer): string {
  if (!entry.remember || !entry.passwordEnc || !isEncryptionUsable()) return ''
  try {
    return safeStorage.decryptString(Buffer.from(entry.passwordEnc, 'base64'))
  } catch {
    return ''
  }
}

function decryptServer(entry: StoredServer): SavedServer {
  return {
    url: entry.url,
    username: entry.username,
    password: decryptPassword(entry),
    remember: Boolean(entry.remember),
    consoleMode: normalizeMode(entry.consoleMode)
  }
}

function writeStored(activeUrl: string, servers: StoredServer[]): void {
  const file = profilePath()
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ activeUrl, servers }, null, 2), 'utf8')
  } catch {
    /* 配置写入失败不影响当前会话 */
  }
}

/** 读取全部已保存的服务器（密码仅在安全存储可用且勾选记住密码时解密返回） */
export function loadProfiles(): SavedServer[] {
  return storedServers(readStored()).map(decryptServer)
}

/** 读取上次使用的服务器连接信息 */
export function loadProfile(): ProfileRecord | null {
  const data = readStored()
  const servers = storedServers(data)
  if (!servers.length) return null
  const active = normalizeServerUrl(data.activeUrl)
  const entry = servers.find((item) => serverKey(item.url) === serverKey(active)) ?? servers[0]
  return decryptServer(entry)
}

/** 登录成功后保存：同一服务器覆盖更新并置顶，同时记录为当前活跃服务器 */
export function saveProfile(record: ProfileRecord): void {
  const url = normalizeServerUrl(record.url)
  if (!url) return
  const key = serverKey(url)
  const data = readStored()
  const rest = storedServers(data).filter((item) => serverKey(item.url) !== key)
  const entry: StoredServer = {
    url,
    username: String(record.username ?? '').trim(),
    remember: Boolean(record.remember),
    consoleMode: normalizeMode(record.consoleMode)
  }
  if (record.remember && record.password && isEncryptionUsable()) {
    try {
      entry.passwordEnc = safeStorage.encryptString(record.password).toString('base64')
    } catch {
      /* 加密失败时不落盘密码 */
    }
  }
  writeStored(url, [entry, ...rest])
}

/** 从列表移除一个已保存服务器；若移除的是当前活跃项则切换到剩余的第一项 */
export function removeStoredServer(url: string): SavedServer[] {
  const key = serverKey(url)
  const data = readStored()
  const servers = storedServers(data).filter((item) => serverKey(item.url) !== key)
  const active = servers.find((item) => serverKey(item.url) === serverKey(data.activeUrl))
  writeStored(active ? active.url : servers[0]?.url ?? '', servers)
  return servers.map(decryptServer)
}

/** 只更新当前活跃服务器的控制台模式，保留已保存的地址、用户名与加密密码 */
export function updateStoredConsoleMode(mode: ConsoleMode): void {
  const data = readStored()
  const servers = storedServers(data)
  if (!servers.length) return
  const active = normalizeServerUrl(data.activeUrl)
  const index = servers.findIndex((item) => serverKey(item.url) === serverKey(active))
  const target = servers[index >= 0 ? index : 0]
  target.consoleMode = normalizeMode(mode)
  writeStored(target.url, servers)
}
