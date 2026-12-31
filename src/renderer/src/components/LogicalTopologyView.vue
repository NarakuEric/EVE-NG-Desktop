<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Download, FullScreen, Picture, Refresh, Upload, ZoomIn, ZoomOut } from '@element-plus/icons-vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useConsoleStore } from '@/stores/consoles'
import { errorMessage, unwrap } from '@/api'
import { parsePictureAreas, type PictureArea } from '@shared/picture-map'
import type { LocalTopologyPicture } from '@shared/types'

const workspace = useWorkspaceStore()
const consoles = useConsoleStore()

const pictures = ref<LocalTopologyPicture[]>([])
const listLoading = ref(true)
const listError = ref('')
const importingLocal = ref(false)
const importingEve = ref(false)
const removing = ref(false)
const activeId = ref<string | null>(null)
const imageUrl = ref('')
const imageLoading = ref(false)
const viewError = ref('')
const naturalW = ref(0)
const naturalH = ref(0)

const stage = ref<HTMLDivElement | null>(null)
const stageW = ref(0)
const stageH = ref(0)
const zoom = ref(1)
const pan = ref({ x: 0, y: 0 })
const panningActive = ref(false)

let resizeObserver: ResizeObserver | null = null
let panning: { sx: number; sy: number; px: number; py: number } | null = null
let selectSeq = 0
const imageCache = new Map<string, string>()

const activePicture = computed(
  () => pictures.value.find((item) => item.id === activeId.value) ?? null
)
const imgW = computed(() => activePicture.value?.width || naturalW.value || 0)
const imgH = computed(() => activePicture.value?.height || naturalH.value || 0)
const areas = computed<PictureArea[]>(() => {
  const map = activePicture.value?.map ?? ''
  return map ? parsePictureAreas(map) : []
})
const boundCount = computed(() => areas.value.filter((area) => area.nodeId !== null).length)
const busyImport = computed(() => importingLocal.value || importingEve.value)

const fitScale = computed(() => {
  if (!imgW.value || !imgH.value || !stageW.value || !stageH.value) return 1
  const pad = 32
  return Math.min((stageW.value - pad) / imgW.value, (stageH.value - pad) / imgH.value, 1)
})
const baseW = computed(() => Math.max(1, Math.round(imgW.value * fitScale.value)))
const baseH = computed(() => Math.max(1, Math.round(imgH.value * fitScale.value)))
const zoomPercent = computed(() => Math.round(zoom.value * 100))
const transformStyle = computed(() => ({
  transform: `translate(calc(-50% + ${pan.value.x}px), calc(-50% + ${pan.value.y}px)) scale(${zoom.value})`
}))

function cacheKey(labPath: string, id: string): string {
  return `${labPath}|${id}`
}

function resetView(): void {
  zoom.value = 1
  pan.value = { x: 0, y: 0 }
}

function setZoom(next: number, cx = 0, cy = 0): void {
  const z = Math.max(0.2, Math.min(8, next))
  const ratio = z / zoom.value
  pan.value = { x: cx - (cx - pan.value.x) * ratio, y: cy - (cy - pan.value.y) * ratio }
  zoom.value = z
}

function zoomBy(factor: number, cx = 0, cy = 0): void {
  setZoom(zoom.value * factor, cx, cy)
}

function onWheel(event: WheelEvent): void {
  if (!imageUrl.value) return
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return
  const cx = event.clientX - rect.left - rect.width / 2
  const cy = event.clientY - rect.top - rect.height / 2
  zoomBy(event.deltaY < 0 ? 1.12 : 0.89, cx, cy)
}

function onPointerMove(event: PointerEvent): void {
  if (!panning) return
  pan.value = {
    x: panning.px + (event.clientX - panning.sx),
    y: panning.py + (event.clientY - panning.sy)
  }
}

function onPointerUp(): void {
  panning = null
  panningActive.value = false
  window.removeEventListener('pointermove', onPointerMove)
}

function onStagePointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  const target = event.target as Element | null
  if (target?.closest('.lt-hotspot')) return
  if (!imageUrl.value) return
  panning = { sx: event.clientX, sy: event.clientY, px: pan.value.x, py: pan.value.y }
  panningActive.value = true
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp, { once: true })
  event.preventDefault()
}

function onImageLoaded(event: Event): void {
  const img = event.target as HTMLImageElement
  naturalW.value = img.naturalWidth
  naturalH.value = img.naturalHeight
}

