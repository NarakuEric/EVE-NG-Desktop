# EVE-NG Desktop

非官方的 EVE-NG 实验桌面工作台：基于 EVE-NG HTTP API，在桌面窗口里浏览实验库、查看拓扑并**把拖动后的节点/网络位置写回 EVE**、启停 / 擦除 / 导出节点，内嵌多标签控制台与厂商语法高亮，并支持**应用内抓包**（capture-agent）。

> 当前正式版本：**v1.6.0** · [下载最新版](https://github.com/NarakuEric/EVE-NG-Desktop/releases/latest) · [更新日志](CHANGELOG.md) · [审核报告](docs/AUDIT-REPORT-v1.0.0.md) · [安全策略](SECURITY.md)

> 定位是「看 + 管 + 布局」：**新建实验、放置节点、连线与修改结构请继续在 EVE-NG 网页端完成**；拓扑视图里拖动节点或可见网络会直接写回 EVE 实验（EVE 网页端刷新后可见）。

- 技术栈：Electron 35 + electron-vite + Vue 3 + TypeScript + Element Plus + Pinia + SCSS
- 拓扑渲染：内置 hbugs001 开发的 UNL-topology 渲染内核（jsPlumb），把 API 数据合成为 UNL XML 后交给内核绘制
- 许可：CC BY-NC-SA 4.0（禁止商用，需署名并以相同方式共享），详见 `LICENSE`、`NOTICE` 与 `THIRD-PARTY-NOTICES.md`

## 界面预览

| 更新中心 | 关于 |
| --- | --- |
| ![更新中心](docs/images/update-center.png) | ![关于](docs/images/about.png) |

## 功能（v1.6.0）

- **实验级隔离（多实验独立窗口组）**：侧边栏实验库只负责打开 / 激活实验，不再替换当前工作区。每个实验拥有独立的拓扑窗口、多标签控制台窗口、报文捕获窗口集合、胶囊、流量开关与 /traffic-ws 订阅，多个实验可同时打开且互不干扰；侧边栏对已打开实验显示「已打开」徽标，再次点击只激活已有窗口不重复创建；关闭某个实验窗口会级联关闭它自己的控制台与捕获窗口，不影响其它实验。
- **关于与更新中心**：顶栏提供「更新中心」与「关于」按钮；启动后静默检查官方 GitHub Releases 一次，有更高版本时顶栏出现更新红点。
  - 关于面板：应用版本 / 构建号 / 构建时间 / 维护者 / CC BY-NC-SA 4.0 许可 / 官方仓库与 Release 链接、原创与借鉴声明、致谢（EVE-NG Lab Exam 本人 Caigou、EVE-NG Pro助手 wamoyu、Emulatedlab 论坛 / EVE-NG Pro 中国区代理 / UNL-topology 作者 hbugs001）。
  - 更新中心：同时读取 GitHub Releases 的 `latest.json` 资产与官方仓库 `main` 分支的 `updates/latest.json`，取更高版本；校验 Ed25519 清单签名并展示签名状态、更新说明与构建号；发现更高版本时显示「下载并安装更新」。
  - 自动升级：从官方 Release 下载 `EVE-NG Desktop Setup <version>.exe`，校验 SHA512 后启动 NSIS 静默安装（`/S`）完成覆盖升级，应用退出后由安装器升级；升级保留 `%APPDATA%\eve-ng-desktop` 下的连接配置、外观设置与本地逻辑拓扑缓存。
  - 离线 / 受限网络：应用内无法下载时，可点「官方 Release 页面」用浏览器下载安装包，再点「选择本地安装包」按同一官方 SHA512 校验后升级；清单未通过签名验证时只允许手动下载，不自动安装。
- **连接与工作区**：账号密码登录（HTTPS 自签证书可用）、「记住密码」经系统安全存储加密保存在本机；默认进入 EVE 根目录 `/`，面包屑与文件夹/实验浏览、筛选。
  - **多服务器下拉＋字段跟随**：登录页服务器地址为可下拉选择 / 可输入新地址的组合框，每台服务器独立记住自己的**用户名、密码（加密）、控制台模式**，切换地址时自动带出该服务器的组合；下拉项显示地址、用户名与 `HTML5 / Direct` 模式标签，可单独删除某台服务器；旧版单服务器配置首次启动自动迁移为列表首项。
- **首页概览**：服务器版本、CPU/内存/磁盘占用、QEMU/Docker/IOL/Dynamips/VPCS 运行数量。
- **拓扑视图（拖动实时写回 EVE）**：节点、链路（含隐藏点对点链路与可见共享网络）、接口标签、链路样式；滚轮缩放、拖动画布平移、适应画布、接口标签开关；每 3 秒刷新运行状态并显示状态徽标。**节点与可见网络可以直接拖动**：松手即通过 EVE 网页端同款接口写回实验文件；写回失败会弹出错误并自动回滚坐标、重新读取 EVE。写回后点击「刷新」或重启应用仍是新位置；旧的本地布局缓存（`eve-desktop.layouts.v1`）已废弃并自动清理。单击节点选中，双击已运行节点打开控制台。
- **拓扑锁定**：工具栏「锁定 / 已锁定」按钮可锁定当前实验的拓扑，锁定后拖动节点与网络不生效（仍可选中、双击打开控制台、缩放与平移画布）；锁定状态按实验路径保存在本机 Local Storage。「接口标签」配色区分类型：Serial 接口为紫色、POS 接口为橙色、其余接口保持链路原色。
- **逻辑拓扑（本地导入，秒开）**：画布左上角切换 `拓扑 / 逻辑拓扑`。逻辑拓扑图片**按实验保存在本机**（`userData/logical-topology/`），不再每次从 EVE 拉取：
  - 「导入图片」：从本机选择一张或多张图片（png / jpg / jpeg / webp / gif / bmp / svg / avif），按实验归档、顶部标签切换、缩放 / 拖动平移 / 适应窗口、可移除当前图片。
  - 「从 EVE 导入」：把 EVE 实验里已保存的逻辑拓扑图（`/pictures`，含 `<area>` 热点映射）**一次性**拉取并缓存到本机，之后切换图片和重开应用都直接读本地；导入时可看到进度提示。带热点映射的图片上，热点可点击选中节点并在节点运行时打开控制台。EVE 的 6 张图首次导入实测约 18 秒，之后切换为本地读取。
- **启动配置（Default + 已有启动配置）**：下拉只提供「默认（Default）」与已添加的启动配置，不再显示「混合」；「更多 → 管理启动配置」可新建 / 重命名 / 删除启动配置，并把节点当前启动配置写入指定配置。
  - 切换优先调用 EVE Pro `PUT /labs/{lab}/configs/apply` 一键应用，失败或个别节点未生效时回退逐台串行写入并回读校验；切换中显示「切换中…」。
  - 只修改「下次启动加载的配置」，**不会删除节点当前已保存的配置**；已运行节点需停止、擦除配置后再启动才会加载新配置。
- **右键节点卡片**：在拓扑画布右键节点弹出悬浮卡片，显示模板、类型、资源、接口数、控制台类型、启动配置等（不再展示镜像文件名），提供 **启动 / 停止 / 擦除配置 / 导出配置 / 打开控制台 / 抓包**；未选中节点时不再占用右侧常驻面板，画布获得完整宽度。
- **实验说明**：EVE 自动写入的 `Image information：` 镜像列表不再显示；其他自定义实验说明仍显示在标题下方。
- **擦除配置（Wipe）语义**：即 EVE 的 Wipe Node —— 停止节点并清除节点上已保存的配置与运行数据（startup-config、NVRAM、VLAN 等），**不会修改实验的启动配置**；下次启动时若节点设置了启动配置则重新按配置加载，否则从镜像初始状态启动。操作前有二次确认并明确说明。
- **控制台（仅独立窗口）**：默认只有无边框多标签独立控制台窗口，双击节点或右键卡片「打开控制台」打开；不再保留底部控制台。支持重连、多标签复用与拖拽换序、拖动窗口，最小化可收进右下角胶囊并一键还原；终端右键弹出「复制 / 粘贴 / 全部选中」。切换标签不会重建 VNC / RDP 会话，WebSocket 每 20 秒心跳、TCP 启用 keepalive，断线后可一键「重新连接」；支持 Ctrl+Tab / Ctrl+Shift+Tab 切换标签、Ctrl+1–9 直达第 n 个标签。Telnet 输入经白名单净化并回应必要的 Telnet 协商，避免 VPCS / 路由器乱码。
  - **Telnet**：xterm.js + 网络工程师风格厂商语法高亮。
  - **VNC**：Direct Console 下走本地 `127.0.0.1` WebSocket ↔ RFB TCP 透传；HTML5 Console 下走控制台票据 + `/console-ws` 原生 RFB 流经本地代理透传，noVNC 渲染，支持密码认证与自适应缩放。
  - **RDP**：EVE 7.4 `mode=guac` 控制台票据 + Guacamole 客户端，支持鼠标、键盘与自适应画面（实现参考本人开发的 EVE-NG Lab Exam，Caigou / NarakuEric，CC BY-NC-SA 4.0）。
- **终端语法高亮（网络工程师风格）**：固定为自动识别 **Cisco IOS / Huawei VRP / H3C Comware / Juniper Junos / Ruijie RGOS**（不再提供手动切换或关闭），对配置与命令输出着色：提示符（主机名 / 模式）、配置关键字、接口名（GigabitEthernet / Vlanif / Eth-Trunk / ge- / xe- / s / pos 等）、IPv4 / IPv6 与掩码、MAC 地址、数字（VLAN / AS / 开销）、`description` 文本、`!` / `#` 注释、`no` / `undo` / `shutdown`、错误信息、`up/down` 等状态词。识别依据节点镜像名提示 + 实际输出中的提示符与命令特征。
- **窗口控制台（多标签）**：节点会加入同一个无边框深色独立窗口的标签栏；**按住标题栏 / 标签栏空白处可拖动窗口**（标签与按钮不拦截拖动），标签可拖拽换序（拖到目标标签前 / 后释放即可重排）。窗口内可多标签切换、关闭单个标签、重连、最小化/关闭；同一节点已打开时聚焦已有标签，不重复开；关闭最后一个标签时窗口自动关闭。
- **控制台模式**（随所选服务器分别保存，**只在登录页选择**；顶栏与外观面板不再提供切换）：
  - **Direct Console**：直接连接节点 `telnet://host:port`（默认，适用于自托管 EVE）。
  - **HTML5 Console**：通过 `POST /api/labs/{lab}/nodes/{id}/console/ticket` 申请一次性票据，再连接 EVE `/console-ws?ticket=…`（`sat>0` 走 `/sat/{sat}/console-ws`），按 EVE 7.4 的二进制帧协议解析并回应 Telnet 协商；适用于只开放网页 H5 终端的服务器。同一通道也承载 VNC（原生 RFB 字节流，经本地代理转发）与 RDP（Guacamole 票据）；Direct Console 下 VNC 连接节点 RFB 端口、RDP 仍走 Guacamole 票据。
- **外观与字体**：顶栏画笔按钮打开「外观与字体」，即时生效并保存在本机（不包含控制台模式）：
  - 主题 4 套：极简白（默认）、深空黑、海盐、暖砂；应用界面、Element Plus 弹层、拓扑画布内核（底色/网格/节点文字）与终端配色一起切换。
  - 界面字体 5 种（系统默认 / 微软雅黑 / 思源黑体 / 等线 / 宋体），代码与终端字体 5 种（JetBrains Mono / Cascadia Code / Consolas / Fira Code / Courier New），终端字号 12–18 px；已打开的终端会实时更新字体与配色。
  - 终端语法高亮固定为自动识别（厂商由镜像名提示 + 提示符 / 命令特征判断），外观面板不再提供高亮模式选择。
- **多窗口 / 全局报文捕获（capture-agent 1.5.0）**：节点卡片「报文捕获」为所选节点打开专属捕获窗口，多个节点可同时捕获，新窗口自动错开位置避免互相覆盖、可分别移动到不同屏幕与收进右下角胶囊；画布工具栏「报文捕获」打开通用窗口：
  - 选择运行中的节点与接口 → 开始抓包：桌面端通过 EVE 登录 Cookie 调用 EVE 主机上的 `capture-agent`（`/api/capture-web/`），由它在节点接口对应的 tap 上运行 `tcpdump`；实时推送**完整报文**（每包线上字节，不再截断预览）。
  - **大实验全局抓包**：节点下拉首项为「整个实验（全局抓包）」，无需逐接口开窗口，一次监听该实验所有运行中节点的 tap（数百端口规模）。agent 1.5.0 在单进程内用 `selectors` 复用全部 `AF_PACKET` socket，**零 tcpdump 子进程**，并用 `tcpdump -ddd` 编译的 cBPF 经 `SO_ATTACH_FILTER` 在内核态过滤；实时列表新增「来源」列（节点名 + 接口名），每包携带来源 `nodeId / ifaceId / tap`，同步驱动画布逐包流光；导出 pcap、追踪流、重放与单接口模式完全一致。312 端口压测：312 socket 建立约 1.38 s、约 22 kpps 持续 12 s 零丢弃、agent RSS 约 22 MB、CPU 约 0.68 核。
  - **BPF 抓包过滤器**：开始捕获前可填 libpcap 语法（如 `icmp`、`tcp port 179`、`udp or tcp`、`host 10.0.0.1`），输入框旁的「帮助」按钮打开应用内 BPF 语法帮助（常用示例与协议 / 主机 / 端口 / 逻辑组合语法，点击即可填入，并可跳转 Emulatedlab 的 BPF 语法在线手册）；agent 先用 `tcpdump -d` 校验，非法语法直接报错且不启动；捕获期间锁定不可改。
  - **实时包列表**（虚拟滚动，最多保留最近 5000 条）与**实时速率**（`pkt/s` 与 `KB/s`）；支持暂停显示（抓包继续）、清空、跟随最新、停止抓包。
  - **Wireshark 风格显示过滤器**（实时筛选，可随时修改）：支持 `and / or / not`、`&& / || / !`、括号、`== != > < >= <= = ~ contains`，字段如 `tcp.port`、`tcp.dstport`、`ip.addr / ip.src / ip.dst`、`ipv6.addr`、`tcp.flags.syn`、`frame.len`、`vlan.id`、`arp.opcode`、`icmp.type`、`icmpv6.type`、`stp.root_id`、`lldp.system_name`、`dns.qry.name / dns.qry.type / dns.a / dns.cname`、`dhcp.option.dhcp / dhcp.option.hostname`、`http.request.method / http.request.uri / http.host / http.response.code`、`tls.handshake.type / tls.handshake.extensions_server_name` 等；协议关键字 `tcp/udp/icmp/icmpv6/arp/ip/ipv6/vlan/stp/rstp/mstp/pvst/dns/http/tls/dhcp/lldp/lacp/cdp/ospf/bgp/vrrp/gre/esp/ah/igmp/sctp/ntp/snmp/tftp/radius`；另有协议快捷筛选（全部 / TCP / UDP / ICMP / ARP / DNS / HTTP / TLS / IPv6）。语法错误时输入框标红并提示，不会误筛。
  - **深层协议树 + Hex 高亮**：选中报文在下方查看可折叠的分层协议树（每层字段、摘要、偏移）与十六进制 / ASCII；**点击任意带偏移的字段会在 Hex 中高亮对应字节**并滚动到可见位置，右上角显示所选字段内容，支持「复制 Hex」。
    - 二层：Ethernet II、IEEE 802.3 + LLC/SNAP、802.1Q / QinQ（PCP/DEI/VID）、ARP、**STP / RSTP / MSTP / PVST+ BPDU**（根桥/桥 ID/端口/开销/标志与角色/定时器/剩余跳数/MST 区域名称与摘要；PVST+ 含 VLAN）、LLDP、LACP、CDP/VTP/DTP/PAgP/UDLD（摘要，CDP 展开常用 TLV）。
    - 三层：IPv4（首部选项、DF/MF、分片偏移；分片报文不再解析四层）、IPv6（逐跳/路由/目的选项/分片/AH/ESP 扩展头）、ICMP、ICMPv6（NS/NA 目标地址与链路层选项、RA 前缀信息、MTU 等）。
    - 四层：TCP（端口/序号/确认号/标志/窗口/校验和/URG 指针，选项 MSS / 窗口扩大 WS / SACK Permitted / SACK 块 / 时间戳 TS）、UDP；SCTP（摘要）。
    - 应用层：**DNS**（问题与 A/AAAA/CNAME/MX/PTR/TXT/SRV/NS/SOA/HTTPS/SVCB 记录，支持名称压缩指针）、**DHCP**（BOOTP 字段与常用 Option）、**HTTP**（单 TCP 段内的请求/响应行 + 头 + 正文长度）、**TLS**（记录层 + 握手类型/版本/密码套件/ALPN/**SNI**；单段解析）；BGP / OSPF / GRE / ESP / AH / VRRP / IGMP、NTP / TFTP / SNMP / RADIUS 只做摘要识别。
    - 不做校验和验证；不做跨段 / TCP 重组后的协议解析。
  - **追踪流（Follow Stream）**：选中 TCP 或 UDP 报文后点「追踪流」，按五元组汇总当前已捕获报文；TCP 按序号重组（去除重传、处理乱序、空洞显示「缺少 N 字节」），UDP 按捕获顺序拼接；两个方向分栏显示，支持 ASCII 文本 / 十六进制切换、点击片段定位报文、刷新重组与复制文本；每方向最多 256 KB，界面最多渲染 128 KB。
  - **报文重放**：选中报文在详情栏点「重放」，选择目标接口（运行中节点的接口，默认抓包接口）后把原始帧（源/目的 MAC、IP、载荷保持原样）通过 AF_PACKET 注入该接口对应的 tap；结果提示字节数与 tap 名。
  - **导出 pcap**：把完整报文保存为 `.pcap`（可用 Wireshark 打开）；抓包弹窗支持拖动，并可缩小到右下角胶囊（抓包继续运行）。
- **界面**：侧边栏支持收起与展开并记忆状态：侧边栏标题右侧有「收起」按钮，收起后点顶栏左上角高亮的「展开侧边栏」按钮即可恢复；顶栏、侧栏、视图切换、画布工具栏、逻辑拓扑工具、检查器、抓包 / 追踪流 / 报文详情与独立控制台的所有按钮、复选与单选控件统一使用 Element Plus 组件（不使用原生 HTML 按钮 / 输入框，也不出现 Windows 原生按钮样式）。
- **线缆流量方向与过滤规则**：**显示流光的前提是先在「更多 → 流量过滤规则」配置并启用至少一条规则**——没有已启用规则时不连接 `/traffic-ws`、不显示任何流光，画布底部的「去程 / 回程」图例也一并隐藏；删除全部规则后立即清空命中、流光与图例，不再残留。规则弹窗支持 BPF / 显示过滤表达式、名称、**去程颜色、回程颜色（默认自动取对比色，可自定义，亦可一键恢复自动）、高亮时长（EVE 过滤规则 `timeout`，默认 5000 ms，可调 1000–60000 ms；用于 EVE 端高亮保持）** 与启用开关，弹窗列表用圆点（去程）/ 菱形（回程）同时展示双色。画布工具栏「流量」开关驱动两路数据：① 旁听 EVE Pro `/traffic-ws` + `/labs/{lab}/filter` 的规则命中与规则颜色；② 复用报文捕获窗口的实时报文（逐包刷新，按匹配规则的规则色 / 回程色着色，无匹配规则时用协议色：ARP 橙 / ICMP 青 / TCP 绿 / UDP 紫等）并按 MAC 与学习到的本端 MAC 判向。开始捕获时会自动开启「流量」开关并跨窗口同步；在原生线缆上叠加带方向流光与移动光点，共享网络链路按无方向呼吸显示，EVE 线缆自身颜色来自 `/topology` 的 `color` 字段并保持原样。**流光按真实报文逐个显示**：每个真实报文只触发一次沿链路的流动画（不循环播放），同一车道连续到达的报文自动错开起步，抵达终点后淡出。开启报文捕获时由抓包逐包驱动，发 5 个 ICMP 就显示 5 个去程、5 个回程；未开启报文捕获时由 EVE 流量洞察的累计命中增量驱动（EVE 在计数变化时推送累计值；首次遇到已有历史累计的旧规则时每方向最多先显示 12 个，之后按增量精确计数）。只有一条规则且未命中协议关键字时按该规则着色。
  - **去程（发包）/ 回程（回包）区分**：同一链路两方向分车道（法线偏移 ±2.6px）并行，去程用过滤规则色、**回程用该规则自定义的回程色，未自定义时自动取规则色相旋转 150° 的对比色**（如青蓝 `#38bdf8` ↔ 洋红 `#f8385d`），去程实心、回程空心白底，方向一眼可辨；相位由 `/traffic-ws` 首次出现时间或抓包报文分类（ICMP Echo request/reply、TCP SYN/SYN-ACK、ARP who-has/is-at、DNS 端口等）判定；画布底部图例按已启用规则显示「规则名称 + 去程圆点 / 回程菱形」双色，最多直接展示 2 条，其余折叠为「+N 条」（悬停列出全部），规则很多也不会撑爆底栏。
  - **四种流光动画样式**（外观与字体 → 流量动画，选择即生效并保存在本机）：**流星**（亮头 + 多层半透明拖尾，去程长尾实心、回程短尾空心）、**数据包**（Cisco Packet Tracer 风格小信封，去程实心、回程白底描边）、**箭头**（连续 chevron 箭头）、**虚线**（双色虚线流动）。
- **无线覆盖（只读可视化）**：画布工具栏「无线」开关按 CML 路径损耗模型（RSSI = 20 − (40 + 30·log10(d))，0.5 m/画布单位）在运行中的 AP 模板节点周围绘制核心 / 中 / 外环（外环约 430px，单一固定半径），并在 STA 节点旁显示最佳关联 AP 的 RSSI 与区域；**不会自动改写 EVE 实验连线**。
- **会话超时自动续期**：EVE 返回 `90001` / `401`（会话自然超时）且已保存密码时自动重新登录并重试一次；账号被其他终端顶掉（`412` / `90014`）不自动重登，中文提示回到登录页。
- **不做的**：不新建/删除节点与网络、不修改连线与节点配置，不修改 EVE 里的逻辑拓扑图片与热点（只写回节点/可见网络坐标）。

## 安装与升级（Windows exe 安装版）

- **系统要求**：Windows 10/11 x64；能访问 EVE-NG Pro / CE 的 HTTP/HTTPS API（网络实验推荐 EVE-NG Pro 7.4）；无需另装 Node.js 或浏览器。
- **全新安装**：从 [Releases](https://github.com/NarakuEric/EVE-NG-Desktop/releases) 下载 `EVE-NG Desktop Setup <version>.exe`，双击按向导安装（可更改安装目录、创建桌面快捷方式）。
- **覆盖升级**：直接运行新版本安装包，或打开应用顶栏「更新中心」自动下载并校验升级。安装向导会自动读取已安装版本，明确提示「全新安装 / 同版本重装 / 升级到 vX / 已安装版本较新」，并说明 `%APPDATA%\eve-ng-desktop` 下的本地数据会保留。
- **安装包校验**：Releases 同时提供 `latest.json`（版本、文件大小、SHA512、更新说明与 Ed25519 签名）与 exe 安装包；应用只信任内置公钥验签通过且 SHA512 匹配的安装包。
- **更换图标 / 重新构建**：`npm run icon` 重新生成 `build/icon.ico` 与 `build/icon.png`；`npm run release` 完成类型检查、构建、NSIS 打包与清单签名。

## 应用内抓包：capture-agent（EVE 主机端）

应用内抓包需要 EVE 主机上运行一个轻量服务 `capture-agent`（源码与安装脚本在本仓库 `agent/` 目录，纯 Python 3 标准库 + 系统 `tcpdump`，无第三方依赖）。部署方式（root）：

```bash
# 把本仓库 agent/ 目录上传到 EVE 主机，例如 /tmp/eve-desktop-agent/
bash /tmp/eve-desktop-agent/install.sh              # 安装 / 升级并启动服务 + 配置 Apache 反代
bash /tmp/eve-desktop-agent/install.sh --uninstall  # 卸载并恢复 Apache 配置
```

安装脚本会做四件事：
1. 安装 `/usr/local/bin/eve-capture-agent` 与 systemd 服务 `eve-capture-agent.service`（只监听 `127.0.0.1:8898`，root 身份运行 `tcpdump`）；
2. 安装 Apache 反代片段 `/etc/apache2/conf-available/capture-web.conf`：`/api/capture-web/` → `http://127.0.0.1:8898/`、`/api/capture-web/ws/` → `ws://127.0.0.1:8898/ws/`（WebSocket 长连接）；
3. 在 `eveng-ssl.conf` 的 `<VirtualHost _default_:443>` 中加一行 `IncludeOptional`（修改前自动备份到 `/root/eveng-ssl.conf.bak.*`），`apache2ctl configtest` 后 reload；
4. 重启 `eve-capture-agent.service` 并确认监听端口。

要点：
- **鉴权**：agent 校验每个请求 / WebSocket 的 EVE 登录 Cookie（转发到本机 `https://127.0.0.1/api/auth` 验证，带 25 秒缓存），未登录一律 401；桌面端复用登录后的会话 Cookie，不需要再输入 SSH / root。
- **tap 映射**：agent 扫描 `/proc` 中运行中的 EVE wrapper 进程（`iol_wrapper` / `qemu_wrapper` / `docker_wrapper` / `dynamips_wrapper` / `vpcs_wrapper`），通过工作目录 `/opt/unetlab/tmp/<tenant>/<lab UUID>/<node>` 与参数定位节点，再按本机 7.4 实测规则得到 tap 名：`vun` + 3 位 lab 编号 + 4 位 tenant + 3 位节点 id + 2 位接口 id 十六进制（QEMU 直接读取启动参数里的 `ifname=vun...`；VPCS 读取 `-d vun...ff`）。节点未运行或接口不存在时返回明确错误。
- **协议（1.5.0）**：`GET /v1/health`（`features.global / kernelBpf` 能力标记）、`GET /v1/taps?labId=...`、`POST /v1/capture`（单接口，`tcpdump -d` 校验 BPF）、`POST /v1/global/start`（实验级全局抓包，`tcpdump -ddd` 编译 cBPF 内核过滤）、`GET /v1/global/status`、`DELETE /v1/capture/{id}`、`GET /v1/capture/{id}/pcap`、`GET /ws/capture/{id}`（WebSocket 推送 `start / packets / end`，`LIVE_SNAPLEN=0` 推送完整报文，全局模式每包附 `nodeId / ifaceId / tap`）、`POST /v1/capture/{id}/replay` body `{ data(base64), nodeId?, ifaceId? }`（把原始帧通过 AF_PACKET 注入目标接口 tap，缺省为会话 tap）；pcap 文件保存在 EVE 主机 `/var/tmp/eve-capture-agent/`，停止后保留 15 分钟供导出。某 tap 处于 down / 已销毁时仅动态摘除该 tap，不影响全局会话。
- **实时转发**：agent 每 60ms / 最多 120 包批量推包；桌面主进程（`src/main/capture-stream.ts`）再做 60ms 聚合后发给渲染层，避免逐包 IPC 卡顿。

## 快速开始

```bash
npm install
npm run dev        # 开发模式（electron-vite dev）
npm run typecheck  # vue-tsc + tsc
npm test           # vitest：UNL 合成、数据归一化、配置集键、逻辑拓扑映射、H5 帧协议、深度报文解析/显示过滤/追踪流、流量活跃追踪、逐包流向活跃窗口、EVE 累计计数增量、抓包逐包脉冲、控制台语法高亮、更新验签/下载校验等 88 项
npm run build      # 类型检查 + 构建到 out/
npm run preview    # 以构建产物启动
npm run release    # 构建 Windows NSIS 安装版 + 生成并签名 updates/latest.json
npm run publish:github  # 上传安装包与 latest.json 到 GitHub Release
```

API 客户端在登录时使用 `proxy: false` 直连填写的服务器地址，避免系统/终端里的 `HTTP_PROXY` 环境变量接管局域网 EVE 请求。

## 冒烟测试（可选，需要可用的 EVE 服务器）

`scripts/` 下的脚本用 Playwright 驱动构建后的应用完成真实界面验证，截图输出到 `logs/`（已被 `.gitignore` 忽略）：

```bash
EVE_URL=https://<server> EVE_USER=<user> EVE_PASS=<password> node scripts/smoke-v9-filters.mjs
EVE_URL=https://<server> EVE_USER=<user> EVE_PASS=<password> node scripts/smoke-v8.mjs
```

- `node scripts/smoke-traffic-drag.mjs`：v1.4.2 离线回归（不连接 EVE，验证拖动节点时线缆流光与无线覆盖层跟随连接器坐标、光点动画连续）。
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-v9-filters.mjs`：v1.4.1 过滤规则真机回归（验证 `/traffic-ws?lab_id=...&tenant_id=...` 命中与线缆按规则颜色着色）
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-v8.mjs`：v1.4.0 综合真机回归（文案、每节点独立报文捕获窗口与胶囊、管理对话框、顶号后续期）
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-graph-consoles.mjs`：真实 RDP（Guacamole + 主进程自签证书代理）与 VNC（noVNC + RFB 透传）节点桌面连接，以及线缆流量方向 SVG 覆盖层渲染。
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-ui-polish.mjs`：单关闭按钮、默认根目录、登录页文案与四套主题侧栏配色。
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-vnc.mjs`：本地 mock RFB 服务验证主进程 WS ↔ RFB 透传与握手。
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-drag-writeback.mjs <一次性临时实验路径>`：拖动节点/网络写回 EVE 并校验坐标持久化。
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-pictures.mjs <含 EVE 逻辑拓扑图的实验路径>`：验证「从 EVE 导入」把多张逻辑拓扑图（含热点映射）缓存到本地，点击热点选中节点、切换图片直接本地读取。
- `EVE_URL=... EVE_USER=... EVE_PASS=... EVE_LAB_UUID=... EVE_LAB_PATH=... node scripts/smoke-agent-global.mjs`：实验级全局抓包回归：检查 agent 1.5.0 能力标记、启动全局会话、确认实时包携带来源 tap、导出 pcap 与停止。
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-capture.mjs <带运行中 VPCS 的临时实验路径>`：基础抓包流程回归：检测 capture-agent、开始抓包、通过 VPCS 控制台产生 ICMP 流量、实时包列表、`icmp` 显示过滤、协议树 / 十六进制详情、停止抓包与导出 pcap（校验 pcap 文件头）。
- `EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-capture-advanced.mjs <两个运行中 VPCS 已互连的临时实验路径>`：抓包 v2 全流程界面验证：BPF=`icmp` 抓包与 BPF 负向检查、显示过滤器、协议树字段点击 Hex 高亮、报文重放（PC2 回复被重新捕获）、导出 pcap、非法 BPF 报错、注入 DNS/HTTP/TLS/UDP 测试帧验证 DNS/HTTP/TLS 深层协议树与 SNI Hex 高亮、追踪 UDP 流（ASCII / 十六进制）。
- `node scripts/smoke-update.mjs`：不依赖 EVE 服务器，使用本地 mock GitHub API 与已签名的 `updates/latest.json`，以测试版本 0.9.0 验证更新中心发现新版本、签名状态、下载失败提示、本地安装包校验失败提示与关于面板。

## 助手功能清单

`docs/assistant-features.md` 整理了「EVE-NG Pro助手」的 59 项功能、在桌面壳中的可行性评估（已实现 / 容易 / 中等 / 不建议）与推荐优先补充项，供后续按编号挑选。

## 与 EVE-NG Pro 7.4 的兼容性要点（实测）

- 官方文档列出的全量节点接口 `/nodes/start|stop|wipe|export` 在 Pro 7.4 上会返回 `Request not valid (60027)`；EVE 自己的网页端也是逐台调用：
  - 启动：`GET /labs/{lab}/nodes/{id}/start`
  - 停止：`GET /labs/{lab}/nodes/{id}/stop/stopmode=3`（缺少 `stopmode=3` 会报 60027）
  - 擦除（Wipe）：`GET /labs/{lab}/nodes/{id}/wipe`
  - 导出：`PUT /labs/{lab}/nodes/{id}/export`
  本应用在「全部操作」时逐台调用并汇总失败项。
- **启动配置切换**：`PUT /labs/{lab}/nodes/{id}` body `{ config }`（`0` 与 `1` 在界面统一归并为「默认（Default）」，其余为已有启动配置 id）。必须**串行**调用：并发 PUT 会因 EVE 读改写整份 `.unl` 而互相覆盖；界面仅显示「默认（Default）」与实验已存在的启动配置，切换中显示「切换中…」。
- 逻辑拓扑图片接口：`GET /labs/{lab}/pictures`、`GET /labs/{lab}/pictures/{id}`（含 `map` 热点 HTML）；图片二进制实测 `GET /labs/{lab}/pictures/{id}/data`（不带尺寸）返回原图，文档中的 `/data/{w}/{h}` 在该版本返回 Picture not found。桌面端只在「从 EVE 导入」时调用这些接口，之后读取本机缓存。
- 会话失效时 EVE 可能返回 HTTP 412 且 `status: "unauthorized"`，客户端按 `status` 字段判断，不静默重登（避免把用户在浏览器里的同账号会话顶掉）。
- 空集合在不同端点下可能是 `[]`、`{}` 或按 id 索引的对象，统一在 `src/shared/normalize.ts` 归一。
- **节点 / 网络位置写回 EVE（已启用）**：EVE 网页端拖动节点使用未公开接口 `PUT /labs/{lab}/nodes`，body 为 `[{ id, left, top }]`（如 `[{"id":"1","left":700,"top":300}]`）；可见网络用 `PUT /labs/{lab}/networks/{id}` body `{ left, top }`。两者在 Pro 7.4 临时实验上实测返回 201 且坐标生效。与预配切换一样，写回请求在客户端与工作区两级队列中**串行**执行，避免并发 PUT 互相覆盖；先乐观更新本机快照，失败则回滚并重新读取 EVE。助手插件的做法相同（它注入 EVE 页面，借用 EVE 自身拖动的 `PUT /nodes` 请求，并通过主世界桥接更新 EVE Vue 画布状态）。
- **更新中心（1.0.0，已实现并发布验证）**：主进程 `src/main/update-source.ts` 负责 GitHub Releases / 仓库清单读取、版本比较与 Ed25519 验签；`src/main/update-download.ts` 使用 Chromium `net.fetch`（遵循系统代理）多通道下载并校验 SHA512；`src/main/updater.ts` 通过 NSIS `/S` 静默安装完成覆盖升级，并把临时目录放在应用安装盘避免跨盘符重命名失败。官方更新源 `NarakuEric/EVE-NG-Desktop` 在编译期经 `build-meta.cjs` 注入主进程，公钥位于 `signing/public-key.json`。
- **应用内抓包（capture-agent 1.4.3，已实现并部署验证）**：官方 API 只提供 EVE 内置抓包（RDP 打开抓包容器的 Wireshark），不返回原始 pcap；本项目在 EVE 主机部署自研 `agent/eve-capture-agent.py`（Python 3 标准库 + `tcpdump`），经 Apache 反代 `/api/capture-web/` 复用 EVE 登录 Cookie 鉴权。实测环境（Ubuntu 24.04、Python 3.12、tcpdump 4.99.4、内核 7.1.1-eve-ksm+）：在临时实验（2 台 VPCS + bridge）上验证 BPF 过滤、完整报文实时推送、深层协议树、追踪流与重放（发往 PC2 tap 后 PC2 回复被重新捕获）。纯客户端抓包（Npcap）只能看到本机↔EVE 流量，抓不到实验内部链路。
- **控制台语法高亮（0.4 新增）**：在共享模块 `src/shared/term-highlight.ts` 实现流式 ANSI 转换，保留设备原始转义序列（CSI / OSC 可跨数据块拆分）与全部原文，只插入 SGR 颜色；`ConsoleWriter`（`src/renderer/src/utils/console-writer.ts`）对没有换行的半行使用 28ms 刷新避免影响交互提示符。自动识别基于镜像名提示与文本特征评分（提示符、display/show、sysname、ge-/xe- 接口等），固定为自动识别（已移除手动指定厂商 / 关闭选项），主机名自定义时由提示符与命令特征综合判断。

## 目录结构

```text
EVE-NG Desktop/
├─ src/
│  ├─ main/                主进程：EveClient、profile 加密存储、IPC、Telnet 代理、topology-store、capture-stream（应用内抓包 WS 聚合）
│  ├─ preload/             contextBridge 暴露 window.eve
│  ├─ shared/              类型、数据归一化、API→UNL XML 合成器、热点解析、H5 帧协议、packet-core / packet-app / packet / packet-filter（深度解析与显示过滤）、follow（追踪流重组）、term-highlight（控制台厂商语法高亮）
│  └─ renderer/
│     ├─ public/topology-kernel/   UNL 渲染内核 + kernel.html/css + bridge.js（拖动、主题桥接）
│     └─ src/              Vue 页面、组件（含 CaptureDialog / PacketDetailPane / FollowStreamPane）、Pinia stores、utils（console-writer）、SCSS 主题变量
├─ agent/                  EVE 主机端 capture-agent（Python 零依赖）+ install.sh + Apache 配置 + systemd unit
├─ build/                  NSIS 安装器脚本 installer.nsh 与生成的 icon.ico / icon.png
├─ signing/                更新清单验签公钥 public-key.json（私钥保存在仓库外）
├─ updates/                更新清单 latest.json（发布时上传 GitHub Release 并提交 main）
├─ tests/                  vitest 单元测试（含更新验签 / 下载校验）
├─ scripts/                release / sign-manifest / publish-github / gen-icon 与 Playwright 冒烟测试
└─ logs/                   冒烟测试截图（不入库）
```

## 已知限制

- 图形控制台支持 VNC（noVNC，Direct 走 RFB 端口 / HTML5 走控制台票据）与 RDP（Guacamole，EVE 7.4 H5 票据）；Spice 等其他控制台仍需外部客户端。
- 逻辑拓扑为本机图片库：本机导入的图片没有 EVE 的 `<area>` 热点映射（仅「从 EVE 导入」的图片保留热点；热点支持 circle / rect / poly，`{{NODE<id>}}` 映射节点）。本机图片保存在 Electron userData 目录，清理应用数据或换机器会丢失。
- 拖动节点/网络依赖 EVE 网页端未公开的写位置接口（Pro 7.4 实测可用）；若账号只有只读权限或接口在其它版本变化，写回会失败并弹出错误提示、自动回滚；可点击拓扑工具栏「锁定」避免误拖。EVE 网页端不会自动推送位置变化，需要在浏览器里刷新实验。
- 外观（主题 / 字体 / 字号）保存在本机 Local Storage；界面字体依赖系统已安装对应字体，缺失时按 CSS 回退。
- 应用内抓包需要先在 EVE 主机安装 `capture-agent`（`agent/install.sh`，安装包内 `resources/agent/` 也随附）；未安装时界面会提示未连接。
- 线缆流量方向支持两路数据：EVE Pro `/traffic-ws` + 流量洞察过滤规则，以及应用内抓包的实时报文（按协议着色并按 MAC 判向）；两路都关闭时无流光。无线覆盖为只读信号可视化，不执行 AP/STA 自动关联与链路质量干预。
- 更新中心需要能访问 GitHub（`api.github.com` / `github.com` / `raw.githubusercontent.com`）；受限网络可手动打开官方 Release 页面下载 exe 后，用「选择本地安装包」按官方 SHA512 校验升级；清单签名验证失败时不会自动安装。当前仅提供 Windows x64 安装版，不提供便携版或 Web 版。
- 更新清单 Ed25519 私钥保存在维护者本机 `~/eve-ng-desktop-signing/`，不随仓库分发；更换密钥需同步更新 `signing/public-key.json` 并重新发布客户端，否则旧版本不会信任新清单。
- 应用内抓包的深层解析与显示过滤：解析以**单个报文 / 单个 TCP 段**为单位，不验证校验和，不做 IP 分片重组与 TCP 跨段重组后的协议解析；HTTP / TLS 只解析单个 TCP 段内的请求/响应或握手；CDP/DTP/VTP/PAgP/UDLD、LLDP/LACP、GRE/ESP/AH/OSPF/VRRP/IGMP/SCTP、NTP/SNMP/TFTP/RADIUS 等为摘要级别。显示过滤器是 Wireshark 风格子集（支持字段见上文，未知字段返回不匹配；不支持完整 BPF 表达式与任意偏移匹配）；BPF 抓包过滤器交给 tcpdump 编译。
- 追踪流基于桌面端当前保留的最近 5000 条已捕获报文重组（更早的报文需导出 pcap 用 Wireshark 查看）；每方向上限 256 KB，界面最多渲染 128 KB；不解析 TLS 加密内容与 HTTP 正文语义，仅展示应用层载荷的 ASCII / Hex。
- 报文重放为完整原始帧原样注入所选接口（不修改字段、不批量/定时重放）；重放请求发往节点接口时，节点是否响应取决于报文内容本身。
- 应用内抓包依赖 capture-agent **1.4.3 及以上**，大实验全局抓包需要 **1.5.0 及以上**（重复执行 `install.sh` 即可升级，不影响已有连接配置）；0.4 起已移除逐包拦截功能与 agent 端对应接口。
- 控制台语法高亮是终端显示层着色：按厂商关键字/正则高亮，不做完整 CLI 语法解析；高亮固定为自动识别（不再提供手动指定），自定义主机名或混合厂商输出时按提示符与命令特征综合判断。
- 控制台默认只在独立无边框窗口打开，最小化可收进右下角胶囊；不再提供底部控制台。
- 拓扑锁定按实验路径保存在本机 Local Storage，只阻止本应用拖动写回，不会锁定 EVE 网页端或阻止其他客户端修改实验。
- 在线拓扑由 `/nodes`、`/networks`、`/topology` 合成；画布对象（textobject / lineobject）与图片对象（pictures 对象层）暂不渲染。
- 新建实验、放置节点与连线仍需在 EVE 网页端完成。
- 默认目录为 `/EVE-NG_Lab_Desktop`，可在左侧手动浏览其他目录。

## 维护与发布流程

1. 更新 `CHANGELOG.md` 与 `package.json` 版本号（或通过 `EVE_DESKTOP_VERSION=1.0.1 npm run release` 指定）。
2. `npm run release`：类型检查 → 构建 → `electron-builder --win` 生成 `dist/EVE-NG Desktop Setup <version>.exe` → 写入并签名 `updates/latest.json`。
3. 提交源码并 push 到 `NarakuEric/EVE-NG-Desktop`（`updates/latest.json` 与 `signing/public-key.json` 需随仓库提交）。
4. `npm run publish:github`：读取 `~/eve-ng-desktop-signing/github-token.txt`（或 `GITHUB_TOKEN`），创建草稿 Release → 上传 Setup exe 与 `latest.json` → 发布并回读校验资产大小与 digest。
5. 已发布客户端会在下次启动静默检查（或手动打开更新中心）发现新版本并升级。

**开源发版卫生**：`npm run release` 会先检查 Git 跟踪文件，禁止 `logs/`、`userData/`、`cache/`、`*.pcap`、`*.unl`、`profile.json`、token/私钥等进入仓库或安装包；NSIS 安装包只打包 `out/**/*`、`package.json` 与白名单资源（许可、署名与 `agent/`）。连接凭据保存在本机 `%APPDATA%\eve-ng-desktop`（`safeStorage` 加密），逻辑拓扑缓存与测试截图均不随发布分发。

## 许可

CC BY-NC-SA 4.0，禁止商用。本项目非 EVE-NG 官方项目，与 EVE-NG 官方无隶属关系。

**致谢与借鉴**：本项目与 `EVE-NG Lab Exam` 均由本人（Caigou / NarakuEric）开发，会话续期、控制台代理与更新中心沿用了该项目的部分实现；无线仿真、报文捕获与线缆交互参考了 wamoyu 的 `EVE-NG Pro助手`；Emulatedlab 论坛（https://www.emulatedlab.com/forum.php）、EVE-NG Pro 中国区代理与随包内置的 `UNL-topology` 渲染内核均出自 hbugs001，感谢其在测试环境和 API 验证中的帮助。详见 `NOTICE` 与 `THIRD-PARTY-NOTICES.md`。
