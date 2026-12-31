import type { EveLabMeta, EveNetwork, EveNode, EveTopoLink } from './types'

/**
 * 把 EVE-NG API 返回的 nodes / networks / topology 合成为一份 UNL XML，
 * 交给随包内置的 UNL-topology 渲染内核（jsPlumb）绘制。
 *
 * 关键映射：
 * - 节点 → <node left top icon ...>，接口标签来自 topology 的 source_label / destination_label；
 * - node→node（EVE 折叠的隐藏点对点网络）→ 合成 visibility=0 的隐藏网络 + 两侧接口；
 * - node→network（可见共享网络）→ 使用 API 中的网络对象，visibility=1 时渲染为网络节点；
 * - 链路样式（颜色、线型、曲率、标签等）写到接口与网络上，与内核 linkOptions 合并顺序一致。
 */

const LINK_ATTRS = [
  'style',
  'linkstyle',
  'color',
  'width',
  'curviness',
  'beziercurviness',
  'round',
  'midpoint',
  'srcpos',
  'dstpos',
  'stub'
] as const

const NET_EXTRA_ATTRS = ['style', 'linkstyle', 'color', 'width', 'labelpos'] as const

interface Port {
  networkId: number
  name: string
  attrs: Record<string, string>
}

interface NetDef {
  id: number
  name: string
  left: number
  top: number
  visibility: 0 | 1
  icon: string
  label: string
  labelpos: string
  extra: Record<string, string>
}

export function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}

function attrString(attrs: Record<string, string>): string {
  return Object.entries(attrs)
    .map(([key, value]) => ` ${key}="${escapeXmlAttr(String(value))}"`)
    .join('')
}

function refId(ref: unknown, kind: 'node' | 'network'): number | null {
  if (typeof ref === 'number' && Number.isFinite(ref)) return ref
  const text = String(ref ?? '')
    .trim()
    .toLowerCase()
  const pattern =
    kind === 'node' ? /^(?:node[_\-]?)?(\d+)$/.exec(text) : /^(?:network[_\-]?)?(\d+)$/.exec(text)
  if (!pattern) return null
  const value = Number(pattern[1])
  return Number.isFinite(value) ? value : null
}

function guessType(ref: string, declared: unknown): 'node' | 'network' {
  if (declared === 'network' || declared === 'node') return declared
  return /^network/i.test(ref) ? 'network' : 'node'
}

