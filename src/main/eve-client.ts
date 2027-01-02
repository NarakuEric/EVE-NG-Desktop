import axios, { AxiosError, AxiosInstance, Method } from 'axios'
import { CookieJar } from 'tough-cookie'
import http from 'node:http'
import https from 'node:https'
import type {
  ApiError,
  ApiResult,
  CaptureAgentHealth,
  CaptureAgentSession,
  CaptureAgentStartGlobalPayload,
  CaptureAgentStartPayload,
  CaptureReplayPayload,
  CaptureReplayResult,
  ConsoleMode,
  EveConfigSet,
  EveInterface,
  EvePictureDetail,
  EvePictureInfo,
  EveLabMeta,
  EveNode,
  EveStatusData,
  EveUser,
  FolderListing,
  JsResponse,
  LabSnapshot,
  NodeAction,
  NodePositionMove,
  StartupConfigInfo,
  TrafficFilterInfo,
  TrafficFilterInput
} from '@shared/types'
import {
  normalizeConfigSets,
  normalizeFolderListing,
  normalizeLabMeta,
  configKeyOf,
  normalizeNetworks,
  normalizeNodeInterfaces,
  normalizeNodes,
  normalizePictureDetail,
  normalizePictures,
  normalizeTopology
} from '@shared/normalize'
import { friendlyAuthMessage, isTimeoutAuthError } from '@shared/auth-message'

export interface ServerAddress {
  base: string
}

/** 把用户输入的地址规范成 …/api 基地址（保留子路径，去掉末尾 / 与 /api） */
export function normalizeServerUrl(input: string): ServerAddress {
  let raw = String(input ?? '').trim()
  if (!raw) throw new Error('请填写服务器地址')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('服务器地址格式不正确')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅支持 http / https 地址')
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api$/i, '')
  return { base: `${url.origin}${path}/api` }
}

export function classifyJsEnd(body: JsResponse, httpStatus = 200): ApiError {
  const message = body.message || `服务器返回错误（${body.code ?? httpStatus}）`
  const code = body.code ?? httpStatus
  const numericCode = Number(code)
  if (body.status === 'unauthorized' || numericCode === 401 || numericCode === 90001) {
    return { kind: 'auth', message, code }
  }
  if (body.status === 'forbidden' || numericCode === 403) return { kind: 'forbidden', message, code }
  if (body.status === 'error' || httpStatus >= 500) return { kind: 'error', message, code }
  return { kind: 'fail', message, code }
}

function networkError(err: unknown): ApiError {
  if (axios.isAxiosError(err)) {
    const ax = err as AxiosError
    const code = ax.code || ''
    const map: Record<string, string> = {
      ECONNREFUSED: '服务器拒绝连接，请确认 EVE 服务已启动且端口正确',
      ECONNRESET: '连接被服务器重置',
      ECONNABORTED: '请求超时，请检查网络或服务器负载',
      ETIMEDOUT: '请求超时，请检查网络或服务器负载',
      ENOTFOUND: '无法解析服务器域名',
      EHOSTUNREACH: '无法到达服务器主机',
      ENETUNREACH: '网络不可达',
      ERR_CANCELED: '请求已取消',
      ERR_BAD_RESPONSE: '服务器返回了无法解析的响应'
    }
    const message = map[code] || ax.message || '网络请求失败'
    return { kind: 'network', message, code }
  }
  return { kind: 'network', message: err instanceof Error ? err.message : String(err) }
}

