<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowLeft, Fold, Folder, Monitor, Refresh, Search } from '@element-plus/icons-vue'
import BrandMark from './BrandMark.vue'
import { parentPath, useWorkspaceStore } from '@/stores/workspace'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

const workspace = useWorkspaceStore()
const session = useSessionStore()
const ui = useUiStore()
const search = ref('')
const version = ref(__BUILD_META__.version)
const openedLabs = ref<string[]>([])
let offLabListChanged: (() => void) | null = null

onMounted(async () => {
  try {
    version.value = (await window.eve.app.info()).version
  } catch {
    /* 保留默认 */
  }
  try {
    openedLabs.value = await window.eve.labWindow.list()
  } catch {
    openedLabs.value = []
  }
  offLabListChanged = window.eve.labWindow.onChanged((paths) => {
    openedLabs.value = paths
  })
})

onBeforeUnmount(() => {
  offLabListChanged?.()
})

const keyword = computed(() => search.value.trim().toLowerCase())

const filteredFolders = computed(() =>
  workspace.folders.filter((folder) => folder.name.toLowerCase().includes(keyword.value))
)

const filteredLabs = computed(() =>
  workspace.labs.filter((lab) => lab.file.toLowerCase().includes(keyword.value))
)

const segments = computed(() => {
  const parts = workspace.folderPath.split('/').filter(Boolean)
  const list: { label: string; path: string }[] = [{ label: '根目录', path: '/' }]
  let acc = ''
  for (const part of parts) {
    acc += `/${part}`
    list.push({ label: part, path: acc })
  }
  return list
})

function labTitle(file: string): string {
  return file.replace(/\.unl$/i, '')
}

function goUp(): void {
  void workspace.openFolder(parentPath(workspace.folderPath))
}

function openFolder(path: string): void {
  void workspace.openFolder(path)
}

function openLab(path: string): void {
  void window.eve.labWindow.open(path)
}

function isLabOpened(path: string): boolean {
  return openedLabs.value.some((p) => p.replace(/\/+$/, '').toLowerCase() === path.replace(/\/+$/, '').toLowerCase())
}

function refresh(): void {
  void workspace.refreshFolder()
}
</script>

<template>
  <aside class="sidebar" :class="{ collapsed: ui.sidebarCollapsed }">
    <div class="sb-inner">
      <div class="sb-brand">
        <span class="mark" aria-hidden="true">
          <BrandMark :size="34" />
        </span>
        <div class="brand-text">
          <b>EVE-NG Desktop</b>
          <span>实验桌面工作台</span>
        </div>
        <el-button class="sb-collapse" text circle title="收起侧边栏" aria-label="收起侧边栏" @click="ui.toggleSidebar()">
          <el-icon><Fold /></el-icon>
        </el-button>
      </div>

      <div class="sb-server">
        <span class="pulse" aria-hidden="true"></span>
        <div class="server-text">
          <b class="ellipsis" :title="session.profile.url">{{ session.serverHost }}</b>
          <span class="ellipsis">
            {{ session.user?.role === 'admin' ? '管理员' : session.user?.role || '用户' }} · {{ session.displayName }}
          </span>
        </div>
      </div>

      <div class="sb-head">
        <span class="title">实验库</span>
        <el-button class="icon-btn" text circle title="刷新目录" :disabled="workspace.folderLoading" @click="refresh">
          <el-icon :class="{ spinning: workspace.folderLoading }"><Refresh /></el-icon>
        </el-button>
      </div>

      <div class="sb-path">
        <el-button
          v-if="workspace.folderPath !== '/'"
          class="up-btn"
          text
          circle
          :icon="ArrowLeft"
          title="上一级"
          @click="goUp"
        />
        <div class="crumbs">
          <template v-for="(seg, index) in segments" :key="seg.path">
            <span v-if="index > 0" class="sep">/</span>
            <el-button
              class="crumb"
              :class="{ current: index === segments.length - 1 }"
              text
              :title="seg.path"
              @click="openFolder(seg.path)"
            >
              {{ seg.label }}
            </el-button>
          </template>
        </div>
      </div>

      <div class="sb-search">
        <el-input v-model="search" size="small" placeholder="筛选文件夹与实验" :prefix-icon="Search" clearable />
      </div>

      <div class="sb-list">
        <div
          v-if="workspace.folderLoading && !workspace.folders.length && !workspace.labs.length"
          class="sb-state"
        >
          <span class="loader" aria-hidden="true"></span>
          正在读取目录…
        </div>
        <div v-else-if="workspace.folderError" class="sb-state error">
          <p>{{ workspace.folderError }}</p>
          <el-button class="retry" size="small" @click="refresh">重新加载</el-button>
        </div>
        <template v-else>
          <div v-if="!filteredFolders.length && !filteredLabs.length" class="sb-state empty">
            <p>{{ keyword ? '没有匹配的结果' : '此目录暂无内容' }}</p>
            <small v-if="!keyword">实验可在 EVE-NG 网页端创建后刷新</small>
          </div>
          <template v-if="filteredFolders.length">
            <div class="group-label">文件夹 · {{ filteredFolders.length }}</div>
            <el-button
              v-for="folder in filteredFolders"
              :key="folder.path"
              class="sb-item folder"
              :title="folder.path"
              @click="openFolder(folder.path)"
            >
              <el-icon><Folder /></el-icon>
              <span class="name ellipsis">{{ folder.name }}</span>
            </el-button>
          </template>
          <template v-if="filteredLabs.length">
            <div class="group-label">实验 · {{ filteredLabs.length }}</div>
            <el-button
              v-for="lab in filteredLabs"
              :key="lab.path"
              class="sb-item lab"
              :class="{ active: isLabOpened(lab.path), opened: isLabOpened(lab.path) }"
              :title="isLabOpened(lab.path) ? `${lab.path}（已打开，点击切换到其窗口）` : `${lab.path}（在新窗口打开）`"
              @click="openLab(lab.path)"
            >
              <el-icon><Monitor /></el-icon>
              <span class="name ellipsis">{{ labTitle(lab.file) }}</span>
              <span v-if="isLabOpened(lab.path)" class="lab-opened">已打开</span>
              <span v-else class="lab-ext">.unl</span>
            </el-button>
          </template>
        </template>
      </div>

      <div class="sb-foot">
        <span>实验与节点请在 EVE-NG 网页端创建</span>
        <span class="ver">v{{ version }}</span>
      </div>
    </div>
  </aside>
