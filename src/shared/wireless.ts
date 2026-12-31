/** 无线覆盖可视化计算（参考 EVE-NG Lab Exam 助手的 air-model / CML 信号模型） */
export interface WirelessNodeInfo {
  id: number
  name: string
  left: number
  top: number
  status?: number
  template?: string
  icon?: string
  image?: string
}

export interface WirelessCoverage {
  apId: number
  name: string
  x: number
  y: number
  core: number
  mid: number
  outer: number
}

export interface WirelessSignal {
  staId: number
  apId: number
  apName: string
  distance: number
  rssi: number
  zone: 'core' | 'mid' | 'outer' | 'out'
}

const TX_DBM = 20
const PL0 = 40
const PATH_N = 3
/** 桌面画布中 1 单位约 0.5 米：默认外环约 430px，比常见拓扑节点间距略大且不盖住整张画布 */
const METERS_PER_UNIT = 0.5

export const RSSI_CORE = -67
export const RSSI_MID = -80
export const RSSI_OUTER = -90

export function isWirelessAp(node: WirelessNodeInfo): boolean {
  const text = `${node.template || ''} ${node.icon || ''} ${node.image || ''} ${node.name || ''}`.toLowerCase()
  return /(?:^|[^a-z0-9])(?:vap|wireless_ap|huaweiap\w*|huaweisap\w*|access[_-]?point\w*)(?:[^a-z0-9]|$)/i.test(
    text
  )
}

export function isWirelessSta(node: WirelessNodeInfo): boolean {
  const text = `${node.template || ''} ${node.icon || ''} ${node.image || ''} ${node.name || ''}`.toLowerCase()
  return /(?:^|[^a-z0-9])(?:station\w*|wireless_client|huaweista\w*)(?:[^a-z0-9]|$)/i.test(text)
}

export function distanceForRssi(rssi: number): number {
  const loss = Math.max(0, TX_DBM - rssi - PL0)
  const meters = Math.pow(10, loss / (10 * PATH_N))
  return Math.round(meters / METERS_PER_UNIT)
}

export function rssiAt(canvasDistance: number): number {
  const meters = Math.max(0.01, canvasDistance * METERS_PER_UNIT)
  return TX_DBM - (PL0 + 10 * PATH_N * Math.log10(meters))
}

export function zoneOf(rssi: number): WirelessSignal['zone'] {
  if (rssi >= RSSI_CORE) return 'core'
  if (rssi >= RSSI_MID) return 'mid'
  if (rssi >= RSSI_OUTER) return 'outer'
  return 'out'
}

export function buildWirelessOverlay(nodes: WirelessNodeInfo[]): {
  coverages: WirelessCoverage[]
  signals: WirelessSignal[]
} {
  const aps = nodes.filter((n) => isWirelessAp(n) && n.status === 2)
  const stas = nodes.filter((n) => isWirelessSta(n))
  const core = distanceForRssi(RSSI_CORE)
  const mid = distanceForRssi(RSSI_MID)
  const outer = distanceForRssi(RSSI_OUTER)
  const coverages: WirelessCoverage[] = aps.map((ap) => ({
    apId: ap.id,
    name: ap.name,
    x: ap.left + 32,
    y: ap.top + 32,
    core,
    mid,
    outer
  }))
  const signals: WirelessSignal[] = []
  for (const sta of stas) {
    let best: WirelessSignal | null = null
    for (const ap of aps) {
      const distance = Math.hypot(sta.left + 32 - (ap.left + 32), sta.top + 32 - (ap.top + 32))
      const rssi = rssiAt(distance)
      const zone = zoneOf(rssi)
      if (zone === 'out') continue
      if (!best || rssi > best.rssi) {
        best = { staId: sta.id, apId: ap.id, apName: ap.name, distance: Math.round(distance), rssi: Math.round(rssi), zone }
      }
    }
    if (best) signals.push(best)
  }
  return { coverages, signals }
}
