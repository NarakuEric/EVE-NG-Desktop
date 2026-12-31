import { describe, expect, it } from 'vitest'
import { buildWirelessOverlay, isWirelessAp, isWirelessSta, rssiAt, zoneOf } from '../src/shared/wireless'
import { friendlyAuthMessage, isTimeoutAuthError } from '../src/shared/auth-message'

describe('wireless overlay', () => {
  const ap = { id: 1, name: 'AP1', left: 100, top: 100, status: 2, template: 'wireless_ap' }
  const sta = { id: 2, name: 'STA1', left: 120, top: 100, status: 2, template: 'station' }

  it('recognizes AP and STA templates', () => {
    expect(isWirelessAp(ap)).toBe(true)
    expect(isWirelessSta(sta)).toBe(true)
    expect(isWirelessAp({ id: 3, name: 'R1', left: 0, top: 0, template: 'iol' })).toBe(false)
  })

  it('computes RSSI zones and signal badges', () => {
    expect(zoneOf(rssiAt(40))).toBe('core')
    expect(zoneOf(rssiAt(150))).toBe('mid')
    expect(zoneOf(rssiAt(300))).toBe('outer')
    expect(zoneOf(rssiAt(500))).toBe('out')
    const { coverages, signals } = buildWirelessOverlay([ap, sta])
    expect(coverages).toHaveLength(1)
    expect(coverages[0].outer).toBeGreaterThan(coverages[0].mid)
    expect(coverages[0].mid).toBeGreaterThan(coverages[0].core)
    expect(coverages[0].outer).toBeGreaterThan(350)
    expect(coverages[0].outer).toBeLessThan(520)
    expect(signals).toHaveLength(1)
    expect(signals[0].zone).toBe('core')
  })
})

describe('auth timeout handling', () => {
  it('localizes 90001 and 90014', () => {
    expect(friendlyAuthMessage('User is not authenticated or session timed out (90001).')).toContain('登录已超时')
    expect(friendlyAuthMessage('Authentication failed: invalid username/password. (90014).')).toContain('用户名或密码错误')
  })

  it('only auto-relogs in on session timeout', () => {
    expect(isTimeoutAuthError({ kind: 'auth', code: 90001 })).toBe(true)
    expect(isTimeoutAuthError({ kind: 'auth', code: 401 })).toBe(true)
    expect(isTimeoutAuthError({ kind: 'auth', code: 412, message: 'User is not authenticated or session timed out (90001).' })).toBe(true)
    expect(isTimeoutAuthError({ kind: 'auth', code: 90014 })).toBe(false)
    expect(isTimeoutAuthError({ kind: 'fail', code: 90001 })).toBe(false)
  })
})
