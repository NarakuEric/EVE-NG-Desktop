import WebSocket from 'ws'
import type { WebContents } from 'electron'
import type { EveClient } from './eve-client'

export interface TrafficFilterHit {
  uuid: string
  packets: number
  bytes: number
  color: string
  title: string
}

export interface TrafficMatch {
  nodeId: number
  ifaceId: string
  filters: TrafficFilterHit[]
}

interface TrafficSession {
  key: string
  ws: WebSocket | null
  owner: WebContents
  restartTimer: NodeJS.Timeout | null
  stopped: boolean
  labId: string
  tenantId: string
}

/**
 * 旁听 EVE Pro 的 /traffic-ws，把接口入方向命中转发给对应实验的渲染层。
 * 按实验隔离：每个打开的实验各自持有一条 WS 订阅，关闭某个实验只停掉它自己的订阅。
 * 与 EVE-NG Lab Exam 助手的 traffic-direction 方案一致：不改 EVE 消息、不改原生高亮。
 */
export class TrafficManager {
  private sessions = new Map<string, TrafficSession>()

  start(eve: EveClient, owner: WebContents, key: string, labId = '', tenantId = ''): void {
    this.stop(key)
    const session: TrafficSession = {
      key,
      ws: null,
      owner,
      restartTimer: null,
      stopped: false,
      labId,
      tenantId
    }
    this.sessions.set(key, session)
    this.connect(eve, session)
  }

  /** 不传 key 时停止全部订阅（退出登录 / 应用关闭） */
  stop(key?: string): void {
    if (key !== undefined) {
      this.stopSession(this.sessions.get(key))
      this.sessions.delete(key)
      return
    }
    for (const session of this.sessions.values()) this.stopSession(session)
    this.sessions.clear()
  }

  private stopSession(session: TrafficSession | undefined): void {
    if (!session) return
    session.stopped = true
    if (session.restartTimer) {
      clearTimeout(session.restartTimer)
      session.restartTimer = null
    }
    const ws = session.ws
    session.ws = null
    try {
      ws?.close()
    } catch {
      /* 忽略 */
    }
  }

  private connect(eve: EveClient, session: TrafficSession): void {
    if (session.stopped || this.sessions.get(session.key) !== session) return
    const base = eve.getServerBase()
    if (!base) return
    let wsUrl = ''
    try {
      const u = new URL(base)
      u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
      u.pathname = '/traffic-ws'
      const params = new URLSearchParams()
      if (session.labId) params.set('lab_id', session.labId)
      if (session.tenantId) params.set('tenant_id', session.tenantId)
      u.search = params.toString()
      wsUrl = u.toString()
    } catch {
      return
    }
    const cookie = eve.getCookieHeader()
    const ws = new WebSocket(wsUrl, {
      headers: cookie ? { Cookie: cookie } : {},
      rejectUnauthorized: false,
      handshakeTimeout: 10000
    })
    session.ws = ws

    ws.on('message', (raw) => {
      if (session.owner.isDestroyed() || this.sessions.get(session.key) !== session) return
      try {
        const msg = JSON.parse(String(raw)) as {
          traffic_matches?: Array<{
            src_node_id?: unknown
            src_interface_id?: unknown
            filters?: Array<{
              filter_uuid?: unknown
              packets?: unknown
              bytes?: unknown
              color?: unknown
              title?: unknown
            }>
          }>
        }
        const rows = msg.traffic_matches
        if (!Array.isArray(rows)) return
        // EVE 推送空命中（规则删除或超时）时同步清空画布流光
        if (!rows.length) {
          session.owner.send('traffic:matches', [])
          return
        }
        const matches: TrafficMatch[] = []
        for (const r of rows) {
          const nodeId = Number(r.src_node_id)
          if (!Number.isFinite(nodeId) || nodeId <= 0) continue
          const ifaceId = String(r.src_interface_id ?? '')
          const rawFilters: Array<Record<string, unknown>> = Array.isArray(r.filters)
            ? (r.filters as Array<Record<string, unknown>>)
            : [r as unknown as Record<string, unknown>]
          const filters = rawFilters
            .map((f) => ({
              uuid: String(f.filter_uuid ?? ''),
              packets: Number(f.packets ?? 0),
              bytes: Number(f.bytes ?? 0),
              color: String(f.color ?? ''),
              title: String(f.title ?? '')
            }))
            .filter((f) => f.uuid)
          if (filters.length) matches.push({ nodeId, ifaceId, filters })
        }
        if (matches.length) session.owner.send('traffic:matches', matches)
      } catch {
        /* 忽略无法解析的帧 */
      }
    })

    ws.on('error', () => {
      /* 由 close 统一安排重连 */
    })
    ws.on('close', () => {
      if (session.ws !== ws) return
      session.ws = null
      if (!session.stopped && this.sessions.get(session.key) === session) {
        session.restartTimer = setTimeout(() => this.connect(eve, session), 4000)
        session.restartTimer.unref?.()
      }
    })
  }
}
