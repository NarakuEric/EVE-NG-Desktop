import net from 'node:net'
import { randomBytes } from 'node:crypto'
import { WebSocketServer } from 'ws'

/**
 * 本地 WebSocket ↔ VNC(RFB) TCP 透传（等价于 websockify 的 binary 通道），
 * 供渲染进程的 noVNC 使用。仅监听 127.0.0.1 随机端口，并以随机 token 鉴权。
 * 实现思路参考 EVE-NG Lab Exam（作者 Caigou，CC BY-NC-SA 4.0）的 vnc-proxy.ts。
 */
export class VncBridgeManager {
  private servers = new Map<string, { wss: WebSocketServer; close: () => void }>()

  async open(
    host: string,
    port: number
  ): Promise<{ ok: true; url: string; id: string } | { ok: false; error: string }> {
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: 'VNC 地址无效' }
    }
    const token = randomBytes(16).toString('hex')
    let tcp: net.Socket | null = null
    let closed = false

    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 1024 * 1024 })
    const cleanup = () => {
      if (closed) return
      closed = true
      try {
        tcp?.destroy()
      } catch {
        /* 忽略 */
      }
      try {
        for (const client of wss.clients) client.terminate()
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

    const id = randomBytes(8).toString('hex')
    wss.on('connection', (ws, req) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1')
        if (u.searchParams.get('token') !== token) {
          ws.close(1008, 'forbidden')
          return
        }
      } catch {
        ws.close(1008, 'forbidden')
        return
      }
      if (tcp && !tcp.destroyed) {
        ws.close(1013, 'busy')
        return
      }
      tcp = net.createConnection({ host, port })
      tcp.setNoDelay(true)
      tcp.setKeepAlive(true, 15000)
      tcp.on('data', (chunk) => {
        if (ws.readyState === ws.OPEN) ws.send(chunk)
      })
      tcp.on('error', () => cleanup())
      tcp.on('close', () => {
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close()
      })
      ws.on('message', (msg, isBinary) => {
        if (!tcp || tcp.destroyed) return
        const buf = isBinary
          ? Buffer.isBuffer(msg)
            ? msg
            : Array.isArray(msg)
              ? Buffer.concat(msg)
              : Buffer.from(msg as ArrayBuffer)
          : Buffer.from(String(msg), 'binary')
        tcp.write(buf)
      })
      ws.on('close', cleanup)
      ws.on('error', cleanup)
    })

    wss.on('error', (err) => {
      cleanup()
      this.servers.delete(id)
      console.error('[vnc-bridge]', err.message)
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
