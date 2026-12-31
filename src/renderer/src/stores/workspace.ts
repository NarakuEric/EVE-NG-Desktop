import { defineStore } from 'pinia'
import type {
  EveFolderEntry,
  EveLabEntry,
  EveNode,
  LabSnapshot,
  NodeAction
} from '@shared/types'
import { ApiFailure, errorMessage, unwrap } from '@/api'
import { useSessionStore } from '@/stores/session'
import { configKeyOf } from '@shared/normalize'

const POLL_INTERVAL = 3000

interface WorkspaceState {
  homeFolder: string
  folderPath: string
  folders: EveFolderEntry[]
  labs: EveLabEntry[]
  folderLoading: boolean
  folderError: string

  labPath: string
  snapshot: LabSnapshot | null
  labLoading: boolean
  labError: string
  structureVersion: number
  selectedNodeId: number | null
  actionBusy: string
  nodesRefreshing: boolean
  /** 拖动节点/网络写回 EVE 的状态（失败时用于错误提示与回滚） */
  positionStatus: 'idle' | 'saving' | 'saved' | 'error'
  positionMessage: string
}

let pollHandle: ReturnType<typeof setInterval> | null = null
let folderSeq = 0
let labSeq = 0
// 节点刷新串行化：轮询与操作后的强制刷新不会相互覆盖，也不会被 nodesRefreshing 直接丢弃
let refreshChain: Promise<void> = Promise.resolve()
let refreshPending = 0
// 位置写回串行队列：连续拖动多个节点/网络时按顺序提交，避免互相覆盖
let positionChain: Promise<void> = Promise.resolve()

