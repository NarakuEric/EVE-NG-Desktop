import { describe, expect, it } from 'vitest'
import { buildUnlXml, escapeXmlAttr } from '@shared/unl'
import {
  collection,
  normalizeFolderListing,
  normalizeNodes,
  normalizeTopology
} from '@shared/normalize'

const nodes = normalizeNodes({
  '1': { id: 1, name: 'R1 & "Core"', type: 'iol', template: 'iol', image: 'x.bin', icon: 'Router.svg', left: '100', top: 200, status: 2, url: 'telnet://10.0.0.1:32769', width: 0 },
  '2': { id: 2, name: 'R2', type: 'qemu', template: 'vios', left: 400, top: 200, status: 0 },
  '3': { id: 3, name: 'SW1', type: 'iol', template: 'iol', left: 250, top: 420, status: 1 }
})

describe('normalize', () => {
  it('flattens array and object collections', () => {
    expect(collection([])).toEqual([])
    expect(collection({})).toEqual([])
    expect(collection(null)).toEqual([])
    expect(collection({ '1': { id: 1 }, '2': { id: 2 } })).toHaveLength(2)
    expect(collection([{ id: 1 }, null, 'x'])).toHaveLength(1)
  })

  it('normalizes folders and drops the parent link', () => {
    const listing = normalizeFolderListing({
      folders: [
        { name: '..', path: '/' },
        { name: 'Zeta', path: '/EVE-NG_Lab_Desktop/Zeta' },
        { name: 'alpha', path: '/EVE-NG_Lab_Desktop/alpha' }
      ],
      labs: [{ file: 'Lab 2.unl', path: '/EVE-NG_Lab_Desktop/Lab 2.unl' }]
    })
    expect(listing.folders.map((f) => f.name)).toEqual(['alpha', 'Zeta'])
    expect(listing.labs[0].file).toBe('Lab 2.unl')
  })

  it('coerces node numbers and sorts by id', () => {
    const list = normalizeNodes({ '2': { id: '2', name: 'B', left: '15', top: null }, '1': { id: 1, name: 'A' } })
    expect(list.map((n) => n.id)).toEqual([1, 2])
    expect(list[1].left).toBe(15)
    expect(list[1].top).toBe(0)
    expect(list[1].status).toBe(0)
  })

  it('drops topology entries without endpoints', () => {
    expect(normalizeTopology([{ source: 'node1', destination: 'node2' }, { source: '', destination: 'x' }])).toHaveLength(1)
  })
})

describe('buildUnlXml', () => {
  const networks = [
    { id: 4, name: 'Core LAN', type: 'bridge', left: 0, top: 0, visibility: 0, icon: 'lan.png', count: 2 },
    { id: 9, name: 'Shared Net', type: 'bridge', left: 300, top: 100, visibility: 1, icon: 'cloud.png' }
  ]
  const topology = [
    {
      type: 'ethernet',
      source: 'node1',
      source_type: 'node',
      source_label: 'e0/0',
      destination: 'node2',
      destination_type: 'node',
      destination_label: 'Gi0/0',
      network_id: 4,
      linkstyle: 'Bezier',
      color: '#ff0000',
      width: '3',
      label: 'uplink',
      labelpos: '0.4',
      curviness: '20'
    },
    {
      type: 'ethernet',
      source: 'node1',
      source_type: 'node',
      source_label: 'e0/1',
      destination: 'network9',
      destination_type: 'network',
      destination_label: ''
    }
  ]

  const xml = buildUnlXml(nodes, networks, topology, { name: 'Demo <Lab>', linkwidth: '2' })

  it('writes lab, nodes and interfaces', () => {
    expect(xml).toContain('<lab name="Demo &lt;Lab&gt;" version="1" linkwidth="2">')
    expect(xml).toContain('name="R1 &amp; &quot;Core&quot;"')
    expect(xml).toContain('left="100" top="200"')
    expect(xml).toContain('name="e0/0" type="ethernet" network_id="4"')
    expect(xml).toContain('name="Gi0/0" type="ethernet" network_id="4"')
  })

  it('applies link options to both endpoint interfaces and labels to the network', () => {
    const ifaceMatches = xml.match(/network_id="4"[^>]*linkstyle="Bezier"/g) ?? []
    expect(ifaceMatches).toHaveLength(2)
    expect(xml).toContain('curviness="20"')
    expect(xml).toContain('color="#ff0000"')
    expect(xml).toMatch(/<network id="4"[^>]*visibility="0"[^>]*label="uplink"[^>]*labelpos="0.4"/)
  })

  it('renders visible shared networks as hubs', () => {
    expect(xml).toMatch(/<network id="9"[^>]*name="Shared Net"[^>]*visibility="1"[^>]*icon="cloud.png"/)
    expect(xml).toContain('name="e0/1" type="ethernet" network_id="9"')
  })

  it('assigns a fresh id when the candidate network id is already taken', () => {
    const conflict = buildUnlXml(nodes, networks, [
      { source: 'node1', destination: 'node2', source_label: 'e0/0', destination_label: 'Gi0/0', network_id: 9 }
    ])
    expect(conflict).toContain('network_id="10"')
    expect(conflict).toMatch(/<network id="10"[^>]*visibility="0"/)
  })

  it('escapes attribute values', () => {
    expect(escapeXmlAttr(`a&b<c>"d'`)).toBe('a&amp;b&lt;c&gt;&quot;d&apos;')
  })
})

