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
    openCapture(nodeId: number | null = null): void {
      this.capturePresetNodeId = nodeId
      this.captureMinimized = false
      this.captureDialogVisible = true
    },
    minimizeCapture(): void {
      this.captureMinimized = true
    },
    restoreCapture(): void {
      this.captureMinimized = false
      this.captureDialogVisible = true
    },
    closeCapture(): void {
      this.captureDialogVisible = false
      this.captureMinimized = false
    },
    openNodeCard(x: number, y: number): void {
      this.nodeCard = {
        open: true,
        x: Math.max(12, Math.min(x + 8, window.innerWidth - 320)),
        y: Math.max(12, Math.min(y + 8, window.innerHeight - 420))
      }
    },
    closeNodeCard(): void {
      this.nodeCard.open = false
    }
  }
})
