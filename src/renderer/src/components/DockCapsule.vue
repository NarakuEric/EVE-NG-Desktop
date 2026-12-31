<script setup lang="ts">
import { Aim, Monitor } from '@element-plus/icons-vue'
import { useCapsuleStore } from '@/stores/capsule'
import { useUiStore } from '@/stores/ui'
const capsule = useCapsuleStore()
const ui = useUiStore()

function restore(id: string): void {
  capsule.remove(id)
  if (id.startsWith('capture:')) {
    void window.eve.captureWindow.restore(id)
  } else if (id === 'capture') {
    ui.restoreCapture()
  } else {
    void window.eve.windowConsole.restore()
  }
}
</script>

<template>
  <div v-if="capsule.items.length" class="dock-capsule">
    <el-button
      v-for="item in capsule.items"
      :key="item.id"
      class="capsule-pill"
      :title="`还原${item.label}`"
      @click="restore(item.id)"
    >
      <el-icon><Aim v-if="item.id.startsWith('capture')" /><Monitor v-else /></el-icon>
      <span>{{ item.label }}</span>
      <small v-if="item.hint">{{ item.hint }}</small>
    </el-button>
  </div>
</template>

<style scoped lang="scss">
.dock-capsule {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px;
  border-radius: 999px;
  background: var(--panel-glass);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-md);
  backdrop-filter: blur(8px);
}

.capsule-pill {
  height: 30px !important;
  margin: 0 !important;
  padding: 0 12px !important;
  border-radius: 999px !important;
  border: 1px solid var(--primary-border) !important;
  background: var(--primary-soft) !important;
  color: var(--primary-deep) !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  gap: 6px;

  & > :deep(span) {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  small {
    font-size: 10.5px;
    color: var(--text-3);
  }

  &:hover {
    border-color: var(--primary) !important;
    background: var(--primary-soft-2) !important;
  }
}
</style>
