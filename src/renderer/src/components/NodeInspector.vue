<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Aim, Close, Delete, Download, Monitor, VideoPause, VideoPlay } from '@element-plus/icons-vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useConsoleStore } from '@/stores/consoles'
import { useUiStore } from '@/stores/ui'
import { errorMessage } from '@/api'
import { configKeyOf } from '@shared/normalize'
import type { NodeAction } from '@shared/types'
import { detectVendorFromImage } from '@shared/term-highlight'

const workspace = useWorkspaceStore()
const consoles = useConsoleStore()
const ui = useUiStore()

const node = computed(() => workspace.selectedNode)
const iconFailed = ref(false)

watch(
  () => node.value?.id,
  () => {
    iconFailed.value = false
  }
)

const iconUrl = computed(() =>
  node.value?.icon ? `./topology-kernel/icons/${encodeURIComponent(node.value.icon)}` : ''
)

const anyBusy = computed(() => Boolean(workspace.actionBusy))

function statusText(status: number): string {
  if (status === 2) return '运行中'
  if (status === 1) return '启动中'
  if (status === 3) return '异常'
  return '已停止'
}

function nodeBusy(id: number, action: NodeAction): boolean {
  return workspace.actionBusy === `node:${id}:${action}`
}

const resourceText = computed(() => {
  const n = node.value
  if (!n) return ''
  const parts: string[] = []
  parts.push(`${n.cpu && n.cpu > 0 ? n.cpu : 1} vCPU`)
  const ram = Number(n.ram ?? 0)
  if (ram > 0) parts.push(ram >= 1024 ? `${(ram / 1024).toFixed(ram % 1024 === 0 ? 0 : 1)} GB 内存` : `${ram} MB 内存`)
  if (Number(n.nvram ?? 0) > 0) parts.push(`NVRAM ${n.nvram} KB`)
  return parts.join(' · ')
})

const portText = computed(() => {
  const n = node.value
  if (!n) return ''
  const parts: string[] = []
  if (Number(n.ethernet ?? 0) > 0) parts.push(`以太网口 ${n.ethernet}`)
  if (Number(n.serial ?? 0) > 0) parts.push(`串口 ${n.serial}`)
  return parts.length ? parts.join(' · ') : '—'
})

const consoleSupported = computed(() => node.value?.console === 'telnet')

const presetName = computed(() => {
  const current = node.value
  if (!current) return '—'
  const key = configKeyOf(current.config)
  if (key === '0') return '未配置'
  if (key === '1') return '默认配置（无预配）'
  const sets = workspace.snapshot?.configSets ?? []
  const hit = sets.find((item) => String(item.id) === key)
  return hit ? hit.name : `配置集 #${key}`
})

