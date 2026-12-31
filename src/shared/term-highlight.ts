/**
 * 控制台终端语法高亮（网络工程师风格）
 *
 * 设计目标：
 * - 纯字符流转换：在 ANSI 控制序列之间插入 SGR 颜色，不改变任何原始文本内容；
 * - 流式安全：处理分块到达、CR/LF、退格、ANSI 转义序列，必要时由调用方在短定时器后 flush；
 * - 自动识别厂商（Cisco / Huawei / H3C / Juniper / Ruijie），也支持手动指定或关闭；
 * - 可按节点镜像名预先给出 vendorHint，再根据实际输出纠正。
 */

export type TermVendor = 'cisco' | 'huawei' | 'h3c' | 'juniper' | 'ruijie'
export type TermHighlightMode = 'off' | 'auto' | TermVendor

export const TERM_VENDORS: TermVendor[] = ['cisco', 'huawei', 'h3c', 'juniper', 'ruijie']

export const TERM_VENDOR_LABELS: Record<TermVendor, string> = {
  cisco: 'Cisco IOS',
  huawei: 'Huawei VRP',
  h3c: 'H3C Comware',
  juniper: 'Juniper Junos',
  ruijie: 'Ruijie RGOS'
}

export const TERM_HIGHLIGHT_OPTIONS: { value: TermHighlightMode; label: string }[] = [
  { value: 'auto', label: '自动识别（Cisco / Huawei / H3C / Juniper / Ruijie）' },
  { value: 'cisco', label: 'Cisco IOS' },
  { value: 'huawei', label: 'Huawei VRP' },
  { value: 'h3c', label: 'H3C Comware' },
  { value: 'juniper', label: 'Juniper Junos' },
  { value: 'ruijie', label: 'Ruijie RGOS' },
  { value: 'off', label: '关闭' }
]

export function normalizeHighlightMode(value: unknown): TermHighlightMode {
  if (value === 'off' || value === 'auto') return value
  if (typeof value === 'string' && (TERM_VENDORS as string[]).includes(value)) return value as TermVendor
  return 'auto'
}

/** 根据节点镜像名 / 模板名推断厂商，作为自动识别的初始提示 */
export function detectVendorFromImage(image?: string, template?: string): TermVendor | null {
  const raw = `${image ?? ''} ${template ?? ''}`.toLowerCase()
  if (!raw.trim()) return null
  if (/(^|[^a-z])(ruijie|rgos|rg[-_]?\d)/.test(raw)) return 'ruijie'
  if (/(h3c|comware|simware|cloudnetengine)/.test(raw)) return 'h3c'
  if (/(huawei|vrp|cloudengine|quidway|huaweice|ar[_-]?\d{3,4}\b|ce[_-]?(?:6800|12800)|ne[_-]?\d{4})/.test(raw)) {
    return 'huawei'
  }
  if (/(juniper|junos|vsrx|vmx|vqfx|srx|qfx|mx\d|ex\d{2,4}\b)/.test(raw)) return 'juniper'
  if (/(cisco|iosv|ios[-_ ]?xe|iosxe|vios|csr1000|adventerprise|advancedenterprise|\biol\b|\bdynamips\b|viosl2)/.test(raw)) {
    return 'cisco'
  }
  if (/^iol$/.test((template ?? '').toLowerCase().trim())) return 'cisco'
  return null
}

// ---------------------------------------------------------------------------
// 颜色定义（使用终端 16 色，随主题调色板自动适配）
// ---------------------------------------------------------------------------

const RESET = '\x1b[39;22m'

const STYLE = {
  promptHost: '1;96',
  promptMode: '36',
  promptSym: '1;96',
  keyword: '94',
  neg: '91',
  iface: '93',
  ip: '92',
  mac: '95',
  num: '33',
  string: '37',
  comment: '90',
  ok: '92',
  bad: '91',
  warn: '93',
  special: '96',
  dim: '90'
} as const

function paint(code: string, text: string): string {
  if (!text) return ''
  return `\x1b[${code}m${text}${RESET}`
}

// ---------------------------------------------------------------------------
// 厂商关键字词典
// ---------------------------------------------------------------------------

