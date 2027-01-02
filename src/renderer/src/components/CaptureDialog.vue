<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Close, Delete, Download, Minus, QuestionFilled, Refresh, VideoPause, VideoPlay } from '@element-plus/icons-vue'
import { useUiStore } from '@/stores/ui'
import { useCapsuleStore } from '@/stores/capsule'
import { useTrafficStore } from '@/stores/traffic'
import { useWorkspaceStore } from '@/stores/workspace'
import { errorMessage, unwrap } from '@/api'
import {
  parsePacket,
  compileDisplayFilter,
  isValidDisplayFilter,
  type ParsedPacket
} from '@shared/packet'
import { buildFollowStream, type FollowStreamData } from '@shared/follow'
import BpfHelpDialog from './BpfHelpDialog.vue'
import FollowStreamPane from './FollowStreamPane.vue'
import PacketDetailPane from './PacketDetailPane.vue'
import type {
  CaptureAgentHealth,
  CaptureAgentSession,
  CapturePacketWire,
  CaptureStreamEvent,
  CaptureWindowInit,
  EveInterface
} from '@shared/types'

interface CapturedPacket {
  n: number
  ts: number
  len: number
  /** 原始 base64（重放时原样发回） */
  wire: string
  raw: Uint8Array
  parsed: ParsedPacket
  /** 全局抓包时该报文的来源节点与接口 */
  source?: string
}

interface LabIface {
  key: string
  nodeId: number
  ifaceId: number
  nodeName: string
  ifaceName: string
}

const ROW_H = 26
const MAX_PACKETS = 5000
const PROTO_CHIPS = [
  { value: 'ALL', label: '全部' },
  { value: 'TCP', label: 'TCP' },
  { value: 'UDP', label: 'UDP' },
  { value: 'ICMP', label: 'ICMP' },
  { value: 'ARP', label: 'ARP' },
  { value: 'DNS', label: 'DNS' },
  { value: 'HTTP', label: 'HTTP' },
  { value: 'TLS', label: 'TLS' },
  { value: 'IPv6', label: 'IPv6' }
]
const props = defineProps<{ standalone?: boolean }>()
const ui = useUiStore()
const workspace = useWorkspaceStore()
const capsule = useCapsuleStore()
const traffic = useTrafficStore()

/** 报文捕获窗口中的 BPF 帮助（应用内弹窗，点击示例直接填入） */
const bpfHelpVisible = ref(false)

const visible = computed({
  get: () => (props.standalone ? true : ui.captureDialogVisible && !ui.captureMinimized),
  set: (value: boolean) => {
    if (value) return
    if (props.standalone) {
      window.eve.captureWindow.close()
      return
    }
    // 缩小到胶囊时 Element Plus 会同步一次 update:modelValue(false)，此时不能真正关闭抓包
    if (!ui.captureMinimized) ui.closeCapture()
  }
})

function capsuleHint(): string {
  return capturing.value ? `${packets.value.length} 包 · 捕获中` : '报文捕获已缩小'
}

function syncCapsule(): void {
  if (props.standalone) {
    window.eve.captureWindow.updateCapsule(capsuleHint())
    return
  }
  if (!ui.captureDialogVisible) return
  capsule.upsert({
    id: 'capture',
    label: '报文捕获',
    hint: capsuleHint()
  })
}

function minimizeCapture(): void {
  ui.minimizeCapture()
  syncCapsule()
}

function closeWindow(): void {
  window.eve.captureWindow.close()
}

const runningNodes = computed(() => (workspace.snapshot?.nodes ?? []).filter((node) => node.status === 2))

// ---------- 节点 / 接口 ----------
const selectedNodeId = ref<number | null>(null)
const interfaces = ref<EveInterface[]>([])
const selectedIfaceId = ref<number | null>(null)
const ifaceLoading = ref(false)
const ifaceError = ref('')

/** selectedNodeId === 0 表示实验级全局抓包（监听所有运行中节点的接口） */
const isGlobal = computed(() => selectedNodeId.value === 0)
const selectedNode = computed(
  () => runningNodes.value.find((node) => node.id === selectedNodeId.value) ?? null
)
const selectedIface = computed(
  () => interfaces.value.find((item) => item.id === selectedIfaceId.value) ?? null
)
const captureTargetLabel = computed(() => {
  if (session.value?.global || isGlobal.value) return '整个实验 · 所有接口'
  const node = session.value?.nodeName || selectedNode.value?.name || ''
  const iface = session.value?.ifaceName || selectedIface.value?.name || ''
  return node ? (iface ? `${node} · ${iface}` : node) : ''
})

async function loadInterfaces(nodeId: number | null): Promise<void> {
  interfaces.value = []
  selectedIfaceId.value = null
  ifaceError.value = ''
  if (nodeId === null || nodeId === 0 || !workspace.labPath) return
  ifaceLoading.value = true
  try {
    const res = await window.eve.nodeInterfaces(workspace.labPath, nodeId)
    if (!res.ok) {
      ifaceError.value = res.error.message
      return
    }
    if (selectedNodeId.value !== nodeId) return
    interfaces.value = res.data
    selectedIfaceId.value = res.data.length ? res.data[0].id : null
  } catch (err) {
    ifaceError.value = errorMessage(err)
  } finally {
    if (selectedNodeId.value === nodeId) ifaceLoading.value = false
  }
}

// 实验内所有运行中节点的接口（报文重放目标选择用）
const labIfaces = ref<LabIface[]>([])
const labIfacesLoading = ref(false)
let labIfacesSeq = 0