async function runNode(action: NodeAction): Promise<void> {
  const current = node.value
  if (!current || workspace.actionBusy) return
  if (action === 'wipe') {
    try {
      await ElMessageBox.confirm(
        `将停止并擦除（wipe）节点「${current.name}」已保存的配置与运行数据（startup-config、NVRAM、VLAN 等），不可撤销。\n\n实验的预配（配置集）本身不会被修改；下次启动时，若该节点设置了「启动预配」，会重新按预配加载，否则从镜像初始状态启动。`,
        '擦除节点配置（Wipe）',
        { confirmButtonText: '擦除配置', cancelButtonText: '取消', type: 'warning' }
      )
    } catch {
      return
    }
  }
  try {
    const message = await workspace.nodeAction(action, current.id)
    const successText: Record<NodeAction, string> = {
      start: `已向「${current.name}」发送启动指令`,
      stop: `已向「${current.name}」发送停止指令`,
      wipe: `已擦除「${current.name}」的配置（下次启动按启动预配重新加载）`,
      export: `已将「${current.name}」的配置导出到实验文件`
    }
    ElMessage.success(message || successText[action])
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

function openCapture(): void {
  const current = node.value
  if (!current) return
  if (current.status !== 2) {
    ElMessage.info('节点尚未运行，启动后再抓包')
    return
  }
  ui.openCapture(current.id)
}

async function openConsole(): Promise<void> {
  const current = node.value
  if (!current) return
  if (current.status !== 2) {
    ElMessage.info('节点尚未运行，启动后再打开控制台')
    return
  }
  if (!consoleSupported.value) {
    ElMessage.warning(
      `该节点使用 ${String(current.console || '').toUpperCase()} 控制台，请使用外部客户端连接`
    )
    return
  }
  try {
    await consoles.open({
      id: current.id,
      name: current.name,
      url: current.url || '',
      path: workspace.labPath,
      vendorHint: detectVendorFromImage(current.image, current.template) ?? undefined
    })
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}
</script>

<template>
  <aside class="inspector">
    <template v-if="node">
      <div class="insp-head">
        <div class="node-id">
          <div class="node-icon">
            <img
              v-if="iconUrl && !iconFailed"
              :src="iconUrl"
              alt=""
              draggable="false"
              @error="iconFailed = true"
            />
            <span v-else>{{ node.name.slice(0, 1).toUpperCase() }}</span>
          </div>
          <div class="node-title">
            <h2 class="ellipsis" :title="node.name">{{ node.name }}</h2>
            <span class="node-sub ellipsis">{{ node.template || node.type || '未知模板' }} · #{{ node.id }}</span>
          </div>
        </div>
        <el-button class="close-btn" text circle :icon="Close" title="取消选择" @click="workspace.selectNode(null)" />
      </div>

      <div class="state-pill" :class="`st-${node.status}`">
        <i class="status-dot" :class="`st-${node.status}`"></i>
        <span class="state-text">{{ statusText(node.status) }}</span>
        <span v-if="node.status === 2 && node.url" class="state-url mono ellipsis" :title="node.url">{{ node.url }}</span>
      </div>

      <div class="action-grid">
        <el-button
          v-if="node.status !== 2"
          type="success"
          :icon="VideoPlay"
          :loading="nodeBusy(node.id, 'start')"
          :disabled="anyBusy && !nodeBusy(node.id, 'start')"
          @click="runNode('start')"
        >
          启动节点
        </el-button>
        <el-button
          v-else
          type="warning"
          :icon="VideoPause"
          :loading="nodeBusy(node.id, 'stop')"
          :disabled="anyBusy && !nodeBusy(node.id, 'stop')"
          @click="runNode('stop')"
        >
          停止节点
        </el-button>
        <el-button
          type="primary"
          plain
          :icon="Monitor"
          :disabled="node.status !== 2 || !consoleSupported"
          :title="consoleSupported ? '在底部控制台打开（可在控制台上弹出为独立窗口）' : '该节点使用 VNC / RDP 控制台'"
          @click="openConsole"
        >
          打开控制台
        </el-button>
        <el-button :icon="Aim" :disabled="node.status !== 2" title="应用内抓包（capture-agent）" @click="openCapture">
          抓包
        </el-button>
        <el-button
          :icon="Download"
          :loading="nodeBusy(node.id, 'export')"
          :disabled="anyBusy && !nodeBusy(node.id, 'export')"
          @click="runNode('export')"
        >
          导出配置
        </el-button>
        <el-button
          type="danger"
          plain
          :icon="Delete"
          :loading="nodeBusy(node.id, 'wipe')"
          :disabled="anyBusy && !nodeBusy(node.id, 'wipe')"
          title="擦除节点已保存的配置（EVE Wipe），下次启动按启动预配重新加载"
          @click="runNode('wipe')"
        >
          擦除配置
        </el-button>
      </div>

      <section class="info-block">
        <h3>节点信息</h3>
        <dl class="info-list">
          <div class="info-row">
            <dt>模板</dt>
            <dd class="mono">{{ node.template || '—' }}</dd>
          </div>
          <div class="info-row">
            <dt>类型</dt>
            <dd class="mono">{{ node.type || '—' }}</dd>
          </div>
          <div class="info-row">
            <dt>资源</dt>
            <dd>{{ resourceText || '—' }}</dd>
          </div>
          <div class="info-row">
            <dt>接口</dt>
            <dd>{{ portText }}</dd>
          </div>
          <div class="info-row">
            <dt>启动预配</dt>
            <dd class="ellipsis" :title="presetName">{{ presetName }}</dd>
          </div>
          <div class="info-row">
            <dt>控制台</dt>
            <dd class="mono">{{ String(node.console || '—').toUpperCase() }}</dd>
          </div>
          <div v-if="Number(node.delay ?? 0) > 0" class="info-row">
            <dt>启动延迟</dt>
            <dd>{{ node.delay }} 秒</dd>
          </div>
          <div v-if="node.status === 2 && node.cpu_usage !== undefined" class="info-row">
            <dt>实时占用</dt>
            <dd class="mono">CPU {{ Number(node.cpu_usage).toFixed(1) }}%</dd>
          </div>
        </dl>
      </section>

      <div class="tip-box">
        <b>小提示</b>
        <p>双击画布中的节点可直接打开控制台。「擦除配置」即 EVE 的 Wipe：清除节点已保存的配置（startup-config、NVRAM 等），不会改动实验预配；下次启动按节点的「启动预配」重新加载。</p>
      </div>
    </template>

    <template v-else>
      <div class="insp-empty">
        <span class="empty-art" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M5 3.5 18.5 11l-6 1.6L9.7 18 5 3.5Z" stroke-linejoin="round" />
          </svg>
        </span>
        <h3>节点检查器</h3>
        <p>点击画布中的节点查看详情，或双击已运行的节点直接打开控制台。</p>
      </div>

      <section class="info-block lab-stats">
        <h3>当前实验</h3>
        <dl class="info-list">
          <div class="info-row">
            <dt>节点总数</dt>
            <dd class="mono">{{ workspace.totalNodes }}</dd>
          </div>
          <div class="info-row">
            <dt>运行中</dt>
            <dd class="mono text-green">{{ workspace.runningNodes }}</dd>
          </div>
          <div class="info-row">
            <dt>启动中</dt>
            <dd class="mono text-amber">{{ workspace.startingNodes }}</dd>
          </div>
          <div class="info-row">
            <dt>已停止</dt>
            <dd class="mono">{{ workspace.stoppedNodes }}</dd>
          </div>
          <div class="info-row">
            <dt>链路</dt>
            <dd class="mono">{{ workspace.totalLinks }}</dd>
          </div>
          <div class="info-row">
            <dt>网络</dt>
            <dd class="mono">{{ workspace.totalNetworks }}</dd>
          </div>
        </dl>
      </section>

      <div class="tip-box">
        <b>位置可写回</b>
        <p>节点启停、擦除 / 导出配置可在此操作；拖动节点或网络会写回 EVE 实验位置（可在画布工具栏锁定拓扑，避免误拖）。新建节点、连线与修改结构请回到 EVE-NG 网页端。</p>
      </div>
    </template>
  </aside>
</template>

<style scoped lang="scss">
.inspector {
  width: 320px;
  flex: none;
  height: 100%;
  overflow-y: auto;
  padding: 20px 18px 24px;
  background: var(--panel);
  border-left: 1px solid var(--line);
}

.insp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}

.node-id {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.node-icon {
  width: 46px;
  height: 46px;
  flex: none;
  border-radius: 13px;
  display: grid;
  place-items: center;
  background: var(--panel-3);
  border: 1px solid var(--line);
  color: var(--primary);
  font-size: 17px;
  font-weight: 600;

  img {
    max-width: 34px;
    max-height: 34px;
    object-fit: contain;
  }
}

.node-title {
  min-width: 0;

  h2 {
    font-size: 16px;
    font-weight: 600;
    color: var(--text);
    line-height: 1.35;
  }

  .node-sub {
    display: block;
    font-size: 12px;
    color: var(--text-3);
    margin-top: 2px;
  }
}

.close-btn {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px;
  margin: 0 !important;
  padding: 0 !important;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 8px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: var(--text-3) !important;
  cursor: pointer;

  &:hover {
    color: var(--text) !important;
    background: var(--panel-3) !important;
    border-color: var(--line) !important;
  }
}

.state-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin-bottom: 14px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--panel-2);
  font-size: 12.5px;
  color: var(--text-2);

  &.st-2 {
    background: var(--ok-bg);
    border-color: var(--ok-line);
    color: var(--ok-text);
  }

  &.st-1 {
    background: var(--warn-bg);
    border-color: var(--warn-line);
    color: var(--warn-text);
  }

  &.st-3 {
    background: var(--danger-bg);
    border-color: var(--danger-line);
    color: var(--danger-text);
  }

  .state-text {
    font-weight: 600;
    flex: none;
  }

  .state-url {
    margin-left: auto;
    font-size: 11px;
    font-weight: 400;
    opacity: 0.85;
    min-width: 0;
  }
}

.action-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 18px;

  :deep(.el-button) {
    margin-left: 0;
    width: 100%;
    height: 36px;
    border-radius: 9px;
    font-size: 12.5px;
  }

  :deep(.el-button:last-child) {
    grid-column: 1 / -1;
  }
}

