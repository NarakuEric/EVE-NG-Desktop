/**
 * 深度报文解析器（纯 TypeScript，无 Node 依赖）。
 * 覆盖层次：以太网 II / 802.3+LLC/SNAP / VLAN / QinQ、ARP、STP/RSTP/MSTP/PVST+ BPDU、
 * LLDP/LACP/CDP/DTP/VTP/PAgP/UDLD、IPv4（选项/分片）、IPv6（扩展头）、ICMP/ICMPv6、
 * TCP（选项）、UDP、DNS、DHCP、HTTP、TLS 以及 BGP/OSPF/GRE/ESP/AH/VRRP/IGMP/SCTP/NTP/SNMP/TFTP/RADIUS 摘要。
 * 不验证校验和、不做跨段重组（追踪流由 follow.ts 依据抓到的报文重组）。
 */
import {
  addFilterField,
  addProtocol,
  bytesToHex,
  hex2,
  formatIpv4,
  formatIpv6,
  formatMac,
  field,
  layer,
  readU16,
  readU32,
  readU8,
  type PacketField,
  type PacketLayer,
  type ParsedPacket
} from './packet-core'
import {
  parseAh,
  parseBgp,
  parseCiscoDiscovery,
  parseDhcp,
  parseDns,
  parseEsp,
  parseGre,
  parseHttp,
  parseIgmp,
  parseLacp,
  parseLldp,
  parseNtp,
  parseOspf,
  parseRadius,
  parseSctp,
  parseSnmp,
  parseStpBpdu,
  parseTftp,
  parseTls,
  parseVrrp,
  type AppParseResult
} from './packet-app'

export type { PacketField, PacketLayer, ParsedPacket } from './packet-core'
export { matchesDisplayFilter, compileDisplayFilter, isValidDisplayFilter } from './packet-filter'

const PORT_NAMES: Record<number, string> = {
  20: 'FTP-Data',
  21: 'FTP',
  22: 'SSH',
  23: 'Telnet',
  25: 'SMTP',
  49: 'TACACS+',
  53: 'DNS',
  67: 'DHCP',
  68: 'DHCP',
  69: 'TFTP',
  80: 'HTTP',
  110: 'POP3',
  123: 'NTP',
  143: 'IMAP',
  161: 'SNMP',
  162: 'SNMP-Trap',
  179: 'BGP',
  389: 'LDAP',
  443: 'HTTPS',
  500: 'ISAKMP',
  514: 'Syslog',
  520: 'RIP',
  521: 'RIPng',
  636: 'LDAPS',
  646: 'LDP',
  830: 'NETCONF',
  1812: 'RADIUS',
  1813: 'RADIUS-Acct',
  2049: 'NFS',
  3306: 'MySQL',
  4500: 'IPsec-NAT-T',
  5060: 'SIP',
  5353: 'mDNS',
  8080: 'HTTP-Alt',
  8443: 'HTTPS-Alt'
}

const IP_PROTOCOLS: Record<number, string> = {
  1: 'ICMP',
  2: 'IGMP',
  6: 'TCP',
  17: 'UDP',
  47: 'GRE',
  50: 'ESP',
  51: 'AH',
  58: 'ICMPv6',
  89: 'OSPF',
  103: 'PIM',
  112: 'VRRP',
  132: 'SCTP'
}

const ICMP_TYPES: Record<number, string> = {
  0: 'Echo (ping) reply',
  3: 'Destination unreachable',
  4: 'Source quench',
  5: 'Redirect',
  8: 'Echo (ping) request',
  9: 'Router advertisement',
  10: 'Router solicitation',
  11: 'Time-to-live exceeded',
  12: 'Parameter problem',
  13: 'Timestamp request',
  14: 'Timestamp reply'
}

const ICMP_UNREACH_CODES: Record<number, string> = {
  0: 'Network unreachable',
  1: 'Host unreachable',
  3: 'Port unreachable',
  4: 'Fragmentation needed',
  5: 'Source route failed',
  9: 'Network administratively prohibited',
  10: 'Host administratively prohibited',
  13: 'Communication administratively prohibited'
}

const ICMPV6_TYPES: Record<number, string> = {
  1: 'Destination unreachable',
  2: 'Packet too big',
  3: 'Time exceeded',
  4: 'Parameter problem',
  128: 'Echo (ping) request',
  129: 'Echo (ping) reply',
  130: 'Multicast listener query',
  131: 'Multicast listener report',
  132: 'Multicast listener done',
  133: 'Router solicitation',
  134: 'Router advertisement',
  135: 'Neighbor solicitation',
  136: 'Neighbor advertisement',
  137: 'Redirect'
}

const TCP_FLAGS: [number, string][] = [
  [0x01, 'FIN'],
  [0x02, 'SYN'],
  [0x04, 'RST'],
  [0x08, 'PSH'],
  [0x10, 'ACK'],
  [0x20, 'URG'],
  [0x40, 'ECE'],
  [0x80, 'CWR']
]

const ETHERTYPE_NAMES: Record<number, string> = {
  0x0800: 'IPv4',
  0x0806: 'ARP',
  0x86dd: 'IPv6',
  0x8100: '802.1Q VLAN',
  0x88a8: '802.1ad QinQ',
  0x9100: '802.1QinQ',
  0x8847: 'MPLS Unicast',
  0x8848: 'MPLS Multicast',
  0x8863: 'PPPoE Discovery',
  0x8864: 'PPPoE Session',
  0x8809: 'Slow Protocols (LACP)',
  0x88cc: 'LLDP',
  0x88e5: 'MACsec',
  0x88f7: 'PTP'
}

interface Ctx {
  data: Uint8Array
  total: number
  layers: PacketLayer[]
  fields: Record<string, string[]>
  protocols: Set<string>
  src: string
  dst: string
  protocol: string
  info: string
  srcPort?: number
  dstPort?: number
  ipSrc?: string
  ipDst?: string
  srcMac?: string
  dstMac?: string
  transport?: string
  appProtocol?: string
  tcpSeq?: number
  tcpAck?: number
  tcpFlags?: number
  tcpPayloadOffset?: number
  tcpPayloadLength?: number
  udpPayloadOffset?: number
  udpPayloadLength?: number
}

function addField(fields: Record<string, string[]>, name: string, value: string | number): void {
  addFilterField(fields, name, value)
}

function mergeFields(target: Record<string, string[]>, source: Record<string, string[]>): void {
  for (const [key, list] of Object.entries(source)) {
    for (const value of list) addFilterField(target, key, value)
  }
}

