/**
 * 追踪流（Follow TCP/UDP Stream）：按选中数据包所属的五元组过滤已捕获报文，
 * 对 TCP 依据序号重组（去除重传、处理乱序、用「缺少 N 字节」标记空洞），
 * 对 UDP 按捕获顺序拼接。纯 TypeScript，可在渲染层直接使用。
 */
import { bytesToHex, type ParsedPacket } from './packet-core'

export interface FollowPacketInput {
  n: number
  raw: Uint8Array
  parsed: ParsedPacket
}

export interface FollowChunk {
  n: number
  /** 流内偏移（字节） */
  offset: number
  /** 应用层载荷的十六进制（空字符串表示空洞占位） */
  hex: string
  bytes: number
  /** 仅空洞块存在：缺失字节数 */
  gap?: number
}

export interface FollowDirection {
  chunks: FollowChunk[]
  bytes: number
  truncated: boolean
}

export interface FollowStreamData {
  transport: 'TCP' | 'UDP'
  client: { ip: string; port: number }
  server: { ip: string; port: number }
  a2b: FollowDirection
  b2a: FollowDirection
  packets: number
  truncated: boolean
  maxBytesPerDir: number
  selectedPacket: number
}

interface Endpoint {
  ip: string
  port: number
}

function epKey(ep: Endpoint): string {
  return `${ep.ip}:${ep.port}`
}

function payloadOf(p: ParsedPacket, raw: Uint8Array): Uint8Array | null {
  if (p.transport === 'TCP') {
    const off = p.tcpPayloadOffset
    const len = p.tcpPayloadLength
    if (off === undefined || len === undefined || len <= 0) return null
    if (off >= raw.length) return null
    return raw.subarray(off, Math.min(raw.length, off + len))
  }
  if (p.transport === 'UDP') {
    const off = p.udpPayloadOffset
    const len = p.udpPayloadLength
    if (off === undefined || len === undefined || len <= 0) return null
    if (off >= raw.length) return null
    return raw.subarray(off, Math.min(raw.length, off + len))
  }
  return null
}

interface TcpSegment {
  n: number
  seq: number
  flags: number
  data: Uint8Array
}

function reassembleTcp(segments: TcpSegment[], maxBytes: number): FollowDirection {
  const chunks: FollowChunk[] = []
  let bytes = 0
  let truncated = false
  // SYN 确定初始序号
  let synSeq: number | null = null
  let base: number | null = null
  const sortedSyn = segments.filter((s) => (s.flags & 0x02) !== 0).sort((a, b) => a.n - b.n)
  if (sortedSyn.length) {
    synSeq = sortedSyn[0].seq
    base = (synSeq + 1) >>> 0
  }
  const dataSegs = segments
    .filter((s) => s.data.length > 0)
    .map((s) => {
      const syn = (s.flags & 0x02) !== 0
      return { ...s, start: syn ? (s.seq + 1) >>> 0 : s.seq >>> 0 }
    })
    .sort((a, b) => a.start - b.start || a.n - b.n)
  if (!dataSegs.length) return { chunks, bytes: 0, truncated: false }
  if (base === null) base = dataSegs[0].start

  // 处理 32 位序号回绕：以 base 为参照的相对偏移
  const rel = (seq: number): number => {
    const diff = (seq - base!) >>> 0
    return diff > 0x80000000 ? diff - 0x100000000 : diff
  }

  let expected = 0
  let started = false
  for (const seg of dataSegs) {
    const start = rel(seg.start)
    let segStartOffset = start
    let data = seg.data
    // 与已接收部分重叠：裁剪（重传 / 部分重传）
    if (segStartOffset < expected) {
      const overlap = expected - segStartOffset
      if (overlap >= data.length) continue
      data = data.subarray(overlap)
      segStartOffset = expected
    }
    if (segStartOffset > expected) {
      const gap = segStartOffset - expected
      if (!started) {
        // 流开头缺失：仍然记录空洞，偏移从 0 开始
      }
      chunks.push({ n: seg.n, offset: expected, hex: '', bytes: 0, gap })
      expected = segStartOffset
    }
    const remain = maxBytes - bytes
    if (remain <= 0) {
      truncated = true
      break
    }
    const take = Math.min(data.length, remain)
    if (take < data.length) truncated = true
    const slice = data.subarray(0, take)
    chunks.push({
      n: seg.n,
      offset: expected,
      hex: bytesToHex(slice),
      bytes: slice.length
    })
    bytes += slice.length
    expected += slice.length
    started = true
    if (truncated) break
  }
  return { chunks, bytes, truncated }
}

