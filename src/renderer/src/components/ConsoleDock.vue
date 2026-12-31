<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComponentPublicInstance } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown, ArrowUp, Close, Delete, Monitor, TopRight } from '@element-plus/icons-vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useConsoleStore, type ConsoleSessionMeta } from '@/stores/consoles'
import { errorMessage } from '@/api'
import { useAppearanceStore } from '@/stores/appearance'
import { ConsoleWriter } from '@/utils/console-writer'
import VncView from './VncView.vue'
import GuacView from './GuacView.vue'

const store = useConsoleStore()
const appearance = useAppearanceStore()

const panes = new Map<string, HTMLElement>()
const terms = new Map<string, { term: Terminal; fit: FitAddon; writer: ConsoleWriter }>()
const dockEl = ref<HTMLElement | null>(null)
let offData: (() => void) | null = null
let offExit: (() => void) | null = null

const dragging = ref(false)
const reconnecting = ref(false)
const received = ref<Record<string, boolean>>({})
let startY = 0
let startHeight = 0

const activeSession = computed(() => store.activeSession)
const activeClosed = computed(() => activeSession.value?.status === 'closed')
const activeWaiting = computed(
  () => !!activeSession.value && !activeClosed.value && !received.value[activeSession.value.id]
)


function bindPane(id: string, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLElement) panes.set(id, el)
  else panes.delete(id)
}

function isTerminal(session: ConsoleSessionMeta): boolean {
  return session.transport !== 'vnc' && session.transport !== 'rdp'
}

function ensureTerminal(session: ConsoleSessionMeta): void {
  if (!isTerminal(session) || terms.has(session.id)) return
  const host = panes.get(session.id)
  if (!host) return
  const term = new Terminal({
    cursorBlink: true,
    cursorStyle: 'bar',
    fontSize: appearance.termFontSize,
    lineHeight: 1.25,
    fontFamily: appearance.monoStack,
    scrollback: 3000,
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
  term.onData((data) => {
    window.eve.console.write(session.id, data)
  })
  const writer = new ConsoleWriter(term, appearance.termHighlight, session.vendorHint ?? null)
  terms.set(session.id, { term, fit, writer })
}

function disposeTerminal(id: string): void {
  const entry = terms.get(id)
  if (!entry) return
  entry.writer.dispose()
  try {
    entry.term.dispose()
  } catch {
    /* 忽略销毁异常 */
  }
  terms.delete(id)
  panes.delete(id)
}

function syncTerminals(ids: string[]): void {
  for (const id of [...terms.keys()]) {
    if (!ids.includes(id)) disposeTerminal(id)
  }
  for (const id of ids) {
    const session = store.sessions.find((item) => item.id === id)
    if (session) ensureTerminal(session)
  }
}

function fitActive(): void {
  if (!store.visible || !store.activeId) return
  const entry = terms.get(store.activeId)
  if (!entry || !activeSession.value || !isTerminal(activeSession.value)) return
  try {
    entry.fit.fit()
  } catch {
    /* 容器不可见时忽略 */
  }
  entry.term.focus()
}

// 外观（主题 / 字体 / 字号）变化时同步到已打开的终端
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
        /* 容器不可见时忽略 */
      }
    }
  }
)

watch(
  () => store.sessions.map((session) => session.id),
  async (ids) => {
    await nextTick()
    syncTerminals(ids)
    const alive = new Set(ids)
    const stale = Object.keys(received.value).filter((id) => !alive.has(id))
    if (stale.length) {
      const next = { ...received.value }
      for (const id of stale) delete next[id]
      received.value = next
    }
    fitActive()
  },
  { immediate: true, flush: 'post' }
)

watch(
  () => [store.activeId, store.visible],
  async () => {
    await nextTick()
    fitActive()
  }
)

function onResizeStart(event: PointerEvent): void {
  dragging.value = true
  startY = event.clientY
  startHeight = store.height
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeEnd, { once: true })
  event.preventDefault()
}

function onResizeMove(event: PointerEvent): void {
  const parentHeight = dockEl.value?.parentElement?.clientHeight ?? window.innerHeight
  // 底栏现在是覆盖在内容之上的浮层：最多覆盖到顶栏下方，避免整页被遮住
  const max = Math.max(180, Math.min(Math.floor(window.innerHeight * 0.68), parentHeight - 72))
  const next = Math.max(160, Math.min(max, startHeight + (startY - event.clientY)))
  store.setHeight(next)
}

function onResizeEnd(): void {
  dragging.value = false
  window.removeEventListener('pointermove', onResizeMove)
  void nextTick(() => fitActive())
}