import { normalizeConfigSets, normalizeNodeInterfaces } from '@shared/normalize'

describe('configsets & interfaces', () => {
  it('normalizes config sets from arrays and keyed objects', () => {
    expect(normalizeConfigSets([])).toEqual([])
    expect(normalizeConfigSets([{ id: 3, name: 'B' }, { id: 2, name: 'A' }, { id: 4, name: '' }])).toEqual([
      { id: 2, name: 'A' },
      { id: 3, name: 'B' }
    ])
    expect(normalizeConfigSets({ '5': { name: 'CCIE RS' } })).toEqual([{ id: 5, name: 'CCIE RS' }])
  })

  it('normalizes interfaces given as an id map (IOL / qemu)', () => {
    const list = normalizeNodeInterfaces(
      { ethernet: { '0': { name: 'e0/0', network_id: 0 }, '16': { name: 'e0/1', network_id: 0 } }, serial: [] },
      [],
      2
    )
    expect(list).toEqual([
      { id: 0, name: 'e0/0', type: 'ethernet' },
      { id: 16, name: 'e0/1', type: 'ethernet' }
    ])
  })

  it('resolves interface ids for array-shaped interfaces through topology labels', () => {
    const topology = [
      {
        source: 'node1',
        source_type: 'node',
        source_label: 'eth1',
        source_interfaceId: 2,
        destination: 'node5',
        destination_type: 'node',
        destination_label: 'Gi0/1',
        destination_interfaceId: 1
      }
    ]
    const list = normalizeNodeInterfaces(
      { ethernet: [{ name: 'eth0' }, { name: 'eth1' }], serial: [] },
      topology as never,
      1
    )
    expect(list).toEqual([
      { id: 0, name: 'eth0', type: 'ethernet' },
      { id: 2, name: 'eth1', type: 'ethernet' }
    ])
  })
})

import { parsePictureAreas } from '@shared/picture-map'
import { parseEveTelnetFrame } from '@shared/eve-frame'

describe('logical topology picture map', () => {
  it('parses circle areas and extracts NODE ids from href placeholders', () => {
    const html =
      "<area shape='circle' alt='img' coords='513,1483,30' href='telnet://{{IP}}:{{NODE20}}'>" +
      "<area shape='circle' alt='img' coords='2194,1840,30' href='telnet://{{IP}}:{{NODE1}}'>" +
      "<area shape='rect' coords='1,2,30,40' href='#'>" +
      "<area shape='poly' coords='0,0,10,0,10,10' href='https://x/{{NODE7}}'>"
    const areas = parsePictureAreas(html)
    expect(areas).toHaveLength(4)
    expect(areas[0]).toEqual({ shape: 'circle', coords: [513, 1483, 30], nodeId: 20, href: 'telnet://{{IP}}:{{NODE20}}' })
    expect(areas[1].nodeId).toBe(1)
    expect(areas[2]).toEqual({ shape: 'rect', coords: [1, 2, 30, 40], nodeId: null, href: '#' })
    expect(areas[3].shape).toBe('poly')
    expect(areas[3].nodeId).toBe(7)
  })

  it('returns empty for empty or invalid maps', () => {
    expect(parsePictureAreas('')).toEqual([])
    expect(parsePictureAreas("<area shape='circle' coords='1,2' href='x'>")).toEqual([])
  })
})

