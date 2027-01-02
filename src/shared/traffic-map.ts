import type { ParsedPacket } from './packet-core'
import type { EveTopoLink } from './types'

/** 流向相位：request = 去程（发包），reply = 回程（回包） */
export type TrafficPhase = 'request' | 'reply'

/** 线缆流量动画样式 */
export type TrafficFlowStyle = 'meteor' | 'packet' | 'arrow' | 'dash'

export const TRAFFIC_FLOW_STYLES: { id: TrafficFlowStyle; label: string; hint: string }[] = [
  { id: 'meteor', label: '流星', hint: '亮头拖尾的流光沿链路移动，方向最醒目' },
  { id: 'packet', label: '数据包', hint: '小信封报文沿链路移动，类似 Packet Tracer' },
  { id: 'arrow', label: '箭头', hint: '连续箭头沿链路推进，指向清晰' },
  { id: 'dash', label: '虚线', hint: '虚线沿链路流动，较为柔和' }
]

export function normalizeTrafficFlowStyle(value: unknown): TrafficFlowStyle {
  return value === 'packet' || value === 'arrow' || value === 'dash' ? value : 'meteor'
}

export interface TrafficFlow {
  ingressNodeId: number
  ingressIface: string
  egressNodeId: number
  egressIface: string
  color: string
  title: string
  packets: number
  /** 去程（发包）或回程（回包）；缺省按去程处理 */
  phase?: TrafficPhase
  /** 回程（回包）的自定义颜色；缺省时由规则色沿色相环旋转得到对比色 */
  replyColor?: string
  /** 命中的流量过滤规则 UUID（用于按规则展示图例与着色） */
  ruleUuid?: string
  /** EVE 命中键：nodeId|ifaceId|filterUuid，用于按命中项计算累计报文增量 */
  hitKey?: string
}

/** 单个报文对应的线缆流动画（一包一动画，不做循环播放） */
export interface TrafficPulse {
  id: string
  ingressNodeId: number
  ingressIface: string
  egressNodeId: number
  egressIface: string
  color: string
  phase: TrafficPhase
  /** 产生该报文的过滤规则 UUID（若有） */
  ruleUuid?: string
  /** 加入时间戳（毫秒），用于清理历史队列 */
  at: number
}

