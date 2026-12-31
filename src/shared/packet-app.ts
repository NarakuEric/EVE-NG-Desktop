/**
 * 应用层 / 特殊链路层协议解析（DNS、DHCP、HTTP、TLS、DHCPv4、BGP、OSPF… 以及
 * STP/RSTP/MSTP/PVST+、LLDP、LACP、CDP/VTP/DTP/PAgP/UDLD）。
 * 所有解析只读取单个报文 / 单个 TCP 段，不做跨段重组或校验和验证。
 */
import {
  addFilterField,
  addProtocol,
  bytesToHex,
  decodeAscii,
  field,
  formatIpv4,
  formatIpv6,
  formatMac,
  layer,
  readU16,
  readU32,
  readU8,
  type PacketLayer
} from './packet-core'

export interface AppParseResult {
  /** 展示用协议名，如 DNS / HTTP / TLS / STP */
  app: string
  /** 关键字（小写，用于显示过滤） */
  keyword: string
  info: string
  layers: PacketLayer[]
  fields: Record<string, string[]>
  protocols?: string[]
}

function addField(fields: Record<string, string[]>, name: string, value: string | number): void {
  addFilterField(fields, name, value)
}

function summaryOnly(
  app: string,
  keyword: string,
  layerName: string,
  info: string,
  rows: [string, string | number, number?, number?][],
  fields: Record<string, string[]> = {}
): AppParseResult {
  const [nameField, nameValue] = rows[0] ?? [app, '']
  return {
    app,
    keyword,
    info,
    layers: [layer(layerName, info, [field(nameField, nameValue)])],
    fields
  }
}

/* ==========================================================================
 * DNS
 * ========================================================================== */

const DNS_TYPES: Record<number, string> = {
  1: 'A',
  2: 'NS',
  5: 'CNAME',
  6: 'SOA',
  12: 'PTR',
  13: 'HINFO',
  15: 'MX',
  16: 'TXT',
  28: 'AAAA',
  33: 'SRV',
  35: 'NAPTR',
  41: 'OPT',
  43: 'DS',
  46: 'RRSIG',
  47: 'NSEC',
  48: 'DNSKEY',
  50: 'NSEC3',
  52: 'TLSA',
  64: 'SVCB',
  65: 'HTTPS',
  255: 'ANY',
  257: 'CAA'
}

const DNS_CLASSES: Record<number, string> = { 1: 'IN', 3: 'CH', 4: 'HS', 255: 'ANY' }
const DNS_OPCODES: Record<number, string> = { 0: 'Standard', 1: 'Inverse', 2: 'Status', 4: 'Notify', 5: 'Update' }
const DNS_RCODES: Record<number, string> = {
  0: 'No error',
  1: 'Format error',
  2: 'Server failure',
  3: 'NXDOMAIN',
  4: 'Not implemented',
  5: 'Refused'
}

interface DnsName {
  name: string
  next: number
  jumped: boolean
  ok: boolean
}

function readDnsName(data: Uint8Array, offset: number, end: number, base: number, depth = 0): DnsName {
  const labels: string[] = []
  let pos = offset
  let next = offset
  let jumped = false
  let guard = 0
  let ok = false
  while (pos < end && guard < 128) {
    guard += 1
    const len = data[pos]
    if (len === 0) {
      if (!jumped) next = pos + 1
      ok = true
      break
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= end) break
      const ptr = base + (((len & 0x3f) << 8) | data[pos + 1])
      if (!jumped) next = pos + 2
      jumped = true
      if (depth > 12) break
      const inner = readDnsName(data, ptr, end, base, depth + 1)
      if (inner.name) labels.push(inner.name)
      ok = true
      break
    }
    if (pos + 1 + len > end) break
    let label = ''
    for (let i = 0; i < len; i += 1) {
      const c = data[pos + 1 + i]
      label += c >= 32 && c <= 126 && c !== 46 ? String.fromCharCode(c) : '.'
    }
    labels.push(label)
    pos += 1 + len
    if (!jumped) next = pos
  }
  return { name: labels.join('.'), next, jumped, ok }
}

interface DnsRecord {
  name: string
  type: number
  typeName: string
  className: string
  ttl: number
  data: string
  offset: number
  length: number
}

function parseDnsRecord(data: Uint8Array, offset: number, end: number, base: number): { record: DnsRecord; next: number } | null {
  if (offset + 10 > end) return null
  const nameRes = readDnsName(data, offset, end, base)
  if (!nameRes.ok) return null
  let pos = nameRes.next
  if (pos + 10 > end) return null
  const type = readU16(data, pos)
  const cls = readU16(data, pos + 2)
  const ttl = readU32(data, pos + 4)
  const rdlen = readU16(data, pos + 8)
  const rdata = pos + 10
  if (rdata + rdlen > end) return null
  const typeName = DNS_TYPES[type] ?? `TYPE${type}`
  const className = DNS_CLASSES[cls & 0x7fff] ?? String(cls)
  let value = ''
  switch (type) {
    case 1:
      value = rdlen === 4 ? formatIpv4(data, rdata) : bytesToHex(data, rdata, rdata + rdlen)
      break
    case 28:
      value = rdlen === 16 ? formatIpv6(data, rdata) : bytesToHex(data, rdata, rdata + rdlen)
      break
    case 2:
    case 5:
    case 12:
      value = readDnsName(data, rdata, end, base).name
      break
    case 15: {
      const pref = readU16(data, rdata)
      const ex = readDnsName(data, rdata + 2, end, base).name
      value = `${pref} ${ex}`
      break
    }
    case 16: {
      const parts: string[] = []
      let p = rdata
      while (p < rdata + rdlen) {
        const l = data[p]
        p += 1
        if (p + l > rdata + rdlen) break
        parts.push(decodeAscii(data.subarray(p, p + l)).replace(/\./g, (m, i) => m))
        p += l
      }
      value = parts.map((t) => `"${t.replace(/\./g, '.')}"`).join(' ')
      break
    }
    case 6: {
      const mname = readDnsName(data, rdata, end, base)
      const rname = readDnsName(data, mname.next, end, base)
      const p = rname.next
      if (p + 20 <= rdata + rdlen) {
        value = `${mname.name} ${rname.name} serial=${readU32(data, p)} refresh=${readU32(data, p + 4)} retry=${readU32(data, p + 8)} expire=${readU32(data, p + 12)} min=${readU32(data, p + 16)}`
      } else {
        value = `${mname.name} ${rname.name}`
      }
      break
    }
    case 33: {
      const prio = readU16(data, rdata)
      const weight = readU16(data, rdata + 2)
      const port = readU16(data, rdata + 4)
      const target = readDnsName(data, rdata + 6, end, base).name
      value = `${prio} ${weight} ${port} ${target}`
      break
    }
    case 64:
    case 65: {
      const prio = readU16(data, rdata)
      const target = readDnsName(data, rdata + 2, end, base)
      const params: string[] = []
      let p = target.next
      let guard = 0
      while (p + 4 <= rdata + rdlen && guard < 16) {
        guard += 1
        const key = readU16(data, p)
        const len = readU16(data, p + 2)
        p += 4
        if (p + len > rdata + rdlen) break
        if (key === 1) {
          // ALPN: 1 字节长度前缀的协议名列表
          const alpn: string[] = []
          let q = p
          while (q < p + len) {
            const l = data[q]
            q += 1
            if (q + l > p + len) break
            alpn.push(decodeAscii(data.subarray(q, q + l)).replace(/\./g, '.'))
            q += l
          }
          params.push(`alpn=${alpn.join(',')}`)
        } else if (key === 3 && len === 2) {
          params.push(`port=${readU16(data, p)}`)
        } else {
          params.push(`key${key}=${bytesToHex(data, p, p + Math.min(len, 16))}`)
        }
        p += len
      }
      value = `${prio} ${target.name}${params.length ? ' ' + params.join(' ') : ''}`
      break
    }
    case 41:
      value = `OPT (UDP ${readU16(data, rdata + 2) - 12 >= 0 ? readU16(data, rdata + 2) - 12 : 0} 字节)`
      break
    default:
      value = rdlen <= 48 ? bytesToHex(data, rdata, rdata + rdlen) : `${bytesToHex(data, rdata, rdata + 24)}… (${rdlen} 字节)`
  }
  return {
    record: { name: nameRes.name, type, typeName, className, ttl, data: value, offset: rdata, length: rdlen },
    next: rdata + rdlen
  }
}

