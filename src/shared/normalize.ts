import type {
  EveConfigSet,
  EveFolderEntry,
  EveInterface,
  EvePictureDetail,
  EvePictureInfo,
  EveLabEntry,
  EveLabMeta,
  EveNetwork,
  EveNode,
  EveTopoLink,
  FolderListing
} from './types'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function str(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback
  return String(value)
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

/**
 * EVE 的空集合在不同版本 / 端点下可能是 []、{} 或按 id 索引的对象。
 * 统一摊平成数组；对象形态按 id 升序（无法比较时保持原顺序）。
 */
export function collection(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is Record<string, unknown> => asRecord(item) !== null)
  }
  const record = asRecord(value)
  if (!record) return []
  return Object.values(record).filter((item): item is Record<string, unknown> => asRecord(item) !== null)
}

export function normalizeFolderListing(data: unknown): FolderListing {
  const record = asRecord(data) ?? {}
  const folders: EveFolderEntry[] = []
  for (const item of Array.isArray(record.folders) ? record.folders : []) {
    const f = asRecord(item)
    if (!f) continue
    const name = str(f.name)
    if (!name || name === '..') continue
    folders.push({
      ...f,
      name,
      path: str(f.path, '/' + name),
      mtime: f.mtime === undefined ? undefined : str(f.mtime)
    })
  }
  const labs: EveLabEntry[] = []
  for (const item of Array.isArray(record.labs) ? record.labs : []) {
    const l = asRecord(item)
    if (!l) continue
    const path = str(l.path)
    if (!path) continue
    const file = str(l.file, path.split('/').filter(Boolean).pop() ?? path)
    labs.push({ ...l, file, path })
  }
  const collator = (a: string, b: string): number =>
    a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })
  folders.sort((a, b) => collator(a.name, b.name))
  labs.sort((a, b) => collator(a.file, b.file))
  return { folders, labs }
}

export function normalizeNodes(data: unknown): EveNode[] {
  const nodes = collection(data).map((raw) => {
    const id = num(raw.id)
    return {
      ...raw,
      id,
      name: str(raw.name, `Node${id}`),
      type: str(raw.type),
      template: str(raw.template),
      image: str(raw.image),
      icon: str(raw.icon),
      console: str(raw.console, 'telnet'),
      left: num(raw.left),
      top: num(raw.top),
      width: num(raw.width),
      status: num(raw.status),
      url: str(raw.url),
      ram: num(raw.ram),
      cpu: num(raw.cpu),
      ethernet: num(raw.ethernet),
      serial: num(raw.serial),
      nvram: num(raw.nvram),
      delay: num(raw.delay),
      config: str(raw.config, '0'),
      lab_id: raw.lab_id === undefined || raw.lab_id === null ? undefined : (raw.lab_id as number | string)
    } satisfies EveNode
  })
  nodes.sort((a, b) => a.id - b.id)
  return nodes
}

export function normalizeNetworks(data: unknown): EveNetwork[] {
  const networks = collection(data).map((raw) => {
    const id = num(raw.id)
    return {
      ...raw,
      id,
      name: str(raw.name, `Net-${id}`),
      type: str(raw.type, 'bridge'),
      left: num(raw.left),
      top: num(raw.top),
      visibility: num(raw.visibility),
      icon: str(raw.icon, 'lan.png'),
      width: num(raw.width),
      color: str(raw.color),
      linkstyle: str(raw.linkstyle),
      style: str(raw.style),
      label: str(raw.label),
      count: num(raw.count)
    } satisfies EveNetwork
  })
  networks.sort((a, b) => a.id - b.id)
  return networks
}

export function normalizeTopology(data: unknown): EveTopoLink[] {
  const links: EveTopoLink[] = []
  for (const raw of collection(data)) {
    const source = str(raw.source)
    const destination = str(raw.destination)
    if (!source || !destination) continue
    links.push({ ...raw, source, destination } as EveTopoLink)
  }
  return links
}

/** /configsets 可能返回数组、按 id 索引的对象，或空数组 */
export function normalizeConfigSets(data: unknown): EveConfigSet[] {
  const list: EveConfigSet[] = []
  if (Array.isArray(data)) {
    for (const item of data) {
      const raw = asRecord(item)
      if (!raw) continue
      const name = str(raw.name).trim()
      if (!name) continue
      list.push({ id: num(raw.id), name })
    }
  } else {
    const record = asRecord(data)
    if (record) {
      for (const [key, value] of Object.entries(record)) {
        const raw = asRecord(value)
        if (!raw) continue
        const name = str(raw.name).trim()
        if (!name) continue
        list.push({ id: num(raw.id, Number(key) || 0), name })
      }
    }
  }
  list.sort((a, b) => a.id - b.id)
  return list
}

