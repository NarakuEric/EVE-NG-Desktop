declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: Record<string, unknown>)
    disconnect(): void
    sendCredentials(credentials: Record<string, string>): void
    sendCtrlAltDel(): void
    focus(): void
    blur(): void
    scaleViewport: boolean
    resizeSession: boolean
    readonly connected: boolean
  }
}
