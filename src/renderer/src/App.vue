<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useSessionStore } from '@/stores/session'
import { useWorkspaceStore } from '@/stores/workspace'
import { useConsoleStore } from '@/stores/consoles'
import { useUpdateStore } from '@/stores/update'
import LoginView from '@/components/LoginView.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import AppTopbar from '@/components/AppTopbar.vue'
import DashboardHome from '@/components/DashboardHome.vue'
import LabWorkspace from '@/components/LabWorkspace.vue'
import ConsoleDock from '@/components/ConsoleDock.vue'
import ConsoleWindow from '@/components/ConsoleWindow.vue'
import AboutDialog from '@/components/AboutDialog.vue'
import UpdateCenterDialog from '@/components/UpdateCenterDialog.vue'

const isConsoleWindow = new URLSearchParams(window.location.search).get('mode') === 'console'

const session = useSessionStore()
const workspace = useWorkspaceStore()
const consoles = useConsoleStore()
const update = useUpdateStore()
let offRedock: (() => void) | null = null

onMounted(() => {
  void session.bootstrap()
  if (!isConsoleWindow) {
    // 启动后静默检查一次官方更新源，只用于顶栏更新红点；失败不打扰用户
    update.init()
    // 独立窗口里点「停靠回底栏」时，主进程把标签回传给主窗口，在这里重新在底栏打开
    offRedock = window.eve.windowConsole.onRedock((tab) => {
      void consoles
        .open({
          id: tab.nodeId,
          name: tab.nodeName,
          url: tab.url,
          path: tab.path,
          vendorHint: tab.vendorHint,
          kind: tab.kind,
          consoleType: tab.consoleType,
          eveHost: tab.eveHost
        })
        .catch((err) => ElMessage.error(err instanceof Error ? err.message : String(err)))
    })
  }
})

onBeforeUnmount(() => {
  offRedock?.()
  offRedock = null
})

watch(
  () => session.loggedIn,
  (loggedIn) => {
    if (loggedIn) {
      void workspace.initWorkspace()
    } else {
      workspace.reset()
      consoles.closeAll()
      update.dialogVisible = false
      update.aboutVisible = false
    }
  }
)
</script>

<template>
  <ConsoleWindow v-if="isConsoleWindow" />
  <div v-else-if="session.ready" class="app-root">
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
          <ConsoleDock />
        </div>
      </div>
    </Transition>
    <AboutDialog v-if="!isConsoleWindow" />
    <UpdateCenterDialog v-if="!isConsoleWindow" />
  </div>
  <div v-else class="boot-splash">
    <div class="boot-mark" aria-label="正在启动"></div>
  </div>
</template>

<style scoped lang="scss">
.shell-main {
  position: relative;
}
</style>