function applyApp(ctx: Ctx, app: AppParseResult): void {
  for (const l of app.layers) ctx.layers.push(l)
  mergeFields(ctx.fields, app.fields)
  addProtocol(ctx.protocols, app.keyword)
  if (app.protocols) addProtocol(ctx.protocols, ...app.protocols)
  ctx.appProtocol = app.app
  ctx.protocol = app.app
  ctx.info = app.info
}

function buildHexAndAscii(data: Uint8Array): { hex: string; ascii: string } {
  const lines: string[] = []
  const asciiLines: string[] = []
  for (let offset = 0; offset < data.length; offset += 16) {
    const chunk = data.slice(offset, offset + 16)
    const hexPart: string[] = []
    for (let i = 0; i < 16; i += 1) {
      hexPart.push(i < chunk.length ? hex2(chunk[i]) : '  ')
      if (i === 7) hexPart.push('')
    }
    let ascii = ''
    for (let i = 0; i < chunk.length; i += 1) {
      const c = chunk[i]
      ascii += c >= 32 && c <= 126 ? String.fromCharCode(c) : '.'
    }
    lines.push(`${offset.toString(16).padStart(4, '0')}  ${hexPart.join(' ')}`)
    asciiLines.push(ascii)
  }
  const w = Math.max(...lines.map((l) => l.length), 0)
  const combined = lines.map((line, index) => `${line.padEnd(w)}  |${asciiLines[index]}|`)
  return { hex: combined.join('\n'), ascii: asciiLines.join('\n') }
}

function portLabel(port: number): string {
  const name = PORT_NAMES[port]
  return name ? `${port} (${name})` : String(port)
}

/* ==========================================================================
 * 二层
 * ========================================================================== */

function parseArp(ctx: Ctx, start: number, end: number): void {
  const { data } = ctx
  if (end - start < 28) return
  const htype = readU16(data, start)
  const ptype = readU16(data, start + 2)
  const hlen = data[start + 4]
  const plen = data[start + 5]
  const op = readU16(data, start + 6)
  const senderMac = formatMac(data, start + 8)
  const senderIp = formatIpv4(data, start + 14)
  const targetMac = formatMac(data, start + 18)
  const targetIp = formatIpv4(data, start + 24)
  const info =
    op === 1
      ? `ARP Request  who-has ${targetIp}?  tell ${senderIp}`
      : op === 2
        ? `ARP Reply  ${senderIp} is-at ${senderMac}`
        : `ARP opcode ${op}  ${senderIp} → ${targetIp}`
  const layerFields = [
    field('硬件类型', `${htype === 1 ? '以太网' : htype} (${htype})`, start, 2),
    field('协议类型', `IPv4 (0x${ptype.toString(16).padStart(4, '0')})`, start + 2, 2),
    field('硬件地址长度 / 协议地址长度', `${hlen} / ${plen}`, start + 4, 2),
    field('操作', op === 1 ? '请求 (Request)' : op === 2 ? '应答 (Reply)' : String(op), start + 6, 2),
    field('发送方 MAC', senderMac, start + 8, 6),
    field('发送方 IP', senderIp, start + 14, 4),
    field('目标 MAC', targetMac, start + 18, 6),
    field('目标 IP', targetIp, start + 24, 4)
  ]
  ctx.layers.push(layer('地址解析协议 (ARP)', info, layerFields))
  addField(ctx.fields, 'arp.opcode', op)
  addField(ctx.fields, 'arp.src.hw_mac', senderMac)
  addField(ctx.fields, 'arp.src.proto_ipv4', senderIp)
  addField(ctx.fields, 'arp.dst.hw_mac', targetMac)
  addField(ctx.fields, 'arp.dst.proto_ipv4', targetIp)
  addProtocol(ctx.protocols, 'arp')
  ctx.src = senderIp
  ctx.dst = targetIp
  ctx.protocol = 'ARP'
  ctx.info = info
}

function parseLlcSnap(ctx: Ctx, start: number, end: number, opts: { vlanId?: number } = {}): void {
  const { data } = ctx
  if (end - start < 3) return
  const dsap = data[start]
  const ssap = data[start + 1]
  const ctrl = data[start + 2]
  const fields: PacketField[] = [
    field('DSAP', `0x${hex2(dsap)}`, start, 1),
    field('SSAP', `0x${hex2(ssap)}`, start + 1, 1),
    field('控制字段 (Control)', `0x${hex2(ctrl)}`, start + 2, 1)
  ]
  addField(ctx.fields, 'llc.dsap', `0x${hex2(dsap)}`)
  addField(ctx.fields, 'llc.ssap', `0x${hex2(ssap)}`)
  addProtocol(ctx.protocols, 'llc')
  const isSnap = dsap === 0xaa && ssap === 0xaa && ctrl === 0x03
  const isStpLlc = dsap === 0x42 && ssap === 0x42 && ctrl === 0x03
  if (isSnap) {
    if (end - start < 8) return
    const oui = bytesToHex(data, start + 3, start + 6)
    const pid = readU16(data, start + 6)
    fields.push(field('SNAP OUI', oui, start + 3, 3), field('SNAP PID', `0x${pid.toString(16).padStart(4, '0')}`, start + 6, 2))
    const pStart = start + 8
    const snapName =
      oui === '00000c' ? 'Cisco SNAP' : oui === '000000' ? 'EtherType SNAP' : `OUI ${oui}`
    ctx.layers.push(layer(`IEEE 802.2 LLC / SNAP (${snapName})`, `OUI=${oui} PID=0x${pid.toString(16).padStart(4, '0')}`, fields))
    if (oui === '00000c') {
      let res: AppParseResult | null = null
      if (pid === 0x2000) res = parseCiscoDiscovery('CDP', data, pStart, end)
      else if (pid === 0x2003) res = parseCiscoDiscovery('VTP', data, pStart, end)
      else if (pid === 0x2004) res = parseCiscoDiscovery('DTP', data, pStart, end)
      else if (pid === 0x0104) res = parseCiscoDiscovery('PAgP', data, pStart, end)
      else if (pid === 0x0111) res = parseCiscoDiscovery('UDLD', data, pStart, end)
      else if (pid === 0x010b) res = parseStpBpdu(data, pStart, end, { pvst: true, vlanId: opts.vlanId })
      if (res) {
        applyApp(ctx, res)
        return
      }
    }
    if (oui === '000000') {
      const innerType = pid
      if (innerType === 0x0800) {
        parseIpv4(ctx, pStart, end)
        return
      }
      if (innerType === 0x86dd) {
        parseIpv6(ctx, pStart, end)
        return
      }
      if (innerType === 0x0806) {
        parseArp(ctx, pStart, end)
        return
      }
    }
    ctx.protocol = 'SNAP'
    ctx.info = `LLC/SNAP 数据（OUI ${oui}，PID 0x${pid.toString(16).padStart(4, '0')}，${end - pStart} 字节）`
    return
  }
  if (isStpLlc) {
    // Cisco PVST+：LLC 0x42 + SNAP(00000C 010B) + BPDU；普通 STP：LLC 后直接 BPDU
    if (end - start >= 8 && bytesToHex(data, start + 3, start + 6) === '00000c' && readU16(data, start + 6) === 0x010b) {
      fields.push(field('SNAP OUI', '00000c', start + 3, 3), field('SNAP PID', '0x010b (PVST+)', start + 6, 2))
      ctx.layers.push(layer('IEEE 802.2 LLC / SNAP (PVST+)', 'Cisco PVST+ BPDU', fields))
      applyApp(ctx, parseStpBpdu(data, start + 8, end, { pvst: true, vlanId: opts.vlanId }))
      return
    }
    ctx.layers.push(layer('IEEE 802.2 LLC', 'STP BPDU', fields))
    applyApp(ctx, parseStpBpdu(data, start + 3, end, { vlanId: opts.vlanId }))
    return
  }
  ctx.layers.push(layer('IEEE 802.2 LLC', `DSAP=0x${hex2(dsap)} SSAP=0x${hex2(ssap)}`, fields))
  ctx.protocol = 'LLC'
  ctx.info = `IEEE 802.2 LLC 数据（${Math.max(0, end - start - 3)} 字节）`
}

