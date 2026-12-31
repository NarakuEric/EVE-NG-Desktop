<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Aim, CopyDocument, Right } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import type { ParsedPacket, PacketField } from '@shared/packet'

const props = defineProps<{
  packet: { n: number; len: number; parsed: ParsedPacket } | null
}>()

const emit = defineEmits<{
  (e: 'follow'): void
  (e: 'replay'): void
}>()

const collapsed = ref<Record<number, boolean>>({})
const hexSel = ref<{ offset: number; length: number } | null>(null)
const hexBody = ref<HTMLDivElement | null>(null)

watch(
  () => props.packet?.n ?? null,
  () => {
    collapsed.value = {}
    hexSel.value = null
  }
)

const followable = computed(() => {
  const t = props.packet?.parsed.transport
  return t === 'TCP' || t === 'UDP'
})

const followHint = computed(() => {
  if (!props.packet) return ''
  const t = props.packet.parsed.transport
  if (t === 'TCP' || t === 'UDP') return `追踪该报文所属的 ${t} 流（双向、重组）`
  return '只有 TCP / UDP 报文支持追踪流'
})

function toggleLayer(index: number): void {
  collapsed.value = { ...collapsed.value, [index]: !collapsed.value[index] }
}

function fieldSelectable(f: PacketField): boolean {
  return typeof f.offset === 'number' && typeof f.length === 'number' && f.length > 0 && f.offset >= 0
}

function fieldActive(f: PacketField): boolean {
  const sel = hexSel.value
  return !!sel && sel.offset === f.offset && sel.length === f.length
}

function selectField(f: PacketField): void {
  if (!fieldSelectable(f)) return
  const pkt = props.packet
  const max = pkt?.parsed.raw.length ?? 0
  if (!pkt || (f.offset ?? 0) >= max) return
  const length = Math.max(1, Math.min(f.length ?? 1, max - (f.offset ?? 0)))
  hexSel.value = { offset: f.offset ?? 0, length }
  void nextTick(() => {
    const el = hexBody.value?.querySelector('.hl')
    if (el && typeof (el as HTMLElement).scrollIntoView === 'function') {
      ;(el as HTMLElement).scrollIntoView({ block: 'nearest' })
    }
  })
}

interface HexCell {
  idx: number
  text: string
  hl: boolean
}

const hexRows = computed(() => {
  const pkt = props.packet
  if (!pkt) return []
  const raw = pkt.parsed.raw
  const sel = hexSel.value
  const rows: { offset: string; cells: HexCell[]; ascii: { idx: number; ch: string; hl: boolean }[] }[] = []
  for (let base = 0; base < raw.length; base += 16) {
    const cells: HexCell[] = []
    const ascii: { idx: number; ch: string; hl: boolean }[] = []
    for (let j = 0; j < 16; j += 1) {
      const idx = base + j
      if (idx < raw.length) {
        const b = raw[idx]
        const hl = !!sel && idx >= sel.offset && idx < sel.offset + sel.length
        cells.push({ idx, text: b.toString(16).padStart(2, '0'), hl })
        ascii.push({ idx, ch: b >= 32 && b <= 126 ? String.fromCharCode(b) : '.', hl })
      } else {
        cells.push({ idx: -1, text: '  ', hl: false })
      }
    }
    rows.push({ offset: base.toString(16).padStart(4, '0'), cells, ascii })
  }
  return rows
})

const selectedFieldText = computed(() => {
  const pkt = props.packet
  const sel = hexSel.value
  if (!pkt || !sel) return ''
  for (const l of pkt.parsed.layers) {
    for (const f of l.fields) {
      if (f.offset === sel.offset && f.length === sel.length) return `${f.label}：${f.value}`
    }
  }
  return `选中字节：偏移 0x${sel.offset.toString(16)}，长度 ${sel.length} 字节`
})

const truncatedPreview = computed(() => {
  const pkt = props.packet
  if (!pkt) return ''
  const rawLen = pkt.parsed.raw.length
  return rawLen < pkt.len ? `（已捕获 ${rawLen} / 线上 ${pkt.len} 字节）` : ''
})

function copyHex(): void {
  const pkt = props.packet
  if (!pkt) return
  void navigator.clipboard
    .writeText(pkt.parsed.hex)
    .then(() => ElMessage.success('已复制十六进制内容'))
    .catch(() => ElMessage.error('复制失败'))
}
</script>

