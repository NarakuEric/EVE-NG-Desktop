<script setup lang="ts">
import { computed } from 'vue'
import { Link, QuestionFilled } from '@element-plus/icons-vue'
import { useUpdateStore } from '@/stores/update'

interface HelpItem {
  code: string
  desc: string
}

interface HelpGroup {
  title: string
  items: HelpItem[]
}

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  apply: [expr: string]
}>()

const update = useUpdateStore()
const bpfHelpUrl = 'https://www.emulatedlab.com/bpf/'

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const examples: { label: string; expr: string }[] = [
  { label: 'ICMP（ping）', expr: 'icmp' },
  { label: '指定主机的 ICMP', expr: 'icmp and host 192.168.1.100' },
  { label: 'BGP（TCP 179）', expr: 'tcp port 179' },
  { label: 'DHCP', expr: 'udp port 67 or udp port 68' },
  { label: 'Web（HTTP / HTTPS）', expr: 'tcp port 80 or tcp port 443' },
  { label: 'ARP', expr: 'arp' },
  { label: 'VLAN 10 内 ICMP', expr: 'vlan 10 and icmp' },
  { label: '排除 SSH', expr: 'not port 22' },
  { label: 'TCP SYN / FIN 标志', expr: 'tcp[tcpflags] & (tcp-syn|tcp-fin) != 0' }
]

const groups: HelpGroup[] = [
  {
    title: '协议 / 报文类型',
    items: [
      { code: 'icmp', desc: '仅 ICMP（ping、traceroute）' },
      { code: 'icmp6', desc: '仅 ICMPv6（ping6、NS / NA / RA）' },
      { code: 'tcp', desc: '仅 TCP 报文' },
      { code: 'udp', desc: '仅 UDP 报文' },
      { code: 'arp', desc: '仅 ARP 请求 / 应答' },
      { code: 'ip', desc: '仅 IPv4 报文' },
      { code: 'ip6', desc: '仅 IPv6 报文' },
      { code: 'vlan 10', desc: '带 VLAN 10 标签的帧（可继续接其他条件）' }
    ]
  },
  {
    title: '主机、网段与端口',
    items: [
      { code: 'host 192.168.1.100', desc: '源或目的主机为 192.168.1.100' },
      { code: 'src host 192.168.1.1', desc: '仅限源地址' },
      { code: 'dst host 192.168.1.100', desc: '仅限目的地址' },
      { code: 'net 192.168.1.0/24', desc: '属于该网段（也可写 net 192.168.1.0 mask 255.255.255.0）' },
      { code: 'port 22', desc: '源或目的端口为 22（TCP / UDP 通用）' },
      { code: 'src port 80', desc: '仅限源端口' },
      { code: 'dst port 443', desc: '仅限目的端口' },
      { code: 'portrange 1-1024', desc: '端口落在指定范围内' }
    ]
  },
  {
    title: '逻辑组合与长度限定',
    items: [
      { code: 'icmp and host 192.168.1.100', desc: '同时满足（也可写 &&）' },
      { code: 'tcp port 80 or tcp port 443', desc: '满足其一即可（也可写 ||）' },
      { code: 'not port 22', desc: '取反（也可写 !）' },
      { code: '(icmp or arp) and not host 192.168.1.1', desc: '用括号控制优先级' },
      { code: 'less 128', desc: '报文长度不超过 128 字节' },
      { code: 'greater 512', desc: '报文长度不小于 512 字节' },
      { code: 'ether host aa:bb:cc:dd:ee:ff', desc: '按以太网 MAC 地址过滤' },
      { code: 'tcp[tcpflags] & tcp-syn != 0', desc: '按 TCP 标志位过滤（这里表示 SYN）' }
    ]
  }
]

function useExpr(expr: string): void {
  emit('apply', expr)
  visible.value = false
}

function openManual(): void {
  void update.openExternal(bpfHelpUrl)
}
</script>

<template>
  <el-dialog
    v-model="visible"
    width="740px"
    append-to-body
    align-center
    draggable
    class="bpf-help-dialog"
    title="BPF 过滤语法帮助"
  >
    <div class="bph-body">
      <p class="bph-lead">
        BPF 表达式与 <code>tcpdump</code> 的 <code>pcap-filter</code> 语法一致：由「原语」和
        <code>and / or / not</code> 组合而成，开始捕获时由 tcpdump 预校验。点击任意示例或语法片段即可填入输入框。
      </p>

      <section class="bph-section">
        <h4>常用示例（点击填入）</h4>
        <div class="bph-examples">
          <button
            v-for="item in examples"
            :key="item.expr"
            type="button"
            class="bph-example"
            :title="`点击填入：${item.expr}`"
            @click="useExpr(item.expr)"
          >
            <span class="bph-example-label">{{ item.label }}</span>
            <code>{{ item.expr }}</code>
          </button>
        </div>
      </section>

      <section v-for="group in groups" :key="group.title" class="bph-section">
        <h4>{{ group.title }}</h4>
        <div class="bph-grid">
          <div v-for="item in group.items" :key="item.code" class="bph-row">
            <button type="button" class="bph-code" :title="`点击填入：${item.code}`" @click="useExpr(item.code)">
              <code>{{ item.code }}</code>
            </button>
            <span class="bph-desc">{{ item.desc }}</span>
          </div>
        </div>
      </section>

      <p class="bph-note">
        <el-icon><QuestionFilled /></el-icon>
        说明：报文捕获窗口在开始捕获前会把表达式传给 tcpdump 校验，语法错误会直接提示且不会启动；流量过滤规则（EVE 侧）也使用同一套 BPF 语法。
      </p>
    </div>

    <template #footer>
      <div class="bph-footer">
        <el-button link type="primary" :icon="Link" @click="openManual" title="https://www.emulatedlab.com/bpf/">
          打开 BPF 语法在线手册
        </el-button>
        <el-button type="primary" @click="visible = false">知道了</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.bph-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: min(66vh, 560px);
  overflow-y: auto;
  padding-right: 4px;
}

.bph-lead {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-2);

  code {
    padding: 1px 5px;
    border-radius: 5px;
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--primary-deep);
    background: var(--primary-soft);
  }
}

.bph-section {
  h4 {
    margin: 0 0 8px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text);
  }
}

.bph-examples {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.bph-example {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-2);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.15s ease, background 0.15s ease;

  &:hover {
    border-color: var(--primary-border);
    background: var(--primary-soft);
  }

  code {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--primary-deep);
    word-break: break-all;
  }
}

.bph-example-label {
  font-size: 11.5px;
  color: var(--text-2);
}

.bph-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bph-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.bph-code {
  flex: none;
  max-width: 62%;
  padding: 4px 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel-2);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;

  &:hover {
    border-color: var(--primary-border);
    background: var(--primary-soft);
  }

  code {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--primary-deep);
    word-break: break-all;
  }
}

.bph-desc {
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-3);
}

.bph-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  padding: 9px 10px;
  border: 1px dashed var(--line);
  border-radius: 9px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);

  .el-icon {
    flex: none;
    margin-top: 2px;
  }
}

.bph-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
</style>