export function parseDns(data: Uint8Array, start: number, end: number, tcp = false): AppParseResult | null {
  let off = start
  if (tcp) {
    if (end - off < 14) return null
    const msgLen = readU16(data, off)
    off += 2
    end = Math.min(end, off + msgLen)
    if (end - off < 12) return null
  }
  if (end - off < 12) return null
  const id = readU16(data, off)
  const flags = readU16(data, off + 2)
  const qd = readU16(data, off + 4)
  const an = readU16(data, off + 6)
  const ns = readU16(data, off + 8)
  const ar = readU16(data, off + 10)
  const isResp = (flags & 0x8000) !== 0
  const opcode = (flags >> 11) & 0x0f
  const rcode = flags & 0x0f
  const flagNames: string[] = []
  if (isResp) flagNames.push('Response')
  else flagNames.push('Query')
  if (flags & 0x0400) flagNames.push('Authoritative')
  if (flags & 0x0200) flagNames.push('Truncated')
  if (flags & 0x0100) flagNames.push('Recursion desired')
  if (flags & 0x0080) flagNames.push('Recursion available')
  if (flags & 0x0020) flagNames.push('Authenticated data')
  if (flags & 0x0010) flagNames.push('Checking disabled')
  flagNames.push(DNS_RCODES[rcode] ?? `RCODE${rcode}`)

  const fields: Record<string, string[]> = {}
  addField(fields, 'dns.id', `0x${id.toString(16).padStart(4, '0')}`)
  addField(fields, 'dns.flags.response', isResp ? '1' : '0')
  addField(fields, 'dns.flags.rcode', rcode)
  addField(fields, 'dns.flags.opcode', opcode)

  const layerFields = [
    field('事务 ID', `0x${id.toString(16).padStart(4, '0')}`, off, 2),
    field('标志', `0x${flags.toString(16).padStart(4, '0')} (${flagNames.join(', ')})`, off + 2, 2),
    field('问题数', qd, off + 4, 2),
    field('回答数', an, off + 6, 2),
    field('授权数', ns, off + 8, 2),
    field('附加数', ar, off + 10, 2)
  ]

  let pos = off + 12
  const questions: { name: string; typeName: string }[] = []
  for (let i = 0; i < qd && i < 16; i += 1) {
    const n = readDnsName(data, pos, end, off)
    if (!n.ok || n.next + 4 > end) break
    const qtype = readU16(data, n.next)
    const qclass = readU16(data, n.next + 2)
    const typeName = DNS_TYPES[qtype] ?? `TYPE${qtype}`
    const className = DNS_CLASSES[qclass & 0x7fff] ?? String(qclass)
    questions.push({ name: n.name, typeName })
    layerFields.push(field(`问题 ${i + 1}`, `${n.name}  ${typeName}  ${className}`, pos, n.next + 4 - pos))
    addField(fields, 'dns.qry.name', n.name.toLowerCase())
    addField(fields, 'dns.qry.type', qtype)
    addField(fields, 'dns.qry.class', className)
    pos = n.next + 4
  }

  const answers: DnsRecord[] = []
  const sections: { label: string; count: number }[] = [
    { label: '回答', count: an },
    { label: '授权', count: ns },
    { label: '附加', count: ar }
  ]
  let labelCounter = 0
  for (const sec of sections) {
    for (let i = 0; i < sec.count && i < 64; i += 1) {
      const parsed = parseDnsRecord(data, pos, end, off)
      if (!parsed) break
      const rec = parsed.record
      pos = parsed.next
      labelCounter += 1
      if (showRecord(rec)) {
        answers.push(rec)
        layerFields.push(field(`${sec.label} ${i + 1}`, `${rec.name || '<root>'}  ${rec.typeName}  ${rec.data}  (TTL ${rec.ttl})`, rec.offset, rec.length))
      } else {
        layerFields.push(field(`${sec.label} ${i + 1}`, `OPT (${rec.length} 字节)`, rec.offset, rec.length))
      }
      if (rec.name && rec.type !== 41) addField(fields, 'dns.resp.name', rec.name.toLowerCase())
      switch (rec.type) {
        case 1:
          addField(fields, 'dns.a', rec.data)
          break
        case 28:
          addField(fields, 'dns.aaaa', rec.data)
          break
        case 5:
          addField(fields, 'dns.cname', rec.data.toLowerCase())
          break
        case 12:
          addField(fields, 'dns.ptr.domain_name', rec.data.toLowerCase())
          break
        case 2:
          addField(fields, 'dns.ns', rec.data.toLowerCase())
          break
        case 15:
          addField(fields, 'dns.mx.full', rec.data.toLowerCase())
          break
        case 16:
          addField(fields, 'dns.txt', rec.data)
          break
        case 33:
          addField(fields, 'dns.srv', rec.data.toLowerCase())
          break
        default:
          break
      }
      if (labelCounter > 200) break
    }
  }

  const q = questions[0]
  const opcodeName = DNS_OPCODES[opcode] ?? `Opcode${opcode}`
  let info: string
  if (!isResp) {
    info = `${opcodeName} query 0x${id.toString(16).padStart(4, '0')} ${q ? `${q.typeName} ${q.name}` : ''}`.trim()
  } else {
    const shown = answers
      .filter((r) => r.type !== 41)
      .slice(0, 3)
      .map((r) => `${r.typeName} ${r.name}${r.type === 1 || r.type === 28 ? ' ' + r.data : r.type === 5 || r.type === 2 || r.type === 12 ? ' ' + r.data : ''}`)
    const rcodeText = rcode === 0 ? '' : ` ${DNS_RCODES[rcode] ?? 'RCODE' + rcode}`
    info = `${opcodeName} query response 0x${id.toString(16).padStart(4, '0')}${rcodeText} ${q ? `${q.typeName} ${q.name}` : ''}${shown.length ? ' ' + shown.join(' | ') : ''}`.trim()
  }

  return {
    app: 'DNS',
    keyword: 'dns',
    info,
    layers: [layer('域名系统 (DNS)', info, layerFields)],
    fields
  }
}

function showRecord(rec: DnsRecord): boolean {
  return rec.type !== 41
}

/* ==========================================================================
 * DHCP (BOOTP)
 * ========================================================================== */

const DHCP_TYPES: Record<number, string> = {
  1: 'Discover',
  2: 'Offer',
  3: 'Request',
  4: 'Decline',
  5: 'ACK',
  6: 'NAK',
  7: 'Release',
  8: 'Inform',
  9: 'Force-renew',
  10: 'Lease query',
  11: 'Lease unassigned',
  12: 'Lease unknown',
  13: 'Lease active'
}

const DHCP_OPTIONS: Record<number, string> = {
  1: '子网掩码',
  3: '路由器',
  6: 'DNS 服务器',
  12: '主机名',
  15: '域名',
  28: '广播地址',
  42: 'NTP 服务器',
  50: '请求 IP',
  51: '租期',
  53: 'DHCP 消息类型',
  54: '服务器标识',
  55: '参数请求列表',
  57: '最大报文长度',
  58: 'T1 续租',
  59: 'T2 重绑定',
  60: '厂商标识',
  61: '客户端标识',
  66: 'TFTP 服务器名',
  67: '启动文件名',
  82: '中继代理信息'
}

