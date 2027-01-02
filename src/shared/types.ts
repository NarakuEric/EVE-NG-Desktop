import type { TermVendor } from './term-highlight'

export type JsStatus = 'success' | 'fail' | 'error' | 'unauthorized' | 'forbidden'

export interface JsResponse<T = unknown> {
  code?: number | string
  status?: JsStatus | string
  message?: string
  data?: T
}

export type ApiErrorKind = 'auth' | 'forbidden' | 'fail' | 'error' | 'network' | 'protocol'

/** 控制台通道模式：direct=直连节点 telnet 端口；h5-only=通过 EVE 控制台票据（H5 通道） */
export type ConsoleMode = 'direct' | 'h5-only'

export interface ApiError {
  kind: ApiErrorKind
  message: string
  code?: number | string
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError }

export interface EveUser {
  username: string
  name: string
  email: string
  role: string
  folder: string
  lang?: string
  tenant?: number | string
  html5?: number | string
  [key: string]: unknown
}

export interface EveStatusData {
  version?: string
  cpu?: number | string
  mem?: number | string
  memtotal?: number | string
  disk?: number | string
  diskavailable?: number | string
  qemu?: number
  docker?: number
  iol?: number
  dynamips?: number
  vpcs?: number
  [key: string]: unknown
}

export interface EveNode {
  id: number
  name: string
  type: string
  template: string
  image: string
  icon: string
  console: string
  left: number
  top: number
  width: number
  status: number
  url: string
  ram?: number
  cpu?: number
  ethernet?: number
  serial?: number
  nvram?: number
  delay?: number
  cpu_usage?: number
  ram_usage?: number
  disk_usage?: number
  /** 启动配置：0=未配置，1=默认，其余为配置集 id */
  config?: string
  /** 节点所属 lab 的编号（抓包等接口需要） */
  lab_id?: number | string
  [key: string]: unknown
}

export interface EveConfigSet {
  id: number
  name: string
}

export interface EveInterface {
  id: number
  name: string
  type: 'ethernet' | 'serial'
}

export interface EvePictureInfo {
  id: number
  name: string
  type: string
  width: number
  height: number
}

export interface EvePictureDetail extends EvePictureInfo {
  /** EVE 返回的 <area ...> 图片映射 HTML（href 内含 {{NODE<id>}} 占位） */
  map: string
}

/** 本地保存的逻辑拓扑图片（按实验存放在本机 userData，不再每次从 EVE 拉取） */
export interface LocalTopologyPicture {
  id: string
  name: string
  width: number
  height: number
  /** local = 本机导入的图片；eve = 从 EVE 一次性导入并缓存的图片（保留热点映射） */
  source: 'local' | 'eve'
  /** EVE 的 <area> 图片映射 HTML；本机导入的图片为空字符串 */
  map: string
  addedAt: number
}

/** capture-agent 健康检查响应 */
export interface CaptureAgentHealth {
  version: string
  tcpdump: boolean
  tcpdumpVersion: string
  activeSessions: number
  liveSnaplen: number
  features?: {
    filter?: boolean
    fullPacket?: boolean
    replay?: boolean
    /** 实验级全局抓包（单进程复用全部 tap） */
    global?: boolean
    /** cBPF 内核态过滤 */
    kernelBpf?: boolean
  }
}

/** capture-agent 抓包会话 */
export interface CaptureAgentSession {
  id: string
  labId: string
  labPath: string
  nodeId: number
  nodeName: string
  ifaceId: number
  ifaceName: string
  tap: string
  wrapper: string
  startedAt: number
  liveSnaplen: number
  filter?: string
  /** 是否为全局抓包会话 */
  global?: boolean
  /** 全局抓包监听的 tap 数量 */
  tapCount?: number
  /** 全局抓包建立 socket 的耗时（毫秒） */
  setupMs?: number
  taps?: string[]
  errors?: string[]
}

export interface CaptureAgentStartPayload {
  labId: string
  labPath: string
  nodeId: number
  nodeName: string
  ifaceId: number
  ifaceName: string
  /** BPF 抓包过滤器（如 "tcp port 179"），由 tcpdump 编译执行 */
  filter?: string
}

