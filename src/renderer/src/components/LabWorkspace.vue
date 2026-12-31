<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown, Collection, Delete, Download, Refresh, VideoPause, VideoPlay } from '@element-plus/icons-vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useTrafficStore } from '@/stores/traffic'
import { errorMessage } from '@/api'
import { configKeyOf } from '@shared/normalize'
import type { NodeAction } from '@shared/types'
import TopologyCanvas from './TopologyCanvas.vue'
import NodeInspector from './NodeInspector.vue'
import TrafficFilterDialog from './TrafficFilterDialog.vue'
import StartupConfigDialog from './StartupConfigDialog.vue'

const workspace = useWorkspaceStore()
const session = useSessionStore()
const ui = useUiStore()
const traffic = useTrafficStore()
const filterDialogVisible = ref(false)
const startupConfigDialogVisible = ref(false)

const meta = computed(() => workspace.snapshot?.meta ?? null)
const filename = computed(() => {
  if (meta.value?.filename) return meta.value.filename
  return workspace.labPath.split('/').filter(Boolean).pop() ?? ''
})

const summary = computed(() => {
  if (!workspace.totalNodes) return { text: '空实验', tone: 'idle' }
  if (workspace.startingNodes > 0) {
    return { text: `启动中 ${workspace.startingNodes} · 运行 ${workspace.runningNodes}`, tone: 'starting' }
  }
  if (workspace.runningNodes === workspace.totalNodes) return { text: '全部运行中', tone: 'running' }
  if (workspace.runningNodes === 0) return { text: '全部已停止', tone: 'idle' }
  return { text: `运行中 ${workspace.runningNodes} / ${workspace.totalNodes}`, tone: 'running' }
})

const descriptionText = computed(() => {
  const raw = (meta.value?.description ?? '').trim()
  if (!raw) return ''
  // EVE 自动写入的 "Image information：" + 镜像文件列表不在实验说明里展示
  if (/^Image information\s*[:：]/i.test(raw)) return ''
  return raw.replace(/\s+/g, ' ')
})

const allBusy = computed(() => Boolean(workspace.actionBusy))

const startDisabled = computed(
  () =>
    !workspace.totalNodes ||
    (workspace.runningNodes === workspace.totalNodes && workspace.startingNodes === 0) ||
    (allBusy.value && workspace.actionBusy !== 'all:start')
)

const stopDisabled = computed(
  () =>
    (workspace.runningNodes === 0 && workspace.startingNodes === 0) ||
    (allBusy.value && workspace.actionBusy !== 'all:stop')
)

const configSets = computed(() => workspace.snapshot?.configSets ?? [])
const presetBusy = computed(() => workspace.actionBusy === 'configset')

const currentPresetKey = computed(() => {
  if (!workspace.totalNodes) return ''
  const keys = new Set<string>()
  for (const node of workspace.snapshot?.nodes ?? []) keys.add(configKeyOf(node.config))
  return keys.size === 1 ? [...keys][0] : 'mixed'
})

function presetLabel(key: string): string {
  if (key === '1') return '默认（Default）'
  const hit = configSets.value.find((item) => String(item.id) === key)
  return hit ? hit.name : '启动配置 #' + key
}

const currentPresetLabel = computed(() => {
  if (presetBusy.value) return '切换中…'
  if (!workspace.totalNodes || currentPresetKey.value === 'mixed') return ''
  return presetLabel(currentPresetKey.value)
})

const presetItems = computed(() => [
  { key: '1', label: '默认（Default）' },
  ...configSets.value.map((item) => ({ key: String(item.id), label: item.name }))
])

