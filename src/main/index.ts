import { app, BrowserWindow, dialog, ipcMain, Menu, net, screen, shell, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ApiResult,
  CaptureAgentSession,
  CaptureAgentStartPayload,
  CaptureAgentStartGlobalPayload,
  ConsoleMode,
  ConsoleOpenResult,
  ConsoleTarget,
  DetachedConsoleTab,
  EveInterface,
  EveStatusData,
  LocalTopologyPicture,
  LoginPayload,
  NodeAction,
  NodePositionMove,
  CaptureWindowInit,
  CaptureWindowOpenOpts,
  TrafficFilterInput
} from '@shared/types'
import { EveClient } from './eve-client'
import { loadProfile, loadProfiles, removeStoredServer, saveProfile, updateStoredConsoleMode } from './store'
import { ConsoleManager } from './telnet'
import { VncBridgeManager } from './vnc-bridge'
import { ConsoleWsProxyManager } from './console-ws-proxy'
import { consoleConnectKindOf, resolveConsoleEndpoint } from '@shared/console'
import { CaptureStreamManager } from './capture-stream'
import { TrafficManager } from './traffic'
import {
  checkUpdate,
  currentAppVersion,
  getUpdateSourceInfo,
  installLocalInstaller,
  installUpdate
} from './updater'
import { resolveUpdateSource, setNetworkFetch } from './update-source'

declare const __BUILD_META__: { version?: string; buildId?: string; builtAt?: string } | undefined
import {
  importEveTopologyPictures,
  importLocalTopologyPictures,
  listTopologyPictures,
  readTopologyPictureData,
  removeTopologyPicture,
  type ImportedEvePicture
} from './topology-store'

const eve = new EveClient()
let mainWindow: BrowserWindow | null = null
const consoles = new ConsoleManager()
const vncBridges = new VncBridgeManager()
const sessionBridges = new Map<string, string>()
const consoleWsProxies = new ConsoleWsProxyManager()
const sessionProxies = new Map<string, string>()
const traffic = new TrafficManager()
const captureStreams = new CaptureStreamManager(eve)

// 独立窗口控制台：单个无边框窗口 + 多标签（之后打开的独立控制台都会加入这个窗口）
let detachedWindow: BrowserWindow | null = null
let detachedOwnerId = 0
const detachedTabs: DetachedConsoleTab[] = []

function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

/** 主窗口关闭过程中其 BrowserWindow 对象可能尚未置空但已被销毁，发送前必须同时检查两处 */
function sendToMainWindow(channel: string, ...args: unknown[]): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
  mainWindow.webContents.send(channel, ...args)
}

function rendererLocation(mode: string): { url?: string; query?: Record<string, string> } {
  const query: Record<string, string> = { mode }
  if (process.env.ELECTRON_RENDERER_URL) {
    const u = new URL(process.env.ELECTRON_RENDERER_URL)
    for (const [key, value] of Object.entries(query)) u.searchParams.set(key, value)
    return { url: u.toString() }
  }
  return { query }
}

function detachedRendererLocation(): { url?: string; query?: Record<string, string> } {
  return rendererLocation('console')
}

function sendDetachedTabs(focusTabId?: string | null): void {
  if (!detachedWindow || detachedWindow.isDestroyed() || detachedWindow.webContents.isDestroyed()) return
  detachedWindow.webContents.send('window-console:tabs', {
    tabs: detachedTabs.map((tab) => ({ ...tab })),
    focusTabId: focusTabId ?? null
  })
}

function ensureDetachedWindow(): BrowserWindow {
  if (detachedWindow && !detachedWindow.isDestroyed()) return detachedWindow
  const win = new BrowserWindow({
    width: 980,
    height: 660,
    minWidth: 560,
    minHeight: 320,
    frame: false,
    show: false,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    icon: app.isPackaged ? undefined : join(__dirname, '../../build/icon.png'),
    backgroundColor: '#0b1526',
    title: '窗口控制台 · EVE-NG Desktop',
    webPreferences: {
      preload: preloadPath(),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  detachedWindow = win
  const ownerId = win.webContents.id
  detachedOwnerId = ownerId

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show()
  })
  // 浮动窗口被激活时显式抬到 Z 序顶层，保证多个子窗口之间可互相覆盖
  win.on('focus', () => {
    if (!win.isDestroyed()) win.moveTop()
  })
  win.webContents.on('did-finish-load', () => {
    if (detachedWindow === win && !win.isDestroyed() && !win.webContents.isDestroyed()) sendDetachedTabs()
  })
  win.on('closed', () => {
    consoles.disposeOwner(ownerId)
    if (detachedWindow === win) {
      detachedWindow = null
      detachedTabs.length = 0
      detachedOwnerId = 0
      sendToMainWindow('capsule:remove', 'console')
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    try {
      const current = new URL(win.webContents.getURL() || 'file:///')
      const next = new URL(url)
      if (next.origin !== current.origin) event.preventDefault()
    } catch {
      event.preventDefault()
    }
  })

  const loc = detachedRendererLocation()
  if (loc.url) {
    void win.loadURL(loc.url)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query: loc.query })
  }
  return win
}