function assembleUdp(payloads: { n: number; data: Uint8Array }[], maxBytes: number): FollowDirection {
  const chunks: FollowChunk[] = []
  let bytes = 0
  let truncated = false
  let offset = 0
  for (const item of payloads) {
    if (bytes >= maxBytes) {
      truncated = true
      break
    }
    const take = Math.min(item.data.length, maxBytes - bytes)
    if (take < item.data.length) truncated = true
    const slice = item.data.subarray(0, take)
    chunks.push({ n: item.n, offset, hex: bytesToHex(slice), bytes: slice.length })
    bytes += slice.length
    offset += slice.length
    if (truncated) break
  }
  return { chunks, bytes, truncated }
}

/**
 * 根据选中的报文构建追踪流；选中的报文不是 TCP/UDP（或缺端口/地址）时返回 null。
 */
export function buildFollowStream(
  packets: FollowPacketInput[],
  selectedN: number,
  maxBytesPerDir = 256 * 1024
): FollowStreamData | null {
  const selected = packets.find((p) => p.n === selectedN)
  if (!selected) return null
  const sp = selected.parsed
  const transport = sp.transport === 'TCP' ? 'TCP' : sp.transport === 'UDP' ? 'UDP' : null
  if (!transport) return null
  if (!sp.ipSrc || !sp.ipDst || sp.srcPort === undefined || sp.dstPort === undefined) return null
  const selSrc: Endpoint = { ip: sp.ipSrc, port: sp.srcPort }
  const selDst: Endpoint = { ip: sp.ipDst, port: sp.dstPort }
  const flowKey = `${transport}|${[epKey(selSrc), epKey(selDst)].sort().join('|')}`

  const flowPackets = packets.filter((item) => {
    const p = item.parsed
    if (p.transport !== transport) return false
    if (!p.ipSrc || !p.ipDst || p.srcPort === undefined || p.dstPort === undefined) return false
    const a = epKey({ ip: p.ipSrc, port: p.srcPort })
    const b = epKey({ ip: p.ipDst, port: p.dstPort })
    return `${transport}|${[a, b].sort().join('|')}` === flowKey
  })
  if (!flowPackets.length) return null

  // 以流中出现的最早报文方向作为客户端 → 服务器
  const first = flowPackets[0].parsed
  const client: Endpoint = { ip: first.ipSrc!, port: first.srcPort! }
  const server: Endpoint = { ip: first.ipDst!, port: first.dstPort! }
  const serverKey = epKey(server)

  const a2bSegs: { n: number; seq: number; flags: number; data: Uint8Array }[] = []
  const b2aSegs: { n: number; seq: number; flags: number; data: Uint8Array }[] = []
  const a2bUdp: { n: number; data: Uint8Array }[] = []
  const b2aUdp: { n: number; data: Uint8Array }[] = []

  for (const item of flowPackets) {
    const p = item.parsed
    const payload = payloadOf(p, item.raw)
    if (!payload || !payload.length) continue
    const toServer = epKey({ ip: p.ipDst!, port: p.dstPort! }) === serverKey
    if (transport === 'TCP') {
      const seg = { n: item.n, seq: p.tcpSeq ?? 0, flags: p.tcpFlags ?? 0, data: payload }
      if (toServer) a2bSegs.push(seg)
      else b2aSegs.push(seg)
    } else if (toServer) a2bUdp.push({ n: item.n, data: payload })
    else b2aUdp.push({ n: item.n, data: payload })
  }

  const a2b = transport === 'TCP' ? reassembleTcp(a2bSegs, maxBytesPerDir) : assembleUdp(a2bUdp, maxBytesPerDir)
  const b2a = transport === 'TCP' ? reassembleTcp(b2aSegs, maxBytesPerDir) : assembleUdp(b2aUdp, maxBytesPerDir)
  return {
    transport,
    client,
    server,
    a2b,
    b2a,
    packets: flowPackets.length,
    truncated: a2b.truncated || b2a.truncated,
    maxBytesPerDir,
    selectedPacket: selectedN
  }
}