function parseLldpOrSlow(ctx: Ctx, start: number, end: number): boolean {
  const { data } = ctx
  if (end - start < 4) return false
  // LLDP
  const res = parseLldp(data, start, end)
  if (res) {
    applyApp(ctx, res)
    return true
  }
  // Slow protocols: LACP subtype 1
  if (data[start] === 1) {
    const lacp = parseLacp(data, start, end)
    if (lacp) {
      applyApp(ctx, lacp)
      return true
    }
  }
  return false
}

/* ==========================================================================
 * IPv4 / IPv6
 * ========================================================================== */

function parseIpv4Options(data: Uint8Array, start: number, end: number, layerFields: PacketField[], fields: Record<string, string[]>): void {
  let p = start
  let guard = 0
  while (p < end && guard < 16) {
    guard += 1
    const type = data[p]
    if (type === 0) {
      layerFields.push(field('选项 (Option)', 'End of Option List (0)', p, 1))
      break
    }
    if (type === 1) {
      layerFields.push(field('选项 (Option)', 'NOP (1)', p, 1))
      p += 1
      continue
    }
    if (p + 1 >= end) break
    const len = data[p + 1]
    if (len < 2 || p + len > end) break
    const names: Record<number, string> = { 7: 'Record Route', 68: 'Timestamp', 130: 'Security', 131: 'Loose Source Route', 137: 'Strict Source Route', 148: 'Router Alert' }
    let value = names[type] ?? `Option ${type}`
    if (type === 148 && len >= 4) value += ` (0x${readU16(data, p + 2).toString(16)})`
    else if (len > 2) value += ` [${bytesToHex(data, p + 2, p + len)}]`
    layerFields.push(field('选项 (Option)', value, p, len))
    addField(fields, 'ip.opt.type', type)
    p += len
  }
}

function parseIpv4(ctx: Ctx, offset: number, endIn: number): void {
  const { data } = ctx
  const end = Math.min(endIn, data.length)
  if (offset + 20 > end) return
  const version = data[offset] >> 4
  const ihl = (data[offset] & 0x0f) * 4
  const headerLen = Math.max(20, ihl)
  const totalLen = readU16(data, offset + 2)
  const identification = readU16(data, offset + 4)
  const flagsFrag = readU16(data, offset + 6)
  const ttl = data[offset + 8]
  const protoNumber = data[offset + 9]
  const checksum = readU16(data, offset + 10)
  const srcIp = formatIpv4(data, offset + 12)
  const dstIp = formatIpv4(data, offset + 16)
  const ipEnd = totalLen >= headerLen ? Math.min(end, offset + totalLen) : end
  const fragOffset = (flagsFrag & 0x1fff) * 8
  const mf = (flagsFrag & 0x2000) !== 0
  const df = (flagsFrag & 0x4000) !== 0
  const fragment = mf || fragOffset > 0
  const layerFields: PacketField[] = [
    field('版本', String(version), offset, 1),
    field('首部长度', `${headerLen} 字节`, offset, 1),
    field('区分服务 (DSCP/ECN)', `0x${hex2(data[offset + 1])}`, offset + 1, 1),
    field('总长度', `${totalLen} 字节`, offset + 2, 2),
    field('标识', `0x${identification.toString(16).padStart(4, '0')}`, offset + 4, 2),
    field('标志', `0x${flagsFrag.toString(16).padStart(4, '0')}${df ? ' DF' : ''}${mf ? ' MF' : ''}`, offset + 6, 2),
    field('片偏移', `${fragOffset} 字节`, offset + 6, 2),
    field('生存时间 (TTL)', String(ttl), offset + 8, 1),
    field('协议', `${IP_PROTOCOLS[protoNumber] ?? protoNumber} (${protoNumber})`, offset + 9, 1),
    field('首部校验和', `0x${checksum.toString(16).padStart(4, '0')}`, offset + 10, 2),
    field('源 IP', srcIp, offset + 12, 4),
    field('目的 IP', dstIp, offset + 16, 4)
  ]
  if (headerLen > 20) parseIpv4Options(data, offset + 20, Math.min(offset + headerLen, ipEnd), layerFields, ctx.fields)
  ctx.layers.push(layer('互联网协议版本 4 (IPv4)', `${srcIp} → ${dstIp}`, layerFields))
  addProtocol(ctx.protocols, 'ip', 'ipv4')
  addField(ctx.fields, 'ip.version', version)
  addField(ctx.fields, 'ip.hdr_len', headerLen)
  addField(ctx.fields, 'ip.len', totalLen)
  addField(ctx.fields, 'ip.id', `0x${identification.toString(16).padStart(4, '0')}`)
  addField(ctx.fields, 'ip.flags.df', df ? '1' : '0')
  addField(ctx.fields, 'ip.flags.mf', mf ? '1' : '0')
  addField(ctx.fields, 'ip.frag_offset', fragOffset)
  addField(ctx.fields, 'ip.ttl', ttl)
  addField(ctx.fields, 'ip.proto', protoNumber)
  addField(ctx.fields, 'ip.checksum', `0x${checksum.toString(16).padStart(4, '0')}`)
  addField(ctx.fields, 'ip.src', srcIp)
  addField(ctx.fields, 'ip.dst', dstIp)
  addField(ctx.fields, 'ip.addr', srcIp)
  addField(ctx.fields, 'ip.addr', dstIp)
  ctx.ipSrc = srcIp
  ctx.ipDst = dstIp
  ctx.src = srcIp
  ctx.dst = dstIp
  if (fragment) {
    ctx.protocol = 'IPv4'
    ctx.info = `IPv4 分片（偏移 ${fragOffset} 字节${mf ? '，更多分片' : '，最后分片'}，协议 ${IP_PROTOCOLS[protoNumber] ?? protoNumber}，载荷 ${Math.max(0, ipEnd - offset - headerLen)} 字节）`
    ctx.transport = 'IPv4'
    return
  }
  if (offset + headerLen >= ipEnd) {
    ctx.protocol = IP_PROTOCOLS[protoNumber] ?? `IP-${protoNumber}`
    ctx.info = `${ctx.protocol}（无载荷）`
    return
  }
  parseL4(ctx, protoNumber, offset + headerLen, ipEnd)
}