// 抓包独立窗口：按节点 / 会话支持多个窗口同时抓包，可跨双屏自由移动
interface CaptureWindowEntry {
  key: string
  label: string
  win: BrowserWindow
  opts: CaptureWindowOpenOpts
  init: CaptureWindowInit
}
const captureWindows = new Map<string, CaptureWindowEntry>()
let sharedWorkspace: { labPath: string; snapshot: unknown } = { labPath: '', snapshot: null }
let sharedTrafficEnabled = false

function captureBoundsFile(): string {
  return join(app.getPath('userData'), 'capture-window-bounds.json')
}

function readCaptureBounds(): { x?: number; y?: number; width: number; height: number } | undefined {
  try {
    const raw = JSON.parse(readFileSync(captureBoundsFile(), 'utf8')) as {
      x?: number
      y?: number
      width?: number
      height?: number
    }
    if (Number(raw.width) > 400 && Number(raw.height) > 300) {
      return {
        x: Number.isFinite(Number(raw.x)) ? Number(raw.x) : undefined,
        y: Number.isFinite(Number(raw.y)) ? Number(raw.y) : undefined,
        width: Number(raw.width),
        height: Number(raw.height)
      }
    }
  } catch {
    /* 首次运行或无记录 */
  }
  return undefined
}

function saveCaptureBounds(win: BrowserWindow): void {
  try {
    writeFileSync(captureBoundsFile(), JSON.stringify(win.getBounds()), 'utf8')
  } catch {
    /* 忽略写入失败 */
  }
}

function captureCapsuleId(key: string): string {
  return `capture:${key}`
}

function captureEntryOf(webContents: Electron.WebContents): CaptureWindowEntry | undefined {
  for (const entry of captureWindows.values()) {
    if (!entry.win.isDestroyed() && entry.win.webContents.id === webContents.id) return entry
  }
  return undefined
}

/**
 * 级联位置：从 (x, y) 出发，与已占用窗口左上角过近（差值 < 48px）时依次错开 44px，
 * 并限制在工作区内，避免多个窗口完全重叠看起来像「只能开一个」。
 */
function cascadeBounds(
  x: number,
  y: number,
  width: number,
  height: number,
  occupied: Electron.Rectangle[],
  area: Electron.Rectangle
): Electron.Rectangle {
  const overlaps = (bx: number, by: number): boolean =>
    occupied.some((b) => Math.abs(b.x - bx) < 48 && Math.abs(b.y - by) < 48)
  let guard = 0
  while (overlaps(x, y) && guard < 16) {
    guard += 1
    x += 44
    y += 44
    if (x + width > area.x + area.width) x = area.x + guard * 18
    if (y + height > area.y + area.height) y = area.y + guard * 18
  }
  x = Math.min(Math.max(x, area.x), Math.max(area.x, area.x + area.width - width))
  y = Math.min(Math.max(y, area.y), Math.max(area.y, area.y + area.height - height))
  return { x, y, width, height }
}

/**
 * 新报文捕获窗口的初始位置：沿用上次窗口尺寸，并相对所有未关闭的捕获窗口错开。
 * 注意：缩小到胶囊的窗口只是 hide，同样算「已占用」；否则新窗口会落在隐藏窗口的原位置，
 * 之后从胶囊还原时两个窗口完全重叠，看起来就像只能开一个。
 */
function nextCaptureBounds(): Electron.Rectangle {
  const saved = readCaptureBounds()
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.max(760, Math.min(saved?.width ?? 1240, Math.max(760, area.width - 24)))
  const height = Math.max(460, Math.min(saved?.height ?? 760, Math.max(460, area.height - 24)))
  const x = saved?.x ?? Math.round(area.x + (area.width - width) / 2)
  const y = saved?.y ?? Math.round(area.y + (area.height - height) / 2)
  const occupied = [...captureWindows.values()]
    .filter((entry) => !entry.win.isDestroyed())
    .map((entry) => entry.win.getBounds())
  return cascadeBounds(x, y, width, height, occupied, area)
}

/** 还原/聚焦捕获窗口时，若与其它可见捕获窗口几乎重合则自动错开，保证多个窗口能同时看到 */
function separateCaptureWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  const bounds = win.getBounds()
  const occupied = [...captureWindows.values()]
    .filter((entry) => entry.win !== win && !entry.win.isDestroyed() && entry.win.isVisible())
    .map((entry) => entry.win.getBounds())
  if (!occupied.some((b) => Math.abs(b.x - bounds.x) < 48 && Math.abs(b.y - bounds.y) < 48)) return
  const area = screen.getDisplayMatching(bounds).workArea
  const next = cascadeBounds(bounds.x, bounds.y, bounds.width, bounds.height, occupied, area)
  if (next.x === bounds.x && next.y === bounds.y) return
  win.setBounds(next)
  saveCaptureBounds(win)
}

