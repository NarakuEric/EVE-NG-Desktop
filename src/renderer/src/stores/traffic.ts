import { defineStore } from 'pinia'
import {
  annotateTrafficPhases,
  CAPTURE_PACKET_IDLE_MS,
  classifyPacketPhase,
  createEvePacketCounter,
  createPacketFlowTracker,
  createTrafficActivityTracker,
  mapTrafficMatches,
  normalizeTrafficFlowStyle,
  replyColorOf,
  type TrafficFlow,
  type TrafficFlowStyle,
  type TrafficMatchLike,
  type TrafficPulse
} from '@shared/traffic-map'
import type { ParsedPacket } from '@shared/packet-core'
import type { EveTopoLink, TrafficFilterInfo } from '@shared/types'
import { useWorkspaceStore } from './workspace'

const STORAGE_KEY = 'eve-desktop.trafficFlow.v1'
const STYLE_KEY = 'eve-desktop.trafficStyle.v1'
const REPLY_COLORS_KEY = 'eve-desktop.trafficReplyColors.v1'
let offMatches: (() => void) | null = null
/** 每个命中方向首次被检测到的时间（nodeId|ifaceId → 时间戳），用于在同一链路的两路流中区分去程与回程 */
const firstSeen = new Map<string, number>()
/** EVE 过滤规则命中追踪：计数不再增长后按规则高亮时长（timeout）到期自动移除流光 */
const matchTracker = createTrafficActivityTracker(2500)
let matchExpiryTimer: ReturnType<typeof setTimeout> | null = null
let matchSignature = ''
/** 抓包驱动的逐包流向：报文持续到达就一直保持，停止后超过空闲窗口立即熄灭 */
const packetFlows = createPacketFlowTracker<TrafficFlow>(CAPTURE_PACKET_IDLE_MS)
let packetExpiryTimer: ReturnType<typeof setTimeout> | null = null
/** EVE 累计命中计数差分器：只把计数增长的部分当作新发送的报文 */
const eveCounter = createEvePacketCounter(12, 40)
/** 最近由抓包驱动过的链路（linkPairKey → 最近时间），该链路上不再重复生成 EVE 脉冲 */
const recentCaptureLinks = new Map<string, number>()
let pulseSeq = 0
const PULSE_KEEP_MS = 8000
const PULSE_MAX = 240

function linkPairKey(a: number, b: number): string {
  return a > 0 && b > 0 ? [Math.min(a, b), Math.max(a, b)].join('-') : `0-${Math.max(a, b)}`
}

type ReplyColorStore = Record<string, Record<string, string>>

function readReplyStore(): ReplyColorStore {
  try {
    const raw = localStorage.getItem(REPLY_COLORS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as ReplyColorStore) : {}
  } catch {
    return {}
  }
}