function refNumber(ref: unknown): number | null {
  const value = Number(String(ref ?? '').replace(/[^0-9]/g, ''))
  return Number.isFinite(value) && String(ref ?? '').trim() !== '' ? value : null
}

function endpointMatches(link: EveTopoLink, side: 'source' | 'destination', nodeId: number, label: string): boolean {
  const ref = side === 'source' ? link.source : link.destination
  const type = side === 'source' ? link.source_type : link.destination_type
  const resolvedType = type || (/^network/i.test(ref) ? 'network' : 'node')
  if (resolvedType !== 'node') return false
  if (refNumber(ref) !== nodeId) return false
  const linkLabel = side === 'source' ? link.source_label : link.destination_label
  return String(linkLabel ?? '') === label
}

/**
 * 把 /nodes/{id}/interfaces 归一为接口列表：
 * - 对象形态（键为接口 id，如 IOL/qemu）直接用键；
 * - 数组形态（如 docker 的 [{name, network_id}]）没有 id，用 /topology 里同侧标签反查 interfaceId，查不到再退回下标。
 */
export function normalizeNodeInterfaces(
  data: unknown,
  topology: EveTopoLink[],
  nodeId: number
): EveInterface[] {
  const record = asRecord(data) ?? {}
  const lookupByLabel = (label: string, side: 'source' | 'destination'): number | null => {
    for (const link of topology) {
      if (!endpointMatches(link, side, nodeId, label)) continue
      const id = Number(side === 'source' ? link.source_interfaceId : link.destination_interfaceId)
      if (Number.isFinite(id)) return id
    }
    return null
  }
  const result: EveInterface[] = []
  const seen = new Set<string>()
  const push = (item: EveInterface): void => {
    const key = `${item.type}:${item.id}:${item.name}`
    if (seen.has(key)) return
    seen.add(key)
    result.push(item)
  }
  for (const kind of ['ethernet', 'serial'] as const) {
    const section = record[kind]
    if (Array.isArray(section)) {
      section.forEach((item, index) => {
        const raw = asRecord(item)
        if (!raw) return
        const name = str(raw.name)
        if (!name) return
        const id =
          raw.id !== undefined && raw.id !== null
            ? num(raw.id, index)
            : lookupByLabel(name, 'source') ?? lookupByLabel(name, 'destination') ?? index
        push({ id, name, type: kind })
      })
    } else {
      const map = asRecord(section)
      if (!map) continue
      for (const [key, value] of Object.entries(map)) {
        const raw = asRecord(value)
        if (!raw) continue
        const id = Number(key)
        if (!Number.isFinite(id)) continue
        push({ id, name: str(raw.name, `${kind}${id}`), type: kind })
      }
    }
  }
  result.sort((a, b) => a.id - b.id || a.type.localeCompare(b.type) || a.name.localeCompare(b.name))
  return result
}

/** /pictures 列表：对象（按 id 索引）或数组 */
export function normalizePictures(data: unknown): EvePictureInfo[] {
  const list = collection(data).map((raw) => {
    const id = num(raw.id)
    return {
      id,
      name: str(raw.name, `拓扑图 ${id}`),
      type: str(raw.type, 'image/png'),
      width: num(raw.width),
      height: num(raw.height)
    } satisfies EvePictureInfo
  })
  return list.filter((item) => item.id > 0).sort((a, b) => a.id - b.id)
}

export function normalizePictureDetail(data: unknown): EvePictureDetail {
  const raw = asRecord(data) ?? {}
  const id = num(raw.id)
  return {
    id,
    name: str(raw.name, `拓扑图 ${id}`),
    type: str(raw.type, 'image/png'),
    width: num(raw.width),
    height: num(raw.height),
    map: str(raw.map)
  }
}

export function normalizeLabMeta(data: unknown, fallbackName = '未命名实验'): EveLabMeta {
  const raw = asRecord(data) ?? {}
  return {
    ...raw,
    name: str(raw.name, fallbackName),
    filename: str(raw.filename),
    author: str(raw.author),
    description: str(raw.description),
    version: str(raw.version, '1'),
    body: str(raw.body),
    linkwidth: raw.linkwidth === undefined ? undefined : (raw.linkwidth as string | number)
  }
}

/**
 * EVE 节点的启动配置键：'0'（无启动配置）与 '1'（默认配置）在桌面端统一归并为
 * '1' = 默认（Default），与 EVE-NG Lab Exam 一致；其余为实验已有的启动配置（configset）id。
 * 不同版本 / 页面可能返回 ''、'unconfigured'、'saved' 等别名，统一归一。
 */
export function configKeyOf(raw: unknown): string {
  const value = String(raw ?? '').trim()
  if (!value || value === '0' || value === '1' || /^(?:unconfigured|saved|default)$/i.test(value)) {
    return '1'
  }
  return value
}