export function parseDhcp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 240) return null
  const op = data[start]
  if (op !== 1 && op !== 2) return null
  const htype = data[start + 1]
  const hlen = Math.min(16, data[start + 2])
  const hops = data[start + 3]
  const xid = readU32(data, start + 4)
  const secs = readU16(data, start + 8)
  const bootpFlags = readU16(data, start + 10)
  const ciaddr = formatIpv4(data, start + 12)
  const yiaddr = formatIpv4(data, start + 16)
  const siaddr = formatIpv4(data, start + 20)
  const giaddr = formatIpv4(data, start + 24)
  const chaddr = formatMac(data, start + 28)
  const hasMagic =
    data[start + 236] === 0x63 && data[start + 237] === 0x82 && data[start + 238] === 0x53 && data[start + 239] === 0x63
  const fields: Record<string, string[]> = {}
  const layerFields = [
    field('消息类型', op === 1 ? 'BOOTREQUEST (请求)' : 'BOOTREPLY (应答)', start, 1),
    field('硬件类型 / 长度', `${htype} / ${hlen}`, start + 1, 2),
    field('事务 ID (xid)', `0x${xid.toString(16).padStart(8, '0')}`, start + 4, 4),
    field('客户端 IP (ciaddr)', ciaddr, start + 12, 4),
    field('分配 IP (yiaddr)', yiaddr, start + 16, 4),
    field('服务器 IP (siaddr)', siaddr, start + 20, 4),
    field('中继 IP (giaddr)', giaddr, start + 24, 4),
    field('客户端 MAC', chaddr, start + 28, 6)
  ]
  addField(fields, 'dhcp.hw.mac_addr', chaddr)
  addField(fields, 'dhcp.ip.your', yiaddr)
  addField(fields, 'dhcp.ip.client', ciaddr)
  if (ciaddr !== '0.0.0.0') addField(fields, 'dhcp.ip.client', ciaddr)
  let msgType = 0
  let msgName = ''
  let hostname = ''
  const extraInfo: string[] = []
  if (hasMagic) {
    let pos = start + 240
    let guard = 0
    while (pos < end && guard < 128) {
      guard += 1
      const code = data[pos]
      if (code === 255) break
      if (code === 0) {
        pos += 1
        continue
      }
      if (pos + 1 >= end) break
      const len = data[pos + 1]
      const vStart = pos + 2
      if (vStart + len > end) break
      const val = data.subarray(vStart, vStart + len)
      if (code === 53 && len >= 1) {
        msgType = val[0]
        msgName = DHCP_TYPES[msgType] ?? `Type ${msgType}`
        layerFields.push(field('DHCP 消息类型', `${msgType} (${msgName})`, vStart, 1))
        addField(fields, 'dhcp.option.dhcp', msgType)
      } else if (code === 50 && len === 4) {
        const ip = formatIpv4(val, 0)
        layerFields.push(field('请求 IP', ip, vStart, 4))
        addField(fields, 'dhcp.option.requested_ip_address', ip)
      } else if (code === 54 && len === 4) {
        const ip = formatIpv4(val, 0)
        layerFields.push(field('服务器标识', ip, vStart, 4))
        addField(fields, 'dhcp.option.dhcp_server_id', ip)
      } else if (code === 51 && len === 4) {
        const secs2 = readU32(val, 0)
        layerFields.push(field('IP 地址租期', `${secs2} 秒`, vStart, 4))
        addField(fields, 'dhcp.option.ip_address_lease_time', secs2)
      } else if (code === 1 && len === 4) {
        layerFields.push(field('子网掩码', formatIpv4(val, 0), vStart, 4))
        addField(fields, 'dhcp.option.subnet_mask', formatIpv4(val, 0))
      } else if (code === 3 && len >= 4) {
        const list: string[] = []
        for (let i = 0; i + 4 <= len; i += 4) list.push(formatIpv4(val, i))
        layerFields.push(field('路由器', list.join(', '), vStart, len))
        for (const ip of list) addField(fields, 'dhcp.option.router', ip)
      } else if (code === 6 && len >= 4) {
        const list: string[] = []
        for (let i = 0; i + 4 <= len; i += 4) list.push(formatIpv4(val, i))
        layerFields.push(field('DNS 服务器', list.join(', '), vStart, len))
        for (const ip of list) addField(fields, 'dhcp.option.domain_name_server', ip)
      } else if (code === 12 && len > 0) {
        hostname = decodeAscii(val)
        layerFields.push(field('主机名', hostname, vStart, len))
        addField(fields, 'dhcp.option.hostname', hostname)
      } else if (code === 15 && len > 0) {
        const dom = decodeAscii(val)
        layerFields.push(field('域名', dom, vStart, len))
        addField(fields, 'dhcp.option.domain_name', dom)
      } else if (code === 55 && len > 0) {
        const names = [...val].map((c) => `${c}${DHCP_OPTIONS[c] ? `(${DHCP_OPTIONS[c]})` : ''}`).join(', ')
        layerFields.push(field('参数请求列表', names, vStart, len))
      } else if (code === 60 && len > 0) {
        extraInfo.push(`vendor="${decodeAscii(val)}"`)
        layerFields.push(field('厂商标识', decodeAscii(val), vStart, len))
      } else if (code === 61 && len > 0) {
        const text = `type=${val[0]} ${bytesToHex(val, 1, len)}`
        layerFields.push(field('客户端标识', text, vStart, len))
      } else if (code === 82) {
        layerFields.push(field('中继代理信息', `${len} 字节`, vStart, len))
      } else {
        const text = len <= 16 ? bytesToHex(val, 0, len) : `${bytesToHex(val, 0, 16)}…`
        layerFields.push(field(DHCP_OPTIONS[code] ?? `选项 ${code}`, text, vStart, len))
      }
      pos = vStart + len
    }
  }
  const opName = op === 1 ? 'BOOTREQUEST' : 'BOOTREPLY'
  const label = msgName ? `DHCP ${msgName}` : `DHCP (${opName})`
  const info = `${label}  xid=0x${xid.toString(16).padStart(8, '0')}${hostname ? `  host=${hostname}` : ''}  ${op === 2 ? `yiaddr ${yiaddr}` : `client ${ciaddr}`}${hasMagic ? `  flags=0x${bootpFlags.toString(16)} hops=${hops}${extraInfo.length ? ' ' + extraInfo.join(' ') : ''}` : ''}`
  return {
    app: 'DHCP',
    keyword: 'dhcp',
    info,
    layers: [layer('动态主机配置协议 (DHCP)', info, layerFields)],
    fields
  }
}

/* ==========================================================================
 * HTTP（单 TCP 段）
 * ========================================================================== */

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH', 'CONNECT', 'TRACE']

export function parseHttp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end <= start) return null
  const maxScan = Math.min(end - start, 8192)
  const text = decodeLatin1(data, start, start + maxScan)
  const isResponse = /^HTTP\/\d\.\d\s+\d{3}/.test(text)
  const firstLineEnd = text.search(/\r?\n/)
  const firstLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text
  if (!isResponse) {
    const sp1 = firstLine.indexOf(' ')
    const method = sp1 > 0 ? firstLine.slice(0, sp1) : ''
    if (!HTTP_METHODS.includes(method)) return null
    if (firstLine !== text && !/\sHTTP\/\d\.\d$/.test(firstLine)) return null
  }
  const lines = text.split(/\r?\n/)
  const fields: Record<string, string[]> = {}
  const layerFields = []
  let info = ''
  let headerEnd = text.length
  const headerLineCount = Math.min(lines.length, 64)
  const headerPairs: [string, string][] = []
  let startIdx = 1
  // 头部结束位置：空行
  for (let i = 1; i < headerLineCount; i += 1) {
    if (lines[i] === '') {
      startIdx = i + 1
      break
    }
    const idx = lines[i].indexOf(':')
    if (idx > 0) headerPairs.push([lines[i].slice(0, idx).trim(), lines[i].slice(idx + 1).trim()])
  }
  // 计算正文起点（字节位置）
  let bodyOffset = start + maxScan
  const sep = text.indexOf('\r\n\r\n')
  const sep2 = text.indexOf('\n\n')
  let sepLen = 0
  if (sep >= 0 && (sep2 < 0 || sep <= sep2)) {
    bodyOffset = start + sep + 4
    sepLen = 4
  } else if (sep2 >= 0) {
    bodyOffset = start + sep2 + 2
    sepLen = 2
  }
  headerEnd = bodyOffset - start - sepLen
  void headerEnd
  const bodyLen = Math.max(0, end - bodyOffset)
  const bodyPreview = bodyLen > 0 ? decodeAscii(data.subarray(bodyOffset, bodyOffset + Math.min(bodyLen, 64))) : ''
  const headerMap: Record<string, string> = {}
  for (const [k, v] of headerPairs) headerMap[k.toLowerCase()] = v

  if (isResponse) {
    const m = /^HTTP\/(\d\.\d)\s+(\d{3})\s*(.*)$/.exec(firstLine)
    const version = m ? m[1] : ''
    const code = m ? Number(m[2]) : 0
    const reason = m ? m[3].trim() : ''
    layerFields.push(field('响应状态行', firstLine, start, firstLine.length))
    addField(fields, 'http.response.version', version)
    addField(fields, 'http.response.code', code)
    addField(fields, 'http.response.phrase', reason)
    const ctype = headerMap['content-type'] ?? ''
    const clen = headerMap['content-length']
    info = `HTTP/${version} ${code} ${reason}  ${ctype}${clen !== undefined ? `  Content-Length=${clen}` : ''}${bodyLen ? `  body=${bodyLen}B` : ''}`.trim()
  } else {
    const sp1 = firstLine.indexOf(' ')
    const sp2 = firstLine.lastIndexOf(' ')
    const method = firstLine.slice(0, sp1)
    const uri = sp1 >= 0 ? firstLine.slice(sp1 + 1, sp2 > sp1 ? sp2 : undefined) : ''
    const version = sp2 > sp1 ? firstLine.slice(sp2 + 1).replace(/^HTTP\//, '') : ''
    layerFields.push(field('请求行', firstLine, start, firstLine.length))
    addField(fields, 'http.request.method', method)
    addField(fields, 'http.request.uri', uri)
    addField(fields, 'http.request.version', version)
    const host = headerMap['host'] ?? ''
    const clen = headerMap['content-length']
    info = `${method} ${uri} HTTP/${version}  Host=${host}${clen !== undefined ? `  Content-Length=${clen}` : ''}${bodyLen ? `  body=${bodyLen}B` : ''}`.trim()
  }
  for (const [k, v] of headerPairs) {
    layerFields.push(field(k, v))
    addField(fields, `http.${k.toLowerCase().replace(/[^a-z0-9_.-]/g, '_')}`, v.toLowerCase())
  }
  if (headerMap['host']) addField(fields, 'http.host', headerMap['host'].toLowerCase())
  if (headerMap['content-type']) addField(fields, 'http.content_type', headerMap['content-type'].toLowerCase())
  if (headerMap['content-length'] !== undefined) addField(fields, 'http.content_length', headerMap['content-length'])
  addField(fields, 'http.request.full_uri', isResponse ? '' : `${headerMap['host'] ?? ''}${firstLine.split(' ')[1] ?? ''}`)
  if (bodyLen > 0) {
    layerFields.push(field('正文', `${bodyLen} 字节${bodyPreview ? `：${bodyPreview.replace(/\s+/g, ' ').slice(0, 60)}` : ''}`, bodyOffset, Math.min(bodyLen, 64)))
  } else {
    layerFields.push(field('正文', '0 字节（仅解析当前 TCP 段）'))
  }
  const label = isResponse ? 'HTTP 响应' : 'HTTP 请求'
  return {
    app: 'HTTP',
    keyword: 'http',
    info,
    layers: [layer(`${label} (HTTP)`, info, layerFields)],
    fields
  }
}

