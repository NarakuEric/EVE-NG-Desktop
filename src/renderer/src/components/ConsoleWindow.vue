<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type ComponentPublicInstance } from 'vue'
import { Close, Minus, Monitor, Refresh } from '@element-plus/icons-vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { DetachedConsoleTab } from '@shared/types'
import { useAppearanceStore } from '@/stores/appearance'
import { ConsoleWriter } from '@/utils/console-writer'
import { sanitizeOutbound, sanitizePasteText } from '@shared/console-input'
import { ElMessage } from 'element-plus'
import type { TermVendor } from '@shared/term-highlight'
import VncView from './VncView.vue'
import GuacView from './GuacView.vue'

interface TabState {
  tabId: string
  nodeId: number
  nodeName: string
  url: string
  path: string
  vendorHint?: TermVendor
  status: 'connecting' | 'connected' | 'closed'
  errorText: string
  sessionId: string
  kind?: 'telnet' | 'vnc' | 'rdp'
  consoleType?: string
  eveHost?: string
  transport?: 'telnet' | 'h5-telnet' | 'vnc' | 'rdp'
  connectUrl?: string
}

const appearance = useAppearanceStore()
const tabs = ref<TabState[]>([])
const activeTabId = ref('')
const panes = new Map<string, HTMLElement>()
const terms = new Map<string, { term: Terminal; fit: FitAddon; writer: ConsoleWriter }>()
let offTabs: (() => void) | null = null
let offData: (() => void) | null = null
let offExit: (() => void) | null = null
let resizeRaf = 0
let disposed = false

const activeTab = computed(() => tabs.value.find((tab) => tab.tabId === activeTabId.value) ?? null)

/** 键盘门禁：只放行紧跟真实 keydown 的 onData，杜绝 xterm 鼠标报告/拉伸序列进入设备 */
const keyQuota = { t: 0, n: 0 }
function onTerminalKeydown(): void {
  keyQuota.t = Date.now()
  keyQuota.n = Math.min(8, keyQuota.n + 1)
}


function bindPane(tabId: string, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLElement) panes.set(tabId, el)
  else panes.delete(tabId)
}

function isTerminal(tab: TabState): boolean {
  if (tab.transport) return tab.transport !== 'vnc' && tab.transport !== 'rdp'
  return tab.kind !== 'vnc' && tab.kind !== 'rdp'
}