function parseIpv6(ctx: Ctx, offset: number, endIn: number): void {
  const { data } = ctx
  const end = Math.min(endIn, data.length)
  if (offset + 40 > end) return
  const payloadLen = readU16(data, offset + 4)
  let nextHeader = data[offset + 6]
  const hopLimit = data[offset + 7]
  const srcIp = formatIpv6(data, offset + 8)
  const dstIp = formatIpv6(data, offset + 24)
  const layerFields: PacketField[] = [
    field('版本 / 流量类别 / 流标签', `6 / 0x${hex2(data[offset] & 0x0f)}${hex2(data[offset + 1])} / 0x${bytesToHex(data, offset + 1, offset + 4).slice(1)}`, offset, 4),
    field('载荷长度', `${payloadLen} 字节`, offset + 4, 2),
    field('下一个首部', `${IP_PROTOCOLS[nextHeader] ?? nextHeader} (${nextHeader})`, offset + 6, 1),
    field('跳数限制', String(hopLimit), offset + 7, 1),
    field('源地址', srcIp, offset + 8, 16),
    field('目的地址', dstIp, offset + 24, 16)
  ]
  ctx.layers.push(layer('互联网协议版本 6 (IPv6)', `${srcIp} → ${dstIp}`, layerFields))
  addProtocol(ctx.protocols, 'ip', 'ipv6')
  addField(ctx.fields, 'ipv6.version', 6)
  addField(ctx.fields, 'ipv6.plen', payloadLen)
  addField(ctx.fields, 'ipv6.nxt', nextHeader)
  addField(ctx.fields, 'ipv6.hlim', hopLimit)
  addField(ctx.fields, 'ipv6.src', srcIp)
  addField(ctx.fields, 'ipv6.dst', dstIp)
  addField(ctx.fields, 'ip.addr', srcIp)
  addField(ctx.fields, 'ip.addr', dstIp)
  ctx.ipSrc = srcIp
  ctx.ipDst = dstIp
  ctx.src = srcIp
  ctx.dst = dstIp
  const ipEnd = payloadLen > 0 ? Math.min(end, offset + 40 + payloadLen) : end
  let p = offset + 40
  let extGuard = 0
  let stopped = false
  while (p < ipEnd && extGuard < 8) {
    extGuard += 1
    if (nextHeader === 0 || nextHeader === 43 || nextHeader === 60) {
      if (p + 2 > ipEnd) {
        stopped = true
        break
      }
      const extLen = (data[p + 1] + 1) * 8
      const name = nextHeader === 0 ? '逐跳选项 (Hop-by-Hop)' : nextHeader === 43 ? '路由头 (Routing)' : '目的选项 (Destination Options)'
      const extFields: PacketField[] = [field('下一个首部', `${IP_PROTOCOLS[data[p]] ?? data[p]} (${data[p]})`, p, 1), field('扩展头长度', `${extLen} 字节`, p + 1, 1)]
      if (nextHeader === 43 && p + 4 <= ipEnd) extFields.push(field('路由类型 / 剩余段', `${data[p + 2]} / ${data[p + 3]}`, p + 2, 2))
      if (p + 2 < ipEnd) extFields.push(field('扩展头数据', bytesToHex(data, p + 2, Math.min(p + 2 + 16, p + extLen)), p + 2, Math.min(16, Math.max(0, extLen - 2))))
      ctx.layers.push(layer(`IPv6 ${name}`, `${extLen} 字节`, extFields))
      addField(ctx.fields, `ipv6.exthdr.${nextHeader}`, 1)
      nextHeader = data[p]
      p += extLen
      continue
    }
    if (nextHeader === 44) {
      if (p + 8 > ipEnd) {
        stopped = true
        break
      }
      const fragField = readU16(data, p + 2)
      const fragOffset = (fragField >> 3) * 8
      const more = (fragField & 1) !== 0
      const ident = readU32(data, p + 4)
      ctx.layers.push(
        layer('IPv6 分片头 (Fragment)', `偏移 ${fragOffset} 字节${more ? '，更多分片' : ''}`, [
          field('下一个首部', `${IP_PROTOCOLS[data[p]] ?? data[p]} (${data[p]})`, p, 1),
          field('片偏移', `${fragOffset} 字节`, p + 2, 2),
          field('更多分片 (M)', more ? '1' : '0', p + 2, 2),
          field('标识', `0x${ident.toString(16).padStart(8, '0')}`, p + 4, 4)
        ])
      )
      addField(ctx.fields, 'ipv6.frag.offset', fragOffset)
      ctx.protocol = 'IPv6'
      ctx.transport = 'IPv6'
      ctx.info = `IPv6 分片（偏移 ${fragOffset} 字节${more ? '，更多分片' : ''}）`
      stopped = true
      break
    }
    if (nextHeader === 51) {
      if (p + 2 > ipEnd) {
        stopped = true
        break
      }
      const ahLen = (data[p + 1] + 2) * 4
      applyApp(ctx, parseAh(data, p, Math.min(ipEnd, p + ahLen)) ?? { app: 'AH', keyword: 'ah', info: 'AH', layers: [], fields: {} })
      stopped = true
      break
    }
    if (nextHeader === 50) {
      applyApp(ctx, parseEsp(data, p, ipEnd) ?? { app: 'ESP', keyword: 'esp', info: 'ESP', layers: [], fields: {} })
      stopped = true
      break
    }
    break
  }
  if (stopped || p >= ipEnd) {
    if (!stopped && p >= ipEnd) {
      ctx.protocol = IP_PROTOCOLS[nextHeader] ?? `IPv6-${nextHeader}`
      ctx.info = `${ctx.protocol}（无载荷）`
    }
    return
  }
  parseL4(ctx, nextHeader, p, ipEnd)
}

/* ==========================================================================
 * 四层
 * ========================================================================== */

