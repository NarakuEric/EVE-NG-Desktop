import { describe, expect, it } from 'vitest'
import {
  annotateTrafficPhases,
  CAPTURE_PACKET_IDLE_MS,
  classifyPacketPhase,
  createEvePacketCounter,
  createPacketFlowTracker,
  createTrafficActivityTracker,
  mapTrafficMatches,
  replyColorOf,
  type TrafficFlow
} from '../src/shared/traffic-map'
import type { ParsedPacket } from '../src/shared/packet-core'
import type { EveTopoLink } from '../src/shared/types'

const topology: EveTopoLink[] = [
  {
    source: 'node1',
    source_type: 'node',
    source_label: 'e0/0',
    source_interfaceId: 1,
    destination: 'node2',
    destination_type: 'node',
    destination_label: 'e0/0',
    destination_interfaceId: 2,
    network_id: 51
  },
  {
    source: 'node2',
    source_type: 'node',
    source_label: 'e0/1',
    source_interfaceId: 3,
    destination: 'network3',
    destination_type: 'network',
    destination_label: '',
    network_id: 3
  }
]

const ifaceNames: Record<number, Record<string, string>> = {
  1: { '1': 'e0/0' },
  2: { '2': 'e0/0', '3': 'e0/1' }
}

describe('traffic match mapping', () => {
  it('maps an ingress interface hit to a directed point-to-point link', () => {
    const flows = mapTrafficMatches(
      [{ nodeId: 2, ifaceId: '2', filters: [{ uuid: 'f1', packets: 5, bytes: 300, color: '#f00', title: 'bgp' }] }],
      topology,
      ifaceNames
    )
    expect(flows).toHaveLength(1)
    expect(flows[0]).toMatchObject({
      ingressNodeId: 2,
      ingressIface: 'e0/0',
      egressNodeId: 1,
      egressIface: 'e0/0',
      color: '#f00',
      ruleUuid: 'f1',
      hitKey: '2|2|f1'
    })
  })

  it('marks shared-network links as undirected', () => {
    const flows = mapTrafficMatches(
      [{ nodeId: 2, ifaceId: '3', filters: [{ uuid: 'f2', packets: 2, bytes: 120, color: '', title: '' }] }],
      topology,
      ifaceNames,
      { f2: '#0f8b8d' }
    )
    expect(flows).toHaveLength(1)
    expect(flows[0].egressNodeId).toBe(0)
    expect(flows[0].color).toBe('#0f8b8d')
  })

  it('ignores unmatched hits', () => {
    const flows = mapTrafficMatches(
      [{ nodeId: 9, ifaceId: '1', filters: [{ uuid: 'f1', packets: 1, bytes: 60, color: '', title: '' }] }],
      topology,
      ifaceNames
    )
    expect(flows).toHaveLength(0)
  })
})

const hit = (packets: number, bytes = packets * 60) => [
  { nodeId: 2, ifaceId: '2', filters: [{ uuid: 'f1', packets, bytes, color: '#38bdf8', title: 'icmp' }] }
]

