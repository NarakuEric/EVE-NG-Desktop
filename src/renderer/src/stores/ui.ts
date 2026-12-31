import { defineStore } from 'pinia'

const SIDEBAR_KEY = 'eve-desktop.sidebarCollapsed'

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0')
  } catch {
    /* 存储不可用时仅本次会话生效 */
  }
}

interface UiState {
  sidebarCollapsed: boolean
  captureDialogVisible: boolean
  captureMinimized: boolean
  capturePresetNodeId: number | null
  nodeCard: { open: boolean; x: number; y: number }
}

export const useUiStore = defineStore('ui', {
  state: (): UiState => ({
    sidebarCollapsed: readFlag(SIDEBAR_KEY),
    captureDialogVisible: false,
    captureMinimized: false,
    capturePresetNodeId: null,
    nodeCard: { open: false, x: 0, y: 0 }
  }),
  actions: {
    toggleSidebar(): void {
      this.sidebarCollapsed = !this.sidebarCollapsed
      writeFlag(SIDEBAR_KEY, this.sidebarCollapsed)
    },
    openCapture(
      nodeId: number | null = null,
      nodeName?: string,
      ifaceId?: number | null,
      ifaceName?: string
    ): void {
      this.capturePresetNodeId = nodeId
      this.captureMinimized = false
      this.captureDialogVisible = true
      void window.eve.captureWindow.open({
        nodeId: nodeId ?? undefined,
        nodeName,
        ifaceId: ifaceId ?? undefined,
        ifaceName
      })
    },
    minimizeCapture(): void {
      this.captureMinimized = true
      void window.eve.captureWindow.minimizeToCapsule()
    },
    restoreCapture(): void {
      this.captureMinimized = false
      this.captureDialogVisible = true
      void window.eve.captureWindow.restore()
    },
    closeCapture(): void {
      this.captureDialogVisible = false
      this.captureMinimized = false
      window.eve.captureWindow.close()
    },
    openNodeCard(x: number, y: number): void {
      const cardW = 290
      const cardH = Math.min(window.innerHeight * 0.72, 600)
      let left = x + 24
      if (left + cardW + 16 > window.innerWidth) left = x - cardW - 24
      const top = Math.max(12, Math.min(y - 28, window.innerHeight - cardH - 16))
      this.nodeCard = {
        open: true,
        x: Math.max(12, left),
        y: top
      }
    },
    closeNodeCard(): void {
      this.nodeCard.open = false
    }
  }
})