function parseL4(ctx: Ctx, protoNumber: number, offset: number, end: number): void {
  const { data } = ctx
  if (protoNumber === 6 && offset + 20 <= end) return parseTcp(ctx, offset, end)
  if (protoNumber === 17 && offset + 8 <= end) return parseUdp(ctx, offset, end)
  if (protoNumber === 1 && offset + 4 <= end) return parseIcmp(ctx, offset, end, false)
  if (protoNumber === 58 && offset + 4 <= end) return parseIcmp(ctx, offset, end, true)
  if (protoNumber === 47) {
    const res = parseGre(data, offset, end)
    if (res) return applyApp(ctx, res)
  }
  if (protoNumber === 50) {
    const res = parseEsp(data, offset, end)
    if (res) return applyApp(ctx, res)
  }
  if (protoNumber === 51) {
    const res = parseAh(data, offset, end)
    if (res) return applyApp(ctx, res)
  }
  if (protoNumber === 89) {
    const res = parseOspf(data, offset, end)
    if (res) return applyApp(ctx, res)
  }
  if (protoNumber === 112) {
    const res = parseVrrp(data, offset, end)
    if (res) return applyApp(ctx, res)
  }
  if (protoNumber === 2) {
    const res = parseIgmp(data, offset, end)
    if (res) return applyApp(ctx, res)
  }
  if (protoNumber === 132) {
    const res = parseSctp(data, offset, end)
    if (res) return applyApp(ctx, res)
  }
  const protoName = IP_PROTOCOLS[protoNumber] ?? `IP-${protoNumber}`
  ctx.protocol = protoName
  ctx.transport = protoName
  ctx.info = `${protoName} 载荷 ${Math.max(0, end - offset)} 字节`
}

function parseTcpOptions(
  data: Uint8Array,
  start: number,
  end: number,
  layerFields: PacketField[],
  fields: Record<string, string[]>
): void {
  let p = start
  let guard = 0
  while (p < end && guard < 32) {
    guard += 1
    const kind = data[p]
    if (kind === 0) {
      layerFields.push(field('选项 (Option)', 'End of Option List (0)', p, 1))
      break
    }
    if (kind === 1) {
      layerFields.push(field('选项 (Option)', 'NOP (1)', p, 1))
      p += 1
      continue
    }
    if (p + 1 >= end) break
    const len = data[p + 1]
    if (len < 2 || p + len > end) break
    if (kind === 2 && len === 4) {
      const mss = readU16(data, p + 2)
      layerFields.push(field('选项 MSS', `最大报文段长度 ${mss} 字节`, p, 4))
      addField(fields, 'tcp.options.mss_val', mss)
    } else if (kind === 3 && len === 3) {
      const shift = data[p + 2]
      layerFields.push(field('选项 窗口扩大 (WS)', `shift=${shift}（窗口 ×${2 ** shift}）`, p, 3))
      addField(fields, 'tcp.options.wscale.shift', shift)
    } else if (kind === 4 && len === 2) {
      layerFields.push(field('选项 SACK Permitted', '允许选择性确认', p, 2))
      addField(fields, 'tcp.options.sack_perm', 1)
    } else if (kind === 5 && len >= 2) {
      const blocks: string[] = []
      for (let i = p + 2; i + 8 <= p + len; i += 8) {
        blocks.push(`${readU32(data, i)}-${readU32(data, i + 4)}`)
      }
      layerFields.push(field('选项 SACK', `SACK 块：${blocks.join(', ') || '空'}`, p, len))
      addField(fields, 'tcp.options.sack', 1)
    } else if (kind === 8 && len === 10) {
      const tsVal = readU32(data, p + 2)
      const tsEcr = readU32(data, p + 6)
      layerFields.push(field('选项 时间戳 (TS)', `TSval=${tsVal}, TSecr=${tsEcr}`, p, 10))
      addField(fields, 'tcp.options.timestamp.tsval', tsVal)
      addField(fields, 'tcp.options.timestamp.tsecr', tsEcr)
    } else {
      layerFields.push(field('选项 (Option)', `Kind=${kind} Len=${len} [${bytesToHex(data, p + 2, p + len)}]`, p, len))
    }
    p += len
  }
}

function parseTcp(ctx: Ctx, offset: number, end: number): void {
  const { data } = ctx
  const srcPort = readU16(data, offset)
  const dstPort = readU16(data, offset + 2)
  const seq = readU32(data, offset + 4)
  const ack = readU32(data, offset + 8)
  const headerLen = Math.max(20, (data[offset + 12] >> 4) * 4)
  const flagsByte = data[offset + 13]
  const flags = TCP_FLAGS.filter(([bit]) => (flagsByte & bit) !== 0).map(([, name]) => name)
  const win = readU16(data, offset + 14)
  const checksum = readU16(data, offset + 16)
  const urgent = readU16(data, offset + 18)
  const payloadOffset = offset + headerLen
  const payloadEnd = Math.min(end, data.length)
  const payloadLen = Math.max(0, payloadEnd - payloadOffset)
  const layerFields: PacketField[] = [
    field('源端口', portLabel(srcPort), offset, 2),
    field('目的端口', portLabel(dstPort), offset + 2, 2),
    field('序列号 (Seq)', String(seq), offset + 4, 4),
    field('确认号 (Ack)', String(ack), offset + 8, 4),
    field('首部长度', `${headerLen} 字节`, offset + 12, 1),
    field('标志', `${flags.join(', ') || '无'} (0x${hex2(flagsByte)})`, offset + 13, 1),
    field('窗口', String(win), offset + 14, 2),
    field('校验和', `0x${checksum.toString(16).padStart(4, '0')}`, offset + 16, 2),
    field('紧急指针', String(urgent), offset + 18, 2),
    field('数据长度', `${payloadLen} 字节`, payloadLen > 0 ? payloadOffset : undefined, payloadLen > 0 ? payloadLen : undefined)
  ]
  if (headerLen > 20) parseTcpOptions(data, offset + 20, Math.min(payloadOffset, payloadEnd), layerFields, ctx.fields)
  const info = `${portLabel(srcPort)} → ${portLabel(dstPort)} [${flags.join(', ') || 'none'}] Seq=${seq} Ack=${ack} Win=${win} Len=${payloadLen}`
  ctx.layers.push(layer('传输控制协议 (TCP)', `${portLabel(srcPort)} → ${portLabel(dstPort)}`, layerFields))

  addProtocol(ctx.protocols, 'tcp')
  addField(ctx.fields, 'tcp.srcport', srcPort)
  addField(ctx.fields, 'tcp.dstport', dstPort)
  addField(ctx.fields, 'tcp.port', srcPort)
  addField(ctx.fields, 'tcp.port', dstPort)
  addField(ctx.fields, 'tcp.seq', seq)
  addField(ctx.fields, 'tcp.ack', ack)
  addField(ctx.fields, 'tcp.hdr_len', headerLen)
  addField(ctx.fields, 'tcp.flags', `0x${hex2(flagsByte)}`)
  for (const [bit, name] of TCP_FLAGS) addField(ctx.fields, `tcp.flags.${name.toLowerCase()}`, flagsByte & bit ? '1' : '0')
  addField(ctx.fields, 'tcp.window_size_value', win)
  addField(ctx.fields, 'tcp.checksum', `0x${checksum.toString(16).padStart(4, '0')}`)
  addField(ctx.fields, 'tcp.urgent_pointer', urgent)
  addField(ctx.fields, 'tcp.len', payloadLen)
  ctx.srcPort = srcPort
  ctx.dstPort = dstPort
  ctx.transport = 'TCP'
  ctx.protocol = 'TCP'
  ctx.info = info
  ctx.tcpSeq = seq
  ctx.tcpAck = ack
  ctx.tcpFlags = flagsByte
  ctx.tcpPayloadOffset = payloadOffset
  ctx.tcpPayloadLength = payloadLen
  if (payloadLen <= 0) return

  // 应用层分发（仅当前段）
  const app = dispatchTcpApp(ctx, payloadOffset, payloadEnd, srcPort, dstPort)
  if (app) applyApp(ctx, app)
}

