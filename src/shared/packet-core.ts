/**
 * 报文解析公共类型与字节读取工具（无 Node 依赖）。
 * 解析器被拆成 core（类型/工具）、app（应用层协议）、packet（主调度）、filter（显示过滤）。
 */

export interface PacketField {
  label: string
  value: string
  /** 字段对应的原始字节偏移（用于十六进制高亮） */
  offset?: number
  length?: number
  children?: PacketField[]
  mono?: boolean
}

export interface PacketLayer {
  name: string
  summary: string
  fields: PacketField[]
}

export interface ParsedPacket {
  src: string
  dst: string
  /** 展示用最高层协议：TCP / UDP / ICMP / DNS / HTTP / TLS / ARP / STP ... */
  protocol: string
  length: number
  info: string
  srcPort?: number
  dstPort?: number
  ipSrc?: string
  ipDst?: string
  srcMac?: string
  dstMac?: string
  /** L4 传输层协议（TCP/UDP/ICMP/ICMPv6/...） */
  transport?: string
  /** 识别出的应用层协议（DNS/HTTP/TLS/DHCP/...） */
  appProtocol?: string
  tcpSeq?: number
  tcpAck?: number
  tcpFlags?: number
  tcpPayloadOffset?: number
  tcpPayloadLength?: number
  udpPayloadOffset?: number
  udpPayloadLength?: number
  /** 小写协议 / 关键字集合（显示过滤用，如 tcp、ip、dns） */
  protocols: string[]
  /** 显示过滤字段表：字段名 → 值列表（如 ip.src → ["10.0.0.1"]） */
  fields: Record<string, string[]>
  layers: PacketLayer[]
  raw: Uint8Array
  hex: string
  ascii: string
}

export function readU8(data: Uint8Array, offset: number): number {
  return offset >= 0 && offset < data.length ? data[offset] : 0
}

export function readU16(data: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > data.length) return 0
  return (data[offset] << 8) | data[offset + 1]
}

export function readU32(data: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > data.length) return 0
  return ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0
}

export function hex2(value: number): string {
  return (value & 0xff).toString(16).padStart(2, '0')
}

export function bytesToHex(data: Uint8Array, start = 0, end = data.length): string {
  const out: string[] = []
  for (let i = start; i < Math.min(end, data.length); i += 1) out.push(hex2(data[i]))
  return out.join('')
}

export function bytesFromHex(hex: string): Uint8Array {
  const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '')
  const out = new Uint8Array(Math.floor(clean.length / 2))
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function decodeAscii(data: Uint8Array): string {
  let out = ''
  for (let i = 0; i < data.length; i += 1) {
    const c = data[i]
    out += c >= 32 && c <= 126 ? String.fromCharCode(c) : '.'
  }
  return out
}

export function formatMac(data: Uint8Array, offset: number): string {
  if (offset < 0 || offset + 6 > data.length) return '00:00:00:00:00:00'
  const parts: string[] = []
  for (let i = 0; i < 6; i += 1) parts.push(hex2(data[offset + i]))
  return parts.join(':')
}

export function isMulticastMac(mac: string): boolean {
  const first = parseInt(mac.slice(0, 2), 16)
  return Number.isFinite(first) && (first & 1) === 1
}

export function formatIpv4(data: Uint8Array, offset: number): string {
  if (offset < 0 || offset + 4 > data.length) return '0.0.0.0'
  return `${data[offset]}.${data[offset + 1]}.${data[offset + 2]}.${data[offset + 3]}`
}

export function formatIpv4Value(value: number): string {
  return `${(value >>> 24) & 0xff}.${(value >>> 16) & 0xff}.${(value >>> 8) & 0xff}.${value & 0xff}`
}

export function formatIpv6(data: Uint8Array, offset: number): string {
  if (offset < 0 || offset + 16 > data.length) return '::'
  const groups: string[] = []
  for (let i = 0; i < 16; i += 2) {
    groups.push(((data[offset + i] << 8) | data[offset + i + 1]).toString(16))
  }
  let bestStart = -1
  let bestLen = 0
  let curStart = -1
  let curLen = 0
  for (let i = 0; i < groups.length; i += 1) {
    if (groups[i] === '0') {
      if (curStart < 0) curStart = i
      curLen += 1
      if (curLen > bestLen) {
        bestStart = curStart
        bestLen = curLen
      }
    } else {
      curStart = -1
      curLen = 0
    }
  }
  if (bestLen > 1) {
    const head = groups.slice(0, bestStart).join(':')
    const tail = groups.slice(bestStart + bestLen).join(':')
    return `${head}::${tail}`
  }
  return groups.join(':')
}

export function formatTimeFraction(value: number): string {
  return `${value * 256} 字节/秒`
}

/** 创建 layer 的快捷方式，字段中的 offset/length 用于 hex 高亮 */
export function layer(name: string, summary: string, fields: PacketField[]): PacketLayer {
  return { name, summary, fields }
}

export function field(label: string, value: string | number, offset?: number, length?: number): PacketField {
  return { label, value: String(value), offset, length }
}

/** 字段表中添加值 */
export function addFilterField(fields: Record<string, string[]>, name: string, value: string | number): void {
  const key = name.toLowerCase()
  const text = String(value)
  const list = fields[key]
  if (list) {
    if (list[list.length - 1] !== text) list.push(text)
  } else {
    fields[key] = [text]
  }
}

export function addProtocol(protocols: Set<string>, ...names: string[]): void {
  for (const name of names) {
    if (name) protocols.add(name.toLowerCase())
  }
}