function nodeFor(area: PictureArea) {
  if (area.nodeId === null) return null
  return workspace.snapshot?.nodes.find((node) => node.id === area.nodeId) ?? null
}

function hotspotTitle(area: PictureArea): string {
  const node = nodeFor(area)
  if (!node) return area.nodeId === null ? '未关联节点' : `节点 #${area.nodeId}（不在当前实验）`
  return `${node.name} · 单击打开控制台${node.status === 2 ? '' : '（节点未运行）'}`
}

function polyPoints(area: PictureArea): string {
  const pairs: string[] = []
  for (let i = 0; i + 1 < area.coords.length; i += 2) {
    pairs.push(`${area.coords[i]},${area.coords[i + 1]}`)
  }
  return pairs.join(' ')
}

async function onHotspot(area: PictureArea): Promise<void> {
  if (area.nodeId === null) return
  const node = nodeFor(area)
  if (!node) {
    ElMessage.warning(`热点对应的节点 #${area.nodeId} 不在当前实验中`)
    return
  }
  workspace.selectNode(node.id)
  if (node.status !== 2) {
    ElMessage.info(`${node.name} 尚未运行，已在右侧选中该节点，可先启动节点`)
    return
  }
  if (node.console !== 'telnet') {
    ElMessage.warning(
      `${node.name} 使用 ${String(node.console || '').toUpperCase()} 控制台，请使用外部客户端连接`
    )
    return
  }
  try {
    await consoles.open({
      id: node.id,
      name: node.name,
      url: node.url || '',
      path: workspace.labPath
    })
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

async function selectPicture(id: string): Promise<void> {
  const path = workspace.labPath
  if (!path) return
  const seq = ++selectSeq
  activeId.value = id
  viewError.value = ''
  naturalW.value = 0
  naturalH.value = 0
  resetView()
  const cached = imageCache.get(cacheKey(path, id)) ?? ''
  imageUrl.value = cached
  if (cached) {
    imageLoading.value = false
    return
  }
  imageLoading.value = true
  try {
    const res = await window.eve.topology.data(path, id)
    if (seq !== selectSeq) return
    if (!res.ok) {
      viewError.value = res.error.message
      return
    }
    imageCache.set(cacheKey(path, id), res.data)
    imageUrl.value = res.data
  } catch (err) {
    if (seq === selectSeq) viewError.value = errorMessage(err)
  } finally {
    if (seq === selectSeq) imageLoading.value = false
  }
}

async function applyList(list: LocalTopologyPicture[], preferId?: string | null): Promise<void> {
  pictures.value = list
  const current = activeId.value
  const nextId =
    (preferId && list.some((item) => item.id === preferId) && preferId) ||
    (current && list.some((item) => item.id === current) && current) ||
    list[0]?.id ||
    null
  if (nextId) await selectPicture(nextId)
  else {
    selectSeq += 1
    activeId.value = null
    imageUrl.value = ''
    imageLoading.value = false
    viewError.value = ''
    resetView()
  }
}

async function loadList(preferId?: string | null): Promise<void> {
  const path = workspace.labPath
  if (!path) return
  listLoading.value = true
  listError.value = ''
  try {
    const list = await unwrap(window.eve.topology.list(path))
    if (workspace.labPath !== path) return
    if (list.length !== pictures.value.length) {
      // 列表变化时清理已移除图片的缓存
      const ids = new Set(list.map((item) => item.id))
      for (const key of [...imageCache.keys()]) {
        if (key.startsWith(`${path}|`) && !ids.has(key.slice(path.length + 1))) imageCache.delete(key)
      }
    }
    await applyList(list, preferId)
  } catch (err) {
    if (workspace.labPath === path) listError.value = errorMessage(err)
  } finally {
    if (workspace.labPath === path) listLoading.value = false
  }
}

async function importLocal(): Promise<void> {
  const path = workspace.labPath
  if (!path || busyImport.value) return
  importingLocal.value = true
  const before = new Set(pictures.value.map((item) => item.id))
  try {
    const list = await unwrap(window.eve.topology.importLocal(path))
    if (workspace.labPath !== path) return
    const firstNew = list.find((item) => !before.has(item.id))?.id ?? null
    await applyList(list, firstNew)
    const added = list.length - before.size
    if (added > 0) ElMessage.success(`已导入 ${added} 张本地逻辑拓扑图（保存在本机）`)
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    importingLocal.value = false
  }
}

async function importFromEve(): Promise<void> {
  const path = workspace.labPath
  if (!path || busyImport.value) return
  const hasEve = pictures.value.some((item) => item.source === 'eve')
  if (hasEve) {
    try {
      await ElMessageBox.confirm(
        '本次会重新拉取 EVE 中的逻辑拓扑图并替换已缓存的 EVE 来源图片（本机导入的图片不受影响）。',
        '从 EVE 重新导入',
        { confirmButtonText: '重新导入', cancelButtonText: '取消', type: 'warning' }
      )
    } catch {
      return
    }
  }
  importingEve.value = true
  const before = new Set(pictures.value.map((item) => item.id))
  try {
    const list = await unwrap(window.eve.topology.importEve(path))
    if (workspace.labPath !== path) return
    // EVE 重新导入会替换旧 EVE 图片，选中新导入的第一张
    const firstEve = list.find((item) => item.source === 'eve' && !before.has(item.id))?.id
      ?? list.find((item) => item.source === 'eve')?.id
      ?? null
    await applyList(list, firstEve)
    const count = list.filter((item) => item.source === 'eve').length
    ElMessage.success(`已从 EVE 导入 ${count} 张逻辑拓扑图并缓存到本机，之后打开秒开`)
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    importingEve.value = false
  }
}

async function removeActive(): Promise<void> {
  const path = workspace.labPath
  const current = activePicture.value
  if (!path || !current || removing.value) return
  try {
    await ElMessageBox.confirm(
      `将从本机移除逻辑拓扑图「${current.name}」，不影响 EVE 实验。`,
      '移除逻辑拓扑图',
      { confirmButtonText: '移除', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  removing.value = true
  try {
    const list = await unwrap(window.eve.topology.remove(path, current.id))
    if (workspace.labPath !== path) return
    imageCache.delete(cacheKey(path, current.id))
    const index = pictures.value.findIndex((item) => item.id === current.id)
    const fallback = list[Math.min(index, list.length - 1)]?.id ?? null
    await applyList(list, fallback)
    ElMessage.success('已从本机移除该逻辑拓扑图')
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    removing.value = false
  }
}

watch(
  () => workspace.labPath,
  () => {
    imageCache.clear()
    pictures.value = []
    activeId.value = null
    imageUrl.value = ''
    viewError.value = ''
    resetView()
    void loadList()
  }
)

onMounted(() => {
  void loadList()
  if (stage.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect) return
      stageW.value = rect.width
      stageH.value = rect.height
    })
    resizeObserver.observe(stage.value)
    const rect = stage.value.getBoundingClientRect()
    stageW.value = rect.width
    stageH.value = rect.height
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  selectSeq += 1
  window.removeEventListener('pointermove', onPointerMove)
})
</script>

<template>
  <div class="lt-view">
    <div class="lt-header">
      <div class="lt-heading">
        <span class="lt-name ellipsis" :title="activePicture?.name">{{ activePicture?.name || '逻辑拓扑' }}</span>
        <span v-if="activePicture?.source === 'eve'" class="lt-source">EVE 缓存</span>
        <span v-else-if="activePicture?.source === 'local'" class="lt-source local">本机图片</span>
        <span v-if="imgW && imgH" class="lt-dim mono">{{ imgW }}×{{ imgH }}</span>
        <span v-if="boundCount" class="lt-count">{{ boundCount }} 个节点热点</span>
      </div>
      <div class="lt-tools">
        <el-button class="lt-tool wide accent" title="从本机导入图片（可多选）" :disabled="busyImport" @click="importLocal">
          <el-icon :class="{ spinning: importingLocal }"><Upload /></el-icon>
          <span>导入图片</span>
        </el-button>
        <el-button
          class="lt-tool wide"
          title="从 EVE 一次性导入该实验的逻辑拓扑图并缓存到本机（首次较慢，之后秒开）"
          :disabled="busyImport"
          @click="importFromEve"
        >
          <el-icon :class="{ spinning: importingEve }"><Download /></el-icon>
          <span>从 EVE 导入</span>
        </el-button>
        <span class="lt-divider" aria-hidden="true"></span>
        <el-button class="lt-tool" title="缩小" :disabled="!imageUrl" :icon="ZoomOut" @click="zoomBy(0.85)" />
        <span class="lt-zoom mono" title="当前缩放">{{ zoomPercent }}%</span>
        <el-button class="lt-tool" title="放大" :disabled="!imageUrl" :icon="ZoomIn" @click="zoomBy(1.18)" />
        <el-button class="lt-tool" title="适应窗口" :disabled="!imageUrl" :icon="FullScreen" @click="resetView" />
        <el-button class="lt-tool" title="刷新本地列表" :disabled="busyImport" @click="loadList()">
          <el-icon :class="{ spinning: listLoading }"><Refresh /></el-icon>
        </el-button>
        <span class="lt-divider" aria-hidden="true"></span>
        <el-button
          class="lt-tool danger"
          title="从本机移除当前图片"
          :disabled="!activePicture || busyImport || removing"
          :icon="Delete"
          @click="removeActive"
        />
      </div>
    </div>

    <div v-if="pictures.length" class="lt-tabs" role="tablist" aria-label="逻辑拓扑图片切换">
      <el-button
        v-for="(pic, index) in pictures"
        :key="pic.id"
        class="lt-tab"
        :class="{ active: pic.id === activeId }"
        role="tab"
        :aria-selected="pic.id === activeId"
        :title="`${pic.name}${pic.source === 'eve' ? '（EVE 缓存）' : '（本机图片）'}`"
        @click="selectPicture(pic.id)"
      >
        <span class="lt-tab-no mono">{{ String(index + 1).padStart(2, '0') }}</span>
        <span class="lt-tab-name ellipsis">{{ pic.name }}</span>
        <span class="lt-tab-tag" :class="pic.source">{{ pic.source === 'eve' ? 'EVE' : '本地' }}</span>
      </el-button>
    </div>

    <div
      ref="stage"
      class="lt-stage"
      :class="{ clickable: !!imageUrl, panning: panningActive }"
      @wheel.prevent="onWheel"
      @pointerdown="onStagePointerDown"
    >
      <div v-if="listLoading" class="lt-overlay">
        <span class="lt-spinner" aria-hidden="true"></span>
        <p>正在读取本地逻辑拓扑…</p>
      </div>

      <div v-else-if="listError" class="lt-overlay error">
        <p class="selectable">{{ listError }}</p>
        <el-button size="small" @click="loadList()">重试</el-button>
      </div>

      <div v-else-if="!pictures.length" class="lt-empty">
        <span class="lt-empty-icon" aria-hidden="true">
          <el-icon><Picture /></el-icon>
        </span>
        <h3>还没有逻辑拓扑图</h3>
        <p>
          从本机导入图片（可一次选多张，支持 png / jpg / webp / svg 等），按实验保存在本机；
          也可以把 EVE 实验里已保存的逻辑拓扑图一次性导入缓存（首次较慢，之后直接读本地）。
        </p>
        <div class="lt-empty-actions">
          <el-button type="primary" :icon="Upload" :loading="importingLocal" :disabled="busyImport" @click="importLocal">
            导入本地图片
          </el-button>
          <el-button :icon="Download" :loading="importingEve" :disabled="busyImport" @click="importFromEve">
            从 EVE 导入
          </el-button>
        </div>
      </div>

      <template v-else>
        <div v-show="imageUrl" class="lt-transform" :style="transformStyle">
          <div class="lt-canvas" :style="{ width: `${baseW}px`, height: `${baseH}px` }">
            <img
              class="lt-image"
              :src="imageUrl"
              alt="逻辑拓扑图"
              draggable="false"
              @load="onImageLoaded"
            />
            <svg
              v-if="imageUrl && imgW && imgH && areas.length"
              class="lt-hotspots"
              :viewBox="`0 0 ${imgW} ${imgH}`"
              preserveAspectRatio="none"
              aria-label="节点热点"
            >
              <template v-for="(area, index) in areas" :key="`${area.shape}-${index}`">
                <circle
                  v-if="area.shape === 'circle'"
                  class="lt-hotspot"
                  :class="{ selected: area.nodeId !== null && area.nodeId === workspace.selectedNodeId, missing: !nodeFor(area) }"
                  :cx="area.coords[0]"
                  :cy="area.coords[1]"
                  :r="area.coords[2]"
                  @click.stop="onHotspot(area)"
                >
                  <title>{{ hotspotTitle(area) }}</title>
                </circle>
                <rect
                  v-else-if="area.shape === 'rect'"
                  class="lt-hotspot"
                  :class="{ selected: area.nodeId !== null && area.nodeId === workspace.selectedNodeId, missing: !nodeFor(area) }"
                  :x="area.coords[0]"
                  :y="area.coords[1]"
                  :width="area.coords[2]"
                  :height="area.coords[3]"
                  @click.stop="onHotspot(area)"
                >
                  <title>{{ hotspotTitle(area) }}</title>
                </rect>
                <polygon
                  v-else
                  class="lt-hotspot"
                  :class="{ selected: area.nodeId !== null && area.nodeId === workspace.selectedNodeId, missing: !nodeFor(area) }"
                  :points="polyPoints(area)"
                  @click.stop="onHotspot(area)"
                >
                  <title>{{ hotspotTitle(area) }}</title>
                </polygon>
              </template>
            </svg>
          </div>
        </div>

        <div v-if="importingEve" class="lt-overlay">
          <span class="lt-spinner" aria-hidden="true"></span>
          <p>正在从 EVE 导入逻辑拓扑图…（首次较慢，导入后保存在本机，之后秒开）</p>
        </div>

        <div v-else-if="imageLoading || (!imageUrl && !viewError)" class="lt-overlay">
          <span class="lt-spinner" aria-hidden="true"></span>
          <p>正在读取本地图片…</p>
        </div>

        <div v-if="viewError" class="lt-overlay error">
          <p class="selectable">{{ viewError }}</p>
          <el-button v-if="activeId !== null" size="small" @click="selectPicture(activeId)">重试</el-button>
        </div>

        <div v-if="imageUrl && !importingEve" class="lt-hint">
          <template v-if="areas.length">
            滚轮缩放 · 拖动空白处平移 · 点击图中节点热点打开控制台（未运行节点会先在右侧选中）
          </template>
          <template v-else>
            滚轮缩放 · 拖动空白处平移 · 图片取自本机导入（可切换多张）
          </template>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped lang="scss">
.lt-view {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  padding: 12px 16px 14px;
  background:
    radial-gradient(600px 300px at 100% 0%, var(--primary-glow), transparent 70%),
    var(--bg);
}

.lt-header {
  flex: none;
  height: 38px;
  margin-left: 150px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.lt-heading {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-2);

  .lt-name {
    min-width: 0;
    font-weight: 600;
    color: var(--text);
    font-size: 13px;
  }

  .lt-source {
    flex: none;
    font-size: 10.5px;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--panel-3);
    border: 1px solid var(--line);
    color: var(--text-3);
    white-space: nowrap;

    &.local {
      color: var(--primary-deep);
      background: var(--primary-soft);
      border-color: var(--primary-border);
    }
  }

  .lt-dim {
    flex: none;
    font-size: 11px;
    color: var(--text-3);
  }

  .lt-count {
    flex: none;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--primary-soft);
    color: var(--primary-deep);
  }
}

.lt-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 3px;
  border-radius: 11px;
  background: var(--panel-glass);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  backdrop-filter: blur(6px);
}