async function loadLabIfaces(): Promise<void> {
  const seq = ++labIfacesSeq
  const nodes = runningNodes.value
  labIfacesLoading.value = true
  const out: LabIface[] = []
  for (const node of nodes) {
    if (!workspace.labPath) break
    try {
      const res = await window.eve.nodeInterfaces(workspace.labPath, node.id)
      if (res.ok) {
        for (const it of res.data) {
          out.push({
            key: `${node.id}:${it.id}`,
            nodeId: node.id,
            ifaceId: it.id,
            nodeName: node.name,
            ifaceName: it.name
          })
        }
      }
    } catch {
      /* 忽略单个节点的接口读取失败 */
    }
  }
  if (seq !== labIfacesSeq) return
  labIfaces.value = out
  labIfacesLoading.value = false
}

// ---------- capture-agent 健康状态 ----------
const agentHealth = ref<CaptureAgentHealth | null>(null)
const agentError = ref('')
const healthLoading = ref(false)

async function checkHealth(): Promise<void> {
  healthLoading.value = true
  agentError.value = ''
  try {
    agentHealth.value = await unwrap(window.eve.capture.agentHealth())
  } catch (err) {
    agentHealth.value = null
    agentError.value = errorMessage(err)
  } finally {
    healthLoading.value = false
  }
}

// ---------- 抓包状态 ----------
const starting = ref(false)
const stopping = ref(false)
const exporting = ref(false)
const capturing = ref(false)
const streamConnected = ref(false)
const session = ref<CaptureAgentSession | null>(null)
const activeSessionId = ref('')
const endReason = ref('')
const lastStats = ref<{ packets: number; bytes: number; dropped?: number } | null>(null)
const errorText = ref('')
const bpfFilter = ref('')

const packets = shallowRef<CapturedPacket[]>([])

watch([capturing, () => packets.value.length], () => {
  if (props.standalone || ui.captureMinimized) syncCapsule()
})
const received = ref(0)
const pausedDisplay = ref(false)
const follow = ref(true)
const filterText = ref('')
const protocolFilter = ref('ALL')
const selectedN = ref<number | null>(null)

const filterValid = computed(() => isValidDisplayFilter(filterText.value))
const filterFn = computed(() => (filterValid.value ? compileDisplayFilter(filterText.value) : null))

const canStart = computed(
  () =>
    !starting.value &&
    (isGlobal.value || (!!selectedNode.value && !!selectedIface.value)) &&
    !ifaceLoading.value &&
    !!agentHealth.value &&
    !capturing.value
)

const protocolPredicate = (parsed: ParsedPacket): boolean => {
  const chip = protocolFilter.value
  if (chip === 'ALL') return true
  if (chip === 'IPv6') return parsed.protocols.includes('ipv6')
  return parsed.protocols.includes(chip.toLowerCase())
}

const filteredPackets = computed(() => {
  const fn = filterFn.value
  const chip = protocolFilter.value
  if (!fn && chip === 'ALL') return packets.value
  return packets.value.filter((item) => protocolPredicate(item.parsed) && (!fn || fn(item.parsed)))
})

// ---------- 实时速率 ----------
const ratePps = ref(0)
const rateBps = ref(0)
let rateRing: { t: number; bytes: number }[] = []
let rateTimer: ReturnType<typeof setInterval> | null = null

function resetRate(): void {
  rateRing = []
  ratePps.value = 0
  rateBps.value = 0
}

function pushRate(bytes: number, count: number): void {
  const now = Date.now()
  for (let i = 0; i < count; i += 1) rateRing.push({ t: now, bytes: count > 0 ? bytes / count : bytes })
  if (rateRing.length > 20000) rateRing.splice(0, rateRing.length - 20000)
}

