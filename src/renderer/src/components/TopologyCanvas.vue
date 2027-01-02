<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Aim, Connection, FullScreen, Lock, PriceTag, Share, Unlock } from '@element-plus/icons-vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useConsoleStore } from '@/stores/consoles'
import { useLayoutStore, type ViewMode } from '@/stores/layout'
import { useUiStore } from '@/stores/ui'
import { useAppearanceStore } from '@/stores/appearance'
import { errorMessage } from '@/api'
import { buildUnlXml } from '@shared/unl'
import { detectVendorFromImage } from '@shared/term-highlight'
import { consoleConnectKindOf } from '@shared/console'
import { useSessionStore } from '@/stores/session'
import { useTrafficStore } from '@/stores/traffic'
import { buildWirelessOverlay } from '@shared/wireless'
import LogicalTopologyView from './LogicalTopologyView.vue'

const workspace = useWorkspaceStore()
const consoles = useConsoleStore()
const layout = useLayoutStore()
const ui = useUiStore()
const appearance = useAppearanceStore()
const session = useSessionStore()
const traffic = useTrafficStore()
/** 底栏规则图例：取自已启用规则（每条规则显示名称与去程 / 回程双色） */
const ruleLegends = computed(() => traffic.ruleLegends)
/** 底栏最多直接展示 2 条规则，其余折叠为 +N，避免规则很多时撑爆底栏 */
const visibleRuleLegends = computed(() => ruleLegends.value.slice(0, 2))
const hiddenRuleLegends = computed(() => ruleLegends.value.slice(2))
const hiddenRuleText = computed(() =>
  hiddenRuleLegends.value.map((rule) => `${rule.name}：去程 ${rule.request} / 回程 ${rule.reply}`).join('\n')
)
/** 流量开关：未配置过滤规则时提示先配置规则 */
function toggleTraffic(): void {
  if (!traffic.enabled && !traffic.hasRules) {
    ElMessage.info('请先在「更多 → 流量过滤规则」中配置并启用规则，线缆才会显示流量流光')
  }
  void traffic.toggle()
}
/** 流量重绘节流：多条命中 / 逐包抓包时合并为一次覆盖层同步；内核按脉冲 id 去重，每个报文只播放一次 */
let trafficPostTimer: ReturnType<typeof setTimeout> | null = null
function schedulePostTraffic(): void {
  if (trafficPostTimer) return
  trafficPostTimer = setTimeout(() => {
    trafficPostTimer = null
    if (kernelReady.value) postTraffic()
  }, 70)
}

const iframe = ref<HTMLIFrameElement | null>(null)
const kernelReady = ref(false)
const loading = ref(false)
const renderError = ref('')
const showLabels = ref(true)
/** 拓扑锁定状态：按实验路径保存在 localStorage，锁定后禁止拖动节点与网络 */
const LOCK_KEY = 'eve-desktop.topologyLocks.v1'
const locked = ref(false)
const WIRELESS_KEY = 'eve-desktop.wirelessCoverage.v1'
const wirelessEnabled = ref(false)
try {
  wirelessEnabled.value = localStorage.getItem(WIRELESS_KEY) === '1'
} catch {
  /* 忽略 */
}
function toggleWireless(): void {
  wirelessEnabled.value = !wirelessEnabled.value
  try {
    localStorage.setItem(WIRELESS_KEY, wirelessEnabled.value ? '1' : '0')
  } catch {
    /* 忽略 */
  }
  postWireless()
}
let lastPositionError = ''

function readLocks(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(LOCK_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

function saveLock(path: string, value: boolean): void {
  if (!path) return
  const map = readLocks()
  if (value) map[path] = true
  else delete map[path]
  try {
    localStorage.setItem(LOCK_KEY, JSON.stringify(map))
  } catch {
    /* 存储不可用时仅本次会话生效 */
  }
}

function postLayoutEdit(): void {
  post({ type: 'layout-edit', enabled: !locked.value })
}

function toggleLock(): void {
  locked.value = !locked.value
  saveLock(workspace.labPath, locked.value)
  postLayoutEdit()
}

let attemptedVersion = -1

const snapshot = computed(() => workspace.snapshot)
const nodes = computed(() => snapshot.value?.nodes ?? [])
const hasNodes = computed(() => nodes.value.length > 0)

const xml = computed(() => {
  const snap = snapshot.value
  if (!snap) return ''
  // 坐标直接来自 EVE 快照：拖动结束后由 workspace.moveNode / moveNetwork 写回 EVE 并更新快照
  return buildUnlXml(snap.nodes, snap.networks, snap.topology, snap.meta)
})

const statusMap = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {}
  for (const node of nodes.value) map[String(node.id)] = node.status
  return map
})

