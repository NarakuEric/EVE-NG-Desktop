import { describe, expect, it } from 'vitest'
import { parsePacket, matchesDisplayFilter } from '@shared/packet'

type Bytes = Uint8Array | number[]

function cat(...parts: Bytes[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let pos = 0
  for (const part of parts) {
    out.set(part instanceof Uint8Array ? part : Uint8Array.from(part), pos)
    pos += part.length
  }
  return out
}

function u16(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff]
}

function u24(n: number): number[] {
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
}

function str(s: string): number[] {
  return [...s].map((c) => c.charCodeAt(0) & 0xff)
}

function mac(s: string): number[] {
  return s.split(':').map((x) => parseInt(x, 16))
}

function ipv4Str(s: string): number[] {
  return s.split('.').map((x) => Number(x))
}

function ipv6Str(s: string): number[] {
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null]
  const left = head ? head.split(':').filter(Boolean) : []
  const right = tail ? tail.split(':').filter(Boolean) : []
  const fill = tail === null ? 0 : 8 - left.length - right.length
  const groups = [...left, ...Array(Math.max(0, fill)).fill('0'), ...right]
  const out: number[] = []
  for (const g of groups.slice(0, 8)) {
    const v = parseInt(g || '0', 16)
    out.push((v >> 8) & 0xff, v & 0xff)
  }
  while (out.length < 16) out.push(0)
  return out
}

function eth(dst: number[], src: number[], type: number, payload: Bytes): Uint8Array {
  return cat(dst, src, u16(type), payload)
}

function ipv4(opts: {
  src: string
  dst: string
  proto: number
  payload: Bytes
  options?: Bytes
  ttl?: number
  id?: number
  flagsFrag?: number
}): Uint8Array {
  const options = opts.options ?? []
  const ihl = 5 + options.length / 4
  const totalLen = ihl * 4 + opts.payload.length
  return cat(
    [0x40 | ihl],
    [0],
    u16(totalLen),
    u16(opts.id ?? 0),
    u16(opts.flagsFrag ?? 0x4000),
    [opts.ttl ?? 64],
    [opts.proto],
    u16(0),
    ipv4Str(opts.src),
    ipv4Str(opts.dst),
    options,
    opts.payload
  )
}

function ipv6(next: number, payload: Bytes, src: string, dst: string): Uint8Array {
  return cat(
    [0x60, 0, 0, 0],
    u16(payload.length),
    [next, 64],
    ipv6Str(src),
    ipv6Str(dst),
    payload
  )
}

function tcp(opts: {
  sport: number
  dport: number
  seq?: number
  ack?: number
  flags?: number
  window?: number
  options?: Bytes
  payload?: Bytes
}): Uint8Array {
  const options = opts.options ?? []
  const dataOffset = 5 + options.length / 4
  return cat(
    u16(opts.sport),
    u16(opts.dport),
    u32(opts.seq ?? 0),
    u32(opts.ack ?? 0),
    [dataOffset << 4, opts.flags ?? 0x10],
    u16(opts.window ?? 65535),
    u16(0),
    u16(0),
    options,
    opts.payload ?? []
  )
}

function udp(sport: number, dport: number, payload: Bytes): Uint8Array {
  return cat(u16(sport), u16(dport), u16(8 + payload.length), u16(0), payload)
}

const MAC_A = mac('00:11:22:33:44:55')
const MAC_B = mac('66:77:88:99:aa:bb')

