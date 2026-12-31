import { defineStore } from 'pinia'
import { ApiFailure, errorMessage } from '@/api'
import type { TermVendor } from '@shared/term-highlight'

export interface ConsoleSessionMeta {
  id: string
  nodeId: number
  nodeName: string
  url: string
  path: string
  vendorHint?: TermVendor
  status: 'connected' | 'closed'
  reason?: string
  createdAt: number
  kind?: 'telnet' | 'vnc' | 'rdp'
  consoleType?: string
  eveHost?: string
  transport?: 'telnet' | 'h5-telnet' | 'vnc' | 'rdp'
  connectUrl?: string
}

interface ConsoleState {
  sessions: ConsoleSessionMeta[]
  activeId: string
  visible: boolean
  height: number
  openingNodeId: number | null
}

export const useConsoleStore = defineStore('consoles', {
  state: (): ConsoleState => ({
    sessions: [],
    activeId: '',
    visible: false,
    height: 248,
    openingNodeId: null
  }),
  getters: {
    activeSession(state): ConsoleSessionMeta | null {
      return state.sessions.find((session) => session.id === state.activeId) ?? null
    }
  },
  actions: {
    async open(node: {
      id: number
      name: string
      url: string
      path: string
      vendorHint?: TermVendor
      kind?: 'telnet' | 'vnc' | 'rdp'
      consoleType?: string
      eveHost?: string
    }): Promise<void> {
      const existing = this.sessions.find(
        (session) =>
          session.nodeId === node.id && session.path === node.path && session.status === 'connected'
      )
      if (existing) {
        this.activeId = existing.id
        this.visible = true
        return
      }
      if (this.openingNodeId === node.id) return
      this.openingNodeId = node.id
      try {
        const res = await window.eve.console.open(
          {
            nodeId: node.id,
            nodeName: node.name,
            url: node.url,
            path: node.path,
            vendorHint: node.vendorHint,
            kind: node.kind,
            consoleType: node.consoleType,
            eveHost: node.eveHost
          },
          120,
          32
        )
        if (!res.ok) {
          throw new ApiFailure(res.error)
        }
        const meta: ConsoleSessionMeta = {
          id: res.data.sessionId,
          nodeId: node.id,
          nodeName: node.name,
          url: node.url,
          path: node.path,
          vendorHint: node.vendorHint,
          status: 'connected',
          createdAt: Date.now(),
          kind: node.kind,
          consoleType: node.consoleType,
          eveHost: node.eveHost,
          transport: res.data.transport || 'telnet',
          connectUrl: res.data.connectUrl
        }
        this.sessions.push(meta)
        this.activeId = meta.id
        this.visible = true
      } finally {
        this.openingNodeId = null
      }
    },

    async reconnect(sessionId: string): Promise<void> {
      const stale = this.sessions.find((session) => session.id === sessionId)
      if (!stale) return
      const target = {
        id: stale.nodeId,
        name: stale.nodeName,
        url: stale.url,
        path: stale.path,
        vendorHint: stale.vendorHint,
        kind: stale.kind,
        consoleType: stale.consoleType,
        eveHost: stale.eveHost
      }
      this.remove(stale.id)
      try {
        await this.open(target)
      } catch (err) {
        throw new Error(errorMessage(err))
      }
    },

    markClosed(sessionId: string, reason?: string): void {
      const session = this.sessions.find((item) => item.id === sessionId)
      if (!session) return
      session.status = 'closed'
      session.reason = reason
    },

    remove(sessionId: string): void {
      const session = this.sessions.find((item) => item.id === sessionId)
      if (!session) return
      if (session.status === 'connected') {
        try {
          window.eve.console.close(sessionId)
        } catch {
          /* 忽略关闭失败 */
        }
      }
      this.sessions = this.sessions.filter((item) => item.id !== sessionId)
      if (this.activeId === sessionId) {
        const last = this.sessions[this.sessions.length - 1]
        this.activeId = last ? last.id : ''
      }
      if (!this.sessions.length) this.visible = false
    },

    closeAll(): void {
      for (const session of this.sessions) {
        if (session.status === 'connected') {
          try {
            window.eve.console.close(session.id)
          } catch {
            /* 忽略 */
          }
        }
      }
      this.sessions = []
      this.activeId = ''
      this.visible = false
    },

    setActive(sessionId: string): void {
      this.activeId = sessionId
    },

    setVisible(visible: boolean): void {
      this.visible = visible
    },

    setHeight(height: number): void {
      this.height = height
    }
  }
})
