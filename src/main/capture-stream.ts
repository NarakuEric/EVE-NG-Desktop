import type { WebContents } from 'electron'
import WebSocket from 'ws'
import type { CaptureAgentSession, CapturePacketWire, CaptureStreamEvent } from '@shared/types'
import type { EveClient } from './eve-client'

interface CaptureStreamState {
  session: CaptureAgentSession
  owner: WebContents
  ws: WebSocket
  buffer: CapturePacketWire[]
  flushTimer: NodeJS.Timeout | null
  stopFallback: NodeJS.Timeout | null
  ended: boolean
  onOwnerDestroyed: () => void
}

/**
 * 应用内抓包：为每个 capture-agent 会话维护一条 WebSocket，
 * 把实时报文按 60ms / 200 条批量转发给发起抓包的渲染窗口（避免逐包 IPC 造成界面抖动）。
 */
export class CaptureStreamManager {
  private readonly streams = new Map<string, CaptureStreamState>()

  constructor(private readonly eve: EveClient) {}

  private send(owner: WebContents, event: CaptureStreamEvent): void {
    if (owner.isDestroyed()) return
    owner.send('capture:event', event)
  }

  private flush(state: CaptureStreamState): void {
    if (state.flushTimer) {
      clearTimeout(state.flushTimer)
      state.flushTimer = null
    }
    if (!state.buffer.length) return
    const items = state.buffer
    state.buffer = []
    this.send(state.owner, { sessionId: state.session.id, type: 'packets', items })
  }

  private scheduleFlush(state: CaptureStreamState): void {
    if (state.flushTimer) return
    state.flushTimer = setTimeout(() => {
      state.flushTimer = null
      this.flush(state)
    }, 60)
  }

  open(owner: WebContents, session: CaptureAgentSession): void {
    let wsUrl = ''
    let cookie = ''
    try {
      wsUrl = this.eve.captureAgentWsUrl(session.id)
      cookie = this.eve.captureAgentCookie()
    } catch (err) {
      void this.eve.captureAgentStop(session.id).catch(() => undefined)
      this.send(owner, {
        sessionId: session.id,
        type: 'error',
        message: err instanceof Error ? err.message : '无法构造抓包 WebSocket 地址'
      })
      return
    }
    const ws = new WebSocket(wsUrl, {
      headers: cookie ? { Cookie: cookie } : {},
      rejectUnauthorized: false,
      perMessageDeflate: false,
      handshakeTimeout: 12000
    })
    const onOwnerDestroyed = (): void => {
      if (!state.ended) {
        void this.eve.captureAgentStop(session.id).catch(() => undefined)
        this.finalize(session.id, '窗口已关闭')
      }
    }
    const state: CaptureStreamState = {
      session,
      owner,
      ws,
      buffer: [],
      flushTimer: null,
      stopFallback: null,
      ended: false,
      onOwnerDestroyed
    }
    this.streams.set(session.id, state)
    ws.on('open', () => {
      this.send(owner, { sessionId: session.id, type: 'start', session })
    })
    ws.on('message', (raw) => {
      if (state.ended) return
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string
          items?: CapturePacketWire[]
          reason?: string
          stats?: { packets: number; bytes: number; dropped?: number }
        }
        if (msg.type === 'packets' && Array.isArray(msg.items)) {
          state.buffer.push(...msg.items)
          if (state.buffer.length >= 200) this.flush(state)
          else this.scheduleFlush(state)
        } else if (msg.type === 'end') {
          this.finalize(session.id, msg.reason || '已停止', msg.stats)
        }
      } catch {
        /* 忽略无法解析的帧 */
      }
    })
    ws.on('error', (err) => {
      if (state.ended) return
      this.finalize(session.id, `抓包通道错误：${err.message}`)
    })
    ws.on('close', () => {
      if (!state.ended) this.finalize(session.id, '抓包连接已断开')
    })
    owner.once('destroyed', onOwnerDestroyed)
  }

  armStopFallback(sessionId: string, delayMs = 1500): void {
    const state = this.streams.get(sessionId)
    if (!state || state.ended) return
    if (state.stopFallback) clearTimeout(state.stopFallback)
    state.stopFallback = setTimeout(() => this.finalize(sessionId, '已停止'), delayMs)
  }

  finalize(
    sessionId: string,
    reason: string,
    stats?: { packets: number; bytes: number; dropped?: number }
  ): void {
    const state = this.streams.get(sessionId)
    if (!state || state.ended) return
    state.ended = true
    this.flush(state)
    if (state.stopFallback) {
      clearTimeout(state.stopFallback)
      state.stopFallback = null
    }
    this.streams.delete(sessionId)
    try {
      state.owner.removeListener('destroyed', state.onOwnerDestroyed)
    } catch {
      /* 忽略 */
    }
    this.send(state.owner, { sessionId, type: 'end', reason: reason || '已停止', stats })
    try {
      state.ws.removeAllListeners()
      state.ws.close()
    } catch {
      /* 已关闭 */
    }
  }

  finalizeIfPresent(sessionId: string, reason: string): void {
    if (this.streams.has(sessionId)) this.finalize(sessionId, reason)
  }

  closeAll(reason: string): void {
    for (const state of [...this.streams.values()]) {
      void this.eve.captureAgentStop(state.session.id).catch(() => undefined)
      this.finalize(state.session.id, reason)
    }
  }
}