const NEG_WORDS = new Set(['no', 'undo', 'deny', 'shutdown', 'reject', 'discard', 'drop', 'block'])
const GOOD_WORDS = new Set([
  'up', 'connected', 'enabled', 'active', 'established', 'listening', 'permit', 'allow', 'accept',
  'pass', 'passed', 'ok', 'success', 'running', 'reachable', 'full', 'forwarding', 'updating'
])
const BAD_WORDS = new Set([
  'down', 'disabled', 'inactive', 'fail', 'failed', 'error', 'invalid', 'unreachable', 'stale',
  'inaccessible', 'notconnect', 'administratively', 'denied', 'dropped'
])
const VENDOR_WORDS = new Set([
  'cisco', 'huawei', 'h3c', 'juniper', 'junos', 'ruijie', 'rgos', 'comware', 'vrp', 'ios', 'ios-xe',
  'iosxe', 'quidway', 'cloudengine'
])

function setOf(...words: string[]): Set<string> {
  return new Set(words.flatMap((item) => item.split(/\s+/).filter(Boolean)))
}

const CISCO_KEYWORDS = setOf(
  'interface ip ipv6 address mask no shutdown description hostname router ospf bgp eigrp rip isis network ' +
  'area stub nssa summary redistribute passive neighbor peer remote-as as-number update-source ' +
  'next-hop-self route-map prefix-list access-list permit deny vlan switchport mode access trunk ' +
  'allowed native encapsulation dot1q port link-type hybrid pvid allow-pass default gateway vrrp ' +
  'virtual-ip priority preempt track hsrp standby lacp channel-group port-channel spanning-tree rstp ' +
  'mstp region instance revision root primary secondary bpduguard portfast enable secret service ' +
  'password username privilege level login line con aux vty transport input output telnet ssh ' +
  'exec-timeout logging synchronous boot system startup-config running-config config nvram ' +
  'config-register exit quit end return banner motd clock timezone ntp server dns domain ' +
  'name-server dhcp pool nat inside outside source overload static dynamic crypto key map ' +
  'transform-set isakmp ikev2 policy security zone route metric preference tag nexthop next-hop ' +
  'sla monitor object service-policy class-map policy-map bandwidth queue wlan ssid radius aaa ' +
  'authentication authorization accounting tacacs snmp community trap location contact lldp cdp ' +
  'mpls ldp label vpn vrf rd rt route-target import export tunnel tunnel-source tunnel-destination ' +
  'source-interface destination-interface gre dot1x mac sticky secure limit storm-control broadcast ' +
  'multicast unicast mtu speed duplex negotiation auto flowcontrol transceiver carrier-delay ' +
  'dampening event syslog facility severity host debugging firewall filter apply rule action ' +
  'session destination show configure terminal write memory reload version interfaces brief route ' +
  'protocols processes cpu arp address-table neighbors etherchannel fair-queue delay cost ' +
  'hello-interval dead-interval authentication-key message-digest-key default-information ' +
  'originate maximum-paths log-adjacency-changes split-horizon timers address-family ipv4 ' +
  'activate send-community soft-reconfiguration inbound outbound capability advertise forwarding ' +
  'router-id passive-interface default-metric distance synchronization auto-summary ' +
  'no-auto-summary switchport voice prune protected bpdufilter guard loopguard'
)

const HUAWEI_KEYWORDS = setOf(
  'interface ip ipv6 address undo shutdown description sysname router ospf bgp isis rip network ' +
  'area stub nssa import-route default-route-advertise silent-interface peer as-number ' +
  'connect-interface ebgp-max-hop route-policy ip-prefix filter-policy acl rule permit deny vlan ' +
  'vlanif vlan-range vlan-batch port link-type access trunk hybrid pvid allow-pass untag tag ' +
  'default gateway vrrp vrid virtual-ip priority preempt track lacp eth-trunk channel-group mode ' +
  'spanning-tree rstp mstp region instance revision root primary secondary bpduguard edged-port ' +
  'enable stp secret service password username privilege level login local-user user-interface ' +
  'con aux vty transport input output telnet ssh exec-timeout idle-timeout logging synchronous ' +
  'boot system startup-config saved-configuration current-configuration running-config ' +
  'system-view display this version configuration save reset quit return header banner motd ' +
  'clock timezone ntp-service ntp server dns domain name-server dhcp pool gateway-list dns-list ' +
  'excluded-ip-address lease domain-name ip-routing-table nat inside outside source overload ' +
  'static dynamic crypto ike ipsec policy security zone route route-static metric preference ' +
  'nexthop next-hop object bandwidth qos car wlan ssid radius-server aaa authentication ' +
  'authorization accounting hwtacacs-server snmp-agent snmp community trap location contact ' +
  'lldp lldp enable cdp mpls ldp label vpn vrf rd rt route-target import export tunnel ' +
  'source-interface destination-interface gre dot1x mac-address sticky secure limit ' +
  'storm-control broadcast-suppression multicast unicast mtu speed duplex negotiation auto ' +
  'flowcontrol transceiver carrier-delay dampening info-center syslog facility severity host ' +
  'debugging firewall filter packet-filter traffic-filter apply interzone interzone-policy ' +
  'action session destination group protocol icmp tcp udp combo link-mode bridge show ' +
  'brief summary routing-table protocol arp table neighbor routing cpu memory storage device ' +
  'health check fan power temperature alarm logbuffer fib statistics counters errors status ' +
  'diagnosis selective-route bgp-peer bgp-routing-table ospf peer routing-table ipv4 ipv6 ' +
  'mac-vlan port-security radius-scheme hwtacacs-scheme local-ip remote-ip security-policy ' +
  'nat-policy traffic-policy vodn vxlan evpn'
)

