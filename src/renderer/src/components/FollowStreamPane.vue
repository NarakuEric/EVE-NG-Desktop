<script setup lang="ts">
import { computed, ref } from 'vue'
import { Close, CopyDocument, Refresh } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import type { FollowChunk, FollowDirection, FollowStreamData } from '@shared/follow'

const props = defineProps<{
  stream: FollowStreamData | null
  selectedN?: number | null
}>()

const emit = defineEmits<{
  (e: 'select', n: number): void
  (e: 'close'): void
  (e: 'refresh'): void
}>()

const mode = ref<'ascii' | 'hex'>('ascii')
const MAX_RENDER = 128 * 1024
const RENDER_CHUNK = 64 * 1024

function hexBytes(hex: string): Uint8Array {
  const clean = hex || ''
  const out = new Uint8Array(Math.floor(clean.length / 2))
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

function bytesToText(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]
    if (b === 10) out += '\n'
    else if (b === 13) {
      if (bytes[i + 1] !== 10) out += '.'
    } else if (b === 9) out += '\t'
    else if (b >= 32 && b <= 126) out += String.fromCharCode(b)
    else out += '.'
  }
  return out
}

function chunkText(chunk: FollowChunk): string {
  return bytesToText(hexBytes(chunk.hex))
}

interface HexRow {
  offset: string
  bytes: string
  ascii: string
}

function chunkHexRows(chunk: FollowChunk): HexRow[] {
  const bytes = hexBytes(chunk.hex)
  const rows: HexRow[] = []
  for (let base = 0; base < bytes.length; base += 16) {
    let hex = ''
    let ascii = ''
    for (let j = 0; j < 16; j += 1) {
      if (base + j < bytes.length) {
        const b = bytes[base + j]
        hex += `${b.toString(16).padStart(2, '0')}${j === 7 ? '  ' : ' '}`
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'
      } else {
        hex += '   '
      }
    }
    rows.push({
      offset: (chunk.offset + base).toString(16).padStart(8, '0'),
      bytes: hex,
      ascii
    })
  }
  return rows
}

interface VisibleChunk {
  key: string
  chunk: FollowChunk
  text: string
  rows: HexRow[]
  gap: boolean
}

interface VisibleDir {
  key: 'a2b' | 'b2a'
  title: string
  sub: string
  chunks: VisibleChunk[]
  bytes: number
  truncated: boolean
  emptyText: string
}

function buildVisible(key: 'a2b' | 'b2a', dir: FollowDirection, title: string, sub: string, emptyText: string): VisibleDir {
  const out: VisibleChunk[] = []
  let budget = MAX_RENDER
  let truncated = dir.truncated
  let index = 0
  for (const chunk of dir.chunks) {
    index += 1
    if (chunk.gap) {
      out.push({ key: `${key}-${index}`, chunk, text: '', rows: [], gap: true })
      continue
    }
    if (budget <= 0) {
      truncated = true
      break
    }
    if (chunk.bytes > budget) {
      // 对超长块按预算裁剪显示（完整内容在 pcap 中）
      const bytes = hexBytes(chunk.hex).subarray(0, budget)
      let hex = ''
      for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, '0')
      const clipped: FollowChunk = { ...chunk, hex, bytes: bytes.length }
      const text = mode.value === 'ascii' ? chunkText(clipped) : ''
      const rows = mode.value === 'hex' ? chunkHexRows(clipped) : []
      out.push({ key: `${key}-${index}`, chunk: clipped, text, rows, gap: false })
      budget = 0
      truncated = true
      break
    }
    budget -= chunk.bytes
    out.push({
      key: `${key}-${index}`,
      chunk,
      text: mode.value === 'ascii' ? chunkText(chunk) : '',
      rows: mode.value === 'hex' ? chunkHexRows(chunk) : [],
      gap: false
    })
  }
  return { key, title, sub, chunks: out, bytes: dir.bytes, truncated, emptyText }
}

const dirs = computed<VisibleDir[]>(() => {
  const s = props.stream
  if (!s) return []
  const a = s.client
  const b = s.server
  return [
    buildVisible('a2b', s.a2b, 'A → B', `${a.ip}:${a.port} → ${b.ip}:${b.port}`, '该方向没有应用层载荷'),
    buildVisible('b2a', s.b2a, 'B → A', `${b.ip}:${b.port} → ${a.ip}:${a.port}`, '该方向没有应用层载荷')
  ]
})

const title = computed(() => {
  const s = props.stream
  if (!s) return '追踪流'
  return `追踪 ${s.transport} 流 · ${s.client.ip}:${s.client.port} ↔ ${s.server.ip}:${s.server.port}`
})

