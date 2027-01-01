import { describe, expect, it } from 'vitest'
import { createTrafficActivityTracker, mapTrafficMatches } from '../src/shared/traffic-map'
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
      color: '#f00'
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
})