function tickRate(): void {
  const now = Date.now()
  const windowMs = 1000
  while (rateRing.length && now - rateRing[0].t > 2500) rateRing.shift()
  const recent = rateRing.filter((item) => now - item.t >= 0 && now - item.t <= windowMs)
  ratePps.value = recent.length
  rateBps.value = recent.reduce((sum, item) => sum + item.bytes, 0)
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

const rateText = computed(() => `${ratePps.value} pkt/s · ${formatBytes(rateBps.value)}/s`)

// ---------- 滚动 / 表格 ----------
const scrollEl = ref<HTMLDivElement | null>(null)
const scrollTop = ref(0)
const viewportHeight = ref(320)

const range = computed(() => {
  const total = filteredPackets.value.length
  const start = Math.max(0, Math.floor(scrollTop.value / ROW_H) - 4)
  const count = Math.ceil((viewportHeight.value || 320) / ROW_H) + 8
  return { start, end: Math.min(total, start + count) }
})

const visiblePackets = computed(() => filteredPackets.value.slice(range.value.start, range.value.end))

const selectedPacket = computed(() => {
  if (selectedN.value === null) return null
  return packets.value.find((item) => item.n === selectedN.value) ?? null
})

function onScroll(): void {
  const el = scrollEl.value
  if (!el) return
  scrollTop.value = el.scrollTop
  viewportHeight.value = el.clientHeight
}

function resetScroll(): void {
  scrollTop.value = 0
  if (scrollEl.value) scrollEl.value.scrollTop = 0
}

let pendingScroll = false
function scheduleAutoScroll(): void {
  if (!follow.value || pausedDisplay.value || pendingScroll) return
  pendingScroll = true
  nextTick(() => {
    pendingScroll = false
    const el = scrollEl.value
    if (el && follow.value && !pausedDisplay.value) {
      el.scrollTop = el.scrollHeight
      scrollTop.value = el.scrollTop
      viewportHeight.value = el.clientHeight
    }
  })
}

watch([filterText, protocolFilter], () => {
  resetScroll()
})

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

function formatTime(ts: number): string {
  if (!Number.isFinite(ts)) return '—'
  const date = new Date(ts * 1000)
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

function protoClass(protocol: string): string {
  switch (protocol) {
    case 'TCP':
      return 'tcp'
    case 'UDP':
      return 'udp'
    case 'ICMP':
    case 'ICMPv6':
      return 'icmp'
    case 'ARP':
      return 'arp'
    case 'DNS':
    case 'HTTP':
    case 'TLS':
    case 'DHCP':
      return 'app'
    default:
      return 'other'
  }
}

// ---------- 追踪流 ----------
const followOpen = ref(false)
const followData = ref<FollowStreamData | null>(null)

function buildFollow(n: number | null): void {
  if (n === null) {
    followData.value = null
    return
  }
  const inputs = packets.value.map((item) => ({ n: item.n, raw: item.raw, parsed: item.parsed }))
  followData.value = buildFollowStream(inputs, n)
}

function openFollow(): void {
  if (selectedN.value === null) return
  const pkt = selectedPacket.value
  if (!pkt) return
  if (pkt.parsed.transport !== 'TCP' && pkt.parsed.transport !== 'UDP') {
    ElMessage.info('只有 TCP / UDP 报文支持追踪流')
    return
  }
  buildFollow(selectedN.value)
  if (!followData.value) {
    ElMessage.warning('无法构建追踪流：缺少端口或地址信息')
    return
  }
  followOpen.value = true
}

function refreshFollow(): void {
  if (selectedN.value === null) return
  buildFollow(selectedN.value)
  ElMessage.success('已按当前已捕获报文重新重组')
}

function closeFollow(): void {
  followOpen.value = false
}

function onFollowSelect(n: number): void {
  selectedN.value = n
}

// ---------- 报文重放 ----------
const replayVisible = ref(false)
const replayTargetKey = ref('')
const replayBusy = ref(false)

function openReplay(): void {
  const pkt = selectedPacket.value
  if (!pkt) return
  const s = session.value
  const preferred = s ? `${s.nodeId}:${s.ifaceId}` : ''
  replayTargetKey.value = labIfaces.value.some((it) => it.key === preferred)
    ? preferred
    : (labIfaces.value[0]?.key ?? '')
  replayVisible.value = true
}

async function doReplay(): Promise<void> {
  const pkt = selectedPacket.value
  const sid = activeSessionId.value
  if (!pkt || !sid || replayBusy.value) return
  const target = labIfaces.value.find((it) => it.key === replayTargetKey.value)
  replayBusy.value = true
  try {
    const res = await unwrap(
      window.eve.capture.replay(sid, {
        data: pkt.wire,
        nodeId: target?.nodeId,
        ifaceId: target?.ifaceId
      })
    )
    const where = target ? `${target.nodeName} · ${target.ifaceName}` : session.value?.nodeName || '捕获接口'
    ElMessage.success(`已重放 #${pkt.n}（${res.sent} 字节）到 ${where}（${res.tap}）`)
    replayVisible.value = false
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    replayBusy.value = false
  }
}

// ---------- 抓包事件 ----------
let offEvents: (() => void) | null = null

function handleEvent(event: CaptureStreamEvent): void {
  if (!event || !event.sessionId) return
  if (activeSessionId.value && event.sessionId !== activeSessionId.value) return
  if (event.type === 'start') {
    streamConnected.value = true
    if (event.session) session.value = event.session
    return
  }
  if (event.type === 'error') {
    errorText.value = event.message || '捕获通道错误'
    capturing.value = false
    streamConnected.value = false
    stopping.value = false
    return
  }
  if (event.type === 'end') {
    capturing.value = false
    streamConnected.value = false
    stopping.value = false
    endReason.value = event.reason || '已停止'
    lastStats.value = event.stats ?? null
    if (event.stats?.packets !== undefined) received.value = Math.max(received.value, event.stats.packets)
    if (!endReason.value.includes('已停止') && !endReason.value.includes('窗口已关闭')) {
      ElMessage.warning(`捕获结束：${endReason.value}`)
    }
    return
  }
  if (event.type === 'packets' && Array.isArray(event.items)) {
    const items = event.items as CapturePacketWire[]
    received.value += items.length
    pushRate(
      items.reduce((sum, it) => sum + (Number(it.len) || 0), 0),
      items.length
    )
    if (pausedDisplay.value) return
    const batch: CapturedPacket[] = []
    for (const item of items) {
      try {
        const raw = decodeBase64(item.data)
        const parsed = parsePacket(raw, item.len)
        // 全局抓包由服务端随包提供来源节点 / 接口；单接口抓包沿用当前选择
        const srcNodeId = item.nodeId ?? (isGlobal.value ? null : selectedNodeId.value)
        const srcIfaceId = item.ifaceId ?? (isGlobal.value ? null : selectedIfaceId.value)
        if (srcNodeId !== null && srcIfaceId !== null) {
          traffic.onCapturedPacket(srcNodeId, srcIfaceId, parsed)
          // 独立抓包窗口的报文同步到主窗口，驱动线缆流量方向动画
          window.eve.captureWindow.emitFlow({
            nodeId: srcNodeId,
            ifaceId: srcIfaceId,
            protocol: parsed.appProtocol || parsed.protocol || 'TCP',
            srcMac: parsed.srcMac,
            dstMac: parsed.dstMac,
            info: parsed.info,
            tcpFlags: parsed.tcpFlags,
            srcPort: parsed.srcPort,
            dstPort: parsed.dstPort,
            transport: parsed.transport
          })
        }
        const hit = isGlobal.value
          ? labIfaces.value.find((f) => f.nodeId === srcNodeId && f.ifaceId === srcIfaceId)
          : undefined
        batch.push({
          n: item.n,
          ts: item.ts,
          len: item.len,
          wire: item.data,
          raw,
          parsed,
          source: isGlobal.value
            ? hit
              ? `${hit.nodeName} ${hit.ifaceName}`
              : item.tap || (srcNodeId !== null ? `#${srcNodeId}` : '-')
            : undefined
        })
      } catch {
        /* 单包解析失败忽略 */
      }
    }
    if (!batch.length) return
    const merged = [...packets.value, ...batch]
    packets.value = merged.length > MAX_PACKETS ? merged.slice(merged.length - MAX_PACKETS) : merged
    scheduleAutoScroll()
  }
}

// ---------- 操作 ----------
function resetCaptureState(): void {
  packets.value = []
  received.value = 0
  selectedN.value = null
  endReason.value = ''
  errorText.value = ''
  lastStats.value = null
  pausedDisplay.value = false
  follow.value = true
  filterText.value = ''
  protocolFilter.value = 'ALL'
  followOpen.value = false
  followData.value = null
  resetRate()
  resetScroll()
}

async function startCapture(): Promise<void> {
  const node = selectedNode.value
  const iface = selectedIface.value
  const labId = workspace.snapshot?.meta.id
  const global = isGlobal.value
  if ((!global && (!node || !iface)) || starting.value || capturing.value || !workspace.labPath) return
  if (!labId) {
    ElMessage.error('当前实验缺少实验 ID（lab UUID），无法定位捕获接口')
    return
  }
  resetCaptureState()
  starting.value = true
  try {
    const filter = bpfFilter.value.trim() || undefined
    const res = await unwrap(
      global
        ? window.eve.capture.startGlobal({ labId, labPath: workspace.labPath, filter })
        : window.eve.capture.startAgent({
            labId,
            labPath: workspace.labPath,
            nodeId: node!.id,
            nodeName: node!.name,
            ifaceId: iface!.id,
            ifaceName: iface!.name,
            filter
          })
    )
    session.value = res
    activeSessionId.value = res.id
    capturing.value = true
    stopping.value = false
    streamConnected.value = false
    // 开始捕获时同步开启线缆流量展示，无需再手动点「流量」
    if (!traffic.enabled) await traffic.toggle()
    void loadLabIfaces()
    nextTick(() => {
      const el = scrollEl.value
      if (el) viewportHeight.value = el.clientHeight
    })
  } catch (err) {
    errorText.value = errorMessage(err)
    ElMessage.error(errorText.value)
  } finally {
    starting.value = false
  }
}

async function stopCapture(): Promise<void> {
  const id = activeSessionId.value
  if (!id || stopping.value) return
  if (!capturing.value) return
  stopping.value = true
  try {
    await unwrap(window.eve.capture.stopAgent(id))
  } catch (err) {
    stopping.value = false
    capturing.value = false
    ElMessage.error(errorMessage(err))
  }
}

function clearPackets(): void {
  packets.value = []
  received.value = 0
  selectedN.value = null
  lastStats.value = null
  followOpen.value = false
  followData.value = null
  resetRate()
  resetScroll()
}

async function exportPcap(): Promise<void> {
  const id = activeSessionId.value
  if (!id || exporting.value) return
  exporting.value = true
  try {
    const path = workspace.labPath.split('/').filter(Boolean).pop()?.replace(/\.unl$/i, '') || 'lab'
    const nodeName = session.value?.nodeName || selectedNode.value?.name || 'node'
    const ifaceName = session.value?.ifaceName || selectedIface.value?.name || 'iface'
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const suggested = `${path}_${nodeName}_${ifaceName}_${stamp}.pcap`
    const res = await unwrap(window.eve.capture.exportPcap(id, suggested))
    if (res) {
      ElMessage.success(`已导出 pcap（${(res.size / 1024).toFixed(1)} KB）：${res.path}`)
    }
  } catch (err) {
    ElMessage.error(errorMessage(err))
  } finally {
    exporting.value = false
  }
}

function stopQuietly(): void {
  const id = activeSessionId.value
  if (id && capturing.value) {
    void window.eve.capture.stopAgent(id).catch(() => undefined)
  }
  capturing.value = false
  stopping.value = false
  streamConnected.value = false
  activeSessionId.value = ''
  session.value = null
}

// ---------- 生命周期 / 监听 ----------
const active = computed(() => props.standalone || ui.captureDialogVisible)

watch(
  active,
  (open) => {
    if (open) {
      resetCaptureState()
      session.value = null
      activeSessionId.value = ''
      const preset = ui.capturePresetNodeId
      const hit = preset !== null && runningNodes.value.some((node) => node.id === preset)
      selectedNodeId.value = hit ? preset : (runningNodes.value[0]?.id ?? null)
      if (workspace.labPath) void loadInterfaces(selectedNodeId.value)
      void loadLabIfaces()
      void checkHealth()
      nextTick(() => {
        const el = scrollEl.value
        if (el) viewportHeight.value = el.clientHeight
        if (!rateTimer) rateTimer = setInterval(tickRate, 500)
      })
    } else {
      capsule.remove('capture')
      stopQuietly()
      resetCaptureState()
      if (rateTimer) {
        clearInterval(rateTimer)
        rateTimer = null
      }
    }
  },
  { immediate: true }
)

watch(selectedNodeId, (nodeId, previous) => {
  if (!active.value || nodeId === previous || capturing.value) return
  void loadInterfaces(nodeId)
})

watch(
  () => runningNodes.value.map((n) => `${n.id}:${n.status}`).join(','),
  () => {
    if (!active.value || capturing.value) return
    if (selectedNodeId.value === null && runningNodes.value.length) {
      const preset = ui.capturePresetNodeId
      selectedNodeId.value =
        preset !== null && runningNodes.value.some((n) => n.id === preset)
          ? preset
          : runningNodes.value[0].id
      void loadInterfaces(selectedNodeId.value)
    } else if (selectedNodeId.value !== null && !interfaces.value.length && workspace.labPath) {
      void loadInterfaces(selectedNodeId.value)
    }
    void loadLabIfaces()
  },
  { immediate: true }
)

watch(
  () => workspace.labPath,
  (labPath) => {
    if (!active.value) return
    if (!props.standalone) {
      ui.closeCapture()
      return
    }
    // 主窗口状态同步到达时补选节点与接口（避免首次打开时接口列表为空）
    if (labPath && selectedNodeId.value !== null && !interfaces.value.length) {
      void loadInterfaces(selectedNodeId.value)
    }
  }
)

let offInit: (() => void) | null = null

function applyWindowInit(init: CaptureWindowInit | null): void {
  if (!init || !props.standalone) return
  ui.capturePresetNodeId = init.presetNodeId ?? null
  if (init.presetNodeId) {
    selectedNodeId.value = init.presetNodeId
    if (workspace.labPath) void loadInterfaces(init.presetNodeId)
    if (init.presetIfaceId) selectedIfaceId.value = init.presetIfaceId
  }
}

onMounted(() => {
  offEvents = window.eve.capture.onEvent(handleEvent)
  if (props.standalone) {
    offInit = window.eve.captureWindow.onInit(applyWindowInit)
    void window.eve.captureWindow.initState().then(applyWindowInit)
  }
})

onBeforeUnmount(() => {
  offEvents?.()
  offEvents = null
  offInit?.()
  offInit = null
  stopQuietly()
  if (rateTimer) {
    clearInterval(rateTimer)
    rateTimer = null
  }
})

// 供模板使用
const replayTarget = computed(() => labIfaces.value.find((it) => it.key === replayTargetKey.value) ?? null)
const previewLabel = computed(() => {
  const s = session.value
  if (!s) return ''
  return s.liveSnaplen > 0 ? `${s.liveSnaplen}B 预览` : '完整报文'
})
</script>

<template>
  <el-dialog
    v-model="visible"
    :width="standalone ? '100%' : 'min(1240px, 96vw)'"
    :top="standalone ? '0' : '4vh'"
    :fullscreen="standalone"
    :draggable="!standalone"
    :modal="!standalone"
    :show-close="false"
    append-to-body
    :close-on-click-modal="false"
    class="capture-dialog capture-agent-dialog"
    :class="{ 'capture-standalone': standalone }"
  >
    <template #header>
      <div class="capx-head">
        <div class="capx-title">
          <span class="capx-dot" :class="{ live: capturing }" aria-hidden="true"></span>
          <b>报文捕获</b>
          <span v-if="captureTargetLabel" class="capx-target">{{ captureTargetLabel }}</span>
          <span v-if="agentHealth" class="capx-badge ok">
            capture-agent {{ agentHealth.version }} · {{ agentHealth.tcpdumpVersion || 'tcpdump' }}
          </span>
          <span v-else-if="healthLoading" class="capx-badge">检测 capture-agent…</span>
          <span v-else class="capx-badge bad">capture-agent 未连接</span>
        </div>
        <div class="capx-head-actions">
          <el-button
            class="capx-retry"
            size="small"
            :icon="Refresh"
            :loading="healthLoading"
            title="重新检测 capture-agent"
            @click="checkHealth"
          >
            重新检测
          </el-button>
          <el-button
            class="capx-min"
            text
            circle
            :icon="Minus"
            title="缩小到右下角胶囊（捕获继续）"
            @click="minimizeCapture"
          />
          <template v-if="standalone">
            <el-button
              class="capx-min"
              text
              circle
              :icon="Close"
              title="关闭报文捕获窗口"
              @click="closeWindow"
            />
          </template>
          <el-button
            v-else
            class="capx-min"
            text
            circle
            :icon="Close"
            title="关闭"
            @click="visible = false"
          />
        </div>
      </div>
    </template>

    <div class="capx-body" :data-session-id="activeSessionId">
      <div v-if="agentError && !agentHealth" class="capx-agent-error">
        <b>未连接到 capture-agent（/api/capture-web）</b>
        <p>{{ agentError }}</p>
        <p>请在 EVE-NG 服务器安装 capture-agent 并重启 Apache，安装方法见 <code>agent/install.sh</code>。</p>
      </div>

      <div class="capx-toolbar">
        <el-select
          v-model="selectedNodeId"
          size="small"
          placeholder="选择运行中的节点"
          :disabled="capturing || starting"
          style="width: 190px"
        >
          <el-option label="整个实验（全局抓包）" :value="0" />
          <el-option
            v-for="node in runningNodes"
            :key="node.id"
            :label="`${node.name} · #${node.id} · ${node.template || node.type}`"
            :value="node.id"
          />
        </el-select>
        <el-select
          v-model="selectedIfaceId"
          size="small"
          :loading="ifaceLoading"
          :disabled="capturing || starting || ifaceLoading || isGlobal || !interfaces.length"
          :placeholder="isGlobal ? '所有运行中接口' : ifaceLoading ? '正在读取接口…' : '选择接口'"
          style="width: 150px"
        >
          <el-option
            v-for="iface in interfaces"
            :key="`${iface.type}-${iface.id}-${iface.name}`"
            :label="`${iface.name}${iface.type === 'serial' ? ' · 串口' : ''}`"
            :value="iface.id"
          />
        </el-select>

        <el-input
          v-model="bpfFilter"
          class="capx-bpf"
          size="small"
          clearable
          spellcheck="false"
          :disabled="capturing || starting"
          placeholder="BPF 过滤：icmp、tcp port 179"
          title="开始捕获时生效，使用 tcpdump 语法；全局抓包时通过内核 cBPF 过滤"
        />
        <el-tooltip content="查看 BPF 过滤语法帮助与常用示例（点击示例可填入）" placement="top">
          <el-button
            text
            size="small"
            class="capx-bpf-help"
            :icon="QuestionFilled"
            @click="bpfHelpVisible = true"
          >
            帮助
          </el-button>
        </el-tooltip>

        <el-button
          v-if="!capturing"
          type="primary"
          size="small"
          :icon="VideoPlay"
          :loading="starting"
          :disabled="!canStart"
          @click="startCapture"
        >
          开始捕获
        </el-button>
        <el-button
          v-else
          type="danger"
          size="small"
          :icon="VideoPause"
          :loading="stopping"
          @click="stopCapture"
        >
          停止捕获
        </el-button>
        <el-button
          size="small"
          :icon="pausedDisplay ? VideoPlay : VideoPause"
          :disabled="!capturing && !packets.length"
          :title="pausedDisplay ? '继续显示' : '暂停显示'"
          @click="pausedDisplay = !pausedDisplay"
        >
          {{ pausedDisplay ? '继续显示' : '暂停显示' }}
        </el-button>
        <el-button size="small" :icon="Delete" :disabled="!packets.length" @click="clearPackets">清空</el-button>
      </div>

      <div v-if="ifaceError" class="capx-inline-error">{{ ifaceError }}</div>
      <div v-if="!runningNodes.length" class="capx-inline-hint">
        当前实验没有运行中的节点，请先启动节点后再捕获。
      </div>

      <div class="capx-status">
        <span v-if="capturing" class="capx-state live"><i></i>{{ streamConnected ? '捕获中' : '连接捕获通道…' }}</span>
        <span v-else-if="endReason" class="capx-state ended">已结束：{{ endReason }}</span>
        <span v-else class="capx-state idle">未开始</span>
        <span v-if="session" class="capx-meta">
          <template v-if="session.global">
            整个实验 · {{ session.tapCount }} 个接口 · {{ previewLabel }}
          </template>
          <template v-else>
            tap <code>{{ session.tap }}</code> · {{ session.wrapper || 'node' }} · {{ previewLabel }}
          </template>
          <template v-if="session.filter"> · BPF <code>{{ session.filter }}</code></template>
        </span>
        <span class="capx-meta">
          已捕获 <b>{{ received }}</b> 包 · 列表 <b>{{ packets.length }}</b>
          <template v-if="filteredPackets.length !== packets.length"> · 匹配 <b>{{ filteredPackets.length }}</b></template>
          · 速率 <b>{{ rateText }}</b>
        </span>
        <span v-if="pausedDisplay" class="capx-pause">已暂停显示（捕获继续）</span>
        <span v-if="lastStats?.dropped" class="capx-pause">服务端丢弃 {{ lastStats.dropped }} 包</span>
        <span v-if="errorText" class="capx-error">{{ errorText }}</span>
        <el-button
          size="small"
          :icon="Download"
          :loading="exporting"
          :disabled="!activeSessionId || received === 0"
          title="把当前已捕获的完整报文导出为 pcap（可用 Wireshark 打开）"
          @click="exportPcap"
        >
          导出 pcap
        </el-button>
      </div>

      <div class="capx-filter">
        <el-input
          v-model="filterText"
          size="small"
          clearable
          spellcheck="false"
          :class="{ 'capx-filter-invalid': !filterValid }"
          :placeholder="filterValid ? '显示过滤：arp、tcp.port == 179、ip.addr == 10.0.0.1' : '过滤表达式无效，显示全部报文'"
        />
        <div class="capx-chips">
          <el-button
            v-for="chip in PROTO_CHIPS"
            :key="chip.value"
            class="capx-chip"
            :class="{ active: protocolFilter === chip.value }"
            @click="protocolFilter = chip.value"
          >
            {{ chip.label }}
          </el-button>
        </div>
        <el-checkbox v-model="follow" class="capx-follow" size="small">跟随最新</el-checkbox>
      </div>

      <div class="capx-table">
        <div class="capx-thead capx-grid" :class="{ global: isGlobal }">
          <span>No.</span>
          <span>时间</span>
          <span v-if="isGlobal">来源</span>
          <span>源</span>
          <span>目标</span>
          <span>协议</span>
          <span>长度</span>
          <span>信息</span>
        </div>
        <div ref="scrollEl" class="capx-tbody" @scroll="onScroll">
          <div v-if="!filteredPackets.length" class="capx-table-empty">
            {{
              packets.length
                ? '没有符合当前过滤条件的报文'
                : capturing
                  ? '正在等待报文…（请在节点控制台 ping 或触发协议流量）'
                  : '开始捕获后，这里会实时显示报文'
            }}
          </div>
          <div v-else class="capx-spacer" :style="{ height: `${filteredPackets.length * ROW_H}px` }">
            <div class="capx-rows" :style="{ transform: `translateY(${range.start * ROW_H}px)` }">
              <div
                v-for="pkt in visiblePackets"
                :key="pkt.n"
                class="capx-row capx-grid"
                :class="{ selected: pkt.n === selectedN, global: isGlobal }"
                @click="selectedN = pkt.n"
              >
                <span class="mono">{{ pkt.n }}</span>
                <span class="mono">{{ formatTime(pkt.ts) }}</span>
                <span v-if="isGlobal" class="mono ellipsis" :title="pkt.source">{{ pkt.source }}</span>
                <span class="mono ellipsis" :title="pkt.parsed.src">{{ pkt.parsed.src }}</span>
                <span class="mono ellipsis" :title="pkt.parsed.dst">{{ pkt.parsed.dst }}</span>
                <span><i class="capx-proto" :class="protoClass(pkt.parsed.protocol)">{{ pkt.parsed.protocol }}</i></span>
                <span class="mono">{{ pkt.len }}</span>
                <span class="mono ellipsis" :title="pkt.parsed.info">{{ pkt.parsed.info }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="capx-detail" :class="{ following: followOpen }">
        <FollowStreamPane
          v-if="followOpen"
          :stream="followData"
          :selected-n="selectedN"
          @select="onFollowSelect"
          @close="closeFollow"
          @refresh="refreshFollow"
        />
        <PacketDetailPane v-else :packet="selectedPacket" @follow="openFollow" @replay="openReplay" />
      </div>
    </div>

    <template #footer>
      <div class="capx-foot">
        <span class="capx-foot-note">由 capture-agent 实时捕获 · 支持重放与追踪流</span>
      </div>
    </template>
  </el-dialog>

  <el-dialog
    v-model="replayVisible"
    width="440px"
    append-to-body
    title="报文重放"
    class="capture-replay-dialog"
    :close-on-click-modal="false"
  >
    <div v-if="selectedPacket" class="rpl-body">
      <div class="rpl-pkt">
        <b>#{{ selectedPacket.n }}</b>
        <i class="capx-proto" :class="protoClass(selectedPacket.parsed.protocol)">{{ selectedPacket.parsed.protocol }}</i>
        <span class="mono ellipsis">{{ selectedPacket.len }} 字节</span>
        <div class="rpl-info">{{ selectedPacket.parsed.src }} → {{ selectedPacket.parsed.dst }} · {{ selectedPacket.parsed.info }}</div>
      </div>
      <label class="rpl-label">重放到接口（报文将原样从该接口注入）</label>
      <el-select v-model="replayTargetKey" style="width: 100%" placeholder="选择运行中节点的接口">
        <el-option
          v-for="it in labIfaces"
          :key="it.key"
          :label="`${it.nodeName} · ${it.ifaceName}`"
          :value="it.key"
        />
      </el-select>
      <p class="rpl-hint">
        将原样注入所选接口；跨节点重放时请选择接收方接口。
        <template v-if="replayTarget"> 将注入 <code>{{ replayTarget.nodeName }} · {{ replayTarget.ifaceName }}</code>。</template>
      </p>
    </div>
    <template #footer>
      <el-button size="small" @click="replayVisible = false">取消</el-button>
      <el-button size="small" type="primary" :loading="replayBusy" :disabled="!selectedPacket" @click="doReplay">
        重放
      </el-button>
    </template>
  </el-dialog>

  <BpfHelpDialog v-model="bpfHelpVisible" @apply="(expr) => (bpfFilter = expr)" />
</template>

<style scoped lang="scss">
.capx-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-right: 24px;
}

.capx-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  overflow: hidden;

  b {
    flex: none;
    font-size: 15px;
    font-weight: 600;
    color: var(--text);
  }
}

.capx-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--text-3);
  flex: none;

  &.live {
    background: #ef4444;
    box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.18);
    animation: capx-pulse 1.1s ease-in-out infinite;
  }
}