async function detachActive(): Promise<void> {
  const session = activeSession.value
  if (!session) return
  const res = await window.eve.openConsoleWindow({
    nodeId: session.nodeId,
    nodeName: session.nodeName,
    url: session.url,
    path: session.path,
    vendorHint: session.vendorHint,
    kind: session.kind,
    consoleType: session.consoleType,
    eveHost: session.eveHost
  })
  if (!res.ok) {
    ElMessage.error(res.error.message)
    return
  }
  store.remove(session.id)
}

async function reconnect(): Promise<void> {
  const session = activeSession.value
  if (!session || reconnecting.value) return
  reconnecting.value = true
  try {
    await store.reconnect(session.id)
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    reconnecting.value = false
  }
}

onMounted(() => {
  offData = window.eve.console.onData(({ sessionId, data }) => {
    terms.get(sessionId)?.writer.write(data)
    // 只有真正输出可见字符才隐藏「正在连接」提示，避免纯控制序列让空终端只剩一个光标
    const visible = String(data || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    if (/[\x21-\x7e]/.test(visible) && !received.value[sessionId]) {
      received.value = { ...received.value, [sessionId]: true }
    }
  })
  offExit = window.eve.console.onExit(({ sessionId, reason }) => {
    store.markClosed(sessionId, reason)
    const entry = terms.get(sessionId)
    if (entry) {
      entry.writer.writeRaw(`\r\n\x1b[38;5;214m[连接已断开${reason ? `：${reason}` : ''}]\x1b[0m\r\n`)
    }
  })
})

onBeforeUnmount(() => {
  offData?.()
  offExit?.()
  for (const id of [...terms.keys()]) disposeTerminal(id)
  store.closeAll()
})
</script>

<template>
  <section
    v-show="store.visible && store.sessions.length"
    ref="dockEl"
    class="console-dock"
    :style="{ height: `${store.height}px` }"
    aria-label="节点控制台"
  >
    <div
      class="dock-resizer"
      :class="{ active: dragging }"
      title="拖动调整控制台高度"
      @pointerdown="onResizeStart"
    ></div>

    <header class="dock-head">
      <div class="dock-title">
        <el-icon><Monitor /></el-icon>
        <span>控制台</span>
        <i>{{ store.sessions.length }}</i>
      </div>

      <div class="dock-tabs" role="tablist">
        <el-button
          v-for="session in store.sessions"
          :key="session.id"
          class="dock-tab"
          :class="{ active: session.id === store.activeId, closed: session.status === 'closed' }"
          role="tab"
          :aria-selected="session.id === store.activeId"
          :title="session.nodeName"
          @click="store.setActive(session.id)"
        >
          <i class="tab-dot" :class="session.status === 'connected' ? 'on' : 'off'"></i>
          <span class="tab-name ellipsis">{{ session.nodeName }}</span>
          <span class="tab-close" role="button" title="关闭标签" @click.stop="store.remove(session.id)">
            <el-icon><Close /></el-icon>
          </span>
        </el-button>
      </div>

      <div class="dock-actions">
        <el-button
          class="dock-icon-btn"
          text
          circle
          title="弹出为独立窗口"
          :disabled="!activeSession"
          @click="detachActive"
        >
          <el-icon><TopRight /></el-icon>
        </el-button>
        <el-button class="dock-icon-btn" text circle title="收起控制台" @click="store.setVisible(false)">
          <el-icon><ArrowDown /></el-icon>
        </el-button>
        <el-button class="dock-icon-btn" text circle title="关闭全部控制台" @click="store.closeAll()">
          <el-icon><Delete /></el-icon>
        </el-button>
      </div>
    </header>

    <div class="dock-body">
      <template v-for="session in store.sessions" :key="session.id">
        <VncView
          v-if="session.transport === 'vnc' && session.id === store.activeId && session.connectUrl"
          :url="session.connectUrl"
          :node-name="session.nodeName"
        />
        <GuacView
          v-else-if="session.transport === 'rdp' && session.id === store.activeId && session.connectUrl"
          :url="session.connectUrl"
          :node-name="session.nodeName"
        />
        <div
          v-else-if="isTerminal(session)"
          v-show="session.id === store.activeId"
          class="terminal-pane"
          :ref="(el) => bindPane(session.id, el)"
        ></div>
      </template>

      <div v-if="activeWaiting && activeSession" class="waiting-hint">
        <span class="wait-dot" aria-hidden="true"></span>
        正在连接 {{ activeSession.nodeName }}…
      </div>

      <div v-if="activeClosed && activeSession" class="closed-overlay">
        <span class="ellipsis">连接已断开{{ activeSession.reason ? `：${activeSession.reason}` : '' }}</span>
        <el-button type="primary" size="small" :loading="reconnecting" @click="reconnect">重新连接</el-button>
      </div>
    </div>
  </section>

  <el-button
    v-show="!store.visible && store.sessions.length"
    class="console-fab"
    title="展开控制台"
    @click="store.setVisible(true)"
  >
    <el-icon><Monitor /></el-icon>
    <span>控制台</span>
    <i>{{ store.sessions.length }}</i>
    <el-icon class="up"><ArrowUp /></el-icon>
  </el-button>
</template>

<style scoped lang="scss">
.console-dock {
  /* 悬浮卡片覆盖在 .shell-main 底部：不改变拓扑画布的尺寸与视角，四边留白更轻盈 */
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 12px;
  display: flex;
  flex-direction: column;
  background: var(--console-bg);
  border: 1px solid var(--console-line);
  border-radius: 12px;
  box-shadow: 0 16px 42px rgba(6, 14, 28, 0.34), 0 0 0 1px rgba(255, 255, 255, 0.03) inset;
  z-index: 20;
  overflow: hidden;
}

.dock-resizer {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 7px;
  cursor: ns-resize;
  z-index: 3;

  &::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 2px;
    width: 40px;
    height: 3px;
    margin-left: -20px;
    border-radius: 999px;
    background: rgba(148, 178, 214, 0.32);
    opacity: 0.45;
    transition: opacity 0.15s ease, background 0.15s ease;
  }

  &:hover::after,
  &.active::after {
    opacity: 1;
    background: var(--console-accent);
  }
}