const statusKey = computed(() => nodes.value.map((node) => `${node.id}:${node.status}`).join('|'))

function post(message: Record<string, unknown>): void {
  iframe.value?.contentWindow?.postMessage({ source: 'eve-shell', ...message }, '*')
}

function postTheme(): void {
  const styles = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string): string => styles.getPropertyValue(name).trim() || fallback
  post({
    type: 'theme',
    bg: read('--canvas-bg', '#f7f9fc'),
    dot: read('--canvas-dot', '#d9e0ec'),
    dark: appearance.isDark,
    text: read('--text', '#152033'),
    text2: read('--text-2', '#5a6a80')
  })
}

function postTraffic(): void {
  post({
    type: 'traffic',
    enabled: traffic.enabled,
    // Pinia state 中的数组是响应式 Proxy，不能直接结构化克隆跨 iframe 发送，必须展开成普通对象
    pulses: traffic.pulses.map((pulse) => ({ ...pulse })),
    style: traffic.style
  })
}

function postWireless(): void {
  const overlay = wirelessEnabled.value
    ? buildWirelessOverlay(
        nodes.value.map((n) => ({
          id: n.id,
          name: n.name,
          left: n.left,
          top: n.top,
          status: n.status,
          template: n.template,
          icon: n.icon,
          image: n.image
        }))
      )
    : { coverages: [], signals: [] }
  post({ type: 'wireless', enabled: wirelessEnabled.value, ...overlay })
}

function sendLoad(force = false): void {
  if (!kernelReady.value || !hasNodes.value || !snapshot.value) return
  if (!force && attemptedVersion === workspace.structureVersion) return
  attemptedVersion = workspace.structureVersion
  renderError.value = ''
  loading.value = true
  post({ type: 'load', xml: xml.value, statuses: statusMap.value })
}

function onIframeLoad(): void {
  kernelReady.value = true
  postTheme()
  sendLoad()
}

function onMessage(event: MessageEvent): void {
  if (event.source !== iframe.value?.contentWindow) return
  const data = event.data as {
    source?: string
    type?: string
    id?: number
    left?: number
    top?: number
    x?: number
    y?: number
    message?: string
  } | null
  if (!data || data.source !== 'eve-topology') return
  switch (data.type) {
    case 'ready':
      kernelReady.value = true
      postTheme()
      sendLoad()
      break
    case 'loaded':
      loading.value = false
      renderError.value = ''
      post({ type: 'select', id: workspace.selectedNodeId })
      post({ type: 'labels', visible: showLabels.value })
      postLayoutEdit()
      postTheme()
      postTraffic()
      postWireless()
      break
    case 'error':
      loading.value = false
      renderError.value = data.message || '拓扑渲染失败'
      break
    case 'node-click':
      if (typeof data.id === 'number') workspace.selectNode(data.id)
      break
    case 'node-dblclick':
      if (typeof data.id === 'number') {
        workspace.selectNode(data.id)
        void openConsole(data.id)
      }
      break
    case 'node-contextmenu':
      if (typeof data.id === 'number') {
        workspace.selectNode(data.id)
        const rect = iframe.value?.getBoundingClientRect()
        ui.openNodeCard(
          (rect?.left ?? 0) + (Number(data.x) || 0),
          (rect?.top ?? 0) + (Number(data.y) || 0)
        )
      }
      break
    case 'canvas-blank':
      ui.closeNodeCard()
      break
    case 'node-moved':
      if (
        !locked.value &&
        typeof data.id === 'number' &&
        typeof data.left === 'number' &&
        typeof data.top === 'number'
      ) {
        void workspace.moveNode(data.id, data.left, data.top)
        // 位置已在本地同步，立刻按新坐标重算无线覆盖与 RSSI 徽标
        postWireless()
      }
      break
    case 'network-moved':
      if (
        !locked.value &&
        typeof data.id === 'number' &&
        typeof data.left === 'number' &&
        typeof data.top === 'number'
      ) {
        void workspace.moveNetwork(data.id, data.left, data.top)
      }
      break
  }
}