/* ==========================================================================
 * TLS（记录层 + 握手类型 / 版本 / SNI，单 TCP 段）
 * ========================================================================== */

const TLS_CONTENT_TYPES: Record<number, string> = {
  20: 'ChangeCipherSpec',
  21: 'Alert',
  22: 'Handshake',
  23: 'Application Data',
  24: 'Heartbeat'
}

const TLS_HANDSHAKE_TYPES: Record<number, string> = {
  0: 'HelloRequest',
  1: 'ClientHello',
  2: 'ServerHello',
  3: 'HelloVerifyRequest',
  4: 'NewSessionTicket',
  5: 'EndOfEarlyData',
  8: 'EncryptedExtensions',
  11: 'Certificate',
  12: 'ServerKeyExchange',
  13: 'CertificateRequest',
  14: 'ServerHelloDone',
  15: 'CertificateVerify',
  16: 'ClientKeyExchange',
  20: 'Finished',
  22: 'CertificateStatus',
  24: 'KeyUpdate'
}

const TLS_VERSIONS: Record<number, string> = {
  0x0300: 'SSL 3.0',
  0x0301: 'TLS 1.0',
  0x0302: 'TLS 1.1',
  0x0303: 'TLS 1.2',
  0x0304: 'TLS 1.3'
}

const TLS_ALERTS: Record<number, string> = {
  0: 'close_notify',
  10: 'unexpected_message',
  20: 'bad_record_mac',
  22: 'record_overflow',
  40: 'handshake_failure',
  42: 'bad_certificate',
  47: 'illegal_parameter',
  50: 'decode_error',
  70: 'protocol_version',
  71: 'insufficient_security',
  80: 'internal_error',
  90: 'user_canceled',
  100: 'no_renegotiation',
  112: 'unrecognized_name'
}

const TLS_CIPHERS: Record<number, string> = {
  0x1301: 'TLS_AES_128_GCM_SHA256',
  0x1302: 'TLS_AES_256_GCM_SHA384',
  0x1303: 'TLS_CHACHA20_POLY1305_SHA256',
  0xc02b: 'ECDHE_ECDSA_AES_128_GCM_SHA256',
  0xc02c: 'ECDHE_ECDSA_AES_256_GCM_SHA384',
  0xc02f: 'ECDHE_RSA_AES_128_GCM_SHA256',
  0xc030: 'ECDHE_RSA_AES_256_GCM_SHA384',
  0xcca8: 'ECDHE_RSA_CHACHA20_POLY1305',
  0xcca9: 'ECDHE_ECDSA_CHACHA20_POLY1305',
  0x009c: 'RSA_AES_128_GCM_SHA256',
  0x009d: 'RSA_AES_256_GCM_SHA384',
  0x002f: 'AES128_SHA',
  0x0035: 'AES256_SHA'
}

function tlsVersion(value: number): string {
  return TLS_VERSIONS[value] ?? `0x${value.toString(16).padStart(4, '0')}`
}

export function parseTls(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 5) return null
  const type = data[start]
  const version = readU16(data, start + 1)
  const recLen = readU16(data, start + 3)
  if (!TLS_CONTENT_TYPES[type]) return null
  if ((version & 0xff00) !== 0x0300 || (version & 0xff) > 0x04) return null
  if (recLen > 18432 || recLen === 0) return null
  const recEnd = Math.min(end, start + 5 + recLen)
  const fields: Record<string, string[]> = {}
  const layerFields = [
    field('内容类型', `${type} (${TLS_CONTENT_TYPES[type]})`, start, 1),
    field('记录版本', tlsVersion(version), start + 1, 2),
    field('记录长度', `${recLen} 字节`, start + 3, 2)
  ]
  addField(fields, 'tls.record.content_type', type)
  addField(fields, 'tls.record.version', tlsVersion(version))
  addField(fields, 'tls.record.length', recLen)
  const parts: string[] = []
  let info = `${TLS_CONTENT_TYPES[type]} ${tlsVersion(version)} (${recLen} 字节)`
  let layerName = `传输层安全 (TLS) ${TLS_CONTENT_TYPES[type]}`

  if (type === 22 && recEnd - (start + 5) >= 4) {
    let p = start + 5
    let hsType = data[p]
    let hsLen = (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3]
    p += 4
    const hsName = TLS_HANDSHAKE_TYPES[hsType] ?? `Handshake ${hsType}`
    layerFields.push(field('握手类型', `${hsType} (${hsName})`, p - 4, 1))
    layerFields.push(field('握手长度', hsLen, p - 3, 3))
    addField(fields, 'tls.handshake.type', hsType)
    parts.push(hsName)
    if (hsType === 1 && p + 38 <= recEnd) {
      // ClientHello
      const clientVersion = readU16(data, p)
      layerFields.push(field('客户端版本', tlsVersion(clientVersion), p, 2))
      addField(fields, 'tls.handshake.version', tlsVersion(clientVersion))
      const random = bytesToHex(data, p + 2, p + 34)
      layerFields.push(field('随机数', random, p + 2, 32))
      let q = p + 34
      const sidLen = data[q]
      q += 1 + sidLen
      if (q + 2 > recEnd) return finishTls()
      const csLen = readU16(data, q)
      q += 2
      const suites: string[] = []
      for (let i = 0; i + 2 <= csLen && q + 2 <= recEnd && i < 64; i += 2) {
        const cs = readU16(data, q)
        suites.push(TLS_CIPHERS[cs] ?? `0x${cs.toString(16).padStart(4, '0')}`)
        q += 2
      }
      q += Math.max(0, csLen - Math.min(csLen, suites.length * 2))
      if (q < recEnd) {
        const compLen = data[q]
        q += 1 + compLen
      }
      layerFields.push(field('密码套件', `${suites.length} 个：${suites.slice(0, 8).join(', ')}${suites.length > 8 ? ' …' : ''}`, p + 34, Math.min(csLen, 128)))
      const sniList: string[] = []
      let sniRange: { offset: number; length: number } | null = null
      let alpn = ''
      let supportedVersions = ''
      if (q + 2 <= recEnd) {
        const extTotal = readU16(data, q)
        q += 2
        const extEnd = Math.min(recEnd, q + extTotal)
        let guard = 0
        while (q + 4 <= extEnd && guard < 32) {
          guard += 1
          const extType = readU16(data, q)
          const extLen = readU16(data, q + 2)
          const eStart = q + 4
          const eEnd = Math.min(extEnd, eStart + extLen)
          if (extType === 0 && eStart + 5 <= eEnd) {
            // server_name
            const listLen = readU16(data, eStart)
            let r = eStart + 2
            const limit = Math.min(eEnd, eStart + 2 + listLen)
            while (r + 3 <= limit) {
              const nameType = data[r]
              const nameLen = readU16(data, r + 1)
              r += 3
              if (r + nameLen > limit) break
              const name = decodeLatin1(data, r, r + nameLen)
              if (nameType === 0) {
                sniList.push(name)
                if (!sniRange) sniRange = { offset: r, length: nameLen }
              }
              r += nameLen
            }
          } else if (extType === 16 && eStart + 2 <= eEnd) {
            const listLen = readU16(data, eStart)
            let r = eStart + 2
            const limit = Math.min(eEnd, r + listLen)
            const names: string[] = []
            while (r < limit) {
              const l = data[r]
              r += 1
              if (r + l > limit) break
              names.push(decodeLatin1(data, r, r + l))
              r += l
            }
            alpn = names.join(',')
          } else if (extType === 43 && eStart + 1 <= eEnd) {
            const l = data[eStart]
            const vers: string[] = []
            for (let i = 0; i + 2 <= l && eStart + 1 + i + 2 <= eEnd; i += 2) {
              vers.push(tlsVersion(readU16(data, eStart + 1 + i)))
            }
            supportedVersions = vers.join(', ')
          }
          q = eStart + extLen
        }
      }
      if (sniList.length) {
        for (const sni of sniList) addField(fields, 'tls.handshake.extensions_server_name', sni.toLowerCase())
        layerFields.push(field('SNI (server_name)', sniList.join(', '), sniRange?.offset, sniRange?.length))
      }
      if (alpn) {
        layerFields.push(field('ALPN', alpn))
        addField(fields, 'tls.handshake.extensions_alpn_str', alpn)
      }
      if (supportedVersions) layerFields.push(field('支持的版本', supportedVersions))
      parts.push(`SNI=${sniList[0] ?? '（无）'}`)
      if (supportedVersions) parts.push(`versions=${supportedVersions}`)
      parts.push(tlsVersion(clientVersion))
    } else if (hsType === 2 && p + 38 <= recEnd) {
      const serverVersion = readU16(data, p)
      const random = bytesToHex(data, p + 2, p + 34)
      let q = p + 34
      const sidLen = data[q]
      q += 1 + sidLen
      if (q + 2 <= recEnd) {
        const cs = readU16(data, q)
        const csName = TLS_CIPHERS[cs] ?? `0x${cs.toString(16).padStart(4, '0')}`
        layerFields.push(field('服务器版本', tlsVersion(serverVersion), p, 2))
        layerFields.push(field('随机数', random, p + 2, 32))
        layerFields.push(field('选择的密码套件', `${csName} (0x${cs.toString(16).padStart(4, '0')})`, q, 2))
        addField(fields, 'tls.handshake.ciphersuite', csName)
        addField(fields, 'tls.handshake.version', tlsVersion(serverVersion))
        parts.push(csName, tlsVersion(serverVersion))
      }
    } else if (hsType === 11 && p + 3 <= recEnd) {
      const certsLen = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2]
      layerFields.push(field('证书列表长度', certsLen, p, 3))
      parts.push(`${certsLen} 字节证书`)
    } else if (hsType === 14) {
      parts.push('ServerHello 结束')
    } else if (hsType === 20) {
      parts.push('握手完成')
    }
    info = `${parts.join(' · ')} · TLS 记录 ${tlsVersion(version)} (${recLen} 字节)`
    layerName = `TLS 握手 (${hsName})`
  } else if (type === 21 && recEnd - (start + 5) >= 2) {
    const level = data[start + 5]
    const desc = data[start + 6]
    layerFields.push(field('告警级别', level === 1 ? 'warning' : level === 2 ? 'fatal' : String(level), start + 5, 1))
    layerFields.push(field('告警描述', `${desc} (${TLS_ALERTS[desc] ?? 'unknown'})`, start + 6, 1))
    addField(fields, 'tls.alert_message.level', level)
    addField(fields, 'tls.alert_message.desc', desc)
    info = `Alert ${level === 2 ? 'fatal' : 'warning'}: ${TLS_ALERTS[desc] ?? desc}`
    layerName = 'TLS 告警 (Alert)'
  } else if (type === 23) {
    info = `Application Data ${tlsVersion(version)} (${recLen} 字节)`
  }
  return finishTls()

  function finishTls(): AppParseResult {
    return {
      app: 'TLS',
      keyword: 'tls',
      info,
      layers: [layer(layerName, info, layerFields)],
      fields,
      protocols: ['tls', 'ssl']
    }
  }
}

