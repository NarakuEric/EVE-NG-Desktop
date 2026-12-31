declare module 'guacamole-common-js' {
  export interface MouseState { x: number; y: number; [key: string]: unknown }
  export class WebSocketTunnel {
    constructor(url: string, protocols?: string[])
  }
  export class Tunnel {
    constructor()
    oninstruction: ((opcode: string, args: string[]) => void) | null
    onerror: ((status: unknown) => void) | null
    onstatechange: ((state: number) => void) | null
    connect(data?: string): void
    disconnect(): void
    sendMessage(...elements: unknown[]): void
    setState(state: number): void
    static State: { CONNECTING: number; OPEN: number; CLOSED: number }
  }
  export class Parser {
    oninstruction: ((opcode: string, args: string[]) => void) | null
    receive(data: string): void
    static toInstruction(elements: unknown[]): string
  }
  export class Client {
    constructor(tunnel: Tunnel)
    connect(data?: string): void
    disconnect(): void
    getDisplay(): {
      getElement(): HTMLDivElement
      scale(scale: number): void
      getWidth(): number
      getHeight(): number
      showCursor(show: boolean): void
    }
    sendMouseState(state: MouseState, applyDisplayScale?: boolean): void
    sendKeyEvent(pressed: 0 | 1, keysym: number): void
    sendSize(width: number, height: number): void
    onsync: (() => void) | null
    onstatechange: ((state: number) => void) | null
    onerror: ((error: { message?: string }) => void) | null
    static State: { CONNECTED: number; DISCONNECTED: number }
  }
  export class Mouse {
    constructor(element: HTMLElement)
    onEach(types: string[], listener: (event: { state: MouseState }) => void): void
  }
  export class Keyboard {
    constructor(element?: HTMLElement)
    onkeydown: ((keysym: number) => boolean | void) | null
    onkeyup: ((keysym: number) => void) | null
  }
  export class AudioPlayer {
    static getSupportedTypes(): string[]
  }
  export class VideoPlayer {
    static getSupportedTypes(): string[]
  }
  namespace Guacamole {
    export type Client = import('guacamole-common-js').Client
    export type Tunnel = import('guacamole-common-js').Tunnel
    export type Parser = import('guacamole-common-js').Parser
    export type MouseState = import('guacamole-common-js').MouseState
  }
  const Guacamole: {
    Client: typeof Client
    Tunnel: typeof Tunnel
    Parser: typeof Parser
    WebSocketTunnel: typeof WebSocketTunnel
    Mouse: typeof Mouse
    Keyboard: typeof Keyboard
    AudioPlayer: typeof AudioPlayer
    VideoPlayer: typeof VideoPlayer
  }
  export default Guacamole
}
