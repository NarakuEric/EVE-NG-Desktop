/**
 * EVE-NG Pro 7.4 H5 终端（/console-ws）telnet 二进制帧协议解析。
 * 与 EVE Web UI / EVE-NG Lab Exam 的实测行为一致：
 *   0xFF 0xFF             -> 字面 0xFF
 *   0xFF 0xFA ... 0xFF 0xF0 -> 子协商块，忽略（可能跨帧，未完整时留在 pending）
 *   0xFF 0xFB <opt> (WILL) -> 回复 0xFF 0xFD <opt> (DO)，接受协商（否则设备不输出控制台数据）
 *   0xFF 0xFD <opt> (DO)   -> 回复 0xFF 0xFB <opt> (WILL)
 *   0xFF 0xFC <opt> (WONT) -> 回复 0xFF 0xFE <opt> (DONT)
 *   0xFF 0xFE <opt> (DONT) -> 回复 0xFF 0xFC <opt> (WONT)
 *   其它 0xFF <x> -> 忽略
 * 跨帧被截断的序列由调用方保存 pending 缓冲并拼到下一帧。
 */
const IAC = 0xff
const WILL = 0xfb
const WONT = 0xfe
const DONT = 0xfc
const DO = 0xfd
const SB = 0xfa
const SE = 0xf0

export interface EveTelnetParseResult {
  /** 可写入终端的显示字节 */
  data: Uint8Array
  /** 未解析完的尾部字节，需拼到下一帧 */
  pending: Uint8Array
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b
  if (!b.length) return a
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

export function parseEveTelnetFrame(
  chunk: Uint8Array,
  pending: Uint8Array,
  reply: (bytes: Uint8Array) => void
): EveTelnetParseResult {
  const buf = concat(pending, chunk)
  const out: number[] = []
  let i = 0
  while (i < buf.length) {
    if (buf[i] !== IAC) {
      out.push(buf[i])
      i++
      continue
    }
    if (i + 1 >= buf.length) break
    const cmd = buf[i + 1]
    if (cmd === IAC) {
      out.push(IAC)
      i += 2
      continue
    }
    if (cmd === SB) {
      let j = i + 2
      let found = false
      while (j < buf.length) {
        if (buf[j] === IAC && j + 1 < buf.length && buf[j + 1] === SE) {
          j += 2
          found = true
          break
        }
        if (buf[j] === IAC && j + 1 < buf.length && buf[j + 1] === IAC) {
          j += 2
          continue
        }
        j++
      }
      if (!found) break
      i = j
      continue
    }
    if (cmd === WILL || cmd === DONT || cmd === DO || cmd === WONT) {
      if (i + 2 >= buf.length) break
      const opt = buf[i + 2]
      // 接受对端协商：拒绝全部选项会让 vIOS 等设备停在协商阶段、不输出提示符
      if (cmd === WILL) reply(new Uint8Array([IAC, DO, opt]))
      else if (cmd === DO) reply(new Uint8Array([IAC, WILL, opt]))
      else if (cmd === WONT) reply(new Uint8Array([IAC, DONT, opt]))
      else reply(new Uint8Array([IAC, WONT, opt]))
      i += 3
      continue
    }
    i += 2
  }
  const tail = buf.subarray(i)
  return { data: Uint8Array.from(out), pending: tail.length ? tail.slice() : new Uint8Array(0) }
}
