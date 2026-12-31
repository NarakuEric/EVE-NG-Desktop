<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { Connection, Monitor, Pointer, VideoPlay } from '@element-plus/icons-vue'
import { useSessionStore } from '@/stores/session'
import { useWorkspaceStore } from '@/stores/workspace'

const session = useSessionStore()
const workspace = useWorkspaceStore()

onMounted(() => {
  void session.refreshStatus()
})

function toPercent(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const num = Number(raw)
  if (!Number.isFinite(num)) return null
  if (num < 0 || num > 100) return null
  return num
}

const version = computed(() => String(session.status.version ?? '').trim() || '—')
const qemuVersion = computed(() => String(session.status.qemu_version ?? '').trim() || '—')

const gauges = computed(() => {
  const s = session.status
  const list: { key: string; label: string; value: number; hint: string }[] = []
  const cpu = toPercent(s.cpu)
  if (cpu !== null) list.push({ key: 'cpu', label: 'CPU 使用率', value: cpu, hint: '宿主机实时负载' })
  const mem = toPercent(s.mem)
  if (mem !== null) list.push({ key: 'mem', label: '内存占用', value: mem, hint: 'EVE-NG 节点内存使用' })
  const disk = toPercent(s.disk)
  if (disk !== null) {
    const avail = Number(s.diskavailable)
    list.push({
      key: 'disk',
      label: '磁盘占用',
      value: disk,
      hint: Number.isFinite(avail) && avail > 0 ? `剩余可用约 ${avail.toFixed(0)} GB` : '实验存储卷使用'
    })
  }
  return list
})

const runtime = computed(() => {
  const s = session.status
  const items: { label: string; value: number | null; tone: string }[] = [
    { label: 'QEMU', value: countOrNull(s.qemu), tone: 'blue' },
    { label: 'Docker', value: countOrNull(s.docker), tone: 'teal' },
    { label: 'IOL', value: countOrNull(s.iol), tone: 'violet' },
    { label: 'Dynamips', value: countOrNull(s.dynamips), tone: 'amber' },
    { label: 'VPCS', value: countOrNull(s.vpcs), tone: 'slate' }
  ]
  return items
})

function countOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const num = Number(raw)
  return Number.isFinite(num) ? num : null
}

function gaugeTone(value: number): string {
  if (value >= 85) return 'danger'
  if (value >= 60) return 'warn'
  return 'ok'
}

const homeFolder = computed(() => workspace.homeFolder || '/')
</script>

<template>
  <div class="dashboard">
    <div class="dash-head">
      <div>
        <p class="eyebrow">WORKBENCH</p>
        <h1>欢迎回来，{{ session.displayName || '同学' }}</h1>
        <p class="sub">已连接至 <b class="mono">{{ session.serverHost }}</b>。从左侧实验库选择一个实验，即可查看拓扑并管理节点。</p>
      </div>
      <div class="home-folder">
        <span class="pulse" aria-hidden="true"></span>
        <div>
          <small>默认实验目录</small>
          <b class="mono ellipsis" :title="homeFolder">{{ homeFolder }}</b>
        </div>
      </div>
    </div>

    <div class="stat-grid">
      <div class="stat-card version-card">
        <span class="stat-label">EVE-NG 版本</span>
        <b class="version-value">{{ version }}</b>
        <span class="stat-hint">QEMU {{ qemuVersion }}</span>
      </div>
      <div v-for="gauge in gauges" :key="gauge.key" class="stat-card">
        <div class="gauge-head">
          <span class="stat-label">{{ gauge.label }}</span>
          <b class="gauge-value" :class="gaugeTone(gauge.value)">{{ gauge.value.toFixed(1) }}<small>%</small></b>
        </div>
        <div class="gauge-track" role="presentation">
          <span class="gauge-fill" :class="gaugeTone(gauge.value)" :style="{ width: `${Math.min(100, gauge.value)}%` }"></span>
        </div>
        <span class="stat-hint">{{ gauge.hint }}</span>
      </div>
    </div>

    <div class="runtime-card">
      <div class="card-title">
        <span>服务器节点运行概览</span>
        <small>来自 EVE-NG 实时状态</small>
      </div>
      <div class="runtime-grid">
        <div v-for="item in runtime" :key="item.label" class="runtime-item">
          <span class="runtime-dot" :class="item.tone" aria-hidden="true"></span>
          <div class="runtime-meta">
            <span>{{ item.label }}</span>
            <b>{{ item.value === null ? '—' : item.value }}</b>
          </div>
        </div>
      </div>
    </div>

    <div class="start-card">
      <div class="card-title">
        <span>使用流程</span>
        <small>拖动节点/网络会写回 EVE 位置，结构编辑请在网页端</small>
      </div>
      <div class="steps">
        <div class="step">
          <span class="step-no">01</span>
          <el-icon class="step-icon"><Monitor /></el-icon>
          <b>选择实验</b>
          <p>在左侧实验库进入文件夹，点击一个 <span class="mono">.unl</span> 实验。</p>
        </div>
        <div class="step-arrow" aria-hidden="true"></div>
        <div class="step">
          <span class="step-no">02</span>
          <el-icon class="step-icon"><Pointer /></el-icon>
          <b>查看拓扑</b>
          <p>画布使用 UNL 渲染内核绘制，滚轮缩放、拖动画布平移；拖动节点或网络会实时写回 EVE 位置，点击节点查看详情。</p>
        </div>
        <div class="step-arrow" aria-hidden="true"></div>
        <div class="step">
          <span class="step-no">03</span>
          <el-icon class="step-icon"><VideoPlay /></el-icon>
          <b>启停与控制台</b>
          <p>在右侧检查器启动或停止节点，双击画布节点直接打开内嵌终端。</p>
        </div>
      </div>
      <div class="start-note">
        <el-icon><Connection /></el-icon>
        <span>新建实验、放置节点与连线请继续在 EVE-NG 网页端完成；回到这里点击刷新即可看到最新拓扑。</span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dashboard {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 28px 30px 36px;
  background:
    radial-gradient(720px 360px at 100% 0%, var(--primary-glow), transparent 65%),
    var(--bg);
}