@keyframes capx-pulse {
  50% {
    opacity: 0.45;
  }
}

.capx-target {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-2);
  white-space: nowrap;
}

.capx-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--panel-3);
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;

  &.ok {
    color: var(--ok-text);
    background: var(--ok-bg);
    border-color: var(--ok-line);
  }

  &.bad {
    color: var(--danger-text);
    background: var(--danger-bg);
    border-color: var(--danger-line);
  }
}

.capx-head-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 26px;
}

.capx-min {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px;
  margin: 0 !important;
  padding: 0 !important;
  color: var(--text-3) !important;

  &:hover {
    color: var(--text) !important;
    background: var(--hover) !important;
  }
}

.capx-retry {
  flex: none;
  height: 26px !important;
  margin: 0 !important;
  padding: 0 9px !important;
  border-radius: 8px !important;
  border: 1px solid var(--line) !important;
  background: var(--panel-2) !important;
  color: var(--text-2) !important;
  font-size: 11.5px !important;

  &:hover:not(:disabled) {
    color: var(--primary) !important;
    border-color: var(--primary-border) !important;
    background: var(--primary-soft) !important;
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.capx-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.capx-agent-error {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--danger-bg);
  border: 1px solid var(--danger-line);
  color: var(--danger-text);
  font-size: 12px;
  line-height: 1.65;

  b {
    display: block;
    font-size: 12.5px;
    margin-bottom: 2px;
  }

  p {
    margin: 0;
  }

  code {
    font-family: var(--font-mono);
    font-size: 11.5px;
  }
}

.capx-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 7px;

  :deep(.el-button) {
    margin-left: 0;
    border-radius: 8px;
  }
}

