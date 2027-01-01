<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Guacamole from 'guacamole-common-js'
import { ElButton } from 'element-plus'
import { createEveGuacamoleTunnel } from '@/lib/eve-guacamole-tunnel'

const props = defineProps<{ url: string; nodeName?: string }>()
const emit = defineEmits<{ (e: 'reconnect'): void }>()

const host = ref<HTMLElement | null>(null)
const status = ref('正在连接 RDP…')
const failed = ref(false)
let client: Guacamole.Client | null = null
let resizeObserver: ResizeObserver | null = null
let closing = false

function dispose(): void {
  closing = true
  resizeObserver?.disconnect()
  resizeObserver = null
  try {
    client?.disconnect()
  } catch {
    /* 忽略断开异常 */
  }
  client = null
  closing = false
  if (host.value) host.value.replaceChildren()
}

function connect(): void {
  dispose()
  const el = host.value
  if (!el || !props.url) return
  failed.value = false
  status.value = `正在连接 ${props.nodeName || '节点'} · RDP…`
  const w = Math.max(640, el.clientWidth || 800)
  const h = Math.max(400, el.clientHeight || 500)
  const tunnel = createEveGuacamoleTunnel(props.url, w, h, 96)
  tunnel.onProgress = (msg) => {
    if (status.value.startsWith('正在')) status.value = msg
  }
  client = new Guacamole.Client(tunnel as never)
  const display = client.getDisplay().getElement()
  display.tabIndex = 0
  display.style.outline = 'none'
  display.style.overflow = 'hidden'
  const inner = display.firstElementChild as HTMLElement | null
  if (inner) inner.style.overflow = 'hidden'
  el.appendChild(display)

  const guacDisplay = client.getDisplay()
  const fit = (): void => {
    const cw = el.clientWidth
    const ch = el.clientHeight
    const gw = guacDisplay.getWidth()
    const gh = guacDisplay.getHeight()
    if (gw > 0 && gh > 0 && cw >= 200 && ch >= 200) {
      guacDisplay.scale(Math.min(cw / gw, ch / gh))
    }
  }
  client.onsync = fit
  resizeObserver = new ResizeObserver(() => {
    const cw = el.clientWidth
    const ch = el.clientHeight
    if (cw >= 200 && ch >= 200) client?.sendSize(cw, ch)
    fit()
  })
  resizeObserver.observe(el)

  const blockLayers = (): void => {
    if (!inner) return
    Array.from(inner.children).forEach((child) => {
      ;(child as HTMLElement).style.pointerEvents = 'none'
    })
  }
  blockLayers()
  let lastMouse: Guacamole.MouseState | null = null
  const mouse = new Guacamole.Mouse(display)
  mouse.onEach(['mousedown', 'mousemove', 'mouseup'], (e) => {
    lastMouse = (e as { state: Guacamole.MouseState }).state
    client?.sendMouseState(lastMouse)
  })
  display.addEventListener('mouseenter', () => {
    blockLayers()
    guacDisplay.showCursor(true)
  })
  display.addEventListener('mouseleave', () => {
    blockLayers()
    guacDisplay.showCursor(false)
    if (lastMouse) {
      client?.sendMouseState({
        x: lastMouse.x,
        y: lastMouse.y,
        left: false,
        middle: false,
        right: false,
        up: false,
        down: false
      })
    }
  })
  display.addEventListener('mousedown', () => display.focus())
  const keyboard = new Guacamole.Keyboard(display)
  keyboard.onkeydown = (keysym) => {
    client?.sendKeyEvent(1, keysym)
  }
  keyboard.onkeyup = (keysym) => {
    client?.sendKeyEvent(0, keysym)
  }
  client.onstatechange = (state) => {
    if (closing) return
    if (state === Guacamole.Client.State.CONNECTED) {
      failed.value = false
      status.value = ''
      display.focus()
    } else if (state === Guacamole.Client.State.DISCONNECTED) {
      failed.value = true
      status.value = 'RDP 连接已关闭'
    }
  }
  client.onerror = (e) => {
    if (closing) return
    status.value = `RDP 错误：${e?.message || '连接失败'}`
    failed.value = true
  }
  client.connect()
}

function retry(): void {
  failed.value = false
  emit('reconnect')
}

onMounted(connect)
watch(() => props.url, connect)
onBeforeUnmount(dispose)
</script>

<template>
  <div class="guac-view">
    <div v-if="status" class="guac-status">
      <span>{{ status }}</span>
      <el-button v-if="failed" size="small" @click="retry">重新连接</el-button>
    </div>
    <div ref="host" class="guac-host"></div>
  </div>
</template>

<style scoped lang="scss">
.guac-view {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: #0b1526;
}

.guac-host {
  width: 100%;
  height: 100%;
}

.guac-status {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 16px;
  text-align: center;
  font-size: 12.5px;
  color: var(--console-dim);
  pointer-events: none;

  .el-button {
    pointer-events: auto;
  }
}
</style>