.dash-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 22px;

  .eyebrow {
    font-size: 11px;
    letter-spacing: 2.4px;
    font-weight: 600;
    color: var(--primary);
    margin-bottom: 8px;
  }

  h1 {
    font-size: 26px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: var(--text);
  }

  .sub {
    margin-top: 8px;
    font-size: 13px;
    color: var(--text-2);

    b {
      color: var(--text);
      font-weight: 500;
    }
  }
}

.home-folder {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: var(--shadow-sm);
  max-width: 300px;

  .pulse {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #22c55e;
    box-shadow: 0 0 0 4px rgba(34, 197, 94, 0.14);
    flex: none;
  }

  small {
    display: block;
    font-size: 11px;
    color: var(--text-3);
    margin-bottom: 1px;
  }

  b {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--text);
  }
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin-bottom: 14px;
}

.stat-card {
  padding: 18px 18px 16px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 128px;
  transition:
    transform 0.18s ease,
    box-shadow 0.18s ease;

  &:hover {
    transform: translateY(-2px);
    box-shadow: var(--shadow-md);
  }
}

.version-card {
  background:
    radial-gradient(220px 140px at 100% 0%, var(--primary-soft-2), transparent 70%),
    linear-gradient(150deg, var(--panel) 30%, var(--panel-3) 100%);
}

.stat-label {
  font-size: 12px;
  color: var(--text-2);
  font-weight: 500;
}

.version-value {
  font-size: 23px;
  font-weight: 600;
  letter-spacing: 0.2px;
  color: var(--text);
  line-height: 1.25;
  word-break: break-word;
}

.stat-hint {
  font-size: 11.5px;
  color: var(--text-3);
  margin-top: auto;
}

.gauge-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.gauge-value {
  font-family: var(--font-mono);
  font-size: 21px;
  font-weight: 600;
  color: var(--text);

  small {
    font-size: 12px;
    font-weight: 500;
    color: var(--text-3);
    margin-left: 1px;
  }

  &.warn {
    color: var(--warn-text);
  }

  &.danger {
    color: var(--danger-text);
  }
}

.gauge-track {
  height: 7px;
  border-radius: 999px;
  background: var(--line-soft);
  overflow: hidden;
  margin-top: 4px;
}

.gauge-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #3b6cf6, #22b8cf);

  &.warn {
    background: linear-gradient(90deg, #f59e0b, #f97316);
  }

  &.danger {
    background: linear-gradient(90deg, #ef4444, #dc2626);
  }
}

.card-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 14px;

  span {
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
  }

  small {
    font-size: 11.5px;
    color: var(--text-3);
  }
}

.runtime-card,
.start-card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: var(--shadow-sm);
  padding: 18px 20px;
  margin-bottom: 14px;
}

.runtime-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}

.runtime-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--panel-2);
  border: 1px solid var(--line-soft);

  .runtime-dot {
    width: 9px;
    height: 9px;
    border-radius: 3px;
    flex: none;

    &.blue {
      background: #3b6cf6;
    }
    &.teal {
      background: #14b8a6;
    }
    &.violet {
      background: #8b5cf6;
    }
    &.amber {
      background: #f59e0b;
    }
    &.slate {
      background: #94a3b8;
    }
  }

  .runtime-meta {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    flex: 1;
    min-width: 0;

    span {
      font-size: 12px;
      color: var(--text-2);
    }

    b {
      font-family: var(--font-mono);
      font-size: 15px;
      font-weight: 600;
      color: var(--text);
    }
  }
}

.steps {
  display: grid;
  grid-template-columns: 1fr 32px 1fr 32px 1fr;
  align-items: stretch;
  gap: 4px;
}

.step {
  position: relative;
  padding: 18px 16px 16px;
  border-radius: 14px;
  background: linear-gradient(180deg, var(--panel), var(--panel-2));
  border: 1px solid var(--line-soft);

  .step-no {
    position: absolute;
    top: 14px;
    right: 16px;
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 600;
    color: var(--text-3);
    letter-spacing: 1px;
  }

  .step-icon {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    font-size: 18px;
    color: var(--primary);
    background: var(--primary-soft);
    margin-bottom: 12px;
  }

  b {
    display: block;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 5px;
  }

  p {
    font-size: 12.5px;
    line-height: 1.7;
    color: var(--text-2);
  }
}

.step-arrow {
  align-self: center;
  height: 2px;
  background: linear-gradient(90deg, var(--primary-border), var(--primary));
  border-radius: 2px;
  position: relative;

  &::after {
    content: '';
    position: absolute;
    right: -1px;
    top: -3px;
    width: 8px;
    height: 8px;
    border-top: 2px solid var(--primary);
    border-right: 2px solid var(--primary);
    transform: rotate(45deg);
  }
}

.start-note {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 16px;
  padding: 11px 14px;
  border-radius: 10px;
  background: var(--ok-bg);
  border: 1px solid var(--ok-line);
  font-size: 12.5px;
  color: var(--ok-text);
  line-height: 1.6;

  .el-icon {
    font-size: 16px;
    flex: none;
  }
}

@media (max-width: 1240px) {
  .stat-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .runtime-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .steps {
    grid-template-columns: 1fr;
    gap: 10px;
  }

  .step-arrow {
    display: none;
  }
}
</style>