async function onPresetCommand(command: string | number | object): Promise<void> {
  const key = String(command)
  if (!key || key === currentPresetKey.value || workspace.actionBusy) return
  const label = presetLabel(key)
  try {
    await ElMessageBox.confirm(
      `将全部 ${workspace.totalNodes} 个节点的启动配置切换为「${label}」。仅影响下次启动加载的配置。`,
      '切换启动配置',
      { confirmButtonText: '切换启动配置', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  try {
    const message = await workspace.applyConfigSet(key)
    ElMessage.success((message || '已切换启动配置') + '：' + label + '（已运行节点需擦除配置并重启后生效）')
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

async function refreshAll(): Promise<void> {
  await workspace.loadLabSnapshot()
  if (workspace.labError) {
    if (!session.loggedIn) return
    ElMessage.error(workspace.labError)
  }
}

async function runAll(action: NodeAction): Promise<void> {
  if (workspace.actionBusy) return
  if (action === 'start' && workspace.totalNodes > 4) {
    try {
      await ElMessageBox.confirm(
        `将启动全部 ${workspace.totalNodes} 个节点，可能占用大量 CPU 与内存，耗时取决于镜像大小。`,
        '启动全部节点',
        { confirmButtonText: '全部启动', cancelButtonText: '取消', type: 'info' }
      )
    } catch {
      return
    }
  }
  if (action === 'wipe') {
    try {
      await ElMessageBox.confirm(
        '将停止并擦除所有节点的运行配置与数据，不可撤销；实验启动配置不受影响。',
        '擦除全部节点配置（Wipe）',
        { confirmButtonText: '擦除全部', cancelButtonText: '取消', type: 'warning' }
      )
    } catch {
      return
    }
  }
  try {
    const message = await workspace.nodeAction(action)
    const successText: Record<NodeAction, string> = {
      start: '已发送全部启动指令',
      stop: '已发送全部停止指令',
      wipe: '已擦除全部节点配置（下次启动按启动配置重新加载）',
      export: '已将全部节点配置导出到实验文件'
    }
    ElMessage.success(message || successText[action])
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

function onMore(command: string | number | object): void {
  if (command === 'export' || command === 'wipe') {
    void runAll(command)
  } else if (command === 'filters') {
    filterDialogVisible.value = true
  } else if (command === 'configs') {
    startupConfigDialogVisible.value = true
  }
}
</script>

<template>
  <div class="lab-workspace">
    <header class="lab-head">
      <div class="lab-info">
        <p class="eyebrow">
          LABORATORY <span class="sep">·</span>
          <span class="mono filename" :title="workspace.labPath">{{ filename }}</span>
        </p>
        <div class="title-row">
          <h1 class="ellipsis" :title="meta?.name">{{ meta?.name || '正在读取实验…' }}</h1>
          <span class="summary-pill" :class="summary.tone">
            <i class="status-dot" :class="summary.tone === 'running' ? 'st-2' : summary.tone === 'starting' ? 'st-1' : ''"></i>
            {{ summary.text }}
          </span>
          <div class="chips">
            <span class="chip">节点 <b>{{ workspace.totalNodes }}</b></span>
            <span class="chip">链路 <b>{{ workspace.totalLinks }}</b></span>
            <span class="chip">网络 <b>{{ workspace.totalNetworks }}</b></span>
          </div>
        </div>
        <p v-if="descriptionText" class="lab-desc ellipsis" :title="descriptionText">
          {{ descriptionText }}
          <template v-if="meta?.author"><span class="sep">·</span>{{ meta.author }}</template>
        </p>
      </div>

      <div class="lab-actions">
        <el-dropdown
          trigger="click"
          :disabled="!workspace.totalNodes || (allBusy && workspace.actionBusy !== 'configset')"
          @command="onPresetCommand"
        >
          <el-button
            :loading="presetBusy"
            :disabled="!workspace.totalNodes || (allBusy && workspace.actionBusy !== 'configset')"
            title="切换全部节点的启动配置"
          >
            <el-icon v-if="!presetBusy"><Collection /></el-icon>
            <span class="preset-text ellipsis">启动配置{{ currentPresetLabel ? '：' + currentPresetLabel : '' }}</span>
            <el-icon class="el-icon--right"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                v-for="item in presetItems"
                :key="item.key"
                :command="item.key"
                :disabled="currentPresetKey === item.key"
              >
                {{ item.label }}
                <span v-if="currentPresetKey === item.key" style="margin-left: 8px; font-size: 11px; color: var(--text-3)">当前</span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button :icon="Refresh" :loading="workspace.labLoading" @click="refreshAll">刷新</el-button>
        <el-button
          type="success"
          :icon="VideoPlay"
          :loading="workspace.actionBusy === 'all:start'"
          :disabled="startDisabled"
          @click="runAll('start')"
        >
          全部启动
        </el-button>
        <el-button
          type="warning"
          plain
          :icon="VideoPause"
          :loading="workspace.actionBusy === 'all:stop'"
          :disabled="stopDisabled"
          @click="runAll('stop')"
        >
          全部停止
        </el-button>
        <el-dropdown trigger="click" :disabled="!workspace.totalNodes || allBusy" @command="onMore">
          <el-button :disabled="!workspace.totalNodes || allBusy">
            更多
            <el-icon class="el-icon--right"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="filters">流量过滤规则</el-dropdown-item>
              <el-dropdown-item command="configs">管理启动配置</el-dropdown-item>
              <el-dropdown-item command="export" :icon="Download" divided>导出全部配置</el-dropdown-item>
              <el-dropdown-item command="wipe" :icon="Delete">擦除全部节点配置（Wipe）</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <div class="lab-body">
      <template v-if="workspace.snapshot">
        <div class="canvas-pane">
          <TopologyCanvas />
        </div>
        <NodeInspector
          v-if="ui.nodeCard.open && workspace.selectedNode"
          class="inspector-floating"
          :style="{ left: `${ui.nodeCard.x}px`, top: `${ui.nodeCard.y}px` }"
        />
      </template>
      <div v-else-if="workspace.labError" class="lab-state">
        <div class="state-card error">
          <span class="state-icon">!</span>
          <h3>实验加载失败</h3>
          <p class="selectable">{{ workspace.labError }}</p>
          <el-button type="primary" :icon="Refresh" @click="refreshAll">重新加载</el-button>
        </div>
      </div>
      <div v-else class="lab-state">
        <div class="state-card">
          <span class="loader" aria-hidden="true"></span>
          <h3>正在读取实验…</h3>
          <p class="mono selectable">{{ workspace.labPath }}</p>
        </div>
      </div>
    </div>

    <TrafficFilterDialog
      v-model="filterDialogVisible"
      :lab-path="workspace.labPath"
      @changed="traffic.sync()"
    />
    <StartupConfigDialog
      v-model="startupConfigDialogVisible"
      :lab-path="workspace.labPath"
      @changed="workspace.loadLabSnapshot()"
    />
  </div>
</template>

<style scoped lang="scss">
.lab-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.lab-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  padding: 14px 22px 13px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}

.lab-info {
  min-width: 0;
  flex: 1;

  .eyebrow {
    font-size: 10.5px;
    letter-spacing: 1.8px;
    font-weight: 600;
    color: var(--text-3);
    margin-bottom: 5px;

    .sep {
      margin: 0 4px;
      color: var(--line-strong);
    }

    .filename {
      letter-spacing: 0.2px;
      font-weight: 500;
      color: var(--text-2);
      text-transform: none;
    }
  }
}

.title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;

  h1 {
    font-size: 19px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: var(--text);
    max-width: 420px;
    line-height: 1.35;
  }
}

.summary-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  background: var(--panel-3);
  color: var(--text-2);
  border: 1px solid var(--line);
  white-space: nowrap;

  &.running {
    background: var(--ok-bg);
    border-color: var(--ok-line);
    color: var(--ok-text);
  }

  &.starting {
    background: var(--warn-bg);
    border-color: var(--warn-line);
    color: var(--warn-text);
  }
}

.chips {
  display: flex;
  align-items: center;
  gap: 6px;
}

.chip {
  font-size: 11.5px;
  color: var(--text-3);
  padding: 3px 9px;
  border-radius: 7px;
  background: var(--panel-3);
  border: 1px solid var(--line);
  white-space: nowrap;

  b {
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--text-2);
    margin-left: 2px;
  }
}

.lab-desc {
  margin-top: 5px;
  font-size: 12.5px;
  color: var(--text-3);
  max-width: 760px;

  .sep {
    margin: 0 6px;
    color: var(--line-strong);
  }
}

.lab-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 14px;

  :deep(.el-button) {
    margin-left: 0;
    height: 34px;
    border-radius: 9px;
    font-size: 12.5px;
  }
}

.preset-text {
  max-width: 150px;
  font-weight: 500;
}

.lab-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.canvas-pane {
  flex: 1;
  min-width: 0;
  position: relative;
}

.lab-state {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 30px;
}

.state-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 420px;
  padding: 28px 30px;
  border-radius: 18px;
  background: var(--panel);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  text-align: center;

  h3 {
    font-size: 15px;
    font-weight: 600;
    color: var(--text);
  }

  p {
    font-size: 12.5px;
    line-height: 1.7;
    color: var(--text-2);
    word-break: break-word;
  }

  &.error .state-icon {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border-radius: 14px;
    background: var(--danger-bg);
    border: 1px solid var(--danger-line);
    color: var(--danger-text);
    font-size: 20px;
    font-weight: 700;

    & + h3 {
      margin-top: 2px;
    }
  }
}

.loader {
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

@media (max-width: 1360px) {
  .chips {
    display: none;
  }
}

/* 右键节点弹出的悬浮检查器卡片 */
:deep(.inspector-floating) {
  position: fixed !important;
  z-index: 50;
  width: 290px;
  max-height: min(72vh, 600px);
  overflow-y: auto;
  border-radius: 14px;
  border: 1px solid var(--line);
  box-shadow: var(--shadow-card);
  background: var(--panel);
}
</style>
