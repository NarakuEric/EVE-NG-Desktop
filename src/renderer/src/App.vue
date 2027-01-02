<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import { useWorkspaceStore } from '@/stores/workspace'
import { useUiStore } from '@/stores/ui'
import { useTrafficStore } from '@/stores/traffic'
import type { ParsedPacket } from '@shared/packet-core'
import { useUpdateStore } from '@/stores/update'
import LoginView from '@/components/LoginView.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import AppTopbar from '@/components/AppTopbar.vue'
import DashboardHome from '@/components/DashboardHome.vue'
import LabWorkspace from '@/components/LabWorkspace.vue'
import ConsoleWindow from '@/components/ConsoleWindow.vue'
import CaptureDialog from '@/components/CaptureDialog.vue'
import AboutDialog from '@/components/AboutDialog.vue'
import UpdateCenterDialog from '@/components/UpdateCenterDialog.vue'
import DockCapsule from '@/components/DockCapsule.vue'
import { useCapsuleStore, type CapsuleItem } from '@/stores/capsule'
import type { SharedWorkspaceState } from '@shared/types'

const query = new URLSearchParams(window.location.search)
const mode = query.get('mode')
const isConsoleWindow = mode === 'console'
const isCaptureWindow = mode === 'capture'
const isLabWindow = mode === 'lab'
const labWindowPath = query.get('lab') || ''

const session = useSessionStore()
const workspace = useWorkspaceStore()
const ui = useUiStore()
const update = useUpdateStore()
const capsule = useCapsuleStore()
let offUpsert: (() => void) | null = null
let offRemove: (() => void) | null = null
let offWorkspaceSync: (() => void) | null = null
let offCaptureFlow: (() => void) | null = null
let offTrafficEnabled: (() => void) | null = null

function applySharedWorkspace(state: SharedWorkspaceState): void {
  workspace.labPath = String(state?.labPath ?? '')
  workspace.snapshot = (state?.snapshot as typeof workspace.snapshot) ?? null
}

function onMainDocPointerDown(event: MouseEvent): void {
  if (!ui.nodeCard.open) return
  const target = event.target as HTMLElement | null
  if (target?.closest?.('.inspector-floating')) return
  ui.closeNodeCard()
}

/** 独立控制台 / 报文捕获窗口：按下任意位置即请求主进程抬到 Z 序顶层 */
function onFloatingWindowMouseDown(): void {
  window.eve.window.bringToFront()
}

function registerWorkspaceListeners(): void {
  offUpsert = window.eve.capsule.onUpsert((item) => capsule.upsert(item as CapsuleItem))
  offRemove = window.eve.capsule.onRemove((id) => capsule.remove(id as CapsuleItem['id']))
  offCaptureFlow = window.eve.captureWindow.onFlow((payload) => {
    const traffic = useTrafficStore()
    if (!traffic.enabled) {
      traffic.enabled = true
      void traffic.sync()
    }
    traffic.onCapturedPacket(payload.nodeId, payload.ifaceId, {
      protocol: payload.protocol,
      appProtocol: payload.protocol,
      srcMac: payload.srcMac,
      dstMac: payload.dstMac,
      info: payload.info,
      tcpFlags: payload.tcpFlags,
      srcPort: payload.srcPort,
      dstPort: payload.dstPort,
      transport: payload.transport
    } as ParsedPacket)
  })
}

onMounted(() => {
  offTrafficEnabled = window.eve.traffic.onEnabled((enabled) => {
    const traffic = useTrafficStore()
    if (traffic.enabled !== enabled) {
      traffic.enabled = enabled
      void traffic.sync()
    }
  })
  if (isConsoleWindow || isCaptureWindow) {
    window.addEventListener('mousedown', onFloatingWindowMouseDown, true)
    if (isCaptureWindow) {
      offWorkspaceSync = window.eve.onWorkspaceSync(applySharedWorkspace)
      void window.eve.workspaceShared().then(applySharedWorkspace)
    }
    return
  }
  registerWorkspaceListeners()
  if (isLabWindow) {
    document.title = `${labWindowPath.split('/').filter(Boolean).pop()?.replace(/\.unl$/i, '') || '实验'} · EVE-NG Desktop`
    void session.bootstrap()
    void window.eve.sessionState().then((state) => {
      if (state.loggedIn) {
        session.user = state.user
        session.status = state.status
        session.loggedIn = true
      }
    })
    return
  }
  void session.bootstrap()
  update.init()
  document.addEventListener('mousedown', onMainDocPointerDown)
})

onBeforeUnmount(() => {
  offUpsert?.()
  offRemove?.()
  offWorkspaceSync?.()
  offCaptureFlow?.()
  offTrafficEnabled?.()
  window.removeEventListener('mousedown', onFloatingWindowMouseDown, true)
  document.removeEventListener('mousedown', onMainDocPointerDown)
})

watch(
  () => workspace.snapshot?.meta?.id,
  (labId) => {
    if (!isConsoleWindow && !isCaptureWindow && labId) void useTrafficStore().sync()
  }
)

watch(
  () => [workspace.labPath, workspace.snapshot] as const,
  ([labPath, snapshot]) => {
    if (!isConsoleWindow && !isCaptureWindow) {
      // Pinia 状态是 Proxy，跨 IPC 必须转成可结构化克隆的纯对象
      window.eve.workspaceShare({
        labPath,
        snapshot: snapshot ? JSON.parse(JSON.stringify(snapshot)) : null
      })
    }
  },
  { immediate: true }
)

watch(
  () => session.loggedIn,
  (loggedIn) => {
    if (isConsoleWindow || isCaptureWindow) return
    if (isLabWindow) {
      if (loggedIn && labWindowPath) void workspace.openLab(labWindowPath)
      else {
        workspace.reset()
        capsule.clear()
      }
      return
    }
    if (loggedIn) {
      void workspace.initWorkspace()
    } else {
      workspace.reset()
      capsule.clear()
      update.dialogVisible = false
      update.aboutVisible = false
    }
  }
)
</script>

<template>
  <ConsoleWindow v-if="isConsoleWindow" />
  <CaptureDialog v-else-if="isCaptureWindow" standalone />
  <div v-else-if="isLabWindow && session.ready" class="lab-window-root">
    <LabWorkspace v-if="workspace.labPath" />
    <DockCapsule />
  </div>
  <div v-else-if="!isLabWindow && session.ready" class="app-root">
    <Transition name="fade" mode="out-in">
      <LoginView v-if="!session.loggedIn" key="login" />
      <div v-else key="shell" class="shell">
        <AppSidebar />
        <div class="shell-main">
          <AppTopbar />
          <div class="shell-content">
            <LabWorkspace v-if="workspace.labPath" />
            <DashboardHome v-else />
          </div>
        </div>
      </div>
    </Transition>
    <DockCapsule />
    <AboutDialog />
    <UpdateCenterDialog />
  </div>
  <div v-else class="boot-splash">
    <div class="boot-mark" aria-label="正在启动"></div>
  </div>
</template>

<style scoped lang="scss">
.shell-main {
  position: relative;
}

.lab-window-root {
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
