/**
 * 节点 console 类型与目标解析（前后端共用）。
 * 规则参考 EVE-NG Lab Exam（作者 Caigou，CC BY-NC-SA 4.0）的 src/shared/console.ts，
 * 并结合本桌面端的 H5 票据通道做了精简。
 */
export type ConsoleConnectKind = 'telnet' | 'vnc' | 'rdp'

export interface ConsoleEndpoint {
  host: string
  port: number
  reliable: boolean
}

export function consoleKindOf(consoleType?: string, url?: string): string {
  const c = String(consoleType || '').trim().toLowerCase()
  const u = String(url || '').trim().toLowerCase()
  if (c && c !== 'telnet') return c
  if (/^\/rdp\/|^rdp:|guac/.test(u)) return /tls/.test(u) ? 'rdp-tls' : 'rdp'
  if (/^\/vnc\/|^vnc:|rfb/.test(u)) return 'vnc'
  if (/^\/spice\/|^spice:/.test(u)) return 'spice'
  return c || 'telnet'
}

export function consoleConnectKindOf(consoleType?: string, url?: string): ConsoleConnectKind {
  const kind = consoleKindOf(consoleType, url)
  if (kind === 'vnc') return 'vnc'
  if (kind.startsWith('rdp')) return 'rdp'
  return 'telnet'
}

export function resolveConsoleEndpoint(
  url: string | undefined,
  eveHost: string,
  nodeId: number,
  type: ConsoleConnectKind = 'telnet'
): ConsoleEndpoint {
  const host = String(eveHost || '127.0.0.1').trim()
  const fallback = type === 'vnc' ? 5900 + nodeId : 32768 + nodeId
  const result: ConsoleEndpoint = { host, port: fallback, reliable: false }
  const raw = String(url || '').trim()
  if (!raw) return result
  try {
    const isRelative = raw.startsWith('/')
    const u = new URL(isRelative ? `http://${host}${raw}` : raw)
    const targetHost = isRelative ? u.searchParams.get('target') : null
    if (targetHost && !['127.0.0.1', 'localhost', '0.0.0.0'].includes(targetHost)) {
      result.host = targetHost
    } else if (!isRelative && u.hostname) {
      // 绝对 vnc:// 地址以自身主机为准（含本地/测试地址）
      result.host = u.hostname
    } else if (u.hostname && !['127.0.0.1', 'localhost', '0.0.0.0'].includes(u.hostname)) {
      result.host = u.hostname
    }
    const portText = isRelative ? u.searchParams.get('port') : u.port
    const p = Number(portText)
    if (Number.isInteger(p) && p > 0 && p <= 65535) {
      result.port = p
      result.reliable = true
    }
  } catch {
    /* 地址无法解析时保留兜底端口 */
  }
  return result
}