/** 读取某实验各条过滤规则自定义的回程（回包）颜色，键为规则 uuid */
export function loadReplyColorOverrides(labPath: string): Record<string, string> {
  if (!labPath) return {}
  const all = readReplyStore()
  const row = all[labPath]
  if (!row || typeof row !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [uuid, color] of Object.entries(row)) {
    if (typeof color === 'string' && /^#[0-9a-f]{3,8}$/i.test(color)) out[uuid] = color
  }
  return out
}

/** 保存 / 清除某条过滤规则的自定义回程颜色（color 传 null 表示恢复自动对比色） */
export function saveReplyColorOverride(labPath: string, uuid: string, color: string | null): void {
  if (!labPath || !uuid) return
  const all = readReplyStore()
  const row = { ...(all[labPath] ?? {}) }
  if (color && /^#[0-9a-f]{3,8}$/i.test(color)) row[uuid] = color
  else delete row[uuid]
  if (Object.keys(row).length) all[labPath] = row
  else delete all[labPath]
  try {
    localStorage.setItem(REPLY_COLORS_KEY, JSON.stringify(all))
  } catch {
    /* 忽略本地存储不可用 */
  }
}

function signatureOf(matches: TrafficMatchLike[]): string {
  return matches
    .map((m) =>
      [
        m.nodeId,
        m.ifaceId,
        m.filters.map((f) => `${f.uuid}:${f.packets}:${f.bytes}:${f.color}:${f.title}`).join(',')
      ].join('|')
    )
    .join(';')
}

function stopMatchExpiry(): void {
  if (matchExpiryTimer) {
    clearTimeout(matchExpiryTimer)
    matchExpiryTimer = null
  }
}

function stopPacketExpiry(): void {
  if (packetExpiryTimer) {
    clearTimeout(packetExpiryTimer)
    packetExpiryTimer = null
  }
}

/** 每个抓包链路的本端 MAC（广播/组播帧学习）与首次单帧建立的对端角色 */
const localMacs = new Map<string, Set<string>>()
const linkRoles = new Map<string, { local: string; peer: string }>()

const PROTO_COLOR: Record<string, string> = {
  ARP: '#f59e0b',
  ICMP: '#38bdf8',
  ICMPv6: '#38bdf8',
  TCP: '#22c55e',
  UDP: '#a855f7',
  DNS: '#06b6d4',
  HTTP: '#ec4899',
  TLS: '#eab308',
  DHCP: '#8b5cf6',
  STP: '#6366f1',
  RSTP: '#6366f1',
  MSTP: '#6366f1',
  LLDP: '#14b8a6',
  BGP: '#f43f5e',
  OSPF: '#f97316'
}

function isBroadcastMac(mac?: string): boolean {
  if (!mac) return true
  const m = mac.toLowerCase()
  return m === 'ff:ff:ff:ff:ff:ff' || m.startsWith('01:00:5e') || m.startsWith('01:80:c2') || m.startsWith('33:33:')
}

function peerOf(
  nodeId: number,
  ifaceId: number,
  ifaceNames: Record<number, Record<string, string>>,
  topology: EveTopoLink[]
): { nodeId: number; iface: string } | null {
  const ifaceName = String(ifaceNames[nodeId]?.[String(ifaceId)] ?? '')
  for (const link of topology ?? []) {
    const src = /^(?:node[_-]?)?(\d+)$/i.exec(String(link.source ?? ''))
    const dst = /^(?:node[_-]?)?(\d+)$/i.exec(String(link.destination ?? ''))
    const srcId = src ? Number(src[1]) : 0
    const dstId = dst ? Number(dst[1]) : 0
    if (srcId === nodeId && String(link.source_interfaceId ?? '') === String(ifaceId)) {
      if (dstId && dstId !== nodeId) return { nodeId: dstId, iface: link.destination_label || '' }
    }
    if (dstId === nodeId && String(link.destination_interfaceId ?? '') === String(ifaceId)) {
      if (srcId && srcId !== nodeId) return { nodeId: srcId, iface: link.source_label || '' }
    }
    if (srcId === nodeId && ifaceName && link.source_label === ifaceName && dstId && dstId !== nodeId) {
      return { nodeId: dstId, iface: link.destination_label || '' }
    }
    if (dstId === nodeId && ifaceName && link.destination_label === ifaceName && srcId && srcId !== nodeId) {
      return { nodeId: srcId, iface: link.source_label || '' }
    }
  }
  return null
}

interface TrafficState {
  enabled: boolean
  style: TrafficFlowStyle
  matches: TrafficMatchLike[]
  /** 当前实验已配置的流量过滤规则（只有在存在已启用规则时才会显示流光与图例） */
  filters: TrafficFilterInfo[]
  filterColors: Record<string, string>
  /** 各规则自定义的回程颜色（uuid → #hex），未设置时按规则色自动取对比色 */
  replyColors: Record<string, string>
  ifaceNames: Record<number, Record<string, string>>
  /** 待内核播放的逐包流动画队列（每个真实报文一个） */
  pulses: TrafficPulse[]
  version: number
}

/** 按协议名 / 应用协议匹配过滤规则（例如规则表达式 icmp 对应 ICMP 报文） */
function ruleForProtocol(filters: TrafficFilterInfo[], names: string[]): TrafficFilterInfo | undefined {
  const enabled = filters.filter((f) => Number(f.enabled) !== 0)
  if (!enabled.length) return undefined
  for (const name of names) {
    const token = String(name || '').trim().toLowerCase()
    if (token.length < 2) continue
    const re = new RegExp(`(^|[^a-z0-9])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`)
    const hit = enabled.find((f) => re.test(`${f.expr} ${f.title}`.toLowerCase()))
    if (hit) return hit
  }
  // 只有一条规则时，它就是当前流量着色的依据
  return enabled.length === 1 ? enabled[0] : undefined
}

function readEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function readStyle(): TrafficFlowStyle {
  try {
    return normalizeTrafficFlowStyle(localStorage.getItem(STYLE_KEY))
  } catch {
    return 'meteor'
  }
}

/** 同步活跃命中的首次出现时间：新方向记录当前时间，消失的方向移除 */
function trackFirstSeen(active: TrafficMatchLike[], now: number): void {
  const keys = new Set<string>()
  for (const match of active) {
    if (!match.filters.length) continue
    const key = `${match.nodeId}|${match.ifaceId}`
    keys.add(key)
    if (!firstSeen.has(key)) firstSeen.set(key, now)
  }
  for (const key of [...firstSeen.keys()]) {
    if (!keys.has(key)) firstSeen.delete(key)
  }
}

export const useTrafficStore = defineStore('traffic', {
  state: (): TrafficState => ({
    enabled: readEnabled(),
    style: readStyle(),
    matches: [],
    filters: [],
    filterColors: {},
    replyColors: {},
    ifaceNames: {},
    pulses: [],
    version: 0
  }),
  getters: {
    /** 是否配置了可用的流量过滤规则：没有规则时不显示流光、也不显示去程 / 回程图例 */
    hasRules(state): boolean {
      return state.filters.some((f) => Number(f.enabled) !== 0)
    },
    /** 底栏图例：每条已启用规则显示名称与去程 / 回程颜色（无规则时为空，图例隐藏） */
    ruleLegends(state): { uuid: string; name: string; request: string; reply: string; expr: string }[] {
      const enabled = state.filters.filter((f) => Number(f.enabled) !== 0)
      return enabled.map((rule) => {
        const base = rule.color || '#38bdf8'
        return {
          uuid: rule.uuid,
          name: (rule.title || rule.expr || '未命名规则').trim(),
          expr: (rule.expr || '').trim(),
          request: base,
          reply: state.replyColors[rule.uuid] || replyColorOf(base)
        }
      })
    },
    flows(state): TrafficFlow[] {
      // 依赖 version：抓包逐包刷新 / 过期清理只通过 version 通知重算
      void state.version
      // 第一规则：必须先在「流量过滤规则」中配置并启用规则，才会显示任何流光
      if (!state.filters.some((f) => Number(f.enabled) !== 0)) return []
      const workspace = useWorkspaceStore()
      // 将命中方向的首次出现时间换算成「节点 id|接口名」，与流向的 ingressIface 对齐
      const seenByIface: Record<string, number> = {}
      for (const [key, at] of firstSeen) {
        const sep = key.indexOf('|')
        const nodeId = Number(key.slice(0, sep))
        const ifaceId = key.slice(sep + 1)
        const ifaceName = state.ifaceNames[nodeId]?.[ifaceId] ?? ''
        seenByIface[`${nodeId}|${ifaceName}`] = at
      }
      const eveFlows = annotateTrafficPhases(
        mapTrafficMatches(
          state.matches,
          workspace.snapshot?.topology ?? [],
          state.ifaceNames,
          state.filterColors,
          state.replyColors
        ),
        seenByIface
      )
      const now = Date.now()
      // 抓包驱动的流向完全按报文活跃度判定：报文停止超过空闲窗口即不再出现
      const live = packetFlows.active(now)
      // 同一条链路优先展示 EVE 过滤规则着色，再叠加抓包动态流
      const seen = new Set<string>()
      const merged: TrafficFlow[] = []
      for (const flow of [...eveFlows, ...live]) {
        const key = [flow.ingressNodeId, flow.ingressIface, flow.egressNodeId, flow.color, flow.phase ?? ''].join(':')
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(flow)
      }
      return merged
    }
  },
  actions: {
    /** 安排下一次命中过期检查：到期后从 matches 移除过期项并触发内核重绘 */
    scheduleMatchExpiry(): void {
      stopMatchExpiry()
      const next = matchTracker.nextExpiry()
      if (next === null) return
      const delay = Math.max(40, next - Date.now() + 20)
      matchExpiryTimer = setTimeout(() => {
        matchExpiryTimer = null
        const active = matchTracker.active()
        trackFirstSeen(active, Date.now())
        const sig = signatureOf(active)
        if (sig !== matchSignature) {
          matchSignature = sig
          this.matches = active
          this.version += 1
        }
        this.scheduleMatchExpiry()
      }, delay)
    },
    /** 安排下一次抓包流向的过期检查：报文停止后到达空闲窗口即移除流光 */
    schedulePacketExpiry(): void {
      stopPacketExpiry()
      const next = packetFlows.nextExpiry()
      if (next === null) return
      const delay = Math.max(20, next - Date.now() + 10)
      packetExpiryTimer = setTimeout(() => {
        packetExpiryTimer = null
        const before = packetFlows.size
        const left = packetFlows.prune()
        if (left !== before) this.version += 1
        this.schedulePacketExpiry()
      }, delay)
    },
    /** 追加一个报文的流动画（一个真实报文对应一个动画，不做循环） */
    addPulse(input: Omit<TrafficPulse, 'id' | 'at'>, fromCapture = false): void {
      const now = Date.now()
      const kept = this.pulses.filter((item) => now - item.at < PULSE_KEEP_MS)
      kept.push({ ...input, id: `p${++pulseSeq}`, at: now })
      this.pulses = kept.length > PULSE_MAX ? kept.slice(kept.length - PULSE_MAX) : kept
      if (fromCapture && input.ingressNodeId > 0 && input.egressNodeId > 0) {
        recentCaptureLinks.set(linkPairKey(input.ingressNodeId, input.egressNodeId), now)
      }
      this.version += 1
    },
    /** 把 EVE 命中的新增报文数转换为逐个流动画；已由抓包驱动过的链路跳过，避免重复 */
    emitEvePulses(deltas: { hitKey: string; count: number }[]): void {
      if (!this.enabled || !this.hasRules) return
      const now = Date.now()
      const eveFlows = this.flows.filter((flow) => flow.hitKey)
      for (const delta of deltas) {
        const flow = eveFlows.find((item) => item.hitKey === delta.hitKey)
        if (!flow) continue
        const capturedAt = recentCaptureLinks.get(linkPairKey(flow.ingressNodeId, flow.egressNodeId)) ?? 0
        if (now - capturedAt < 6000) continue
        for (let i = 0; i < delta.count; i++) {
          this.addPulse({
            ingressNodeId: flow.ingressNodeId,
            ingressIface: flow.ingressIface,
            egressNodeId: flow.egressNodeId,
            egressIface: flow.egressIface,
            color: flow.color,
            phase: flow.phase === 'reply' ? 'reply' : 'request',
            ruleUuid: flow.ruleUuid
          })
        }
      }
    },
    /** 处理 EVE /traffic-ws 推送：只接受当前已启用规则的命中，并按规则 timeout 续期流光 */
    applyEveMatches(matches: TrafficMatchLike[]): void {
      const allowed = new Map<string, number>()
      for (const f of this.filters) {
        if (Number(f.enabled) !== 0) allowed.set(f.uuid, Number(f.timeout) || 0)
      }
      const rows: TrafficMatchLike[] = []
      for (const match of matches ?? []) {
        const filters = (match.filters ?? [])
          .filter((hit) => allowed.has(hit.uuid))
          .map((hit) => ({ ...hit, timeout: allowed.get(hit.uuid) || undefined }))
        if (filters.length) rows.push({ nodeId: match.nodeId, ifaceId: match.ifaceId, filters })
      }
      // 本帧各命中项相比上一帧新增的报文数（EVE 计数为累计值）
      const eveDeltas = rows.length ? eveCounter.push(rows) : []
      // 规则被删除 / 停用或 EVE 推送空命中：立即清空流光，不再等待过期计时
      if (!rows.length) {
        const had = this.matches.length > 0 || matchTracker.active().length > 0
        stopMatchExpiry()
        matchTracker.clear()
        eveCounter.clear()
        matchSignature = ''
        firstSeen.clear()
        if (had) {
          this.matches = []
          this.version += 1
        }
        return
      }
      const active = matchTracker.push(rows)
      trackFirstSeen(active, Date.now())
      const sig = signatureOf(active)
      if (sig !== matchSignature) {
        matchSignature = sig
        this.matches = active
        this.version += 1
      }
      // 稍等片刻再生成：同一报文的抓包脉冲通常先到，已由抓包驱动的链路不再重复显示
      if (eveDeltas.length) window.setTimeout(() => this.emitEvePulses(eveDeltas), 250)
      this.scheduleMatchExpiry()
    },
    /** 应用内抓包每收到一帧即调用，驱动对应线缆的流向动画 */
    onCapturedPacket(nodeId: number, ifaceId: number, parsed: ParsedPacket): void {
      if (!this.enabled || !this.hasRules) return
      const workspace = useWorkspaceStore()
      const peer = peerOf(nodeId, ifaceId, this.ifaceNames, workspace.snapshot?.topology ?? [])
      if (!peer) return
      const linkKey = `${nodeId}:${ifaceId}`
      // 通过广播/组播帧学习本端接口 MAC，用于判断收发方向
      let learned: Set<string> | undefined = localMacs.get(linkKey)
      if (!learned) {
        learned = new Set()
        localMacs.set(linkKey, learned)
      }
      const srcMac = parsed.srcMac?.toLowerCase() || ''
      const dstMac = parsed.dstMac?.toLowerCase() || ''
      if (srcMac && isBroadcastMac(dstMac)) learned.add(srcMac)

      let egress = false
      if (srcMac && learned.has(srcMac)) {
        egress = true
      } else if (dstMac && learned.has(dstMac)) {
        egress = false
      } else if (srcMac && dstMac && !isBroadcastMac(dstMac)) {
        // 未见过广播帧时，用该链路上首个单播帧建立两端 MAC 角色；
        // 后续请求/回复的 src/dst 互换即可稳定得到相反的双向流光
        let role = linkRoles.get(linkKey)
        if (!role) {
          role = { local: srcMac, peer: dstMac }
          linkRoles.set(linkKey, role)
          egress = true
        } else if (srcMac === role.local) {
          egress = true
        } else if (srcMac === role.peer || dstMac === role.local) {
          egress = false
        } else {
          role = { local: srcMac, peer: dstMac }
          linkRoles.set(linkKey, role)
          egress = true
        }
      } else {
        egress = learned.size === 0 && isBroadcastMac(dstMac)
      }
      const ingressNodeId = egress ? peer.nodeId : nodeId
      const ingressIface = egress ? peer.iface : this.ifaceNames[nodeId]?.[String(ifaceId)] || ''
      const egressNodeId = egress ? nodeId : peer.nodeId
      const egressIface = egress ? this.ifaceNames[nodeId]?.[String(ifaceId)] || '' : peer.iface
      const proto = parsed.appProtocol || parsed.protocol || 'TCP'
      const phase = classifyPacketPhase(parsed)
      // 抓包驱动的流向优先采用匹配过滤规则的颜色（去程规则色 / 回程自定义或对比色），无规则匹配时用协议色
      const rule = ruleForProtocol(this.filters, [proto, parsed.protocol || '', parsed.transport || ''])
      const baseColor = rule?.color || PROTO_COLOR[proto] || PROTO_COLOR[parsed.protocol] || '#3b82f6'
      const replyColor = rule ? this.replyColors[rule.uuid] || replyColorOf(baseColor) : replyColorOf(baseColor)
      const color = phase === 'reply' ? replyColor : baseColor
      const key = [ingressNodeId, ingressIface, egressNodeId, egressIface, proto, phase].join(':')
      const now = Date.now()
      // 逐包刷新该流向的最近报文时间：报文持续则流光一直保持，停止后超过空闲窗口才熄灭
      packetFlows.touch(
        key,
        {
          ingressNodeId,
          ingressIface,
          egressNodeId,
          egressIface,
          color,
          title: proto,
          packets: 1,
          phase
        },
        now
      )
      this.schedulePacketExpiry()
      // 一包一动画：该报文立即沿链路飞行一次
      this.addPulse(
        {
          ingressNodeId,
          ingressIface,
          egressNodeId,
          egressIface,
          color,
          phase,
          ruleUuid: rule?.uuid
        },
        true
      )
      this.version += 1
    },
    async sync(): Promise<void> {
      if (offMatches) {
        offMatches()
        offMatches = null
      }
      // 重新同步前清空旧命中与动态流，避免已删除/修改的规则继续驱动线缆流光
      stopMatchExpiry()
      stopPacketExpiry()
      matchTracker.clear()
      matchSignature = ''
      firstSeen.clear()
      this.matches = []
      packetFlows.clear()
      this.pulses = []
      eveCounter.clear()
      recentCaptureLinks.clear()
      this.version += 1
      const workspace = useWorkspaceStore()
      const labPath = workspace.labPath
      // 先彻底断开旧的 /traffic-ws 订阅，避免加载规则期间旧命中继续推送
      await window.eve.traffic.stop().catch(() => undefined)
      if (!this.enabled || !labPath) {
        this.filters = []
        this.filterColors = {}
        this.replyColors = {}
        localMacs.clear()
        linkRoles.clear()
        return
      }
      const [filters, nodes] = await Promise.all([
        window.eve.traffic.filters(labPath),
        window.eve.labNodes(labPath)
      ])
      if (!this.enabled || workspace.labPath !== labPath) return
      const list = filters.ok ? filters.data : []
      this.filters = list
      this.filterColors = Object.fromEntries(
        list.filter((f) => f.color).map((f) => [f.uuid, f.color])
      )
      // 回程颜色覆盖：仅保留仍然存在的规则，规则删除后本地记录同步清理
      const alive = new Set(list.map((f) => f.uuid))
      const overrides = loadReplyColorOverrides(labPath)
      const kept: Record<string, string> = {}
      for (const [uuid, color] of Object.entries(overrides)) {
        if (alive.has(uuid)) kept[uuid] = color
        else saveReplyColorOverride(labPath, uuid, null)
      }
      this.replyColors = kept
      const names: Record<number, Record<string, string>> = {}
      for (const node of nodes.ok ? nodes.data : []) {
        const ifaces = await window.eve.nodeInterfaces(labPath, node.id)
        if (!ifaces.ok || workspace.labPath !== labPath) continue
        const map: Record<string, string> = {}
        for (const iface of ifaces.data) map[String(iface.id)] = iface.name
        names[node.id] = map
      }
      this.ifaceNames = names
      this.version += 1
      // 没有已启用的规则时不连接 /traffic-ws，也不产生任何流光
      if (!this.hasRules) return
      offMatches = window.eve.traffic.onMatches((matches) => {
        this.applyEveMatches(matches)
      })
      await window.eve
        .traffic.start(workspace.snapshot?.meta?.id ? { labId: String(workspace.snapshot.meta.id) } : undefined)
        .catch(() => undefined)
    },
    setStyle(style: TrafficFlowStyle): void {
      const next = normalizeTrafficFlowStyle(style)
      if (this.style === next) return
      this.style = next
      try {
        localStorage.setItem(STYLE_KEY, next)
      } catch {
        /* 忽略本地存储不可用 */
      }
      this.version += 1
    },
    async toggle(): Promise<void> {
      this.enabled = !this.enabled
      try {
        localStorage.setItem(STORAGE_KEY, this.enabled ? '1' : '0')
      } catch {
        /* 忽略本地存储不可用 */
      }
      await window.eve.traffic.setEnabled(this.enabled)
      await this.sync()
    },
    dispose(): void {
      offMatches?.()
      offMatches = null
      stopMatchExpiry()
      stopPacketExpiry()
      matchTracker.clear()
      matchSignature = ''
      firstSeen.clear()
      packetFlows.clear()
      localMacs.clear()
      linkRoles.clear()
      this.filters = []
      this.filterColors = {}
      this.replyColors = {}
      this.matches = []
      this.pulses = []
      eveCounter.clear()
      recentCaptureLinks.clear()
      void window.eve.traffic.stop().catch(() => undefined)
    }
  }
})