function ensureTerminal(tab: TabState): void {
  if (!isTerminal(tab) || terms.has(tab.tabId)) return
  const host = panes.get(tab.tabId)
  if (!host) return
  const term = new Terminal({
    cursorBlink: true,
    cursorStyle: 'bar',
    fontSize: appearance.termFontSize,
    lineHeight: 1.25,
    fontFamily: appearance.monoStack,
    scrollback: 5000,
    theme: appearance.terminalTheme
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(host)
  try {
    fit.fit()
  } catch {
    /* 容器尚未布局完成 */
  }
  host.addEventListener('keydown', onTerminalKeydown, true)
  term.onData((data) => {
    const fromKeyboard = Date.now() - keyQuota.t <= 500 && keyQuota.n > 0
    if (fromKeyboard) keyQuota.n -= 1
    if (!fromKeyboard || tab.status !== 'connected' || !tab.sessionId) return
    const clean = sanitizeOutbound(data)
    if (clean) window.eve.console.write(tab.sessionId, clean)
  })
  // xterm 的 onBinary 只承载纯 3 字节 DEFAULT 鼠标报告，绝不能发给设备
  term.onBinary(() => undefined)
  const writer = new ConsoleWriter(term, appearance.termHighlight, tab.vendorHint ?? null)
  terms.set(tab.tabId, { term, fit, writer })
}

function fitTab(tabId: string): void {
  const entry = terms.get(tabId)
  if (!entry) return
  try {
    entry.fit.fit()
  } catch {
    /* 忽略 */
  }
}

function disposeTerm(tabId: string): void {
  const entry = terms.get(tabId)
  if (entry) {
    entry.writer.dispose()
    try {
      entry.term.dispose()
    } catch {
      /* 忽略 */
    }
    terms.delete(tabId)
  }
  panes.delete(tabId)
}

function cleanupTab(tab: TabState): void {
  if (tab.sessionId) {
    try {
      window.eve.console.close(tab.sessionId)
    } catch {
      /* 忽略 */
    }
    tab.sessionId = ''
  }
  disposeTerm(tab.tabId)
}

async function connectTab(tab: TabState): Promise<void> {
  if (disposed || !tabs.value.some((item) => item.tabId === tab.tabId)) return
  if (tab.sessionId) {
    try {
      window.eve.console.close(tab.sessionId)
    } catch {
      /* 忽略 */
    }
    tab.sessionId = ''
  }
  tab.status = 'connecting'
  tab.errorText = ''
  // 清空旧通道地址，让 VNC / RDP 视图卸载旧连接，拿到新代理地址后重建
  tab.connectUrl = ''
  const res = await window.eve.console.open(
    {
      nodeId: tab.nodeId,
      nodeName: tab.nodeName,
      url: tab.url,
      path: tab.path,
      kind: tab.kind,
      consoleType: tab.consoleType,
      eveHost: tab.eveHost
    },
    120,
    32
  )
  if (disposed || !tabs.value.some((item) => item.tabId === tab.tabId)) {
    if (res.ok) {
      try {
        window.eve.console.close(res.data.sessionId)
      } catch {
        /* 忽略 */
      }
    }
    return
  }
  if (!res.ok) {
    tab.status = 'closed'
    tab.errorText = res.error.message
    return
  }
  tab.sessionId = res.data.sessionId
  tab.transport = res.data.transport || 'telnet'
  tab.connectUrl = res.data.connectUrl
  tab.status = 'connected'
  if (tab.tabId === activeTabId.value) {
    await nextTick()
    fitTab(tab.tabId)
    terms.get(tab.tabId)?.term.focus()
  }
}

function activate(tabId: string): void {
  if (!tabs.value.some((tab) => tab.tabId === tabId)) return
  hideContextMenu()
  activeTabId.value = tabId
  void nextTick(() => {
    fitTab(tabId)
    terms.get(tabId)?.term.focus()
  })
}

function reconnect(tabId: string): void {
  const tab = tabs.value.find((item) => item.tabId === tabId)
  if (!tab || tab.status === 'connecting') return
  terms.get(tabId)?.term.write('\r\n\x1b[38;5;245m[正在重新连接…]\x1b[0m\r\n')
  void connectTab(tab)
}

// ---------- 标签拖拽换序 ----------
const dragTabId = ref('')
const dragOverIndex = ref(-1)
const dragOverAfter = ref(false)

function resetDragState(): void {
  dragTabId.value = ''
  dragOverIndex.value = -1
  dragOverAfter.value = false
}

function onTabDragStart(event: DragEvent, tabId: string): void {
  dragTabId.value = tabId
  hideContextMenu()
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', tabId)
  }
}

function isAfterMidpoint(event: DragEvent, index: number): boolean {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return false
  const rect = el.getBoundingClientRect()
  return event.clientX > rect.left + rect.width / 2
}

function onTabDragOver(event: DragEvent, index: number): void {
  if (!dragTabId.value) return
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverIndex.value = index
  dragOverAfter.value = isAfterMidpoint(event, index)
}

function onTabDrop(event: DragEvent, index: number): void {
  const tabId = dragTabId.value
  const after = isAfterMidpoint(event, index)
  resetDragState()
  if (!tabId) return
  const from = tabs.value.findIndex((tab) => tab.tabId === tabId)
  if (from < 0) return
  // 先按「插入到目标标签之前/之后」得到最终下标，再扣除被拖走元素造成的前移
  let target = index + (after ? 1 : 0)
  if (from < target) target -= 1
  target = Math.max(0, Math.min(tabs.value.length - 1, target))
  if (target !== from) void moveTabTo(tabId, target)
}

async function moveTabTo(tabId: string, toIndex: number): Promise<void> {
  const from = tabs.value.findIndex((tab) => tab.tabId === tabId)
  if (from < 0) return
  // 先本地更新顺序，避免等待主进程往返造成闪烁
  const next = [...tabs.value]
  const [moved] = next.splice(from, 1)
  next.splice(toIndex, 0, moved)
  tabs.value = next
  try {
    const updated = await window.eve.windowConsole.moveTab(tabId, toIndex)
    if (!disposed) await applyTabs(updated)
  } catch {
    /* 主进程同步失败时保留本地顺序 */
  }
}

async function applyTabs(list: DetachedConsoleTab[], focusTabId?: string | null): Promise<void> {
  const previous = new Map(tabs.value.map((tab) => [tab.tabId, tab]))
  const next: TabState[] = []
  const added: TabState[] = []
  for (const item of list) {
    const existing = previous.get(item.tabId)
    if (existing) {
      existing.nodeId = item.nodeId
      existing.nodeName = item.nodeName
      existing.url = item.url
      existing.path = item.path
      existing.vendorHint = item.vendorHint
      existing.kind = item.kind
      existing.consoleType = item.consoleType
      existing.eveHost = item.eveHost
      next.push(existing)
    } else {
      const created: TabState = {
        tabId: item.tabId,
        nodeId: item.nodeId,
        nodeName: item.nodeName,
        url: item.url,
        path: item.path,
        vendorHint: item.vendorHint,
        status: 'connecting',
        errorText: '',
        sessionId: '',
        kind: item.kind,
        consoleType: item.consoleType,
        eveHost: item.eveHost
      }
      next.push(created)
      added.push(created)
    }
  }
  for (const old of tabs.value) {
    if (!next.includes(old)) cleanupTab(old)
  }
  tabs.value = next
  const addedIds = new Set(added.map((tab) => tab.tabId))
  if (focusTabId && next.some((tab) => tab.tabId === focusTabId)) {
    activeTabId.value = focusTabId
  } else if (!next.some((tab) => tab.tabId === activeTabId.value)) {
    activeTabId.value = added.length ? added[added.length - 1].tabId : (next[0]?.tabId ?? '')
  }
  if (!next.length) {
    activeTabId.value = ''
    return
  }
  await nextTick()
  // tabs.value 里的元素才是 Vue 的响应式代理；
  // 直接改动 added 里的原始对象不会触发状态更新（标签会一直显示“连接中”）
  const liveTabs = tabs.value
  for (const tab of liveTabs) ensureTerminal(tab)
  for (const tab of liveTabs) {
    if (addedIds.has(tab.tabId)) void connectTab(tab)
  }
  const active = activeTabId.value
  if (active) {
    await nextTick()
    fitTab(active)
    terms.get(active)?.term.focus()
  }
}

async function closeTab(tabId: string): Promise<void> {
  const tab = tabs.value.find((item) => item.tabId === tabId)
  if (!tab) return
  cleanupTab(tab)
  tabs.value = tabs.value.filter((item) => item.tabId !== tabId)
  if (activeTabId.value === tabId) {
    activeTabId.value = tabs.value[0]?.tabId ?? ''
  }
  try {
    const remaining = await window.eve.windowConsole.removeTab(tabId)
    if (!disposed) await applyTabs(remaining)
  } catch {
    /* 最后一个标签关闭时主进程会直接关闭窗口 */
  }
}

function minimize(): void {
  window.eve.windowConsole.minimizeToCapsule()
}

const contextMenu = reactive<{ visible: boolean; x: number; y: number; tabId: string }>({
  visible: false,
  x: 0,
  y: 0,
  tabId: ''
})

function onTermContextMenu(event: MouseEvent, tabId: string): void {
  event.preventDefault()
  contextMenu.x = Math.max(4, Math.min(event.clientX, window.innerWidth - 148))
  contextMenu.y = Math.max(4, Math.min(event.clientY, window.innerHeight - 122))
  contextMenu.tabId = tabId
  contextMenu.visible = true
}

function hideContextMenu(): void {
  contextMenu.visible = false
}

function activeEntry(tabId: string) {
  return terms.get(tabId)
}

async function copySelection(): Promise<void> {
  const sel = activeEntry(contextMenu.tabId)?.term.getSelection() || ''
  hideContextMenu()
  if (!sel) return
  try {
    await navigator.clipboard.writeText(sel)
  } catch {
    ElMessage.error('复制失败')
  }
}

async function pasteSelection(): Promise<void> {
  const tab = tabs.value.find((item) => item.tabId === contextMenu.tabId)
  hideContextMenu()
  if (!tab?.sessionId || tab.status !== 'connected') return
  try {
    const text = await navigator.clipboard.readText()
    const clean = sanitizePasteText(text)
    if (clean) window.eve.console.write(tab.sessionId, clean)
  } catch {
    ElMessage.error('粘贴失败，请检查剪贴板权限')
  }
}

function selectAllText(): void {
  activeEntry(contextMenu.tabId)?.term.selectAll()
  hideContextMenu()
}

/** Ctrl+Tab / Ctrl+Shift+Tab 切换标签（与 SecureCRT 等终端习惯一致），Ctrl+1..9 直达第 n 个标签 */
function cycleTab(step: number): void {
  if (tabs.value.length < 2) return
  const current = tabs.value.findIndex((tab) => tab.tabId === activeTabId.value)
  const nextIndex = (current + step + tabs.value.length) % tabs.value.length
  const next = tabs.value[nextIndex]
  if (next) activate(next.tabId)
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    hideContextMenu()
    return
  }
  if (event.key === 'Tab' && event.ctrlKey && !event.altKey && !event.metaKey) {
    if (tabs.value.length < 2) return
    event.preventDefault()
    event.stopPropagation()
    cycleTab(event.shiftKey ? -1 : 1)
    return
  }
  if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
    const index = Number(event.key) - 1
    const target = tabs.value[index]
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    activate(target.tabId)
  }
}

