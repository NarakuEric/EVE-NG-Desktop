<script setup lang="ts">
import { computed, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import {
  CircleCheck,
  Close,
  Download,
  FolderOpened,
  Link,
  Refresh,
  TopRight,
  WarningFilled
} from '@element-plus/icons-vue'
import { useUpdateStore } from '@/stores/update'
import type { BuildMeta } from '@shared/types'

const update = useUpdateStore()

const visible = computed({
  get: () => update.dialogVisible,
  set: (value: boolean) => {
    update.dialogVisible = value
  }
})

const fallbackBuild: BuildMeta = { version: '1.0.0', buildId: 'dev', builtAt: '' }
const build = computed<BuildMeta>(() =>
  typeof __BUILD_META__ !== 'undefined' && __BUILD_META__ ? __BUILD_META__ : fallbackBuild
)

const manifest = computed(() => update.result?.manifest ?? null)
const channel = computed(
  () => update.result?.channels.find((item) => item.channel === 'github') ?? null
)
const errorText = computed(() => update.error || update.result?.error || '')

type UiStatus = 'checking' | 'error' | 'available' | 'latest' | 'idle'
const status = computed<UiStatus>(() => {
  if (update.checking) return 'checking'
  if (errorText.value && !manifest.value) return 'error'
  if (update.available) return 'available'
  if (update.result) return 'latest'
  return 'idle'
})

const channelText = computed(() => {
  const c = channel.value
  if (!c) return '未检查'
  if (c.state === 'ok') return `发现新版本 v${c.version || '?'}`
  if (c.state === 'same') return `版本 v${c.version || '?'}，不高于当前版本`
  if (c.state === 'error') return `不可用：${c.error || '检查失败'}`
  return c.error || '未配置'
})

const channelTone = computed(() => {
  const state = channel.value?.state
  if (state === 'ok') return 'ok'
  if (state === 'error' || state === 'unavailable') return 'warn'
  return 'neutral'
})

const sourceText = computed(() => {
  const repo = update.result?.officialUrl || update.source?.officialUrl || update.source?.githubRepo || ''
  return repo || '未配置'
})

const installHint = computed(() => {
  if (update.installing || update.checking) return '正在处理，请稍候…'
  if (!update.result?.available) return '当前没有可安装的新版本'
  if (!update.result.signatureVerified) return '更新清单未通过官方签名验证，为防冒名分发只允许手动下载'
  if (!manifest.value?.sha512) return '官方 Release 缺少 SHA512 清单，为安全起见只允许手动下载'
  return '下载并校验官方安装包后自动升级，本地连接配置、外观设置与逻辑拓扑缓存不会丢失'
})

interface NoteLine {
  text: string
  heading: boolean
  bullet: boolean
}

const noteLines = computed<NoteLine[]>(() => {
  const notes = manifest.value?.notes || ''
  return notes
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      if (/^\*\*[^*]+\*\*$/.test(line)) {
        return { text: line.replace(/^\*\*|\*\*$/g, ''), heading: true, bullet: false }
      }
      const bullet = /^[-*•]\s+/.test(line)
      return {
        text: line.replace(/^[-*•]\s+/, '').replace(/\*\*/g, ''),
        heading: false,
        bullet
      }
    })
})

watch(visible, (open) => {
  if (!open) return
  if (!update.result && !update.checking) void update.check()
})

async function onInstall(): Promise<void> {
  if (!update.canInstall || !manifest.value) return
  const from = update.result?.currentVersion || build.value.version
  try {
    await ElMessageBox.confirm(
      `即将把 v${from} 更新到 v${manifest.value.version}。\n\n更新会下载官方 exe 安装包并校验 SHA512，随后应用自动退出并由安装程序完成覆盖升级；本地连接配置、外观设置与逻辑拓扑缓存不会丢失。`,
      '确认更新',
      { confirmButtonText: '下载并更新', cancelButtonText: '取消', type: 'info' }
    )
  } catch {
    return
  }
  await update.install()
}

async function onPickLocal(): Promise<void> {
  if (!update.canInstall) return
  await update.pickLocalInstaller()
}

function openRelease(): void {
  if (update.releaseUrl) void update.openExternal(update.releaseUrl)
}

function openRepo(): void {
  const url = update.result?.officialUrl || update.source?.officialUrl || update.source?.githubRepo || ''
  if (url) void update.openExternal(url.startsWith('http') ? url : `https://github.com/${url}`)
}
</script>

