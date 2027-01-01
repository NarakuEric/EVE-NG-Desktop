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

/**
 * 旁听 EVE Pro 的 /traffic-ws，把接口入方向命中转发给渲染层，用于拓扑线缆流向动画。
 * 与 EVE-NG Lab Exam 助手的 traffic-direction 方案一致：不改 EVE 消息、不改原生高亮。
 */
export class TrafficManager {
  private ws: WebSocket | null = null
  private owner: WebContents | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private stopped = true
  private labId = ''
  private tenantId = ''

  start(eve: EveClient, owner: WebContents, labId = '', tenantId = ''): void {
    this.stop()
    this.stopped = false
    this.owner = owner
    this.labId = labId
    this.tenantId = tenantId
    this.connect(eve)
  }

  private connect(eve: EveClient): void {
    if (this.stopped) return
    const base = eve.getServerBase()
    if (!base) return
    let wsUrl = ''
    try {
      const u = new URL(base)
      u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
      u.pathname = '/traffic-ws'
      const params = new URLSearchParams()
      if (this.labId) params.set('lab_id', this.labId)
      if (this.tenantId) params.set('tenant_id', this.tenantId)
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
    this.ws = ws

    ws.on('message', (raw) => {
      if (this.owner?.isDestroyed()) return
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
          this.owner?.send('traffic:matches', [])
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
        if (matches.length) this.owner?.send('traffic:matches', matches)
      } catch {
        /* 忽略无法解析的帧 */
      }
    })

    ws.on('error', () => {
      /* 由 close 统一安排重连 */
    })
    ws.on('close', () => {
      if (this.ws !== ws) return
      this.ws = null
      if (!this.stopped) {
        this.restartTimer = setTimeout(() => this.connect(eve), 4000)
        this.restartTimer.unref?.()
      }
    })
  }

  stop(): void {
    this.stopped = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const ws = this.ws
    this.ws = null
    this.owner = null
    try {
      ws?.close()
    } catch {
      /* 忽略 */
    }
  }
}
