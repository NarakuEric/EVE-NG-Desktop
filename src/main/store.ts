import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ConsoleMode, ProfileRecord } from '@shared/types'

interface StoredProfile {
  url: string
  username: string
  remember: boolean
  passwordEnc?: string
  consoleMode?: ConsoleMode
}

function profilePath(): string {
  return join(app.getPath('userData'), 'profile.json')
}

function normalizeMode(value: unknown): ConsoleMode {
  return value === 'h5-only' ? 'h5-only' : 'direct'
}

/**
 * 读取上次连接信息。密码仅在系统安全存储可用且用户勾选「记住密码」时加密保存，
 * 解密失败或平台不支持时静默降级为不返回密码（由用户重新输入）。
 */
export function loadProfile(): ProfileRecord | null {
  const file = profilePath()
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as StoredProfile
    if (!parsed || typeof parsed.url !== 'string' || typeof parsed.username !== 'string') return null
    let password = ''
    if (parsed.remember && parsed.passwordEnc && safeStorage.isEncryptionAvailable()) {
      try {
        password = safeStorage.decryptString(Buffer.from(parsed.passwordEnc, 'base64'))
      } catch {
        password = ''
      }
    }
    return {
      url: parsed.url,
      username: parsed.username,
      password,
      remember: Boolean(parsed.remember),
      consoleMode: normalizeMode(parsed.consoleMode)
    }
  } catch {
    return null
  }
}

export function saveProfile(record: ProfileRecord): void {
  const file = profilePath()
  const stored: StoredProfile = {
    url: record.url,
    username: record.username,
    remember: record.remember,
    consoleMode: normalizeMode(record.consoleMode)
  }
  if (record.remember && record.password && safeStorage.isEncryptionAvailable()) {
    try {
      stored.passwordEnc = safeStorage.encryptString(record.password).toString('base64')
    } catch {
      /* 加密失败时不落盘密码 */
    }
  }
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(stored, null, 2), 'utf8')
  } catch {
    /* 配置写入失败不影响当前会话 */
  }
}

/** 只更新控制台模式，保留已保存的地址、用户名与加密密码 */
export function updateStoredConsoleMode(mode: ConsoleMode): void {
  const file = profilePath()
  if (!existsSync(file)) return
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as StoredProfile
    if (!parsed || typeof parsed !== 'object') return
    parsed.consoleMode = normalizeMode(mode)
    writeFileSync(file, JSON.stringify(parsed, null, 2), 'utf8')
  } catch {
    /* 忽略写入失败 */
  }
}
