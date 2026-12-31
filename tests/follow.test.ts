import { describe, expect, it } from 'vitest'
import { parsePacket } from '@shared/packet'
import { buildFollowStream, type FollowPacketInput } from '@shared/follow'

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
const u16 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff]
const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const str = (s: string): number[] => [...s].map((c) => c.charCodeAt(0) & 0xff)
const ip4 = (s: string): number[] => s.split('.').map(Number)
const MAC_A = [0, 17, 34, 51, 68, 85]
const MAC_B = [102, 119, 136, 153, 170, 187]

function tcpFrame(opts: { fromA: boolean; sport: number; dport: number; seq: number; flags: number; payload?: Bytes }): Uint8Array {
  const payload = opts.payload ?? []
  const tcp = cat(u16(opts.sport), u16(opts.dport), u32(opts.seq), u32(0), [0x50, opts.flags], u16(65535), u16(0), u16(0), payload)
  const ip = cat(
    [0x45, 0],
    u16(20 + tcp.length),
    u16(0),
    u16(0x4000),
    [64, 6],
    u16(0),
    ip4(opts.fromA ? '10.0.0.1' : '10.0.0.2'),
    ip4(opts.fromA ? '10.0.0.2' : '10.0.0.1')
  )
  return opts.fromA ? cat(MAC_B, MAC_A, [8, 0], ip, tcp) : cat(MAC_A, MAC_B, [8, 0], ip, tcp)
}

function udpFrame(opts: { fromA: boolean; sport: number; dport: number; payload: string }): Uint8Array {
  const payload = str(opts.payload)
  const udp = cat(u16(opts.sport), u16(opts.dport), u16(8 + payload.length), u16(0), payload)
  const ip = cat(
    [0x45, 0],
    u16(20 + udp.length),
    u16(0),
    u16(0x4000),
    [64, 17],
    u16(0),
    ip4(opts.fromA ? '10.0.0.1' : '10.0.0.2'),
    ip4(opts.fromA ? '10.0.0.2' : '10.0.0.1')
  )
  return opts.fromA ? cat(MAC_B, MAC_A, [8, 0], ip, udp) : cat(MAC_A, MAC_B, [8, 0], ip, udp)
}

function input(n: number, raw: Uint8Array): FollowPacketInput {
  return { n, raw, parsed: parsePacket(raw) }
}

function textOf(dir: { chunks: { hex: string; gap?: number }[] }): string[] {
  return dir.chunks.map((c) => (c.gap ? `<gap:${c.gap}>` : String.fromCharCode(...(c.hex.match(/../g) ?? []).map((h) => parseInt(h, 16)))))
}

describe('追踪流（Follow Stream）', () => {
  const packets: FollowPacketInput[] = [
    input(1, tcpFrame({ fromA: true, sport: 12345, dport: 8081, seq: 100, flags: 0x02 })),
    input(2, tcpFrame({ fromA: false, sport: 8081, dport: 12345, seq: 500, flags: 0x12 })),
    input(3, tcpFrame({ fromA: true, sport: 12345, dport: 8081, seq: 101, flags: 0x18, payload: str('Hello ') })),
    input(4, tcpFrame({ fromA: true, sport: 12345, dport: 8081, seq: 112, flags: 0x18, payload: str('world') })),
    input(5, tcpFrame({ fromA: true, sport: 12345, dport: 8081, seq: 107, flags: 0x18, payload: str('there') })),
    input(6, tcpFrame({ fromA: true, sport: 12345, dport: 8081, seq: 101, flags: 0x18, payload: str('Hello ') })),
    input(7, tcpFrame({ fromA: false, sport: 8081, dport: 12345, seq: 501, flags: 0x18, payload: str('OK!') })),
    input(8, tcpFrame({ fromA: true, sport: 12345, dport: 8081, seq: 120, flags: 0x18, payload: str('??') }))
  ]

  it('reassembles TCP by sequence, drops retransmissions and marks gaps', () => {
    const stream = buildFollowStream(packets, 4)
    expect(stream).not.toBeNull()
    expect(stream!.transport).toBe('TCP')
    expect(stream!.client).toEqual({ ip: '10.0.0.1', port: 12345 })
    expect(stream!.server).toEqual({ ip: '10.0.0.2', port: 8081 })
    expect(textOf(stream!.a2b)).toEqual(['Hello ', 'there', 'world', '<gap:3>', '??'])
    expect(stream!.a2b.chunks.map((c) => c.n)).toEqual([3, 5, 4, 8, 8])
    expect(stream!.a2b.chunks[0].offset).toBe(0)
    expect(stream!.a2b.chunks[1].offset).toBe(6)
    expect(stream!.a2b.chunks[2].offset).toBe(11)
    expect(stream!.a2b.chunks[3]).toMatchObject({ offset: 16, gap: 3, bytes: 0 })
    expect(stream!.a2b.chunks[4].offset).toBe(19)
    expect(stream!.a2b.bytes).toBe(18)
    expect(textOf(stream!.b2a)).toEqual(['OK!'])
    expect(stream!.b2a.bytes).toBe(3)
    expect(stream!.truncated).toBe(false)
  })

  it('returns null for non TCP/UDP packets', () => {
    const arp = parsePacket(cat([0xff, 0xff, 0xff, 0xff, 0xff, 0xff], MAC_A, [0x08, 0x06], new Uint8Array(28)))
    expect(buildFollowStream([{ n: 1, raw: arp.raw, parsed: arp }], 1)).toBeNull()
    expect(buildFollowStream(packets, 999)).toBeNull()
  })

  it('follows UDP in capture order', () => {
    const udpPackets = [
      input(1, udpFrame({ fromA: true, sport: 40000, dport: 9999, payload: 'one-' })),
      input(2, udpFrame({ fromA: false, sport: 9999, dport: 40000, payload: 'pong' })),
      input(3, udpFrame({ fromA: true, sport: 40000, dport: 9999, payload: 'two' }))
    ]
    const stream = buildFollowStream(udpPackets, 2)
    expect(stream).not.toBeNull()
    expect(stream!.transport).toBe('UDP')
    expect(stream!.client).toEqual({ ip: '10.0.0.1', port: 40000 })
    expect(textOf(stream!.a2b)).toEqual(['one-', 'two'])
    expect(stream!.a2b.chunks.map((c) => c.offset)).toEqual([0, 4])
    expect(textOf(stream!.b2a)).toEqual(['pong'])
  })

  it('truncates stream content at maxBytes', () => {
    const stream = buildFollowStream(packets, 3, 8)
    expect(stream).not.toBeNull()
    expect(stream!.a2b.bytes).toBe(8)
    expect(stream!.truncated).toBe(true)
    expect(textOf(stream!.a2b)).toEqual(['Hello ', 'th'])
  })
})