function closeWindow(): void {
  window.eve.window.close()
}

watch(
  () => [appearance.theme, appearance.monoFont, appearance.termFontSize, appearance.termHighlight] as const,
  () => {
    for (const { term, fit, writer } of terms.values()) {
      term.options.fontSize = appearance.termFontSize
      term.options.fontFamily = appearance.monoStack
      term.options.theme = appearance.terminalTheme
      writer.setMode(appearance.termHighlight)
      try {
        fit.fit()
      } catch {
        /* 忽略 */
      }
    }
  }
)

function onResize(): void {
  if (resizeRaf) cancelAnimationFrame(resizeRaf)
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0
    if (activeTabId.value) fitTab(activeTabId.value)
  })
}

onMounted(async () => {
  offTabs = window.eve.windowConsole.onTabs((state) => {
    void applyTabs(state.tabs, state.focusTabId)
  })
  offData = window.eve.console.onData(({ sessionId, data }) => {
    const tab = tabs.value.find((item) => item.sessionId === sessionId)
    if (tab) terms.get(tab.tabId)?.writer.write(data)
  })
  offExit = window.eve.console.onExit(({ sessionId, reason }) => {
    const tab = tabs.value.find((item) => item.sessionId === sessionId)
    if (!tab) return
    tab.status = 'closed'
    tab.errorText = reason ? `连接已断开：${reason}` : ''
    terms.get(tab.tabId)?.writer.writeRaw(
      `\r\n\x1b[38;5;214m[连接已断开${reason ? `：${reason}` : ''}]\x1b[0m\r\n`
    )
  })
  window.addEventListener('resize', onResize)
  document.addEventListener('click', hideContextMenu)
  document.addEventListener('contextmenu', hideContextMenu, true)
  document.addEventListener('keydown', onWindowKeydown, true)
  try {
    const initial = await window.eve.windowConsole.list()
    if (!disposed) await applyTabs(initial)
  } catch {
    /* 忽略初始化失败 */
  }
})

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('resize', onResize)
  document.removeEventListener('keydown', onWindowKeydown, true)
  if (resizeRaf) cancelAnimationFrame(resizeRaf)
  offTabs?.()
  offData?.()
  offExit?.()
  for (const tab of tabs.value) cleanupTab(tab)
  tabs.value = []
})
</script>