describe('traffic activity tracker', () => {
  it('keeps a hit alive only while counters keep growing', () => {
    const tracker = createTrafficActivityTracker(2500)
    const t0 = 1000
    expect(tracker.push(hit(1), t0)).toHaveLength(1)

    // 计数增长：续期
    expect(tracker.push(hit(2), t0 + 1000)).toHaveLength(1)
    // 计数不变：不续期（仍保留到首次增长后的 TTL）
    expect(tracker.push(hit(2), t0 + 2000)).toHaveLength(1)
    expect(tracker.active(t0 + 1000 + 2500)).toHaveLength(0)
  })

  it('drops flows after traffic stops even if EVE keeps pushing the same counters', () => {
    const tracker = createTrafficActivityTracker(2500)
    const t0 = 5000
    tracker.push(hit(3), t0)
    tracker.push(hit(3), t0 + 1000)
    tracker.push(hit(3), t0 + 2000)
    // 最后一次增长在 t0，经过 TTL 后不再活跃
    expect(tracker.nextExpiry(t0 + 1000)).toBe(t0 + 2500)
    expect(tracker.active(t0 + 2499)).toHaveLength(1)
    expect(tracker.active(t0 + 2500)).toHaveLength(0)
  })

  it('does not mark zero-count snapshots as active', () => {
    const tracker = createTrafficActivityTracker(2500)
    expect(tracker.push(hit(0, 0), 1000)).toHaveLength(0)
    expect(tracker.nextExpiry(1000)).toBeNull()
    // 出现计数后开始活跃
    expect(tracker.push(hit(1), 2000)).toHaveLength(1)
  })

  it('treats a counter reset (rule re-activated) as fresh activity', () => {
    const tracker = createTrafficActivityTracker(2500)
    tracker.push(hit(5), 1000)
    const reset = tracker.push(hit(1), 4000)
    expect(reset).toHaveLength(1)
    expect(reset[0].filters[0].packets).toBe(1)
    expect(tracker.active(4000 + 2499)).toHaveLength(1)
  })

  it('honors the rule timeout (ms) as the flow highlight lifetime', () => {
    const tracker = createTrafficActivityTracker(2500)
    const timed = (packets: number) => [
      {
        nodeId: 2,
        ifaceId: '2',
        filters: [{ uuid: 'f1', packets, bytes: packets * 60, color: '#38bdf8', title: 'icmp', timeout: 5000 }]
      }
    ]
    const t0 = 1000
    expect(tracker.push(timed(1), t0)).toHaveLength(1)
    // 规则 timeout=5000 时，超过默认的 2.5s 仍然保持活跃
    expect(tracker.active(t0 + 4000)).toHaveLength(1)
    expect(tracker.nextExpiry(t0)).toBe(t0 + 5000)
    expect(tracker.active(t0 + 5000)).toHaveLength(0)
    // 期间有新命中则重新计时
    tracker.push(timed(2), t0 + 3000)
    expect(tracker.active(t0 + 7000)).toHaveLength(1)
    expect(tracker.active(t0 + 8000)).toHaveLength(0)
  })
})

const flow = (over: Partial<TrafficFlow> = {}): TrafficFlow => ({
  ingressNodeId: 1,
  ingressIface: 'e0/0',
  egressNodeId: 2,
  egressIface: 'e0/0',
  color: '#38bdf8',
  title: 'icmp',
  packets: 3,
  ...over
})