function enqueuePositionTask(task: () => Promise<void>): Promise<void> {
  const run = positionChain.then(task, task)
  positionChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

function nowTime(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function cleanPath(path: string): string {
  const joined = String(path ?? '')
    .split('/')
    .filter(Boolean)
    .join('/')
  return joined ? `/${joined}` : '/'
}

export function parentPath(path: string): string {
  const parts = cleanPath(path).split('/').filter(Boolean)
  parts.pop()
  return parts.length ? `/${parts.join('/')}` : '/'
}

export const useWorkspaceStore = defineStore('workspace', {
  state: (): WorkspaceState => ({
    homeFolder: '/EVE-NG_Lab_Desktop',
    folderPath: '/',
    folders: [],
    labs: [],
    folderLoading: false,
    folderError: '',
    labPath: '',
    snapshot: null,
    labLoading: false,
    labError: '',
    structureVersion: 0,
    selectedNodeId: null,
    actionBusy: '',
    nodesRefreshing: false,
    positionStatus: 'idle',
    positionMessage: ''
  }),
  getters: {
    selectedNode(state): EveNode | null {
      if (state.selectedNodeId === null || !state.snapshot) return null
      return state.snapshot.nodes.find((node) => node.id === state.selectedNodeId) ?? null
    },
    totalNodes(state): number {
      return state.snapshot?.nodes.length ?? 0
    },
    runningNodes(): number {
      return this.snapshot?.nodes.filter((node) => node.status === 2).length ?? 0
    },
    startingNodes(): number {
      return this.snapshot?.nodes.filter((node) => node.status === 1).length ?? 0
    },
    stoppedNodes(): number {
      return this.snapshot?.nodes.filter((node) => node.status === 0).length ?? 0
    },
    totalLinks(state): number {
      return state.snapshot?.topology.length ?? 0
    },
    totalNetworks(state): number {
      return state.snapshot?.networks.length ?? 0
    }
  },
  actions: {
    async initWorkspace(): Promise<void> {
      const session = useSessionStore()
      // EVE 的 /auth.folder 记录的是账号「上次停留的目录」，并不固定；
      // 桌面端默认进入约定的 /EVE-NG_Lab_Desktop，不存在时再退回用户目录与根目录。
      const preferred = '/EVE-NG_Lab_Desktop'
      const userFolder = cleanPath(session.user?.folder || '/')
      const candidates = Array.from(new Set([preferred, userFolder, '/']))
      for (const candidate of candidates) {
        const ok = await this.openFolder(candidate)
        if (ok) {
          this.homeFolder = candidate
          return
        }
        if (!session.loggedIn) return
      }
    },

    async openFolder(path: string): Promise<boolean> {
      const target = cleanPath(path)
      const seq = ++folderSeq
      this.folderPath = target
      this.folderLoading = true
      this.folderError = ''
      try {
        const listing = await unwrap(window.eve.folder(target))
        if (seq !== folderSeq) return false
        this.folders = listing.folders
        this.labs = listing.labs
        return true
      } catch (err) {
        if (seq !== folderSeq) return false
        this.folders = []
        this.labs = []
        this.folderError = errorMessage(err)
        return false
      } finally {
        if (seq === folderSeq) this.folderLoading = false
      }
    },

    async refreshFolder(): Promise<void> {
      await this.openFolder(this.folderPath)
    },

    async openLab(path: string): Promise<void> {
      this.labPath = path
      this.snapshot = null
      this.labError = ''
      this.selectedNodeId = null
      this.actionBusy = ''
      this.positionStatus = 'idle'
      this.positionMessage = ''
      await this.loadLabSnapshot()
      this.startPolling()
    },

    async loadLabSnapshot(): Promise<void> {
      if (!this.labPath) return
      const seq = ++labSeq
      this.labLoading = true
      this.labError = ''
      try {
        const snapshot = await unwrap(window.eve.labSnapshot(this.labPath))
        if (seq !== labSeq) return
        this.snapshot = snapshot
        this.structureVersion += 1
        if (
          this.selectedNodeId !== null &&
          !snapshot.nodes.some((node) => node.id === this.selectedNodeId)
        ) {
          this.selectedNodeId = null
        }
      } catch (err) {
        if (seq !== labSeq) return
        this.snapshot = null
        this.labError = errorMessage(err)
        if (err instanceof ApiFailure && err.kind === 'auth') this.stopPolling()
      } finally {
        if (seq === labSeq) this.labLoading = false
      }
    },

    /**
     * 刷新节点列表。silent=true 用于轮询（失败静默）；force=true 用于操作之后，
     * 即使有轮询请求在途也会排队再取一次，避免拿到写入前的旧数据。
     */
    refreshNodes(silent = true, force = false): Promise<void> {
      if (!this.labPath || !this.snapshot) return Promise.resolve()
      if (refreshPending > 0 && !force) return Promise.resolve()
      const labPath = this.labPath
      const seq = labSeq
      refreshPending += 1
      this.nodesRefreshing = true
      const task = refreshChain.then(async () => {
        if (seq !== labSeq || this.labPath !== labPath || !this.snapshot) return
        try {
          const nodes = await unwrap(window.eve.labNodes(labPath))
          if (seq !== labSeq || this.labPath !== labPath || !this.snapshot) return
          this.snapshot = { ...this.snapshot, nodes, fetchedAt: Date.now() }
          if (
            this.selectedNodeId !== null &&
            !nodes.some((node) => node.id === this.selectedNodeId)
          ) {
            this.selectedNodeId = null
          }
        } catch (err) {
          if (!silent) throw err
          if (err instanceof ApiFailure && err.kind === 'auth') this.stopPolling()
        } finally {
          refreshPending = Math.max(0, refreshPending - 1)
          this.nodesRefreshing = refreshPending > 0
        }
      })
      refreshChain = task.catch(() => undefined)
      return task
    },

    selectNode(id: number | null): void {
      this.selectedNodeId = id
    },

    async nodeAction(action: NodeAction, nodeId?: number): Promise<string> {
      if (!this.labPath) return ''
      const key = nodeId === undefined ? `all:${action}` : `node:${nodeId}:${action}`
      if (this.actionBusy) return ''
      this.actionBusy = key
      try {
        const message = await unwrap(window.eve.nodeAction(this.labPath, nodeId, action))
        await new Promise((resolve) => setTimeout(resolve, 450))
        await this.refreshNodes(true, true)
        return message
      } finally {
        this.actionBusy = ''
      }
    },

    /**
     * 切换全部节点的启动预配：逐台 PUT 之后强制重取节点列表并校验 config 是否全部生效。
     * 只修改节点的启动预配字段，不会删除节点当前已保存的配置；对已运行节点需擦除配置并重启后生效。
     */
    async applyConfigSet(value: string): Promise<string> {
      if (!this.labPath) return ''
      if (this.actionBusy) return ''
      this.actionBusy = 'configset'
      const target = configKeyOf(value)
      try {
        const message = await unwrap(window.eve.applyConfigSet(this.labPath, value))
        // EVE 写入 .unl 后立刻读取可能仍是旧值：稍等并强制刷新，最多重试 4 次直到全部生效
        let stale: string[] = []
        for (let attempt = 0; attempt < 4; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 400 : 600))
          await this.refreshNodes(true, true)
          const nodes = this.snapshot?.nodes ?? []
          stale = nodes.filter((node) => configKeyOf(node.config) !== target).map((node) => node.name)
          if (!stale.length) break
        }
        if (stale.length) {
          const head = stale.slice(0, 4).join('、')
          const suffix = stale.length > 4 ? ` 等 ${stale.length} 台` : ''
          throw new Error(`预配未完全生效：${head}${suffix} 仍不是目标预配，请刷新后重试`)
        }
        return message
      } finally {
        this.actionBusy = ''
      }
    },

    patchNodePosition(nodeId: number, left: number, top: number): void {
      if (!this.snapshot) return
      this.snapshot = {
        ...this.snapshot,
        nodes: this.snapshot.nodes.map((node) =>
          node.id === nodeId ? { ...node, left, top } : node
        )
      }
    },

    patchNetworkPosition(networkId: number, left: number, top: number): void {
      if (!this.snapshot) return
      this.snapshot = {
        ...this.snapshot,
        networks: this.snapshot.networks.map((network) =>
          network.id === networkId ? { ...network, left, top } : network
        )
      }
    },

    /**
     * 拖动节点结束后立即写回 EVE（PUT /labs/{lab}/nodes 批量坐标接口，与 EVE 网页端同一接口）。
     * 先乐观更新本机快照让画布与检查器立即一致；失败时回滚并从 EVE 重新读取，绝不保留假位置。
     */
    async moveNode(nodeId: number, left: number, top: number): Promise<void> {
      const path = this.labPath
      const snap = this.snapshot
      if (!path || !snap) return
      const node = snap.nodes.find((item) => item.id === nodeId)
      if (!node) return
      const l = Math.round(Number(left))
      const t = Math.round(Number(top))
      if (!Number.isFinite(l) || !Number.isFinite(t)) return
      if (node.left === l && node.top === t) return
      const previous = { left: node.left, top: node.top }
      this.patchNodePosition(nodeId, l, t)
      this.positionStatus = 'saving'
      this.positionMessage = '正在写回 EVE…'
      await enqueuePositionTask(async () => {
        if (this.labPath !== path) return
        try {
          await unwrap(window.eve.moveNodes(path, [{ id: nodeId, left: l, top: t }]))
          if (this.labPath !== path) return
          this.patchNodePosition(nodeId, l, t)
          this.positionStatus = 'saved'
          this.positionMessage = `已写回 EVE（${nowTime()}）`
          // 与轮询结果对齐，防止写入前的旧响应覆盖快照
          void this.refreshNodes(true, true)
        } catch (err) {
          if (this.labPath !== path) return
          this.positionStatus = 'error'
          this.positionMessage = `写回失败：${errorMessage(err)}`
          this.patchNodePosition(nodeId, previous.left, previous.top)
          await this.loadLabSnapshot()
          this.positionStatus = 'error'
          this.positionMessage = `写回失败：${errorMessage(err)}`
        }
      })
    },

    /** 拖动可见网络后写回 EVE（PUT /labs/{lab}/networks/{id} { left, top }），语义同 moveNode */
    async moveNetwork(networkId: number, left: number, top: number): Promise<void> {
      const path = this.labPath
      const snap = this.snapshot
      if (!path || !snap) return
      const network = snap.networks.find((item) => item.id === networkId)
      if (!network) return
      const l = Math.round(Number(left))
      const t = Math.round(Number(top))
      if (!Number.isFinite(l) || !Number.isFinite(t)) return
      if (network.left === l && network.top === t) return
      const previous = { left: network.left, top: network.top }
      this.patchNetworkPosition(networkId, l, t)
      this.positionStatus = 'saving'
      this.positionMessage = '正在写回 EVE…'
      await enqueuePositionTask(async () => {
        if (this.labPath !== path) return
        try {
          await unwrap(window.eve.moveNetwork(path, networkId, l, t))
          if (this.labPath !== path) return
          this.patchNetworkPosition(networkId, l, t)
          this.positionStatus = 'saved'
          this.positionMessage = `已写回 EVE（${nowTime()}）`
          void this.refreshNodes(true, true)
        } catch (err) {
          if (this.labPath !== path) return
          this.positionStatus = 'error'
          this.positionMessage = `写回失败：${errorMessage(err)}`
          this.patchNetworkPosition(networkId, previous.left, previous.top)
          await this.loadLabSnapshot()
          this.positionStatus = 'error'
          this.positionMessage = `写回失败：${errorMessage(err)}`
        }
      })
    },

    startPolling(): void {
      this.stopPolling()
      pollHandle = setInterval(() => {
        if (document.hidden) return
        void this.refreshNodes(true)
      }, POLL_INTERVAL)
    },

    stopPolling(): void {
      if (pollHandle !== null) {
        clearInterval(pollHandle)
        pollHandle = null
      }
    },

    closeLab(): void {
      this.stopPolling()
      labSeq += 1
      this.labPath = ''
      this.snapshot = null
      this.labError = ''
      this.labLoading = false
      this.selectedNodeId = null
      this.actionBusy = ''
      this.nodesRefreshing = false
      this.positionStatus = 'idle'
      this.positionMessage = ''
      refreshPending = 0
    },

    reset(): void {
      this.stopPolling()
      folderSeq += 1
      labSeq += 1
      this.$patch({
        homeFolder: '/EVE-NG_Lab_Desktop',
        folderPath: '/',
        folders: [],
        labs: [],
        folderLoading: false,
        folderError: '',
        labPath: '',
        snapshot: null,
        labLoading: false,
        labError: '',
        structureVersion: 0,
        selectedNodeId: null,
        actionBusy: '',
        nodesRefreshing: false,
        positionStatus: 'idle',
        positionMessage: ''
      })
      refreshPending = 0
    }
  }
})