</template>

<style scoped lang="scss">
.sidebar {
  width: 290px;
  flex: none;
  height: 100%;
  overflow: hidden;
  color: var(--side-text);
  background:
    radial-gradient(420px 260px at 0% 0%, var(--side-glow), transparent 70%),
    var(--side-bg);
  border-right: 1px solid var(--side-border);
  transition:
    width 0.24s cubic-bezier(0.4, 0, 0.2, 1),
    border-color 0.2s ease,
    background 0.2s ease,
    color 0.2s ease;

  &.collapsed {
    width: 0;
    border-right-color: transparent;
  }

  .sb-inner {
    width: 290px;
    height: 100%;
    display: flex;
    flex-direction: column;
  }
}

.sb-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 20px 14px 16px 18px;

  .sb-collapse {
    flex: none;
    margin: 0 0 0 auto !important;
    width: 26px !important;
    height: 26px !important;
    min-width: 26px;
    padding: 0 !important;
    display: grid;
    place-items: center;
    border-radius: 8px !important;
    border: 1px solid transparent !important;
    background: transparent !important;
    color: var(--side-text-2) !important;
    cursor: pointer;
    transition: all 0.15s ease;

    .el-icon {
      font-size: 16px;
    }

    &:hover {
      color: var(--side-hover-text) !important;
      background: var(--side-hover-bg) !important;
      border-color: var(--side-hover-border) !important;
    }
  }

  .mark {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
  }

  .brand-text {
    display: flex;
    flex-direction: column;
    line-height: 1.3;

    b {
      font-size: 15px;
      font-weight: 600;
      color: var(--side-text-strong);
      letter-spacing: 0.2px;
    }

    span {
      font-size: 11.5px;
      color: var(--side-text-2);
      letter-spacing: 0.6px;
    }
  }
}

.sb-server {
  margin: 0 14px 6px;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  border-radius: 12px;
  background: var(--side-card-bg);
  border: 1px solid var(--side-card-border);

  .pulse {
    width: 9px;
    height: 9px;
    flex: none;
    border-radius: 50%;
    background: var(--side-status);
    box-shadow: 0 0 0 4px var(--side-status-ring);
  }

  .server-text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.35;

    b {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--side-text-strong);
    }

    span {
      font-size: 11.5px;
      color: var(--side-text-2);
    }
  }
}

.sb-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px 8px;

  .title {
    font-size: 11.5px;
    letter-spacing: 2px;
    color: var(--side-text-3);
    font-weight: 600;
  }
}

