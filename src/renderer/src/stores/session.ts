import { defineStore } from 'pinia'
import type { ConsoleMode, EveStatusData, EveUser, LoginPayload, ProfileRecord } from '@shared/types'
import { friendlyAuthMessage } from '@shared/auth-message'

interface SessionState {
  ready: boolean
  loggedIn: boolean
  user: EveUser | null
  status: EveStatusData
  profile: ProfileRecord
  authNotice: string
  loginBusy: boolean
}

export const useSessionStore = defineStore('session', {
  state: (): SessionState => ({
    ready: false,
    loggedIn: false,
    user: null,
    status: {},
    profile: { url: '', username: '', password: '', remember: true, consoleMode: 'direct' },
    authNotice: '',
    loginBusy: false
  }),
  getters: {
    displayName: (state): string => state.user?.name || state.user?.username || '',
    serverHost: (state): string => {
      const raw = state.profile.url.trim()
      return raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || '未连接'
    }
  },
  actions: {
    async bootstrap(): Promise<void> {
      try {
        const saved = await window.eve.auth.savedProfile()
        if (saved) {
          this.profile = { ...saved }
        }
      } catch {
        /* 没有历史配置时按首次使用处理 */
      }
      this.ready = true
    },

    async login(payload: LoginPayload): Promise<void> {
      this.loginBusy = true
      try {
        const res = await window.eve.auth.login(payload)
        if (!res.ok) {
          const err = new Error(res.error.message) as Error & { kind?: string }
          err.kind = res.error.kind
          throw err
        }
        this.user = res.data.user
        this.status = res.data.status
        this.loggedIn = true
        this.authNotice = ''
        this.profile = {
          url: payload.url.trim(),
          username: payload.username.trim(),
          password: payload.remember ? payload.password : '',
          remember: payload.remember,
          consoleMode: payload.consoleMode === 'h5-only' ? 'h5-only' : 'direct'
        }
      } finally {
        this.loginBusy = false
      }
    },

    async logout(): Promise<void> {
      try {
        await window.eve.auth.logout()
      } catch {
        /* 忽略登出网络错误 */
      }
      this.loggedIn = false
      this.user = null
      this.status = {}
      this.authNotice = ''
    },

    authLost(message: string): void {
      this.loggedIn = false
      this.user = null
      this.status = {}
      this.authNotice = friendlyAuthMessage(message)
    },

    async refreshStatus(): Promise<void> {
      if (!this.loggedIn) return
      const res = await window.eve.status()
      if (res.ok) {
        this.status = res.data
      } else if (res.error.kind === 'auth') {
        this.authLost(res.error.message)
      }
    },

    setStatus(status: EveStatusData): void {
      this.status = status
    },

    async setConsoleMode(mode: ConsoleMode): Promise<void> {
      const applied = await window.eve.setConsoleMode(mode)
      this.profile = { ...this.profile, consoleMode: applied }
    }
  }
})
