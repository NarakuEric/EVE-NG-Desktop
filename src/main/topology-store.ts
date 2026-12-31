import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { ApiResult, LocalTopologyPicture } from '@shared/types'

/** 存盘记录在对外字段之外还保存实际文件名（相对 files 目录） */
interface StoredTopologyPicture extends LocalTopologyPicture {
  file: string
}

type TopologyIndex = Record<string, StoredTopologyPicture[]>

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.avif']

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif'
}

export interface ImportedEvePicture {
  name: string
  width: number
  height: number
  map: string
  /** data:image/...;base64,.... */
  dataUrl: string
}

function rootDir(): string {
  return join(app.getPath('userData'), 'logical-topology')
}

function filesDir(): string {
  return join(rootDir(), 'files')
}

function indexFile(): string {
  return join(rootDir(), 'index.json')
}

function loadIndex(): TopologyIndex {
  try {
    if (!existsSync(indexFile())) return {}
    const parsed = JSON.parse(readFileSync(indexFile(), 'utf8')) as TopologyIndex
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const clean: TopologyIndex = {}
    for (const [lab, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue
      const entries: StoredTopologyPicture[] = []
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        if (typeof item.id !== 'string' || typeof item.file !== 'string') continue
        if (basename(item.file) !== item.file) continue
        if (!existsSync(join(filesDir(), item.file))) continue
        entries.push({
          id: item.id,
          name: typeof item.name === 'string' && item.name ? item.name : '拓扑图',
          width: Number(item.width) || 0,
          height: Number(item.height) || 0,
          source: item.source === 'eve' ? 'eve' : 'local',
          map: typeof item.map === 'string' ? item.map : '',
          addedAt: Number(item.addedAt) || Date.now(),
          file: item.file
        })
      }
      clean[lab] = entries
    }
    return clean
  } catch {
    return {}
  }
}

function saveIndex(index: TopologyIndex): void {
  mkdirSync(rootDir(), { recursive: true })
  // 先写临时文件再替换，避免写入过程中崩溃导致索引损坏
  const target = indexFile()
  const tmp = `${target}.tmp`
  writeFileSync(tmp, JSON.stringify(index, null, 2), 'utf8')
  renameSync(tmp, target)
}

function toPublic(entry: StoredTopologyPicture): LocalTopologyPicture {
  return {
    id: entry.id,
    name: entry.name,
    width: entry.width,
    height: entry.height,
    source: entry.source,
    map: entry.map,
    addedAt: entry.addedAt
  }
}

function listStored(labPath: string): StoredTopologyPicture[] {
  return loadIndex()[labPath] ?? []
}

export function listTopologyPictures(labPath: string): LocalTopologyPicture[] {
  return listStored(labPath).map(toPublic)
}

function removeFiles(entries: StoredTopologyPicture[]): void {
  for (const entry of entries) {
    try {
      unlinkSync(join(filesDir(), entry.file))
    } catch {
      /* 文件可能已被手动清理 */
    }
  }
}

/** 把本机选择的图片复制进应用数据目录，按实验归档 */
export function importLocalTopologyPictures(
  labPath: string,
  sourceFiles: string[]
): ApiResult<LocalTopologyPicture[]> {
  if (!labPath) return { ok: false, error: { kind: 'fail', message: '缺少实验路径' } }
  const accepted = sourceFiles.filter((file) => IMAGE_EXTENSIONS.includes(extname(file).toLowerCase()))
  if (!accepted.length) {
    return { ok: false, error: { kind: 'fail', message: '没有可导入的图片文件（支持 png / jpg / webp / gif / bmp / svg / avif）' } }
  }
  mkdirSync(filesDir(), { recursive: true })
  const index = loadIndex()
  const entries = index[labPath] ? [...index[labPath]] : []
  let added = 0
  for (const file of accepted) {
    try {
      if (!existsSync(file)) continue
      const ext = extname(file).toLowerCase()
      const id = randomUUID()
      const storedName = `${id}${ext}`
      copyFileSync(file, join(filesDir(), storedName))
      entries.push({
        id,
        name: basename(file, extname(file)) || '拓扑图',
        width: 0,
        height: 0,
        source: 'local',
        map: '',
        addedAt: Date.now(),
        file: storedName
      })
      added += 1
    } catch {
      /* 单张失败不影响其它图片 */
    }
  }
  if (!added) {
    return { ok: false, error: { kind: 'fail', message: '图片复制失败，请检查文件是否可读' } }
  }
  index[labPath] = entries
  saveIndex(index)
  return { ok: true, data: entries.map(toPublic) }
}

