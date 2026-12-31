import { app, BrowserWindow, dialog, ipcMain, Menu, net, shell, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ApiResult,
  CaptureAgentSession,
  CaptureAgentStartPayload,
  CaptureStartInfo,
  CaptureStartPayload,
  ConsoleMode,
  ConsoleOpenResult,
  ConsoleTarget,
  DetachedConsoleTab,
  EveInterface,
  EveStatusData,
  LocalTopologyPicture,
  LoginPayload,
  NodeAction,
  NodePositionMove
} from '@shared/types'
import { EveClient } from './eve-client'
import { loadProfile, saveProfile, updateStoredConsoleMode } from './store'
import { ConsoleManager } from './telnet'
import { CaptureStreamManager } from './capture-stream'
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
const captureStreams = new CaptureStreamManager(eve)

// 独立窗口控制台：单个无边框窗口 + 多标签（之后打开的独立控制台都会加入这个窗口）
let detachedWindow: BrowserWindow | null = null
let detachedOwnerId = 0
const detachedTabs: DetachedConsoleTab[] = []

function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

function detachedRendererLocation(): { url?: string; query?: Record<string, string> } {
  const query: Record<string, string> = { mode: 'console' }
  if (process.env.ELECTRON_RENDERER_URL) {
    const u = new URL(process.env.ELECTRON_RENDERER_URL)
    for (const [key, value] of Object.entries(query)) u.searchParams.set(key, value)
    return { url: u.toString() }
  }
  return { query }
}

function sendDetachedTabs(focusTabId?: string | null): void {
  if (!detachedWindow || detachedWindow.isDestroyed()) return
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
  win.webContents.on('did-finish-load', () => {
    if (detachedWindow === win) sendDetachedTabs()
  })
  win.on('closed', () => {
    consoles.disposeOwner(ownerId)
    if (detachedWindow === win) {
      detachedWindow = null
      detachedTabs.length = 0
      detachedOwnerId = 0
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
      vendorHint: target.vendorHint
    }
    detachedTabs.push(tab)
    sendDetachedTabs(tab.tabId)
  }
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
  return { ok: true, data: true }
}

function safeFileName(input: string): string {
  return (
    String(input ?? '')
      .replace(/[^\w.-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'capture'
  )
}

const CAPTURE_DRY = process.env.EVE_DESKTOP_CAPTURE_DRY === '1'

async function handleCaptureStart(payload: CaptureStartPayload): Promise<ApiResult<CaptureStartInfo>> {
  const path = String(payload?.path ?? '')
  const nodeId = Number(payload?.nodeId)
  const ifaceId = Number(payload?.ifaceId)
  if (!path || !Number.isFinite(nodeId) || !Number.isFinite(ifaceId)) {
    return { ok: false, error: { kind: 'fail', message: '抓包参数无效' } }
  }
  const started = await eve.startCapture(path, nodeId, ifaceId)
  if (!started.ok) return { ok: false, error: started.error }
  const rdp = await eve.downloadCaptureRdp(started.data.url)
  if (!rdp.ok) return { ok: false, error: rdp.error }

  const dir = join(app.getPath('temp'), 'eve-ng-desktop-captures')
  mkdirSync(dir, { recursive: true })
  const file = join(
    dir,
    `${safeFileName(payload.nodeName)}_${safeFileName(payload.ifaceName)}_${started.data.port}.rdp`
  )
  writeFileSync(file, rdp.data, 'utf8')

  let opened = false
  let message = '抓包已启动'
  if (CAPTURE_DRY) {
    message = '抓包已启动（演练模式，未拉起系统 RDP 客户端）'
  } else if (process.platform === 'win32') {
    try {
      const child = spawn('mstsc.exe', [file], { detached: true, stdio: 'ignore' })
      child.unref()
      opened = true
      message = '抓包已启动，抓包窗口（Wireshark）将通过系统远程桌面打开'
    } catch {
      message = `抓包已启动，但无法自动打开窗口，请手动打开 ${file}`
    }
  } else {
    const err = await shell.openPath(file)
    if (err) {
      message = `抓包已启动，请手动打开 RDP 文件：${file}`
    } else {
      opened = true
      message = '抓包已启动，已交给系统打开抓包窗口'
    }
  }

  // .rdp 由本应用生成并含临时会话信息，系统客户端读取后延迟清理
  const timer = setTimeout(() => {
    try {
      unlinkSync(file)
    } catch {
      /* 文件可能已被系统客户端或用户移动 */
    }
  }, 180000)
  timer.unref?.()

  return {
    ok: true,
    data: {
      port: started.data.port,
      url: started.data.url,
      rdpPath: file,
      opened,
      message
    }
  }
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
        'https://creativecommons.org/licenses/by-nc-sa/4.0'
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
  ipcMain.handle('eve:capture-start', (_event, payload: CaptureStartPayload) => handleCaptureStart(payload))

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
      if (eve.getConsoleMode() === 'h5-only') {
        if (typeof target.path !== 'string' || !target.path) {
          return { ok: false, error: { kind: 'fail', message: '缺少实验路径，无法申请 H5 控制台票据' } }
        }
        if (/^(?:https?:\/\/)?\/(?:rdp|vnc|spice)\//i.test(target.url) || /^(rdp|vnc|spice)/i.test(target.url)) {
          return {
            ok: false,
            error: { kind: 'fail', message: '仅 H5 终端模式暂只支持 Telnet 节点，该节点为图形控制台' }
          }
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
  ipcMain.handle('window-console:dock-tab', (event, tabId: string): DetachedConsoleTab[] => {
    if (detachedOwnerId !== 0 && event.sender.id === detachedOwnerId) {
      const index = detachedTabs.findIndex((tab) => tab.tabId === tabId)
      if (index >= 0) {
        const [tab] = detachedTabs.splice(index, 1)
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('console:redock', { ...tab })
          if (mainWindow.isMinimized()) mainWindow.restore()
          mainWindow.show()
          mainWindow.focus()
        }
        if (!detachedTabs.length) {
          if (detachedWindow && !detachedWindow.isDestroyed()) detachedWindow.close()
        } else {
          sendDetachedTabs()
        }
        return detachedTabs.map((item) => ({ ...item }))
      }
    }
    return detachedTabs.map((item) => ({ ...item }))
  })
  ipcMain.on('console:write', (event, sessionId: string, data: string) => {
    consoles.write(String(sessionId ?? ''), data, event.sender)
  })
  ipcMain.on('console:close', (event, sessionId: string) => {
    consoles.close(String(sessionId ?? ''), event.sender)
  })

  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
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
    if (detachedWindow && !detachedWindow.isDestroyed()) detachedWindow.close()
    consoles.disposeAll()
    mainWindow = null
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
    if (process.platform !== 'darwin') app.quit()
  })
}