<template>
  <div class="console-window">
    <header class="cw-head">
      <div class="cw-brand" aria-hidden="true">
        <el-icon><Monitor /></el-icon>
      </div>
      <div class="cw-tabs" role="tablist" aria-label="窗口控制台标签" title="Ctrl+Tab 切换标签（Ctrl+Shift+Tab 反向，Ctrl+1–9 直达）">
        <el-button
          v-for="(tab, index) in tabs"
          :key="tab.tabId"
          class="cw-tab"
          :class="{
            active: tab.tabId === activeTabId,
            closed: tab.status === 'closed',
            dragging: dragTabId === tab.tabId,
            'drop-before': dragOverIndex === index && !dragOverAfter,
            'drop-after': dragOverIndex === index && dragOverAfter
          }"
          role="tab"
          :aria-selected="tab.tabId === activeTabId"
          :title="tab.nodeName"
          draggable="true"
          @dragstart="onTabDragStart($event, tab.tabId)"
          @dragover.prevent="onTabDragOver($event, index)"
          @dragenter.prevent
          @drop.prevent="onTabDrop($event, index)"
          @dragend="resetDragState"
          @click="activate(tab.tabId)"
        >
          <i class="tab-dot" :class="tab.status"></i>
          <span class="tab-name ellipsis">{{ tab.nodeName }}</span>
          <span
            class="tab-close"
            role="button"
            title="关闭标签"
            @click.stop="closeTab(tab.tabId)"
          >
            <el-icon><Close /></el-icon>
          </span>
        </el-button>
        <span v-if="!tabs.length" class="cw-empty-tab">没有控制台标签</span>
      </div>
      <div class="cw-actions">
        <span class="cw-count" :title="`${tabs.length} 个控制台标签`">{{ tabs.length }}</span>
        <el-button
          class="cw-btn"
          text
          circle
          title="重新连接当前标签"
          :disabled="!activeTab || activeTab.status === 'connecting'"
          @click="activeTab && reconnect(activeTab.tabId)"
        >
          <el-icon><Refresh /></el-icon>
        </el-button>
        <el-button class="cw-btn" text circle title="缩小到右下角胶囊" @click="minimize">
          <el-icon><Minus /></el-icon>
        </el-button>
        <el-button class="cw-btn close" text circle title="关闭窗口" @click="closeWindow">
          <el-icon><Close /></el-icon>
        </el-button>
      </div>
    </header>

    <div class="cw-body">
      <div
        v-for="tab in tabs"
        v-show="tab.tabId === activeTabId"
        :key="tab.tabId"
        class="cw-pane"
      >
        <VncView
          v-if="tab.transport === 'vnc' && tab.connectUrl"
          :url="tab.connectUrl"
          :node-name="tab.nodeName"
          @reconnect="reconnect(tab.tabId)"
        />
        <GuacView
          v-else-if="tab.transport === 'rdp' && tab.connectUrl"
          :url="tab.connectUrl"
          :node-name="tab.nodeName"
          @reconnect="reconnect(tab.tabId)"
        />
        <div
          v-else-if="isTerminal(tab)"
          :ref="(el) => bindPane(tab.tabId, el)"
          class="cw-term"
          @contextmenu="onTermContextMenu($event, tab.tabId)"
        ></div>
        <div v-if="tab.status !== 'connected'" class="cw-overlay">
          <span v-if="tab.status === 'connecting'" class="cw-spinner" aria-hidden="true"></span>
          <p class="ellipsis">
            {{ tab.status === 'connecting' ? '正在连接节点控制台…' : (tab.errorText || '连接已断开') }}
          </p>
          <el-button
            v-if="tab.status === 'closed'"
            type="primary"
            size="small"
            @click="reconnect(tab.tabId)"
          >
            重新连接
          </el-button>
        </div>
      </div>
      <div v-if="!tabs.length" class="cw-no-tab">窗口内没有控制台标签</div>
    </div>

    <div
      v-if="contextMenu.visible"
      class="term-menu"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @click.stop
    >
      <el-button text @click="copySelection">复制</el-button>
      <el-button text @click="pasteSelection">粘贴</el-button>
      <el-button text @click="selectAllText">全部选中</el-button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.console-window {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: var(--console-bg);
  color: var(--console-text);
}

