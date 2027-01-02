<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { Close, Link, Lock, User } from '@element-plus/icons-vue'
import { useSessionStore } from '@/stores/session'
import { useUpdateStore } from '@/stores/update'
import { friendlyAuthMessage } from '@shared/auth-message'

const session = useSessionStore()
const update = useUpdateStore()
const form = reactive({
  url: session.profile.url,
  username: session.profile.username,
  password: session.profile.password,
  remember: session.profile.remember,
  consoleMode: session.profile.consoleMode || 'direct'
})
const error = ref('')
const version = ref(__BUILD_META__.version)
const savedServers = computed(() => session.servers)

function serverKey(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase()
}

/** 选中已保存服务器时，自动带出该服务器对应的用户名、密码与控制台模式；输入新地址时清空旧凭据避免串用 */
function applyServer(url: string): void {
  const key = serverKey(url)
  const saved = session.servers.find((item) => serverKey(item.url) === key)
  if (saved) {
    form.username = saved.username
    form.password = saved.password
    form.remember = saved.remember
    form.consoleMode = saved.consoleMode || 'direct'
    return
  }
  form.username = ''
  form.password = ''
}

async function removeServer(url: string): Promise<void> {
  await session.removeServer(url)
  if (serverKey(form.url) === serverKey(url)) form.url = ''
}

onMounted(async () => {
  try {
    const info = await window.eve.app.info()
    version.value = info.version
  } catch {
    /* 保留默认版本号 */
  }
})

function loginErrorMessage(message: string): string {
  return friendlyAuthMessage(message)
}

async function submit(): Promise<void> {
  if (session.loginBusy) return
  error.value = ''
  if (!form.url.trim()) {
    error.value = '请填写服务器地址'
    return
  }
  if (!form.username.trim()) {
    error.value = '请填写用户名'
    return
  }
  if (!form.password) {
    error.value = '请填写密码'
    return
  }
  try {
    await session.login({
      url: form.url.trim(),
      username: form.username.trim(),
      password: form.password,
      remember: form.remember,
      consoleMode: form.consoleMode === 'h5-only' ? 'h5-only' : 'direct'
    })
  } catch (err) {
    error.value = loginErrorMessage(err instanceof Error ? err.message : String(err))
  }
}
</script>

