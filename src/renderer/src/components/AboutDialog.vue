<script setup lang="ts">
import { computed } from 'vue'
import { Link, Refresh, TopRight } from '@element-plus/icons-vue'
import { useUpdateStore } from '@/stores/update'
import type { AuthorInfo, BuildMeta } from '@shared/types'

const update = useUpdateStore()

const visible = computed({
  get: () => update.aboutVisible,
  set: (value: boolean) => {
    update.aboutVisible = value
  }
})

const fallbackBuild: BuildMeta = { version: '1.3.0', buildId: 'dev', builtAt: '' }
const fallbackAuthor: AuthorInfo = {
  name: 'NarakuEric',
  github: 'NarakuEric',
  githubRepo: 'NarakuEric/EVE-NG-Desktop',
  homepage: 'https://github.com/NarakuEric/EVE-NG-Desktop',
  homepageLabel: 'GitHub 官方仓库',
  license: 'CC BY-NC-SA 4.0',
  since: 2026,
  statement: ''
}

const build = computed<BuildMeta>(() =>
  typeof __BUILD_META__ !== 'undefined' && __BUILD_META__ ? __BUILD_META__ : fallbackBuild
)
const author = computed<AuthorInfo>(() =>
  typeof __AUTHOR_INFO__ !== 'undefined' && __AUTHOR_INFO__ ? __AUTHOR_INFO__ : fallbackAuthor
)
const repoUrl = computed(
  () => author.value.homepage || `https://github.com/${author.value.githubRepo}`
)
const releasesUrl = computed(() => `${repoUrl.value.replace(/\/+$/, '')}/releases`)
const labExamUrl = 'https://github.com/NarakuEric/EVE-NG-Lab-Exam'
const assistantUrl = 'https://git.wamoyu.com/admin/eve-ng-assistant'
const forumUrl = 'https://www.emulatedlab.com/forum.php'
const licenseUrl = 'https://creativecommons.org/licenses/by-nc-sa/4.0/'

function open(url: string): void {
  void update.openExternal(url)
}

function goUpdate(): void {
  update.aboutVisible = false
  update.openCenter()
}
</script>