function encodePath(path: string): string {
  return String(path ?? '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function baseName(path: string): string {
  const last = path.split('/').filter(Boolean).pop() || 'Lab'
  return last.replace(/\.unl$/i, '')
}

/**
 * EVE-NG Pro / CE API 客户端（运行在主进程）。
 * - 手动管理 Cookie（tough-cookie），忽略自签证书仅作用于 EVE 请求；
 * - JSend 响应统一收敛为 ApiResult；
 * - 会话失效不静默重登：EVE 同一账号单点登录，静默重登会把用户的浏览器会话顶掉。
 */
export class EveClient {
  private http: AxiosInstance | null = null
  private jar: CookieJar | null = null
  private loggedIn = false
  private loginPromise: Promise<ApiResult<EveUser>> | null = null
  private config: { base: string; username: string; password: string } | null = null
  private pictureCache = new Map<string, string>()
  /** 写回实验文件的请求串行队列（EVE 每次 PUT 读改写整份 .unl，并发会互相覆盖） */
  private mutationChain: Promise<void> = Promise.resolve()

  private enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationChain.then(task, task)
    this.mutationChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
  private consoleMode: ConsoleMode = 'direct'
  private currentTenant = ''

  getTenantId(): string {
    return this.currentTenant
  }

  getConsoleMode(): ConsoleMode {
    return this.consoleMode
  }

  getServerHost(): string {
    if (!this.config) return '127.0.0.1'
    try {
      return new URL(this.config.base).hostname
    } catch {
      return '127.0.0.1'
    }
  }

  getServerBase(): string {
    return this.config?.base || ''
  }

  getCookieHeader(): string {
    if (!this.jar || !this.config) return ''
    try {
      return this.jar.getCookieStringSync(`${this.config.base}/`)
    } catch {
      return ''
    }
  }

  /** EVE Pro 流量洞察过滤规则（带颜色，用于线缆流量动画着色） */
  async getLabFilters(path: string): Promise<ApiResult<TrafficFilterInfo[]>> {
    const res = await this.request<unknown>('GET', `/labs/${encodePath(path)}/filter`)
    if (!res.ok) return res
    const raw = Array.isArray(res.data) ? res.data : []
    const list = raw
      .map((item) => {
        const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
        return {
          uuid: String(obj.uuid ?? obj.filter_uuid ?? obj.id ?? ''),
          color: String(obj.color ?? ''),
          title: String(obj.title ?? obj.name ?? ''),
          expr: String(obj.filter_expr ?? obj.expr ?? ''),
          enabled: Number(obj.enabled ?? 1),
          timeout: Number(obj.timeout ?? 5000)
        }
      })
      .filter((item) => item.uuid)
    return { ok: true, data: list }
  }

  async addLabFilter(path: string, input: TrafficFilterInput): Promise<ApiResult<string>> {
    const res = await this.request<{ filter_uuid?: string; uuid?: string }>(
      'POST',
      `/labs/${encodePath(path)}/filter`,
      {
        body: {
          filter_expr: String(input.expr || '').trim(),
          title: String(input.title || input.expr || '').trim(),
          color: input.color || '#38bdf8',
          enabled: input.enabled === false ? 0 : 1,
          timeout: Number(input.timeout) || 5000
        }
      }
    )
    if (!res.ok) return res
    return { ok: true, data: String(res.data?.filter_uuid ?? res.data?.uuid ?? '') }
  }

  async updateLabFilter(
    path: string,
    uuid: string,
    input: TrafficFilterInput
  ): Promise<ApiResult<boolean>> {
    const res = await this.request<unknown>('PUT', `/labs/${encodePath(path)}/filter/${encodeURIComponent(uuid)}`, {
      body: {
        filter_expr: String(input.expr || '').trim(),
        title: String(input.title || input.expr || '').trim(),
        color: input.color || '#38bdf8',
        enabled: input.enabled === false ? 0 : 1,
        timeout: Number(input.timeout) || 5000
      }
    })
    if (!res.ok) return res
    return { ok: true, data: true }
  }

  async deleteLabFilter(path: string, uuid: string): Promise<ApiResult<boolean>> {
    const res = await this.request<unknown>(
      'DELETE',
      `/labs/${encodePath(path)}/filter/${encodeURIComponent(uuid)}`
    )
    if (!res.ok) return res
    return { ok: true, data: true }
  }

  async activateLabFilters(path: string): Promise<ApiResult<{ activated?: number }>> {
    return this.request<{ activated?: number }>('POST', `/labs/${encodePath(path)}/filter/activate`)
  }

  async addConfigSet(path: string, name: string): Promise<ApiResult<number>> {
    const res = await this.request<{ id?: number }>('POST', `/labs/${encodePath(path)}/configsets`, {
      body: { name: String(name || '').trim() }
    })
    if (!res.ok) return res
    return { ok: true, data: Number(res.data?.id ?? 0) }
  }

  async renameConfigSet(path: string, id: number, name: string): Promise<ApiResult<boolean>> {
    const res = await this.request<unknown>('PUT', `/labs/${encodePath(path)}/configsets/${id}`, {
      body: { name: String(name || '').trim() }
    })
    if (!res.ok) return res
    return { ok: true, data: true }
  }

  async deleteConfigSet(path: string, id: number): Promise<ApiResult<boolean>> {
    const res = await this.request<unknown>('DELETE', `/labs/${encodePath(path)}/configsets/${id}`)
    if (!res.ok) return res
    return { ok: true, data: true }
  }

  async getLabConfigs(path: string, cfsid: string): Promise<ApiResult<StartupConfigInfo[]>> {
    const res = await this.request<unknown>('POST', `/labs/${encodePath(path)}/configs`, {
      body: { cfsid: String(cfsid) }
    })
    if (!res.ok) return res
    const raw = res.data
    const entries: [string, unknown][] = Array.isArray(raw)
      ? raw.map((item, i) => [String(i), item])
      : raw && typeof raw === 'object'
        ? Object.entries(raw as Record<string, unknown>)
        : []
    const list = entries
      .map(([key, item]) => {
        const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
        return {
          id: String(obj.id ?? key),
          nodeId: Number(obj.node ?? obj.node_id ?? obj.id ?? key),
          data: String(obj.configdata ?? obj.data ?? obj.content ?? ''),
          cfsid: String(obj.cfsid ?? cfsid)
        }
      })
      .filter((item) => item.nodeId > 0)
    return { ok: true, data: list }
  }

  async getNodeConfigText(path: string, nodeId: number, cfsid: string): Promise<ApiResult<string>> {
    const res = await this.request<{ data?: string }>(
      'POST',
      `/labs/${encodePath(path)}/configs/${nodeId}`,
      { body: { cfsid: String(cfsid) } }
    )
    if (!res.ok) return res
    return { ok: true, data: String(res.data?.data ?? '') }
  }

  async putNodeConfig(
    path: string,
    configId: string | number,
    payload: { id: number; data: string; cfsid: string | number }
  ): Promise<ApiResult<boolean>> {
    const res = await this.request<unknown>(
      'PUT',
      `/labs/${encodePath(path)}/configs/${encodeURIComponent(String(configId))}`,
      { body: payload }
    )
    if (!res.ok) return res
    return { ok: true, data: true }
  }

  async applyConfigSetAll(path: string, key: string): Promise<ApiResult<boolean>> {
    const res = await this.request<unknown>('PUT', `/labs/${encodePath(path)}/configs/apply`, {
      body: { config: String(key) }
    })
    if (!res.ok) return res
    return { ok: true, data: true }
  }

  setConsoleMode(mode: ConsoleMode): void {
    this.consoleMode = mode === 'h5-only' ? 'h5-only' : 'direct'
  }

  /** 仅 H5 终端模式：申请一次性控制台票据（telnet 节点由 EVE 的 /console-ws 转发） */
  async getConsoleTicket(
    path: string,
    nodeId: number,
    mode?: 'guac'
  ): Promise<ApiResult<{ ticket: string; sat: number }>> {
    const res = await this.rawRequest<{ ticket?: unknown; sat?: unknown }>(
      'POST',
      `/labs/${encodePath(path)}/nodes/${nodeId}/console/ticket`,
      { body: mode ? { mode } : {}, timeout: 20000 }
    )
    if (!res.ok) return { ok: false, error: res.error }
    const raw = res.data.data as { ticket?: unknown; sat?: unknown } | undefined
    const inner = (res.data.raw as { data?: { ticket?: unknown; sat?: unknown } }).data
    const ticket = String(raw?.ticket ?? inner?.ticket ?? '')
    const sat = Number(raw?.sat ?? inner?.sat ?? 0)
    if (!ticket) {
      return { ok: false, error: { kind: 'fail', message: res.data.message || 'EVE 未返回控制台票据' } }
    }
    return { ok: true, data: { ticket, sat: Number.isFinite(sat) ? sat : 0 } }
  }

  /**
   * 由票据构造 EVE /console-ws 的 WebSocket 地址。
   * sat > 0 时走 /sat/{sat}/console-ws；http 用 ws、https 用 wss（自签证书在连接时放行）。
   */
  consoleWebSocketUrl(ticket: string, sat: number): string {
    if (!this.config) throw new Error('尚未连接服务器')
    const base = new URL(this.config.base)
    const proto = base.protocol === 'https:' ? 'wss:' : 'ws:'
    const path = sat > 0 ? `/sat/${sat}/console-ws` : '/console-ws'
    return `${proto}//${base.host}${path}?ticket=${encodeURIComponent(ticket)}`
  }

  get connected(): boolean {
    return this.loggedIn
  }

  async login(url: string, username: string, password: string): Promise<ApiResult<EveUser>> {
    if (this.loginPromise) return this.loginPromise
    this.loginPromise = (async () => {
      try {
        const { base } = normalizeServerUrl(url)
        const user = String(username ?? '').trim()
        if (!user) return { ok: false, error: { kind: 'fail', message: '请填写用户名' } }
        if (!password) return { ok: false, error: { kind: 'fail', message: '请填写密码' } }
        this.configure(base, user, password)
        try {
          const res = await this.http!.post<JsResponse>('/auth/login', {
            username: user,
            password: this.config!.password,
            html5: '0'
          })
          const body = res.data
          if (!body || typeof body !== 'object') {
            return { ok: false, error: { kind: 'protocol', message: '服务器返回了无法解析的响应，请确认地址是 EVE-NG 服务' } }
          }
          if (body.status !== 'success') {
            this.loggedIn = false
            return { ok: false, error: classifyJsEnd(body, res.status) }
          }
        } catch (err) {
          this.loggedIn = false
          return { ok: false, error: networkError(err) }
        }
        this.loggedIn = true
        const auth = await this.request<EveUser>('GET', '/auth')
        if (!auth.ok) {
          this.loggedIn = false
          return auth
        }
        this.currentTenant = String(auth.data?.tenant ?? '')
        return { ok: true, data: { ...auth.data, username: auth.data.username || user } }
      } catch (err) {
        return { ok: false, error: { kind: 'network', message: err instanceof Error ? err.message : String(err) } }
      } finally {
        this.loginPromise = null
      }
    })()
    return this.loginPromise
  }

  private configure(base: string, username: string, password: string): void {
    this.config = { base, username, password }
    this.loggedIn = false
    // 切换服务器 / 重新登录时清空旧图片缓存，避免不同实验的同 id 图片串用
    this.pictureCache.clear()
    const jar = new CookieJar()
    this.jar = jar
    const fullUrl = (url: string): string => {
      if (/^https?:\/\//i.test(url)) return url
      return `${base.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`
    }
    const instance = axios.create({
      baseURL: base,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      timeout: 30000,
      validateStatus: () => true,
      // EVE-NG 通常位于局域网：直连服务器，不让 HTTP(S)_PROXY 环境变量接管请求
      proxy: false,
      // 自签证书只对 EVE 请求忽略校验
      httpsAgent: new https.Agent({ rejectUnauthorized: false }),
      httpAgent: new http.Agent()
    })
    instance.interceptors.request.use((config) => {
      const cookie = jar.getCookieStringSync(fullUrl(config.url || ''))
      if (cookie) {
        if (typeof config.headers?.set === 'function') config.headers.set('Cookie', cookie)
        else config.headers = { ...(config.headers as object), Cookie: cookie } as never
      }
      return config
    })
    instance.interceptors.response.use((res) => {
      const setCookie = res.headers?.['set-cookie']
      if (setCookie) {
        const list = Array.isArray(setCookie) ? setCookie : [setCookie]
        const url = fullUrl(String(res.config?.url || ''))
        for (const sc of list) {
          try {
            jar.setCookieSync(String(sc), url)
          } catch {
            /* 忽略无法解析的 Cookie */
          }
        }
      }
      return res
    })
    this.http = instance
  }

  /** 会话自然超时（90001 / 401）时复用已保存凭据自动续期；并发请求共享同一次登录 */
  private async reloginSilently(): Promise<ApiResult<EveUser>> {
    const cfg = this.config
    if (!cfg?.password) return { ok: false, error: { kind: 'auth', message: '未保存密码，请重新登录' } }
    const res = await this.login(cfg.base, cfg.username, cfg.password)
    if (!res.ok) {
      this.loggedIn = false
      return { ...res, error: { ...res.error, message: friendlyAuthMessage(res.error.message) } }
    }
    return res
  }

  private async rawRequest<T>(
    method: Method,
    path: string,
    options: { timeout?: number; body?: unknown } = {},
    allowReauth = true
  ): Promise<ApiResult<{ data: T | undefined; message: string; raw: JsResponse<T> }>> {
    if (!this.http || !this.config) {
      return { ok: false, error: { kind: 'auth', message: '尚未连接服务器' } }
    }
    if (!this.loggedIn) {
      if (allowReauth && this.config.password && (await this.reloginSilently()).ok) {
        return this.rawRequest(method, path, options, false)
      }
      return { ok: false, error: { kind: 'auth', message: '登录已失效，请重新登录' } }
    }
    try {
      const res = await this.http.request<JsResponse<T>>({
        method,
        url: path,
        data: options.body,
        timeout: options.timeout ?? 30000,
        validateStatus: () => true
      })
      const body = res.data
      if (!body || typeof body !== 'object') {
        return {
          ok: false,
          error: { kind: 'protocol', message: `服务器返回了非 JSON 响应（HTTP ${res.status}）`, code: res.status }
        }
      }
      const status = body.status
      const httpOk = res.status >= 200 && res.status < 300
      if (status === 'success' || (!status && httpOk)) {
        return {
          ok: true,
          data: { data: body.data as T | undefined, message: body.message || '', raw: body }
        }
      }
      const error = classifyJsEnd(body, res.status)
      // 参考 EVE-NG Lab Exam：仅 90001 / 401 超时自动重登并重试一次；
      // 412 / 90014（其他终端登录或密码错误）不重登，避免把浏览器会话顶掉或陷入循环。
      if (error.kind === 'auth' && allowReauth && isTimeoutAuthError(error)) {
        const renewed = await this.reloginSilently()
        if (renewed.ok) return this.rawRequest(method, path, options, false)
        return { ok: false, error: renewed.error }
      }
      if (error.kind === 'auth') this.loggedIn = false
      return { ok: false, error: { ...error, message: friendlyAuthMessage(error.message) } }
    } catch (err) {
      return { ok: false, error: networkError(err) }
    }
  }

  private async request<T>(
    method: Method,
    path: string,
    options: { timeout?: number; body?: unknown } = {}
  ): Promise<ApiResult<T>> {
    const res = await this.rawRequest<T>(method, path, options)
    if (!res.ok) return res
    return { ok: true, data: res.data.data as T }
  }

  async logout(): Promise<void> {
    if (this.http && this.loggedIn) {
      try {
        await this.http.get('/auth/logout', { timeout: 5000 })
      } catch {
        /* 登出失败不影响本地状态清理 */
      }
    }
    this.http = null
    this.jar = null
    this.loggedIn = false
    this.config = null
    this.pictureCache.clear()
  }

  async getStatus(): Promise<ApiResult<EveStatusData>> {
    return this.request<EveStatusData>('GET', '/status')
  }

  async getFolder(path: string): Promise<ApiResult<FolderListing>> {
    const res = await this.request<unknown>('GET', `/folders/${encodePath(path)}`)
    if (!res.ok) return res
    return { ok: true, data: normalizeFolderListing(res.data) }
  }

  async getNodes(path: string): Promise<ApiResult<EveNode[]>> {
    const res = await this.request<unknown>('GET', `/labs/${encodePath(path)}/nodes`)
    if (!res.ok) return res
    return { ok: true, data: normalizeNodes(res.data) }
  }

  async getLabSnapshot(path: string): Promise<ApiResult<LabSnapshot>> {
    const enc = encodePath(path)
    const [metaRes, nodesRes, networksRes, topologyRes, configSetsRes] = await Promise.all([
      this.request<unknown>('GET', `/labs/${enc}`),
      this.request<unknown>('GET', `/labs/${enc}/nodes`),
      this.request<unknown>('GET', `/labs/${enc}/networks`),
      this.request<unknown>('GET', `/labs/${enc}/topology`, { timeout: 45000 }),
      this.request<unknown>('GET', `/labs/${enc}/configsets`)
    ])
    for (const res of [metaRes, nodesRes, networksRes, topologyRes]) {
      if (!res.ok) return res
    }
    const meta: EveLabMeta = normalizeLabMeta(metaRes.ok ? metaRes.data : null, baseName(path))
    return {
      ok: true,
      data: {
        path,
        meta,
        nodes: normalizeNodes(nodesRes.ok ? nodesRes.data : null),
        networks: normalizeNetworks(networksRes.ok ? networksRes.data : null),
        topology: normalizeTopology(topologyRes.ok ? topologyRes.data : null),
        // 配置集读取失败不阻断实验加载（部分实验/版本没有启动配置）
        configSets: configSetsRes.ok ? normalizeConfigSets(configSetsRes.data) : [],
        fetchedAt: Date.now()
      }
    }
  }

  async getConfigSets(path: string): Promise<ApiResult<EveConfigSet[]>> {
    const res = await this.request<unknown>('GET', `/labs/${encodePath(path)}/configsets`)
    if (!res.ok) return { ok: false, error: res.error }
    return { ok: true, data: normalizeConfigSets(res.data) }
  }

  /**
   * 拖动节点后把坐标写回 EVE 实验：PUT /labs/{lab}/nodes，body 为 [{ id, left, top }] 数组。
   * EVE 网页端拖动节点也走这个接口（未列入官方文档，Pro 7.4 实测有效）；每次 PUT 会读改写整份 .unl，
   * 因此必须与其它写回操作一起串行执行。
   */
  moveNodes(path: string, moves: NodePositionMove[]): Promise<ApiResult<string>> {
    const payload = (Array.isArray(moves) ? moves : [])
      .map((item) => ({
        id: String(item?.id ?? ''),
        left: Math.round(Number(item?.left)),
        top: Math.round(Number(item?.top))
      }))
      .filter((item) => item.id && Number.isFinite(item.left) && Number.isFinite(item.top))
    if (!payload.length) return Promise.resolve({ ok: true, data: '' })
    return this.enqueueMutation(async () => {
      const res = await this.rawRequest<unknown>('PUT', `/labs/${encodePath(path)}/nodes`, {
        body: payload,
        timeout: 30000
      })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, data: res.data.message || `已写回 ${payload.length} 个节点位置` }
    })
  }

  /** 拖动可见网络（桥接 hub）后把坐标写回 EVE：PUT /labs/{lab}/networks/{id}，只提交 left/top */
  moveNetwork(path: string, networkId: number, left: number, top: number): Promise<ApiResult<string>> {
    const id = Math.round(Number(networkId))
    const l = Math.round(Number(left))
    const t = Math.round(Number(top))
    if (!Number.isFinite(id) || !Number.isFinite(l) || !Number.isFinite(t)) {
      return Promise.resolve({ ok: false, error: { kind: 'fail', message: '网络坐标无效' } })
    }
    return this.enqueueMutation(async () => {
      const res = await this.rawRequest<unknown>(
        'PUT',
        `/labs/${encodePath(path)}/networks/${id}`,
        { body: { left: l, top: t }, timeout: 30000 }
      )
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, data: res.data.message || '已写回网络位置' }
    })
  }

  /**
   * 切换全部节点的启动配置（config: "0"=未配置，"1"=默认，其余为配置集 id）。
   * EVE 没有批量设置接口，逐台 PUT /labs/{lab}/nodes/{id} { config }（与 Lab Exam 的做法一致）。
   *
   * 必须串行：EVE 每次 PUT 都会读取并重写整份 .unl 实验文件，并发 PUT 会互相覆盖，
   * 出现「部分节点仍然是旧启动配置」的假成功（界面表现为“混合启动配置”）。
   */
  applyConfigSet(path: string, value: string): Promise<ApiResult<string>> {
    return this.enqueueMutation(() => this.applyConfigSetLocked(path, value))
  }

  private async applyConfigSetLocked(path: string, value: string): Promise<ApiResult<string>> {
    const list = await this.getNodes(path)
    if (!list.ok) return { ok: false, error: list.error }
    const nodes = list.data
    if (!nodes.length) return { ok: true, data: '实验中没有节点' }
    const base = `/labs/${encodePath(path)}/nodes`
    const config = String(value ?? '').trim()
    const failures: string[] = []
    const putNode = async (node: EveNode): Promise<void> => {
      try {
        const res = await this.rawRequest<unknown>('PUT', `${base}/${node.id}`, {
          body: { config },
          timeout: 30000
        })
        if (!res.ok) failures.push(`${node.name}：${res.error.message}`)
      } catch (err) {
        failures.push(`${node.name}：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    for (const node of nodes) await putNode(node)
    if (failures.length) {
      return {
        ok: false,
        error: {
          kind: 'fail',
          message: `${failures.length}/${nodes.length} 台节点启动配置切换失败（${failures[0]}）`
        }
      }
    }
    // 写入后回读校验：个别节点若未生效，串行补写一次（仍然串行，避免再次互相覆盖）
    const check = await this.getNodes(path)
    if (check.ok) {
      const target = configKeyOf(config)
      const stale = check.data.filter((node) => configKeyOf(node.config) !== target)
      for (const node of stale) await putNode(node)
      if (failures.length) {
        return {
          ok: false,
          error: {
            kind: 'fail',
            message: `${failures.length} 台节点启动配置补写失败（${failures[0]}）`
          }
        }
      }
      if (stale.length) return { ok: true, data: `已切换启动配置（${nodes.length} 台节点，校正 ${stale.length} 台）` }
    }
    return { ok: true, data: `已切换启动配置（${nodes.length} 台节点）` }
  }

  async getNodeInterfaces(path: string, nodeId: number): Promise<ApiResult<EveInterface[]>> {
    const enc = encodePath(path)
    const [ifaceRes, topoRes] = await Promise.all([
      this.request<unknown>('GET', `/labs/${enc}/nodes/${nodeId}/interfaces`),
      this.request<unknown>('GET', `/labs/${enc}/topology`, { timeout: 30000 })
    ])
    if (!ifaceRes.ok) return { ok: false, error: ifaceRes.error }
    const topology = topoRes.ok ? normalizeTopology(topoRes.data) : []
    return { ok: true, data: normalizeNodeInterfaces(ifaceRes.data, topology, nodeId) }
  }

  /** capture-agent 通用请求（走 /api/capture-web 前缀，由 EveClient 的 Cookie 拦截器带上登录 Cookie） */
  private async agentRequest<T>(
    method: Method,
    path: string,
    options: { data?: unknown; timeout?: number } = {}
  ): Promise<ApiResult<T>> {
    if (!this.http || !this.config) {
      return { ok: false, error: { kind: 'auth', message: '尚未连接服务器' } }
    }
    if (!this.loggedIn) {
      const relogin = await this.reloginSilently()
      if (!relogin.ok) return { ...relogin, error: relogin.error }
    }
    const send = async (): Promise<
      ApiResult<{ status: number; body: { ok?: boolean; data?: T; message?: string } | null }>
    > => {
      try {
        const res = await this.http!.request<{ ok?: boolean; data?: T; message?: string }>({
          method,
          url: `/capture-web${path}`,
          data: options.data,
          timeout: options.timeout ?? 15000,
          validateStatus: () => true
        })
        return { ok: true, data: { status: res.status, body: res.data } }
      } catch (err) {
        return { ok: false, error: networkError(err) }
      }
    }
    let sent = await send()
    if (!sent.ok) return { ok: false, error: sent.error }
    let { status, body } = sent.data
    // capture-agent 复用 EVE 登录 Cookie；会话轮换 / 超时后自动续期一次再重试
    if (status === 401 || status === 412) {
      const relogin = await this.reloginSilently()
      if (!relogin.ok) {
        return { ok: false, error: { ...relogin.error, message: friendlyAuthMessage(relogin.error.message) } }
      }
      sent = await send()
      if (!sent.ok) return { ok: false, error: sent.error }
      status = sent.data.status
      body = sent.data.body
    }
    if (!body || typeof body !== 'object') {
      const hint =
        status === 404
          ? '（请确认 EVE-NG 服务器已安装 capture-agent，且 Apache 已反向代理 /api/capture-web/）'
          : ''
      return {
        ok: false,
        error: { kind: 'protocol', message: `抓包服务返回了非 JSON 响应（HTTP ${status}）${hint}`, code: status }
      }
    }
    if (status >= 200 && status < 300 && body.ok !== false) {
      return { ok: true, data: (body.data !== undefined ? body.data : body) as T }
    }
    const message =
      typeof body.message === 'string' && body.message
        ? body.message
        : `抓包服务请求失败（HTTP ${status}）`
    return { ok: false, error: { kind: status === 403 ? 'forbidden' : 'fail', message, code: status } }
  }

  async captureAgentHealth(): Promise<ApiResult<CaptureAgentHealth>> {
    const res = await this.agentRequest<CaptureAgentHealth>('GET', '/v1/health', { timeout: 8000 })
    if (res.ok && res.data && typeof res.data !== 'object') {
      return { ok: false, error: { kind: 'protocol', message: '抓包服务健康检查响应格式异常' } }
    }
    return res
  }

  async captureAgentStart(payload: CaptureAgentStartPayload): Promise<ApiResult<CaptureAgentSession>> {
    return this.agentRequest<CaptureAgentSession>('POST', '/v1/capture', {
      data: payload,
      timeout: 20000
    })
  }

  async captureAgentStartGlobal(
    payload: CaptureAgentStartGlobalPayload
  ): Promise<ApiResult<CaptureAgentSession>> {
    return this.agentRequest<CaptureAgentSession>('POST', '/v1/global/start', {
      data: payload,
      timeout: 30000
    })
  }

  async captureAgentReplay(
    sessionId: string,
    payload: CaptureReplayPayload
  ): Promise<ApiResult<CaptureReplayResult>> {
    return this.agentRequest<CaptureReplayResult>(
      'POST',
      `/v1/capture/${encodeURIComponent(sessionId)}/replay`,
      { data: payload, timeout: 15000 }
    )
  }

  async captureAgentStop(sessionId: string): Promise<ApiResult<null>> {
    const res = await this.agentRequest<unknown>(
      'DELETE',
      `/v1/capture/${encodeURIComponent(sessionId)}`,
      { timeout: 12000 }
    )
    if (!res.ok) return res
    return { ok: true, data: null }
  }

  async captureAgentPcap(sessionId: string): Promise<ApiResult<Buffer>> {
    if (!this.http || !this.config) {
      return { ok: false, error: { kind: 'auth', message: '尚未连接服务器' } }
    }
    if (!this.loggedIn) {
      return { ok: false, error: { kind: 'auth', message: '登录已失效，请重新登录' } }
    }
    try {
      const res = await this.http.request<ArrayBuffer>({
        method: 'GET',
        url: `/capture-web/v1/capture/${encodeURIComponent(sessionId)}/pcap`,
        responseType: 'arraybuffer',
        timeout: 60000,
        validateStatus: () => true
      })
      if (res.status === 200 && res.data) {
        return { ok: true, data: Buffer.from(res.data) }
      }
      if (res.status === 401 || res.status === 412) {
        this.loggedIn = false
        return { ok: false, error: { kind: 'auth', message: '登录已失效，请重新登录', code: res.status } }
      }
      let message = `导出 pcap 失败（HTTP ${res.status}）`
      try {
        const parsed = JSON.parse(Buffer.from(res.data as ArrayBuffer).toString('utf8')) as { message?: string }
        if (parsed && parsed.message) message = parsed.message
      } catch {
        /* 非 JSON 错误体 */
      }
      return { ok: false, error: { kind: 'fail', message, code: res.status } }
    } catch (err) {
      return { ok: false, error: networkError(err) }
    }
  }

  captureAgentWsUrl(sessionId: string): string {
    if (!this.config) throw new Error('尚未连接服务器')
    const base = this.config.base.replace(/^http/i, 'ws').replace(/\/+$/, '')
    return `${base}/capture-web/ws/capture/${encodeURIComponent(sessionId)}`
  }

  captureAgentCookie(): string {
    if (!this.jar || !this.config) return ''
    try {
      return this.jar.getCookieStringSync(this.captureAgentWsUrl('probe').replace(/^ws/i, 'http'))
    } catch {
      return ''
    }
  }

  async getPictures(path: string): Promise<ApiResult<EvePictureInfo[]>> {
    const res = await this.request<unknown>('GET', `/labs/${encodePath(path)}/pictures`)
    if (!res.ok) return { ok: false, error: res.error }
    return { ok: true, data: normalizePictures(res.data) }
  }

  async getPictureDetail(path: string, id: number): Promise<ApiResult<EvePictureDetail>> {
    const res = await this.request<unknown>('GET', `/labs/${encodePath(path)}/pictures/${id}`)
    if (!res.ok) return { ok: false, error: res.error }
    return { ok: true, data: normalizePictureDetail(res.data) }
  }

  /**
   * 逻辑拓扑图片原始数据：实测 EVE Pro 7.4 的 `/pictures/{id}/data`（不带尺寸）返回原图，
   * 文档里的 /data/{w}/{h} 在该版本返回 "Picture not found"。返回 data URL 供渲染层直接显示。
   */
  async getPictureData(path: string, id: number): Promise<ApiResult<string>> {
    if (!this.http || !this.config) {
      return { ok: false, error: { kind: 'auth', message: '尚未连接服务器' } }
    }
    if (!this.loggedIn) {
      return { ok: false, error: { kind: 'auth', message: '登录已失效，请重新登录' } }
    }
    const key = `${path}|${id}`
    const cached = this.pictureCache.get(key)
    if (cached) return { ok: true, data: cached }
    try {
      const res = await this.http.request<ArrayBuffer>({
        method: 'GET',
        url: `/labs/${encodePath(path)}/pictures/${id}/data`,
        responseType: 'arraybuffer',
        timeout: 60000,
        validateStatus: () => true
      })
      const contentType = String(res.headers?.['content-type'] || '')
      if (res.status !== 200 || !res.data) {
        const status = res.status
        if (status === 401 || status === 412) {
          this.loggedIn = false
          return { ok: false, error: { kind: 'auth', message: '登录已失效，请重新登录', code: status } }
        }
        return { ok: false, error: { kind: 'fail', message: `获取逻辑拓扑图失败（HTTP ${status}）`, code: status } }
      }
      if (!contentType.startsWith('image/')) {
        return { ok: false, error: { kind: 'fail', message: '逻辑拓扑图数据格式异常' } }
      }
      const buffer = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data as ArrayBuffer)
      const dataUrl = `data:${contentType.split(';')[0]};base64,${buffer.toString('base64')}`
      if (this.pictureCache.size >= 12) {
        const oldest = this.pictureCache.keys().next().value
        if (oldest) this.pictureCache.delete(oldest)
      }
      this.pictureCache.set(key, dataUrl)
      return { ok: true, data: dataUrl }
    } catch (err) {
      return { ok: false, error: networkError(err) }
    }
  }

  /**
   * 节点操作。EVE-NG Pro 7.4 实测（取自其官方 Web UI 的调用方式）：
   * - 全量接口 /nodes/start|stop|wipe|export 已失效（返回 60027），Web UI 也是逐台调用；
   * - stop 必须带 /stopmode=3，否则返回 60027；
   * - export 是 PUT /nodes/{id}/export，其余为 GET。
   * 这里对「全部」操作逐台并发（最多 4 台），并汇总失败项。
   */
  async nodeAction(
    path: string,
    nodeId: number | undefined,
    action: NodeAction
  ): Promise<ApiResult<string>> {
    const allowed: NodeAction[] = ['start', 'stop', 'wipe', 'export']
    if (!allowed.includes(action)) {
      return { ok: false, error: { kind: 'fail', message: `不支持的操作：${String(action)}` } }
    }
    const base = `/labs/${encodePath(path)}/nodes`
    const nodeOp = (id: number, timeout: number): Promise<ApiResult<{ data: unknown; message: string }>> => {
      const suffix =
        action === 'stop'
          ? `${id}/stop/stopmode=3`
          : action === 'wipe'
            ? `${id}/wipe`
            : action === 'export'
              ? `${id}/export`
              : `${id}/start`
      const method: Method = action === 'export' ? 'PUT' : 'GET'
      return this.rawRequest<unknown>(method, `${base}/${suffix}`, { timeout })
    }

    if (nodeId !== undefined) {
      const res = await nodeOp(nodeId, action === 'start' ? 120000 : action === 'wipe' ? 180000 : 90000)
      if (!res.ok) return { ok: false, error: res.error }
      // 单节点操作由界面展示固定的中文提示，这里不回传英文 message
      return { ok: true, data: '' }
    }

    const list = await this.getNodes(path)
    if (!list.ok) return { ok: false, error: list.error }
    const nodes = list.data
    const targets =
      action === 'start'
        ? nodes.filter((node) => node.status === 0)
        : action === 'stop'
          ? nodes.filter((node) => node.status === 1 || node.status === 2 || node.status === 3)
          : nodes

    if (!targets.length) {
      const message =
        action === 'start'
          ? '全部节点已在运行或启动中'
          : action === 'stop'
            ? '没有运行中的节点'
            : '实验中没有节点'
      return { ok: true, data: message }
    }

    const timeout = action === 'start' ? 120000 : action === 'wipe' ? 180000 : 90000
    const failures: string[] = []
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < targets.length) {
        const node = targets[cursor++]
        try {
          const res = await nodeOp(node.id, timeout)
          if (!res.ok) failures.push(`${node.name}：${res.error.message}`)
        } catch (err) {
          failures.push(`${node.name}：${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, targets.length) }, () => worker()))

    if (failures.length) {
      return {
        ok: false,
        error: {
          kind: 'fail',
          message: `${failures.length}/${targets.length} 台节点操作失败（${failures[0]}）`
        }
      }
    }
    const doneText: Record<NodeAction, string> = {
      start: '已发送启动指令',
      stop: '已发送停止指令',
      wipe: '已擦除配置',
      export: '已导出配置'
    }
    return { ok: true, data: `${doneText[action]}（${targets.length} 台节点）` }
  }
}
