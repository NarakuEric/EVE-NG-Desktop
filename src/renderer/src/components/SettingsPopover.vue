<script setup lang="ts">
import { Brush, Check } from '@element-plus/icons-vue'
import {
  MONO_FONTS,
  TERM_FONT_SIZES,
  THEMES,
  UI_FONTS,
  useAppearanceStore,
  type MonoFontId,
  type ThemeId,
  type UiFontId
} from '@/stores/appearance'
import { TERM_HIGHLIGHT_OPTIONS, type TermHighlightMode } from '@shared/term-highlight'
import { TRAFFIC_FLOW_STYLES, type TrafficFlowStyle } from '@shared/traffic-map'
import { computed } from 'vue'
import { useTrafficStore } from '@/stores/traffic'

const appearance = useAppearanceStore()
const traffic = useTrafficStore()

const flowStyleHint = computed(
  () => TRAFFIC_FLOW_STYLES.find((item) => item.id === traffic.style)?.hint ?? ''
)

function pickFlowStyle(id: TrafficFlowStyle): void {
  traffic.setStyle(id)
}

function pickTheme(id: ThemeId): void {
  appearance.setTheme(id)
}

function themeSwatch(theme: (typeof THEMES)[number]): Record<string, string> {
  return {
    background: `linear-gradient(135deg, ${theme.swatch[0]} 0 46%, ${theme.swatch[1]} 46% 78%, ${theme.swatch[2]} 78% 100%)`
  }
}
</script>

<template>
  <el-popover placement="bottom-end" :width="350" trigger="click" popper-class="appearance-popper">
    <template #reference>
      <el-button class="appearance-btn" text circle :icon="Brush" title="外观与字体（主题 / 字体 / 字号 / 终端高亮）" />
    </template>

    <div class="appearance-panel">
      <div class="ap-head">
        <b>外观与字体</b>
        <span>设置会立即生效并保存在本机 · 控制台模式请在登录页选择</span>
      </div>

      <section class="ap-section">
        <label class="ap-label">主题</label>
        <div class="ap-themes" role="radiogroup" aria-label="主题">
          <el-button
            v-for="theme in THEMES"
            :key="theme.id"
            class="ap-theme"
            :class="{ active: appearance.theme === theme.id }"
            role="radio"
            :aria-checked="appearance.theme === theme.id"
            :title="theme.hint"
            @click="pickTheme(theme.id)"
          >
            <span class="ap-swatch" :style="themeSwatch(theme)">
              <el-icon v-if="appearance.theme === theme.id"><Check /></el-icon>
            </span>
            <span class="ap-theme-name">{{ theme.label }}</span>
          </el-button>
        </div>
      </section>

      <section class="ap-section">
        <label class="ap-label">流量动画（线缆流向）</label>
        <div class="ap-flows" role="radiogroup" aria-label="流量动画样式">
          <el-button
            v-for="style in TRAFFIC_FLOW_STYLES"
            :key="style.id"
            class="ap-flow"
            :class="{ active: traffic.style === style.id }"
            role="radio"
            :aria-checked="traffic.style === style.id"
            :title="style.hint"
            @click="pickFlowStyle(style.id)"
          >
            {{ style.label }}
          </el-button>
        </div>
        <span class="ap-tip">{{ flowStyleHint }} · 去程用规则色，回程用对比色</span>
      </section>

      <section class="ap-section">
        <label class="ap-label">界面字体</label>
        <el-select
          :teleported="false"
          :model-value="appearance.uiFont"
          size="small"
          style="width: 100%"
          @update:model-value="appearance.setUiFont($event as UiFontId)"
        >
          <el-option v-for="font in UI_FONTS" :key="font.id" :label="font.label" :value="font.id" />
        </el-select>
      </section>

      <section class="ap-section">
        <label class="ap-label">终端语法高亮</label>
        <el-select
          :teleported="false"
          :model-value="appearance.termHighlight"
          size="small"
          style="width: 100%"
          @update:model-value="appearance.setTermHighlight($event as TermHighlightMode)"
        >
          <el-option
            v-for="option in TERM_HIGHLIGHT_OPTIONS"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </el-select>
        <span class="ap-tip">按提示符与命令自动识别设备厂商并高亮输出</span>
      </section>

      <section class="ap-section two">
        <div>
          <label class="ap-label">代码 / 终端字体</label>
          <el-select
            :teleported="false"
            :model-value="appearance.monoFont"
            size="small"
            style="width: 100%"
            @update:model-value="appearance.setMonoFont($event as MonoFontId)"
          >
            <el-option v-for="font in MONO_FONTS" :key="font.id" :label="font.label" :value="font.id" />
          </el-select>
        </div>
        <div class="ap-size">
          <label class="ap-label">终端字号</label>
          <el-select
            :teleported="false"
            :model-value="appearance.termFontSize"
            size="small"
            style="width: 100%"
            @update:model-value="appearance.setTermFontSize(Number($event))"
          >
            <el-option v-for="size in TERM_FONT_SIZES" :key="size" :label="`${size} px`" :value="size" />
          </el-select>
        </div>
      </section>

    </div>
  </el-popover>
</template>

<style scoped lang="scss">
.ap-flows {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.ap-flow {
  height: 32px !important;
  margin: 0 !important;
  padding: 0 6px !important;
  border-radius: 9px !important;
  border: 1px solid var(--line) !important;
  background: var(--panel-2) !important;
  color: var(--text-2) !important;
  font-size: 12px !important;

  &:hover {
    border-color: var(--primary-border) !important;
  }

  &.active,
  &.active:hover {
    border-color: var(--primary) !important;
    background: var(--primary-soft) !important;
    color: var(--primary-deep) !important;
    box-shadow: 0 0 0 2px var(--primary-soft-2);
  }
}

.appearance-btn {
  width: 30px !important;
  height: 30px !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 1px solid transparent !important;
  border-radius: 9px !important;
  background: transparent !important;
  color: var(--text-3) !important;
  font-size: 15px;

  &:hover {
    color: var(--primary) !important;
    background: var(--hover) !important;
    border-color: var(--primary-border) !important;
  }
}

.appearance-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  color: var(--text);
}

.ap-tip {
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-3);
}

.ap-head {
  display: flex;
  flex-direction: column;
  gap: 2px;

  b {
    font-size: 13.5px;
    font-weight: 600;
  }

  span {
    font-size: 11.5px;
    color: var(--text-3);
  }
}

.ap-section {
  display: flex;
  flex-direction: column;
  gap: 7px;

  &.two {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
    gap: 10px;
  }
}

.ap-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-2);
}

.ap-themes {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.ap-theme {
  display: flex !important;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  height: auto !important;
  margin: 0 !important;
  padding: 8px 4px 7px !important;
  border-radius: 10px !important;
  border: 1px solid var(--line) !important;
  background: var(--panel-2) !important;
  color: var(--text-2) !important;
  cursor: pointer;
  transition: all 0.15s ease;

  & > :deep(span) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  &:hover {
    border-color: var(--primary-border) !important;
  }

  &.active,
  &.active:hover {
    border-color: var(--primary) !important;
    background: var(--primary-soft) !important;
    color: var(--primary-deep) !important;
    box-shadow: 0 0 0 2px var(--primary-soft-2);
  }

  .ap-theme-name {
    font-size: 11.5px;
    font-weight: 500;
  }
}

.ap-swatch {
  width: 34px;
  height: 24px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  color: #ffffff;
  border: 1px solid rgba(0, 0, 0, 0.08);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.25);

  .el-icon {
    font-size: 13px;
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45));
  }
}

</style>
