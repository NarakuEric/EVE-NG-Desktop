import type { Terminal } from '@xterm/xterm'
import {
  TerminalHighlighter,
  type TermHighlightMode,
  type TermVendor
} from '@shared/term-highlight'

/**
 * xterm 写入代理：把设备输出先经过语法高亮再写入终端。
 * 对没有换行的半行（提示符、正在回显输入）使用很短的定时器刷新，避免影响交互体验。
 */
export class ConsoleWriter {
  private readonly hl: TerminalHighlighter
  private timer: number | null = null

  constructor(
    private readonly term: Terminal,
    mode: TermHighlightMode,
    hint?: TermVendor | null
  ) {
    this.hl = new TerminalHighlighter({ mode, hint })
  }

  write(data: string): void {
    const out = this.hl.push(data)
    if (out) this.term.write(out)
    if (this.hl.active) this.arm()
  }

  /** 写入系统提示（断线提示等），不参与语法高亮；先输出尚未刷新的半行保持顺序 */
  writeRaw(data: string): void {
    this.flushNow()
    this.term.write(data)
  }

  flushNow(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
    const rest = this.hl.flush()
    if (rest) this.term.write(rest)
  }

  setMode(mode: TermHighlightMode): void {
    this.flushNow()
    const pending = this.hl.takePending()
    if (pending) this.term.write(pending)
    this.hl.setMode(mode)
  }

  dispose(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
  }

  private arm(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      this.timer = null
      const rest = this.hl.flush()
      if (rest) this.term.write(rest)
    }, 28)
  }
}
