<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import { Download, Expand, Fold, InfoFilled, Refresh, SwitchButton } from '@element-plus/icons-vue'
import { useSessionStore } from '@/stores/session'
import { useWorkspaceStore } from '@/stores/workspace'
import { useUiStore } from '@/stores/ui'
import { useUpdateStore } from '@/stores/update'
import SettingsPopover from './SettingsPopover.vue'

const session = useSessionStore()
const workspace = useWorkspaceStore()
const ui = useUiStore()
const update = useUpdateStore()
const spinning = ref(false)

const folderParts = computed(() => workspace.folderPath.split('/').filter(Boolean))

const labTitle = computed(() => {
  if (!workspace.labPath) return ''
  const meta = workspace.snapshot?.meta
  if (meta?.name) return meta.name
  return workspace.labPath.split('/').filter(Boolean).pop()?.replace(/\.unl$/i, '') ?? ''
})

const crumbTitle = computed(() => workspace.labPath || workspace.folderPath)

const version = computed(() => String(session.status.version ?? '').trim())

const metrics = computed(() => {
  const s = session.status
  const items: { label: string; value: string }[] = []
  const fmt = (raw: unknown): string | null => {
    if (raw === null || raw === undefined || raw === '') return null
    const num = Number(raw)
    if (!Number.isFinite(num)) return null
    return `${Math.max(0, Math.min(100, num)).toFixed(1)}%`
  }
  const cpu = fmt(s.cpu)
  const mem = fmt(s.mem)
  const disk = fmt(s.disk)
  if (cpu) items.push({ label: 'CPU', value: cpu })
  if (mem && Number(s.mem) <= 100) items.push({ label: '内存', value: mem })
  if (disk && Number(s.disk) <= 100) items.push({ label: '磁盘', value: disk })
  return items
})

const initial = computed(() => (session.displayName || '?').trim().slice(0, 1).toUpperCase())

const roleText = computed(() => {
  const role = session.user?.role || ''
  if (role === 'admin') return '管理员'
  if (role === 'editor') return '编辑者'
  if (role === 'user') return '用户'
  return role || '已连接'
})

async function refreshStatus(): Promise<void> {
  if (spinning.value) return
  spinning.value = true
  try {
    await session.refreshStatus()
  } finally {
    window.setTimeout(() => {
      spinning.value = false
    }, 450)
  }
}