<template>
  <div v-if="!packet" class="pdp-empty">点击上方的报文行，查看深层协议树与十六进制内容</div>
  <div v-else class="pdp">
    <div class="pdp-bar">
      <div class="pdp-bar-title">
        <b>#{{ packet.n }}</b>
        <span class="mono">{{ packet.parsed.protocol }}</span>
        <span class="ellipsis" :title="packet.parsed.info">{{ packet.parsed.info }}</span>
      </div>
      <div class="pdp-bar-actions">
        <el-button
          class="pdp-btn"
          size="small"
          :icon="Right"
          :disabled="!followable"
          :title="followHint"
          @click="emit('follow')"
        >
          追踪流
        </el-button>
        <el-button class="pdp-btn" size="small" :icon="Aim" title="把该报文原样重放到指定接口" @click="emit('replay')">
          重放
        </el-button>
        <el-button class="pdp-btn" size="small" :icon="CopyDocument" title="复制十六进制内容" @click="copyHex">
          复制 Hex
        </el-button>
      </div>
    </div>

    <div class="pdp-body">
      <div class="pdp-tree">
        <div v-for="(layer, li) in packet.parsed.layers" :key="li" class="pdp-layer">
          <el-button class="pdp-layer-head" @click="toggleLayer(li)">
            <span class="arrow" :class="{ open: !collapsed[li] }">▸</span>
            <b>{{ layer.name }}</b>
            <span class="ellipsis" :title="layer.summary">{{ layer.summary }}</span>
          </el-button>
          <div v-show="!collapsed[li]" class="pdp-fields">
            <template v-for="(f, fi) in layer.fields" :key="fi">
              <el-button
                class="pdp-field"
                :class="{ selectable: fieldSelectable(f), active: fieldActive(f) }"
                :disabled="!fieldSelectable(f)"
                @click="selectField(f)"
              >
                <span class="k">{{ f.label }}</span>
                <span class="v mono">{{ f.value }}</span>
              </el-button>
            </template>
          </div>
        </div>
      </div>

      <div class="pdp-hex-wrap">
        <div class="pdp-hex-head">
          <span class="ellipsis" :title="selectedFieldText">
            {{ selectedFieldText || `点击左侧字段高亮对应字节${truncatedPreview}` }}
          </span>
          <span class="mono">偏移 · 十六进制 · ASCII</span>
        </div>
        <div ref="hexBody" class="pdp-hex">
          <div v-for="row in hexRows" :key="row.offset" class="pdp-hexrow">
            <span class="off">{{ row.offset }}</span>
            <span class="bytes">
              <template v-for="(cell, ci) in row.cells" :key="ci">
                <span class="b" :class="{ hl: cell.hl }">{{ cell.text }}</span>
                <span v-if="ci === 7" class="gap"> </span>
              </template>
            </span>
            <span class="asc">
              <span v-for="ch in row.ascii" :key="ch.idx" :class="{ hl: ch.hl }">{{ ch.ch }}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.pdp-empty {
  grid-column: 1 / -1;
  display: grid;
  place-items: center;
  color: var(--text-3);
  font-size: 12.5px;
}

.pdp {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.pdp-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 10px;
  background: var(--panel);
  border-bottom: 1px solid var(--line-soft);
}

.pdp-bar-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 11.5px;

  b {
    flex: none;
    color: var(--text);
    font-family: var(--font-mono);
  }

  .mono {
    flex: none;
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--primary-soft);
    color: var(--primary-deep);
    font-weight: 600;
  }

  .ellipsis {
    min-width: 0;
    color: var(--text-2);
  }
}

.pdp-bar-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
}

.pdp-btn {
  height: 25px !important;
  margin: 0 !important;
  padding: 0 8px !important;
  border-radius: 7px !important;
  border: 1px solid var(--line) !important;
  background: var(--panel-2) !important;
  color: var(--text-2) !important;
  font-size: 11.5px !important;
  font-weight: 500 !important;
  white-space: nowrap;

  .el-icon {
    font-size: 13px;
  }

  &:hover:not(:disabled) {
    color: var(--primary) !important;
    border-color: var(--primary-border) !important;
    background: var(--primary-soft) !important;
  }

  &:disabled {
    opacity: 0.5;
    cursor: default;
  }
}

.pdp-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
}

.pdp-tree {
  overflow: auto;
  padding: 6px 8px 10px;
  border-right: 1px solid var(--line-soft);
}

.pdp-layer {
  padding: 2px 0 4px;
  border-bottom: 1px dashed var(--line-soft);

  &:last-child {
    border-bottom: 0;
  }
}

.pdp-layer-head {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 5px;
  width: 100%;
  height: auto !important;
  margin: 0 !important;
  padding: 3px 2px !important;
  border: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: inherit !important;
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  font-weight: 400 !important;

  & > :deep(span) {
    display: contents;
  }

  .arrow {
    flex: none;
    font-size: 10px;
    color: var(--text-3);
    transition: transform 0.15s ease;

    &.open {
      transform: rotate(90deg);
    }
  }

  b {
    flex: none;
    font-size: 12px;
    color: var(--text);
  }

  span:last-child {
    min-width: 0;
    font-size: 11px;
    color: var(--text-3);
  }

  &:hover b {
    color: var(--primary-deep);
  }
}

.pdp-fields {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-top: 2px;
}

.pdp-field {
  display: grid;
  grid-template-columns: minmax(110px, 0.42fr) minmax(0, 1fr);
  gap: 8px;
  align-items: baseline;
  width: 100%;
  height: auto !important;
  margin: 0 !important;
  padding: 2px 6px 2px 14px !important;
  border: 0 !important;
  border-radius: 5px !important;
  background: transparent !important;
  color: inherit !important;
  text-align: left;
  font-family: inherit;
  font-size: 11.5px !important;
  font-weight: 400 !important;
  line-height: 1.5;
  cursor: default;

  & > :deep(span) {
    display: contents;
  }

  .k {
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .v {
    color: var(--text);
    word-break: break-all;
    text-align: left;
  }

  &.selectable {
    cursor: pointer;

    &:hover {
      background: var(--hover);
    }
  }

  &.active {
    background: var(--primary-soft);
    box-shadow: inset 2px 0 0 var(--primary);

    .k {
      color: var(--primary-deep);
    }
  }
}

.pdp-hex-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.pdp-hex-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px 5px;
  font-size: 11px;
  color: var(--text-3);

  .mono {
    flex: none;
    font-size: 10.5px;
  }
}

.pdp-hex {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 2px 10px 10px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text);
  user-select: text;
}

.pdp-hexrow {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 132px;
  gap: 10px;
  white-space: pre;

  .off {
    color: var(--text-3);
  }

  .bytes .b {
    border-radius: 2px;
  }

  .bytes .gap {
    display: inline-block;
    width: 4px;
  }

  .asc {
    color: var(--text-2);
  }

  .hl {
    background: var(--primary);
    color: #fff;
    border-radius: 2px;
  }
}
</style>