describe('深度解析：二层 / VLAN / 生成树 / 发现协议', () => {
  it('parses 802.1Q VLAN + IPv4 + UDP + DNS query', () => {
    const dns = cat(u16(0x1a2b), u16(0x0100), u16(1), u16(0), u16(0), u16(0), [7], str('example'), [3], str('com'), [0], u16(1), u16(1))
    const frame = eth(MAC_B, MAC_A, 0x8100, cat(u16(0x000a), u16(0x0800), ipv4({ src: '10.0.0.1', dst: '8.8.8.8', proto: 17, payload: udp(53000, 53, dns) })))
    const pkt = parsePacket(frame)
    expect(pkt.layers.map((l) => l.name)).toEqual([
      '帧',
      '以太网 (Ethernet II)',
      '802.1Q 虚拟局域网 (VLAN)',
      '互联网协议版本 4 (IPv4)',
      '用户数据报协议 (UDP)',
      '域名系统 (DNS)'
    ])
    expect(pkt.protocol).toBe('DNS')
    expect(pkt.info).toContain('Standard query')
    expect(pkt.info).toContain('A example.com')
    expect(pkt.fields['dns.qry.name']).toEqual(['example.com'])
    expect(pkt.fields['vlan.id']).toEqual(['10'])
    expect(matchesDisplayFilter(pkt, 'dns and vlan.id == 10 and udp.port == 53')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'tcp or (dns and ip.dst == 8.8.8.8)')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'not udp')).toBe(false)
    expect(matchesDisplayFilter(pkt, 'udp.port != 53')).toBe(false)
  })

  it('parses QinQ double tag', () => {
    const dns = cat(u16(1), u16(0x0100), u16(0), u16(0), u16(0), u16(0))
    const frame = eth(MAC_B, MAC_A, 0x88a8, cat(u16(100), u16(0x8100), u16(200), u16(0x0800), ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 17, payload: udp(1234, 9999, dns) })))
    const pkt = parsePacket(frame)
    const names = pkt.layers.map((l) => l.name)
    expect(names[1]).toBe('以太网 (Ethernet II)')
    expect(names[2]).toContain('QinQ')
    expect(names[3]).toContain('802.1Q')
    expect(pkt.fields['vlan.id']).toEqual(['100', '200'])
  })

  it('parses DNS response with compression pointers, CNAME and A record', () => {
    const q = cat([7], str('example'), [3], str('com'), [0], u16(1), u16(1))
    const a1 = cat([0xc0, 0x0c], u16(5), u16(1), u32(60), u16(6), [3], str('www'), [0xc0, 0x0c])
    const a2 = cat([0xc0, 0x0c], u16(1), u16(1), u32(60), u16(4), [93, 184, 216, 34])
    const dns = cat(u16(0x1a2b), u16(0x8180), u16(1), u16(2), u16(0), u16(0), q, a1, a2)
    const pkt = parsePacket(eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '8.8.8.8', dst: '10.0.0.1', proto: 17, payload: udp(53, 53000, dns) })))
    expect(pkt.protocol).toBe('DNS')
    expect(pkt.info).toContain('query response')
    expect(pkt.info).toContain('CNAME example.com www.example.com')
    expect(pkt.info).toContain('A example.com 93.184.216.34')
    expect(pkt.fields['dns.a']).toEqual(['93.184.216.34'])
    expect(pkt.fields['dns.cname']).toEqual(['www.example.com'])
    expect(matchesDisplayFilter(pkt, 'dns.a == 93.184.216.34')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'dns.flags.response == 1')).toBe(true)
    const dnsLayer = pkt.layers[pkt.layers.length - 1]
    expect(dnsLayer.fields.some((f) => f.label === '回答 2' && f.value.includes('93.184.216.34') && f.value.includes('example.com'))).toBe(true)
  })

  it('parses DHCP Discover with options', () => {
    const bootp = cat(
      [1, 1, 6, 0],
      u32(0x12345678),
      u16(0),
      u16(0x8000),
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      mac('00:11:22:33:44:55'),
      new Uint8Array(10),
      new Uint8Array(64),
      new Uint8Array(128),
      [0x63, 0x82, 0x53, 0x63],
      [53, 1, 1],
      [12, 4],
      str('host'),
      [50, 4, 192, 168, 1, 50],
      [55, 3, 1, 3, 6],
      [255]
    )
    const pkt = parsePacket(eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '0.0.0.0', dst: '255.255.255.255', proto: 17, payload: udp(68, 67, bootp) })))
    expect(pkt.protocol).toBe('DHCP')
    expect(pkt.info).toContain('DHCP Discover')
    expect(pkt.info).toContain('host=host')
    expect(pkt.fields['dhcp.option.dhcp']).toEqual(['1'])
    expect(pkt.fields['dhcp.option.hostname']).toEqual(['host'])
    expect(pkt.fields['dhcp.option.requested_ip_address']).toEqual(['192.168.1.50'])
    expect(matchesDisplayFilter(pkt, 'dhcp.option.dhcp == 1 and dhcp.option.hostname == host')).toBe(true)
  })

  it('parses RSTP BPDU over IEEE 802.3 LLC', () => {
    const bpdu = cat(
      u16(0),
      [2, 2],
      [0x0f],
      u16(0x8000),
      mac('00:11:22:33:44:55'),
      u32(0),
      u16(0x8000),
      mac('00:11:22:33:44:66'),
      u16(0x8001),
      u16(0),
      u16(0x1400),
      u16(0x0200),
      u16(0x0f00),
      [20]
    )
    const llc = cat([0x42, 0x42, 0x03], bpdu)
    const frame = eth(mac('01:80:c2:00:00:00'), MAC_A, llc.length, llc)
    const pkt = parsePacket(frame)
    expect(pkt.protocol).toBe('STP')
    expect(pkt.layers.some((l) => l.name.includes('IEEE 802.3 + LLC/SNAP'))).toBe(true)
    expect(pkt.layers.some((l) => l.name.includes('RSTP'))).toBe(true)
    expect(pkt.info).toContain('RSTP Config BPDU')
    expect(pkt.info).toContain('Root=32768.0:00:11:22:33:44:55')
    expect(pkt.fields['stp.root_id']).toEqual(['32768.0:00:11:22:33:44:55'])
    expect(pkt.fields['stp.port_id']).toEqual(['0x8001'])
    expect(pkt.fields['stp.root_path_cost']).toEqual(['0'])
    expect(matchesDisplayFilter(pkt, 'stp and rstp')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'stp.port_id == 0x8001')).toBe(true)
  })

  it('parses PVST+ BPDU inside 802.1Q VLAN', () => {
    const bpdu = cat(
      u16(0),
      [0, 0],
      [0x00],
      u16(0x8000),
      mac('00:11:22:33:44:55'),
      u32(4),
      u16(0x8000),
      mac('00:11:22:33:44:66'),
      u16(0x8002),
      u16(0),
      u16(0x1400),
      u16(0x0200),
      u16(0x0f00)
    )
    const llc = cat([0x42, 0x42, 0x03, 0x00, 0x00, 0x0c, 0x01, 0x0b], bpdu)
    const frame = eth(mac('01:00:0c:cc:cc:cd'), MAC_A, 0x8100, cat(u16(100), u16(llc.length), llc))
    const pkt = parsePacket(frame)
    expect(pkt.protocol).toBe('STP')
    expect(pkt.info).toContain('PVST+ Config BPDU (VLAN 100)')
    expect(pkt.fields['vlan.id']).toEqual(['100'])
    expect(pkt.layers.some((l) => l.name.includes('PVST+'))).toBe(true)
  })

  it('parses LLDP TLVs and LACP', () => {
    const tlv = (type: number, body: number[]): number[] => [...u16((type << 9) | body.length), ...body]
    const lldp = cat(
      tlv(1, [4, ...mac('00:11:22:33:44:55')]),
      tlv(2, [3, ...mac('00:11:22:33:44:55')]),
      tlv(3, u16(120)),
      tlv(5, str('SW1')),
      [0, 0]
    )
    const lldpPkt = parsePacket(eth(mac('01:80:c2:00:00:0e'), MAC_A, 0x88cc, lldp))
    expect(lldpPkt.protocol).toBe('LLDP')
    expect(lldpPkt.info).toContain('SW1')
    expect(lldpPkt.fields['lldp.system_name']).toEqual(['sw1'])
    expect(matchesDisplayFilter(lldpPkt, 'lldp')).toBe(true)

    const actor = cat(u16(0x8000), mac('00:11:22:33:44:55'), u16(1), u16(0x8000), u16(2), [0x3f])
    const partner = cat(u16(0x8000), mac('66:77:88:99:aa:bb'), u16(1), u16(0x8000), u16(3), [0x3f])
    const lacp = cat([1], [1, 20], actor, [2, 20], partner, [0, 0])
    const lacpPkt = parsePacket(eth(mac('01:80:c2:00:00:02'), MAC_A, 0x8809, lacp))
    expect(lacpPkt.protocol).toBe('LACP')
    expect(lacpPkt.info).toContain('Actor=00:11:22:33:44:55')
    expect(lacpPkt.fields['lacp.actor_port']).toEqual(['2'])
  })
})