function fit(): void {
  post({ type: 'fit' })
}

function setMode(mode: ViewMode): void {
  if (layout.mode === mode) return
  layout.setMode(mode)
  if (mode === 'topology') window.setTimeout(() => fit(), 120)
}

function openCapture(): void {
  ui.openCapture(workspace.selectedNodeId)
}

async function openConsole(nodeId: number): Promise<void> {
  const node = nodes.value.find((item) => item.id === nodeId)
  if (!node) return
  if (node.status !== 2) {
    ElMessage.info(`${node.name} 尚未运行，请先启动再打开控制台`)
    return
  }
  const kind = consoleConnectKindOf(node.console, node.url)
  if (kind !== 'telnet' && kind !== 'vnc' && kind !== 'rdp') {
    ElMessage.warning(`${node.name} 不支持 ${String(node.console || '').toUpperCase()} 控制台，请使用外部客户端连接`)
    return
  }
  try {
    await consoles.open({
      id: node.id,
      name: node.name,
      url: node.url || '',
      path: workspace.labPath,
      vendorHint: detectVendorFromImage(node.image, node.template) ?? undefined,
      kind,
      consoleType: node.console,
      eveHost: session.serverHost
    })
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

watch(
  () => workspace.structureVersion,
  () => {
    renderError.value = ''
    sendLoad()
  }
)

watch(
  () => workspace.labPath,
  (path) => {
    attemptedVersion = -1
    loading.value = false
    renderError.value = ''
    locked.value = Boolean(readLocks()[path])
    lastPositionError = ''
    void traffic.sync()
    if (kernelReady.value) postLayoutEdit()
  },
  { immediate: true }
)

watch(
  () => workspace.positionStatus,
  () => {
    if (workspace.positionStatus === 'error') {
      if (workspace.positionMessage && workspace.positionMessage !== lastPositionError) {
        lastPositionError = workspace.positionMessage
        ElMessage.error(workspace.positionMessage)
      }
    } else {
      lastPositionError = ''
    }
  }
)

watch(statusKey, () => {
  if (kernelReady.value && hasNodes.value) {
    post({ type: 'statuses', statuses: statusMap.value })
    postWireless()
  }
})

watch(
  () => workspace.selectedNodeId,
  (id) => {
    post({ type: 'select', id })
  }
)

watch(showLabels, (visible) => {
  post({ type: 'labels', visible })
})

watch(
  () => [appearance.theme, appearance.isDark] as const,
  () => {
    // 主题切换后等 CSS 变量生效再同步给画布内核
    window.setTimeout(() => postTheme(), 30)
  }
)

watch(
  () => layout.mode,
  (mode) => {
    // 拓扑视图使用 UNL 内核；逻辑拓扑是独立的本地图片查看器
    if (mode === 'pictures') return
    renderError.value = ''
    window.setTimeout(() => sendLoad(true), 30)
  }
)

watch(
  () => traffic.version,
  () => {
    schedulePostTraffic()
  }
)

let canvasObserver: ResizeObserver | null = null
let fitTimer: ReturnType<typeof setTimeout> | null = null

onMounted(() => {
  window.addEventListener('message', onMessage)
  const host = document.querySelector('.topology-pane')
  if (host && typeof ResizeObserver !== 'undefined') {
    canvasObserver = new ResizeObserver(() => {
      if (!kernelReady.value || !hasNodes.value || layout.mode === 'pictures') return
      if (fitTimer) clearTimeout(fitTimer)
      fitTimer = setTimeout(() => post({ type: 'fit' }), 120)
    })
    canvasObserver.observe(host)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage)
  canvasObserver?.disconnect()
  if (fitTimer) clearTimeout(fitTimer)
  if (trafficPostTimer) clearTimeout(trafficPostTimer)
  traffic.dispose()
})

defineExpose({ fit })
</script>

<template>
  <div class="topology-pane">
    <iframe
      v-show="hasNodes && layout.mode !== 'pictures'"
      ref="iframe"
      class="kernel-frame"
      src="./topology-kernel/kernel.html"
      title="实验拓扑画布"
      @load="onIframeLoad"
    ></iframe>

    <div v-if="!hasNodes && layout.mode !== 'pictures'" class="canvas-empty">
      <span class="empty-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.5">
          <circle cx="5" cy="6" r="2.2" />
          <circle cx="19" cy="6" r="2.2" />
          <circle cx="12" cy="18" r="2.2" />
          <path d="m7 7 4 9M17 7l-4 9M7.2 6h9.6" stroke-linecap="round" stroke-dasharray="3 3" />
        </svg>
      </span>
      <h3>该实验还没有节点</h3>
      <p>请在 EVE-NG 网页端为这个实验添加节点与连线，完成后点击「刷新」。</p>
    </div>

    <div v-if="hasNodes && loading && layout.mode !== 'pictures'" class="canvas-mask">
      <span class="spinner" aria-hidden="true"></span>
      <p>正在绘制拓扑…</p>
    </div>

    <div v-if="hasNodes && renderError && layout.mode !== 'pictures'" class="canvas-mask error">
      <p>{{ renderError }}</p>
      <el-button size="small" @click="sendLoad(true)">重新渲染</el-button>
    </div>

    <div v-if="snapshot" class="view-switch" role="tablist" aria-label="拓扑视图">
      <el-button
        class="view-tab"
        :class="{ active: layout.mode === 'topology' }"
        role="tab"
        :aria-selected="layout.mode === 'topology'"
        title="物理拓扑"
        @click="setMode('topology')"
      >
        拓扑
      </el-button>
      <el-button
        class="view-tab"
        :class="{ active: layout.mode === 'pictures' }"
        role="tab"
        :aria-selected="layout.mode === 'pictures'"
        title="本地逻辑拓扑图"
        @click="setMode('pictures')"
      >
        逻辑拓扑
      </el-button>
    </div>

    <div v-if="hasNodes && layout.mode !== 'pictures'" class="canvas-toolbar">
      <el-button class="tool-btn" :icon="FullScreen" title="适应画布" @click="fit">适应画布</el-button>
      <el-button
        class="tool-btn"
        :class="{ active: showLabels }"
        :icon="PriceTag"
        title="显示或隐藏接口标签"
        @click="showLabels = !showLabels"
      >
        接口标签
      </el-button>
      <el-button
        class="tool-btn lock-btn"
        :class="{ active: locked }"
        :icon="locked ? Lock : Unlock"
        :title="locked ? '解锁拓扑' : '锁定拓扑'"
        @click="toggleLock"
      >
        {{ locked ? '已锁定' : '锁定' }}
      </el-button>
      <el-button
        class="tool-btn"
        :class="{ active: wirelessEnabled }"
        :icon="Connection"
        title="无线 AP 覆盖与终端信号（只读）"
        @click="toggleWireless"
      >
        无线
      </el-button>
      <el-button
        class="tool-btn"
        :class="{ active: traffic.enabled }"
        :icon="Share"
        title="线缆流量：按真实报文逐个显示（发几个包就飞几个，不循环播放）。需先在「更多 → 流量过滤规则」配置并启用规则；开启报文捕获时由抓包逐包驱动，否则由 EVE 流量洞察的累计计数增量驱动。去程用规则色、回程用回程色；动画样式在「外观与字体」中切换"
        @click="toggleTraffic"
      >
        流量
      </el-button>
      <el-button class="tool-btn" :icon="Aim" title="打开报文捕获窗口" @click="openCapture">报文捕获</el-button>
    </div>

    <div v-if="hasNodes && layout.mode !== 'pictures'" class="canvas-legend">
      <span class="legend-item"><i class="status-dot st-2"></i>运行中</span>
      <span class="legend-item"><i class="status-dot st-1"></i>启动中</span>
      <span class="legend-item"><i class="status-dot"></i>已停止</span>
      <template v-if="traffic.enabled && ruleLegends.length">
        <span class="legend-sep" aria-hidden="true"></span>
        <span
          v-for="rule in visibleRuleLegends"
          :key="rule.uuid"
          class="legend-item flow-rule"
          :title="`${rule.name}（${rule.expr || '规则'}）\n圆点：去程（发包） ${rule.request}\n菱形：回程（回包） ${rule.reply}`"
        >
          <i class="flow-dot flow-req" :style="{ background: rule.request }"></i>
          <i class="flow-dot flow-rep" :style="{ background: rule.reply }"></i>
          <span class="flow-name">{{ rule.name }}</span>
        </span>
        <span v-if="hiddenRuleLegends.length" class="legend-item flow-more" :title="hiddenRuleText">
          +{{ hiddenRuleLegends.length }} 条
        </span>
      </template>
    </div>

    <LogicalTopologyView v-if="layout.mode === 'pictures' && snapshot" />
  </div>
</template>

<style scoped lang="scss">
.topology-pane {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background-color: var(--canvas-bg);
}

.kernel-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  background: var(--canvas-bg);
}

.canvas-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 30px;
  text-align: center;

  .empty-icon {
    width: 66px;
    height: 66px;
    display: grid;
    place-items: center;
    border-radius: 20px;
    color: var(--primary);
    background: var(--primary-soft);
    border: 1px solid var(--primary-border);
    margin-bottom: 4px;
  }

  h3 {
    font-size: 16px;
    font-weight: 600;
    color: var(--text);
  }

  p {
    max-width: 350px;
    font-size: 13px;
    line-height: 1.75;
    color: var(--text-2);
  }
}

