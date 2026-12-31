import type { ApiError, ApiResult } from '@shared/types'
import { useSessionStore } from '@/stores/session'

export class ApiFailure extends Error {
  readonly kind: ApiError['kind']
  readonly code?: number | string

  constructor(error: ApiError) {
    super(error.message)
    this.name = 'ApiFailure'
    this.kind = error.kind
    this.code = error.code
  }
}

/** 解包主进程返回的 ApiResult；会话失效时通知 session 回到登录页 */
export async function unwrap<T>(promise: Promise<ApiResult<T>>): Promise<T> {
  const res = await promise
  if (res.ok) return res.data
  if (res.error.kind === 'auth') {
    const session = useSessionStore()
    if (session.loggedIn) session.authLost(res.error.message)
  }
  throw new ApiFailure(res.error)
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err ?? '未知错误')
}