describe('traffic phase annotation', () => {
  it('marks the first-seen direction as request and its opposite as reply with a shifted color', () => {
    const flows = annotateTrafficPhases(
      [flow({ ingressNodeId: 2, egressNodeId: 1 }), flow({ ingressNodeId: 1, egressNodeId: 2 })],
      { '1|e0/0': 2000, '2|e0/0': 1500 }
    )
    const from2 = flows.find((f) => f.ingressNodeId === 2)!
    const from1 = flows.find((f) => f.ingressNodeId === 1)!
    expect(from2.phase).toBe('request')
    expect(from2.color).toBe('#38bdf8')
    expect(from1.phase).toBe('reply')
    expect(from1.color).toBe(replyColorOf('#38bdf8'))
    expect(from1.color).not.toBe('#38bdf8')
  })

  it('breaks a same-snapshot tie by packet count, then by lower node id', () => {
    const byPackets = annotateTrafficPhases([
      flow({ ingressNodeId: 1, egressNodeId: 2, packets: 2 }),
      flow({ ingressNodeId: 2, egressNodeId: 1, packets: 5 })
    ])
    expect(byPackets.find((f) => f.ingressNodeId === 2)!.phase).toBe('request')
    expect(byPackets.find((f) => f.ingressNodeId === 1)!.phase).toBe('reply')

    const byNode = annotateTrafficPhases([
      flow({ ingressNodeId: 2, egressNodeId: 1 }),
      flow({ ingressNodeId: 1, egressNodeId: 2 })
    ])
    expect(byNode.find((f) => f.ingressNodeId === 1)!.phase).toBe('request')
    expect(byNode.find((f) => f.ingressNodeId === 2)!.phase).toBe('reply')
  })

  it('keeps a single direction as request and leaves undirected flows untouched', () => {
    const single = annotateTrafficPhases([flow()])
    expect(single[0]).toMatchObject({ phase: 'request', color: '#38bdf8' })

    const shared = annotateTrafficPhases([flow({ egressNodeId: 0, egressIface: '' })])
    expect(shared[0].phase).toBe('request')
    expect(shared[0].color).toBe('#38bdf8')
  })

  it('derives a distinct but valid reply color from the rule color', () => {
    const reply = replyColorOf('#38bdf8')
    expect(reply).toMatch(/^#[0-9a-f]{6}$/)
    expect(reply).not.toBe('#38bdf8')
    expect(replyColorOf('#38bdf8')).toBe(reply)
    expect(replyColorOf('not-a-color')).toBe('#fb7185')
  })

  it('prefers a custom reply color override for reply flows', () => {
    const mapped = mapTrafficMatches(
      [{ nodeId: 1, ifaceId: '1', filters: [{ uuid: 'f1', packets: 3, bytes: 180, color: '#38bdf8', title: 'icmp' }] }],
      topology,
      ifaceNames,
      {},
      { f1: '#ff8800' }
    )
    expect(mapped[0].replyColor).toBe('#ff8800')

    const flows = annotateTrafficPhases(
      [
        flow({ ingressNodeId: 1, egressNodeId: 2, replyColor: '#ff8800' }),
        flow({ ingressNodeId: 2, egressNodeId: 1, replyColor: '#ff8800' })
      ],
      { '2|e0/0': 1500, '1|e0/0': 2000 }
    )
    const from2 = flows.find((f) => f.ingressNodeId === 2)!
    const from1 = flows.find((f) => f.ingressNodeId === 1)!
    expect(from2.phase).toBe('request')
    expect(from2.color).toBe('#38bdf8')
    expect(from1.phase).toBe('reply')
    expect(from1.color).toBe('#ff8800')
  })
})

describe('packet phase classification', () => {
  const packet = (over: Partial<ParsedPacket>): Partial<ParsedPacket> => ({
    protocol: 'ICMP',
    transport: 'ICMP',
    info: 'Echo (ping) request  id=0x0001, seq=1/256, ttl=255',
    ...over
  })

  it('classifies ICMP echo request / reply', () => {
    expect(classifyPacketPhase(packet({}))).toBe('request')
    expect(classifyPacketPhase(packet({ info: 'Echo (ping) reply    id=0x0001, seq=1/256, ttl=255' }))).toBe('reply')
    expect(classifyPacketPhase(packet({ info: 'Destination unreachable (Port unreachable)' }))).toBe('reply')
  })

  it('classifies TCP SYN / SYN-ACK, ARP and DNS by flags and ports', () => {
    expect(classifyPacketPhase({ protocol: 'TCP', transport: 'TCP', tcpFlags: 0x02 })).toBe('request')
    expect(classifyPacketPhase({ protocol: 'TCP', transport: 'TCP', tcpFlags: 0x12 })).toBe('reply')
    expect(classifyPacketPhase({ protocol: 'ARP', info: 'Who has 192.168.1.1? Tell 192.168.1.2' })).toBe('request')
    expect(classifyPacketPhase({ protocol: 'ARP', info: '192.168.1.1 is at aa:bb:cc:dd:ee:ff' })).toBe('reply')
    expect(classifyPacketPhase({ protocol: 'UDP', appProtocol: 'DNS', srcPort: 40000, dstPort: 53 })).toBe('request')
    expect(classifyPacketPhase({ protocol: 'UDP', appProtocol: 'DNS', srcPort: 53, dstPort: 40000 })).toBe('reply')
    expect(classifyPacketPhase(undefined)).toBe('request')
  })
})

describe('packet flow tracker (packet-driven flow lifetime)', () => {
  it('keeps a flow alive as long as packets keep arriving, no matter how long', () => {
    const tracker = createPacketFlowTracker<string>(CAPTURE_PACKET_IDLE_MS)
    // 报文每 500ms 到达一次，持续 60 秒：流光必须一直保持（不再有固定 4 秒上限）
    let now = 1000
    for (let i = 0; i < 120; i++) {
      tracker.touch('link-a', 'icmp', now)
      now += 500
      expect(tracker.active(now)).toEqual(['icmp'])
    }
    expect(tracker.prune(now)).toBe(1)
    expect(tracker.size).toBe(1)
  })

  it('removes the flow right after packets stop for the idle window', () => {
    const tracker = createPacketFlowTracker<string>(CAPTURE_PACKET_IDLE_MS)
    tracker.touch('link-a', 'icmp', 1000)
    expect(tracker.active(1000 + CAPTURE_PACKET_IDLE_MS - 1)).toEqual(['icmp'])
    expect(tracker.active(1000 + CAPTURE_PACKET_IDLE_MS)).toEqual([])
    expect(tracker.size).toBe(0)

    // 再次收到报文重新点亮，停止后同样熄灭
    tracker.touch('link-a', 'icmp', 5000)
    expect(tracker.prune(5000)).toBe(1)
    expect(tracker.prune(5000 + CAPTURE_PACKET_IDLE_MS)).toBe(0)
  })

  it('tracks independent flows and reports the earliest expiry', () => {
    const tracker = createPacketFlowTracker<string>(CAPTURE_PACKET_IDLE_MS)
    tracker.touch('a', 'request', 1000)
    tracker.touch('b', 'reply', 1600)
    expect(tracker.nextExpiry(1000)).toBe(1000 + CAPTURE_PACKET_IDLE_MS)
    // a 过期后 b 仍然活跃，且下一次过期时间顺延到 b
    const now = 1000 + CAPTURE_PACKET_IDLE_MS
    expect(tracker.active(now)).toEqual(['reply'])
    expect(tracker.nextExpiry(now)).toBe(1600 + CAPTURE_PACKET_IDLE_MS)
    tracker.clear()
    expect(tracker.size).toBe(0)
    expect(tracker.nextExpiry(now)).toBeNull()
  })
})


describe('EVE cumulative packet counter (per-packet flow pulses)', () => {
  const hit = (uuid: string, packets: number, nodeId = 1, ifaceId = '0') => ({
    nodeId,
    ifaceId,
    filters: [{ uuid, packets, bytes: packets * 100, color: '#38bdf8', title: uuid }]
  })

  it('emits the exact packet count for a fresh rule burst', () => {
    const counter = createEvePacketCounter(12, 40)
    const first = counter.push([hit('icmp', 5)])
    expect(first).toEqual([{ hitKey: '1|0|icmp', count: 5 }])
  })

  it('only emits the grew amount between consecutive frames', () => {
    const counter = createEvePacketCounter(12, 40)
    counter.push([hit('icmp', 5)])
    expect(counter.push([hit('icmp', 5)])).toEqual([])
    expect(counter.push([hit('icmp', 8)])).toEqual([{ hitKey: '1|0|icmp', count: 3 }])
    // 不同接口 / 规则分别计数
    const multi = counter.push([hit('icmp', 10), hit('arp', 4, 2, '1')])
    expect(multi).toEqual([
      { hitKey: '1|0|icmp', count: 2 },
      { hitKey: '2|1|arp', count: 4 }
    ])
  })

  it('caps historical counts on first sight and treats a smaller counter as reset', () => {
    const counter = createEvePacketCounter(12, 40)
    expect(counter.push([hit('icmp', 148)])).toEqual([{ hitKey: '1|0|icmp', count: 12 }])
    expect(counter.push([hit('icmp', 5)])).toEqual([{ hitKey: '1|0|icmp', count: 5 }])
    counter.push([hit('icmp', 200)])
    expect(counter.push([hit('icmp', 210)])).toEqual([{ hitKey: '1|0|icmp', count: 10 }])
    counter.clear()
    expect(counter.push([hit('icmp', 3)])).toEqual([{ hitKey: '1|0|icmp', count: 3 }])
  })
})
