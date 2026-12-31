import { describe, expect, it } from 'vitest'
import { mapTrafficMatches } from '../src/shared/traffic-map'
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
