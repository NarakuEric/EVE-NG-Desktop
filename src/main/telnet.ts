import net from 'node:net'
import https from 'node:https'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import WebSocket from 'ws'
import type { RawData } from 'ws'
import type { WebContents } from 'electron'
import type { ApiResult, ConsoleOpenResult } from '@shared/types'
import { parseEveTelnetFrame } from '@shared/eve-frame'
import { sanitizeDeviceInput } from '@shared/console-input'

const IAC = 255
const WILL = 251
const WONT = 252
const DO = 253
const DONT = 254
const SB = 250
const SE = 240
/** 直连裸串口通道可接受的 Telnet 选项：BINARY / ECHO / SUPPRESS-GO-AHEAD */
const ACCEPTED = new Set([0, 1, 3])

interface ConsoleSession {
  id: string
  owner: WebContents
  decoder: StringDecoder
  closed: boolean
  kind: 'tcp' | 'ws'
  socket?: net.Socket
  ws?: WebSocket
  pending?: Uint8Array
  heartbeat?: NodeJS.Timeout
}

/**
 * 节点控制台代理，支持两种通道：
 * - direct（直连）：net.Socket 直连节点 telnet 端口，剥离服务端输出里的 IAC 协商/子协商字节；
 * - h5-only（仅 H5 终端）：通过 EVE 控制台票据连接 /console-ws，按 EVE 7.4 的二进制帧协议
 *   解析 IAC 转义流并回应终端协商（WILL→WONT、DO→DONT）。
 * 会话按打开它的窗口（WebContents）归属，数据只回发给对应窗口，窗口关闭只清理自己的会话。
 */
export class ConsoleManager {
  private sessions = new Map<string, ConsoleSession>()