function dispatchTcpApp(ctx: Ctx, offset: number, end: number, srcPort: number, dstPort: number): AppParseResult | null {
  const { data } = ctx
  const len = end - offset
  if (len <= 0) return null
  const has = (port: number): boolean => srcPort === port || dstPort === port
  if (has(53)) return parseDns(data, offset, end, true)
  if (has(179)) {
    const bgp = parseBgp(data, offset, end)
    if (bgp) return bgp
  }
  if (has(80) || has(8080) || has(8000) || has(8888)) {
    const http = parseHttp(data, offset, end)
    if (http) return http
  }
  if (has(443) || has(8443) || has(9443)) {
    const tls = parseTls(data, offset, end)
    if (tls) return tls
  }
  // 非标准端口：按内容特征识别
  const b0 = data[offset]
  const b1 = data[offset + 1]
  if (b0 === 22 && b1 === 3 && data[offset + 2] <= 4) {
    const tls = parseTls(data, offset, end)
    if (tls) return tls
  }
  if (b0 >= 0x41 && b0 <= 0x5a) {
    const http = parseHttp(data, offset, end)
    if (http) return http
  }
  return null
}

function parseUdp(ctx: Ctx, offset: number, end: number): void {
  const { data } = ctx
  const srcPort = readU16(data, offset)
  const dstPort = readU16(data, offset + 2)
  const udpLen = readU16(data, offset + 4)
  const checksum = readU16(data, offset + 6)
  const payloadOffset = offset + 8
  const payloadEnd = Math.min(end, data.length, udpLen >= 8 ? offset + udpLen : end)
  const payloadLen = Math.max(0, payloadEnd - payloadOffset)
  const infoBase = `${portLabel(srcPort)} → ${portLabel(dstPort)} Len=${udpLen}`
  ctx.layers.push(
    layer('用户数据报协议 (UDP)', `${portLabel(srcPort)} → ${portLabel(dstPort)}`, [
      field('源端口', portLabel(srcPort), offset, 2),
      field('目的端口', portLabel(dstPort), offset + 2, 2),
      field('长度', `${udpLen} 字节`, offset + 4, 2),
      field('校验和', `0x${checksum.toString(16).padStart(4, '0')}`, offset + 6, 2),
      field('数据长度', `${payloadLen} 字节`)
    ])
  )
  addProtocol(ctx.protocols, 'udp')
  addField(ctx.fields, 'udp.srcport', srcPort)
  addField(ctx.fields, 'udp.dstport', dstPort)
  addField(ctx.fields, 'udp.port', srcPort)
  addField(ctx.fields, 'udp.port', dstPort)
  addField(ctx.fields, 'udp.length', udpLen)
  addField(ctx.fields, 'udp.checksum', `0x${checksum.toString(16).padStart(4, '0')}`)
  ctx.srcPort = srcPort
  ctx.dstPort = dstPort
  ctx.transport = 'UDP'
  ctx.protocol = 'UDP'
  ctx.info = infoBase
  ctx.udpPayloadOffset = payloadOffset
  ctx.udpPayloadLength = payloadLen
  if (payloadLen <= 0) return
  const has = (port: number): boolean => srcPort === port || dstPort === port
  let app: AppParseResult | null = null
  if (has(53) || has(5353) || has(5355)) app = parseDns(data, payloadOffset, payloadEnd)
  else if (has(67) || has(68)) app = parseDhcp(data, payloadOffset, payloadEnd)
  else if (has(123)) app = parseNtp(data, payloadOffset, payloadEnd)
  else if (has(69)) app = parseTftp(data, payloadOffset, payloadEnd)
  else if (has(161) || has(162)) app = parseSnmp(data, payloadOffset, payloadEnd)
  else if (has(1812) || has(1813)) app = parseRadius(data, payloadOffset, payloadEnd)
  if (app) applyApp(ctx, app)
}