.capx-bpf {
  flex: 1;
  min-width: 140px;
  width: auto;

  :deep(.el-input__inner) {
    font-family: var(--font-mono);
    font-size: 11.5px;
  }
}

.capx-inline-error {
  font-size: 12px;
  color: var(--danger-text);
}

.capx-inline-hint {
  font-size: 12px;
  color: var(--text-3);
}

.capx-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 11.5px;
  color: var(--text-2);

  :deep(.el-button) {
    margin-left: auto;
    flex: none;
  }
  padding: 6px 10px;
  border-radius: 9px;
  background: var(--panel-2);
  border: 1px solid var(--line-soft);

  b {
    font-family: var(--font-mono);
    color: var(--text);
    font-weight: 600;
  }

  code {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--panel-3);
    color: var(--text);
  }

}

.capx-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;

  i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }

  &.live {
    color: #dc2626;
  }

  &.ended {
    color: var(--text-2);
  }

  &.idle {
    color: var(--text-3);
  }
}

.capx-meta {
  padding-left: 10px;
  border-left: 1px solid var(--line);
}

.capx-pause {
  color: var(--warn-text);
}

.capx-error {
  color: var(--danger-text);
}

.capx-filter {
  display: flex;
  align-items: center;
  gap: 8px;

  :deep(.el-input) {
    flex: 1;
    min-width: 0;
  }

  :deep(.el-input__wrapper) {
    border-radius: 8px;
  }

  .capx-filter-invalid :deep(.el-input__wrapper) {
    box-shadow: 0 0 0 1px var(--el-color-danger) inset;
  }
}