const H3C_KEYWORDS = setOf(
  'interface ip ipv6 address undo shutdown description sysname router ospf bgp isis rip network ' +
  'area stub nssa import-route default-route-advertise silent-interface peer as-number ' +
  'connect-interface ebgp-max-hop route-policy ip-prefix filter-policy acl rule permit deny vlan ' +
  'vlan-interface vlan-range port link-mode link-type access trunk hybrid pvid allow-pass untag ' +
  'tag default gateway vrrp vrid virtual-ip priority preempt track lacp bridge-aggregation ' +
  'route-aggregation channel-group mode spanning-tree rstp mstp region instance revision root ' +
  'primary secondary bpduguard edged-port enable stp secret service password username privilege ' +
  'level login local-user user-interface con aux vty transport input output telnet ssh ' +
  'exec-timeout idle-timeout logging synchronous boot system startup-config saved-configuration ' +
  'current-configuration running-config system-view display this version configuration save ' +
  'reset quit return header banner motd clock timezone ntp-service ntp server dns domain ' +
  'name-server dhcp pool gateway-list dns-list excluded-ip-address lease domain-name ' +
  'ip-routing-table nat inside outside source overload static dynamic crypto ike ipsec policy ' +
  'security zone route route-static metric preference nexthop next-hop object bandwidth qos ' +
  'wred wlan ssid radius-server aaa authentication authorization accounting hwtacacs-server ' +
  'snmp-agent snmp community trap location contact lldp lldp enable cdp mpls ldp label vpn vrf ' +
  'rd rt route-target import export tunnel source-interface destination-interface gre dot1x ' +
  'mac-address sticky secure limit storm-control broadcast-suppression multicast unicast mtu ' +
  'speed duplex negotiation auto flowcontrol transceiver carrier-delay dampening info-center ' +
  'syslog facility severity host debugging firewall filter packet-filter traffic-filter apply ' +
  'interzone interzone-policy action session destination group protocol icmp tcp udp combo ' +
  'bridge irf-port irf mad isdot1q voice-vlan mac-vlan port-isolate gvrp hgmp cluster show ' +
  'brief summary routing-table protocol arp table neighbor routing cpu memory storage device ' +
  'health check fan power temperature alarm logbuffer fib statistics counters errors status ' +
  'diagnosis mac-table local-ip remote-ip security-policy nat-policy traffic-policy comware ' +
  'qos-policy classification behavior car'
)

const JUNIPER_KEYWORDS = setOf(
  'set delete show configuration configure commit edit exit quit top up rename copy insert replace ' +
  'deactivate activate rollback load merge save run clear interfaces interface unit family inet ' +
  'inet6 bridge ethernet-switching vlan vlan-id vlan-id-list vlan-tagging native-vlan-id ' +
  'flexible-vlan-tagging encapsulation routing-instances routing-options protocols bgp ospf isis ' +
  'ldp mpls lldp rstp stp static route next-hop preference metric address address-book security ' +
  'policies from-zone to-zone from to match then permit deny accept reject discard nat source ' +
  'destination pool pool-name rule hierarchy system host-name root-authentication services ssh ' +
  'telnet web-management ntp syslog file structured-data firewall filter term action forwarding ' +
  'sample port-mirroring class-of-service ether-options description mtu speed link-mode disable ' +
  'enable traceoptions flag all detail brief terse text json xml display applications ' +
  'application application-set zone zones trust untrust screen limit-session source-ip-based ' +
  'destination-ip-based alg sip ftp http https dns icmp tcp udp count log session-close ' +
  'session-init inactive interface-mode trunk access port-mode ethernet-switching-options ' +
  'storm-control mac-limit authentication dot1x radius-server access-profile dhcp local-server ' +
  'relay server-group pool default-router dns-server domain-name lease-time static-binding ' +
  'routing-engine reth chassis cluster redundancy-group preempt primary backup priority ' +
  'keepalived vrrp virtual-address probe health-check real-time performance'
)