.cw-head {
  height: 44px;
  flex: none;
  display: flex;
  align-items: stretch;
  gap: 8px;
  padding: 0 6px 0 10px;
  background: var(--console-head);
  border-bottom: 1px solid var(--console-line);
  -webkit-app-region: drag;
  user-select: none;
}

.cw-brand {
  flex: none;
  display: grid;
  place-items: center;
  padding: 0 4px;

  .el-icon {
    font-size: 17px;
    color: var(--console-accent);
  }
}

.cw-tabs {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: stretch;
  gap: 4px;
  overflow-x: auto;
  overflow-y: hidden;
  /* 标签栏空白处可拖动窗口；标签本身与按钮设为 no-drag */
  -webkit-app-region: drag;

  &::-webkit-scrollbar {
    height: 0;
  }
}

.cw-tab {
  flex: none;
  max-width: 200px;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 100% !important;
  margin: 0 !important;
  padding: 0 8px 0 12px !important;
  border: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: var(--console-dim) !important;
  font-size: 12.5px !important;
  font-weight: 400 !important;
  cursor: pointer;
  position: relative;
  transition: color 0.15s ease;
  -webkit-app-region: no-drag;

  & > :deep(span) {
    display: contents;
  }

  &::after {
    content: '';
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 0;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: transparent;
  }

  .tab-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;
    background: #f59e0b;

    &.connected {
      background: #34d399;
    }

    &.closed {
      background: #f87171;
    }
  }

  .tab-name {
    min-width: 0;
  }

  .tab-close {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 5px;
    color: #6d84a5;
    opacity: 0.75;
    flex: none;

    .el-icon {
      font-size: 12px;
    }

    &:hover {
      background: rgba(255, 255, 255, 0.12);
      color: #ffffff;
      opacity: 1;
    }
  }

  &:hover {
    color: #dbe8f8 !important;
    background: transparent !important;
  }

  &.active,
  &.active:hover {
    color: #ffffff !important;
    background: rgba(255, 255, 255, 0.05) !important;

    &::after {
      background: var(--console-accent);
    }
  }

  &.closed .tab-name {
    color: #94a3b8;
    text-decoration: line-through;
    text-decoration-color: rgba(248, 113, 113, 0.6);
  }

  &.dragging {
    opacity: 0.5;
  }

  &.drop-before::before,
  &.drop-after::before {
    content: '';
    position: absolute;
    top: 7px;
    bottom: 7px;
    width: 2px;
    border-radius: 2px;
    background: var(--console-accent);
    box-shadow: 0 0 6px var(--console-accent);
    z-index: 2;
    pointer-events: none;
  }

  &.drop-before::before {
    left: -3px;
  }

  &.drop-after::before {
    right: -3px;
  }
}