/* ==========================================================================
 * BGP（摘要） / OSPF（摘要） / 其他 L3/L4 协议摘要
 * ========================================================================== */

export function parseBgp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 19) return null
  for (let i = 0; i < 16; i += 1) {
    if (data[start + i] !== 0xff) return null
  }
  const len = readU16(data, start + 16)
  const type = data[start + 18]
  if (len < 19 || len > 4096) return null
  const names: Record<number, string> = { 1: 'OPEN', 2: 'UPDATE', 3: 'NOTIFICATION', 4: 'KEEPALIVE', 5: 'ROUTE-REFRESH' }
  const name = names[type] ?? `Type ${type}`
  const fields: Record<string, string[]> = {}
  addField(fields, 'bgp.type', type)
  addField(fields, 'bgp.len', len)
  const layerFields = [
    field('标记', '16 字节全 0xFF', start, 16),
    field('长度', len, start + 16, 2),
    field('类型', `${type} (${name})`, start + 18, 1)
  ]
  const info = `BGP ${name} (长度 ${len} 字节)`
  return { app: 'BGP', keyword: 'bgp', info, layers: [layer('边界网关协议 (BGP)', info, layerFields)], fields }
}

const OSPF_TYPES: Record<number, string> = {
  1: 'Hello',
  2: 'Database Description',
  3: 'Link State Request',
  4: 'Link State Update',
  5: 'Link State Ack'
}

export function parseOspf(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 24) return null
  const version = data[start]
  const type = data[start + 1]
  const len = readU16(data, start + 2)
  const routerId = formatIpv4(data, start + 4)
  const areaId = formatIpv4(data, start + 8)
  if (version !== 2 && version !== 3) return null
  const typeName = OSPF_TYPES[type] ?? `Type ${type}`
  const fields: Record<string, string[]> = {}
  addField(fields, 'ospf.version', version)
  addField(fields, 'ospf.msg', type)
  addField(fields, 'ospf.adv_router', routerId)
  addField(fields, 'ospf.area_id', areaId)
  const layerFields = [
    field('版本', version, start, 1),
    field('类型', `${type} (${typeName})`, start + 1, 1),
    field('长度', len, start + 2, 2),
    field('Router ID', routerId, start +4, 4),
    field('Area ID', areaId, start + 8, 4),
    field('校验和', `0x${readU16(data, start + 12).toString(16).padStart(4, '0')}`, start + 12, 2),
    field('认证类型', readU16(data, start + 14), start + 14, 2)
  ]
  const info = `OSPF${version === 3 ? 'v3' : ''} ${typeName}  Router=${routerId}  Area=${areaId}`
  return { app: 'OSPF', keyword: 'ospf', info, layers: [layer(`开放最短路径优先 (OSPF${version === 3 ? 'v3' : 'v2'})`, info, layerFields)], fields }
}

export function parseGre(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 4) return null
  const flags = readU16(data, start)
  const proto = readU16(data, start + 2)
  const protoName = proto === 0x0800 ? 'IPv4' : proto === 0x86dd ? 'IPv6' : proto === 0x6558 ? 'Transparent Ethernet Bridging' : `0x${proto.toString(16).padStart(4, '0')}`
  const fields: Record<string, string[]> = {}
  addField(fields, 'gre.flags', flags)
  addField(fields, 'gre.proto', `0x${proto.toString(16).padStart(4, '0')}`)
  const layerFields = [field('标志 / 版本', `0x${flags.toString(16).padStart(4, '0')}`, start, 2), field('协议类型', protoName, start + 2, 2)]
  const info = `GRE (${protoName})  flags=0x${flags.toString(16).padStart(4, '0')}`
  return { app: 'GRE', keyword: 'gre', info, layers: [layer('通用路由封装 (GRE)', info, layerFields)], fields }
}

export function parseEsp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 8) return null
  const spi = readU32(data, start)
  const seq = readU32(data, start + 4)
  const fields: Record<string, string[]> = {}
  addField(fields, 'esp.spi', `0x${spi.toString(16)}`)
  addField(fields, 'esp.sequence', seq)
  const layerFields = [field('SPI', `0x${spi.toString(16).padStart(8, '0')}`, start, 4), field('序列号', seq, start + 4, 4)]
  const info = `ESP spi=0x${spi.toString(16).padStart(8, '0')} seq=${seq}`
  return { app: 'ESP', keyword: 'esp', info, layers: [layer('封装安全载荷 (ESP)', info, layerFields)], fields }
}

export function parseAh(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 12) return null
  const next = data[start]
  const len = data[start + 1]
  const spi = readU32(data, start + 4)
  const seq = readU32(data, start + 8)
  const nextName: Record<number, string> = { 6: 'TCP', 17: 'UDP', 1: 'ICMP', 50: 'ESP', 58: 'ICMPv6' }
  const fields: Record<string, string[]> = {}
  addField(fields, 'ah.spi', `0x${spi.toString(16)}`)
  addField(fields, 'ah.seq', seq)
  const layerFields = [
    field('下一首部', `${nextName[next] ?? next} (${next})`, start, 1),
    field('载荷长度', `${(len + 2) * 4} 字节`, start + 1, 1),
    field('SPI', `0x${spi.toString(16).padStart(8, '0')}`, start + 4, 4),
    field('序列号', seq, start + 8, 4)
  ]
  const info = `AH next=${nextName[next] ?? next} spi=0x${spi.toString(16).padStart(8, '0')} seq=${seq}`
  return { app: 'AH', keyword: 'ah', info, layers: [layer('认证头 (AH)', info, layerFields)], fields }
}

export function parseVrrp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 8) return null
  const ver = data[start] >> 4
  const type = data[start] & 0x0f
  const vrid = data[start + 1]
  const prio = data[start + 2]
  const count = data[start + 3]
  const interval = data[start + 4]
  const fields: Record<string, string[]> = {}
  addField(fields, 'vrrp.version', ver)
  addField(fields, 'vrrp.vrid', vrid)
  addField(fields, 'vrrp.prio', prio)
  const addrs: string[] = []
  for (let i = 0; i < Math.min(count, 8) && start + 8 + i * 4 + 4 <= end; i += 1) addrs.push(formatIpv4(data, start + 8 + i * 4))
  const layerFields = [
    field('版本 / 类型', `${ver} / ${type === 1 ? 'Advertisement' : type}`, start, 1),
    field('VRID', vrid, start + 1, 1),
    field('优先级', prio, start + 2, 1),
    field('IP 地址数量', count, start + 3, 1),
    field('通告间隔', `${interval} 秒`, start + 4, 1),
    field('虚拟 IP', addrs.join(', ') || '—')
  ]
  for (const a of addrs) addField(fields, 'vrrp.ip', a)
  const info = `VRRP Advertisement  vrid=${vrid}  priority=${prio}  addrs=${addrs.join(', ') || count}`
  return { app: 'VRRP', keyword: 'vrrp', info, layers: [layer('虚拟路由冗余协议 (VRRP)', info, layerFields)], fields }
}