/** 实验级全局抓包：自动监听该实验所有运行中节点的接口 */
export interface CaptureAgentStartGlobalPayload {
  labId: string
  labPath: string
  filter?: string
}

export interface CaptureReplayPayload {
  data: string
  nodeId?: number
  ifaceId?: number
}

export interface CaptureReplayResult {
  sent: number
  tap: string
  nodeId?: number
  ifaceId?: number
}

/** capture-agent WebSocket 推送的单个报文（data 为 base64，实时预览截断到 liveSnaplen） */
export interface CapturePacketWire {
  n: number
  ts: number
  ts_sec: number
  ts_usec: number
  len: number
  cap: number
  data: string
  /** 全局抓包时随包携带的来源节点 / 接口 */
  nodeId?: number
  ifaceId?: number
  tap?: string
}

export interface CaptureStreamEvent {
  sessionId: string
  type: 'start' | 'packets' | 'end' | 'error'
  session?: CaptureAgentSession
  items?: CapturePacketWire[]
  reason?: string
  stats?: { packets: number; bytes: number; dropped?: number }
  message?: string
}

export interface CapturePcapExport {
  path: string
  size: number
}

export interface EveNetwork {
  id: number
  name: string
  type: string
  left: number
  top: number
  visibility: number
  icon: string
  width?: number
  color?: string
  linkstyle?: string
  style?: string
  label?: string
  count?: number
  [key: string]: unknown
}

export interface EveTopoLink {
  type?: string
  source: string
  source_type?: string
  source_label?: string
  source_node_name?: string
  source_interfaceId?: number | string
  destination: string
  destination_type?: string
  destination_label?: string
  destination_node_name?: string
  destination_interfaceId?: number | string
  network_id?: number | string
  style?: string
  linkstyle?: string
  label?: string
  labelpos?: string
  color?: string
  stub?: string
  width?: string
  curviness?: string
  beziercurviness?: string
  round?: string
  midpoint?: string
  srcpos?: string
  dstpos?: string
  [key: string]: unknown
}

export interface EveLabMeta {
  id?: string
  name: string
  filename?: string
  author?: string
  description?: string
  version?: string
  body?: string
  linkwidth?: string | number
  grid?: number
  lock?: number
  scripttimeout?: number
  countdown?: number
  [key: string]: unknown
}

export interface EveFolderEntry {
  name: string
  path: string
  mtime?: string
  [key: string]: unknown
}

export interface EveLabEntry {
  file: string
  path: string
  mtime?: string
  [key: string]: unknown
}

export interface FolderListing {
  folders: EveFolderEntry[]
  labs: EveLabEntry[]
}

export interface LabSnapshot {
  path: string
  meta: EveLabMeta
  nodes: EveNode[]
  networks: EveNetwork[]
  topology: EveTopoLink[]
  configSets: EveConfigSet[]
  fetchedAt: number
}

export interface ProfileRecord {
  url: string
  username: string
  password: string
  remember: boolean
  consoleMode: ConsoleMode
}

/** 已保存的服务器连接：每个服务器独立保存用户名、加密密码与控制台模式 */
export interface SavedServer {
  url: string
  username: string
  password: string
  remember: boolean
  consoleMode: ConsoleMode
}

export interface LoginPayload {
  url: string
  username: string
  password: string
  remember: boolean
  consoleMode: ConsoleMode
}

export interface LoginResult {
  user: EveUser
  status: EveStatusData
}

export type NodeAction = 'start' | 'stop' | 'wipe' | 'export'

/** 拖动后写回 EVE 的节点坐标（PUT /labs/{lab}/nodes 批量接口的元素） */
export interface NodePositionMove {
  id: number
  left: number
  top: number
}

export interface ConsoleTarget {
  nodeId: number
  nodeName: string
  url: string
  /** 节点所属实验路径（H5 终端 / RDP 票据必需） */
  path?: string
  /** 根据镜像名推断的控制台厂商提示（用于终端语法高亮） */
  vendorHint?: TermVendor
  /** 控制台类型；缺省按 console / url 自动推断 */
  kind?: 'telnet' | 'vnc' | 'rdp'
  /** console 字段（用于推断 vnc / rdp） */
  consoleType?: string
  /** EVE 服务器主机（VNC 地址缺失时兜底） */
  eveHost?: string
}

