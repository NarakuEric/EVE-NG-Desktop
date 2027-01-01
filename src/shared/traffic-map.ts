import type { EveTopoLink } from './types'

export interface TrafficFlow {
  ingressNodeId: number
  ingressIface: string
  egressNodeId: number
  egressIface: string
  color: string
  title: string
  packets: number
}

export interface TrafficMatchHit {
  uuid: string
  packets: number
  bytes: number
  color: string
  title: string
}

export interface TrafficMatchLike {
  nodeId: number
  ifaceId: string
  filters: TrafficMatchHit[]
}

export interface TrafficActivityTracker {
  /** 接收 EVE 推送的命中快照：只有计数继续增长才刷新活跃时间 */
  push(matches: TrafficMatchLike[], now?: number): TrafficMatchLike[]
  /** 当前仍处于传输中的命中（超过 TTL 无增长自动消失） */
  active(now?: number): TrafficMatchLike[]
  /** 下一次过期时间戳；没有活跃命中时返回 null */
  nextExpiry(now?: number): number | null
  clear(): void
}

/**
 * EVE /traffic-ws 会持续推送过滤规则的累计命中（计数不再增长后仍保留一段时间）。
 * 逐帧比较 packets/bytes 计数：只有计数增加才视为「报文仍在传递」并续期，
 * 否则 TTL 到期后自动从流光数据中移除，使线缆流光随报文结束而停止。
 */
export function createTrafficActivityTracker(ttlMs = 2200): TrafficActivityTracker {
  const last = new Map<string, { packets: number; bytes: number }>()
  const live = new Map<string, { nodeId: number; ifaceId: string; hit: TrafficMatchHit; at: number }>()

  const keyOf = (nodeId: number, ifaceId: string, uuid: string): string =>
    `${nodeId}|${ifaceId}|${uuid}`

  const prune = (now: number): void => {
    for (const [key, entry] of live) {
      if (now - entry.at >= ttlMs) live.delete(key)
    }
  }

  const active = (now = Date.now()): TrafficMatchLike[] => {
    prune(now)
    const grouped = new Map<string, TrafficMatchLike>()
    for (const entry of live.values()) {
      const groupKey = `${entry.nodeId}|${entry.ifaceId}`
      let row = grouped.get(groupKey)
      if (!row) {
        row = { nodeId: entry.nodeId, ifaceId: entry.ifaceId, filters: [] }
        grouped.set(groupKey, row)
      }
      row.filters.push({ ...entry.hit })
    }
    return [...grouped.values()]
  }

  return {
    push(matches, now = Date.now()) {
      for (const match of matches) {
        const nodeId = Number(match.nodeId)
        const ifaceId = String(match.ifaceId ?? '')
        for (const hit of match.filters) {
          if (!hit?.uuid) continue
          const key = keyOf(nodeId, ifaceId, hit.uuid)
          const packets = Number(hit.packets) || 0
          const bytes = Number(hit.bytes) || 0
          const prev = last.get(key)
          // 计数增长才算发生了新的报文传输；首次快照里为 0 的命中不算活跃
          const moved = packets > 0 || bytes > 0
          const grew = prev ? packets > prev.packets || bytes > prev.bytes : moved
          // 规则重新激活 / 计数重置（变小）且仍有计数时，按新传输处理
          const reset = !!prev && (packets < prev.packets || bytes < prev.bytes) && moved
          if (grew || reset) {
            live.set(key, {
              nodeId,
              ifaceId,
              hit: {
                uuid: hit.uuid,
                packets,
                bytes,
                color: String(hit.color ?? ''),
                title: String(hit.title ?? '')
              },
              at: now
            })
          }
          last.set(key, { packets, bytes })
        }
      }
      return active(now)
    },
    active,
    nextExpiry(now = Date.now()) {
      prune(now)
      let next: number | null = null
      for (const entry of live.values()) {
        const at = entry.at + ttlMs
        if (next === null || at < next) next = at
      }
      return next
    },
    clear() {
      last.clear()
      live.clear()
    }
  }
}

function nodeRefId(ref: unknown): number {
  const text = String(ref ?? '').trim()
  const m = /^(?:node[_\-]?)?(\d+)$/i.exec(text)
  if (m) return Number(m[1])
  const plain = Number(text)
  return Number.isInteger(plain) && plain > 0 ? plain : 0
}

function isNetworkRef(ref: unknown, declared?: string): boolean {
  if (declared === 'network') return true
  return /^network/i.test(String(ref ?? ''))
}

/**
 * 把 EVE /traffic-ws 的接口入方向命中映射为链路流向。
 * EVE 把命中归到「报文进入的接口」，因此流向为：对端 → 命中接口。
 * 共享网络对象链路无法准确判向，标记 egressNodeId = 0，画布按无方向呼吸显示。
 */
export function mapTrafficMatches(
  matches: TrafficMatchLike[],
  topology: EveTopoLink[],
  ifaceNames: Record<number, Record<string, string>>,
  filterColors: Record<string, string> = {}
): TrafficFlow[] {
  const flows: TrafficFlow[] = []
  for (const match of matches) {
    const ingressNodeId = Number(match.nodeId)
    const ingressIface = String(ifaceNames[ingressNodeId]?.[String(match.ifaceId)] ?? '')
    for (const hit of match.filters) {
      const color = hit.color || filterColors[hit.uuid] || '#38bdf8'
      const title = hit.title || filterColors[hit.uuid] || ''
      let found: TrafficFlow | null = null
      for (const link of topology) {
        const srcNode = nodeRefId(link.source)
        const dstNode = nodeRefId(link.destination)
        const srcNet = isNetworkRef(link.source, link.source_type)
        const dstNet = isNetworkRef(link.destination, link.destination_type)
        const srcMatch =
          srcNode === ingressNodeId &&
          (String(link.source_interfaceId ?? '') === String(match.ifaceId) ||
            (!ingressIface || link.source_label === ingressIface))
        const dstMatch =
          dstNode === ingressNodeId &&
          (String(link.destination_interfaceId ?? '') === String(match.ifaceId) ||
            (!ingressIface || link.destination_label === ingressIface))
        if (!srcMatch && !dstMatch) continue
        const otherIsNetwork = srcMatch ? dstNet : srcNet
        const otherNode = srcMatch ? dstNode : srcNode
        const otherIface = srcMatch ? link.destination_label || '' : link.source_label || ''
        found = {
          ingressNodeId,
          ingressIface: ingressIface || (srcMatch ? link.source_label || '' : link.destination_label || ''),
          egressNodeId: otherIsNetwork || otherNode === ingressNodeId ? 0 : otherNode,
          egressIface: otherIsNetwork ? '' : otherIface,
          color,
          title,
          packets: Number(hit.packets || 0)
        }
        break
      }
      if (found) flows.push(found)
    }
  }
  return flows
}