export function parseIgmp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 8) return null
  const type = data[start]
  const names: Record<number, string> = { 0x11: 'Membership Query', 0x12: 'Membership Report v1', 0x16: 'Membership Report v2', 0x17: 'Leave Group', 0x22: 'Membership Report v3' }
  const name = names[type] ?? `Type 0x${type.toString(16)}`
  const maxResp = data[start + 1]
  const group = formatIpv4(data, start + 4)
  const fields: Record<string, string[]> = {}
  addField(fields, 'igmp.type', type)
  addField(fields, 'igmp.membership_group', group)
  const layerFields = [
    field('类型', `${name} (0x${type.toString(16)})`, start, 1),
    field('最大响应时间', `${maxResp} × 0.1 秒`, start + 1, 1),
    field('组地址', group, start + 4, 4)
  ]
  const info = `IGMP ${name}  group=${group}`
  return { app: 'IGMP', keyword: 'igmp', info, layers: [layer('互联网组管理协议 (IGMP)', info, layerFields)], fields }
}

export function parseSctp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 12) return null
  const sport = readU16(data, start)
  const dport = readU16(data, start + 2)
  const vtag = readU32(data, start + 4)
  const chunks: string[] = []
  let p = start + 12
  let guard = 0
  while (p + 4 <= end && guard < 8) {
    guard += 1
    const t = data[p]
    const len = readU16(data, p + 2)
    const names: Record<number, string> = { 0: 'DATA', 1: 'INIT', 2: 'INIT_ACK', 3: 'SACK', 4: 'HEARTBEAT', 5: 'HEARTBEAT_ACK', 6: 'ABORT', 7: 'SHUTDOWN', 8: 'SHUTDOWN_ACK', 9: 'ERROR', 10: 'COOKIE_ECHO', 11: 'COOKIE_ACK' }
    chunks.push(names[t] ?? `CHUNK${t}`)
    if (len < 4) break
    p += (len + 3) & ~3
  }
  const fields: Record<string, string[]> = {}
  addField(fields, 'sctp.srcport', sport)
  addField(fields, 'sctp.dstport', dport)
  const layerFields = [
    field('源端口', sport, start, 2),
    field('目的端口', dport, start + 2, 2),
    field('验证标签 (vtag)', `0x${vtag.toString(16).padStart(8, '0')}`, start + 4, 4),
    field('数据块 (chunks)', chunks.join(', ') || '—')
  ]
  const info = `SCTP ${sport} → ${dport}  ${chunks.join(', ')}  vtag=0x${vtag.toString(16).padStart(8, '0')}`
  return { app: 'SCTP', keyword: 'sctp', info, layers: [layer('流控制传输协议 (SCTP)', info, layerFields)], fields }
}

/* ==========================================================================
 * 其他应用层摘要（NTP / TFTP / SNMP / RADIUS）
 * ========================================================================== */

export function parseNtp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 12) return null
  const b0 = data[start]
  const mode = b0 & 0x07
  const version = (b0 >> 3) & 0x07
  const leap = (b0 >> 6) & 0x03
  const stratum = data[start + 1]
  const modes: Record<number, string> = { 1: 'symmetric active', 2: 'symmetric passive', 3: 'client', 4: 'server', 5: 'broadcast', 6: 'control', 7: 'private' }
  const fields: Record<string, string[]> = {}
  addField(fields, 'ntp.flags.mode', mode)
  addField(fields, 'ntp.flags.version', version)
  addField(fields, 'ntp.stratum', stratum)
  const layerFields = [
    field('闰秒指示 / 版本 / 模式', `LI=${leap} VN=${version} Mode=${mode} (${modes[mode] ?? 'reserved'})`, start, 1),
    field('层级 (Stratum)', stratum, start + 1, 1),
    field('轮询间隔', data[start + 2], start + 2, 1),
    field('精度', data[start + 3], start + 3, 1)
  ]
  const info = `NTP ${version === 4 ? 'v4' : `v${version}`} ${modes[mode] ?? 'mode ' + mode}  stratum=${stratum}`
  return { app: 'NTP', keyword: 'ntp', info, layers: [layer('网络时间协议 (NTP)', info, layerFields)], fields }
}

export function parseTftp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 4) return null
  const op = readU16(data, start)
  const names: Record<number, string> = { 1: 'RRQ', 2: 'WRQ', 3: 'DATA', 4: 'ACK', 5: 'ERROR', 6: 'OACK' }
  const name = names[op]
  if (!name) return null
  let extra = ''
  if ((op === 1 || op === 2) && end - start > 4) {
    const raw = decodeLatin1(data, start + 4, Math.min(end, start + 4 + 96))
    extra = raw.split('\u0000').filter(Boolean).slice(0, 2).join(' ')
  } else if (op === 3) {
    extra = `block=${readU16(data, start + 2)} len=${end - start - 4}`
  } else if (op === 4) {
    extra = `block=${readU16(data, start + 2)}`
  } else if (op === 5) {
    extra = `code=${readU16(data, start + 2)}`
  }
  const fields: Record<string, string[]> = {}
  addField(fields, 'tftp.opcode', op)
  const info = `TFTP ${name}${extra ? ' ' + extra : ''}`
  return { app: 'TFTP', keyword: 'tftp', info, layers: [layer('简单文件传输协议 (TFTP)', info, [field('操作码', `${op} (${name})`, start, 2), field('内容', extra || '—')])], fields }
}

function readBerLength(data: Uint8Array, pos: number, end: number): { len: number; next: number } | null {
  if (pos >= end) return null
  const b = data[pos]
  if (b < 0x80) return { len: b, next: pos + 1 }
  const count = b & 0x7f
  if (count === 0 || count > 4 || pos + 1 + count > end) return null
  let len = 0
  for (let i = 0; i < count; i += 1) len = (len << 8) | data[pos + 1 + i]
  return { len, next: pos + 1 + count }
}

export function parseSnmp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 8 || data[start] !== 0x30) return null
  const seqLen = readBerLength(data, start + 1, end)
  if (!seqLen) return null
  let p = seqLen.next
  // version
  if (p + 2 > end || data[p] !== 0x02) return null
  const vLen = data[p + 1]
  if (p + 2 + vLen > end) return null
  const version = data[p + 2]
  p += 2 + vLen
  // community
  if (p + 2 > end || data[p] !== 0x04) return null
  const cLen = data[p + 1]
  if (p + 2 + cLen > end) return null
  const community = decodeLatin1(data, p + 2, p + 2 + cLen)
  p += 2 + cLen
  if (p >= end) return null
  const pduTag = data[p]
  const pduNames: Record<number, string> = {
    0xa0: 'GetRequest',
    0xa1: 'GetNextRequest',
    0xa2: 'GetResponse',
    0xa3: 'SetRequest',
    0xa5: 'GetBulkRequest',
    0xa6: 'InformRequest',
    0xa7: 'TrapV2',
    0xa8: 'Report'
  }
  const pdu = pduNames[pduTag]
  if (!pdu) return null
  const versionName = version === 0 ? 'SNMPv1' : version === 1 ? 'SNMPv2c' : version === 3 ? 'SNMPv3' : `v${version}`
  const fields: Record<string, string[]> = {}
  addField(fields, 'snmp.version', versionName.toLowerCase())
  addField(fields, 'snmp.community', community)
  const layerFields = [
    field('版本', versionName, start, 1),
    field('团体名 (community)', community),
    field('PDU 类型', `${pdu} (0x${pduTag.toString(16)})`, p, 1)
  ]
  const info = `${versionName} ${pdu}  community=${community}`
  return { app: 'SNMP', keyword: 'snmp', info, layers: [layer('简单网络管理协议 (SNMP)', info, layerFields)], fields }
}