<template>
  <el-dialog
    v-model="visible"
    width="600px"
    append-to-body
    align-center
    class="update-dialog"
    :close-on-click-modal="false"
  >
    <template #header="{ close }">
      <div class="uc-head">
        <span class="uc-head-icon" aria-hidden="true">
          <el-icon><Download /></el-icon>
        </span>
        <div class="uc-title">
          <b>更新中心</b>
          <span>从 GitHub Releases 检查官方 exe 安装包，并支持下载校验后静默升级</span>
        </div>
        <el-button class="uc-close" text circle :icon="Close" title="关闭" @click="close" />
      </div>
    </template>

    <div class="uc-body">
      <section class="uc-info">
        <div class="uc-row">
          <span class="k">当前版本</span>
          <span class="v mono">v{{ update.result?.currentVersion || build.version }}</span>
        </div>
        <div class="uc-row">
          <span class="k">构建号</span>
          <span class="v mono">{{ build.buildId }}</span>
        </div>
        <div class="uc-row">
          <span class="k">官方更新源</span>
          <span class="v">
            <el-button class="uc-link" text type="primary" :icon="TopRight" @click="openRepo">{{ sourceText }}</el-button>
          </span>
        </div>
        <div class="uc-row">
          <span class="k">清单签名</span>
          <span
            class="v signature"
            :class="update.result ? (update.result.signatureVerified ? 'ok' : 'warn') : 'neutral'"
          >
            <template v-if="update.result">
              {{ update.result.signatureVerified ? `已验证${manifest?.keyId ? `（${manifest.keyId}）` : ''}` : '未验证 · 仅可手动下载' }}
            </template>
            <template v-else>{{ update.source?.keyId || '—' }}</template>
          </span>
        </div>
        <div class="uc-row">
          <span class="k">GitHub 源状态</span>
          <span class="v channel" :class="channelTone">{{ channelText }}</span>
        </div>
      </section>

      <section v-if="status === 'checking'" class="uc-state checking">
        <el-icon class="spinning"><Refresh /></el-icon>
        <span>正在检查官方更新源…</span>
      </section>

      <section v-else-if="status === 'error'" class="uc-state error">
        <div class="state-title">
          <el-icon><WarningFilled /></el-icon>
          <b>检查更新失败</b>
        </div>
        <p class="state-desc">{{ errorText || '无法访问官方更新源' }}</p>
        <p class="state-hint">可稍后重试；如果应用内无法访问 GitHub，可在浏览器打开官方 Release 页面查看新版本。</p>
      </section>

      <section v-else-if="status === 'available' && manifest" class="uc-state available">
        <div class="avail-head">
          <b>发现新版本 v{{ manifest.version }}</b>
          <span class="avail-tag">GitHub Releases</span>
        </div>
        <div class="avail-sub">
          当前 v{{ update.result?.currentVersion || build.version }} → v{{ manifest.version }}
          <template v-if="manifest.buildId"> · {{ manifest.buildId }}</template>
        </div>

        <div v-if="noteLines.length" class="uc-notes">
          <template v-for="(line, index) in noteLines" :key="index">
            <div v-if="line.heading" class="note-head">{{ line.text }}</div>
            <div v-else class="note-line" :class="{ bullet: line.bullet }">{{ line.text }}</div>
          </template>
        </div>

        <div v-if="!update.result?.signatureVerified" class="uc-warn">
          <el-icon><WarningFilled /></el-icon>
          <span>更新清单未通过官方 Ed25519 签名验证，为防冒名分发，应用仅提供官方页面手动下载。</span>
        </div>
        <div v-else-if="!manifest.sha512" class="uc-warn">
          <el-icon><WarningFilled /></el-icon>
          <span>官方 Release 缺少 SHA512 清单，为安全起见只允许手动下载安装包。</span>
        </div>

        <div v-if="update.progress" class="uc-progress">
          <div class="progress-head">
            <span>{{ update.progress.text }}</span>
            <span v-if="update.progress.percent > 0" class="mono">{{ update.progress.percent }}%</span>
          </div>
          <el-progress
            :percentage="update.progress.percent"
            :stroke-width="8"
            :show-text="false"
            :status="update.progress.phase === 'installing' ? 'success' : undefined"
          />
        </div>

        <div v-if="update.message" class="uc-message" :class="{ bad: update.message.startsWith('更新失败') }">
          {{ update.message }}
        </div>
        <p v-if="update.message.includes('当前网络无法下载 GitHub 安装包')" class="state-hint">
          如果浏览器可以打开 GitHub Release 页面，请先下载 exe 安装包，再点击「选择本地安装包」按官方 SHA512 校验后升级。
        </p>

        <div class="uc-install-actions">
          <el-button
            type="primary"
            :icon="Download"
            :loading="update.installing"
            :disabled="!update.canInstall"
            :title="installHint"
            @click="onInstall"
          >
            {{ update.installing ? '正在更新…' : '下载并安装更新' }}
          </el-button>
          <el-button
            :icon="FolderOpened"
            :disabled="!update.canInstall"
            title="如果应用内下载受限，可在浏览器下载 exe 后在此选择，按官方 SHA512 校验后升级"
            @click="onPickLocal"
          >
            选择本地安装包
          </el-button>
        </div>
        <p class="state-hint">{{ installHint }}</p>
      </section>

      <section v-else-if="status === 'latest'" class="uc-state latest">
        <div class="state-title">
          <el-icon><CircleCheck /></el-icon>
          <b>当前已是最新版本</b>
        </div>
        <p class="state-desc">
          已检查官方更新源，没有比 v{{ update.result?.currentVersion || build.version }} 更新的版本。
        </p>
      </section>

      <section v-else class="uc-state idle">点「重新检查」获取当前版本信息。</section>
    </div>

    <template #footer>
      <div class="uc-foot">
        <span class="uc-foot-note">更新源：{{ update.source?.githubRepo || 'NarakuEric/EVE-NG-Desktop' }} · 仅发布 Windows exe 安装版</span>
        <div class="uc-foot-actions">
          <el-button :icon="Refresh" :loading="update.checking" :disabled="update.installing" @click="update.check(false)">
            {{ update.checking ? '检查中…' : '重新检查' }}
          </el-button>
          <el-button :icon="Link" :disabled="!update.releaseUrl" @click="openRelease">官方 Release 页面</el-button>
          <el-button @click="visible = false">关闭</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.uc-head {
  display: flex;
  align-items: center;
  gap: 11px;
  padding-right: 4px;
}

