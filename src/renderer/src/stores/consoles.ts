import { defineStore } from 'pinia'
import { ApiFailure, errorMessage } from '@/api'
import type { TermVendor } from '@shared/term-highlight'

export interface ConsoleTargetInput {
  id: number
  name: string
  url: string
  path: string
  vendorHint?: TermVendor
  kind?: 'telnet' | 'vnc' | 'rdp'
  consoleType?: string
  eveHost?: string
}

interface ConsoleState {
  openingNodeId: number | null
}

/** 控制台统一在独立多标签窗口打开，主窗口不再保留底部控制台 */
export const useConsoleStore = defineStore('consoles', {
  state: (): ConsoleState => ({
    openingNodeId: null
  }),
  actions: {
    async open(node: ConsoleTargetInput): Promise<void> {
      if (this.openingNodeId === node.id) return
      this.openingNodeId = node.id
      try {
        const res = await window.eve.openConsoleWindow({
          nodeId: node.id,
          nodeName: node.name,
          url: node.url,
          path: node.path,
          vendorHint: node.vendorHint,
          kind: node.kind,
          consoleType: node.consoleType,
          eveHost: node.eveHost
        })
        if (!res.ok) throw new ApiFailure(res.error)
      } finally {
        this.openingNodeId = null
      }
    },
    closeAll(): void {
      /* 独立窗口标签由窗口自身管理 */
    }
  }
})

export function consoleErrorMessage(err: unknown): string {
  return errorMessage(err)
}