.canvas-mask {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  background: var(--overlay-strong);
  backdrop-filter: blur(2px);
  font-size: 13px;
  color: var(--text-2);

  &.error {
    color: var(--red);

    p {
      max-width: 420px;
      text-align: center;
      line-height: 1.7;
      word-break: break-word;
    }
  }
}

.spinner {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 2.5px solid var(--primary-border);
  border-top-color: var(--primary);
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.view-switch {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 4;
  display: inline-flex;
  padding: 3px;
  border-radius: 11px;
  background: var(--panel-glass);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  backdrop-filter: blur(6px);
}

.view-tab {
  height: 28px;
  min-width: 0;
  margin: 0 !important;
  padding: 0 13px !important;
  border: 0 !important;
  border-radius: 8px !important;
  background: transparent !important;
  color: var(--text-2) !important;
  font-size: 12.5px !important;
  font-weight: 500 !important;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover {
    color: var(--primary) !important;
    background: transparent !important;
  }

  &.active,
  &.active:hover {
    background: var(--primary) !important;
    color: #ffffff !important;
    box-shadow: 0 4px 10px rgba(59, 108, 246, 0.26);
  }
}

.canvas-toolbar {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 4;
  display: flex;
  gap: 8px;
}

.tool-btn {
  height: 34px;
  margin: 0 !important;
  padding: 0 12px !important;
  border-radius: 10px !important;
  border: 1px solid var(--line) !important;
  background: var(--panel-glass) !important;
  color: var(--text-2) !important;
  font-size: 12.5px !important;
  font-weight: 500 !important;
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  backdrop-filter: blur(6px);
  transition: all 0.15s ease;

  .el-icon {
    font-size: 15px;
  }

  &:hover {
    color: var(--primary) !important;
    border-color: var(--primary-border) !important;
    background: var(--panel) !important;
  }

  &.active,
  &.active:hover {
    color: var(--primary) !important;
    border-color: var(--primary-border) !important;
    background: var(--primary-soft) !important;
  }

  &.lock-btn.active,
  &.lock-btn.active:hover {
    color: var(--warn-text) !important;
    border-color: var(--warn-line) !important;
    background: var(--warn-bg) !important;
  }
}

.canvas-legend {
  position: absolute;
  left: 14px;
  bottom: 14px;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 14px;
  border-radius: 11px;
  background: var(--panel-glass);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  backdrop-filter: blur(6px);
  max-width: calc(100% - 28px);
  overflow: hidden;
  font-size: 11.5px;
  color: var(--text-2);
  white-space: nowrap;

  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }

  .legend-sep {
    width: 1px;
    height: 12px;
    background: var(--line-strong);
    flex: none;
  }

  .flow-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.16);
    flex: none;
  }

  .flow-rule {
    gap: 4px;

    .flow-rep {
      margin-right: 3px;
    }
  }

  .flow-name {
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .flow-more {
    color: var(--text-3);
    cursor: default;
  }

  .flow-rep {
    border-radius: 2px;
    transform: rotate(45deg);
  }
}
</style>