.cw-empty-tab {
  align-self: center;
  font-size: 12px;
  color: #6d84a5;
  padding-left: 6px;
}

.cw-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  -webkit-app-region: no-drag;
}

.cw-count {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--console-accent);
  background: rgba(94, 234, 212, 0.14);
  padding: 1px 6px;
  border-radius: 999px;
  margin-right: 4px;
}

.cw-btn {
  -webkit-app-region: no-drag;
  width: 34px !important;
  height: 30px !important;
  min-width: 34px;
  margin: 0 !important;
  padding: 0 !important;
  display: grid;
  place-items: center;
  border: 0 !important;
  border-radius: 8px !important;
  background: transparent !important;
  color: #9fb3cf !important;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.09) !important;
    color: #ffffff !important;
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }

  &.close:hover {
    background: #e5484d !important;
    color: #ffffff !important;
  }

  .el-icon {
    font-size: 15px;
  }
}

.cw-body {
  flex: 1;
  min-height: 0;
  position: relative;
  background: var(--console-bg);
}

.cw-pane {
  position: absolute;
  inset: 0;
}

.cw-term {
  position: absolute;
  inset: 0;
  padding: 8px 12px 10px;

  :deep(.xterm) {
    height: 100%;
  }

  :deep(.xterm-viewport) {
    background-color: transparent !important;
  }
}

.cw-overlay {
  position: absolute;
  left: 50%;
  bottom: 22px;
  transform: translateX(-50%);
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100% - 40px);
  padding: 10px 14px;
  border-radius: 12px;
  background: var(--console-panel);
  border: 1px solid rgba(148, 178, 214, 0.24);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.35);
  font-size: 12.5px;
  color: #cbd9ec;

  p {
    min-width: 0;
    max-width: 420px;
  }
}

.cw-spinner {
  width: 15px;
  height: 15px;
  flex: none;
  border-radius: 50%;
  border: 2px solid rgba(148, 178, 214, 0.3);
  border-top-color: #5eead4;
  animation: spin 0.8s linear infinite;
}

.cw-no-tab {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  font-size: 13px;
  color: #6d84a5;
  text-align: center;
}

.term-menu {
  position: fixed;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 132px;
  padding: 5px;
  border-radius: 10px;
  background: var(--console-panel, #131e33);
  border: 1px solid rgba(148, 178, 214, 0.24);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(12px);
  user-select: none;

  .el-button {
    display: flex;
    justify-content: flex-start;
    align-items: center;
    width: 100%;
    height: 30px;
    margin: 0 !important;
    padding: 0 10px !important;
    border: 0 !important;
    border-radius: 7px;
    background: transparent !important;
    color: #cbd9ec !important;
    font-size: 12.5px;
    font-weight: 400;
    text-align: left;

    & + .el-button {
      margin-left: 0 !important;
    }

    &:hover {
      background: rgba(255, 255, 255, 0.09) !important;
      color: #ffffff !important;
    }
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