<template>
  <el-dialog
    v-model="visible"
    width="560px"
    append-to-body
    align-center
    class="about-dialog"
    :close-on-click-modal="true"
  >
    <template #header>
      <div class="about-head">
        <span class="about-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="24" height="24" fill="none">
            <path d="M16 3.5 27 9.8v12.4L16 28.5 5 22.2V9.8L16 3.5Z" stroke="currentColor" stroke-width="1.8" />
            <circle cx="16" cy="10.5" r="2.4" fill="currentColor" />
            <circle cx="10.2" cy="21" r="2.4" fill="currentColor" />
            <circle cx="21.8" cy="21" r="2.4" fill="currentColor" />
            <path d="M16 12.9 10.6 18.8M16 12.9l5.4 5.9M12.6 21h6.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
        </span>
        <div class="about-title">
          <b>关于 EVE-NG Desktop</b>
          <span>非官方 EVE-NG 实验桌面工作台 · v{{ build.version }}</span>
        </div>
      </div>
    </template>

    <div class="about-body">
      <div class="about-hero">
        <div class="hero-top">
          <b>EVE-NG Desktop</b>
          <span class="ver-chip">v{{ build.version }}</span>
        </div>
        <p>
          基于 EVE-NG 官方 HTTP API 的桌面工作台：浏览实验库、查看拓扑、拖动写回节点位置、启停与擦除节点、
          内嵌多标签控制台与厂商语法高亮、应用内抓包，以及本地逻辑拓扑图片库。
        </p>
        <p class="hero-sub">本项目不是 EVE-NG 官方产品，与 EVE-NG 官方无隶属关系。</p>
      </div>

      <section class="about-card">
        <div class="about-row">
          <span class="k">当前版本</span>
          <span class="v mono">v{{ build.version }}</span>
        </div>
        <div class="about-row">
          <span class="k">构建号</span>
          <span class="v mono" :title="build.builtAt">{{ build.buildId }}</span>
        </div>
        <div v-if="build.builtAt" class="about-row">
          <span class="k">构建时间</span>
          <span class="v mono">{{ build.builtAt }}</span>
        </div>
        <div class="about-row">
          <span class="k">维护者</span>
          <span class="v">{{ author.name }}（{{ author.github }}）</span>
        </div>
        <div class="about-row">
          <span class="k">许可协议</span>
          <span class="v">
            {{ author.license }}
            <el-button class="inline-btn" text type="primary" :icon="TopRight" @click="open(licenseUrl)">查看许可</el-button>
          </span>
        </div>
        <div class="about-row">
          <span class="k">官方仓库</span>
          <span class="v">
            <el-button class="inline-btn" text type="primary" :icon="Link" @click="open(repoUrl)">{{ author.githubRepo }}</el-button>
          </span>
        </div>
        <div class="about-row">
          <span class="k">Release 下载</span>
          <span class="v">
            <el-button class="inline-btn" text type="primary" :icon="Link" @click="open(releasesUrl)">GitHub Releases</el-button>
          </span>
        </div>
      </section>

      <div v-if="author.statement" class="about-statement">
        {{ author.statement }}
      </div>

      <section class="about-card">
        <div class="about-card-title">致谢与借鉴</div>
        <p class="about-note">
          <el-button class="inline-btn" text type="primary" @click="open(labExamUrl)">EVE-NG Lab Exam</el-button>
          由本人（Caigou / NarakuEric，CC BY-NC-SA 4.0）开发，本项目的认证续期、控制台代理与更新中心参考了它的实现与实测结论；
          <el-button class="inline-btn" text type="primary" @click="open(assistantUrl)">EVE-NG Pro助手</el-button>
          （开发者 wamoyu）在无线信号仿真、抓包与线缆交互等功能设计上提供了重要参考；
          感谢 <el-button class="inline-btn" text type="primary" @click="open(forumUrl)">eml 论坛</el-button>
          与 EVE-NG Pro 中国区代理 hbugs001 在测试环境与 API 实测中的支持。
          拓扑渲染使用随包内置的 UNL-topology 内核与 jsPlumb，其他第三方组件许可见安装目录下的
          <span class="mono">THIRD-PARTY-NOTICES.md</span>、<span class="mono">NOTICE</span> 与
          <span class="mono">LICENSE</span>。
        </p>
      </section>
    </div>

    <template #footer>
      <div class="about-foot">
        <span class="about-copy">Copyright (c) {{ author.since }} {{ author.name }} · {{ author.license }}</span>
        <div class="about-actions">
          <el-button :icon="Refresh" @click="goUpdate">检查更新</el-button>
          <el-button :icon="Link" @click="open(repoUrl)">GitHub 仓库</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.about-head {
  display: flex;
  align-items: center;
  gap: 11px;
  padding-right: 28px;
}

.about-mark {
  flex: none;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  color: var(--primary);
  background: var(--primary-soft);
  border: 1px solid var(--primary-border);
}

.about-title {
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

.about-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 66vh;
  overflow-y: auto;
  padding-right: 2px;
}

.about-hero {
  padding: 14px 15px;
  border-radius: 13px;
  border: 1px solid var(--primary-border);
  background:
    radial-gradient(280px 120px at 100% 0%, var(--primary-soft-2), transparent 72%),
    var(--panel-2);

  .hero-top {
    display: flex;
    align-items: center;
    gap: 9px;

    b {
      font-size: 19px;
      letter-spacing: 0.2px;
      color: var(--text);
    }
  }

  p {
    margin-top: 8px;
    font-size: 12.5px;
    line-height: 1.75;
    color: var(--text-2);
  }

  .hero-sub {
    margin-top: 6px;
    font-size: 11.5px;
    color: var(--text-3);
  }
}

.ver-chip {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  color: var(--primary-deep);
  background: var(--primary-soft);
  border: 1px solid var(--primary-border);
}

.about-card {
  padding: 8px 14px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--panel);
}

.about-card-title {
  padding: 4px 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.about-row {
  display: flex;
  align-items: flex-start;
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
}

.inline-btn {
  height: auto !important;
  min-height: 0;
  margin: 0 !important;
  padding: 0 2px !important;
  font-size: 12px !important;
  vertical-align: baseline;

  .el-icon {
    margin-right: 2px;
  }
}

.about-statement {
  padding: 11px 13px;
  border-radius: 12px;
  border: 1px solid var(--ok-line);
  background: var(--ok-bg);
  color: var(--ok-text);
  font-size: 11.5px;
  line-height: 1.7;
}

.about-note {
  padding-bottom: 6px;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--text-2);
}

.about-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;

  .about-copy {
    font-size: 11px;
    color: var(--text-3);
  }

  .about-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;

    :deep(.el-button + .el-button) {
      margin-left: 0;
    }
  }
}
</style>