const GENERIC_KEYWORDS = new Set<string>([
  ...CISCO_KEYWORDS,
  ...HUAWEI_KEYWORDS,
  ...H3C_KEYWORDS,
  ...JUNIPER_KEYWORDS
])

function keywordSetFor(vendor: TermVendor | null): Set<string> {
  switch (vendor) {
    case 'cisco':
    case 'ruijie':
      return CISCO_KEYWORDS
    case 'huawei':
      return HUAWEI_KEYWORDS
    case 'h3c':
      return H3C_KEYWORDS
    case 'juniper':
      return JUNIPER_KEYWORDS
    default:
      return GENERIC_KEYWORDS
  }
}

// ---------------------------------------------------------------------------
// 厂商自动识别
// ---------------------------------------------------------------------------

function count(text: string, re: RegExp): number {
  const matches = text.match(re)
  return matches ? matches.length : 0
}

function scoreVendors(text: string): Record<TermVendor, number> {
  const scores: Record<TermVendor, number> = { cisco: 0, huawei: 0, h3c: 0, juniper: 0, ruijie: 0 }
  if (!text) return scores

  // Ruijie
  scores.ruijie += Math.min(3, count(text, /\bRuijie\b|\bRGOS\b|\bRG-\d/gi)) * 8
  scores.ruijie += Math.min(3, count(text, /^\s*Ruijie(?:\([^)]*\))?[#>]/gm)) * 6

  // Huawei
  scores.huawei += Math.min(3, count(text, /\bHuawei\b|\bVRP\b|\bCloudEngine\b|\bQuidway\b/gi)) * 8
  scores.huawei += Math.min(3, count(text, /\bdisplay\s+(?:current-configuration|this|version|ip|interface|vlan|ospf|bgp|arp|mac-address|stp|vrrp)\b/gi)) * 3
  scores.huawei += Math.min(4, count(text, /\b(?:sysname|undo\s+\w+|port\s+link-type|allow-pass\s+vlan|vlan\s+batch|interface\s+Vlanif|dhcp\s+select|local-user|user-interface|snmp-agent|info-center)\b/gi)) * 2

  // H3C
  scores.h3c += Math.min(3, count(text, /\bH3C\b|\bComware\b/gi)) * 8
  scores.h3c += Math.min(3, count(text, /\bdisplay\s+(?:current-configuration|this|version|ip|interface|vlan|ospf|bgp|arp|mac-address|stp|vrrp)\b/gi)) * 3
  scores.h3c += Math.min(4, count(text, /\b(?:port\s+link-mode|sysname|interface\s+Vlan-interface|undo\s+\w+|local-user|user-interface|snmp-agent|info-center|stp\s+mode|vlan\s+\d+)\b/gi)) * 2
  scores.h3c += Math.min(2, count(text, /\b(?:irf-port|bridge-aggregation|packet-filter|qos\s+wred)\b/gi)) * 2

  // Cisco
  scores.cisco += Math.min(3, count(text, /\bCisco\b|\bIOS[\s-]?XE\b|\bIOSv\b/gi)) * 8
  scores.cisco += Math.min(4, count(text, /%SYS-\d|Building configuration|Current configuration|show running-config|show startup-config|show ip interface/gi)) * 3
  scores.cisco += Math.min(5, count(text, /^\s*[A-Za-z][\w.-]*(?:\([^)]*\))?[#>]/gm)) * 2
  scores.cisco += Math.min(4, count(text, /\b(?:line con 0|line vty|enable secret|switchport mode|no shutdown|ip route|router ospf|router bgp|interface GigabitEthernet|interface FastEthernet)\b/gi)) * 2
  scores.cisco += Math.min(2, count(text, /\bhostname\b/gi)) * 1

  // Juniper
  scores.juniper += Math.min(3, count(text, /\bJuniper\b|\bJunos\b/gi)) * 8
  scores.juniper += Math.min(4, count(text, /^\s*(?:\{[^}\r\n]{1,48}\}|\[edit[^\]\r\n]*\]|[A-Za-z0-9._-]+@[A-Za-z0-9._-]+[>#%])/gm)) * 3
  scores.juniper += Math.min(4, count(text, /\b(?:show configuration|set system|family inet6?|ge-\d+\/\d+\/\d+|xe-\d+\/\d+\/\d+|hierarchy level|routing-instances|security policies|from-zone|to-zone)\b/gi)) * 2
  scores.juniper += Math.min(2, count(text, /\b(?:interfaces|unit)\s+\d+\s*\{/gi)) * 1

  return scores
}

// ---------------------------------------------------------------------------
// 通用 token 匹配
// ---------------------------------------------------------------------------

const IFACE_PATTERN = [
  '(?:GigabitEthernet|TenGigabitEthernet|TwentyFiveGigE|FortyGigabitEthernet|HundredGigE|FastEthernet|XGigabitEthernet|MultiGE|Ethernet|Serial|Loopback|Tunnel|Management|Dialer|Cellular|Virtual-Template|Wlan-Radio|POS|GE|XGE|Gi|Fa|Te|Fo|Se|Me|Eth|eth)[\\s-]?\\d[\\d/.:]*',
  '(?:Vlanif|Vlan-interface|Vlan|Port-channel|Eth-Trunk|Bridge-Aggregation|Route-Aggregation|MEth|NULL|InLoopBack|Lo|Vl|Po|Tu|ge|xe|et|fe|ae|gr|em|fxp|irb|reth|lt|st|S|E|G|s|e|g)-?\\d[\\d/.:]*'
].join('|')

const TOKEN_RE = new RegExp(
  [
    '(?<mac>(?:[0-9a-fA-F]{4}\\.){2}[0-9a-fA-F]{4}(?![0-9a-fA-F])|(?:[0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}(?![0-9a-fA-F]))',
    '(?<ip>(?<![\\d.])(?:\\d{1,3}\\.){3}\\d{1,3}(?:\\/\\d{1,2})?(?![\\d.]))',
    `(?<![A-Za-z0-9_-])(?<iface>${IFACE_PATTERN})(?![A-Za-z0-9])`,
    '(?<word>[A-Za-z_][A-Za-z0-9_-]*)',
    '(?<num>\\d+(?:\\.\\d+)?)'
  ].join('|'),
  'gi'
)

const CISCO_COMMENT_RE = /^!/
const HASH_COMMENT_RE = /^#/
const ERROR_LINE_RE = /^%\s*(?:Invalid|Error|Incomplete|Ambiguous|Unknown|Unrecognized|Bad|Overlaps)|^(?:Error|Unrecognized command|Incomplete command|Ambiguous command)\s*[:：]?/i
const SYSLOG_LINE_RE = /^%[A-Z0-9_]+-\d+-[A-Z0-9_]+/
const MORE_LINE_RE = /^--More--/i

/** 返回从 start 开始的完整 ANSI 转义序列结束位置（不含），未完整返回 -1 */
function scanEscape(text: string, start: number): number {
  if (text.charCodeAt(start) !== 0x1b) return -1
  if (start + 1 >= text.length) return -1
  const kind = text[start + 1]
  if (kind === '[') {
    for (let i = start + 2; i < text.length; i += 1) {
      const code = text.charCodeAt(i)
      if (code >= 0x40 && code <= 0x7e) return i + 1
    }
    return -1
  }
  if (kind === ']' || kind === 'P' || kind === '^' || kind === '_' || kind === 'X') {
    for (let i = start + 2; i < text.length; i += 1) {
      if (text[i] === '\x07') return i + 1
      if (text[i] === '\x1b') {
        if (i + 1 >= text.length) return -1
        if (text[i + 1] === '\\') return i + 2
      }
    }
    return -1
  }
  if (kind === '(' || kind === ')' || kind === '*' || kind === '+' || kind === '#' || kind === '%') {
    return start + 3 <= text.length ? start + 3 : -1
  }
  return start + 2
}

interface LineState {
  started: boolean
  promptDone: boolean
  lineStyle: string | null
  stringRest: boolean
  expectName: boolean
}

function freshLineState(): LineState {
  return { started: false, promptDone: false, lineStyle: null, stringRest: false, expectName: false }
}

interface PromptMatch {
  ansi: string
  rest: string
}

function matchBracketPrompt(text: string): PromptMatch | null {
  const m = /^((?:<|\[)[^<>\[\]\r\n]{1,96}(?:\]|>))/.exec(text)
  if (!m) return null
  const prompt = m[1]
  let ansi = ''
  if (prompt.startsWith('[')) {
    const dash = prompt.indexOf('-', 1)
    if (dash > 1) {
      ansi = paint(STYLE.promptHost, prompt.slice(0, dash)) + paint(STYLE.promptMode, prompt.slice(dash))
    } else {
      ansi = paint(STYLE.promptHost, prompt)
    }
  } else {
    ansi = paint(STYLE.promptHost, prompt)
  }
  return { ansi, rest: text.slice(prompt.length) }
}

function matchCiscoPrompt(text: string): PromptMatch | null {
  const m = /^([A-Za-z0-9][A-Za-z0-9._/-]{0,63}(?:\([^)\r\n]{0,48}\))?)([#>])/.exec(text)
  if (!m) return null
  const host = m[1]
  const sym = m[2]
  const modeIndex = host.indexOf('(')
  const base = modeIndex > 0 ? host.slice(0, modeIndex) : host
  const mode = modeIndex > 0 ? host.slice(modeIndex) : ''
  const ansi =
    paint(STYLE.promptHost, base) +
    (mode ? paint(STYLE.promptMode, mode) : '') +
    paint(STYLE.promptSym, sym)
  return { ansi, rest: text.slice(m[0].length) }
}

function matchJuniperPrompt(text: string): PromptMatch | null {
  let rest = text
  let ansi = ''
  let matched = false
  const master = /^\{[^}\r\n]{1,48}\}\s*/.exec(rest)
  if (master) {
    ansi += paint(STYLE.promptMode, master[0])
    rest = rest.slice(master[0].length)
    matched = true
  }
  const edit = /^\[edit[^\]\r\n]{0,160}\]\s*/.exec(rest)
  if (edit) {
    ansi += paint(STYLE.promptMode, edit[0])
    rest = rest.slice(edit[0].length)
    matched = true
  }
  const user = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+(?::[^\s>#%$]*)?\s*(?:\([^)\r\n]{0,32}\)\s*)?[>#%$]\s*/.exec(rest)
  if (user) {
    ansi += paint(STYLE.promptHost, user[0])
    rest = rest.slice(user[0].length)
    matched = true
  }
  return matched ? { ansi, rest } : null
}

// ---------------------------------------------------------------------------
// 主高亮器
// ---------------------------------------------------------------------------

export interface TerminalHighlighterOptions {
  mode?: TermHighlightMode
  hint?: TermVendor | null
}

export class TerminalHighlighter {
  private mode: TermHighlightMode
  private hint: TermVendor | null
  private detected: TermVendor | null = null
  private sample = ''
  private scoredLength = -1
  private cachedScores: Record<TermVendor, number> = { cisco: 0, huawei: 0, h3c: 0, juniper: 0, ruijie: 0 }
  private buffer = ''
  private pendingEsc = ''
  private lineState: LineState = freshLineState()

  constructor(options: TerminalHighlighterOptions = {}) {
    this.mode = normalizeHighlightMode(options.mode ?? 'auto')
    this.hint = options.hint ?? null
  }

  get active(): boolean {
    return this.mode !== 'off'
  }

  get currentVendor(): TermVendor | null {
    return this.resolveVendor()
  }

  get hasPending(): boolean {
    return this.buffer.length > 0
  }

  setMode(mode: TermHighlightMode): void {
    this.mode = normalizeHighlightMode(mode)
    this.detected = null
    this.sample = ''
    this.scoredLength = -1
    this.cachedScores = { cisco: 0, huawei: 0, h3c: 0, juniper: 0, ruijie: 0 }
    this.buffer = ''
    this.lineState = freshLineState()
  }

  /** 切换高亮模式时保留尚未输出的缓冲文本（按旧规则输出） */
  takePending(): string {
    if (!this.buffer && !this.pendingEsc) return ''
    const text = this.buffer + this.pendingEsc
    this.buffer = ''
    this.pendingEsc = ''
    this.lineState = freshLineState()
    return text
  }

  reset(): void {
    this.buffer = ''
    this.pendingEsc = ''
    this.lineState = freshLineState()
    this.sample = ''
    this.scoredLength = -1
    this.cachedScores = { cisco: 0, huawei: 0, h3c: 0, juniper: 0, ruijie: 0 }
    this.detected = null
  }

  /** 输入任意数据块，返回可立即写入终端的文本（完整行已高亮，末尾不完整行暂存） */
  push(chunk: string): string {
    if (!chunk) return ''
    if (this.mode === 'off') return chunk
    const text = this.pendingEsc + chunk
    this.pendingEsc = ''
    let out = ''
    let index = 0
    while (index < text.length) {
      const escAt = text.indexOf('\x1b', index)
      if (escAt < 0) {
        out += this.appendPlain(text.slice(index))
        break
      }
      if (escAt > index) out += this.appendPlain(text.slice(index, escAt))
      const end = scanEscape(text, escAt)
      if (end < 0) {
        // 转义序列被拆到下一个数据块：暂存等待，不能破坏设备发送的 OSC / CSI
        this.pendingEsc = text.slice(escAt)
        break
      }
      if (this.buffer) out += this.flushInternal()
      out += text.slice(escAt, end)
      index = end
    }
    return out
  }

  /** 定时器触发：把当前没有换行的半行高亮输出（如交互提示符、正在输入的命令） */
  flush(): string {
    if (this.mode === 'off' || !this.buffer) return ''
    return this.flushInternal()
  }

  private flushInternal(): string {
    const text = this.buffer
    this.buffer = ''
    return this.highlightLineText(text, false)
  }

  private appendPlain(text: string): string {
    const combined = this.buffer + text
    let out = ''
    let start = 0
    for (let i = 0; i < combined.length; i += 1) {
      const ch = combined[i]
      if (ch !== '\n' && ch !== '\r') continue
      const part = combined.slice(start, i)
      if (ch === '\n') {
        out += this.highlightLineText(part, true)
        out += '\n'
      } else {
        // 单独的 \r（进度条 / --More-- / 覆盖输入行）：输出当前半行并按新行重置
        out += this.highlightLineText(part, false)
        out += '\r'
      }
      this.lineState = freshLineState()
      start = i + 1
    }
    this.buffer = combined.slice(start)
    return out
  }

  private resolveVendor(): TermVendor | null {
    if (this.mode === 'off') return null
    if (this.mode !== 'auto') return this.mode
    if (this.detected) return this.detected
    if (this.scoredLength !== this.sample.length) {
      this.cachedScores = scoreVendors(this.sample)
      this.scoredLength = this.sample.length
    }
    let best: TermVendor | null = null
    let bestScore = 0
    let secondScore = 0
    for (const v of TERM_VENDORS) {
      const s = this.cachedScores[v]
      if (s > bestScore) {
        secondScore = bestScore
        bestScore = s
        best = v
      } else if (s > secondScore) {
        secondScore = s
      }
    }
    if (best && bestScore >= 4 && bestScore >= secondScore) {
      if (this.hint && this.hint !== best) {
        const hintScore = this.cachedScores[this.hint]
        // 镜像提示与文本信号冲突时，只有文本信号明显更强才纠正，避免误判
        if (bestScore < hintScore + 4 || bestScore < 6) return this.hint
      }
      this.detected = best
      return best
    }
    return this.hint
  }

  private collectSample(text: string): void {
    if (this.sample.length >= 16384) return
    this.sample += text.slice(0, 16384 - this.sample.length)
  }

  private highlightLineText(text: string, completeLine: boolean): string {
    if (!text) {
      if (completeLine) this.lineState = freshLineState()
      return ''
    }
    if (this.mode === 'off') return text
    this.collectSample(text)
    const vendor = this.resolveVendor()
    const st = this.lineState
    let out = ''

    // 行首：识别注释、错误行、提示符
    if (!st.started) {
      const trimmedStart = text.search(/\S/)
      if (trimmedStart < 0) {
        // 纯空白（缩进）：保留空白，不认为行已开始，便于后续半行继续判断
        if (completeLine) this.lineState = freshLineState()
        return text
      }
      const leading = text.slice(0, trimmedStart)
      const head = text.slice(trimmedStart)

      if (CISCO_COMMENT_RE.test(head) && (vendor === 'cisco' || vendor === 'ruijie' || vendor === null)) {
        st.started = true
        st.promptDone = true
        st.lineStyle = STYLE.comment
        out += leading + paint(STYLE.comment, head)
        if (completeLine) this.lineState = freshLineState()
        return out
      }
      if (
        HASH_COMMENT_RE.test(head) &&
        (vendor === 'huawei' || vendor === 'h3c' || vendor === 'juniper' || vendor === null)
      ) {
        st.started = true
        st.promptDone = true
        st.lineStyle = STYLE.comment
        out += leading + paint(STYLE.comment, head)
        if (completeLine) this.lineState = freshLineState()
        return out
      }
      if (ERROR_LINE_RE.test(head)) {
        st.started = true
        st.promptDone = true
        st.lineStyle = STYLE.bad
        out += leading + paint(STYLE.bad, head)
        if (completeLine) this.lineState = freshLineState()
        return out
      }
      if (SYSLOG_LINE_RE.test(head)) {
        st.started = true
        st.promptDone = true
        st.lineStyle = STYLE.mac
        out += leading + paint(STYLE.mac, head)
        if (completeLine) this.lineState = freshLineState()
        return out
      }
      if (MORE_LINE_RE.test(head)) {
        st.started = true
        st.promptDone = true
        st.lineStyle = STYLE.warn
        out += leading + paint(STYLE.warn, head)
        if (completeLine) this.lineState = freshLineState()
        return out
      }

      let prompt: PromptMatch | null = null
      const noLeadingSpace = trimmedStart === 0
      if (noLeadingSpace) {
        if (vendor === 'juniper') {
          prompt = matchJuniperPrompt(text)
        } else if (vendor === null) {
          prompt = matchBracketPrompt(text) ?? matchJuniperPrompt(text) ?? matchCiscoPrompt(text)
        } else {
          // Cisco / Ruijie / Huawei / H3C：方括号/尖括号提示符与 hostname(mode)# 提示符
          prompt = matchBracketPrompt(text) ?? matchCiscoPrompt(text)
        }
      }

      if (prompt) {
        out += prompt.ansi
        st.started = true
        st.promptDone = true
        text = prompt.rest
        if (!text) {
          if (completeLine) this.lineState = freshLineState()
          return out
        }
      } else {
        st.started = true
        st.promptDone = true
      }
    }

    if (st.lineStyle) {
      out += paint(st.lineStyle, text)
      if (completeLine) this.lineState = freshLineState()
      return out
    }

    out += this.highlightTokens(text, vendor, st)
    if (completeLine) this.lineState = freshLineState()
    return out
  }

  private highlightTokens(text: string, vendor: TermVendor | null, st: LineState): string {
    if (st.stringRest) return paint(STYLE.string, text)
    const keywords = keywordSetFor(vendor)
    let out = ''
    let last = 0
    TOKEN_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = TOKEN_RE.exec(text))) {
      if (m.index > last) out += text.slice(last, m.index)
      const raw = m[0]
      const groups = m.groups ?? {}
      const end = TOKEN_RE.lastIndex
      if (groups.mac) {
        out += paint(STYLE.mac, raw)
      } else if (groups.ip) {
        out += paint(STYLE.ip, raw)
      } else if (groups.iface) {
        out += paint(STYLE.iface, raw)
      } else if (groups.num) {
        out += paint(STYLE.num, raw)
      } else if (groups.word) {
        const lower = raw.toLowerCase()
        if (st.expectName) {
          st.expectName = false
          out += paint(STYLE.promptHost, raw)
        } else if (NEG_WORDS.has(lower)) {
          out += paint(STYLE.neg, raw)
        } else if (GOOD_WORDS.has(lower)) {
          out += paint(STYLE.ok, raw)
        } else if (BAD_WORDS.has(lower)) {
          out += paint(STYLE.bad, raw)
        } else if (lower === 'description') {
          st.stringRest = true
          out += paint(STYLE.keyword, raw)
          const rest = text.slice(end)
          if (rest) out += paint(STYLE.string, rest)
          return out
        } else if (lower === 'hostname' || lower === 'sysname' || lower === 'host-name') {
          out += paint(STYLE.keyword, raw)
          st.expectName = true
        } else if (VENDOR_WORDS.has(lower)) {
          out += paint(STYLE.special, raw)
        } else if (keywords.has(lower)) {
          out += paint(STYLE.keyword, raw)
        } else {
          out += raw
        }
      } else {
        out += raw
      }
      last = end
    }
    if (last < text.length) out += text.slice(last)
    return out
  }
}

/** 去除 ANSI SGR 序列，主要用于测试与校验原文未被修改 */
export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '')
}