.lt-divider {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: var(--line);
}

.lt-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px !important;
  min-width: 28px;
  margin: 0 !important;
  padding: 0 6px !important;
  border: 0 !important;
  border-radius: 8px !important;
  background: transparent !important;
  color: var(--text-2) !important;
  font-size: 12px !important;
  cursor: pointer;
  transition: all 0.15s ease;

  & > :deep(span) {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  &.wide {
    padding: 0 9px !important;
  }

  &.accent {
    color: var(--primary-deep) !important;
    background: var(--primary-soft) !important;

    &:hover:not(:disabled) {
      background: var(--primary-soft-2) !important;
    }
  }

  &.danger:hover:not(:disabled) {
    color: var(--danger-text) !important;
    background: var(--danger-bg) !important;
  }

  .el-icon {
    font-size: 15px;
  }

  &:hover:not(:disabled) {
    color: var(--primary) !important;
    background: var(--hover) !important;
  }

  &:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .spinning {
    animation: spin 0.8s linear infinite;
  }
}

.lt-zoom {
  min-width: 40px;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-2);
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.lt-tabs {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 2px 4px;
  overflow-x: auto;
  overflow-y: hidden;

  &::-webkit-scrollbar {
    height: 5px;
  }
}

.lt-tab {
  flex: none;
  max-width: 280px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  margin: 0 !important;
  padding: 0 10px 0 12px !important;
  border-radius: 10px !important;
  border: 1px solid var(--line) !important;
  background: var(--panel-glass) !important;
  color: var(--text-2) !important;
  font-size: 12.5px !important;
  font-weight: 500 !important;
  cursor: pointer;
  transition: all 0.15s ease;

  & > :deep(span) {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .lt-tab-no {
    flex: none;
    font-size: 10.5px;
    color: var(--text-3);
  }

  .lt-tab-name {
    min-width: 0;
  }

  .lt-tab-tag {
    flex: none;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--panel-3);
    color: var(--text-3);
    border: 1px solid var(--line);

    &.eve {
      color: var(--warn-text);
      background: var(--warn-bg);
      border-color: var(--warn-line);
    }
  }

  &:hover {
    border-color: var(--primary-border) !important;
    color: var(--primary) !important;
    background: var(--panel) !important;
  }

  &.active,
  &.active:hover {
    border-color: var(--primary-border) !important;
    background: var(--primary-soft) !important;
    color: var(--primary-deep) !important;
    font-weight: 600 !important;
    box-shadow: var(--shadow-sm);

    .lt-tab-no {
      color: var(--primary);
    }
  }
}