.dock-head {
  height: 42px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 10px 0 14px;
  background: var(--console-head);
  border-bottom: 1px solid var(--console-line);
}

.dock-title {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--console-text);
  letter-spacing: 0.3px;

  .el-icon {
    font-size: 15px;
    color: var(--console-accent);
  }

  i {
    font-style: normal;
    font-family: var(--font-mono);
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(94, 234, 212, 0.14);
    color: var(--console-accent);
  }
}

.dock-tabs {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: stretch;
  gap: 4px;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;

  &::-webkit-scrollbar {
    height: 0;
  }
}

.dock-tab {
  flex: none;
  max-width: 176px;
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

    &.on {
      background: #34d399;
    }

    &.off {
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
      background: rgba(255, 255, 255, 0.1);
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
    background: rgba(255, 255, 255, 0.07) !important;
    border-radius: 7px 7px 0 0 !important;

    &::after {
      left: 6px;
      right: 6px;
      background: var(--console-accent);
    }
  }

  &.closed .tab-name {
    color: #94a3b8;
    text-decoration: line-through;
    text-decoration-color: rgba(248, 113, 113, 0.6);
  }
}

.dock-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
}

.dock-icon-btn {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px;
  margin: 0 !important;
  padding: 0 !important;
  display: grid;
  place-items: center;
  border-radius: 8px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: #89a0bf !important;
  cursor: pointer;

  &:hover:not(:disabled) {
    color: #ffffff !important;
    background: rgba(255, 255, 255, 0.08) !important;
    border-color: rgba(148, 178, 214, 0.16) !important;
  }
}

.dock-body {
  flex: 1;
  min-height: 0;
  position: relative;
  background: var(--console-bg);
  padding: 8px 14px 10px;
}

.waiting-hint {
  position: absolute;
  left: 18px;
  top: 16px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--console-dim);
  pointer-events: none;

  .wait-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--console-accent);
    animation: dot-pulse 1.1s ease-in-out infinite;
  }
}

@keyframes dot-pulse {
  50% {
    opacity: 0.28;
  }
}

.terminal-pane {
  width: 100%;
  height: 100%;

  :deep(.xterm) {
    height: 100%;
    padding: 2px 0;
  }

  :deep(.xterm-viewport) {
    background-color: transparent !important;
  }
}

.closed-overlay {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 4;
  max-width: calc(100% - 40px);
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-radius: 11px;
  background: var(--console-panel);
  border: 1px solid rgba(248, 113, 113, 0.32);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.3);
  color: #fecaca;
  font-size: 12.5px;

  span {
    min-width: 0;
  }
}

.console-fab {
  position: absolute;
  right: 22px;
  bottom: 18px;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  height: 36px !important;
  margin: 0 !important;
  padding: 0 12px 0 13px !important;
  border-radius: 11px !important;
  border: 1px solid rgba(148, 178, 214, 0.22) !important;
  background: var(--console-head) !important;
  color: var(--console-text) !important;
  font-size: 12.5px !important;
  font-weight: 500 !important;
  box-shadow: 0 10px 26px rgba(8, 18, 34, 0.3);
  cursor: pointer;

  & > :deep(span) {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .el-icon {
    font-size: 15px;
    color: var(--console-accent);
  }

  i {
    font-style: normal;
    font-family: var(--font-mono);
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(94, 234, 212, 0.16);
    color: var(--console-accent);
  }

  .up {
    margin-left: 2px;
    color: #89a0bf;
  }

  &:hover {
    background: #13243c !important;
  }
}
</style>
