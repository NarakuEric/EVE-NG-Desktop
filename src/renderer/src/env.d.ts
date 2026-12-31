/// <reference types="vite/client" />
import type { AuthorInfo, BuildMeta, EveBridge } from '@shared/types'

declare global {
  interface Window {
    eve: EveBridge
  }
  /** 由 electron.vite.config.ts 在编译期注入 */
  const __BUILD_META__: BuildMeta
  const __AUTHOR_INFO__: AuthorInfo
}

export {}