.info-block {
  margin-bottom: 16px;

  h3 {
    font-size: 11.5px;
    letter-spacing: 1.6px;
    font-weight: 600;
    color: var(--text-3);
    margin-bottom: 8px;
  }
}

.info-list {
  margin: 0;
  padding: 2px 0;
  border-top: 1px solid var(--line-soft);
}

.info-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 9px 0;
  border-bottom: 1px solid var(--line-soft);

  dt {
    flex: none;
    font-size: 12.5px;
    color: var(--text-3);
  }

  dd {
    margin: 0;
    font-size: 12.5px;
    color: var(--text);
    text-align: right;
    min-width: 0;
    word-break: break-word;

    &.wrap {
      word-break: break-all;
    }
  }
}

.text-green {
  color: var(--green) !important;
  font-weight: 600;
}

.text-amber {
  color: var(--warn-text) !important;
  font-weight: 600;
}

.tip-box {
  padding: 12px 13px;
  border-radius: 11px;
  background: var(--panel-2);
  border: 1px solid var(--line-soft);

  b {
    display: block;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-2);
    margin-bottom: 4px;
  }

  p {
    font-size: 12px;
    line-height: 1.7;
    color: var(--text-3);
  }
}

.insp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 18px 8px 22px;

  .empty-art {
    width: 52px;
    height: 52px;
    display: grid;
    place-items: center;
    border-radius: 16px;
    color: var(--primary);
    background: var(--primary-soft);
    border: 1px solid var(--primary-border);
  }

  h3 {
    font-size: 14.5px;
    font-weight: 600;
    color: var(--text);
    margin-top: 2px;
  }

  p {
    font-size: 12.5px;
    line-height: 1.7;
    color: var(--text-2);
    max-width: 230px;
  }
}

.lab-stats {
  margin-top: 4px;
}
</style>