export function parseRadius(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 20) return null
  const code = data[start]
  const names: Record<number, string> = {
    1: 'Access-Request',
    2: 'Access-Accept',
    3: 'Access-Reject',
    4: 'Accounting-Request',
    5: 'Accounting-Response',
    11: 'Access-Challenge',
    12: 'Status-Server',
    13: 'Disconnect-Request',
    40: 'Disconnect-ACK',
    41: 'Disconnect-NAK'
  }
  const name = names[code]
  if (!name) return null
  const id = data[start + 1]
  const len = readU16(data, start + 2)
  if (len < 20 || start + len > end + 4) return null
  const fields: Record<string, string[]> = {}
  addField(fields, 'radius.code', code)
  const layerFields = [
    field('Code', `${code} (${name})`, start, 1),
    field('Identifier', id, start + 1, 1),
    field('Length', len, start + 2, 2)
  ]
  // 属性
  let p = start + 20
  const attrEnd = Math.min(end, start + len)
  let guard = 0
  while (p + 2 <= attrEnd && guard < 32) {
    guard += 1
    const type = data[p]
    const alen = data[p + 1]
    if (alen < 2 || p + alen > attrEnd) break
    const vStart = p + 2
    if (type === 1) {
      // User-Name
      const user = decodeLatin1(data, vStart, p + alen)
      addField(fields, 'radius.username', user)
      layerFields.push(field('User-Name', user, vStart, alen - 2))
    } else if (type === 4) {
      const ip = formatIpv4(data, vStart)
      addField(fields, 'radius.nas_ip_address', ip)
      layerFields.push(field('NAS-IP-Address', ip, vStart, 4))
    } else if (type === 5) {
      layerFields.push(field('NAS-Port', readU32(data, vStart), vStart, 4))
    } else if (type === 40) {
      layerFields.push(field('Acct-Status-Type', readU32(data, vStart), vStart, 4))
    } else if (type === 8) {
      const ip = formatIpv4(data, vStart)
      addField(fields, 'radius.framed_ip_address', ip)
      layerFields.push(field('Framed-IP-Address', ip, vStart, 4))
    } else {
      layerFields.push(field(`属性 ${type}`, bytesToHex(data, vStart, p + alen), vStart, alen - 2))
    }
    p += alen
  }
  const info = `RADIUS ${name}  id=${id}  length=${len}`
  return { app: 'RADIUS', keyword: 'radius', info, layers: [layer('RADIUS', info, layerFields)], fields }
}

/* ==========================================================================
 * 生成树 BPDU（STP / RSTP / MSTP / PVST+）
 * ========================================================================== */

export function parseStpBpdu(
  data: Uint8Array,
  start: number,
  end: number,
  opts: { pvst?: boolean; vlanId?: number } = {}
): AppParseResult {
  const protocolId = readU16(data, start)
  const version = readU8(data, start + 2)
  const type = readU8(data, start + 3)
  const flags = readU8(data, start + 4)
  const versionName = version === 0 ? 'STP (802.1D)' : version === 1 ? 'PVST' : version === 2 ? 'RSTP (802.1w)' : version === 3 ? 'MSTP (802.1s)' : `Version ${version}`
  const typeName = type === 0x00 ? 'Config BPDU' : type === 0x80 ? 'TCN BPDU' : type === 0x02 ? 'Config BPDU' : `Type 0x${type.toString(16)}`
  const flagNames: string[] = []
  if (flags & 0x01) flagNames.push('Topology Change')
  if (type === 0x80) {
    if (flags & 0x80) flagNames.push('Topology Change Ack')
  } else if (version >= 2 || type === 0x02) {
    if (flags & 0x02) flagNames.push('Proposal')
    const role = (flags >> 2) & 0x03
    flagNames.push(`Role=${['Unknown', 'Alternate/Backup', 'Root', 'Designated'][role]}`)
    if (flags & 0x10) flagNames.push('Learning')
    if (flags & 0x20) flagNames.push('Forwarding')
    if (flags & 0x40) flagNames.push('Agreement')
    if (flags & 0x80) flagNames.push('Topology Change Ack')
  }
  const rootPrio = readU16(data, start + 5)
  const rootId = `${((rootPrio >> 12) & 0x0f) * 4096}.${rootPrio & 0x0fff}:${formatMac(data, start + 7)}`
  const rootPathCost = readU32(data, start + 13)
  const bridgePrio = readU16(data, start + 17)
  const bridgeId = `${((bridgePrio >> 12) & 0x0f) * 4096}.${bridgePrio & 0x0fff}:${formatMac(data, start + 19)}`
  const portId = readU16(data, start + 25)
  const msgAge = readU16(data, start + 27)
  const maxAge = readU16(data, start + 29)
  const helloTime = readU16(data, start + 31)
  const forwardDelay = readU16(data, start + 33)
  const remainingHops = readU8(data, start + 35)
  const fields: Record<string, string[]> = {}
  addField(fields, 'stp.protocol_id', `0x${protocolId.toString(16).padStart(4, '0')}`)
  addField(fields, 'stp.version', versionName.toLowerCase())
  addField(fields, 'stp.type', type)
  addField(fields, 'stp.flags', flags)
  addField(fields, 'stp.root_id', rootId.toLowerCase())
  addField(fields, 'stp.bridge_id', bridgeId.toLowerCase())
  addField(fields, 'stp.root_path_cost', rootPathCost)
  addField(fields, 'stp.port_id', `0x${portId.toString(16).padStart(4, '0')}`)
  if (opts.vlanId !== undefined) addField(fields, 'vlan.id', opts.vlanId)

  const layerFields = [
    field('协议 ID', `0x${protocolId.toString(16).padStart(4, '0')}`, start, 2),
    field('协议版本', `${version} (${versionName})`, start + 2, 1),
    field('BPDU 类型', `${typeName}`, start + 3, 1),
    field('标志', `0x${flags.toString(16).padStart(2, '0')}${flagNames.length ? ` (${flagNames.join(', ')})` : ''}`, start + 4, 1),
    field('根桥 ID (Root ID)', rootId, start + 5, 8),
    field('根路径开销 (Root Path Cost)', rootPathCost, start + 13, 4),
    field('桥 ID (Bridge ID)', bridgeId, start + 17, 8),
    field('端口 ID (Port ID)', `0x${portId.toString(16).padStart(4, '0')}`, start + 25, 2),
    field('消息老化 (Message Age)', `${(msgAge / 256).toFixed(2)} 秒`, start + 27, 2),
    field('最大老化 (Max Age)', `${(maxAge / 256).toFixed(2)} 秒`, start + 29, 2),
    field('Hello 时间', `${(helloTime / 256).toFixed(2)} 秒`, start + 31, 2),
    field('转发延迟 (Forward Delay)', `${(forwardDelay / 256).toFixed(2)} 秒`, start + 33, 2)
  ]
  let region = ''
  if (version >= 2 && end - start >= 36) {
    layerFields.push(field('剩余跳数 (Remaining Hops)', remainingHops, start + 35, 1))
  }
  if (version === 3 && end - start >= 88) {
    const nameBytes = data.subarray(start + 40, start + 72)
    const regionName = decodeLatin1(nameBytes, 0, 32).replace(/\u0000+$/g, '').trim()
    const revision = readU16(data, start + 72)
    region = regionName
    layerFields.push(field('MST 区域名称', regionName || '—', start + 40, 32))
    layerFields.push(field('MST 修订号', revision, start + 72, 2))
    layerFields.push(field('MST 配置摘要', bytesToHex(data, start + 74, start + 90).slice(0, 32) + '…', start + 74, 16))
    if (regionName) addField(fields, 'stp.mstp_name', regionName)
  }
  const vlanText = opts.vlanId !== undefined ? `VLAN ${opts.vlanId}` : ''
  const prefix = opts.pvst ? 'PVST+' : versionName.split(' ')[0]
  const info = `${prefix} ${typeName}${vlanText ? ` (${vlanText})` : ''}  Root=${rootId}  Cost=${rootPathCost}  Bridge=${bridgeId}  Port=0x${portId.toString(16).padStart(4, '0')}${type !== 0x80 ? `  Age=${(msgAge / 256).toFixed(1)}s Hello=${(helloTime / 256).toFixed(1)}s MaxAge=${(maxAge / 256).toFixed(1)}s FD=${(forwardDelay / 256).toFixed(1)}s` : ''}${region ? `  Region=${region}` : ''}`
  const protocols = ['stp']
  if (version === 2) protocols.push('rstp')
  if (version === 3) protocols.push('mstp')
  if (opts.pvst || version === 1) protocols.push('pvst')
  return {
    app: 'STP',
    keyword: 'stp',
    info,
    layers: [layer(`生成树 BPDU (${versionName})`, info, layerFields)],
    fields,
    protocols
  }
}

/* ==========================================================================
 * LLDP / LACP / Cisco 发现协议族（摘要）
 * ========================================================================== */