.capx-chips {
  flex: none;
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  background: var(--panel-3);
  border: 1px solid var(--line-soft);
}

.capx-chip {
  height: 24px !important;
  min-width: 0;
  margin: 0 !important;
  padding: 0 7px !important;
  border: 0 !important;
  border-radius: 7px !important;
  background: transparent !important;
  color: var(--text-2) !important;
  font-size: 11.5px !important;
  font-weight: 500 !important;

  &:hover {
    color: var(--primary) !important;
    background: transparent !important;
  }

  &.active,
  &.active:hover {
    background: var(--panel) !important;
    color: var(--primary-deep) !important;
    font-weight: 600 !important;
    box-shadow: var(--shadow-sm);
  }
}

.capx-follow {
  flex: none;
  margin-right: 0;
  white-space: nowrap;

  :deep(.el-checkbox__label) {
    font-size: 11.5px;
    color: var(--text-2);
    padding-left: 6px;
  }
}

.capx-table {
  border: 1px solid var(--line);
  border-radius: 10px;
  overflow: hidden;
  background: var(--panel);
}

.capx-grid {
  display: grid;
  grid-template-columns: 52px 92px minmax(105px, 1fr) minmax(105px, 1fr) 62px 50px minmax(170px, 1.65fr);
  align-items: center;
  gap: 8px;
  padding: 0 10px;

  &.global {
    grid-template-columns: 52px 92px 145px minmax(95px, 1fr) minmax(95px, 1fr) 62px 50px minmax(150px, 1.5fr);
  }
}

