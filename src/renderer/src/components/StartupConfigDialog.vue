<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, Delete, Edit, Plus } from '@element-plus/icons-vue'
import { errorMessage, unwrap } from '@/api'
import { useWorkspaceStore } from '@/stores/workspace'
import type { EveConfigSet } from '@shared/types'

const props = defineProps<{ modelValue: boolean; labPath: string }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  changed: []
}>()

const workspace = useWorkspaceStore()
const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const sets = computed(() => (workspace.snapshot?.configSets ?? []).filter((s) => String(s.id) !== '1'))
const nodes = computed(() => workspace.snapshot?.nodes ?? [])
const newName = ref('')
const busy = ref(false)
const editingId = ref<number | null>(null)
const editingName = ref('')
const saveNodeId = ref<number | null>(null)
const saveSetId = ref<string>('')

async function refresh(): Promise<void> {
  if (props.labPath) await workspace.loadLabSnapshot()
  emit('changed')
}

async function add(): Promise<void> {
  const name = newName.value.trim()
  if (!name || busy.value || !props.labPath) return
  busy.value = true
  try {
    const id = await unwrap(window.eve.startupConfigs.add(props.labPath, name))
    newName.value = ''
    await refresh()
    if (id) saveSetId.value = String(id)
    ElMessage.success(`已创建启动配置「${name}」`)
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    busy.value = false
  }
}

function startEdit(item: EveConfigSet): void {
  editingId.value = Number(item.id)
  editingName.value = item.name
}

async function commitEdit(): Promise<void> {
  if (editingId.value === null || !editingName.value.trim() || busy.value) return
  busy.value = true
  try {
    await unwrap(window.eve.startupConfigs.rename(props.labPath, editingId.value, editingName.value.trim()))
    editingId.value = null
    await refresh()
    ElMessage.success('已重命名')
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    busy.value = false
  }
}

async function remove(item: EveConfigSet): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除启动配置「${item.name}」？该配置下各节点已保存的启动配置将一并删除，不可撤销。`,
      '删除启动配置',
      { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  try {
    await unwrap(window.eve.startupConfigs.remove(props.labPath, Number(item.id)))
    await refresh()
    ElMessage.success('已删除')
  } catch (err) {
    ElMessage.error(errorMessage(err))
  }
}

async function saveNodeConfig(): Promise<void> {
  if (saveNodeId.value === null || !saveSetId.value || busy.value || !props.labPath) return
  busy.value = true
  try {
    const data = await unwrap(
      window.eve.startupConfigs.getNodeConfigText(props.labPath, saveNodeId.value, 'default')
    )
    await unwrap(
      window.eve.startupConfigs.putConfig(props.labPath, saveNodeId.value, {
        id: saveNodeId.value,
        data,
        cfsid: saveSetId.value
      })
    )
    const node = nodes.value.find((n) => n.id === saveNodeId.value)
    await refresh()
    ElMessage.success(`已把「${node?.name || saveNodeId.value}」的当前配置保存到所选启动配置`)
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    busy.value = false
  }
}

watch(visible, (open) => {
  if (open) {
    if (!saveSetId.value && sets.value.length) saveSetId.value = String(sets.value[0].id)
    if (saveNodeId.value === null && nodes.value.length) saveNodeId.value = nodes.value[0].id
  }
})
</script>

<template>
  <el-dialog
    v-model="visible"
    width="600px"
    append-to-body
    align-center
    draggable
    class="startup-config-dialog"
    title="管理启动配置"
  >
    <div class="sc-body">
      <div class="sc-add">
        <el-input
          v-model="newName"
          size="small"
          placeholder="新建启动配置名称，如 golden"
          @keyup.enter="add"
        />
        <el-button size="small" type="primary" :icon="Plus" :loading="busy" :disabled="!newName.trim()" @click="add">
          新建
        </el-button>
      </div>

      <div class="sc-title">默认（Default） · 另有 {{ sets.length }} 个启动配置</div>
      <div v-if="!sets.length" class="sc-empty">还没有自定义启动配置。</div>
      <div v-else class="sc-list">
        <div v-for="item in sets" :key="item.id" class="sc-row">
          <template v-if="editingId === Number(item.id)">
            <el-input v-model="editingName" size="small" @keyup.enter="commitEdit" />
            <el-button size="small" type="primary" :loading="busy" @click="commitEdit">保存</el-button>
            <el-button size="small" @click="editingId = null">取消</el-button>
          </template>
          <template v-else>
            <span class="sc-id mono">#{{ item.id }}</span>
            <b class="sc-name">{{ item.name }}</b>
            <el-button size="small" text :icon="Edit" title="重命名" @click="startEdit(item)" />
            <el-button size="small" text :icon="Delete" title="删除" @click="remove(item)" />
          </template>
        </div>
      </div>

      <template v-if="sets.length && nodes.length">
        <div class="sc-title">把节点当前配置保存到指定启动配置</div>
        <div class="sc-save">
          <el-select v-model="saveNodeId" size="small" placeholder="节点">
            <el-option v-for="node in nodes" :key="node.id" :label="node.name" :value="node.id" />
          </el-select>
          <span class="sc-arrow">→</span>
          <el-select v-model="saveSetId" size="small" placeholder="目标启动配置">
            <el-option v-for="item in sets" :key="item.id" :label="item.name" :value="String(item.id)" />
          </el-select>
          <el-button size="small" :icon="Check" :loading="busy" :disabled="!saveNodeId || !saveSetId" @click="saveNodeConfig">
            保存
          </el-button>
        </div>
      </template>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.sc-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sc-add,
.sc-save {
  display: flex;
  align-items: center;
  gap: 8px;

  :deep(.el-select),
  :deep(.el-input:first-child) {
    flex: 1;
    min-width: 0;
  }
}

.sc-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-3);
}

.sc-empty {
  padding: 18px;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
  border: 1px dashed var(--line);
  border-radius: 10px;
}

.sc-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.sc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--line-soft);
  border-radius: 9px;
  background: var(--panel-2);

  :deep(.el-input) {
    flex: 1;
  }
}

.sc-id {
  font-size: 11px;
  color: var(--text-3);
}

.sc-name {
  flex: 1;
  font-size: 12.5px;
  color: var(--text);
}

.sc-arrow {
  color: var(--text-3);
  font-size: 13px;
}
</style>
