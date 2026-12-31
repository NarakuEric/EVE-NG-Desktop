import Guacamole from 'guacamole-common-js'

/**
 * 说明：本文件改编自 EVE-NG Lab Exam（作者 Caigou，CC BY-NC-SA 4.0）
 * src/renderer/src/lib/eve-guacamole-tunnel.ts，保留原作者署名与许可声明。
 *
 * EVE-NG 7.4 HTML5 控制台专用 Guacamole Tunnel（duck-typed，供 Guacamole.Client 使用）。
 *
 * 逆向自 EVE 前端 RdpConsole 的握手函数 dm()：EVE 的 /console-ws 走标准
 * Guacamole 协议，但握手较特殊——服务端先发 `args` 指令列出连接参数，
 * 客户端必须依次回应 size/audio/video/image/timezone/name，再发 connect，
 * 收到 ready 后才 OPEN，否则服务端报 `Console handshake failed (512)`。
 *
 * 不用 Guacamole.WebSocketTunnel 的原因：它把 connect 参数拼到 URL 后，且
 * sendMessage 要求已连接，无法完成 EVE 的 args 握手。这里按 EVE 前端逻辑手写。
 *
 * 注意：不 extends Guacamole.Tunnel——其构造函数用 this.connect=function(){}
 * 定义空实例方法，会覆盖子类原型方法。改为返回符合 Tunnel 接口的对象。
 */
export interface EveTunnel {
  oninstruction: ((opcode: string, args: string[]) => void) | null
  onstatechange: ((state: number) => void) | null
  onerror: ((status: unknown) => void) | null
  uuid: string | null
  connect(): void
  disconnect(): void
  sendMessage(...elements: unknown[]): void
  getState(): number
  setState(state: number): void
  isConnected(): boolean
  getUUID(): string | null
  setUUID(uuid: string): void
  onProgress: ((msg: string) => void) | null
}

export function createEveGuacamoleTunnel(
  url: string,
  width: number,
  height: number,
  dpi = 96
): EveTunnel {
  const S = Guacamole.Tunnel.State
  let socket: WebSocket | null = null
  let parser: Guacamole.Parser | null = null
  let state = S.CLOSED
  let ready = false
  let failed = false
  let uuid: string | null = null
  const pending: string[] = []

  const tunnel: EveTunnel = {
    oninstruction: null,
    onstatechange: null,
    onerror: null,
    uuid: null,
    onProgress: null,

    getState: () => state,
    isConnected: () => state === S.OPEN,
    getUUID: () => uuid,
    setUUID: (u: string) => {
      uuid = u
      tunnel.uuid = u
    },
    setState: (s: number) => {
      if (state === s) return
      state = s
      if (tunnel.onstatechange) tunnel.onstatechange(s)
    },

    connect: () => {
      tunnel.setState(S.CONNECTING)
      parser = new Guacamole.Parser()
      parser.oninstruction = (opcode: string, args: string[]) => {
        if (!ready) {
          if (opcode === 'args') {
            tunnel.onProgress?.('已收到 EVE 参数协商，正在回应…')
            handleArgs(args)
            return
          }
          if (opcode === 'required') return
          if (opcode === 'error') {
            failed = true
            tunnel.onProgress?.(`EVE 拒绝：${args[0] || '未知错误'}`)
            tunnel.setState(S.CLOSED)
            if (tunnel.oninstruction) tunnel.oninstruction('error', args)
            return
          }
          if (opcode === 'ready') {
            tunnel.onProgress?.('控制台已就绪，正在加载桌面…')
            ready = true
            tunnel.setState(S.OPEN)
            if (tunnel.oninstruction) tunnel.oninstruction('ready', args)
            while (pending.length) socket?.send(pending.shift()!)
            return
          }
          failTunnel('Unexpected Guacamole handshake instruction')
          return
        }
        if (tunnel.oninstruction) tunnel.oninstruction(opcode, args)
      }

      socket = new WebSocket(url, 'guacamole')
      socket.binaryType = 'arraybuffer'
      socket.onmessage = (e) => {
        if (typeof e.data === 'string') parser?.receive(e.data)
      }
      socket.onerror = () => failTunnel('Console connection failed')
      socket.onclose = () => {
        const wasReady = ready
        ready = false
        tunnel.setState(S.CLOSED)
        if (!wasReady && !failed) failTunnel('Console connection failed')
      }
    },

    disconnect: () => {
      ready = false
      socket?.close()
      tunnel.setState(S.CLOSED)
    },

    sendMessage: (...elements: unknown[]) => {
      if (!elements.length) return
      const text = toInstruction([String(elements[0]), ...elements.slice(1).map(String)])
      if (!ready) {
        pending.push(text)
        return
      }
      if (socket?.readyState === WebSocket.OPEN) socket.send(text)
    }
  }

  const toInstruction = (elements: string[]): string =>
    Guacamole.Parser.toInstruction(elements as never)

  const raw = (opcode: string, args: (string | number)[]): void => {
    const text = toInstruction([opcode, ...args.map(String)])
    if (socket?.readyState === WebSocket.OPEN) socket.send(text)
  }

  const failTunnel = (message: string): void => {
    if (failed) return
    failed = true
    tunnel.setState(S.CLOSED)
    if (tunnel.oninstruction) tunnel.oninstruction('error', [message, '512'])
    socket?.close()
  }

  const handleArgs = (args: string[]): void => {
    const supported = ['VERSION_1_0_0', 'VERSION_1_1_0', 'VERSION_1_3_0', 'VERSION_1_5_0']
    const rank = supported.indexOf(args[0] || '')
    if (rank < 0) {
      failTunnel('Unsupported Guacamole protocol version')
      return
    }
    const version = supported[rank]
    raw('size', [width, height, dpi])
    raw('audio', ['audio/L16'])
    raw('video', [])
    raw('image', ['image/png', 'image/jpeg', 'image/webp'])
    if (rank >= 1) {
      let tz = 'UTC'
      try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      } catch {
        /* ignore */
      }
      raw('timezone', [tz])
    }
    if (rank >= 3) raw('name', ['eve'])
    const connectArgs = args.map(() => '')
    connectArgs[0] = version
    // RDP 目标常用自签名证书：显式忽略证书校验、允许任意安全级别、走 LAN，
    // 否则 EVE 内部 RDP 会话因证书失败，Guacamole 通道虽建立但桌面空白。
    // 按参数名定位索引（顺序可能因版本/配置不同而变化），仅在存在时覆盖。
    const setArg = (name: string, value: string): void => {
      const idx = args.indexOf(name)
      if (idx > 0) connectArgs[idx] = value
    }
    setArg('ignore-cert', 'true')
    setArg('cert-tofu', 'true')
    setArg('security', 'any')
    setArg('disable-auth', 'true')
    setArg('enable-wallpaper', 'true')
    setArg('enable-theming', 'true')
    setArg('enable-font-smoothing', 'true')
    setArg('enable-desktop-composition', 'true')
    setArg('enable-menu-animations', 'true')
    raw('connect', connectArgs)
  }

  return tunnel
}