async function logout(): Promise<void> {
  try {
    await ElMessageBox.confirm('断开与 EVE-NG 服务器的连接并返回登录页？', '断开连接', {
      confirmButtonText: '断开',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }
  await session.logout()
}
</script>

<template>
  <header class="topbar">
    <div class="tb-left">
      <el-button
        class="icon-btn sidebar-btn"
        :class="{ collapsed: ui.sidebarCollapsed }"
        text
        circle
        :title="ui.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'"
        :aria-label="ui.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'"
        @click="ui.toggleSidebar()"
      >
        <el-icon>
          <Expand v-if="ui.sidebarCollapsed" />
          <Fold v-else />
        </el-icon>
      </el-button>
      <div class="crumb" :title="crumbTitle">
        <span class="root">实验库</span>
        <template v-for="(part, index) in folderParts" :key="`${part}-${index}`">
          <span class="sep">/</span>
          <span class="part">{{ part }}</span>
        </template>
        <template v-if="labTitle">
          <span class="sep">/</span>
          <b class="current">{{ labTitle }}</b>
        </template>
      </div>
    </div>

    <div class="tb-right">
      <div v-if="version" class="metric version" title="EVE-NG 服务器版本">
        <span class="live-dot" aria-hidden="true"></span>
        <span class="label">EVE-NG</span>
        <b>{{ version }}</b>
      </div>
      <div v-for="item in metrics" :key="item.label" class="metric">
        <span class="label">{{ item.label }}</span>
        <b>{{ item.value }}</b>
      </div>
      <el-button class="icon-btn" text circle title="刷新服务器状态" @click="refreshStatus">
        <el-icon :class="{ spinning }"><Refresh /></el-icon>
      </el-button>
      <el-badge :is-dot="update.available" :hidden="!update.available" class="update-badge">
        <el-button
          class="icon-btn update-btn"
          :class="{ 'has-update': update.available }"
          text
          circle
          :title="update.available ? `更新中心：发现新版本 v${update.availableVersion}` : '更新中心（检查 GitHub Releases）'"
          @click="update.openCenter()"
        >
          <el-icon><Download /></el-icon>
        </el-button>
      </el-badge>
      <el-button class="icon-btn about-btn" text circle title="关于 EVE-NG Desktop" @click="update.openAbout()">
        <el-icon><InfoFilled /></el-icon>
      </el-button>
      <SettingsPopover />
      <span class="divider" aria-hidden="true"></span>
      <div class="user">
        <span class="avatar" aria-hidden="true">{{ initial }}</span>
        <div class="user-meta">
          <b class="ellipsis">{{ session.displayName }}</b>
          <span>{{ roleText }}</span>
        </div>
      </div>
      <el-button class="icon-btn danger" text circle title="断开连接" @click="logout">
        <el-icon><SwitchButton /></el-icon>
      </el-button>
    </div>
  </header>
</template>

<style scoped lang="scss">
.topbar {
  height: 56px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 0 20px 0 24px;
  background: var(--panel-glass);
  border-bottom: 1px solid var(--line);
  backdrop-filter: blur(10px);
}

.tb-left {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 10px;
}

.sidebar-btn {
  color: var(--text-2);
  background: var(--panel-3);
  border-color: var(--line);

  &.collapsed {
    color: var(--primary-deep);
    background: var(--primary-soft);
    border-color: var(--primary-border);
  }

  &:hover {
    color: var(--primary);
    background: var(--hover);
    border-color: var(--primary-border);
  }
}

.crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;

  .root {
    flex: none;
  }

  .sep {
    color: var(--line-strong);
    flex: none;
  }

  .part {
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-2);
  }

  .current {
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text);
    font-weight: 600;
  }
}

.tb-right {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: none;
}

.metric {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;

  b {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 600;
    color: var(--text-2);
  }

  &.version b {
    font-family: var(--font-sans);
    color: var(--text);
  }

  .label {
    font-size: 11.5px;
  }
}

.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #22c55e;
  box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.15);
}

.update-badge {
  display: inline-flex;
  align-items: center;

  :deep(.el-badge__content.is-dot) {
    top: 5px;
    right: 6px;
    width: 7px;
    height: 7px;
    border: 1.5px solid var(--panel);
    padding: 0;
    background: var(--el-color-danger);
  }
}

.update-btn.has-update {
  color: var(--primary) !important;
  background: var(--primary-soft) !important;
  border-color: var(--primary-border) !important;
}

.icon-btn {
  width: 30px !important;
  height: 30px !important;
  min-width: 30px;
  margin: 0 !important;
  padding: 0 !important;
  display: grid;
  place-items: center;
  border-radius: 9px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: var(--text-3) !important;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover {
    color: var(--primary) !important;
    background: var(--hover) !important;
    border-color: var(--primary-border) !important;
  }

  &.danger:hover {
    color: var(--danger-text) !important;
    background: var(--danger-bg) !important;
    border-color: var(--danger-line) !important;
  }

  .spinning {
    animation: spin 0.8s linear infinite;
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.divider {
  width: 1px;
  height: 22px;
  background: var(--line);
}

.user {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;

  .avatar {
    width: 30px;
    height: 30px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    font-size: 12.5px;
    font-weight: 600;
    color: #ffffff;
    background: linear-gradient(140deg, #3b6cf6, #2a9d8f);
  }

  .user-meta {
    display: flex;
    flex-direction: column;
    line-height: 1.3;
    max-width: 110px;

    b {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text);
    }

    span {
      font-size: 11px;
      color: var(--text-3);
    }
  }
}

@media (max-width: 1280px) {
  .metric:not(.version) {
    display: none;
  }
}
</style>
