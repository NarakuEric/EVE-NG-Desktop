import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron'
import type {
  CaptureFlowHint,
  CaptureWindowInit,
  CaptureWindowOpenOpts,
  CaptureReplayPayload,
  CaptureStreamEvent,
  ConsoleDataEvent,
  ConsoleExitEvent,
  DetachedConsoleTab,
  DetachedTabsState,
  EveBridge,
  LocalInstallPickResult,
  SharedWorkspaceState,
  StartupConfigInfo,
  TrafficFilterInfo,
  TrafficFilterInput,
  TrafficMatchInfo,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgress,
  UpdateSourceInfo
} from '@shared/types'

const api: EveBridge = {
  app: {
    info: () => ipcRenderer.invoke('app:info')
  },
  auth: {
    savedProfile: () => ipcRenderer.invoke('auth:saved-profile'),
    servers: () => ipcRenderer.invoke('auth:saved-servers'),
    removeServer: (url) => ipcRenderer.invoke('auth:remove-server', url),
    login: (payload) => ipcRenderer.invoke('auth:login', payload),
    logout: () => ipcRenderer.invoke('auth:logout')
  },
  status: () => ipcRenderer.invoke('eve:system-status'),
  folder: (path) => ipcRenderer.invoke('eve:folder', path),
  labSnapshot: (path) => ipcRenderer.invoke('eve:lab-snapshot', path),
  labNodes: (path) => ipcRenderer.invoke('eve:lab-nodes', path),
  nodeAction: (path, nodeId, action) => ipcRenderer.invoke('eve:node-action', path, nodeId, action),
  applyConfigSet: (path, value) => ipcRenderer.invoke('eve:apply-configset', path, value),
  moveNodes: (path, moves) => ipcRenderer.invoke('eve:move-nodes', path, moves),
  moveNetwork: (path, networkId, left, top) =>
    ipcRenderer.invoke('eve:move-network', path, networkId, left, top),
  nodeInterfaces: (path, nodeId) => ipcRenderer.invoke('eve:node-interfaces', path, nodeId),
  pictures: (path) => ipcRenderer.invoke('eve:pictures', path),
  picture: (path, id) => ipcRenderer.invoke('eve:picture', path, id),
  pictureData: (path, id) => ipcRenderer.invoke('eve:picture-data', path, id),
  topology: {
    list: (labPath) => ipcRenderer.invoke('topology:list', labPath),
    importLocal: (labPath) => ipcRenderer.invoke('topology:import-local', labPath),
    importEve: (labPath) => ipcRenderer.invoke('topology:import-eve', labPath),
    data: (labPath, id) => ipcRenderer.invoke('topology:data', labPath, id),
    remove: (labPath, id) => ipcRenderer.invoke('topology:remove', labPath, id)
  },
  sessionState: () => ipcRenderer.invoke('session:state'),
  labWindow: {
    open: (labPath: string) => ipcRenderer.invoke('lab-window:open', labPath),
    list: () => ipcRenderer.invoke('lab-window:list') as Promise<string[]>,
    activate: (labPath: string) => ipcRenderer.invoke('lab-window:activate', labPath),
    close: (labPath: string) => ipcRenderer.invoke('lab-window:close', labPath),
    onChanged: (cb: (opened: string[]) => void) => {
      const listener = (_event: IpcRendererEvent, opened: string[]): void => cb(opened)
      ipcRenderer.on('lab:list-changed', listener)
      return () => ipcRenderer.removeListener('lab:list-changed', listener)
    }
  },
  capture: {
    agentHealth: () => ipcRenderer.invoke('capture:agent-health'),
    startAgent: (payload) => ipcRenderer.invoke('capture:agent-start', payload),
    startGlobal: (payload) => ipcRenderer.invoke('capture:agent-start-global', payload),
    stopAgent: (sessionId) => ipcRenderer.invoke('capture:agent-stop', sessionId),
    exportPcap: (sessionId, suggestedName) =>
      ipcRenderer.invoke('capture:agent-export', sessionId, suggestedName),
    replay: (sessionId, payload: CaptureReplayPayload) =>
      ipcRenderer.invoke('capture:agent-replay', sessionId, payload),
    onEvent: (cb) => {
      const listener = (_event: IpcRendererEvent, event: CaptureStreamEvent): void => cb(event)
      ipcRenderer.on('capture:event', listener)
      return () => ipcRenderer.removeListener('capture:event', listener)
    }
  },
  traffic: {
    start: (opts) => ipcRenderer.invoke('traffic:start', opts),
    stop: () => ipcRenderer.invoke('traffic:stop'),
    filters: (labPath) => ipcRenderer.invoke('traffic:filters', labPath),
    addFilter: (labPath, input) => ipcRenderer.invoke('traffic:add-filter', labPath, input),
    updateFilter: (labPath, uuid, input) =>
      ipcRenderer.invoke('traffic:update-filter', labPath, uuid, input),
    deleteFilter: (labPath, uuid) => ipcRenderer.invoke('traffic:delete-filter', labPath, uuid),
    activateFilters: (labPath) => ipcRenderer.invoke('traffic:activate-filters', labPath),
    setEnabled: (enabled) => ipcRenderer.invoke('traffic:set-enabled', enabled),
    isEnabled: () => ipcRenderer.invoke('traffic:is-enabled'),
    onEnabled: (cb) => {
      const listener = (_event: IpcRendererEvent, enabled: boolean): void => cb(enabled)
      ipcRenderer.on('traffic:enabled', listener)
      return () => ipcRenderer.removeListener('traffic:enabled', listener)
    },
    onMatches: (cb) => {
      const listener = (_event: IpcRendererEvent, matches: TrafficMatchInfo[]): void => cb(matches)
      ipcRenderer.on('traffic:matches', listener)
      return () => ipcRenderer.removeListener('traffic:matches', listener)
    }
  },
  openConsoleWindow: (target) => ipcRenderer.invoke('console:open-window', target),
  setConsoleMode: (mode) => ipcRenderer.invoke('console:set-mode', mode),
  windowConsole: {
    list: () => ipcRenderer.invoke('window-console:list'),
    removeTab: (tabId) => ipcRenderer.invoke('window-console:remove-tab', tabId),
    moveTab: (tabId, toIndex) => ipcRenderer.invoke('window-console:move-tab', tabId, toIndex),
    minimizeToCapsule: () => ipcRenderer.invoke('window-console:minimize-capsule'),
    restore: () => ipcRenderer.invoke('window-console:restore'),
    onTabs: (cb) => {
      const listener = (_event: IpcRendererEvent, state: DetachedTabsState): void => cb(state)
      ipcRenderer.on('window-console:tabs', listener)
      return () => ipcRenderer.removeListener('window-console:tabs', listener)
    }
  },
  startupConfigs: {
    add: (labPath, name) => ipcRenderer.invoke('startup-configs:add', labPath, name),
    rename: (labPath, id, name) => ipcRenderer.invoke('startup-configs:rename', labPath, id, name),
    remove: (labPath, id) => ipcRenderer.invoke('startup-configs:remove', labPath, id),
    listConfigs: (labPath, cfsid) => ipcRenderer.invoke('startup-configs:list', labPath, cfsid),
    getNodeConfigText: (labPath, nodeId, cfsid) =>
      ipcRenderer.invoke('startup-configs:get-node', labPath, nodeId, cfsid),
    putConfig: (labPath, configId, payload) =>
      ipcRenderer.invoke('startup-configs:put', labPath, configId, payload),
    applyAll: (labPath, key) => ipcRenderer.invoke('startup-configs:apply-all', labPath, key)
  },
  captureWindow: {
    open: (opts) => ipcRenderer.invoke('capture-window:open', opts),
    minimizeToCapsule: () => ipcRenderer.invoke('capture-window:minimize-capsule'),
    restore: (capsuleId) => ipcRenderer.invoke('capture-window:restore', capsuleId),
    close: () => ipcRenderer.send('capture-window:close'),
    updateCapsule: (hint) => ipcRenderer.send('capture-window:update-capsule', hint),
    initState: () => ipcRenderer.invoke('capture-window:init-state'),
    onInit: (cb) => {
      const listener = (_event: IpcRendererEvent, init: CaptureWindowInit): void => cb(init)
      ipcRenderer.on('capture-window:init', listener)
      return () => ipcRenderer.removeListener('capture-window:init', listener)
    },
    emitFlow: (payload) => ipcRenderer.send('capture:flow', payload),
    onFlow: (cb) => {
      const listener = (_event: IpcRendererEvent, payload: CaptureFlowHint): void => cb(payload)
      ipcRenderer.on('capture:flow', listener)
      return () => ipcRenderer.removeListener('capture:flow', listener)
    }
  },
  workspaceShare: (state) => ipcRenderer.send('workspace:share', state),
  workspaceShared: () => ipcRenderer.invoke('workspace:shared') as Promise<SharedWorkspaceState>,
  onWorkspaceSync: (cb) => {
    const listener = (_event: IpcRendererEvent, state: SharedWorkspaceState): void => cb(state)
    ipcRenderer.on('workspace:sync', listener)
    return () => ipcRenderer.removeListener('workspace:sync', listener)
  },
  capsule: {
    onUpsert: (cb) => {
      const listener = (_event: IpcRendererEvent, item: { id: string; label: string; hint: string }): void => cb(item)
      ipcRenderer.on('capsule:upsert', listener)
      return () => ipcRenderer.removeListener('capsule:upsert', listener)
    },
    onRemove: (cb) => {
      const listener = (_event: IpcRendererEvent, id: string): void => cb(id)
      ipcRenderer.on('capsule:remove', listener)
      return () => ipcRenderer.removeListener('capsule:remove', listener)
    }
  },
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    close: () => ipcRenderer.send('window:close'),
    bringToFront: () => ipcRenderer.send('window:bring-to-front')
  },
  updater: {
    check: () => ipcRenderer.invoke('updater:check') as Promise<UpdateCheckResult>,
    source: () => ipcRenderer.invoke('updater:source') as Promise<UpdateSourceInfo>,
    install: () => ipcRenderer.invoke('updater:install') as Promise<UpdateInstallResult>,
    installLocal: (filePath) =>
      ipcRenderer.invoke('updater:install-local', filePath) as Promise<UpdateInstallResult>,
    pickAndInstallLocal: () =>
      ipcRenderer.invoke('updater:pick-local') as Promise<LocalInstallPickResult>,
    openExternal: (url) => ipcRenderer.invoke('updater:open-external', url) as Promise<void>,
    onProgress: (cb) => {
      const listener = (_event: IpcRendererEvent, progress: UpdateProgress): void => cb(progress)
      ipcRenderer.on('updater:progress', listener)
      return () => ipcRenderer.removeListener('updater:progress', listener)
    }
  },
  console: {
    open: (target, cols, rows) => ipcRenderer.invoke('console:open', target, cols, rows),
    write: (sessionId, data) => ipcRenderer.send('console:write', sessionId, data),
    close: (sessionId) => ipcRenderer.send('console:close', sessionId),
    onData: (cb) => {
      const listener = (_event: IpcRendererEvent, payload: ConsoleDataEvent): void => cb(payload)
      ipcRenderer.on('console:data', listener)
      return () => ipcRenderer.removeListener('console:data', listener)
    },
    onExit: (cb) => {
      const listener = (_event: IpcRendererEvent, payload: ConsoleExitEvent): void => cb(payload)
      ipcRenderer.on('console:exit', listener)
      return () => ipcRenderer.removeListener('console:exit', listener)
    }
  }
}

contextBridge.exposeInMainWorld('eve', api)