function parseIcmp(ctx: Ctx, offset: number, end: number, v6: boolean): void {
  const { data } = ctx
  const type = data[offset]
  const code = data[offset + 1]
  const checksum = readU16(data, offset + 2)
  const typeNames = v6 ? ICMPV6_TYPES : ICMP_TYPES
  const name = typeNames[type] ?? `Type ${type}`
  const layerName = v6 ? 'ICMPv6' : 'ICMP'
  const layerFields: PacketField[] = [
    field('类型', `${type} (${name})`, offset, 1),
    field('代码', String(code), offset + 1, 1),
    field('校验和', `0x${checksum.toString(16).padStart(4, '0')}`, offset + 2, 2)
  ]
  let info = `${name}${code ? ` (code ${code})` : ''}`
  const fPrefix = v6 ? 'icmpv6' : 'icmp'
  addProtocol(ctx.protocols, fPrefix)
  addField(ctx.fields, `${fPrefix}.type`, type)
  addField(ctx.fields, `${fPrefix}.code`, code)

  if ((type === 8 || type === 0 || (v6 && (type === 128 || type === 129))) && offset + 8 <= end) {
    const id = readU16(data, offset + 4)
    const seq = readU16(data, offset + 6)
    info += `  id=0x${id.toString(16).padStart(4, '0')} seq=${seq}`
    layerFields.push(field('标识 (id)', `0x${id.toString(16).padStart(4, '0')}`, offset + 4, 2), field('序列 (seq)', String(seq), offset + 6, 2))
    addField(ctx.fields, `${fPrefix}.ident`, id)
    addField(ctx.fields, `${fPrefix}.seq`, seq)
    const payloadLen = Math.max(0, end - offset - 8)
    if (payloadLen > 0) {
      layerFields.push(field('数据', `${payloadLen} 字节（${bytesToHex(data, offset + 8, offset + 8 + Math.min(payloadLen, 16))}…）`, offset + 8, Math.min(payloadLen, 16)))
    }
  } else if (!v6 && (type === 3 || type === 11 || type === 5 || type === 12)) {
    if (type === 5 && offset + 8 <= end) {
      layerFields.push(field('网关地址', formatIpv4(data, offset + 4), offset + 4, 4))
    } else if (offset + 8 <= end) {
      layerFields.push(field('原始数据报信息', `IP 头部前 4 字节 ${bytesToHex(data, offset + 4, offset + 8)}`, offset + 4, 4))
    }
    if (type === 3 && ICMP_UNREACH_CODES[code]) info += ` (${ICMP_UNREACH_CODES[code]})`
    if (type === 11 && offset + 8 <= end) info += ` (TTL exceeded in transit)`
  } else if (v6 && (type === 135 || type === 136) && offset + 24 <= end) {
    const target = formatIpv6(data, offset + 8)
    info += `  target=${target}`
    layerFields.push(field('目标地址', target, offset + 8, 16))
    if (type === 135) addField(ctx.fields, 'icmpv6.nd.ns.target_address', target)
    else addField(ctx.fields, 'icmpv6.nd.na.target_address', target)
    if (type === 136) {
      const flags = readU32(data, offset + 4)
      layerFields.push(field('标志', `R=${(flags >> 31) & 1} S=${(flags >> 30) & 1} O=${(flags >> 29) & 1}`, offset + 4, 4))
      addField(ctx.fields, 'icmpv6.nd.na.flag_r', (flags >> 31) & 1)
      addField(ctx.fields, 'icmpv6.nd.na.flag_s', (flags >> 30) & 1)
      addField(ctx.fields, 'icmpv6.nd.na.flag_o', (flags >> 29) & 1)
    }
    // 选项：源/目标链路层地址
    let p = offset + 24
    let guard = 0
    while (p + 2 <= end && guard < 6) {
      guard += 1
      const optType = data[p]
      const optLen = data[p + 1] * 8
      if (optLen <= 0 || p + optLen > end) break
      if ((optType === 1 || optType === 2) && optLen >= 8) {
        const mac = formatMac(data, p + 2)
        layerFields.push(field(optType === 1 ? '源链路层地址' : '目标链路层地址', mac, p + 2, 6))
        addField(ctx.fields, optType === 1 ? 'icmpv6.nd.ns.src_lladdr' : 'icmpv6.nd.na.tgt_lladdr', mac)
      }
      p += optLen
    }
  } else if (v6 && type === 134 && offset + 16 <= end) {
    const curHop = data[offset + 4]
    const flags = data[offset + 5]
    const lifetime = readU16(data, offset + 6)
    info += `  router_lifetime=${lifetime}s`
    layerFields.push(
      field('当前跳数限制', String(curHop), offset + 4, 1),
      field('标志 (M/O)', `M=${(flags >> 7) & 1} O=${(flags >> 6) & 1}`, offset + 5, 1),
      field('路由器生命周期', `${lifetime} 秒`, offset + 6, 2),
      field('可达时间', String(readU32(data, offset + 8)), offset + 8, 4),
      field('重传定时器', String(readU32(data, offset + 12)), offset + 12, 4)
    )
    let p = offset + 16
    let guard = 0
    while (p + 2 <= end && guard < 8) {
      guard += 1
      const optType = data[p]
      const optLen = data[p + 1] * 8
      if (optLen <= 0 || p + optLen > end) break
      if ((optType === 1 || optType === 2) && optLen >= 8) {
        const mac = formatMac(data, p + 2)
        layerFields.push(field(optType === 1 ? '源链路层地址' : '目标链路层地址', mac, p + 2, 6))
      } else if (optType === 3 && optLen >= 32) {
        const prefix = formatIpv6(data, p + 16)
        const pFlags = data[p + 3]
        layerFields.push(field('前缀信息', `${prefix}/${data[p + 2]} flags=0x${hex2(pFlags)} valid=${readU32(data, p + 4)}s preferred=${readU32(data, p + 8)}s`, p + 2, 30))
        addField(ctx.fields, 'icmpv6.opt.prefix', `${prefix}/${data[p + 2]}`)
      }
      p += optLen
    }
  } else if (v6 && type === 1 && offset + 8 <= end) {
    layerFields.push(field('MTU / 未使用', String(readU32(data, offset + 4)), offset + 4, 4))
  } else if (v6 && (type === 2) && offset + 8 <= end) {
    const mtu = readU32(data, offset + 4)
    info += `  MTU=${mtu}`
    layerFields.push(field('MTU', String(mtu), offset + 4, 4))
    addField(ctx.fields, 'icmpv6.mtu', mtu)
  }
  const summary = info
  ctx.layers.push(layer(layerName, summary, layerFields))
  ctx.srcPort = undefined
  ctx.dstPort = undefined
  ctx.transport = layerName
  ctx.protocol = layerName
  ctx.info = info
}

/* ==========================================================================
 * 入口
 * ========================================================================== */