<template>
  <div class="login">
    <section class="hero">
      <div class="brand">
        <span class="mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="30" height="30" fill="none">
            <path d="M16 3.5 27 9.8v12.4L16 28.5 5 22.2V9.8L16 3.5Z" stroke="currentColor" stroke-width="1.8" />
            <circle cx="16" cy="10.5" r="2.4" fill="currentColor" />
            <circle cx="10.2" cy="21" r="2.4" fill="currentColor" />
            <circle cx="21.8" cy="21" r="2.4" fill="currentColor" />
            <path d="M16 12.9 10.6 18.8M16 12.9l5.4 5.9M12.6 21h6.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
        </span>
        <div class="brand-text">
          <b>EVE-NG Desktop</b>
          <span>实验桌面工作台</span>
        </div>
      </div>

      <div class="hero-copy">
        <p class="kicker">EVE-NG DESKTOP</p>
        <h1>把 EVE-NG 实验<br />装进一张安静的工作台。</h1>
        <p class="sub">
          基于 EVE-NG 官方 API 的桌面工作台：浏览实验库、查看拓扑、启停节点、内嵌控制台，一处完成。
        </p>
      </div>

      <svg class="hero-art" viewBox="0 0 560 300" fill="none" aria-hidden="true">
        <g stroke="rgba(148,197,255,.28)" stroke-width="1.2">
          <path d="M90 150 C 170 60, 250 60, 330 110 S 470 190, 520 90" />
          <path d="M90 150 C 180 220, 260 250, 350 210 S 470 160, 520 90" />
          <path d="M120 240 C 200 180, 280 170, 420 245" />
          <path d="M330 110 C 380 150, 400 60, 520 90" />
        </g>
        <g fill="rgba(94,234,212,.9)">
          <circle cx="90" cy="150" r="5" />
          <circle cx="330" cy="110" r="4" />
        </g>
        <g fill="rgba(147,197,253,.9)">
          <circle cx="520" cy="90" r="4" />
          <circle cx="350" cy="210" r="3.5" />
          <circle cx="120" cy="240" r="3.5" />
          <circle cx="420" cy="245" r="3.5" />
        </g>
        <g fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.16)" stroke-width="1">
          <rect x="60" y="128" width="60" height="44" rx="10" />
          <rect x="300" y="88" width="60" height="44" rx="10" />
          <rect x="490" y="68" width="60" height="44" rx="10" />
        </g>
      </svg>

      <ul class="features">
        <li>
          <span class="f-ico">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6">
              <circle cx="6" cy="6" r="2.2" />
              <circle cx="18" cy="6" r="2.2" />
              <circle cx="12" cy="18" r="2.2" />
              <path d="m8 7 3 8.8M16 7l-3 8.8M8.2 6h7.6" stroke-linecap="round" />
            </svg>
          </span>
          <div>
            <b>拓扑画布</b>
            <p>原样呈现节点与链路，可拖动写回</p>
          </div>
        </li>
        <li>
          <span class="f-ico">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6">
              <rect x="3" y="4" width="18" height="12" rx="2.5" />
              <path d="M8 20h8M12 16v4" stroke-linecap="round" />
            </svg>
          </span>
          <div>
            <b>节点控制台</b>
            <p>多标签终端内嵌在应用内，双击节点即可打开</p>
          </div>
        </li>
        <li>
          <span class="f-ico">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M4 6h16M4 12h16M4 18h10" stroke-linecap="round" />
              <circle cx="19" cy="18" r="2" />
            </svg>
          </span>
          <div>
            <b>位置可写回</b>
            <p>拖动节点或网络会写回 EVE 位置；不新建、删除节点与连线</p>
          </div>
        </li>
      </ul>

    </section>

    <section class="panel">
      <div class="form-card">
        <h2>连接服务器</h2>
        <p class="hint">
          使用 EVE-NG 账号登录。同一账号只允许一处在线，连接会使其他终端的会话失效。
        </p>

        <div v-if="session.authNotice" class="notice">
          <el-alert :title="session.authNotice" type="warning" :closable="false" show-icon />
        </div>

        <el-form label-position="top" @submit.prevent="submit">
          <el-form-item label="服务器地址">
            <el-select
              v-model="form.url"
              class="server-select"
              size="large"
              filterable
              allow-create
              default-first-option
              :reserve-keyword="false"
              placeholder="选择已保存的服务器，或输入新地址"
              spellcheck="false"
              autocomplete="off"
              @change="applyServer"
            >
              <template #prefix>
                <el-icon><Link /></el-icon>
              </template>
              <el-option v-for="item in savedServers" :key="item.url" :label="item.url" :value="item.url">
                <div class="srv-option">
                  <span class="srv-url">{{ item.url }}</span>
                  <span class="srv-meta">
                    <span class="srv-user">{{ item.username || '未保存用户名' }}</span>
                    <span class="srv-mode">{{ item.consoleMode === 'h5-only' ? 'HTML5' : 'Direct' }}</span>
                  </span>
                  <el-icon class="srv-del" title="移除该服务器" @click.stop="removeServer(item.url)">
                    <Close />
                  </el-icon>
                </div>
              </el-option>
            </el-select>
            <p class="mode-hint">每台服务器会分别记住自己的用户名、密码与控制台模式</p>
          </el-form-item>
          <el-form-item label="用户名">
            <el-input
              v-model="form.username"
              size="large"
              placeholder="EVE-NG 用户名"
              :prefix-icon="User"
              autocomplete="off"
            />
          </el-form-item>
          <el-form-item label="密码">
            <el-input
              v-model="form.password"
              size="large"
              type="password"
              show-password
              placeholder="登录密码"
              :prefix-icon="Lock"
              @keyup.enter="submit"
            />
          </el-form-item>

          <el-form-item label="控制台模式（Console Mode）">
            <el-select v-model="form.consoleMode" class="mode-select" size="large" style="width: 100%">
              <el-option label="Direct Console" value="direct" />
              <el-option label="HTML5 Console" value="h5-only" />
            </el-select>
            <p class="mode-hint">
              {{
                form.consoleMode === 'h5-only'
                  ? 'HTML5 Console：通过 EVE 控制台票据（H5 通道）访问节点，适用于只开放网页控制台的服务器'
                  : 'Direct Console：直连节点 Telnet 端口，适用于自托管 EVE-NG 服务器'
              }}
            </p>
          </el-form-item>

          <div class="row">
            <el-checkbox v-model="form.remember">记住密码</el-checkbox>
            <span class="enc-tip">凭据经系统安全存储加密，仅保存在本机</span>
          </div>

          <div v-if="error" class="notice">
            <el-alert :title="error" type="error" :closable="false" show-icon />
          </div>

          <el-button type="primary" size="large" class="submit" native-type="submit" :loading="session.loginBusy" @click="submit">
            连接服务器
          </el-button>
        </el-form>

        <div class="form-foot">
          <span>EVE-NG Desktop v{{ version }}</span>
          <span class="foot-links">
            <el-button class="foot-link" text size="small" @click="update.openCenter()">更新中心</el-button>
            <span class="dot">·</span>
            <el-button class="foot-link" text size="small" @click="update.openAbout()">关于</el-button>
          </span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
.login {
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(440px, 0.85fr);
  background: var(--bg);
}

.hero {
  position: relative;
  overflow: hidden;
  padding: 44px 56px 36px;
  display: flex;
  flex-direction: column;
  color: #e6eefb;
  background:
    radial-gradient(820px 520px at 88% 6%, rgba(59, 108, 246, 0.36), transparent 62%),
    radial-gradient(680px 460px at 6% 96%, rgba(20, 184, 166, 0.2), transparent 62%),
    linear-gradient(155deg, #0b1626 0%, #0f2038 55%, #0c1a2d 100%);

  &::before {
    content: '';
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255, 255, 255, 0.035) 1px, transparent 1px);
    background-size: 44px 44px;
    mask-image: radial-gradient(circle at 30% 40%, black, transparent 78%);
    pointer-events: none;
  }
}