const note = computed(() => {
  const s = props.stream
  if (!s) return ''
  const parts: string[] = []
  parts.push(s.transport === 'TCP' ? 'TCP 已按序号重组（去除重传、处理乱序，空洞以「缺少 N 字节」标记）' : 'UDP 按捕获顺序拼接')
  parts.push('仅重组当前已捕获的报文（列表最多保留最近 5000 条）；完整流请导出 pcap')
  parts.push(s.truncated ? `每个方向最多保留 ${Math.round(s.maxBytesPerDir / 1024)} KB，已截断` : `每方向上限 ${Math.round(s.maxBytesPerDir / 1024)} KB`)
  parts.push('点击片段可在上方列表定位对应数据包')
  return parts.join(' · ')
})

function hexToPlain(hex: string): string {
  return bytesToText(hexBytes(hex))
}

function copyStream(): void {
  const s = props.stream
  if (!s) return
  const dump = (label: string, dir: FollowDirection): string => {
    const body = dir.chunks
      .map((c) => (c.gap ? `\n[... 缺少 ${c.gap} 字节 ...]\n` : hexToPlain(c.hex)))
      .join('')
    return `=== ${label} ===\n${body}\n`
  }
  const text =
    dump(`A → B (${s.client.ip}:${s.client.port} → ${s.server.ip}:${s.server.port})`, s.a2b) +
    dump(`B → A (${s.server.ip}:${s.server.port} → ${s.client.ip}:${s.client.port})`, s.b2a)
  void navigator.clipboard
    .writeText(text)
    .then(() => ElMessage.success('已复制流内容（文本）'))
    .catch(() => ElMessage.error('复制失败'))
}

function selectChunk(n: number): void {
  emit('select', n)
}
</script>

<template>
  <div class="fsp">
    <div class="fsp-head">
      <div class="fsp-title">
        <b>{{ title }}</b>
        <span v-if="selectedN" class="fsp-sub">来自 #{{ selectedN }}</span>
      </div>
      <div class="fsp-actions">
        <el-radio-group v-model="mode" size="small" class="fsp-mode">
          <el-radio-button value="ascii">ASCII 文本</el-radio-button>
          <el-radio-button value="hex">十六进制</el-radio-button>
        </el-radio-group>
        <el-button class="fsp-btn" size="small" :icon="Refresh" title="按当前已捕获报文重新重组" @click="emit('refresh')">
          刷新
        </el-button>
        <el-button class="fsp-btn" size="small" :icon="CopyDocument" title="复制两个方向的文本内容" @click="copyStream">
          复制
        </el-button>
        <el-button class="fsp-btn" size="small" :icon="Close" title="关闭追踪流，返回协议树" @click="emit('close')">
          关闭
        </el-button>
      </div>
    </div>
    <div class="fsp-note">{{ note }}</div>
    <div v-if="!stream" class="fsp-empty">请选择一个 TCP 或 UDP 数据包后点击「追踪流」</div>
    <div v-else class="fsp-cols">
      <div v-for="dir in dirs" :key="dir.key" class="fsp-col" :class="dir.key">
        <div class="fsp-col-head">
          <b>{{ dir.title }}</b>
          <span class="mono ellipsis" :title="dir.sub">{{ dir.sub }}</span>
          <span class="fsp-bytes">{{ dir.bytes }} 字节</span>
        </div>
        <div class="fsp-body">
          <div v-if="!dir.chunks.length" class="fsp-col-empty">{{ dir.emptyText }}</div>
          <template v-else>
            <template v-for="item in dir.chunks" :key="item.key">
              <div v-if="item.gap" class="fsp-gap">⋯ 缺少 {{ item.chunk.gap }} 字节（未捕获或空洞）⋯</div>
              <div
                v-else-if="mode === 'ascii'"
                class="fsp-chunk"
                :class="{ active: item.chunk.n === selectedN }"
                :title="`#${item.chunk.n} · 偏移 0x${item.chunk.offset.toString(16)} · ${item.chunk.bytes} 字节（点击定位报文）`"
                @click="selectChunk(item.chunk.n)"
              >
                <i class="fsp-pn">#{{ item.chunk.n }}</i>{{ item.text }}
              </div>
              <div v-else class="fsp-hexchunk" :class="{ active: item.chunk.n === selectedN }" @click="selectChunk(item.chunk.n)">
                <div class="fsp-hexmeta">
                  #{{ item.chunk.n }} · 流偏移 0x{{ item.chunk.offset.toString(16) }} · {{ item.chunk.bytes }} 字节
                </div>
                <div v-for="row in item.rows" :key="row.offset" class="fsp-hexrow">
                  <span class="off">{{ row.offset }}</span>
                  <span class="bytes">{{ row.bytes }}</span>
                  <span class="asc">{{ row.ascii }}</span>
                </div>
              </div>
            </template>
            <div v-if="dir.truncated" class="fsp-more">内容较大，仅显示前 128 KB（导出 pcap 可查看完整流）</div>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.fsp {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--panel-2);
}

