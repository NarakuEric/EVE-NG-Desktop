/** EVE-NG 认证类错误文案归一化 */

export function friendlyAuthMessage(message: string): string {
  const raw = String(message || '').trim()
  if (!raw) return '登录已失效，请重新登录'
  if (/90001|not authenticated|session timed out/i.test(raw)) {
    return '登录已超时（EVE-NG 90001），请重新登录'
  }
  if (/90014|invalid username\/password/i.test(raw)) {
    return '用户名或密码错误（EVE-NG 90014）；若密码无误，可能该账号已在其他终端登录'
  }
  return raw
}

/** 仅会话自然超时/未认证才自动重登；被其他终端顶掉（412 / 90014）不能自动重登 */
export function isTimeoutAuthError(error: { kind?: string; code?: number | string; message?: string }): boolean {
  if (error.kind !== 'auth') return false
  const code = String(error.code ?? '')
  if (code === '412' || code === '90014') return false
  if (code === '401' || code === '90001') return true
  return /not authenticated|session timed out/i.test(String(error.message || ''))
}
