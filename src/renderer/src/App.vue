<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import { useWorkspaceStore } from '@/stores/workspace'
import { useUpdateStore } from '@/stores/update'
import LoginView from '@/components/LoginView.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import AppTopbar from '@/components/AppTopbar.vue'
import DashboardHome from '@/components/DashboardHome.vue'
import LabWorkspace from '@/components/LabWorkspace.vue'
import ConsoleWindow from '@/components/ConsoleWindow.vue'
import AboutDialog from '@/components/AboutDialog.vue'
import UpdateCenterDialog from '@/components/UpdateCenterDialog.vue'
import DockCapsule from '@/components/DockCapsule.vue'
import { useCapsuleStore, type CapsuleItem } from '@/stores/capsule'

const isConsoleWindow = new URLSearchParams(window.location.search).get('mode') === 'console'

const session = useSessionStore()
const workspace = useWorkspaceStore()
const update = useUpdateStore()
const capsule = useCapsuleStore()
let offUpsert: (() => void) | null = null
let offRemove: (() => void) | null = null

onMounted(() => {
  void session.bootstrap()
  if (!isConsoleWindow) {
    update.init()
    offUpsert = window.eve.capsule.onUpsert((item) => capsule.upsert(item as CapsuleItem))
    offRemove = window.eve.capsule.onRemove((id) => capsule.remove(id as CapsuleItem['id']))
  }
})

onBeforeUnmount(() => {
  offUpsert?.()
  offRemove?.()
})

watch(
  () => session.loggedIn,
  (loggedIn) => {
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
        </div>
      </div>
    </Transition>
    <DockCapsule />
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
