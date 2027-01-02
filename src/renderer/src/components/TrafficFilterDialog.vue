<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Edit, Plus, QuestionFilled, Refresh, VideoPlay } from '@element-plus/icons-vue'
import { errorMessage, unwrap } from '@/api'
import BpfHelpDialog from './BpfHelpDialog.vue'
import { replyColorOf } from '@shared/traffic-map'
import { loadReplyColorOverrides, saveReplyColorOverride } from '@/stores/traffic'
import type { TrafficFilterInfo, TrafficFilterInput } from '@shared/types'

const bpfHelpVisible = ref(false)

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
const replyOverrides = ref<Record<string, string>>({})
const loading = ref(false)
const saving = ref(false)
const editingUuid = ref('')
interface FilterForm {
  expr: string
  title: string
  color: string
  /** 回程（回包）颜色；默认等于去程颜色的对比色 */
  replyColor: string
  enabled: boolean
  timeout: number
}
const form = ref<FilterForm>({
  expr: '',
  title: '',
  color: '#38bdf8',
  replyColor: replyColorOf('#38bdf8'),
  enabled: true,
  timeout: 5000
})

const editing = computed(() => Boolean(editingUuid.value))
/** 回程颜色是否偏离自动对比色（偏离时才会保存为自定义回程色） */
const replyCustom = computed(
  () => form.value.replyColor.toLowerCase() !== replyColorOf(form.value.color || '#38bdf8').toLowerCase()
)

// 去程颜色变化时，如果回程仍是自动色则跟随更新为新的对比色
watch(
  () => form.value.color,
  (next, prev) => {
    if (!prev) return
    const prevAuto = replyColorOf(prev || '#38bdf8').toLowerCase()
    if (!form.value.replyColor || form.value.replyColor.toLowerCase() === prevAuto) {
      form.value.replyColor = replyColorOf(next || '#38bdf8')
    }
  }
)

function refreshOverrides(): void {
  replyOverrides.value = loadReplyColorOverrides(props.labPath)
}

function replyColorFor(item: TrafficFilterInfo): string {
  return replyOverrides.value[item.uuid] || replyColorOf(item.color || '#38bdf8')
}

function resetReplyAuto(): void {
  form.value.replyColor = replyColorOf(form.value.color || '#38bdf8')
}

async function load(): Promise<void> {
  if (!props.labPath) return
  loading.value = true
  try {
    filters.value = await unwrap(window.eve.traffic.filters(props.labPath))
    refreshOverrides()
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    loading.value = false
  }
}

function resetForm(): void {
  editingUuid.value = ''
  form.value = {
    expr: '',
    title: '',
    color: '#38bdf8',
    replyColor: replyColorOf('#38bdf8'),
    enabled: true,
    timeout: 5000
  }
}

function startEdit(item: TrafficFilterInfo): void {
  editingUuid.value = item.uuid
  const color = item.color || '#38bdf8'
  const override = replyOverrides.value[item.uuid]
  form.value = {
    expr: item.expr,
    title: item.title,
    color,
    replyColor: override || replyColorOf(color),
    enabled: item.enabled !== 0,
    timeout: item.timeout || 5000
  }
}

