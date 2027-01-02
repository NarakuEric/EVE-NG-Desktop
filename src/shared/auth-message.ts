/** EVE-NG 认证类错误文案归一化 */

export function friendlyAuthMessage(message: string): string {
  const raw = String(message || '').trim()
  if (!raw) return '登录已失效，请重新登录'
  if (/90001|not authenticated|session timed out/i.test(raw)) {
    return '登录已超时（EVE-NG 90001），请重新登录'
  }
  if (/90014|invalid username\/password/i.test(raw)) {
    return '用户名或密码错误（EVE-NG 90014）。若密码确认无误，也可能是该账号已在其他终端登录。'
  }
  return raw
}

/**
 * EVE Pro 7.4 实测：会话超时与被其他终端顶掉都返回 HTTP 412 + status=unauthorized + 90001，
 * 响应无法区分，因此按 EVE-NG Lab Exam 的做法统一视为会话失效并自动重登一次；
 * 仅用户名/密码错误（90014）不自动重登，避免死循环。
 */
export function isTimeoutAuthError(error: { kind?: string; code?: number | string; message?: string }): boolean {
  if (error.kind !== 'auth') return false
  const code = String(error.code ?? '')
  if (code === '90014' || /invalid username\/password/i.test(String(error.message || ''))) return false
  if (code === '401' || code === '412' || code === '90001') return true
  return /unauthorized|not authenticated|session timed out/i.test(String(error.message || ''))
}