.lt-stage {
  flex: 1;
  min-height: 0;
  position: relative;
  margin-top: 6px;
  overflow: hidden;
  border-radius: 14px;
  border: 1px solid var(--line);
  background-color: var(--canvas-bg);
  background-image: radial-gradient(var(--canvas-dot) 1px, transparent 1px);
  background-size: 22px 22px;
  cursor: default;

  &.clickable {
    cursor: grab;
  }

  &.panning {
    cursor: grabbing;
  }
}

.lt-transform {
  position: absolute;
  left: 50%;
  top: 50%;
  transform-origin: center center;
  will-change: transform;
}

.lt-canvas {
  position: relative;
}

.lt-image {
  width: 100%;
  height: 100%;
  display: block;
  border-radius: 6px;
  background: #ffffff;
  box-shadow: var(--shadow-md);
  user-select: none;
  -webkit-user-drag: none;
  pointer-events: none;
}

.lt-hotspots {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.lt-hotspot {
  fill: rgba(59, 108, 246, 0.001);
  stroke: transparent;
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
  cursor: pointer;
  transition: fill 0.15s ease;

  &:hover {
    fill: rgba(59, 108, 246, 0.18);
    stroke: var(--primary);
    stroke-dasharray: 6 4;
  }

  &.selected {
    fill: rgba(20, 184, 166, 0.22);
    stroke: #0d9488;
    stroke-dasharray: none;
  }

  &.missing {
    cursor: not-allowed;

    &:hover {
      fill: rgba(148, 163, 184, 0.16);
      stroke: #94a3b8;
    }
  }
}

.lt-overlay {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 20px;
  background: var(--overlay-strong);
  backdrop-filter: blur(2px);
  font-size: 13px;
  color: var(--text-2);
  text-align: center;

  p {
    max-width: 460px;
    line-height: 1.7;
  }

  &.error {
    color: var(--red);

    p {
      word-break: break-word;
    }
  }
}

.lt-spinner {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 2.5px solid var(--primary-border);
  border-top-color: var(--primary);
  animation: spin 0.8s linear infinite;
}

.lt-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 30px;
  text-align: center;

  .lt-empty-icon {
    width: 64px;
    height: 64px;
    display: grid;
    place-items: center;
    border-radius: 19px;
    color: var(--primary);
    background: var(--primary-soft);
    border: 1px solid var(--primary-border);
    margin-bottom: 4px;
    font-size: 26px;
  }

  h3 {
    font-size: 16px;
    font-weight: 600;
    color: var(--text);
  }

  p {
    max-width: 470px;
    font-size: 13px;
    line-height: 1.8;
    color: var(--text-2);
  }

  .lt-empty-actions {
    margin-top: 8px;
    display: flex;
    gap: 10px;
  }
}

.lt-hint {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  z-index: 4;
  max-width: calc(100% - 32px);
  padding: 6px 12px;
  border-radius: 9px;
  background: var(--panel-glass);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

@media (max-width: 1420px) {
  .lt-dim {
    display: none;
  }
}

@media (max-width: 1320px) {
  .lt-header {
    margin-left: 140px;
  }

  .lt-tool.wide span {
    display: none;
  }
}
</style>