.fsp-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--line-soft);
}

.fsp-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;

  b {
    font-size: 12.5px;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.fsp-sub {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
  font-family: var(--font-mono);
}

.fsp-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.fsp-mode {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: var(--panel-3);
  border: 1px solid var(--line-soft);

  :deep(.el-radio-button__inner) {
    height: 22px;
    display: inline-flex;
    align-items: center;
    padding: 0 8px !important;
    border: 0 !important;
    border-radius: 6px !important;
    background: transparent !important;
    color: var(--text-2) !important;
    font-size: 11px !important;
    box-shadow: none !important;
  }

  :deep(.el-radio-button.is-active .el-radio-button__inner) {
    background: var(--panel) !important;
    color: var(--primary-deep) !important;
    font-weight: 600 !important;
    box-shadow: var(--shadow-sm) !important;
  }
}

.fsp-btn {
  height: 26px !important;
  margin: 0 !important;
  padding: 0 8px !important;
  border-radius: 8px !important;
  border: 1px solid var(--line) !important;
  background: var(--panel) !important;
  color: var(--text-2) !important;
  font-size: 11.5px !important;
  font-weight: 500 !important;

  .el-icon {
    font-size: 13px;
  }

  &:hover {
    color: var(--primary) !important;
    border-color: var(--primary-border) !important;
    background: var(--primary-soft) !important;
  }
}

.fsp-note {
  flex: none;
  padding: 5px 10px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
  background: var(--panel);
  border-bottom: 1px solid var(--line-soft);
}

.fsp-empty {
  flex: 1;
  display: grid;
  place-items: center;
  color: var(--text-3);
  font-size: 12.5px;
}

.fsp-cols {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}

.fsp-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--line-soft);

  &:last-child {
    border-right: 0;
  }
}

.fsp-col-head {
  flex: none;
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 6px 10px;
  background: var(--panel);
  border-bottom: 1px solid var(--line-soft);

  b {
    flex: none;
    font-size: 11.5px;
    color: var(--primary-deep);
    font-family: var(--font-mono);
  }

  .mono {
    min-width: 0;
    flex: 1;
    font-size: 10.5px;
    color: var(--text-3);
  }
}

.fsp-bytes {
  flex: none;
  font-size: 10.5px;
  font-family: var(--font-mono);
  color: var(--text-2);
}

.fsp-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px 10px 12px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-all;
}

.fsp-col-empty {
  color: var(--text-3);
  font-family: var(--font-sans);
  font-size: 12px;
  white-space: normal;
}

.fsp-chunk {
  cursor: pointer;
  border-radius: 3px;

  &:hover {
    background: var(--hover);
  }

  &.active {
    background: var(--primary-soft);
    box-shadow: inset 0 -1px 0 var(--primary);
  }
}

.fsp-pn {
  display: inline-block;
  margin-right: 4px;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--panel-3);
  color: var(--text-3);
  font-style: normal;
  font-size: 9.5px;
  vertical-align: 1px;
  user-select: none;
}

.fsp-gap {
  margin: 4px 0;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--warn-bg);
  border: 1px dashed var(--warn-line);
  color: var(--warn-text);
  font-family: var(--font-sans);
  font-size: 11px;
}

.fsp-hexchunk {
  margin-bottom: 6px;
  padding: 4px 6px;
  border-radius: 6px;
  border: 1px solid transparent;
  cursor: pointer;
  white-space: pre;

  &:hover {
    background: var(--hover);
  }

  &.active {
    background: var(--primary-soft);
    border-color: var(--primary-border);
  }
}

.fsp-hexmeta {
  font-family: var(--font-sans);
  font-size: 10.5px;
  color: var(--text-3);
  margin-bottom: 2px;
}

.fsp-hexrow {
  display: grid;
  grid-template-columns: 70px minmax(0, 1fr) 118px;
  gap: 8px;
  font-size: 11px;
  line-height: 1.5;

  .off {
    color: var(--text-3);
  }

  .bytes {
    color: var(--text);
  }

  .asc {
    color: var(--text-2);
  }
}

.fsp-more {
  margin-top: 6px;
  font-family: var(--font-sans);
  font-size: 11px;
  color: var(--warn-text);
  white-space: normal;
}
</style>