export interface ConsoleOpenResult {
  sessionId: string
  /** 图形控制台通道类型；telnet / h5-telnet 走 xterm.js */
  transport?: 'telnet' | 'h5-telnet' | 'vnc' | 'rdp'
  /** VNC 本地代理或 RDP Guacamole WebSocket 地址 */
  connectUrl?: string
}

export interface ConsoleDataEvent {
  sessionId: string
  data: string
}

export interface DetachedConsoleTab {
  tabId: string
  nodeId: number
  nodeName: string
  url: string
  path: string
  vendorHint?: TermVendor
  kind?: 'telnet' | 'vnc' | 'rdp'
  consoleType?: string
  eveHost?: string
  transport?: 'telnet' | 'h5-telnet' | 'vnc' | 'rdp'
  connectUrl?: string
}

export interface DetachedTabsState {
  tabs: DetachedConsoleTab[]
  focusTabId?: string | null
}

export interface ConsoleExitEvent {
  sessionId: string
  reason?: string
}

export interface AppInfo {
  name: string
  version: string
  buildId?: string
  builtAt?: string
}

export interface BuildMeta {
  version: string
  buildId: string
  builtAt: string
  stamp?: string
}

export interface AuthorInfo {
  name: string
  github: string
  githubRepo: string
  homepage: string
  homepageLabel?: string
  license: string
  since: number
  statement: string
}

// ==================== 更新中心 ====================

/** 官方更新源配置：编译期固化进主进程，运行时支持环境变量覆盖 */
export interface UpdateSourceConfig {
  /** GitHub 仓库，形如 owner/repo */
  githubRepo: string
  githubApi: string
  releaseTagPrefix: string
  officialUrl: string
  /** 官方清单 Ed25519 公钥（SPKI DER base64） */
  publicKey: string
  keyId: string
  rawBranch: string
  manifestPath: string
  rawBase: string
}

export type UpdateChannel = 'github'
export type UpdateChannelState = 'ok' | 'same' | 'unavailable' | 'error'

/** 更新清单：Release 的 latest.json 与仓库分支 updates/latest.json 共用同一结构 */
export interface UpdateManifest {
  version: string
  buildId: string
  builtAt: string
  fileName: string
  size: number
  sha512: string
  notes?: string
  /** 由 GitHub API 在运行时动态填充 */
  downloadUrl?: string
  releaseUrl?: string
  /** Ed25519 签名（对去掉 signature / keyId / 运行时字段后的规范 JSON） */
  signature?: string
  keyId?: string
}

export interface UpdateChannelResult {
  channel: UpdateChannel
  state: UpdateChannelState
  version?: string
  error?: string
}

export interface UpdateCheckResult {
  currentVersion: string
  available: boolean
  channel: UpdateChannel | null
  manifest: UpdateManifest | null
  channels: UpdateChannelResult[]
  sourceConfigured: boolean
  officialUrl: string
  signatureVerified: boolean
  error?: string
}

export interface UpdateProgress {
  phase: 'downloading' | 'verifying' | 'installing'
  percent: number
  text: string
}

export interface UpdateSourceInfo {
  githubRepo: string
  officialUrl: string
  keyId?: string
}

export interface UpdateInstallResult {
  ok: boolean
  error?: string
}

export interface LocalInstallPickResult extends UpdateInstallResult {
  canceled?: boolean
}

export interface TrafficMatchInfo {
  nodeId: number
  ifaceId: string
  filters: { uuid: string; packets: number; bytes: number; color: string; title: string }[]
}

export interface TrafficFilterInfo {
  uuid: string
  color: string
  title: string
  expr: string
  enabled: number
  timeout: number
}

export interface TrafficFilterInput {
  expr: string
  title?: string
  color?: string
  enabled?: boolean
  timeout?: number
}

export interface StartupConfigInfo {
  id: string
  nodeId: number
  data: string
  cfsid: string
}