function ensureCaptureWindow(opts: CaptureWindowOpenOpts = {}): CaptureWindowEntry {
  const key = String(opts.key || (opts.nodeId ? `node:${opts.nodeId}` : 'general'))
  const existing = captureWindows.get(key)
  if (existing && !existing.win.isDestroyed()) {
    if (existing.win.isMinimized()) existing.win.restore()
    separateCaptureWindow(existing.win)
    existing.win.show()
    existing.win.focus()
    existing.opts = opts
    existing.init = {
      key,
      label: existing.label,
      presetNodeId: opts.nodeId ?? null,
      presetIfaceId: opts.ifaceId ?? null
    }
    existing.win.webContents.send('capture-window:init', existing.init)
    sendToMainWindow('capsule:remove', captureCapsuleId(key))
    return existing
  }
  const bounds = nextCaptureBounds()
  const label = String(opts.label || (opts.nodeName ? opts.nodeName : '通用'))
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 760,
    minHeight: 460,
    frame: false,
    show: false,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    icon: app.isPackaged ? undefined : join(__dirname, '../../build/icon.png'),
    backgroundColor: '#0e1a2b',
    title: `报文捕获 · ${label} · EVE-NG Desktop`,
    webPreferences: {
      preload: preloadPath(),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  const entry: CaptureWindowEntry = {
    key,
    label,
    win,
    opts,
    init: { key, label, presetNodeId: opts.nodeId ?? null, presetIfaceId: opts.ifaceId ?? null }
  }
  captureWindows.set(key, entry)
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  })
  // 浮动窗口被激活时显式抬到 Z 序顶层，保证多个子窗口之间可互相覆盖
  win.on('focus', () => {
    if (!win.isDestroyed()) win.moveTop()
  })
  win.webContents.on('did-finish-load', () => {
    if (captureWindows.get(key) !== entry || win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send('workspace:sync', sharedWorkspace)
    win.webContents.send('traffic:enabled', sharedTrafficEnabled)
    win.webContents.send('capture-window:init', entry.init)
  })
  win.on('moved', () => saveCaptureBounds(win))
  win.on('resized', () => saveCaptureBounds(win))
  win.on('closed', () => {
    if (captureWindows.get(key) === entry) captureWindows.delete(key)
    sendToMainWindow('capsule:remove', captureCapsuleId(key))
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    try {
      const current = new URL(win.webContents.getURL() || 'file:///')
      const next = new URL(url)
      if (next.origin !== current.origin) event.preventDefault()
    } catch {
      event.preventDefault()
    }
  })
  const loc = rendererLocation('capture')
  const url = loc.url ? new URL(loc.url) : null
  if (url) url.searchParams.set('cid', key)
  const query = loc.query ? { ...loc.query, cid: key } : { cid: key }
  if (url) {
    void win.loadURL(url.toString())
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query })
  }
  sendToMainWindow('capsule:remove', captureCapsuleId(key))
  return entry
}

/** 把节点控制台加入「独立窗口控制台」：同一节点已打开则聚焦已有标签，否则新增标签并复用窗口 */
function openDetachedConsole(target: ConsoleTarget): ApiResult<boolean> {
  const existing = detachedTabs.find(
    (tab) => tab.nodeId === target.nodeId && tab.url === target.url
  )
  const win = ensureDetachedWindow()
  if (existing) {
    sendDetachedTabs(existing.tabId)
  } else {
    const tab: DetachedConsoleTab = {
      tabId: randomUUID(),
      nodeId: target.nodeId,
      nodeName: target.nodeName,
      url: target.url,
      path: target.path ?? '',
      vendorHint: target.vendorHint,
      kind: target.kind,
      consoleType: target.consoleType,
      eveHost: target.eveHost
    }
    detachedTabs.push(tab)
    sendDetachedTabs(tab.tabId)
  }
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
  return { ok: true, data: true }
}

