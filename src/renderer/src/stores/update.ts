import { defineStore } from 'pinia'
import type {
  LocalInstallPickResult,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgress,
  UpdateSourceInfo
} from '@shared/types'

interface UpdateState {
  result: UpdateCheckResult | null
  source: UpdateSourceInfo | null
  checking: boolean
  error: string
  progress: UpdateProgress | null
  installing: boolean
  message: string
  lastCheckedAt: number
  initialized: boolean
  dialogVisible: boolean
  aboutVisible: boolean
}

let offProgress: (() => void) | null = null
let checkPromise: Promise<void> | null = null

function errText(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err ?? '未知错误')
}

export const useUpdateStore = defineStore('update', {
  state: (): UpdateState => ({
    result: null,
    source: null,
    checking: false,
    error: '',
    progress: null,
    installing: false,
    message: '',
    lastCheckedAt: 0,
    initialized: false,
    dialogVisible: false,
    aboutVisible: false
  }),
  getters: {
    available(state): boolean {
      return Boolean(state.result?.available && state.result.manifest)
    },
    availableVersion(state): string {
      return state.result?.available ? state.result.manifest?.version || '' : ''
    },
    canInstall(state): boolean {
      const r = state.result
      const m = r?.manifest
      return Boolean(
        r?.available &&
          r.signatureVerified &&
          m?.sha512 &&
          !state.installing &&
          !state.checking
      )
    },
    releaseUrl(state): string {
      const manifestUrl = state.result?.manifest?.releaseUrl
      if (manifestUrl) return manifestUrl
      const base = state.source?.officialUrl || state.result?.officialUrl || ''
      return base ? `${base.replace(/\/+$/, '')}/releases` : ''
    }
  },
  actions: {
    /** 启动后静默初始化：读取更新源并检查一次；失败不打扰用户 */
    init(): void {
      if (this.initialized) return
      this.initialized = true
      if (!offProgress) {
        offProgress = window.eve.updater.onProgress((progress) => {
          this.progress = progress
        })
      }
      void window.eve.updater
        .source()
        .then((info) => {
          this.source = info
        })
        .catch(() => undefined)
      void this.check(true)
    },
    async check(silent = false): Promise<void> {
      if (this.checking) return checkPromise ?? undefined
      this.checking = true
      if (!silent) this.error = ''
      checkPromise = (async () => {
        try {
          const res = await window.eve.updater.check()
          this.result = res
          this.error = ''
          this.lastCheckedAt = Date.now()
        } catch (err) {
          this.error = errText(err)
          if (!silent) this.result = null
        } finally {
          this.checking = false
          checkPromise = null
        }
      })()
      await checkPromise
    },
    async install(): Promise<void> {
      if (this.installing || !this.canInstall) return
      this.installing = true
      this.message = ''
      this.progress = null
      try {
        const res: UpdateInstallResult = await window.eve.updater.install()
        if (!res.ok) {
          this.message = `更新失败：${res.error || '未知错误'}`
          this.installing = false
          return
        }
        this.message = '安装包已通过校验，应用即将退出并自动完成升级。'
      } catch (err) {
        this.message = `更新失败：${errText(err)}`
        this.installing = false
      }
    },
    async pickLocalInstaller(): Promise<void> {
      if (this.installing || !this.canInstall) return
      this.installing = true
      this.message = ''
      this.progress = null
      try {
        const res: LocalInstallPickResult = await window.eve.updater.pickAndInstallLocal()
        if (res.canceled) {
          this.installing = false
          return
        }
        if (!res.ok) {
          this.message = `更新失败：${res.error || '本地安装包校验失败'}`
          this.installing = false
          return
        }
        this.message = '本地安装包已通过官方校验，应用即将退出并自动完成升级。'
      } catch (err) {
        this.message = `更新失败：${errText(err)}`
        this.installing = false
      }
    },
    async openExternal(url: string): Promise<void> {
      if (!url) return
      try {
        await window.eve.updater.openExternal(url)
      } catch {
        /* 忽略非法或不可打开的链接 */
      }
    },
    openCenter(): void {
      this.dialogVisible = true
      if (!this.result && !this.checking) void this.check()
    },
    openAbout(): void {
      this.aboutVisible = true
    },
    reset(): void {
      this.result = null
      this.error = ''
      this.progress = null
      this.message = ''
      this.installing = false
    }
  }
})