export interface TrafficMatchHit {
  uuid: string
  packets: number
  bytes: number
  color: string
  title: string
  /** 规则的高亮时长（EVE 过滤规则 timeout，毫秒）；命中后流光保持该时长，期间再次命中自动续期 */
  timeout?: number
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

/** 逐包驱动的流光空闲窗口：报文持续到达期间一直保持，超过该时间没有新报文即判定报文已停止 */
export const CAPTURE_PACKET_IDLE_MS = 1200

export interface PacketFlowTracker<T> {
  /** 每收到一帧报文刷新对应流向的最近报文时间 */
  touch(key: string, value: T, now?: number): void
  /** 清理超过空闲窗口无新报文的流向，返回仍活跃的数量 */
  prune(now?: number): number
  /** 当前仍在空闲窗口内的流向（最近一帧报文之后未超过窗口） */
  active(now?: number): T[]
  /** 下一次最早的过期时间戳；没有活跃流向时返回 null */
  nextExpiry(now?: number): number | null
  clear(): void
  readonly size: number
}

/**
 * 抓包（逐包）驱动的流向活跃表：完全由真实报文到达决定生命周期——
 * 报文持续发送时每包刷新，流光一直保持；报文停止后超过空闲窗口立即移除，不做固定时长停留。
 */
export function createPacketFlowTracker<T>(idleMs = CAPTURE_PACKET_IDLE_MS): PacketFlowTracker<T> {
  const live = new Map<string, { value: T; at: number }>()
  const prune = (now: number): number => {
    for (const [key, entry] of live) {
      if (now - entry.at >= idleMs) live.delete(key)
    }
    return live.size
  }
  return {
    touch(key, value, now = Date.now()) {
      live.set(key, { value, at: now })
    },
    prune(now = Date.now()) {
      return prune(now)
    },
    active(now = Date.now()) {
      prune(now)
      const out: T[] = []
      for (const entry of live.values()) out.push(entry.value)
      return out
    },
    nextExpiry(now = Date.now()) {
      prune(now)
      let next: number | null = null
      for (const entry of live.values()) {
        const at = entry.at + idleMs
        if (next === null || at < next) next = at
      }
      return next
    },
    clear() {
      live.clear()
    },
    get size() {
      return live.size
    }
  }
}

/**
 * EVE /traffic-ws 会持续推送过滤规则的累计命中（计数不再增长后仍保留一段时间）。
 * 逐帧比较 packets/bytes 计数：只有计数增加才视为「报文仍在传递」并续期，
 * 否则 TTL 到期后自动从流光数据中移除，使线缆流光随报文结束而停止。
 */
export function createTrafficActivityTracker(ttlMs = 2200): TrafficActivityTracker {
  const last = new Map<string, { packets: number; bytes: number }>()
  const live = new Map<string, { nodeId: number; ifaceId: string; hit: TrafficMatchHit; at: number; ttl: number }>()
  // 规则自带 timeout（EVE 过滤规则高亮时长）时按其保持流光，限制在 1–60 秒之间
  const ttlOf = (hit: TrafficMatchHit): number => {
    const n = Number(hit.timeout)
    if (!Number.isFinite(n) || n <= 0) return ttlMs
    return Math.max(1000, Math.min(60000, Math.round(n)))
  }

  const keyOf = (nodeId: number, ifaceId: string, uuid: string): string =>
    `${nodeId}|${ifaceId}|${uuid}`

  const prune = (now: number): void => {
    for (const [key, entry] of live) {
      if (now - entry.at >= entry.ttl) live.delete(key)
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
                title: String(hit.title ?? ''),
                timeout: hit.timeout
              },
              at: now,
              ttl: ttlOf(hit)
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
        const at = entry.at + entry.ttl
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

export interface EvePacketDelta {
  hitKey: string
  count: number
}

export interface EvePacketCounter {
  /** 推入一帧 EVE 命中快照，返回各命中项相比上一帧新增的报文数（用于逐包生成线缆动画） */
  push(matches: TrafficMatchLike[]): EvePacketDelta[]
  clear(): void
}

/**
 * EVE 流量洞察的命中计数是「累计值」：按命中项（nodeId|ifaceId|filterUuid）比较相邻帧，
 * 只有计数增长的部分才算新发送的报文。首次见到某项时按其计数生成（有上限，避免历史累计刷屏），
 * 计数变小视为规则重建后的重置。
 */
export function createEvePacketCounter(firstCap = 12, stepCap = 40): EvePacketCounter {
  const last = new Map<string, number>()
  return {
    push(matches: TrafficMatchLike[]): EvePacketDelta[] {
      const out: EvePacketDelta[] = []
      for (const match of matches ?? []) {
        const nodeId = Number(match.nodeId)
        const ifaceId = String(match.ifaceId ?? '')
        for (const hit of match.filters ?? []) {
          if (!hit.uuid) continue
          const key = `${nodeId}|${ifaceId}|${hit.uuid}`
          const packets = Math.max(0, Math.floor(Number(hit.packets) || 0))
          const prev = last.get(key)
          let delta = 0
          if (prev === undefined) delta = Math.min(packets, firstCap)
          else if (packets > prev) delta = Math.min(packets - prev, stepCap)
          else if (packets < prev) delta = Math.min(packets, firstCap)
          last.set(key, packets)
          if (delta > 0) out.push({ hitKey: key, count: delta })
        }
      }
      return out
    },
    clear() {
      last.clear()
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
  filterColors: Record<string, string> = {},
  replyColors: Record<string, string> = {}
): TrafficFlow[] {
  const flows: TrafficFlow[] = []
  for (const match of matches) {
    const ingressNodeId = Number(match.nodeId)
    const ingressIface = String(ifaceNames[ingressNodeId]?.[String(match.ifaceId)] ?? '')
    for (const hit of match.filters) {
      const color = hit.color || filterColors[hit.uuid] || '#38bdf8'
      const title = hit.title || filterColors[hit.uuid] || ''
      const replyColor = replyColors[hit.uuid]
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
          packets: Number(hit.packets || 0),
          ruleUuid: hit.uuid,
          hitKey: `${ingressNodeId}|${String(match.ifaceId ?? '')}|${hit.uuid}`,
          ...(replyColor ? { replyColor } : {})
        }
        break
      }
      if (found) flows.push(found)
    }
  }
  return flows
}

function parseHexColor(hex: string): [number, number, number] | null {
  const text = String(hex ?? '').trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(text)) {
    return [parseInt(text[0] + text[0], 16), parseInt(text[1] + text[1], 16), parseInt(text[2] + text[2], 16)]
  }
  if (/^[0-9a-f]{6}/i.test(text)) {
    return [parseInt(text.slice(0, 2), 16), parseInt(text.slice(2, 4), 16), parseInt(text.slice(4, 6), 16)]
  }
  return null
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6
  else if (max === gn) h = ((bn - rn) / d + 2) / 6
  else h = ((rn - gn) / d + 4) / 6
  return [h, s, l]
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue = (t: number): number => {
    let x = t
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255]
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`
}

/**
 * 回程（回包）配色：把规则颜色沿色相环旋转约 150°，保持相同饱和度与亮度，
 * 让去程与回程在同一条链路上既有明显区分，又保持同等醒目程度。
 */
export function replyColorOf(color: string): string {
  const rgb = parseHexColor(color)
  if (!rgb) return '#fb7185'
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2])
  const shifted = (h + 150 / 360) % 1
  return toHex(hslToRgb(shifted, s, l))
}

function endpointKey(nodeId: number, iface: string): string {
  return `${nodeId}|${iface}`
}

/**
 * 为一组流向标注去程 / 回程：
 * - 同一链路上同一时刻只有一个方向：视为去程（request）；
 * - 两个方向同时活跃：先出现的方向（firstSeen 更早）为去程，反向为回程（reply）；
 *   同一轮同时出现时，报文数更多的一方为去程，仍相同则按节点编号较小的一方；
 * - 回程使用色相旋转后的对比色，与去程规则色区分。
 * firstSeen 以「节点 id|接口名」为键记录该方向首次检测到的时间戳。
 */
export function annotateTrafficPhases(
  flows: TrafficFlow[],
  firstSeen: Record<string, number> = {}
): TrafficFlow[] {
  if (!flows.length) return flows
  interface DirInfo {
    key: string
    nodeId: number
    first: number
    packets: number
  }
  const linkGroups = new Map<string, TrafficFlow[]>()
  for (const flow of flows) {
    if (!(flow.egressNodeId > 0)) continue
    const a = endpointKey(flow.ingressNodeId, flow.ingressIface)
    const b = endpointKey(flow.egressNodeId, flow.egressIface)
    const linkKey = a < b ? `${a}=${b}` : `${b}=${a}`
    const list = linkGroups.get(linkKey)
    if (list) list.push(flow)
    else linkGroups.set(linkKey, [flow])
  }

  const phaseOf = new Map<TrafficFlow, TrafficPhase>()
  for (const group of linkGroups.values()) {
    const dirs = new Map<string, DirInfo>()
    for (const flow of group) {
      const key = endpointKey(flow.ingressNodeId, flow.ingressIface)
      const seen = firstSeen[key]
      const first = typeof seen === 'number' && Number.isFinite(seen) ? seen : Number.POSITIVE_INFINITY
      const packets = Number(flow.packets) || 0
      const existing = dirs.get(key)
      if (existing) {
        existing.first = Math.min(existing.first, first)
        existing.packets += packets
      } else {
        dirs.set(key, { key, nodeId: flow.ingressNodeId, first, packets })
      }
    }
    let requestKey = ''
    if (dirs.size >= 2) {
      const ordered = [...dirs.values()].sort((x, y) => {
        if (x.first !== y.first) return x.first - y.first
        if (x.packets !== y.packets) return y.packets - x.packets
        if (x.nodeId !== y.nodeId) return x.nodeId - y.nodeId
        return x.key < y.key ? -1 : x.key > y.key ? 1 : 0
      })
      requestKey = ordered[0].key
    }
    for (const flow of group) {
      const key = endpointKey(flow.ingressNodeId, flow.ingressIface)
      phaseOf.set(flow, requestKey && key !== requestKey ? 'reply' : 'request')
    }
  }

  return flows.map((flow) => {
    const phase: TrafficPhase = phaseOf.get(flow) ?? 'request'
    if (phase === 'request') return { ...flow, phase }
    return { ...flow, phase, color: flow.replyColor || replyColorOf(flow.color) }
  })
}

/**
 * 根据已解析报文判断是请求（发包）还是应答（回包）：
 * ICMP Echo request/reply、ARP who-has/is-at、DNS query/response、TCP SYN / SYN-ACK 等。
 */
export function classifyPacketPhase(parsed: Partial<ParsedPacket> | null | undefined): TrafficPhase {
  if (!parsed) return 'request'
  const transport = String(parsed.transport || '').toUpperCase()
  const protocol = String(parsed.protocol || '').toUpperCase()
  const app = String(parsed.appProtocol || '').toUpperCase()
  const info = String(parsed.info || '')
  if (protocol.includes('ICMP') || transport.includes('ICMP')) {
    if (/echo[^,]*reply/i.test(info)) return 'reply'
    if (/echo[^,]*request/i.test(info)) return 'request'
    if (/unreachable|time exceeded|redirect/i.test(info)) return 'reply'
  }
  if (protocol === 'ARP' || transport === 'ARP') {
    if (/is at/i.test(info)) return 'reply'
    if (/who has|who-has/i.test(info)) return 'request'
  }
  if (app === 'DNS' || app === 'MDNS') {
    const srcPort = Number(parsed.srcPort || 0)
    const dstPort = Number(parsed.dstPort || 0)
    if (srcPort === 53 || srcPort === 5353) return 'reply'
    if (dstPort === 53 || dstPort === 5353) return 'request'
  }
  if (typeof parsed.tcpFlags === 'number') {
    const flags = parsed.tcpFlags
    const syn = (flags & 0x02) !== 0
    const ack = (flags & 0x10) !== 0
    if (syn && !ack) return 'request'
    if (syn || (flags & 0x04) !== 0 || (flags & 0x01) !== 0 || ack) return 'reply'
  }
  return 'request'
}