.uc-head-icon {
  flex: none;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  color: var(--primary);
  background: var(--primary-soft);
  border: 1px solid var(--primary-border);

  .el-icon {
    font-size: 20px;
  }
}

.uc-title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;

  b {
    font-size: 15px;
    font-weight: 600;
    color: var(--text);
  }

  span {
    font-size: 11.5px;
    color: var(--text-3);
  }
}

.uc-close {
  flex: none;
  width: 28px !important;
  height: 28px !important;
  margin: 0 !important;
  padding: 0 !important;
}

.uc-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 68vh;
  overflow-y: auto;
  padding-right: 2px;
}

.uc-info {
  padding: 8px 14px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--panel-2);
}

.uc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 5px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--line-soft);

  &:last-child {
    border-bottom: 0;
  }

  .k {
    flex: none;
    color: var(--text-3);
  }

  .v {
    min-width: 0;
    text-align: right;
    color: var(--text);
    word-break: break-all;
  }

  .signature {
    font-weight: 500;

    &.ok {
      color: var(--ok-text);
    }

    &.warn {
      color: var(--warn-text);
    }

    &.neutral {
      color: var(--text-2);
    }
  }

  .channel {
    font-weight: 500;

    &.ok {
      color: var(--primary-deep);
    }

    &.warn {
      color: var(--warn-text);
    }

    &.neutral {
      color: var(--text-2);
    }
  }
}

.uc-link {
  height: auto !important;
  min-height: 0;
  margin: 0 !important;
  padding: 0 !important;
  font-size: 12px !important;
}

.uc-state {
  padding: 14px 15px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--panel);
  font-size: 12.5px;
  color: var(--text-2);

  &.checking {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--primary-deep);
    background: var(--primary-soft);
    border-color: var(--primary-border);
  }

  &.error {
    border-color: var(--danger-line);
    background: var(--danger-bg);

    .state-title {
      color: var(--danger-text);
    }
  }

  &.available {
    border-color: var(--primary-border);
    background:
      radial-gradient(320px 140px at 100% 0%, var(--primary-soft-2), transparent 72%),
      var(--panel);
  }

  &.latest {
    border-color: var(--ok-line);
    background: var(--ok-bg);

    .state-title {
      color: var(--ok-text);
    }
  }

  &.idle {
    text-align: center;
    color: var(--text-3);
  }
}

.state-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;

  .el-icon {
    font-size: 16px;
  }

  b {
    font-weight: 600;
  }
}

.state-desc {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.6;
  word-break: break-word;
}

.state-hint {
  margin-top: 7px;
  font-size: 11px;
  line-height: 1.65;
  color: var(--text-3);
}

.spinning {
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.avail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;

  b {
    font-size: 14px;
    font-weight: 600;
    color: var(--primary-deep);
  }
}

.avail-tag {
  flex: none;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--primary-deep);
  background: var(--panel);
  border: 1px solid var(--primary-border);
}

.avail-sub {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-2);
}

.uc-notes {
  margin-top: 10px;
  padding: 9px 11px;
  max-height: 150px;
  overflow-y: auto;
  border-radius: 9px;
  border: 1px solid var(--line-soft);
  background: var(--panel-2);
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text-2);

  .note-head {
    margin-top: 6px;
    font-weight: 600;
    color: var(--text);

    &:first-child {
      margin-top: 0;
    }
  }

  .note-line {
    padding-left: 2px;

    &.bullet {
      position: relative;
      padding-left: 12px;

      &::before {
        content: '';
        position: absolute;
        left: 3px;
        top: 0.72em;
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: var(--text-3);
      }
    }
  }
}

.uc-warn {
  margin-top: 10px;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--warn-line);
  background: var(--warn-bg);
  color: var(--warn-text);
  font-size: 11.5px;
  line-height: 1.6;

  .el-icon {
    flex: none;
    margin-top: 2px;
    font-size: 14px;
  }
}

.uc-progress {
  margin-top: 11px;

  .progress-head {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 5px;
    font-size: 11.5px;
    color: var(--primary-deep);
  }
}

.uc-message {
  margin-top: 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ok-text);

  &.bad {
    color: var(--danger-text);
  }
}

.uc-install-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

.uc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;

  .uc-foot-note {
    font-size: 11px;
    color: var(--text-3);
  }

  .uc-foot-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;

    :deep(.el-button + .el-button) {
      margin-left: 0;
    }
  }
}
</style>