export interface CaptureWindowOpenOpts {
  key?: string
  label?: string
  nodeId?: number | null
  nodeName?: string
  ifaceId?: number | null
  ifaceName?: string
}

export interface CaptureWindowInit {
  key: string
  label: string
  presetNodeId?: number | null
  presetIfaceId?: number | null
}

export interface CaptureFlowHint {
  nodeId: number
  ifaceId: number
  protocol: string
  srcMac?: string
  dstMac?: string
  /** 解析摘要与传输层特征：让主窗口判断该报文是请求（发包）还是应答（回包） */
  info?: string
  tcpFlags?: number
  srcPort?: number
  dstPort?: number
  transport?: string
}

export interface SharedWorkspaceState {
  labPath: string
  snapshot: unknown
}

export interface EveBridge {
  app: {
    info: () => Promise<AppInfo>
  }
  auth: {
    savedProfile: () => Promise<ProfileRecord | null>
    servers: () => Promise<SavedServer[]>
    removeServer: (url: string) => Promise<SavedServer[]>
    login: (payload: LoginPayload) => Promise<ApiResult<LoginResult>>
    logout: () => Promise<void>
  }
  status: () => Promise<ApiResult<EveStatusData>>
  folder: (path: string) => Promise<ApiResult<FolderListing>>
  labSnapshot: (path: string) => Promise<ApiResult<LabSnapshot>>
  labNodes: (path: string) => Promise<ApiResult<EveNode[]>>
  nodeAction: (
    path: string,
    nodeId: number | undefined,
    action: NodeAction
  ) => Promise<ApiResult<string>>
  applyConfigSet: (path: string, value: string) => Promise<ApiResult<string>>
  moveNodes: (path: string, moves: NodePositionMove[]) => Promise<ApiResult<string>>
  moveNetwork: (path: string, networkId: number, left: number, top: number) => Promise<ApiResult<string>>
  nodeInterfaces: (path: string, nodeId: number) => Promise<ApiResult<EveInterface[]>>
  pictures: (path: string) => Promise<ApiResult<EvePictureInfo[]>>
  picture: (path: string, id: number) => Promise<ApiResult<EvePictureDetail>>
  pictureData: (path: string, id: number) => Promise<ApiResult<string>>
  topology: {
    list: (labPath: string) => Promise<ApiResult<LocalTopologyPicture[]>>
    importLocal: (labPath: string) => Promise<ApiResult<LocalTopologyPicture[]>>
    importEve: (labPath: string) => Promise<ApiResult<LocalTopologyPicture[]>>
    data: (labPath: string, id: string) => Promise<ApiResult<string>>
    remove: (labPath: string, id: string) => Promise<ApiResult<LocalTopologyPicture[]>>
  }
  sessionState: () => Promise<{ loggedIn: boolean; user: EveUser; status: EveStatusData }>
  labWindow: {
    open: (labPath: string) => Promise<ApiResult<boolean>>
    list: () => Promise<string[]>
    activate: (labPath: string) => Promise<ApiResult<boolean>>
    close: (labPath: string) => Promise<ApiResult<boolean>>
    onChanged: (cb: (opened: string[]) => void) => () => void
  }
  capture: {
    agentHealth: () => Promise<ApiResult<CaptureAgentHealth>>
    startAgent: (payload: CaptureAgentStartPayload) => Promise<ApiResult<CaptureAgentSession>>
    startGlobal: (payload: CaptureAgentStartGlobalPayload) => Promise<ApiResult<CaptureAgentSession>>
    stopAgent: (sessionId: string) => Promise<ApiResult<null>>
    exportPcap: (sessionId: string, suggestedName: string) => Promise<ApiResult<CapturePcapExport | null>>
    replay: (sessionId: string, payload: CaptureReplayPayload) => Promise<ApiResult<CaptureReplayResult>>
    onEvent: (cb: (event: CaptureStreamEvent) => void) => () => void
  }
  traffic: {
    start: (opts?: { labId?: string }) => Promise<ApiResult<boolean>>
    stop: () => Promise<ApiResult<boolean>>
    filters: (labPath: string) => Promise<ApiResult<TrafficFilterInfo[]>>
    addFilter: (labPath: string, input: TrafficFilterInput) => Promise<ApiResult<string>>
    updateFilter: (labPath: string, uuid: string, input: TrafficFilterInput) => Promise<ApiResult<boolean>>
    deleteFilter: (labPath: string, uuid: string) => Promise<ApiResult<boolean>>
    activateFilters: (labPath: string) => Promise<ApiResult<{ activated: number }>>
    setEnabled: (enabled: boolean) => Promise<boolean>
    isEnabled: () => Promise<boolean>
    onEnabled: (cb: (enabled: boolean) => void) => () => void
    onMatches: (cb: (matches: TrafficMatchInfo[]) => void) => () => void
  }
  openConsoleWindow: (target: ConsoleTarget) => Promise<ApiResult<boolean>>
  setConsoleMode: (mode: ConsoleMode) => Promise<ConsoleMode>
  windowConsole: {
    list: () => Promise<DetachedConsoleTab[]>
    removeTab: (tabId: string) => Promise<DetachedConsoleTab[]>
    moveTab: (tabId: string, toIndex: number) => Promise<DetachedConsoleTab[]>
    minimizeToCapsule: () => Promise<ApiResult<boolean>>
    restore: () => Promise<ApiResult<boolean>>
    onTabs: (cb: (state: DetachedTabsState) => void) => () => void
  }
  startupConfigs: {
    add: (labPath: string, name: string) => Promise<ApiResult<number>>
    rename: (labPath: string, id: number, name: string) => Promise<ApiResult<boolean>>
    remove: (labPath: string, id: number) => Promise<ApiResult<boolean>>
    listConfigs: (labPath: string, cfsid: string) => Promise<ApiResult<StartupConfigInfo[]>>
    getNodeConfigText: (labPath: string, nodeId: number, cfsid: string) => Promise<ApiResult<string>>
    putConfig: (
      labPath: string,
      configId: string | number,
      payload: { id: number; data: string; cfsid: string | number }
    ) => Promise<ApiResult<boolean>>
    applyAll: (labPath: string, key: string) => Promise<ApiResult<boolean>>
  }
  captureWindow: {
    open: (opts?: CaptureWindowOpenOpts) => Promise<ApiResult<boolean>>
    minimizeToCapsule: () => Promise<ApiResult<boolean>>
    restore: (capsuleId?: string) => Promise<ApiResult<boolean>>
    close: () => void
    updateCapsule: (hint: string) => void
    initState: () => Promise<CaptureWindowInit | null>
    onInit: (cb: (init: CaptureWindowInit) => void) => () => void
    emitFlow: (payload: CaptureFlowHint) => void
    onFlow: (cb: (payload: CaptureFlowHint) => void) => () => void
  }
  workspaceShare: (state: SharedWorkspaceState) => void
  workspaceShared: () => Promise<SharedWorkspaceState>
  onWorkspaceSync: (cb: (state: SharedWorkspaceState) => void) => () => void
  capsule: {
    onUpsert: (cb: (item: { id: string; label: string; hint: string }) => void) => () => void
    onRemove: (cb: (id: string) => void) => () => void
  }
  window: {
    minimize: () => void
    close: () => void
    bringToFront: () => void
  }
  updater: {
    check: () => Promise<UpdateCheckResult>
    source: () => Promise<UpdateSourceInfo>
    install: () => Promise<UpdateInstallResult>
    installLocal: (filePath: string) => Promise<UpdateInstallResult>
    pickAndInstallLocal: () => Promise<LocalInstallPickResult>
    openExternal: (url: string) => Promise<void>
    onProgress: (cb: (progress: UpdateProgress) => void) => () => void
  }
  console: {
    open: (target: ConsoleTarget, cols: number, rows: number) => Promise<ApiResult<ConsoleOpenResult>>
    write: (sessionId: string, data: string) => void
    close: (sessionId: string) => void
    onData: (cb: (event: ConsoleDataEvent) => void) => () => void
    onExit: (cb: (event: ConsoleExitEvent) => void) => () => void
  }
}