/** 从 EVE 一次性导入实验的逻辑拓扑图（含热点映射），之后直接从本地读取 */
export function importEveTopologyPictures(
  labPath: string,
  items: ImportedEvePicture[]
): ApiResult<LocalTopologyPicture[]> {
  if (!labPath) return { ok: false, error: { kind: 'fail', message: '缺少实验路径' } }
  if (!items.length) {
    return { ok: false, error: { kind: 'fail', message: 'EVE 实验中没有可导入的逻辑拓扑图' } }
  }
  mkdirSync(filesDir(), { recursive: true })
  const index = loadIndex()
  const existing = index[labPath] ?? []
  // 重新导入时替换旧的 EVE 来源图片，保留本机导入的图片
  const kept = existing.filter((entry) => entry.source !== 'eve')
  removeFiles(existing.filter((entry) => entry.source === 'eve'))
  const entries = [...kept]
  for (const item of items) {
    const match = /^data:([^;]+);base64,(.*)$/s.exec(item.dataUrl)
    if (!match) continue
    const mime = match[1].toLowerCase()
    const ext =
      Object.keys(MIME_BY_EXT).find((key) => MIME_BY_EXT[key] === mime) ??
      (mime.includes('svg') ? '.svg' : mime.includes('jpeg') ? '.jpg' : '.png')
    try {
      const id = randomUUID()
      const storedName = `${id}${ext}`
      writeFileSync(join(filesDir(), storedName), Buffer.from(match[2], 'base64'))
      entries.push({
        id,
        name: item.name || '逻辑拓扑图',
        width: Math.round(Number(item.width) || 0),
        height: Math.round(Number(item.height) || 0),
        source: 'eve',
        map: item.map || '',
        addedAt: Date.now(),
        file: storedName
      })
    } catch {
      /* 单张写入失败不影响整体 */
    }
  }
  if (entries.length === kept.length) {
    return { ok: false, error: { kind: 'fail', message: 'EVE 逻辑拓扑图写入本地失败' } }
  }
  index[labPath] = entries
  saveIndex(index)
  return { ok: true, data: entries.map(toPublic) }
}

export function readTopologyPictureData(labPath: string, id: string): ApiResult<string> {
  const entry = listStored(labPath).find((item) => item.id === id)
  if (!entry) return { ok: false, error: { kind: 'fail', message: '逻辑拓扑图不存在或已被移除' } }
  const file = join(filesDir(), entry.file)
  try {
    const ext = extname(entry.file).toLowerCase()
    const mime = MIME_BY_EXT[ext] ?? 'image/png'
    const buffer = readFileSync(file)
    return { ok: true, data: `data:${mime};base64,${buffer.toString('base64')}` }
  } catch {
    return { ok: false, error: { kind: 'fail', message: '读取逻辑拓扑图失败，文件可能已被删除' } }
  }
}

export function removeTopologyPicture(labPath: string, id: string): ApiResult<LocalTopologyPicture[]> {
  const index = loadIndex()
  const entries = index[labPath] ?? []
  const target = entries.find((item) => item.id === id)
  if (!target) return { ok: true, data: entries.map(toPublic) }
  removeFiles([target])
  const remaining = entries.filter((item) => item.id !== id)
  if (remaining.length) index[labPath] = remaining
  else delete index[labPath]
  saveIndex(index)
  return { ok: true, data: remaining.map(toPublic) }
}