export function parseLldp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 4) return null
  const fields: Record<string, string[]> = {}
  const layerFields = []
  let p = start
  let guard = 0
  let systemName = ''
  let portId = ''
  let chassisId = ''
  let ttl = 0
  while (p + 2 <= end && guard < 64) {
    guard += 1
    const header = readU16(data, p)
    const type = header >> 9
    const len = header & 0x1ff
    p += 2
    if (p + len > end) break
    if (type === 0) break
    if (type === 1) {
      // Chassis ID: subtype + value
      const sub = data[p]
      const val = sub === 4 ? formatMac(data, p + 1) : sub === 7 ? decodeLatin1(data, p + 1, p + len) : bytesToHex(data, p + 1, p + len)
      chassisId = val
      layerFields.push(field('机箱 ID (Chassis ID)', val, p, len))
      addField(fields, 'lldp.chassis_id', val.toLowerCase())
    } else if (type === 2) {
      const sub = data[p]
      const val = sub === 3 ? decodeLatin1(data, p + 1, p + len) : sub === 5 ? formatMac(data, p + 1) : bytesToHex(data, p + 1, p + len)
      portId = val
      layerFields.push(field('端口 ID (Port ID)', val, p, len))
      addField(fields, 'lldp.port_id', val.toLowerCase())
    } else if (type === 3 && len === 2) {
      ttl = readU16(data, p)
      layerFields.push(field('TTL', `${ttl} 秒`, p, 2))
    } else if (type === 5) {
      systemName = decodeLatin1(data, p, p + len)
      layerFields.push(field('系统名称', systemName, p, len))
      addField(fields, 'lldp.system_name', systemName.toLowerCase())
    } else if (type === 6) {
      layerFields.push(field('系统描述', decodeLatin1(data, p, p + len).slice(0, 80), p, len))
    } else if (type === 4) {
      layerFields.push(field('端口描述', decodeLatin1(data, p, p + len), p, len))
    } else {
      layerFields.push(field(`TLV ${type}`, bytesToHex(data, p, p + Math.min(len, 24)), p, len))
    }
    p += len
  }
  if (!layerFields.length) return null
  const info = `LLDP ${systemName || chassisId || '—'} / ${portId || '—'}${ttl ? `  TTL=${ttl}s` : ''}`
  return { app: 'LLDP', keyword: 'lldp', info, layers: [layer('链路层发现协议 (LLDP)', info, layerFields)], fields }
}

export function parseLacp(data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 2 + 20) return null
  const subtype = data[start]
  if (subtype !== 1) return null
  const fields: Record<string, string[]> = {}
  const layerFields = []
  let actor = ''
  let partner = ''
  let p = start + 1
  while (p + 2 <= end) {
    const tlvType = data[p]
    const tlvLen = data[p + 1]
    if (tlvLen < 2 || p + tlvLen > end) break
    if (tlvType === 1 && tlvLen >= 20) {
      const sysPrio = readU16(data, p + 2)
      const sysMac = formatMac(data, p + 4)
      const key = readU16(data, p + 10)
      const portPrio = readU16(data, p + 12)
      const port = readU16(data, p + 14)
      const state = data[p + 16]
      actor = `${sysMac} (key ${key}, port ${port})`
      layerFields.push(
        field('Actor 系统', `${sysMac}  优先级 ${sysPrio}`, p + 2, 8),
        field('Actor Key / Port', `key=${key} port=${port} (prio ${portPrio})`, p + 10, 6),
        field('Actor 状态', `0x${state.toString(16).padStart(2, '0')}${state & 1 ? ' LACP活动' : ''}${state & 4 ? ' 聚合' : ''}`, p + 16, 1)
      )
      addField(fields, 'lacp.actor_key', key)
      addField(fields, 'lacp.actor_port', port)
    } else if (tlvType === 2 && tlvLen >= 20) {
      const sysPrio = readU16(data, p + 2)
      const sysMac = formatMac(data, p + 4)
      const key = readU16(data, p + 10)
      const port = readU16(data, p + 14)
      partner = `${sysMac} (key ${key}, port ${port})`
      layerFields.push(field('Partner 系统', `${sysMac}  优先级 ${sysPrio}`, p + 2, 8), field('Partner Key / Port', `key=${key} port=${port}`, p + 10, 6))
      addField(fields, 'lacp.partner_key', key)
    } else {
      layerFields.push(field(`TLV ${tlvType}`, bytesToHex(data, p + 2, p + Math.min(tlvLen, 18)), p, tlvLen))
    }
    p += tlvLen
  }
  if (!layerFields.length) return null
  const info = `LACP Actor=${actor || '—'} Partner=${partner || '—'}`
  return { app: 'LACP', keyword: 'lacp', info, layers: [layer('链路聚合控制协议 (LACP)', info, layerFields)], fields }
}

/** Cisco 发现协议族：CDP / VTP / DTP / PAgP / UDLD（摘要为主，CDP 解析常用 TLV） */
export function parseCiscoDiscovery(kind: 'CDP' | 'VTP' | 'DTP' | 'PAgP' | 'UDLD', data: Uint8Array, start: number, end: number): AppParseResult | null {
  if (end - start < 4) return null
  const fields: Record<string, string[]> = {}
  const layerFields = []
  let info = ''
  const keyword = kind.toLowerCase()
  if (kind === 'CDP') {
    const version = data[start]
    const ttl = data[start + 1]
    const checksum = readU16(data, start + 2)
    layerFields.push(field('版本', version, start, 1), field('TTL', `${ttl} 秒`, start + 1, 1), field('校验和', `0x${checksum.toString(16).padStart(4, '0')}`, start + 2, 2))
    let p = start + 4
    let guard = 0
    const deviceId = { v: '' }
    const platform = { v: '' }
    while (p + 4 <= end && guard < 32) {
      guard += 1
      const type = readU16(data, p)
      const len = readU16(data, p + 2)
      if (len < 4 || p + len > end) break
      const vStart = p + 4
      const vEnd = p + len
      if (type === 0x0001) {
        deviceId.v = decodeLatin1(data, vStart, vEnd).replace(/\u0000+$/g, '')
        layerFields.push(field('设备 ID', deviceId.v, vStart, vEnd - vStart))
      } else if (type === 0x0003) {
        layerFields.push(field('端口 ID', decodeLatin1(data, vStart, vEnd), vStart, vEnd - vStart))
      } else if (type === 0x0006) {
        platform.v = decodeLatin1(data, vStart, vEnd)
        layerFields.push(field('平台', platform.v, vStart, vEnd - vStart))
      } else if (type === 0x0005) {
        layerFields.push(field('软件版本', decodeLatin1(data, vStart, vEnd).slice(0, 60), vStart, vEnd - vStart))
      } else if (type === 0x000a && vEnd - vStart >= 2) {
        const vlan = readU16(data, vStart)
        layerFields.push(field('本征 VLAN', vlan, vStart, 2))
        addField(fields, 'cdp.native_vlan', vlan)
      }
      p += len
    }
    if (deviceId.v) addField(fields, 'cdp.device_id', deviceId.v)
    addField(fields, 'cdp.version', version)
    info = `CDP ${deviceId.v || '—'}${platform.v ? ` (${platform.v})` : ''}  TTL=${ttl}s`
    return { app: 'CDP', keyword, info, layers: [layer('思科发现协议 (CDP)', info, layerFields)], fields }
  }
  if (kind === 'VTP') {
    const code = data[start]
    const codeName = code === 1 ? 'Summary Advertisement' : code === 2 ? 'Subset Advertisement' : code === 3 ? 'Advertisement Request' : `Code ${code}`
    const domain = decodeLatin1(data, start + 4, Math.min(end, start + 36)).replace(/\u0000+$/g, '')
    const revision = readU32(data, start + 36)
    layerFields.push(field('消息类型', codeName, start, 1), field('域名', domain || '—'), field('修订号', revision))
    info = `VTP ${codeName}  domain=${domain || '—'}  revision=${revision}`
  } else if (kind === 'DTP') {
    const version = data[start]
    const domain = decodeLatin1(data, start + 8, Math.min(end, start + 40)).replace(/\u0000+$/g, '')
    const status = data[start + 40] ?? 0
    const statusName = status === 1 ? 'EXCHANGE' : status === 2 ? 'ACCESS' : status === 3 ? 'TRUNK' : status === 4 ? 'NOAUTONEG' : `0x${status.toString(16)}`
    layerFields.push(field('版本', version, start, 1), field('域名', domain || '—'), field('状态', statusName, start + 40, 1))
    info = `DTP  domain=${domain || '—'}  status=${statusName}`
  } else if (kind === 'PAgP') {
    const version = data[start]
    const domain = decodeLatin1(data, start + 4, Math.min(end, start + 36)).replace(/\u0000+$/g, '')
    const status = data[start + 36] ?? 0
    layerFields.push(field('版本', version, start, 1), field('域名', domain || '—'), field('状态', `0x${status.toString(16)}`))
    info = `PAgP  domain=${domain || '—'}  status=0x${status.toString(16)}`
  } else {
    layerFields.push(field('版本', data[start], start, 1))
    info = 'UDLD 通告'
  }
  return { app: kind, keyword, info, layers: [layer(`${kind} 协议`, info, layerFields)], fields }
}

/* ==========================================================================
 * 工具
 * ========================================================================== */

/** 按 latin1 解码（HTTP/TLS 头等 ASCII 文本），最多 maxLen 字节 */
export function decodeLatin1(data: Uint8Array, start: number, end: number): string {
  const from = Math.max(0, start)
  const to = Math.min(data.length, end)
  let out = ''
  for (let i = from; i < to; i += 1) out += String.fromCharCode(data[i])
  return out
}

export { summaryOnly, addProtocol }