export function buildUnlXml(
  nodes: EveNode[],
  networks: EveNetwork[],
  topology: EveTopoLink[],
  meta?: Partial<EveLabMeta> & { name?: string }
): string {
  const nodeById = new Map<number, EveNode>()
  for (const node of nodes) nodeById.set(node.id, node)

  const networkById = new Map<number, EveNetwork>()
  for (const network of networks) networkById.set(network.id, network)

  const portsByNode = new Map<number, Port[]>()
  const addPort = (nodeId: number, port: Port): void => {
    if (!nodeById.has(nodeId)) return
    const list = portsByNode.get(nodeId) ?? []
    list.push(port)
    portsByNode.set(nodeId, list)
  }

  const netDefs = new Map<number, NetDef>()
  let maxNetId = 0
  for (const network of networks) maxNetId = Math.max(maxNetId, network.id)
  for (const link of topology) {
    const candidate = Number(link.network_id)
    if (Number.isFinite(candidate)) maxNetId = Math.max(maxNetId, candidate)
  }

  const registerVisibleNet = (id: number): void => {
    if (netDefs.has(id)) return
    const source = networkById.get(id)
    const extra: Record<string, string> = {}
    if (source) {
      for (const key of NET_EXTRA_ATTRS) {
        const value = source[key]
        if (value !== undefined && value !== null && String(value) !== '') extra[key] = String(value)
      }
    }
    netDefs.set(id, {
      id,
      name: source?.name || `Net-${id}`,
      left: source?.left ?? 0,
      top: source?.top ?? 0,
      visibility: 1,
      icon: source?.icon || 'lan.png',
      label: source?.label || '',
      labelpos: extra.labelpos || '0.5',
      extra
    })
  }

  // 预注册所有可见网络（即使暂时没有连线，EVE 也会把它显示为网络节点）
  for (const network of networks) {
    if (Number(network.visibility) === 1) registerVisibleNet(network.id)
  }

  const linkWidthFallback =
    meta?.linkwidth !== undefined && meta?.linkwidth !== null && String(meta.linkwidth) !== ''
      ? String(meta.linkwidth)
      : ''

  for (const raw of topology) {
    let source = String(raw.source ?? '')
    let destination = String(raw.destination ?? '')
    let sourceType = guessType(source, raw.source_type)
    let destinationType = guessType(destination, raw.destination_type)
    let sourceLabel = raw.source_label ?? ''
    let destinationLabel = raw.destination_label ?? ''

    if (sourceType === 'network' && destinationType === 'node') {
      ;[source, destination] = [destination, source]
      ;[sourceType, destinationType] = [destinationType, sourceType]
      ;[sourceLabel, destinationLabel] = [destinationLabel, sourceLabel]
    }
    if (sourceType !== 'node') continue

    const srcId = refId(source, 'node')
    if (srcId === null || !nodeById.has(srcId)) continue

    const attrs: Record<string, string> = {}
    for (const key of LINK_ATTRS) {
      const value = raw[key]
      if (value !== undefined && value !== null && String(value) !== '') attrs[key] = String(value)
    }
    if (!attrs.width && linkWidthFallback) attrs.width = linkWidthFallback

    const label = raw.label ? String(raw.label) : ''
    const labelpos = raw.labelpos ? String(raw.labelpos) : '0.5'

    if (destinationType === 'network') {
      const netId = refId(destination, 'network')
      if (netId === null) continue
      registerVisibleNet(netId)
      addPort(srcId, { networkId: netId, name: sourceLabel, attrs })
    } else {
      const dstId = refId(destination, 'node')
      if (dstId === null || !nodeById.has(dstId)) continue
      let netId: number | null = null
      const candidate = Number(raw.network_id)
      if (Number.isInteger(candidate) && candidate > 0 && !netDefs.has(candidate)) {
        netId = candidate
      }
      if (netId === null) netId = ++maxNetId
      netDefs.set(netId, {
        id: netId,
        name: `Net-${netId}`,
        left: 0,
        top: 0,
        visibility: 0,
        icon: 'lan.png',
        label,
        labelpos,
        extra: {}
      })
      addPort(srcId, { networkId: netId, name: sourceLabel, attrs })
      addPort(dstId, { networkId: netId, name: destinationLabel, attrs })
    }
  }

  const sortedNodes = [...nodeById.values()].sort((a, b) => a.id - b.id)
  const nodeXml = sortedNodes
    .map((node) => {
      const attrs: Record<string, string> = {
        id: String(node.id),
        name: node.name,
        type: node.type || 'qemu',
        template: node.template || '',
        icon: node.icon || '',
        image: node.image || '',
        console: node.console || 'telnet',
        left: String(Math.round(node.left)),
        top: String(Math.round(node.top))
      }
      if (Number(node.width) > 0) attrs.width = String(node.width)
      const ports = portsByNode.get(node.id) ?? []
      const portsXml = ports
        .map(
          (port, index) =>
            `<interface id="${index + 1}" name="${escapeXmlAttr(port.name)}" type="ethernet" network_id="${
              port.networkId
            }"${attrString(port.attrs)}/>`
        )
        .join('')
      return `      <node${attrString(attrs)}>${portsXml ? `\n        ${portsXml}\n      ` : ''}</node>`
    })
    .join('\n')

  const netXml = [...netDefs.values()]
    .sort((a, b) => a.id - b.id)
    .map((net) => {
      const attrs: Record<string, string> = {
        id: String(net.id),
        name: net.name,
        type: 'bridge',
        left: String(Math.round(net.left)),
        top: String(Math.round(net.top)),
        visibility: String(net.visibility),
        icon: net.icon,
        ...net.extra,
        label: net.label,
        labelpos: net.labelpos
      }
      return `      <network${attrString(attrs)}/>`
    })
    .join('\n')

  const labName = meta?.name || 'Lab'
  const version = meta?.version ? String(meta.version) : '1'
  const linkwidth = linkWidthFallback || '2'

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<lab name="${escapeXmlAttr(labName)}" version="${escapeXmlAttr(version)}" linkwidth="${escapeXmlAttr(
      linkwidth
    )}">`,
    '  <topology>',
    '    <nodes>',
    nodeXml,
    '    </nodes>',
    '    <networks>',
    netXml,
    '    </networks>',
    '  </topology>',
    '</lab>',
    ''
  ].join('\n')
}