.brand {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
}

.mark {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 13px;
  color: #5eead4;
  background: rgba(94, 234, 212, 0.1);
  border: 1px solid rgba(94, 234, 212, 0.25);
}

.brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;

  b {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: #ffffff;
  }

  span {
    font-size: 12px;
    color: #8fa7c6;
    letter-spacing: 1px;
  }
}

.hero-copy {
  position: relative;
  margin-top: 84px;
  max-width: 560px;
}

.kicker {
  font-size: 11px;
  letter-spacing: 2.6px;
  color: #5eead4;
  margin-bottom: 18px;
  font-weight: 600;
}

h1 {
  font-size: clamp(30px, 3.3vw, 44px);
  line-height: 1.24;
  font-weight: 600;
  letter-spacing: 0.3px;
  color: #ffffff;
}

.sub {
  margin-top: 20px;
  font-size: 14px;
  line-height: 1.85;
  color: #9db2cf;
  max-width: 460px;
}

.hero-art {
  position: absolute;
  right: -50px;
  top: 84px;
  width: 60%;
  max-width: 560px;
  opacity: 0.85;
  pointer-events: none;
}

.features {
  position: relative;
  margin: auto 0 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;

  li {
    display: flex;
    gap: 12px;
    padding: 14px 14px 15px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(148, 178, 214, 0.14);
    backdrop-filter: blur(4px);
  }

  b {
    display: block;
    font-size: 13px;
    font-weight: 600;
    color: #f1f6ff;
    margin-bottom: 4px;
  }

  p {
    font-size: 12px;
    line-height: 1.65;
    color: #8ea4c2;
  }
}

.f-ico {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  color: #7dd3fc;
  background: rgba(59, 130, 246, 0.16);
}

.panel {
  display: grid;
  place-items: center;
  padding: 40px;
  background:
    radial-gradient(600px 380px at 100% 0%, var(--primary-glow), transparent 65%),
    var(--bg);
}

.form-card {
  width: 100%;
  max-width: 408px;
  padding: 34px 34px 26px;
  border-radius: 20px;
  background: var(--panel);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-card);

  h2 {
    font-size: 22px;
    font-weight: 600;
    letter-spacing: 0.2px;
  }

  .hint {
    margin: 10px 0 22px;
    font-size: 12.5px;
    line-height: 1.75;
    color: var(--text-2);
  }
}

.notice {
  margin-bottom: 16px;
}

:deep(.el-form-item) {
  margin-bottom: 16px;
}

:deep(.el-form-item__label) {
  font-size: 12.5px;
  color: var(--text-2);
  font-weight: 500;
  padding-bottom: 6px;
}

:deep(.el-input__wrapper) {
  border-radius: 10px;
  padding: 2px 12px;
  box-shadow: 0 0 0 1px var(--line-strong) inset;

  &.is-focus {
    box-shadow: 0 0 0 1.5px var(--primary) inset;
  }
}

.server-select {
  width: 100%;

  :deep(.el-select__wrapper) {
    border-radius: 10px;
    padding: 2px 12px;
    box-shadow: 0 0 0 1px var(--line-strong) inset;
    min-height: 44px;

    &.is-focused {
      box-shadow: 0 0 0 1.5px var(--primary) inset;
    }
  }

  :deep(.el-select__prefix) {
    color: var(--text-3);
    font-size: 15px;
    margin-right: 6px;
  }
}

.srv-option {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  width: 100%;

  .srv-url {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
  }

  .srv-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    font-size: 11px;
    color: var(--text-3);
  }

  .srv-mode {
    padding: 1px 6px;
    border-radius: 6px;
    background: var(--primary-soft);
    color: var(--primary-deep);
    font-size: 10.5px;
    line-height: 16px;
  }

  .srv-del {
    flex: none;
    font-size: 13px;
    color: var(--text-3);
    border-radius: 5px;

    &:hover {
      color: #ef4444;
      background: rgba(239, 68, 68, 0.1);
    }
  }
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 2px 0 18px;
}

.enc-tip {
  font-size: 11px;
  color: var(--text-3);
}

.mode-hint {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-3);
}

.submit {
  width: 100%;
  height: 44px;
  border-radius: 10px;
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: 0.5px;
  box-shadow: 0 8px 18px rgba(59, 108, 246, 0.26);
}

.form-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line-soft);
  font-size: 11.5px;
  color: var(--text-3);
}

.foot-links {
  display: inline-flex;
  align-items: center;
  gap: 2px;

  .dot {
    color: var(--line-strong);
  }

  .foot-link {
    height: auto !important;
    margin: 0 !important;
    padding: 0 3px !important;
    font-size: 11.5px !important;
    color: var(--text-2) !important;

    &:hover {
      color: var(--primary) !important;
    }
  }
}

@media (max-width: 1080px) {
  .login {
    grid-template-columns: minmax(0, 1fr) minmax(400px, 0.9fr);
  }

  .features {
    grid-template-columns: 1fr;

    li:nth-child(n + 3) {
      display: none;
    }
  }

  .hero-art {
    display: none;
  }
}
</style>
