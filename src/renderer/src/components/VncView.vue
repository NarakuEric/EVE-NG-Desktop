<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import RFB from '@novnc/novnc'
import { ElMessageBox } from 'element-plus'

const props = defineProps<{ url: string; nodeName?: string }>()
const emit = defineEmits<{ (e: 'reconnect'): void }>()

const host = ref<HTMLElement | null>(null)
const status = ref('正在连接 VNC…')
const failed = ref(false)
let rfb: RFB | null = null
let closing = false

function dispose(): void {
  closing = true
  try {
    rfb?.disconnect()
  } catch {
    /* 忽略断开异常 */
  }
  rfb = null
  closing = false
}

function connect(): void {
  dispose()
  const el = host.value
  if (!el || !props.url) return
  el.replaceChildren()
  failed.value = false
  status.value = `正在连接 ${props.nodeName || '节点'} · VNC…`
  try {
    // 本地代理与 EVE 的 /console-ws 都透传原生 RFB 字节流，不需要协商 ws 子协议
    rfb = new RFB(el, props.url, { shared: true })
    rfb.scaleViewport = true
    rfb.resizeSession = true
    rfb.addEventListener('connect', () => {
      failed.value = false
      status.value = ''
    })
    rfb.addEventListener('disconnect', (evt: Event) => {
      if (closing) return
      const detail = (evt as CustomEvent<{ clean?: boolean }>).detail
      failed.value = true
      status.value = detail?.clean === false ? 'VNC 连接中断' : 'VNC 连接已关闭'
    })
    rfb.addEventListener('securityfailure', () => {
      failed.value = true
      status.value = 'VNC 安全协商失败，请检查节点控制台设置'
    })
    rfb.addEventListener('credentialsrequired', async () => {
      try {
        const password = await ElMessageBox.prompt('输入设备 VNC 连接密码', 'VNC 密码', {
          confirmButtonText: '连接',
          cancelButtonText: '取消',
          inputType: 'password',
          inputPlaceholder: 'VNC 密码'
        })
        rfb?.sendCredentials({ password: password.value || '' })
      } catch {
        dispose()
        failed.value = true
        status.value = '已取消 VNC 认证'
      }
    })
  } catch (err) {
    failed.value = true
    status.value = err instanceof Error ? err.message : '无法连接 VNC'
  }
}

function retry(): void {
  emit('reconnect')
}

onMounted(connect)
watch(() => props.url, connect)
onBeforeUnmount(dispose)
</script>

<template>
  <div class="vnc-view">
    <div v-if="status" class="vnc-status">
      <span>{{ status }}</span>
      <el-button v-if="failed" size="small" @click="retry">重新连接</el-button>
    </div>
    <div ref="host" class="vnc-host"></div>
  </div>
</template>

<style scoped lang="scss">
.vnc-view {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: #0b1526;
}

.vnc-host {
  width: 100%;
  height: 100%;

  :deep(.noVNC_container) {
    width: 100%;
    height: 100%;
  }

  :deep(canvas) {
    display: block;
  }
}

.vnc-status {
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