describe('深度解析：IPv4 / IPv6 / TCP 选项 / 应用层', () => {
  it('parses IPv4 options and fragmented packets without L4 decode', () => {
    const syn = tcp({ sport: 12345, dport: 80, flags: 0x02 })
    const withOpts = parsePacket(
      eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 6, payload: syn, options: [1, 1, 1, 0] }))
    )
    expect(withOpts.protocol).toBe('TCP')
    expect(withOpts.fields['ip.hdr_len']).toEqual(['24'])
    const ipLayer = withOpts.layers.find((l) => l.name.includes('IPv4'))!
    expect(ipLayer.fields.some((f) => f.label === '选项 (Option)' && f.value.includes('NOP'))).toBe(true)
    expect(ipLayer.fields.some((f) => f.value.includes('End of Option List'))).toBe(true)

    const frag = parsePacket(
      eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 17, payload: [1, 2, 3, 4, 5, 6, 7, 8], flagsFrag: 0x2000 }))
    )
    expect(frag.protocol).toBe('IPv4')
    expect(frag.info).toContain('分片')
    expect(frag.layers.some((l) => l.name.includes('UDP'))).toBe(false)
    expect(frag.fields['ip.flags.mf']).toEqual(['1'])
  })

  it('parses IPv6 hop-by-hop extension header + UDP', () => {
    const hbh = cat([17, 0, 0, 0, 0, 0, 0, 0])
    const pkt = parsePacket(
      eth(MAC_B, MAC_A, 0x86dd, ipv6(0, cat(hbh, udp(5353, 5353, str('hi'))), 'fd00::1', 'fd00::2'))
    )
    expect(pkt.layers.some((l) => l.name.includes('逐跳选项'))).toBe(true)
    expect(pkt.layers.some((l) => l.name.includes('UDP'))).toBe(true)
    expect(pkt.protocol).toBe('UDP')
    expect(pkt.fields['ipv6.src']).toEqual(['fd00::1'])
    expect(pkt.fields['udp.port']).toEqual(['5353'])
    expect(matchesDisplayFilter(pkt, 'ipv6 and ip.addr == fd00::2')).toBe(true)
  })

  it('parses ICMPv6 neighbor solicitation with source link-layer option', () => {
    const ns = cat([135, 0], u16(0), u32(0), ipv6Str('fd00::2'), [1, 1], mac('00:11:22:33:44:55'))
    const pkt = parsePacket(eth(mac('33:33:00:00:00:01'), MAC_A, 0x86dd, ipv6(58, ns, 'fd00::1', 'fd00::2')))
    expect(pkt.protocol).toBe('ICMPv6')
    expect(pkt.info).toContain('Neighbor solicitation')
    expect(pkt.info).toContain('target=fd00::2')
    expect(pkt.fields['icmpv6.type']).toEqual(['135'])
    expect(pkt.fields['icmpv6.nd.ns.target_address']).toEqual(['fd00::2'])
    expect(pkt.fields['icmpv6.nd.ns.src_lladdr']).toEqual(['00:11:22:33:44:55'])
    expect(matchesDisplayFilter(pkt, 'icmpv6.type == 135 and icmpv6.nd.ns.target_address == fd00::2')).toBe(true)
  })

  it('parses TCP options MSS / WS / SACK-perm / TS', () => {
    const options = cat([2, 4], u16(1460), [4, 2], [8, 10], u32(1000), u32(2000), [1], [3, 3, 7])
    const pkt = parsePacket(
      eth(
        MAC_B,
        MAC_A,
        0x0800,
        ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 6, payload: tcp({ sport: 50000, dport: 8081, seq: 10, ack: 20, flags: 0x18, options, payload: str('hello') }) })
      )
    )
    expect(pkt.protocol).toBe('TCP')
    expect(pkt.fields['tcp.options.mss_val']).toEqual(['1460'])
    expect(pkt.fields['tcp.options.wscale.shift']).toEqual(['7'])
    expect(pkt.fields['tcp.options.sack_perm']).toEqual(['1'])
    expect(pkt.fields['tcp.options.timestamp.tsval']).toEqual(['1000'])
    expect(pkt.fields['tcp.len']).toEqual(['5'])
    expect(pkt.fields['tcp.flags.psh']).toEqual(['1'])
    expect(pkt.fields['tcp.flags.syn']).toEqual(['0'])
    expect(pkt.tcpPayloadOffset).toBe(14 + 20 + 40)
    const tcpLayer = pkt.layers.find((l) => l.name.includes('TCP'))!
    expect(tcpLayer.fields.some((f) => f.label === '选项 MSS' && f.value.includes('1460'))).toBe(true)
  })

  it('parses HTTP request and response in a single segment', () => {
    const reqText = 'GET /index.html HTTP/1.1\r\nHost: example.com\r\nUser-Agent: unit-test\r\nContent-Length: 0\r\n\r\n'
    const req = parsePacket(
      eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 6, payload: tcp({ sport: 50000, dport: 80, flags: 0x18, payload: str(reqText) }) }))
    )
    expect(req.protocol).toBe('HTTP')
    expect(req.info).toContain('GET /index.html HTTP/1.1')
    expect(req.info).toContain('Host=example.com')
    expect(req.fields['http.host']).toEqual(['example.com'])
    expect(req.fields['http.request.method']).toEqual(['GET'])
    expect(matchesDisplayFilter(req, 'http.request.method == GET and http.host == example.com and http.request.uri contains index')).toBe(true)
    expect(matchesDisplayFilter(req, 'http.host contains "EXAMPLE"')).toBe(true)

    const respText = 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 5\r\n\r\nhello'
    const resp = parsePacket(
      eth(MAC_A, MAC_B, 0x0800, ipv4({ src: '10.0.0.2', dst: '10.0.0.1', proto: 6, payload: tcp({ sport: 80, dport: 50000, flags: 0x18, payload: str(respText) }) }))
    )
    expect(resp.protocol).toBe('HTTP')
    expect(resp.info).toContain('HTTP/1.1 200 OK')
    expect(resp.info).toContain('body=5B')
    expect(resp.fields['http.response.code']).toEqual(['200'])
    expect(resp.fields['http.content_type']).toEqual(['text/html'])
    expect(matchesDisplayFilter(resp, 'http.response.code >= 200 and http.response.code < 300')).toBe(true)
  })

  it('parses TLS ClientHello with SNI and ALPN', () => {
    const sniName = 'example.com'
    const sniEntry = cat([0], u16(sniName.length), str(sniName))
    const sniList = cat(u16(sniEntry.length), sniEntry)
    const sniExt = cat(u16(0), u16(sniList.length), sniList)
    const alpnList = cat([2], str('h2'), [8], str('http/1.1'))
    const alpnExt = cat(u16(16), u16(alpnList.length + 2), u16(alpnList.length), alpnList)
    const exts = cat(sniExt, alpnExt)
    const helloBody = cat(u16(0x0303), new Uint8Array(32).fill(0x11), [0], u16(4), u16(0x1301), u16(0xc02f), [1, 0], u16(exts.length), exts)
    const hs = cat([1], u24(helloBody.length), helloBody)
    const record = cat([0x16], u16(0x0301), u16(hs.length), hs)
    const pkt = parsePacket(
      eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 6, payload: tcp({ sport: 50001, dport: 443, flags: 0x18, payload: record }) }))
    )
    expect(pkt.protocol).toBe('TLS')
    expect(pkt.info).toContain('ClientHello')
    expect(pkt.info).toContain('SNI=example.com')
    expect(pkt.fields['tls.handshake.type']).toEqual(['1'])
    expect(pkt.fields['tls.handshake.extensions_server_name']).toEqual(['example.com'])
    expect(pkt.fields['tls.handshake.extensions_alpn_str']).toEqual(['h2,http/1.1'])
    expect(matchesDisplayFilter(pkt, 'tls.handshake.type == 1 and tls.handshake.extensions_server_name == example.com')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'dns')).toBe(false)
  })

  it('parses OSPF summary and BGP KEEPALIVE summary', () => {
    const ospf = cat(
      [2, 1],
      u16(24),
      ipv4Str('1.1.1.1'),
      ipv4Str('0.0.0.0'),
      u16(0),
      u16(0),
      new Uint8Array(8)
    )
    const ospfPkt = parsePacket(eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '10.0.0.1', dst: '224.0.0.5', proto: 89, payload: ospf })))
    expect(ospfPkt.protocol).toBe('OSPF')
    expect(ospfPkt.info).toContain('OSPF Hello')
    expect(ospfPkt.fields['ospf.adv_router']).toEqual(['1.1.1.1'])
    expect(matchesDisplayFilter(ospfPkt, 'ospf and ip.dst == 224.0.0.5')).toBe(true)

    const bgp = cat(new Uint8Array(16).fill(0xff), u16(19), [4])
    const bgpPkt = parsePacket(
      eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 6, payload: tcp({ sport: 50000, dport: 179, flags: 0x18, payload: bgp }) }))
    )
    expect(bgpPkt.protocol).toBe('BGP')
    expect(bgpPkt.info).toContain('BGP KEEPALIVE')
    expect(bgpPkt.fields['bgp.type']).toEqual(['4'])
    expect(matchesDisplayFilter(bgpPkt, 'bgp and tcp.port == 179')).toBe(true)
  })
})