function registerIpc(): void {
  ipcMain.handle('app:info', () => ({
    name: 'EVE-NG Desktop',
    version: app.getVersion(),
    buildId: typeof __BUILD_META__ !== 'undefined' ? __BUILD_META__?.buildId : undefined,
    builtAt: typeof __BUILD_META__ !== 'undefined' ? __BUILD_META__?.builtAt : undefined
  }))

  // ---------- 关于与更新中心 ----------
  ipcMain.handle('updater:check', () => checkUpdate(currentAppVersion()))
  ipcMain.handle('updater:source', () => getUpdateSourceInfo())
  ipcMain.handle('updater:install', () => installUpdate(currentAppVersion()))
  ipcMain.handle('updater:install-local', async (_event, filePath: string) => {
    const target = String(filePath ?? '')
    if (!/\.exe$/i.test(target)) {
      return { ok: false, error: '请选择官方 .exe 安装包' }
    }
    return installLocalInstaller(target, currentAppVersion())
  })
  ipcMain.handle('updater:pick-local', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    const options: OpenDialogOptions = {
      title: '选择已下载的 EVE-NG Desktop 安装包',
      properties: ['openFile'],
      filters: [{ name: 'EVE-NG Desktop 安装包 (*.exe)', extensions: ['exe'] }]
    }
    try {
      const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || !picked.filePaths.length) return { ok: true, canceled: true }
      const res = await installLocalInstaller(picked.filePaths[0], currentAppVersion())
      return { ...res, canceled: false }
    } catch (err) {
      return { ok: false, canceled: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('updater:open-external', async (_event, url: string) => {
    try {
      const u = new URL(String(url ?? ''))
      if (u.protocol !== 'https:') return
      const source = resolveUpdateSource()
      const allowed = [
        source.officialUrl.replace(/\/+$/, ''),
        source.githubRepo ? `https://github.com/${source.githubRepo}` : '',
        'https://github.com/NarakuEric/EVE-NG-Lab-Exam',
        'https://creativecommons.org/licenses/by-nc-sa/4.0',
        'https://www.tcpdump.org',
        'https://www.tcpdump.org/manpages/pcap-filter.7.html',
        'https://www.emulatedlab.com/bpf'
      ].filter(Boolean)
      const href = u.toString()
      const ok = allowed.some(
        (base) => href === base || href.startsWith(`${base}/`) || href.startsWith(`${base}?`) || href.startsWith(`${base}#`)
      )
      if (ok) await shell.openExternal(href)
    } catch {
      /* 忽略非法链接 */
    }
  })

  ipcMain.handle('auth:saved-profile', () => loadProfile())
  ipcMain.handle('auth:saved-servers', () => loadProfiles())
  ipcMain.handle('auth:remove-server', (_event, url: string) => removeStoredServer(String(url ?? '')))

  ipcMain.handle('auth:login', async (_event, payload: LoginPayload): Promise<ApiResult<unknown>> => {
    const url = String(payload?.url ?? '').trim()
    const username = String(payload?.username ?? '').trim()
    const password = String(payload?.password ?? '')
    const remember = Boolean(payload?.remember)
    const consoleMode = payload?.consoleMode === 'h5-only' ? 'h5-only' : 'direct'
    eve.setConsoleMode(consoleMode)

    const login = await eve.login(url, username, password)
    if (!login.ok) return login

    const status = await eve.getStatus()
    saveProfile({ url, username, password: remember ? password : '', remember, consoleMode })
    return {
      ok: true,
      data: {
        user: login.data,
        status: status.ok ? status.data : ({} as EveStatusData)
      }
    }
  })

  ipcMain.handle('auth:logout', async () => {
    traffic.stop()
    await eve.logout()
  })

  ipcMain.handle('eve:system-status', () => eve.getStatus())
  ipcMain.handle('eve:folder', (_event, path: string) => eve.getFolder(String(path ?? '')))
  ipcMain.handle('eve:lab-snapshot', (_event, path: string) => eve.getLabSnapshot(String(path ?? '')))
  ipcMain.handle('eve:lab-nodes', (_event, path: string) => eve.getNodes(String(path ?? '')))
  ipcMain.handle(
    'eve:node-action',
    (_event, path: string, nodeId: number | undefined, action: NodeAction) =>
      eve.nodeAction(String(path ?? ''), typeof nodeId === 'number' ? nodeId : undefined, action)
  )
  ipcMain.handle('eve:apply-configset', (_event, path: string, value: string) =>
    eve.applyConfigSet(String(path ?? ''), String(value ?? ''))
  )
  ipcMain.handle(
    'eve:move-nodes',
    (_event, path: string, moves: NodePositionMove[]) =>
      eve.moveNodes(String(path ?? ''), Array.isArray(moves) ? moves : [])
  )
  ipcMain.handle(
    'eve:move-network',
    (_event, path: string, networkId: number, left: number, top: number) =>
      eve.moveNetwork(String(path ?? ''), Number(networkId), Number(left), Number(top))
  )
  ipcMain.handle(
    'eve:node-interfaces',
    (_event, path: string, nodeId: number): Promise<ApiResult<EveInterface[]>> =>
      eve.getNodeInterfaces(String(path ?? ''), Number(nodeId))
  )
  ipcMain.handle('eve:pictures', (_event, path: string) => eve.getPictures(String(path ?? '')))
  ipcMain.handle('eve:picture', (_event, path: string, id: number) =>
    eve.getPictureDetail(String(path ?? ''), Number(id))
  )
  ipcMain.handle('eve:picture-data', (_event, path: string, id: number) =>
    eve.getPictureData(String(path ?? ''), Number(id))
  )
  ipcMain.handle('topology:list', (_event, labPath: string): ApiResult<LocalTopologyPicture[]> => {
    try {
      return { ok: true, data: listTopologyPictures(String(labPath ?? '')) }
    } catch (err) {
      return { ok: false, error: { kind: 'fail', message: err instanceof Error ? err.message : '读取本地逻辑拓扑失败' } }
    }
  })
  ipcMain.handle(
    'topology:import-local',
    async (event, labPath: string): Promise<ApiResult<LocalTopologyPicture[]>> => {
      const path = String(labPath ?? '')
      const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
      const options: OpenDialogOptions = {
        title: '选择逻辑拓扑图片（可多选）',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'] }
        ]
      }
      try {
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        if (picked.canceled || !picked.filePaths.length) {
          return { ok: true, data: listTopologyPictures(path) }
        }
        return importLocalTopologyPictures(path, picked.filePaths)
      } catch (err) {
        return { ok: false, error: { kind: 'fail', message: err instanceof Error ? err.message : '导入本地图片失败' } }
      }
    }
  )
  ipcMain.handle(
    'topology:import-eve',
    async (_event, labPath: string): Promise<ApiResult<LocalTopologyPicture[]>> => {
      const path = String(labPath ?? '')
      const pics = await eve.getPictures(path)
      if (!pics.ok) return pics
      if (!pics.data.length) {
        return { ok: false, error: { kind: 'fail', message: '该实验在 EVE 中没有逻辑拓扑图片可导入' } }
      }
      const items: ImportedEvePicture[] = []
      for (const pic of pics.data) {
        const detail = await eve.getPictureDetail(path, pic.id)
        if (!detail.ok) return detail
        const data = await eve.getPictureData(path, pic.id)
        if (!data.ok) return data
        items.push({
          name: detail.data.name || pic.name,
          width: detail.data.width || pic.width,
          height: detail.data.height || pic.height,
          map: detail.data.map || '',
          dataUrl: data.data
        })
      }
      try {
        return importEveTopologyPictures(path, items)
      } catch (err) {
        return { ok: false, error: { kind: 'fail', message: err instanceof Error ? err.message : '导入 EVE 逻辑拓扑失败' } }
      }
    }
  )
  ipcMain.handle(
    'topology:data',
    (_event, labPath: string, id: string): ApiResult<string> => {
      try {
        return readTopologyPictureData(String(labPath ?? ''), String(id ?? ''))
      } catch (err) {
        return { ok: false, error: { kind: 'fail', message: err instanceof Error ? err.message : '读取逻辑拓扑图失败' } }
      }
    }
  )
  ipcMain.handle(
    'topology:remove',
    (_event, labPath: string, id: string): ApiResult<LocalTopologyPicture[]> => {
      try {
        return removeTopologyPicture(String(labPath ?? ''), String(id ?? ''))
      } catch (err) {
        return { ok: false, error: { kind: 'fail', message: err instanceof Error ? err.message : '移除逻辑拓扑图失败' } }
      }
    }
  )

  ipcMain.handle('traffic:start', (event, opts?: { labId?: string }) => {
    traffic.start(eve, event.sender, String(opts?.labId ?? ''), eve.getTenantId())
    return { ok: true, data: true }
  })
  ipcMain.handle('traffic:stop', () => {
    traffic.stop()
    return { ok: true, data: true }
  })
  ipcMain.handle('traffic:filters', (_event, labPath: string) => eve.getLabFilters(String(labPath ?? '')))
  ipcMain.handle('traffic:add-filter', (_event, labPath: string, input: TrafficFilterInput) =>
    eve.addLabFilter(String(labPath ?? ''), input)
  )
  ipcMain.handle('traffic:update-filter', (_event, labPath: string, uuid: string, input: TrafficFilterInput) =>
    eve.updateLabFilter(String(labPath ?? ''), String(uuid ?? ''), input)
  )
  ipcMain.handle('traffic:delete-filter', (_event, labPath: string, uuid: string) =>
    eve.deleteLabFilter(String(labPath ?? ''), String(uuid ?? ''))
  )
  ipcMain.handle('traffic:activate-filters', (_event, labPath: string) =>
    eve.activateLabFilters(String(labPath ?? ''))
  )
  ipcMain.handle('startup-configs:add', (_event, labPath: string, name: string) =>
    eve.addConfigSet(String(labPath ?? ''), String(name ?? ''))
  )
  ipcMain.handle('startup-configs:rename', (_event, labPath: string, id: number, name: string) =>
    eve.renameConfigSet(String(labPath ?? ''), Number(id), String(name ?? ''))
  )
  ipcMain.handle('startup-configs:remove', (_event, labPath: string, id: number) =>
    eve.deleteConfigSet(String(labPath ?? ''), Number(id))
  )
  ipcMain.handle('startup-configs:list', (_event, labPath: string, cfsid: string) =>
    eve.getLabConfigs(String(labPath ?? ''), String(cfsid ?? 'default'))
  )
  ipcMain.handle('startup-configs:get-node', (_event, labPath: string, nodeId: number, cfsid: string) =>
    eve.getNodeConfigText(String(labPath ?? ''), Number(nodeId), String(cfsid ?? 'default'))
  )
  ipcMain.handle(
    'startup-configs:put',
    (
      _event,
      labPath: string,
      configId: string | number,
      payload: { id: number; data: string; cfsid: string | number }
    ) => eve.putNodeConfig(String(labPath ?? ''), configId, payload)
  )
  ipcMain.handle('startup-configs:apply-all', (_event, labPath: string, key: string) =>
    eve.applyConfigSetAll(String(labPath ?? ''), String(key ?? '1'))
  )
  ipcMain.handle('traffic:is-enabled', () => sharedTrafficEnabled)
  ipcMain.handle('traffic:set-enabled', (event, enabled: boolean) => {
    sharedTrafficEnabled = Boolean(enabled)
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.id === event.sender.id) continue
      win.webContents.send('traffic:enabled', sharedTrafficEnabled)
    }
    return sharedTrafficEnabled
  })

  ipcMain.handle('capture:agent-health', () => eve.captureAgentHealth())
  ipcMain.handle(
    'capture:agent-start',
    async (event, payload: CaptureAgentStartPayload): Promise<ApiResult<CaptureAgentSession>> => {
      const req = payload && typeof payload === 'object' ? payload : ({} as CaptureAgentStartPayload)
      const res = await eve.captureAgentStart({
        labId: String(req.labId ?? ''),
        labPath: String(req.labPath ?? ''),
        nodeId: Number(req.nodeId),
        nodeName: String(req.nodeName ?? ''),
        ifaceId: Number(req.ifaceId),
        ifaceName: String(req.ifaceName ?? ''),
        filter: typeof req.filter === 'string' && req.filter.trim() ? req.filter.trim() : undefined
      })
      if (!res.ok) return res
      captureStreams.finalizeIfPresent(res.data.id, '重新开始')
      captureStreams.open(event.sender, res.data)
      return res
    }
  )
  ipcMain.handle(
    'capture:agent-start-global',
    async (event, payload: CaptureAgentStartGlobalPayload): Promise<ApiResult<CaptureAgentSession>> => {
      const req = payload && typeof payload === 'object' ? payload : ({} as CaptureAgentStartGlobalPayload)
      const res = await eve.captureAgentStartGlobal({
        labId: String(req.labId ?? ''),
        labPath: String(req.labPath ?? ''),
        filter: typeof req.filter === 'string' && req.filter.trim() ? req.filter.trim() : undefined
      })
      if (!res.ok) return res
      captureStreams.finalizeIfPresent(res.data.id, '重新开始')
      captureStreams.open(event.sender, res.data)
      return res
    }
  )
  ipcMain.handle('capture:agent-stop', async (_event, sessionId: string) => {
    const id = String(sessionId ?? '')
    const res = await eve.captureAgentStop(id)
    captureStreams.armStopFallback(id, 1500)
    return res
  })
  ipcMain.handle('capture:agent-export', async (event, sessionId: string, suggestedName: string) => {
    const id = String(sessionId ?? '')
    const pcap = await eve.captureAgentPcap(id)
    if (!pcap.ok) return pcap
    const safe =
      String(suggestedName || 'eve-capture')
        .replace(/[^\w.-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 60) || 'eve-capture'
    const filename = safe.toLowerCase().endsWith('.pcap') ? safe : `${safe}.pcap`
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    const options: SaveDialogOptions = {
      title: '导出 pcap',
      defaultPath: join(app.getPath('downloads'), filename),
      filters: [{ name: 'Wireshark 抓包文件', extensions: ['pcap'] }]
    }
    try {
      const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return { ok: true, data: null }
      writeFileSync(picked.filePath, pcap.data)
      return { ok: true, data: { path: picked.filePath, size: pcap.data.length } }
    } catch (err) {
      return {
        ok: false,
        error: { kind: 'fail', message: `写入 pcap 失败：${err instanceof Error ? err.message : String(err)}` }
      }
    }
  })

  ipcMain.handle(
    'capture:agent-replay',
    (_event, sessionId: string, payload: { data: string; nodeId?: number; ifaceId?: number }) =>
      eve.captureAgentReplay(String(sessionId ?? ''), {
        data: String(payload?.data ?? ''),
        nodeId: payload?.nodeId === undefined ? undefined : Number(payload.nodeId),
        ifaceId: payload?.ifaceId === undefined ? undefined : Number(payload.ifaceId)
      })
  )
  ipcMain.handle('console:set-mode', (_event, mode: string): ConsoleMode => {
    const normalized: ConsoleMode = mode === 'h5-only' ? 'h5-only' : 'direct'
    eve.setConsoleMode(normalized)
    updateStoredConsoleMode(normalized)
    return normalized
  })
  ipcMain.handle(
    'console:open',
    async (event, target: ConsoleTarget): Promise<ApiResult<ConsoleOpenResult>> => {
      if (!target || typeof target.url !== 'string') {
        return { ok: false, error: { kind: 'fail', message: '控制台参数无效' } }
      }
      const kind = target.kind || consoleConnectKindOf(target.consoleType, target.url)
      const h5Mode = eve.getConsoleMode() === 'h5-only'
      if (kind === 'vnc') {
        // H5 模式：VNC 与 telnet/RDP 一样经 EVE 控制台票据通道（/console-ws）转发，
        // 不再直连节点 VNC 端口（内网/反向代理环境不可达，且切换标签会断）
        if (h5Mode) {
          if (typeof target.path !== 'string' || !target.path) {
            return { ok: false, error: { kind: 'fail', message: '缺少实验路径，无法申请 H5 控制台票据' } }
          }
          const ticket = await eve.getConsoleTicket(target.path, target.nodeId)
          if (!ticket.ok) return { ok: false, error: ticket.error }
          let wsUrl = ''
          try {
            wsUrl = eve.consoleWebSocketUrl(ticket.data.ticket, ticket.data.sat)
          } catch (err) {
            return {
              ok: false,
              error: { kind: 'fail', message: err instanceof Error ? err.message : '无法构造 VNC 控制台地址' }
            }
          }
          const proxy = await consoleWsProxies.open(wsUrl, null)
          if (!proxy.ok) return { ok: false, error: { kind: 'network', message: proxy.error } }
          const sessionId = randomUUID()
          sessionProxies.set(sessionId, proxy.id)
          return { ok: true, data: { sessionId, transport: 'vnc', connectUrl: proxy.url } }
        }
        const ep = resolveConsoleEndpoint(
          target.url,
          target.eveHost || eve.getServerHost(),
          target.nodeId,
          'vnc'
        )
        const bridge = await vncBridges.open(ep.host, ep.port)
        if (!bridge.ok) return { ok: false, error: { kind: 'fail', message: bridge.error } }
        const sessionId = randomUUID()
        sessionBridges.set(sessionId, bridge.id)
        return { ok: true, data: { sessionId, transport: 'vnc', connectUrl: bridge.url } }
      }
      if (kind === 'rdp') {
        if (typeof target.path !== 'string' || !target.path) {
          return { ok: false, error: { kind: 'fail', message: '缺少实验路径，无法申请 RDP 控制台票据' } }
        }
        const ticket = await eve.getConsoleTicket(target.path, target.nodeId, 'guac')
        if (!ticket.ok) return { ok: false, error: ticket.error }
        let wsUrl = ''
        try {
          wsUrl = eve.consoleWebSocketUrl(ticket.data.ticket, ticket.data.sat)
        } catch (err) {
          return {
            ok: false,
            error: { kind: 'fail', message: err instanceof Error ? err.message : '无法构造 RDP 控制台地址' }
          }
        }
        // 渲染进程无法信任 EVE 自签证书，必须由主进程代理并放行该证书
        const proxy = await consoleWsProxies.open(wsUrl)
        if (!proxy.ok) return { ok: false, error: { kind: 'network', message: proxy.error } }
        const sessionId = randomUUID()
        sessionProxies.set(sessionId, proxy.id)
        return { ok: true, data: { sessionId, transport: 'rdp', connectUrl: proxy.url } }
      }
      if (eve.getConsoleMode() === 'h5-only') {
        if (typeof target.path !== 'string' || !target.path) {
          return { ok: false, error: { kind: 'fail', message: '缺少实验路径，无法申请 H5 控制台票据' } }
        }
        const ticket = await eve.getConsoleTicket(target.path, target.nodeId)
        if (!ticket.ok) return { ok: false, error: ticket.error }
        let wsUrl = ''
        try {
          wsUrl = eve.consoleWebSocketUrl(ticket.data.ticket, ticket.data.sat)
        } catch (err) {
          return {
            ok: false,
            error: { kind: 'fail', message: err instanceof Error ? err.message : '无法构造控制台通道地址' }
          }
        }
        return consoles.openH5(wsUrl, event.sender)
      }
      return consoles.open(target.url, event.sender)
    }
  )
  ipcMain.handle('console:open-window', (_event, target: ConsoleTarget): ApiResult<boolean> => {
    if (
      !target ||
      typeof target.nodeId !== 'number' ||
      typeof target.nodeName !== 'string' ||
      typeof target.url !== 'string'
    ) {
      return { ok: false, error: { kind: 'fail', message: '控制台窗口参数无效' } }
    }
    try {
      return openDetachedConsole(target)
    } catch (err) {
      return {
        ok: false,
        error: { kind: 'fail', message: err instanceof Error ? err.message : '无法打开控制台窗口' }
      }
    }
  })
  ipcMain.handle('window-console:list', (): DetachedConsoleTab[] =>
    detachedTabs.map((tab) => ({ ...tab }))
  )
  ipcMain.handle('window-console:minimize-capsule', () => {
    if (detachedWindow && !detachedWindow.isDestroyed()) detachedWindow.hide()
    sendToMainWindow('capsule:upsert', {
      id: 'console',
      label: '控制台',
      hint: `${detachedTabs.length} 标签`
    })
    return { ok: true, data: true }
  })
  ipcMain.handle('window-console:restore', () => {
    sendToMainWindow('capsule:remove', 'console')
    if (detachedWindow && !detachedWindow.isDestroyed()) {
      if (detachedWindow.isMinimized()) detachedWindow.restore()
      detachedWindow.show()
      detachedWindow.focus()
    } else {
      return { ok: false, error: { kind: 'fail', message: '控制台窗口尚未打开' } }
    }
    return { ok: true, data: true }
  })
  ipcMain.handle(
    'window-console:move-tab',
    (event, tabId: string, toIndex: number): DetachedConsoleTab[] => {
      if (detachedOwnerId !== 0 && event.sender.id === detachedOwnerId) {
        const from = detachedTabs.findIndex((tab) => tab.tabId === tabId)
        if (from >= 0) {
          const [item] = detachedTabs.splice(from, 1)
          const target = Math.max(0, Math.min(detachedTabs.length, Math.round(Number(toIndex) || 0)))
          detachedTabs.splice(target, 0, item)
          sendDetachedTabs()
        }
      }
      return detachedTabs.map((tab) => ({ ...tab }))
    }
  )
  ipcMain.handle(
    'window-console:remove-tab',
    (event, tabId: string): DetachedConsoleTab[] => {
      if (detachedOwnerId !== 0 && event.sender.id === detachedOwnerId) {
        const index = detachedTabs.findIndex((tab) => tab.tabId === tabId)
        if (index >= 0) detachedTabs.splice(index, 1)
        if (!detachedTabs.length) {
          if (detachedWindow && !detachedWindow.isDestroyed()) detachedWindow.close()
        } else {
          sendDetachedTabs()
        }
      }
      return detachedTabs.map((tab) => ({ ...tab }))
    }
  )
  ipcMain.on('console:write', (event, sessionId: string, data: string) => {
    consoles.write(String(sessionId ?? ''), data, event.sender)
  })
  ipcMain.on('console:close', (event, sessionId: string) => {
    const id = String(sessionId ?? '')
    consoles.close(id, event.sender)
    const bridgeId = sessionBridges.get(id)
    if (bridgeId) {
      vncBridges.close(bridgeId)
      sessionBridges.delete(id)
    }
    const proxyId = sessionProxies.get(id)
    if (proxyId) {
      consoleWsProxies.close(proxyId)
      sessionProxies.delete(id)
    }
  })

  ipcMain.on('workspace:share', (event, state: { labPath: string; snapshot: unknown }) => {
    if (mainWindow && event.sender.id !== mainWindow.webContents.id) return
    sharedWorkspace = { labPath: String(state?.labPath ?? ''), snapshot: state?.snapshot ?? null }
    for (const entry of captureWindows.values()) {
      if (!entry.win.isDestroyed()) entry.win.webContents.send('workspace:sync', sharedWorkspace)
    }
  })
  ipcMain.handle('workspace:shared', () => sharedWorkspace)
  ipcMain.handle('capture-window:open', (event, opts?: CaptureWindowOpenOpts) => {
    const req = opts && typeof opts === 'object' ? opts : {}
    // 从抓包窗口内部再点「新建抓包」时按新 key 打开独立窗口
    if (captureEntryOf(event.sender) && !req.key && req.nodeId) {
      ensureCaptureWindow({ ...req, key: `node:${req.nodeId}:${Date.now()}` })
      return { ok: true, data: true }
    }
    ensureCaptureWindow(req)
    return { ok: true, data: true }
  })
  ipcMain.handle('capture-window:init-state', (event) => captureEntryOf(event.sender)?.init ?? null)
  ipcMain.handle('capture-window:minimize-capsule', (event) => {
    const entry = captureEntryOf(event.sender)
    if (entry) entry.win.hide()
    sendToMainWindow('capsule:upsert', {
      id: captureCapsuleId(entry?.key || 'general'),
      label: entry?.label ? `报文捕获 · ${entry.label}` : '报文捕获',
      hint: '报文捕获已缩小'
    })
    return { ok: true, data: true }
  })
  ipcMain.on('capture-window:update-capsule', (event, hint: string) => {
    const entry = captureEntryOf(event.sender)
    if (!entry) return
    sendToMainWindow('capsule:upsert', {
      id: captureCapsuleId(entry.key),
      label: `报文捕获 · ${entry.label}`,
      hint: String(hint || '已打开')
    })
  })
  ipcMain.handle('capture-window:restore', (_event, capsuleId?: string) => {
    const key = String(capsuleId || 'capture:general').replace(/^capture:/, '')
    const entry = captureWindows.get(key)
    if (!entry || entry.win.isDestroyed()) {
      return { ok: false, error: { kind: 'fail', message: '报文捕获窗口已关闭' } }
    }
    sendToMainWindow('capsule:remove', captureCapsuleId(key))
    if (entry.win.isMinimized()) entry.win.restore()
    separateCaptureWindow(entry.win)
    entry.win.show()
    entry.win.focus()
    return { ok: true, data: true }
  })
  ipcMain.on('capture-window:close', (event) => {
    const entry = captureEntryOf(event.sender)
    if (entry) entry.win.close()
  })
  ipcMain.on('capture:flow', (event, payload: unknown) => {
    if (!captureEntryOf(event.sender)) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('capture:flow', payload)
    }
  })

  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  // 浮动窗口内任意位置被按下时主动抬到顶层，避免被其它子窗口压住
  ipcMain.on('window:bring-to-front', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.moveTop()
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    icon: app.isPackaged ? undefined : join(__dirname, '../../build/icon.png'),
    title: 'EVE-NG Desktop',
    backgroundColor: '#0e1a2b',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath(),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const current = new URL(mainWindow?.webContents.getURL() || 'file:///')
      const next = new URL(url)
      if (next.origin !== current.origin) event.preventDefault()
    } catch {
      event.preventDefault()
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    captureStreams.closeAll('窗口已关闭')
    // 先置空再关闭子窗口，避免子窗口 closed 回调向已销毁的主窗口发消息
    mainWindow = null
    if (detachedWindow && !detachedWindow.isDestroyed()) detachedWindow.close()
    for (const entry of captureWindows.values()) if (!entry.win.isDestroyed()) entry.win.close()
    consoles.disposeAll()
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  void app.whenReady().then(() => {
    // 更新检查与下载使用 Chromium 网络栈，遵循系统代理 / PAC
    setNetworkFetch((url, init) => net.fetch(url, init))
    Menu.setApplicationMenu(null)
    registerIpc()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    consoles.disposeAll()
    vncBridges.closeAll()
    sessionBridges.clear()
    consoleWsProxies.closeAll()
    sessionProxies.clear()
    traffic.stop()
    if (process.platform !== 'darwin') app.quit()
  })
}