.capx-thead {
  height: 28px;
  background: var(--panel-3);
  border-bottom: 1px solid var(--line);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.4px;
  color: var(--text-3);
}

.capx-tbody {
  position: relative;
  height: 212px;
  overflow-y: auto;
  overflow-x: hidden;
  font-size: 12px;
}

.capx-table-empty {
  height: 100%;
  display: grid;
  place-items: center;
  padding: 20px;
  text-align: center;
  color: var(--text-3);
  font-size: 12.5px;
}

.capx-spacer {
  position: relative;
  width: 100%;
}

.capx-rows {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  will-change: transform;
}

.capx-row {
  height: 26px;
  cursor: pointer;
  color: var(--text);
  border-bottom: 1px solid var(--line-soft);

  &:hover {
    background: var(--hover);
  }

  &.selected {
    background: var(--primary-soft);
  }

  .mono {
    font-size: 11.5px;
  }
}

.capx-proto {
  display: inline-block;
  min-width: 38px;
  text-align: center;
  font-style: normal;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--panel-3);
  color: var(--text-2);

  &.tcp {
    background: #e8f1ff;
    color: #1d4ed8;
  }

  &.udp {
    background: #e7f7f0;
    color: #047857;
  }

  &.icmp {
    background: #fff2e0;
    color: #b45309;
  }

  &.arp {
    background: #f3e8ff;
    color: #6d28d9;
  }

  &.app {
    background: #e0f2fe;
    color: #0369a1;
  }
}