.icon-btn {
  display: grid;
  place-items: center;
  width: 26px !important;
  height: 26px !important;
  min-width: 26px;
  margin: 0 !important;
  padding: 0 !important;
  border-radius: 8px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: var(--side-text-2) !important;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover:not(:disabled) {
    color: var(--side-hover-text) !important;
    background: var(--side-hover-bg) !important;
    border-color: var(--side-hover-border) !important;
  }

  &:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .spinning {
    animation: spin 0.9s linear infinite;
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.sb-path {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 14px 8px;

  .up-btn {
    width: 24px !important;
    height: 24px !important;
    min-width: 24px;
    margin: 0 !important;
    padding: 0 !important;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 7px !important;
    border: 1px solid var(--side-card-border) !important;
    background: var(--side-card-bg) !important;
    color: var(--side-text-2) !important;
    cursor: pointer;

    &:hover {
      color: var(--side-hover-text) !important;
      background: var(--side-hover-bg) !important;
    }
  }

  .crumbs {
    min-width: 0;
    flex: 1;
    display: flex;
    align-items: center;
    gap: 3px;
    overflow: hidden;
    white-space: nowrap;
    font-size: 12px;
    color: var(--side-text-3);
  }

  .sep {
    color: var(--side-text-3);
    flex: none;
    opacity: 0.7;
  }

  .crumb {
    height: auto !important;
    min-width: 0;
    margin: 0 !important;
    border: 0 !important;
    border-radius: 5px !important;
    background: transparent !important;
    padding: 2px 3px !important;
    color: var(--side-text-2) !important;
    font-size: 12px !important;
    font-weight: 400 !important;
    cursor: pointer;
    max-width: 108px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;

    &:hover {
      color: var(--side-hover-text) !important;
      background: var(--side-hover-bg) !important;
    }

    &.current {
      color: var(--side-text-strong) !important;
      font-weight: 600 !important;
    }
  }
}

.sb-search {
  padding: 0 14px 8px;

  :deep(.el-input__wrapper) {
    background: var(--side-input-bg);
    box-shadow: 0 0 0 1px var(--side-input-border) inset;
    border-radius: 9px;
    height: 32px;

    &.is-focus {
      box-shadow: 0 0 0 1px var(--side-input-focus) inset;
    }
  }

  :deep(.el-input__inner) {
    color: var(--side-input-text);
    font-size: 12.5px;

    &::placeholder {
      color: var(--side-input-placeholder);
    }
  }

  :deep(.el-input__prefix),
  :deep(.el-input__suffix) {
    color: var(--side-text-3);
  }
}

.sb-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 10px 12px;

  &::-webkit-scrollbar-thumb {
    background: var(--side-scroll-thumb);
  }
}

.group-label {
  padding: 12px 8px 6px;
  font-size: 11px;
  letter-spacing: 1.2px;
  color: var(--side-text-3);
  font-weight: 600;
}

.sb-item {
  width: 100%;
  height: auto !important;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 9px;
  padding: 8px 10px !important;
  margin: 0 0 2px !important;
  border: 0 !important;
  border-radius: 9px !important;
  background: transparent !important;
  color: var(--side-text) !important;
  font-size: 13px !important;
  font-weight: 400 !important;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;

  & > :deep(span) {
    display: contents;
  }

  .el-icon {
    font-size: 16px;
    color: var(--side-icon);
    flex: none;
  }

  .name {
    flex: 1;
    min-width: 0;
  }

  .lab-ext {
    flex: none;
    font-size: 10.5px;
    color: var(--side-text-3);
    font-family: var(--font-mono);
  }

  .lab-opened {
    flex: none;
    font-size: 10px;
    line-height: 1;
    padding: 3px 5px;
    border-radius: 5px;
    color: var(--primary);
    background: var(--primary-soft);
    border: 1px solid var(--primary-border);
  }

  &:hover {
    background: var(--side-hover-bg) !important;
    color: var(--side-hover-text) !important;

    .el-icon {
      color: var(--side-text-strong);
    }
  }

  &.folder .el-icon {
    color: var(--side-folder-icon);
  }

  &.lab .el-icon {
    color: var(--side-lab-icon);
  }

  &.active,
  &.active:hover {
    background: var(--side-active-bg) !important;
    color: var(--side-active-text) !important;
    box-shadow: inset 2px 0 0 var(--side-accent);

    .el-icon {
      color: var(--side-accent);
    }

    .lab-ext {
      color: var(--side-text-2);
    }
  }
}

.sb-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 28px 12px;
  font-size: 12.5px;
  color: var(--side-text-2);
  text-align: center;

  small {
    font-size: 11.5px;
    color: var(--side-text-3);
  }

  &.error p {
    color: var(--side-error-text);
    line-height: 1.6;
    word-break: break-word;
  }

  .retry {
    margin-top: 4px !important;
    padding: 5px 12px !important;
    height: auto !important;
    border-radius: 8px !important;
    border: 1px solid var(--side-card-border) !important;
    background: var(--side-card-bg) !important;
    color: var(--side-text-strong) !important;
    font-size: 12px !important;
    cursor: pointer;

    &:hover {
      background: var(--side-hover-bg) !important;
    }
  }
}

.loader {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid var(--side-card-border);
  border-top-color: var(--side-accent);
  animation: spin 0.8s linear infinite;
}

.sb-foot {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--side-border);
  font-size: 11px;
  color: var(--side-text-3);

  .ver {
    font-family: var(--font-mono);
    flex: none;
  }
}
</style>
