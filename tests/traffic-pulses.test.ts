import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTrafficStore } from '../src/renderer/src/stores/traffic'
import { useWorkspaceStore } from '../src/renderer/src/stores/workspace'
import type { ParsedPacket } from '../src/shared/packet-core'
import { replyColorOf } from '../src/shared/traffic-map'

function icmpPacket(info: string, srcMac: string, dstMac: string): ParsedPacket {
  return { protocol: 'ICMP', appProtocol: 'ICMP', transport: 'ICMP', info, srcMac, dstMac } as ParsedPacket
}

describe('capture packets create one flow pulse each', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const workspace = useWorkspaceStore()
    workspace.labPath = '/lab.unl'
    workspace.snapshot = {
      meta: { id: 'lab-uuid' },
      topology: [
        {
          source: 'node1',
          source_type: 'node',
          source_label: 'Gi0/0',
          source_interfaceId: 1,
          destination: 'node2',
          destination_type: 'node',
          destination_label: 'Gi0/0',
          destination_interfaceId: 1,
          network_id: 1
        }
      ]
    } as never
  })

  it('shows exactly 5 request pulses and 5 reply pulses for a 5-ping run', () => {
    const traffic = useTrafficStore()
    traffic.enabled = true
    traffic.filters = [
      { uuid: 'r-icmp', title: 'icmp', expr: 'icmp', color: '#38bdf8', enabled: 1, timeout: 5000 }
    ]
    traffic.ifaceNames = { 1: { '1': 'Gi0/0' }, 2: { '1': 'Gi0/0' } }

    const local = 'aa:aa:aa:aa:aa:01'
    const peer = 'bb:bb:bb:bb:bb:02'
    // 先发一帧 ARP 广播学习本端 MAC
    traffic.onCapturedPacket(
      1,
      1,
      { protocol: 'ARP', appProtocol: 'ARP', transport: '', info: 'Who has 10.0.0.2?', srcMac: local, dstMac: 'ff:ff:ff:ff:ff:ff' } as ParsedPacket
    )
    traffic.pulses = []
    for (let i = 0; i < 5; i++) {
      traffic.onCapturedPacket(1, 1, icmpPacket('Echo (ping) request id=1, seq=' + i, local, peer))
      traffic.onCapturedPacket(1, 1, icmpPacket('Echo (ping) reply id=1, seq=' + i, peer, local))
    }
    expect(traffic.pulses).toHaveLength(10)
    const requests = traffic.pulses.filter((p) => p.phase === 'request')
    const replies = traffic.pulses.filter((p) => p.phase === 'reply')
    expect(requests).toHaveLength(5)
    expect(replies).toHaveLength(5)
    expect(requests.every((p) => p.color === '#38bdf8')).toBe(true)
    expect(replies.every((p) => p.color === replyColorOf('#38bdf8'))).toBe(true)
    expect(traffic.pulses.every((p) => p.ruleUuid === 'r-icmp')).toBe(true)
  })
})
