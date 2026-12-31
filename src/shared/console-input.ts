/**
 * 终端输入净化（改编自 EVE-NG Lab Exam，作者 Caigou，CC BY-NC-SA 4.0
 * src/main/server/telnet-proxy.ts 与 src/renderer/src/lib/mouse-report-filter.ts）。
 * EVE 的 console 端口是裸串口 TCP 转发，不是完整 Telnet 服务器：
 * 鼠标报告、窗口拉伸等控制字节若写入会被设备当成键盘输入并回显为乱码。
 */

/** 设备侧字节级白名单，供主进程在写 socket 前使用 */
export function sanitizeDeviceInput(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 0x1b) {
      const rest = text.slice(i)
      const known = /^\x1b(?:\[[ABCD]|\[[1-6]~|O[PQRS]|\[\d+;\d+[ABCD~])/.exec(rest)
      if (known) {
        out += known[0]
        i += known[0].length - 1
        continue
      }
      const skip =
        /^\x1b\[M[\s\S]{3}/.exec(rest)?.[0] ||
        /^\x1b\[[0-9;?<>]*[@-~]/.exec(rest)?.[0] ||
        /^\x1bO[\x20-\x7e]/.exec(rest)?.[0] ||
        /^\x1b[\x20-\x7e]/.exec(rest)?.[0] ||
        '\x1b'
      i += skip.length - 1
      continue
    }
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      code === 0x08 ||
      code === 0x7f ||
      (code >= 0x01 && code <= 0x1a) ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0xa0 && code !== 0xff) ||
      code > 0xff
    ) {
      out += text[i]
    }
  }
  return out
}

/** 渲染层 onData 过滤：移除 xterm 鼠标报告序列 */
export function sanitizeOutbound(data: string): string {
  return data
    .replace(/\x1b\[<\d+;\d+;\d+[Mm]/g, '')
    .replace(/\x1b\[\d+;\d+;\d+[Mm]/g, '')
    .replace(/\x1b\[M[\s\S]{3}/g, '')
}

/** 右键粘贴文本：换行统一为 CR，避免串口设备把 LF 当成换行外多余字符 */
export function sanitizePasteText(text: string): string {
  return sanitizeOutbound(text.replace(/\r\n/g, '\n').replace(/\n/g, '\r'))
}
