import { defineStore } from 'pinia'
import { mapTrafficMatches, type TrafficMatchLike } from '@shared/traffic-map'
import { useWorkspaceStore } from './workspace'

const STORAGE_KEY = 'eve-desktop.trafficFlow.v1'
let offMatches: (() => void) | null = null

interface TrafficState {
  enabled: boolean
  matches: TrafficMatchLike[]
  filterColors: Record<string, string>
  ifaceNames: Record<number, Record<string, string>>
  version: number
}

function readEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export const useTrafficStore = defineStore('traffic', {
  state: (): TrafficState => ({
    enabled: readEnabled(),
    matches: [],
    filterColors: {},
    ifaceNames: {},
    version: 0
  }),
  getters: {
    flows(state) {
      const workspace = useWorkspaceStore()
      return mapTrafficMatches(
        state.matches,
        workspace.snapshot?.topology ?? [],
        state.ifaceNames,
        state.filterColors
      )
    }
  },
  actions: {
    async sync(): Promise<void> {
      if (offMatches) {
        offMatches()
        offMatches = null
      }
      const workspace = useWorkspaceStore()
      if (!this.enabled || !workspace.labPath) {
        await window.eve.traffic.stop().catch(() => undefined)
        this.matches = []
        return
      }
      offMatches = window.eve.traffic.onMatches((matches) => {
        this.matches = matches
        this.version += 1
      })
      await window.eve.traffic.start().catch(() => undefined)
      const labPath = workspace.labPath
      const [filters, nodes] = await Promise.all([
        window.eve.traffic.filters(labPath),
        window.eve.labNodes(labPath)
      ])
      if (!this.enabled || workspace.labPath !== labPath) return
      this.filterColors = filters.ok
        ? Object.fromEntries(filters.data.filter((f) => f.color).map((f) => [f.uuid, f.color]))
        : {}
      const names: Record<number, Record<string, string>> = {}
      for (const node of nodes.ok ? nodes.data : []) {
        const ifaces = await window.eve.nodeInterfaces(labPath, node.id)
        if (!ifaces.ok || workspace.labPath !== labPath) continue
        const map: Record<string, string> = {}
        for (const iface of ifaces.data) map[String(iface.id)] = iface.name
        names[node.id] = map
      }
      this.ifaceNames = names
      this.version += 1
    },
    async toggle(): Promise<void> {
      this.enabled = !this.enabled
      try {
        localStorage.setItem(STORAGE_KEY, this.enabled ? '1' : '0')
      } catch {
        /* 忽略本地存储不可用 */
      }
      await this.sync()
    },
    dispose(): void {
      offMatches?.()
      offMatches = null
      void window.eve.traffic.stop().catch(() => undefined)
    }
  }
})