export function parsePacket(data: Uint8Array, wireLength?: number): ParsedPacket {
  const { hex, ascii } = buildHexAndAscii(data)
  const total = wireLength && wireLength > 0 ? wireLength : data.length
  const ctx: Ctx = {
    data,
    total,
    layers: [
      layer('帧', `${total} 字节${data.length < total ? `（捕获 ${data.length} 字节，线上长度 ${total} 字节）` : ''}`, [
        field('线上长度', `${total} 字节`),
        field('捕获长度', `${data.length} 字节`)
      ])
    ],
    fields: {},
    protocols: new Set<string>(),
    src: '—',
    dst: '—',
    protocol: 'RAW',
    info: `短帧（${data.length} 字节）`
  }
  addFilterField(ctx.fields, 'frame.len', total)
  addFilterField(ctx.fields, 'frame.cap_len', data.length)
  addField(ctx.fields, 'frame.protocols', 'eth')

  if (data.length >= 14) {
    const dstMac = formatMac(data, 0)
    const srcMac = formatMac(data, 6)
    ctx.srcMac = srcMac
    ctx.dstMac = dstMac
    addField(ctx.fields, 'eth.dst', dstMac.toLowerCase())
    addField(ctx.fields, 'eth.src', srcMac.toLowerCase())
    addField(ctx.fields, 'eth.addr', dstMac.toLowerCase())
    addField(ctx.fields, 'eth.addr', srcMac.toLowerCase())
    addProtocol(ctx.protocols, 'eth')
    let cursor = 14
    let etherType = readU16(data, 12)
    const vlanIds: number[] = []
    const vlanLayers: PacketLayer[] = []

    // IEEE 802.3 长度字段（<= 1500）
    if (etherType <= 1500) {
      const lenField = etherType
      ctx.layers.push(
        layer('IEEE 802.3 + LLC/SNAP', `${srcMac} → ${dstMac}`, [
          field('目的 MAC', dstMac, 0, 6),
          field('源 MAC', srcMac, 6, 6),
          field('长度', `${lenField} 字节`, 12, 2)
        ])
      )
      addField(ctx.fields, 'eth.type', '0x0000')
      parseLlcSnap(ctx, cursor, Math.min(data.length, 14 + lenField), {})
      return buildResult(ctx, data, total, hex, ascii)
    }

    // VLAN / QinQ
    let guard = 0
    while ((etherType === 0x8100 || etherType === 0x88a8 || etherType === 0x9100 || etherType === 0x9200) && cursor + 4 <= data.length && guard < 4) {
      guard += 1
      const tci = readU16(data, cursor)
      const nextType = readU16(data, cursor + 2)
      const vid = tci & 0x0fff
      const pcp = (tci >> 13) & 0x07
      const dei = (tci >> 12) & 0x01
      vlanIds.push(vid)
      const outer = etherType === 0x88a8
      vlanLayers.push(
        layer(outer ? '802.1ad 服务标签 (QinQ S-TAG)' : '802.1Q 虚拟局域网 (VLAN)', `VLAN ${vid}`, [
          field('优先级 (PCP)', String(pcp), cursor, 2),
          field('丢弃合格指示 (DEI/CFI)', String(dei), cursor, 2),
          field('VLAN ID', String(vid), cursor, 2),
          field('类型 (EtherType)', `${ETHERTYPE_NAMES[nextType] ?? ''} 0x${nextType.toString(16).padStart(4, '0')}`, cursor + 2, 2)
        ])
      )
      addProtocol(ctx.protocols, 'vlan')
      addField(ctx.fields, 'vlan.id', vid)
      addField(ctx.fields, 'vlan.pcp', pcp)
      if (vlanIds.length >= 2) addField(ctx.fields, 'vlan.eth.type', `0x${nextType.toString(16).padStart(4, '0')}`)
      cursor += 4
      etherType = nextType
    }
    const ethFields: PacketField[] = [
      field('目的 MAC', dstMac, 0, 6),
      field('源 MAC', srcMac, 6, 6),
      field('类型', `0x${etherType.toString(16).padStart(4, '0')}${ETHERTYPE_NAMES[etherType] ? ` (${ETHERTYPE_NAMES[etherType]})` : ''}`, cursor - 2, 2)
    ]
    ctx.layers.push(layer('以太网 (Ethernet II)', `${srcMac} → ${dstMac}`, ethFields))
    for (const vl of vlanLayers) ctx.layers.push(vl)
    addField(ctx.fields, 'eth.type', `0x${etherType.toString(16).padStart(4, '0')}`)
    const frameEnd = data.length

    if (etherType <= 1500) {
      // VLAN 标签后的 IEEE 802.3 长度字段（例如 PVST+ BPDU）
      addField(ctx.fields, 'eth.type', '0x0000')
      parseLlcSnap(ctx, cursor, Math.min(frameEnd, cursor + etherType), { vlanId: vlanIds[vlanIds.length - 1] })
    } else if (etherType === 0x0806) {
      parseArp(ctx, cursor, frameEnd)
    } else if (etherType === 0x0800) {
      parseIpv4(ctx, cursor, frameEnd)
    } else if (etherType === 0x86dd) {
      parseIpv6(ctx, cursor, frameEnd)
    } else if (etherType === 0x88cc || etherType === 0x8809) {
      if (!parseLldpOrSlow(ctx, cursor, frameEnd)) {
        ctx.protocol = ETHERTYPE_NAMES[etherType] ?? 'EtherType'
        ctx.info = `${ctx.protocol} 数据（${Math.max(0, frameEnd - cursor)} 字节）`
      }
    } else if (etherType === 0x8847 || etherType === 0x8848) {
      const label = (readU32(data, cursor) >>> 12) & 0xfffff
      const tc = (data[cursor + 2] >> 1) & 0x07
      const bottom = data[cursor + 2] & 0x01
      const ttl = data[cursor + 3]
      const info = `${etherType === 0x8847 ? 'MPLS Unicast' : 'MPLS Multicast'}  label=${label} tc=${tc} s=${bottom} ttl=${ttl}`
      ctx.layers.push(
        layer('多协议标签交换 (MPLS)', info, [
          field('标签 (Label)', String(label), cursor, 3),
          field('流量类别 (TC)', String(tc), cursor + 2, 1),
          field('栈底 (S)', String(bottom), cursor + 2, 1),
          field('TTL', String(ttl), cursor + 3, 1)
        ])
      )
      addProtocol(ctx.protocols, 'mpls')
      addField(ctx.fields, 'mpls.label', label)
      ctx.protocol = 'MPLS'
      ctx.info = info
    } else {
      ctx.protocol = ETHERTYPE_NAMES[etherType] ?? `0x${etherType.toString(16).padStart(4, '0')}`
      ctx.src = srcMac
      ctx.dst = dstMac
      ctx.info = `${ctx.protocol} 数据（${Math.max(0, frameEnd - cursor)} 字节）`
    }
    return buildResult(ctx, data, total, hex, ascii)
  }
  return buildResult(ctx, data, total, hex, ascii)
}

function buildResult(ctx: Ctx, data: Uint8Array, total: number, hex: string, ascii: string): ParsedPacket {
  const packet: ParsedPacket = {
    src: ctx.src,
    dst: ctx.dst,
    protocol: ctx.protocol,
    length: total,
    info: ctx.info,
    srcPort: ctx.srcPort,
    dstPort: ctx.dstPort,
    ipSrc: ctx.ipSrc,
    ipDst: ctx.ipDst,
    srcMac: ctx.srcMac,
    dstMac: ctx.dstMac,
    transport: ctx.transport,
    appProtocol: ctx.appProtocol,
    tcpSeq: ctx.tcpSeq,
    tcpAck: ctx.tcpAck,
    tcpFlags: ctx.tcpFlags,
    tcpPayloadOffset: ctx.tcpPayloadOffset,
    tcpPayloadLength: ctx.tcpPayloadLength,
    udpPayloadOffset: ctx.udpPayloadOffset,
    udpPayloadLength: ctx.udpPayloadLength,
    protocols: [...ctx.protocols],
    fields: ctx.fields,
    layers: ctx.layers,
    raw: data,
    hex,
    ascii
  }
  return packet
}