:global(html[data-theme='dark']) .capx-proto {
  &.tcp {
    background: rgba(59, 130, 246, 0.2);
    color: #93c5fd;
  }

  &.udp {
    background: rgba(16, 185, 129, 0.18);
    color: #6ee7b7;
  }

  &.icmp {
    background: rgba(245, 158, 11, 0.18);
    color: #fbbf24;
  }

  &.arp {
    background: rgba(139, 92, 246, 0.2);
    color: #c4b5fd;
  }

  &.app {
    background: rgba(14, 165, 233, 0.2);
    color: #7dd3fc;
  }
}

.capx-detail {
  height: 252px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-2);
  overflow: hidden;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.capx-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.capx-foot-note {
  flex: 1;
  min-width: 220px;
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.5;
  text-align: left;
}

:deep(.el-dialog__body) {
  padding-top: 8px;
  padding-bottom: 8px;
}

:deep(.el-dialog__header) {
  margin-right: 0;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line-soft);
}

:deep(.el-dialog__footer) {
  padding-top: 9px;
  border-top: 1px solid var(--line-soft);
}

.rpl-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rpl-pkt {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--panel-2);
  border: 1px solid var(--line-soft);
  font-size: 12px;

  b {
    font-family: var(--font-mono);
    color: var(--text);
  }

  .mono {
    color: var(--text-3);
    font-size: 11px;
  }
}

.rpl-info {
  width: 100%;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-2);
  line-height: 1.5;
  word-break: break-all;
}

.rpl-label {
  font-size: 12px;
  color: var(--text-2);
}

.rpl-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-3);

  code {
    font-family: var(--font-mono);
    color: var(--text-2);
  }
}
</style>

/* 独立抓包窗口（teleport 到 body 后不带父组件 scoped 属性，必须全局样式） */
<style lang="scss">
.capture-standalone {
  margin: 0 !important;
  border-radius: 0 !important;
  height: 100vh !important;
  display: flex;
  flex-direction: column;
  overflow: hidden;

  .el-dialog__header {
    -webkit-app-region: drag;
    padding: 12px 16px 10px !important;
    flex: none;
    user-select: none;
  }

  .capx-head,
  .capx-head-actions {
    padding-right: 0 !important;
  }

  .el-dialog__body {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    padding: 8px 14px !important;
  }

  .el-dialog__footer {
    flex: none;
    padding: 8px 14px !important;
  }

  .el-dialog__header .el-button,
  .capx-head .inline-btn {
    -webkit-app-region: no-drag !important;
  }

  .capx-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
}
</style>
