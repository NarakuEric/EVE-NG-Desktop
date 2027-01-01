import https from 'node:https'
import { randomBytes } from 'node:crypto'
import WebSocket, { WebSocketServer } from 'ws'

/**
 * 本地 WebSocket ↔ EVE /console-ws 代理（Guacamole 协议）。
 * 渲染进程无法信任 EVE 自签证书，因此由主进程用 rejectUnauthorized:false 连上游，
 * 再把 Guacamole 文本/二进制帧透传给本地 ws://127.0.0.1 客户端。
 * 实现参考 EVE-NG Lab Exam（作者 Caigou，CC BY-NC-SA 4.0）的 console-ws-proxy.ts。
 */
export class ConsoleWsProxyManager {
  private servers = new Map<string, { wss: WebSocketServer; close: () => void }>()

  /**
   * @param protocol 上游子协议：RDP 走 Guacamole（'guacamole'）；
   *                 VNC / telnet 与 EVE 网页端一致，不带子协议（null）。
   */
  async open(
    upstreamUrl: string,
    protocol: string | null = 'guacamole'
  ): Promise<{ ok: true; url: string; id: string } | { ok: false; error: string }> {
    if (!/^wss?:\/\//i.test(upstreamUrl)) return { ok: false, error: '控制台通道地址无效' }
    const token = randomBytes(16).toString('hex')
    const id = randomBytes(8).toString('hex')
    let upstream: WebSocket | null = null
    let downstream: WebSocket | null = null
    let closed = false

    const cleanup = () => {
      if (closed) return
      closed = true
      try {
        upstream?.terminate()
      } catch {
        /* 忽略 */
      }
      try {
        downstream?.terminate()
      } catch {
        /* 忽略 */
      }
      try {
        for (const c of wss.clients) c.terminate()
      } catch {
        /* 忽略 */
      }
      try {
        wss.close()
      } catch {
        /* 忽略 */
      }
      this.servers.delete(id)
    }

    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    wss.on('connection', (client, req) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1')
        if (u.searchParams.get('token') !== token) {
          client.close(1008, 'forbidden')
          return
        }
      } catch {
        client.close(1008, 'forbidden')
        return
      }
      if (downstream && downstream.readyState === WebSocket.OPEN) {
        client.close(1013, 'busy')
        return
      }
      downstream = client
      const isTls = upstreamUrl.startsWith('wss:')
      const wsOptions = {
        handshakeTimeout: 15000,
        agent: isTls ? new https.Agent({ rejectUnauthorized: false }) : undefined
      }
      upstream = protocol
        ? new WebSocket(upstreamUrl, protocol, wsOptions)
        : new WebSocket(upstreamUrl, wsOptions)
      // 定时发送 WebSocket ping：让反向代理 / NAT 与 EVE 保持活跃，避免空闲断开 RDP / VNC
      const heartbeat = setInterval(() => {
        if (upstream?.readyState === WebSocket.OPEN) {
          try {
            upstream.ping()
          } catch {
            /* 忽略心跳发送失败 */
          }
        }
      }, 20000)
      heartbeat.unref?.()
      const stopHeartbeat = (): void => clearInterval(heartbeat)
      upstream.on('close', stopHeartbeat)
      client.on('close', stopHeartbeat)
      upstream.on('error', stopHeartbeat)
      client.on('error', stopHeartbeat)

      type Frame = { data: Buffer; isBinary: boolean }
      const relay = (from: WebSocket, to: WebSocket, pending: Frame[]): void => {
        const send = (f: Frame): void => {
          // Guacamole 指令是文本帧；文本务必按字符串发送，否则客户端解析不到指令
          if (f.isBinary) to.send(f.data)
          else to.send(f.data.toString('utf8'))
        }
        const flush = (): void => {
          while (pending.length && to.readyState === WebSocket.OPEN) send(pending.shift()!)
        }
        from.on('message', (data, isBinary) => {
          const frame: Frame = {
            data: isBinary ? (Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)) : Buffer.from(String(data)),
            isBinary
          }
          if (to.readyState !== WebSocket.OPEN) {
            pending.push(frame)
            return
          }
          send(frame)
        })
        to.on('open', flush)
        flush()
      }
      relay(upstream, client, [])
      relay(client, upstream, [])

      upstream.on('error', (err) => {
        try {
          if (protocol === 'guacamole' && client.readyState === WebSocket.OPEN) {
            // 发送标准 Guacamole error 指令，让客户端 onerror 显示具体原因
            const detail = err.message.replace(/[;,]/g, ' ')
            client.send(`4.error,512;${detail};`)
          }
        } catch {
          /* 忽略 */
        }
        cleanup()
      })
      client.on('error', cleanup)
      client.on('close', cleanup)
      upstream.on('close', cleanup)
    })

    wss.on('error', (err) => {
      cleanup()
      console.error('[console-ws-proxy]', err.message)
    })

    this.servers.set(id, { wss, close: cleanup })
    return await new Promise((resolve) => {
      wss.once('listening', () => {
        const addr = wss.address()
        const localPort = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ ok: true, url: `ws://127.0.0.1:${localPort}/?token=${token}`, id })
      })
    })
  }

  close(id: string): void {
    this.servers.get(id)?.close()
    this.servers.delete(id)
  }

  closeAll(): void {
    for (const item of this.servers.values()) item.close()
    this.servers.clear()
  }
}
