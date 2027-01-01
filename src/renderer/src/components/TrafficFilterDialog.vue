<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Edit, Plus, QuestionFilled, Refresh, VideoPlay } from '@element-plus/icons-vue'
import { errorMessage, unwrap } from '@/api'
import { useUpdateStore } from '@/stores/update'
import type { TrafficFilterInfo, TrafficFilterInput } from '@shared/types'

const update = useUpdateStore()
const bpfHelpUrl = 'https://www.tcpdump.org/manpages/pcap-filter.7.html'

function openBpfHelp(): void {
  void update.openExternal(bpfHelpUrl)
}

const props = defineProps<{ modelValue: boolean; labPath: string }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  changed: []
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const filters = ref<TrafficFilterInfo[]>([])
const loading = ref(false)
const saving = ref(false)
const editingUuid = ref('')
const form = ref<TrafficFilterInput>({
  expr: '',
  title: '',
  color: '#38bdf8',
  enabled: true,
  timeout: 5000
})

const editing = computed(() => Boolean(editingUuid.value))

async function load(): Promise<void> {
  if (!props.labPath) return
  loading.value = true
  try {
    filters.value = await unwrap(window.eve.traffic.filters(props.labPath))
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    loading.value = false
  }
}

function resetForm(): void {
  editingUuid.value = ''
  form.value = { expr: '', title: '', color: '#38bdf8', enabled: true, timeout: 5000 }
}

function startEdit(item: TrafficFilterInfo): void {
  editingUuid.value = item.uuid
  form.value = {
    expr: item.expr,
    title: item.title,
    color: item.color || '#38bdf8',
    enabled: item.enabled !== 0,
    timeout: item.timeout || 5000
  }
}

async function save(): Promise<void> {
  if (!form.value.expr?.trim() || saving.value || !props.labPath) return
  saving.value = true
  const payload: TrafficFilterInput = JSON.parse(JSON.stringify(form.value))
  try {
    if (editing.value) {
      await unwrap(window.eve.traffic.updateFilter(props.labPath, editingUuid.value, payload))
      ElMessage.success('已更新过滤规则')
    } else {
      await unwrap(window.eve.traffic.addFilter(props.labPath, payload))
      ElMessage.success('已添加过滤规则')
    }
    resetForm()
    await load()
    emit('changed')
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    saving.value = false
  }
}

async function remove(item: TrafficFilterInfo): Promise<void> {
  try {
    await ElMessageBox.confirm(`删除过滤规则「${item.title || item.expr}」？`, '删除规则', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }
  try {
    await unwrap(window.eve.traffic.deleteFilter(props.labPath, item.uuid))
    // 同步 EVE 侧已激活规则集，避免被删除的规则继续通过 /traffic-ws 推送旧命中
    await window.eve.traffic.activateFilters(props.labPath).catch(() => undefined)
    if (editingUuid.value === item.uuid) resetForm()
    await load()
    emit('changed')
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

async function activate(): Promise<void> {
  if (!props.labPath) return
  try {
    const res = await unwrap(window.eve.traffic.activateFilters(props.labPath))
    ElMessage.success(`规则已激活（${res?.activated ?? 0} 条）`)
    emit('changed')
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

watch(visible, (open) => {
  if (open) {
    resetForm()
    void load()
  }
})
</script>

<template>
  <el-dialog
    v-model="visible"
    width="640px"
    append-to-body
    align-center
    draggable
    class="filter-dialog"
    title="流量过滤规则"
  >
    <div class="flt-body">
      <div class="flt-form">
        <el-input
          v-model="form.expr"
          size="small"
          placeholder="BPF 或显示过滤表达式：icmp、tcp port 179、host 12.1.1.1"
        />
        <el-tooltip content="打开 BPF / libpcap 过滤语法在线帮助" placement="top">
          <el-button text size="small" :icon="QuestionFilled" @click="openBpfHelp">帮助</el-button>
        </el-tooltip>
        <el-input v-model="form.title" size="small" placeholder="名称（可选）" style="width: 150px" />
        <el-color-picker v-model="form.color" size="small" />
        <el-checkbox v-model="form.enabled" size="small">启用</el-checkbox>
        <el-button size="small" :icon="editing ? Edit : Plus" :loading="saving" :disabled="!form.expr?.trim()" @click="save">
          {{ editing ? '保存修改' : '添加规则' }}
        </el-button>
        <el-button v-if="editing" size="small" @click="resetForm">取消</el-button>
      </div>

      <div class="flt-list-head">
        <span>已配置 {{ filters.length }} 条规则</span>
        <div class="flt-list-actions">
          <el-button size="small" text :icon="Refresh" @click="load">刷新</el-button>
          <el-button size="small" :icon="VideoPlay" :disabled="!filters.length" @click="activate">激活到实验</el-button>
        </div>
      </div>

      <div v-if="loading" class="flt-empty">正在读取…</div>
      <div v-else-if="!filters.length" class="flt-empty">还没有过滤规则；添加并激活后，无需打开报文捕获也能在线缆上看到流光。</div>
      <div v-else class="flt-list">
        <div v-for="item in filters" :key="item.uuid" class="flt-row">
          <i class="flt-dot" :style="{ background: item.color || '#38bdf8' }"></i>
          <div class="flt-main">
            <b>{{ item.title || item.expr }}</b>
            <code>{{ item.expr }}</code>
          </div>
          <span class="flt-state" :class="{ off: item.enabled === 0 }">{{ item.enabled === 0 ? '停用' : '启用' }}</span>
          <el-button size="small" text :icon="Edit" title="编辑" @click="startEdit(item)" />
          <el-button size="small" text :icon="Delete" title="删除" @click="remove(item)" />
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.flt-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.flt-form {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;

  :deep(.el-input:first-child) {
    flex: 1;
    min-width: 220px;
  }
}

.flt-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-3);
}

.flt-list-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.flt-empty {
  padding: 24px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
  border: 1px dashed var(--line);
  border-radius: 10px;
}

.flt-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 320px;
  overflow-y: auto;
}

.flt-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 9px;
  background: var(--panel-2);
}

.flt-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.flt-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;

  b {
    font-size: 12px;
    color: var(--text);
  }

  code {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.flt-state {
  font-size: 11px;
  color: var(--ok-text);
  flex: none;

  &.off {
    color: var(--text-3);
  }
}
</style>
