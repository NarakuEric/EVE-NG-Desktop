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

export interface TrafficMatchLike {
  nodeId: number
  ifaceId: string
  filters: { uuid: string; packets: number; bytes: number; color: string; title: string }[]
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