async function save(): Promise<void> {
  if (!form.value.expr?.trim() || saving.value || !props.labPath) return
  saving.value = true
  const payload: TrafficFilterInput = {
    expr: form.value.expr,
    title: form.value.title,
    color: form.value.color,
    enabled: form.value.enabled,
    timeout: form.value.timeout
  }
  const override = replyCustom.value && form.value.replyColor ? form.value.replyColor : null
  try {
    let uuid = editingUuid.value
    if (editing.value) {
      await unwrap(window.eve.traffic.updateFilter(props.labPath, editingUuid.value, payload))
      ElMessage.success('已更新过滤规则')
    } else {
      uuid = String(
        (await unwrap(window.eve.traffic.addFilter(props.labPath, payload))) || ''
      )
      ElMessage.success('已添加过滤规则')
    }
    // 回程颜色保存在本机（EVE 规则只有单个颜色字段）
    if (uuid) saveReplyColorOverride(props.labPath, uuid, override)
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
    saveReplyColorOverride(props.labPath, item.uuid, null)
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
          placeholder="BPF 或显示过滤表达式：icmp、tcp port 179、host 192.168.1.1"
        />
        <el-tooltip content="查看 BPF 过滤语法帮助与常用示例（点击示例可填入）" placement="top">
          <el-button text size="small" :icon="QuestionFilled" @click="bpfHelpVisible = true">帮助</el-button>
        </el-tooltip>
        <el-input v-model="form.title" size="small" placeholder="名称（可选）" style="width: 150px" />
      </div>

      <div class="flt-style">
        <div class="flt-field">
          <label>去程颜色</label>
          <el-color-picker v-model="form.color" size="small" />
        </div>
        <div class="flt-field">
          <label>回程颜色</label>
          <el-color-picker v-model="form.replyColor" size="small" />
          <el-button v-if="replyCustom" text size="small" class="flt-auto" @click="resetReplyAuto">恢复自动</el-button>
        </div>
        <div class="flt-field">
          <label>高亮时长</label>
          <el-input-number
            v-model="form.timeout"
            size="small"
            :min="1000"
            :max="60000"
            :step="1000"
            controls-position="right"
            style="width: 108px"
          />
          <span class="flt-unit">ms</span>
        </div>
        <el-checkbox v-model="form.enabled" size="small">启用</el-checkbox>
        <div class="flt-style-actions">
          <el-button size="small" :icon="editing ? Edit : Plus" :loading="saving" :disabled="!form.expr?.trim()" @click="save">
            {{ editing ? '保存修改' : '添加规则' }}
          </el-button>
          <el-button v-if="editing" size="small" @click="resetForm">取消</el-button>
        </div>
      </div>
      <p class="flt-hint">
        去程（发包）使用规则颜色，回程（回包）默认使用对比色，也可自行指定。线缆流光按真实报文逐个显示（不循环）：开启报文捕获时由抓包逐包驱动；未开启时由 EVE 流量洞察的累计命中增量驱动，发几个包就显示几个。未配置并启用规则时不会显示流光；高亮时长为 EVE 过滤规则 timeout，仅影响 EVE 端的高亮保持。
      </p>

      <div class="flt-list-head">
        <span>已配置 {{ filters.length }} 条规则</span>
        <div class="flt-list-actions">
          <el-button size="small" text :icon="Refresh" @click="load">刷新</el-button>
          <el-button size="small" :icon="VideoPlay" :disabled="!filters.length" @click="activate">激活到实验</el-button>
        </div>
      </div>

      <div v-if="loading" class="flt-empty">正在读取…</div>
      <div v-else-if="!filters.length" class="flt-empty">还没有过滤规则。添加并激活后，即使不开报文捕获，也能在线缆上看到流量流光。</div>
      <div v-else class="flt-list">
        <div v-for="item in filters" :key="item.uuid" class="flt-row">
          <span class="flt-dots" title="去程 / 回程颜色">
            <i class="flt-dot" :style="{ background: item.color || '#38bdf8' }"></i>
            <i class="flt-dot rep" :style="{ background: replyColorFor(item) }"></i>
          </span>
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

  <BpfHelpDialog v-model="bpfHelpVisible" @apply="(expr) => (form.expr = expr)" />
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

.flt-style {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 9px;
  background: var(--panel-2);
}

.flt-field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
}

.flt-unit {
  font-size: 11px;
  color: var(--text-3);
}

.flt-style-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

.flt-hint {
  margin: -4px 0 0;
  font-size: 11px;
  line-height: 1.65;
  color: var(--text-3);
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

.flt-dots {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.flt-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;

  &.rep {
    border-radius: 2px;
    transform: rotate(45deg);
  }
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
