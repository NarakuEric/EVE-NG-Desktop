import { defineStore } from 'pinia'
import {
  annotateTrafficPhases,
  classifyPacketPhase,
  createTrafficActivityTracker,
  mapTrafficMatches,
  normalizeTrafficFlowStyle,
  replyColorOf,
  type TrafficFlow,
  type TrafficFlowStyle,
  type TrafficMatchLike
} from '@shared/traffic-map'
import type { ParsedPacket } from '@shared/packet-core'
import type { EveTopoLink } from '@shared/types'
import { useWorkspaceStore } from './workspace'

const STORAGE_KEY = 'eve-desktop.trafficFlow.v1'
const STYLE_KEY = 'eve-desktop.trafficStyle.v1'
let offMatches: (() => void) | null = null
/** 每个命中方向首次被检测到的时间（nodeId|ifaceId → 时间戳），用于在同一链路的两路流中区分去程与回程 */
const firstSeen = new Map<string, number>()
let decayTimer: ReturnType<typeof setInterval> | null = null
/** EVE 过滤规则命中追踪：计数不再增长后 TTL 到期自动移除流光 */
const matchTracker = createTrafficActivityTracker(2500)
let matchExpiryTimer: ReturnType<typeof setTimeout> | null = null
let matchSignature = ''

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

interface CaptureFlowEntry {
  flow: TrafficFlow
  at: number
}

/** 抓包驱动的动态流（key = 链路+方向+协议），4 秒无新包自动淡出 */
const captureFlows = new Map<string, CaptureFlowEntry>()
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
  filterColors: Record<string, string>
  ifaceNames: Record<number, Record<string, string>>
  version: number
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
    filterColors: {},
    ifaceNames: {},
    version: 0
  }),
  getters: {
    flows(state): TrafficFlow[] {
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
          state.filterColors
        ),
        seenByIface
      )
      const now = Date.now()
      const live = [...captureFlows.values()]
        .filter((entry) => now - entry.at < 4000)
        .map((entry) => entry.flow)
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
    /** 处理 EVE /traffic-ws 推送：只有命中计数继续增长才视为「报文仍在传递」 */
    applyEveMatches(matches: TrafficMatchLike[]): void {
      const active = matchTracker.push(matches)
      trackFirstSeen(active, Date.now())
      const sig = signatureOf(active)
      if (sig !== matchSignature) {
        matchSignature = sig
        this.matches = active
        this.version += 1
      }
      this.scheduleMatchExpiry()
    },
    /** 应用内抓包每收到一帧即调用，驱动对应线缆的流向动画 */
    onCapturedPacket(nodeId: number, ifaceId: number, parsed: ParsedPacket): void {
      if (!this.enabled) return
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
      const baseColor = PROTO_COLOR[proto] || PROTO_COLOR[parsed.protocol] || '#3b82f6'
      // 回包使用色相旋转后的对比色，与发出的请求区分
      const color = phase === 'reply' ? replyColorOf(baseColor) : baseColor
      const key = [ingressNodeId, ingressIface, egressNodeId, egressIface, proto, phase].join(':')
      captureFlows.set(key, {
        at: Date.now(),
        flow: {
          ingressNodeId,
          ingressIface,
          egressNodeId,
          egressIface,
          color,
          title: proto,
          packets: 1,
          phase
        }
      })
      if (!decayTimer) {
        decayTimer = setInterval(() => {
          const before = captureFlows.size
          const now = Date.now()
          for (const [k, v] of captureFlows) if (now - v.at >= 4000) captureFlows.delete(k)
          if (captureFlows.size !== before) this.version += 1
        }, 1000)
      }
      this.version += 1
    },
    async sync(): Promise<void> {
      if (offMatches) {
        offMatches()
        offMatches = null
      }
      // 重新同步前清空旧命中与动态流，避免已删除/修改的规则继续驱动线缆流光
      stopMatchExpiry()
      matchTracker.clear()
      matchSignature = ''
      firstSeen.clear()
      this.matches = []
      captureFlows.clear()
      this.version += 1
      const workspace = useWorkspaceStore()
      if (!this.enabled || !workspace.labPath) {
        await window.eve.traffic.stop().catch(() => undefined)
        this.matches = []
        captureFlows.clear()
        localMacs.clear()
        linkRoles.clear()
        return
      }
      offMatches = window.eve.traffic.onMatches((matches) => {
        this.applyEveMatches(matches)
      })
      await window.eve
        .traffic.start(workspace.snapshot?.meta?.id ? { labId: String(workspace.snapshot.meta.id) } : undefined)
        .catch(() => undefined)
      const labPath = workspace.labPath
      const [filters, nodes] = await Promise.all([
        window.eve.traffic.filters(labPath),
        window.eve.labNodes(labPath)
      ])
      if (!this.enabled || workspace.labPath !== labPath) return
      this.filterColors = filters.ok
        ? Object.fromEntries(filters.data.filter((f) => f.color).map((f) => [f.uuid, f.color]))
        : {}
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
      matchTracker.clear()
      matchSignature = ''
      firstSeen.clear()
      if (decayTimer) clearInterval(decayTimer)
      decayTimer = null
      captureFlows.clear()
      localMacs.clear()
      linkRoles.clear()
      void window.eve.traffic.stop().catch(() => undefined)
    }
  }
})