  open(url: string, owner: WebContents): ApiResult<ConsoleOpenResult> {
    let parsed: URL
    try {
      parsed = new URL(String(url ?? ''))
    } catch {
      return { ok: false, error: { kind: 'fail', message: '节点控制台地址无效' } }
    }
    const protocol = parsed.protocol.replace(':', '').toLowerCase()
    if (protocol !== 'telnet') {
      return {
        ok: false,
        error: {
          kind: 'fail',
          message: `暂不支持 ${protocol.toUpperCase()} 控制台，请使用外部客户端连接`
        }
      }
    }
    const host = parsed.hostname
    const port = Number(parsed.port)
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: { kind: 'fail', message: '节点尚未运行或控制台端口尚未分配' } }
    }

    const id = randomUUID()
    const socket = net.createConnection({ host, port })
    socket.setNoDelay(true)
    // 开启 TCP keepalive，避免反向代理 / NAT 因长时间无流量回收空闲控制台
    socket.setKeepAlive(true, 15000)
    const session: ConsoleSession = {
      id,
      kind: 'tcp',
      socket,
      owner,
      decoder: new StringDecoder('utf8'),
      closed: false
    }
    this.sessions.set(id, session)

    let state: 'data' | 'iac' | 'option' | 'sb' | 'sbIac' = 'data'
    let cmd = 0
    const reply = (a: number, c: number): void => {
      if (!socket.destroyed) socket.write(Buffer.from([IAC, a, c]))
    }
    socket.on('data', (chunk: Buffer) => {
      const out: number[] = []
      for (const byte of chunk) {
        if (state === 'data') {
          if (byte === IAC) state = 'iac'
          else out.push(byte)
        } else if (state === 'iac') {
          if (byte === IAC) {
            out.push(IAC)
            state = 'data'
          } else if (byte === WILL || byte === WONT || byte === DO || byte === DONT) {
            cmd = byte
            state = 'option'
          } else if (byte === SB) {
            state = 'sb'
          } else {
            state = 'data'
          }
        } else if (state === 'option') {
          // 按 Lab Exam 的规则回应协商，避免 VPCS / 路由器等待 Telnet 协商
          if (cmd === WILL) reply(ACCEPTED.has(byte) ? DO : DONT, byte)
          else if (cmd === WONT) reply(DONT, byte)
          else if (cmd === DO) reply(ACCEPTED.has(byte) ? WILL : WONT, byte)
          else if (cmd === DONT) reply(WONT, byte)
          state = 'data'
        } else if (state === 'sb') {
          if (byte === IAC) state = 'sbIac'
        } else if (state === 'sbIac') {
          if (byte === SE) state = 'data'
          else if (byte !== IAC) state = 'sb'
        }
      }
      if (!out.length) return
      const text = session.decoder.write(Buffer.from(out))
      if (text) this.send(session, 'console:data', { sessionId: id, data: text })
    })

    socket.on('error', (err) => {
      this.finish(session, `连接失败：${err.message}`)
    })
    socket.on('close', () => {
      this.finish(session)
    })

    return { ok: true, data: { sessionId: id } }
  }

  /**
   * 仅 H5 终端模式：连接 EVE /console-ws（携带一次性票据）。
   * telnet 节点的帧是带 IAC 转义的二进制流，按 parseEveTelnetFrame 解析并回应协商。
   */
  openH5(wsUrl: string, owner: WebContents): Promise<ApiResult<ConsoleOpenResult>> {
    return new Promise((resolve) => {
      let ws: WebSocket
      try {
        const isTls = wsUrl.startsWith('wss:')
        // 与 EVE 网页端一致：telnet 控制台通道不带子协议
        ws = new WebSocket(wsUrl, {
          handshakeTimeout: 10000,
          agent: isTls ? new https.Agent({ rejectUnauthorized: false }) : undefined
        })
      } catch (err) {
        resolve({
          ok: false,
          error: {
            kind: 'network',
            message: err instanceof Error ? err.message : '控制台连接失败'
          }
        })
        return
      }

      const id = randomUUID()
      const session: ConsoleSession = {
        id,
        kind: 'ws',
        ws,
        pending: new Uint8Array(0),
        owner,
        decoder: new StringDecoder('utf8'),
        closed: false
      }
      let settled = false
      let opened = false

      const failBeforeOpen = (message: string): void => {
        if (settled) return
        settled = true
        resolve({ ok: false, error: { kind: 'network', message } })
      }

      const timer = setTimeout(() => {
        if (opened) return
        try {
          ws.terminate()
        } catch {
          /* 忽略 */
        }
        failBeforeOpen('连接控制台超时')
      }, 12000)

      ws.on('open', () => {
        opened = true
        clearTimeout(timer)
        session.heartbeat = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.ping()
            } catch {
              /* 忽略心跳发送失败 */
            }
          }
        }, 20000)
        session.heartbeat.unref?.()
        this.sessions.set(id, session)
        if (!settled) {
          settled = true
          resolve({ ok: true, data: { sessionId: id } })
        }
      })

      ws.on('message', (data: RawData, isBinary: boolean) => {
        if (session.closed) return
        // telnet 节点在 H5 通道上是二进制帧；文本帧（如 Guacamole 握手）与本模式无关
        if (!isBinary) return
        const chunk = Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.isBuffer(data)
            ? data
            : Buffer.from(data as ArrayBuffer)
        const chunkBytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        const parsed = parseEveTelnetFrame(chunkBytes, session.pending ?? new Uint8Array(0), (reply) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(Buffer.from(reply), { binary: true })
        })
        session.pending = parsed.pending
        if (!parsed.data.length) return
        const text = session.decoder.write(Buffer.from(parsed.data))
        if (text) this.send(session, 'console:data', { sessionId: id, data: text })
      })

      ws.on('error', (err) => {
        clearTimeout(timer)
        if (!opened) {
          failBeforeOpen(`连接失败：${err.message}`)
          return
        }
        this.finish(session, `连接失败：${err.message}`)
      })

      ws.on('close', () => {
        clearTimeout(timer)
        if (!opened) {
          failBeforeOpen('控制台连接已关闭')
          return
        }
        this.finish(session)
      })
    })
  }

  write(sessionId: string, data: string, sender?: WebContents): void {
    const session = this.sessions.get(sessionId)
    if (!session || session.closed || typeof data !== 'string' || !data) return
    if (sender && session.owner.id !== sender.id) return
    if (data.length > 65536) return
    const clean = sanitizeDeviceInput(data)
    if (!clean) return
    if (session.kind === 'tcp') {
      if (session.socket && !session.socket.destroyed) {
        const raw = Buffer.from(clean, 'utf8')
        const escaped: number[] = []
        for (const b of raw) {
          escaped.push(b)
          if (b === IAC) escaped.push(IAC)
        }
        session.socket.write(Buffer.from(escaped))
      }
      return
    }
    const ws = session.ws
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(Buffer.from(clean, 'utf8'), { binary: true })
    }
  }

  close(sessionId: string, sender?: WebContents): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    if (sender && session.owner.id !== sender.id) return
    this.dispose(session)
    this.send(session, 'console:exit', { sessionId })
  }

  disposeOwner(ownerId: number): void {
    for (const session of [...this.sessions.values()]) {
      if (session.owner.id !== ownerId) continue
      this.dispose(session)
    }
  }

  disposeAll(): void {
    for (const session of [...this.sessions.values()]) this.dispose(session)
    this.sessions.clear()
  }

  private dispose(session: ConsoleSession): void {
    session.closed = true
    if (session.heartbeat) {
      clearInterval(session.heartbeat)
      session.heartbeat = undefined
    }
    this.sessions.delete(session.id)
    if (session.kind === 'tcp') {
      session.socket?.destroy()
    } else {
      try {
        session.ws?.terminate()
      } catch {
        /* 忽略 */
      }
    }
  }

  private finish(session: ConsoleSession, reason?: string): void {
    if (session.closed) return
    session.closed = true
    if (session.heartbeat) {
      clearInterval(session.heartbeat)
      session.heartbeat = undefined
    }
    this.sessions.delete(session.id)
    this.send(session, 'console:exit', { sessionId: session.id, reason })
  }

  private send(session: ConsoleSession, channel: string, payload: unknown): void {
    const wc = session.owner
    if (wc && !wc.isDestroyed()) wc.send(channel, payload)
  }
}
