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
  capturePresetNodeId: number | null
}

export const useUiStore = defineStore('ui', {
  state: (): UiState => ({
    sidebarCollapsed: readFlag(SIDEBAR_KEY),
    captureDialogVisible: false,
    capturePresetNodeId: null
  }),
  actions: {
    toggleSidebar(): void {
      this.sidebarCollapsed = !this.sidebarCollapsed
      writeFlag(SIDEBAR_KEY, this.sidebarCollapsed)
    },
    openCapture(nodeId: number | null = null): void {
      this.capturePresetNodeId = nodeId
      this.captureDialogVisible = true
    },
    closeCapture(): void {
      this.captureDialogVisible = false
    }
  }
})