describe('显示过滤器语法', () => {
  const dns = cat(u16(1), u16(0x0100), u16(1), u16(0), u16(0), u16(0), [7], str('example'), [3], str('com'), [0], u16(28), u16(1))
  const udpPkt = parsePacket(eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '10.0.0.1', dst: '2001:db8::1' === '' ? '8.8.8.8' : '8.8.8.8', proto: 17, payload: udp(53000, 53, dns) })))
  const synPkt = parsePacket(eth(MAC_B, MAC_A, 0x0800, ipv4({ src: '192.168.1.10', dst: '192.168.1.20', proto: 6, payload: tcp({ sport: 50000, dport: 179, flags: 0x02 }) })))

  it('supports and/or/not precedence and parentheses', () => {
    expect(matchesDisplayFilter(udpPkt, 'tcp or udp and dns')).toBe(true)
    expect(matchesDisplayFilter(udpPkt, 'tcp and dns or udp')).toBe(true)
    expect(matchesDisplayFilter(udpPkt, '(tcp or icmp) and dns')).toBe(false)
    expect(matchesDisplayFilter(udpPkt, 'not (tcp or icmp) and dns')).toBe(true)
    expect(matchesDisplayFilter(udpPkt, '!(tcp || icmp) && dns')).toBe(true)
    expect(matchesDisplayFilter(synPkt, 'tcp and tcp.flags.syn == 1 and tcp.dstport == 179')).toBe(true)
    expect(matchesDisplayFilter(synPkt, 'tcp.flags.ack == 1')).toBe(false)
    expect(matchesDisplayFilter(synPkt, 'tcp.dstport >= 179 and tcp.dstport <= 179')).toBe(true)
    expect(matchesDisplayFilter(synPkt, 'ip.src == 192.168.1.10 and tcp and port == 179')).toBe(true)
    expect(matchesDisplayFilter(synPkt, 'frame.len > 50')).toBe(true)
    expect(matchesDisplayFilter(synPkt, 'dns.qry.name == example.com')).toBe(false)
    expect(matchesDisplayFilter(udpPkt, 'dns.qry.type == 28')).toBe(true)
    expect(matchesDisplayFilter(udpPkt, 'dns.qry.name contains example')).toBe(true)
  })
})