describe('EVE H5 telnet frame parser', () => {
  const replies: number[][] = []
  const reply = (bytes: Uint8Array) => replies.push([...bytes])

  it('strips negotiation and accepts options (DO/WILL), keeping literal 0xFF', () => {
    replies.length = 0
    const chunk = new Uint8Array([0xff, 0xfb, 0x01, 0x68, 0x69, 0xff, 0xfd, 0x03, 0xff, 0xff])
    const res = parseEveTelnetFrame(chunk, new Uint8Array(0), reply)
    expect([...res.data]).toEqual([0x68, 0x69, 0xff])
    expect(res.pending.length).toBe(0)
    expect(replies).toEqual([[0xff, 0xfd, 0x01], [0xff, 0xfb, 0x03]])
  })

  it('rejects WONT with DONT and DONT with WONT', () => {
    replies.length = 0
    const chunk = new Uint8Array([0xff, 0xfc, 0x01, 0xff, 0xfe, 0x03])
    const res = parseEveTelnetFrame(chunk, new Uint8Array(0), reply)
    expect(res.data.length).toBe(0)
    expect(replies).toEqual([[0xff, 0xfe, 0x01], [0xff, 0xfc, 0x03]])
  })

  it('buffers incomplete sequences across chunks including subnegotiation', () => {
    const first = new Uint8Array([0xff, 0xfa, 0x01, 0x02])
    const r1 = parseEveTelnetFrame(first, new Uint8Array(0), reply)
    expect(r1.data.length).toBe(0)
    expect(r1.pending.length).toBe(4)
    const second = new Uint8Array([0x03, 0xff, 0xf0, 0x6f, 0x6b])
    const r2 = parseEveTelnetFrame(second, r1.pending, reply)
    expect(Buffer.from(r2.data).toString('utf8')).toBe('ok')
    expect(r2.pending.length).toBe(0)
  })
})

import { configKeyOf } from '@shared/normalize'

describe('startup config key', () => {
  it('normalizes aliases and keeps config set ids', () => {
    expect(configKeyOf(undefined)).toBe('1')
    expect(configKeyOf('')).toBe('1')
    expect(configKeyOf('0')).toBe('1')
    expect(configKeyOf('unconfigured')).toBe('1')
    expect(configKeyOf('default')).toBe('1')
    expect(configKeyOf('1')).toBe('1')
    expect(configKeyOf('saved')).toBe('1')
    expect(configKeyOf('2')).toBe('2')
    expect(configKeyOf(3)).toBe('3')
  })
})

import { parsePacket, matchesDisplayFilter } from '@shared/packet'

function bytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '')
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

describe('packet parser & display filter', () => {
  it('parses ARP request', () => {
    const raw = bytes(
      'ffffffffffff 001122334455 0806 ' +
        '0001 0800 06 04 0001 ' +
        '001122334455 0a000001 ' +
        '000000000000 0a000002'
    )
    const pkt = parsePacket(raw)
    expect(pkt.protocol).toBe('ARP')
    expect(pkt.src).toBe('10.0.0.1')
    expect(pkt.dst).toBe('10.0.0.2')
    expect(pkt.info).toContain('who-has 10.0.0.2')
    expect(pkt.layers.map((l) => l.name)).toEqual(['帧', '以太网 (Ethernet II)', '地址解析协议 (ARP)'])
    expect(matchesDisplayFilter(pkt, 'arp')).toBe(true)
    expect(matchesDisplayFilter(pkt, '10.0.0.2')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'ip.addr == 10.0.0.1')).toBe(false)
    expect(matchesDisplayFilter(pkt, 'tcp')).toBe(false)
  })

  it('parses IPv4 ICMP echo request', () => {
    const raw = bytes(
      'ffffffffffff 001122334455 0800 ' +
        '4500 003c 0000 0000 4001 0000 0a000001 0a000002 ' +
        '0800 0000 0001 0001'
    )
    const pkt = parsePacket(raw, 60)
    expect(pkt.protocol).toBe('ICMP')
    expect(pkt.src).toBe('10.0.0.1')
    expect(pkt.dst).toBe('10.0.0.2')
    expect(pkt.length).toBe(60)
    expect(pkt.info).toContain('Echo (ping) request')
    expect(pkt.info).toContain('seq=1')
    expect(matchesDisplayFilter(pkt, 'icmp and ip.addr == 10.0.0.2')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'tcp.port == 179')).toBe(false)
    expect(matchesDisplayFilter(pkt, 'ip.src == 10.0.0.1 and icmp')).toBe(true)
  })

  it('parses IPv4 TCP SYN to BGP port and filters by port', () => {
    const raw = bytes(
      'aaaaaaaaaaaa 001122334455 0800 ' +
        '4500 0028 0001 0000 40 06 0000 c0a8010a c0a80114 ' +
        'c350 00b3 00000001 00000000 5002 ffff 0000 0000'
    )
    const pkt = parsePacket(raw)
    expect(pkt.protocol).toBe('TCP')
    expect(pkt.src).toBe('192.168.1.10')
    expect(pkt.dst).toBe('192.168.1.20')
    expect(pkt.srcPort).toBe(50000)
    expect(pkt.dstPort).toBe(179)
    expect(pkt.info).toContain('BGP')
    expect(pkt.info).toContain('SYN')
    expect(matchesDisplayFilter(pkt, 'tcp.port == 179')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'tcp.dstport == 443')).toBe(false)
    expect(matchesDisplayFilter(pkt, 'ip.src == 192.168.1.10 and tcp and port == 179')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'len > 50')).toBe(true)
    expect(matchesDisplayFilter(pkt, 'all')).toBe(true)
  })
})
