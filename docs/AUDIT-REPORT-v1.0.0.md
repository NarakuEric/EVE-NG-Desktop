# EVE-NG Desktop v1.0.0 项目审核报告

审核日期：2027-01-01  
审核范围：`src/main`（主进程 / EVE API / 控制台 / 抓包 / 存储）、`src/preload`、`src/shared`、`src/renderer`（Vue 组件 / 状态 / 样式 / 文案）、`agent/`、构建与发布配置、文档与许可声明。  
审核方式：全量代码走查、CSS 变量与控件静态扫描、TypeScript 类型检查、Vitest 单元测试、Playwright 真机界面回归（EVE-NG Pro 7.4）。

## 一、结论

- 前端 / 后端主流程可稳定运行；拓扑渲染、位置写回、预配切换、控制台、逻辑拓扑缓存、应用内抓包与追踪流均已通过真机回归。
- 本次共发现并修复 **20 项**问题（其中 UI/样式 5 项、文案与版本一致性 6 项、后端健壮性与安全 5 项、构建与发布 4 项），并新增关于 / 更新中心、签名更新清单、exe 安装包升级与专属应用图标。
- 剩余 0 项阻断发布的问题；已知限制见 README。

## 二、前端 / UI 问题

| 编号 | 严重度 | 问题 | 位置 | 处理 |
| --- | --- | --- | --- | --- |
| F-01 | 高 | 全局样式使用了未定义的 `--ink`、`--green`、`--amber`、`--red`，导致启动页背景色失效、状态圆点（运行中/启动中/异常）丢失颜色 | `src/renderer/src/styles/main.scss` | 在 `:root` 与深色主题补齐四个变量；静态扫描确认所有 `var(--*)` 均已定义 |
| F-02 | 中 | 登录页存在重复的 `pointer-events: none`；登录按钮未设置 `native-type="submit"`，回车提交只覆盖密码框 | `src/renderer/src/components/LoginView.vue` | 清理重复样式；按钮改为表单提交并保留回车提交 |
| F-03 | 低 | 顶栏存在未使用的 `hasStatus` 计算属性；版本号兜底硬编码 `0.1.0` | `AppTopbar.vue`、`AppSidebar.vue`、`LoginView.vue` | 删除无用计算；版本号改为编译期构建元信息 `__BUILD_META__` |
| F-04 | 低 | 前一轮已统一 Element Plus 控件，但审核确认仍存在未样式化按钮风险点 | 全 `src/renderer/src/**/*.vue` | 静态扫描确认 0 个原生 `<button>` / `<input>`；全部为 Element Plus 组件 |
| F-05 | 低 | 首页文案出现开发者术语「来自 /api/status」；登录页「原生桌面外壳」易与原生控件混淆 | `DashboardHome.vue`、`LoginView.vue` | 改为「来自 EVE-NG 实时状态」与「桌面工作台」 |

## 三、文案与一致性

| 编号 | 严重度 | 问题 | 位置 | 处理 |
| --- | --- | --- | --- | --- |
| C-01 | 中 | 批量/预配提示仍使用旧文案「已清空配置」，与界面「擦除配置（Wipe）」不一致 | `src/main/eve-client.ts` | 统一为「已擦除配置」 |
| C-02 | 低 | 节点接口数量把以太网口写成「电口」 | `NodeInspector.vue` | 改为「以太网口」 |
| C-03 | 中 | 登录失败直接显示 EVE 英文原始错误 `Authentication failed: invalid username/password. (90014).` | `LoginView.vue` | 映射为中文说明：用户名或密码错误，或该账号已在其他终端登录 |
| C-04 | 低 | 工作区状态注释仍写「用于画布提示条」，该提示条已在 v0.4 移除 | `stores/workspace.ts` | 更新为错误提示与回滚用途 |
| C-05 | 低 | 包描述存在错别字「浏览器实验库」；`NOTICE`、`LICENSE` 仍描述为只读、只做清空 | `package.json`、`NOTICE`、`LICENSE` | 修正描述；更新版权人与功能说明，补充更新中心与借鉴来源声明 |
| C-06 | 低 | 旧状态色变量缺失导致文档中的状态图例与实际颜色不一致 | `main.scss`／画布图例 | 随 F-01 一并修复 |

## 四、后端与安全

| 编号 | 严重度 | 问题 | 位置 | 处理 |
| --- | --- | --- | --- | --- |
| B-01 | 中 | 重新登录 / 切换服务器未清空逻辑拓扑图片缓存，可能返回上一个服务器同编号图片 | `src/main/eve-client.ts` | `configure()` 时清空 `pictureCache` |
| B-02 | 中 | 抓包流在窗口销毁 / 连接失败时未移除 `destroyed` 监听，URL 构造失败时未停止已创建的远端抓包会话 | `src/main/capture-stream.ts` | 保存并移除监听；失败时调用 `captureAgentStop` |
| B-03 | 中 | 主窗口与独立控制台窗口未限制 `will-navigate`，外链打开未限定协议 | `src/main/index.ts` | 阻止跨源导航；普通新窗口仅允许 https；更新中心外链使用白名单（官方 GitHub / 许可页） |
| B-04 | 中 | 本地逻辑拓扑索引直接覆盖写入，且未校验索引中的文件名；异常退出可能损坏索引 | `src/main/topology-store.ts` | 校验 `basename(file) === file`；索引改为临时文件 + rename 原子替换 |
| B-05 | 低 | 更新流程需防止第三方镜像 / 伪造清单 | 新增 `update-source.ts` / `update-download.ts` | Ed25519 验签 + SHA512 + 文件大小校验；仅允许 https；更新源编译期固化；本地安装包需与已验签清单一致 |

## 五、构建与发布

| 编号 | 严重度 | 问题 | 位置 | 处理 |
| --- | --- | --- | --- | --- |
| R-01 | 高 | 无专属 exe 图标，打包使用 Electron 默认图标 | `build/` | 新增 `scripts/gen-icon.mjs` 生成 256/128/64/48/32/16 多尺寸 `build/icon.ico` 与 `icon.png`，用于 exe、安装器、快捷方式与开发窗口 |
| R-02 | 中 | 缺少 Windows 版本元信息、安装向导升级识别与数据保留说明 | `package.json`、`build/installer.nsh` | 增加版权 / 商标 / 产物命名；安装器区分全新安装、同版本重装、升级与降级，说明 `%APPDATA%\eve-ng-desktop` 数据保留 |
| R-03 | 中 | 缺少关于 / 更新中心、构建号与更新源配置 | `src/main/updater.ts`、`src/renderer/src/components/AboutDialog.vue`、`UpdateCenterDialog.vue`、`build-meta.cjs` | 新增完整功能：启动静默检查、顶栏红点、版本/构建号、更新说明、下载进度、自动升级、本地安装包选择、签名状态 |
| R-04 | 中 | 缺少发布脚本与仓库清单，无法自动生成签名 manifest 与上传 Release | `scripts/release.mjs`、`scripts/sign-manifest.mjs`、`scripts/publish-github.mjs`、`update-source.json`、`author.json` | 新增发布链路：构建 NSIS → 生成 `updates/latest.json` → 私钥签名 → 上传 Release（Setup exe + latest.json）并回读校验 |

## 六、验证记录

- `npm run typecheck`：vue-tsc + tsc 通过。
- `npm test`：5 个测试文件、61 项测试通过（含终端语法高亮、抓包协议解析/追踪流、更新源验签、版本比较、下载 SHA512 校验等）。
- `npm run release`：成功构建 `dist/EVE-NG Desktop Setup 1.0.0.exe`（NSIS，约 93 MB）与签名后的 `updates/latest.json`。
- 真机界面回归（临时实验，结束后已清理）：拓扑与要素、锁定与接口配色、拖动写回、多标签控制台、应用内抓包、关于与更新中心（含模拟更高版本展示、签名校验与错误状态）。
- 仓库发布：`NarakuEric/EVE-NG-Desktop` 推送源码并创建 `v1.0.0` Release，资产 `EVE-NG.Desktop.Setup.1.0.0.exe` 与 `latest.json` 回读校验通过。

## 七、v1.0.0 后续复核与界面修正

对上表 20 项逐项复查（CSS 变量与原生控件静态扫描、`npm run typecheck`、`npm test` 5 文件 61 项通过），均确认已修复，无遗留阻断项。随后根据用户实机反馈再修正 4 处界面问题：

| 编号 | 问题 | 位置 | 处理 |
| --- | --- | --- | --- |
| P-01 | 实验库默认进入 `/EVE-NG_Lab_Desktop` 且为空，用户期望从根目录开始 | `src/renderer/src/stores/workspace.ts`、`DashboardHome.vue` | `homeFolder` 与 `initWorkspace()` 默认打开 `/`；首页标签改为「默认目录」 |
| P-02 | 关于 / 更新中心在自定义 `#header` 中又放了一个关闭按钮，与 Element Plus 默认 `headerbtn` 重叠成两个「×」 | `AboutDialog.vue`、`UpdateCenterDialog.vue` | 移除自定义关闭按钮，仅保留 Element Plus 单一关闭按钮并留出右侧安全间距 |
| P-03 | 登录页底部「非官方项目 · CC BY-NC-SA 4.0 · 不隶属 EVE-NG 官方」冗余 | `LoginView.vue` | 删除 `.hero-foot` 文案与样式 |
| P-04 | 侧边栏固定深色，未随极简白 / 海盐 / 暖砂等浅色主题变化 | `styles/main.scss`、`AppSidebar.vue` | 为四套主题补齐 `--side-*` 变量，侧栏背景、文字、图标、输入框、选中态与边框全部随主题切换 |

验证：`scripts/smoke-ui-polish.mjs` 只读真机回归通过（单关闭按钮、根目录默认、登录页文案移除、四套主题侧栏配色全部生效）；5 文件 61 项单元测试与双 TypeScript 类型检查通过。

## 八、v1.1.0 复核、界面修正与新功能

| 编号 | 问题 / 需求 | 位置 | 处理 |
| --- | --- | --- | --- |
| P-05 | 底栏控制台贴边深色整条、空终端只剩孤立光标，视觉突兀 | `ConsoleDock.vue`、`stores/consoles.ts` | 改为四边留白悬浮卡片（默认高度 248px）、圆角与柔和阴影；连接未输出可见字符时显示「正在连接…」 |
| P-06 | 抓包弹窗不可移动；底部「改用 EVE 内置抓包（RDP）」不再需要 | `CaptureDialog.vue`、`main/index.ts`、`main/eve-client.ts`、`preload/index.ts`、`shared/types.ts` | 为 `el-dialog` 启用 `draggable`；完整移除 RDP 抓包兜底按钮与 IPC/API/文档 |
| P-07 | 显示过滤 / BPF 占位、确认框、流程说明等文案冗长；协议树层名居中缩进 | 全渲染层文案、`PacketDetailPane.vue` | 逐项精简并删除冗余提示块；`.pdp-layer-head` 增加 `justify-content: flex-start` 使协议树统一左对齐 |
| P-08 | EVE `90001` 英文认证超时信息直接暴露；会话过期需手动重登 | `shared/auth-message.ts`、`main/eve-client.ts`、`stores/session.ts`、`LoginView.vue` | 参考 EVE-NG Lab Exam：仅 90001/401 自动续期并重试一次，412/90014 不自动重登；中文化提示 |
| N-01 | 需要支持 VNC / RDP 内嵌控制台 | `shared/console.ts`、`main/vnc-bridge.ts`、`renderer/src/lib/eve-guacamole-tunnel.ts`、`VncView.vue`、`GuacView.vue` | VNC 本地 WS↔RFB 透传 + noVNC；RDP EVE 7.4 `mode=guac` 票据 + Guacamole；底栏与独立窗口均支持 |
| N-02 | 拓扑线缆显示包去往过程与颜色 | `main/traffic.ts`、`shared/traffic-map.ts`、`stores/traffic.ts`、`topology-kernel/bridge.js` | 旁听 `/traffic-ws` + `/filter`，按入接口判向，叠加带方向流光与移动光点；EVE 线缆颜色原样保留 |
| N-03 | 无线仿真可行性 | `shared/wireless.ts`、`topology-kernel/bridge.js` | 实现只读 AP 三环覆盖与 STA RSSI 徽标；自动关联/链路质量干预会改写实验连线，未默认开启 |
| S-01 | 开源发布不得携带账号密码与实验缓存 | `.gitignore`、`scripts/release.mjs` | 扩展忽略规则；`npm run release` 增加 Git 跟踪文件与打包白名单预检 |

验证：7 个测试文件 68 项单元测试、双 TypeScript 类型检查、`scripts/smoke-v5.mjs`、`scripts/smoke-ui-polish.mjs`、`scripts/smoke-vnc.mjs`（本地 mock RFB 握手）与 `scripts/smoke-update.mjs` 全部通过。

## 九、v1.2.0 复核与功能修复

| 编号 | 问题 / 需求 | 位置 | 处理 |
| --- | --- | --- | --- |
| P-09 | 关于 / 更新中心 / 抓包弹窗底部「关闭」与右上角「×」重复；顶栏与侧栏展开态两个收起按钮重复 | `AboutDialog.vue`、`UpdateCenterDialog.vue`、`CaptureDialog.vue`、`AppTopbar.vue` | 删除底部关闭按钮与展开态顶栏收起按钮 |
| P-10 | 画布图例 Serial/POS 多余；未选节点时右侧常驻检查器占位过大；希望右键节点显示卡片 | `TopologyCanvas.vue`、`LabWorkspace.vue`、`NodeInspector.vue`、`topology-kernel/bridge.js`、`stores/ui.ts` | 删除两项图例与常驻侧栏；内核转发 `node-contextmenu`，右键弹出悬浮检查器卡片 |
| P-11 | 底栏控制台体验多余，希望默认只有独立窗口，抓包与控制台可缩小到右下角胶囊 | `App.vue`、`stores/consoles.ts`、`DockCapsule.vue`、`stores/capsule.ts`、`main/index.ts`、`ConsoleWindow.vue`、`CaptureDialog.vue` | 彻底删除底栏与停靠 IPC；控制台统一独立窗口；新增右下角胶囊收纳抓包与控制台，一键还原 |
| P-12 | 启动配置术语与选项需与 Lab Exam 一致 | `shared/normalize.ts`、`LabWorkspace.vue`、`NodeInspector.vue`、`main/eve-client.ts` | 「预配」统一改为「启动配置」；`'0'` 与 `'1'` 归一为「默认（Default）」，下拉仅显示默认与已有启动配置 |
| P-13 | 控制台鼠标右键需提供复制/粘贴/全部选中；VPCS 等输入乱码 | `ConsoleWindow.vue`、`main/telnet.ts`、`shared/console-input.ts` | 新增终端右键菜单；移植 Lab Exam 的键盘门禁、输出净化、Telnet 协商回应与粘贴换行 normalization |
| P-14 | RDP 连接直接关闭 | `main/console-ws-proxy.ts`、`main/index.ts`、`GuacView.vue` | EVE 自签证书由主进程代理放行（本地 `ws://127.0.0.1` + token），Guacamole 错误指令与重试 |
| P-15 | 抓包无法定位华为 USG6000v（#24）接口；线缆流量方向不显示；无线覆盖环过大 | `agent/eve-capture-agent.py`、`stores/traffic.ts`、`CaptureDialog.vue`、`shared/wireless.ts`、`TopologyCanvas.vue` | agent 1.4.2 修正 tap 节点号十六进制；流量方向叠加抓包实时报文按协议着色与判向；无线半径缩至约 215px 并可选紧凑/标准/开阔 |
| P-16 | 认证超时仍弹回登录页 | `shared/auth-message.ts`、`main/eve-client.ts` | EVE Pro 实测超时/并发登录同为 412/unauthorized/90001，按 Lab Exam 统一自动重登并重试；仅 90014 不重登 |

验证：`npm test` 7 个文件 68 项、双 TypeScript 类型检查、`smoke-v6.mjs`、`smoke-graph-consoles.mjs`（真实 RDP/VNC 桌面与线缆流光）、`smoke-ui-polish.mjs`、`smoke-vnc.mjs`、`smoke-update.mjs` 全部通过；capture-agent 1.4.2 已部署至 10.255.255.5。

## 十、v1.3.0 复核与双屏/线缆流量修复

| 编号 | 问题 / 需求 | 位置 | 处理 |
| --- | --- | --- | --- |
| P-17 | 抓包弹窗无法移动到第二块屏幕，且与独立控制台窗口不能并存 | `main/index.ts`、`CaptureDialog.vue`、`App.vue`、`stores/ui.ts`、`preload/index.ts`、`shared/types.ts` | 新增无边框独立抓包窗口（记住窗口位置、可跨屏移动），与主窗口通过 `workspace:share/sync` 与 `capture:flow` IPC 同步实验状态与实时报文；与主窗口模态/胶囊彻底解耦，可与控制台窗口同时显示操作 |
| P-18 | 独立抓包窗口标题栏出现两个相同「—」按钮、标题易被挤出 | `CaptureDialog.vue` | 胶囊缩小改用 `Bottom` 图标、窗口最小化用 `Minus`、关闭用 `Close`；标题 `flex:1; min-width:0`，移除多余 `padding-right` |
| P-19 | 线缆流量方向覆盖层不可见 | `topology-kernel/bridge.js`、`kernel.css`、`stores/traffic.ts` | jsPlumb 连接器自带 `z-index:1000` 且 path `d` 为连接器局部坐标；覆盖层升至 `1001` 并按连接器 `left/top` 平移；抓包判向按链路学习本端/对端 MAC，支持请求/回复相反方向 |
| P-20 | 无线覆盖三档过小且需选择 | `shared/wireless.ts`、`TopologyCanvas.vue` | 移除 `WirelessScale` 与档位下拉，固定单一半径（外环约 430px） |
| P-21 | 右键节点卡片遮挡节点、点击空白不消失 | `stores/ui.ts`、`TopologyCanvas.vue`、`App.vue`、`topology-kernel/bridge.js` | 卡片改用主窗口绝对坐标（加上 iframe 偏移）并定位到鼠标偏右；画布 `#stage` 空白点击与主窗口非卡片点击均关闭卡片 |
| D-01 | 致谢与借鉴补充并修正原作者表述 | `AboutDialog.vue`、`author.json`、`NOTICE`、`THIRD-PARTY-NOTICES.md`、`LICENSE`、`README.md`、`build/installer.nsh` | 注明 EVE-NG Lab Exam 由本人（Caigou / NarakuEric）开发；补充 wamoyu 助手、eml 论坛、hbugs001 致谢 |

验证：`npm test` 7 文件 68 项、双类型检查、`smoke-v7.mjs`（AR1/AR2 双向 ICMP 流光、抓包独立窗口与控制台共存、胶囊、无线固定半径、节点卡片定位与空白关闭、致谢）、`smoke-graph-consoles.mjs`、`smoke-ui-polish.mjs`、`smoke-vnc.mjs`、`smoke-update.mjs` 全部通过。

补充：capture-agent 升至 1.4.3（已部署至 10.255.255.5，并随源码入库）：WebSocket 断开且无订阅者时自动停止 tcpdump，并加 90 秒无订阅者兜底，避免客户端异常退出累积会话占满 8 路并发上限。

## 十一、v1.3.1 复核与文案/交互修正

| 编号 | 问题 / 需求 | 位置 | 处理 |
| --- | --- | --- | --- |
| P-22 | 抓包独立窗口不能拖动，右上角按钮异常 | `CaptureDialog.vue` | `el-dialog` 使用 `append-to-body` 后不带父组件 scoped 属性，原 scoped CSS 未生效；将 `.capture-standalone` 规则移到全局样式，标题栏 `drag`、按钮 `no-drag` |
| P-23 | 必须手动开「流量」才显示线缆流光；用户不清楚协议配色 | `CaptureDialog.vue`、`stores/traffic.ts`、`main/index.ts`、`App.vue`、`TopologyCanvas.vue` | 开始抓包自动开启并跨窗口同步「流量」开关；主窗口收到抓包报文时亦自动开启；悬停提示说明协议配色与两种数据来源 |
| P-24 | 关于面板与更新中心文案别扭、按钮分散 | `AboutDialog.vue`、`UpdateCenterDialog.vue`、`author.json`、`NOTICE`、`THIRD-PARTY-NOTICES.md`、`README.md` | 关于面板全文重写，去掉绕口与重复表述；更新中心四个操作按钮统一置于底部一行 |

验证：`npm test` 7 文件 68 项、双类型检查、`smoke-v7.mjs`（标题栏 drag/按钮 no-drag、开始抓包自动联动流量、双向流光、胶囊与关闭按钮）、`smoke-update.mjs`、`smoke-ui-polish.mjs` 全部通过。

## 十二、v1.4.0 复核与新增管理能力

| 编号 | 问题 / 需求 | 位置 | 处理 |
| --- | --- | --- | --- |
| N-04 | 在应用内实现 EVE 流量过滤规则 | `main/eve-client.ts`、`main/index.ts`、`preload/index.ts`、`shared/types.ts`、`TrafficFilterDialog.vue`、`LabWorkspace.vue` | 按 EVE Pro OpenAPI 实现 `/filter` 增删改查与 `/filter/activate`，规则激活后无需抓包窗口即可由 `/traffic-ws` 驱动线缆流光 |
| N-05 | 在应用内单独制作并应用启动配置 | `main/eve-client.ts`、`stores/workspace.ts`、`StartupConfigDialog.vue`、`LabWorkspace.vue` | 实现 `/configsets` 增改删、`/configs/{id}` 写入节点启动配置、`/configs/apply` 一键应用（串行回退）；移除「混合」显示 |
| P-25 | 多节点同时抓包；抓包不应只有单窗口 | `main/index.ts`、`CaptureDialog.vue`、`stores/ui.ts`、`stores/capsule.ts`、`DockCapsule.vue` | 抓包窗口改为按节点/会话多个独立 `BrowserWindow`，胶囊按窗口独立收纳与还原 |
| P-26 | 会话掉线后抓包显示账号掉线 | `main/eve-client.ts` | `agentRequest` 遇到 401/412 复用 EVE 自动重登并重试一次 |
| P-27 | 「应用内抓包」「混合」等文案 | `CaptureDialog.vue`、`NodeInspector.vue`、`LabWorkspace.vue`、`AboutDialog.vue`、`TopologyCanvas.vue` | 标题改「抓包 · 节点 · 接口」、按钮改「新建抓包」、启动配置不统一时仅显示「启动配置」 |

验证：`npm test` 7 文件 68 项、双类型检查、`smoke-v8-api.mjs`（临时实验验证过滤规则与配置集接口）、`smoke-v8.mjs`（多抓包窗口/胶囊/对话框/顶号后抓包续期）、`smoke-v7.mjs`、`smoke-update.mjs`、`smoke-ui-polish.mjs`、`smoke-graph-consoles.mjs` 全部通过。

## 十三、v1.4.1 复核与界面细节修正

| 编号 | 问题 / 需求 | 位置 | 处理 |
| --- | --- | --- | --- |
| P-28 | 已配置并激活 EVE 过滤规则却无线缆流光 | `main/traffic.ts`、`main/eve-client.ts`、`main/index.ts`、`preload/index.ts`、`stores/traffic.ts`、`App.vue` | EVE `/traffic-ws` 需 `?lab_id=<uuid>&tenant_id=<tid>` 才推送当前实验命中；补齐参数并在实验 UUID 到达时重连。真机验证 `icmp` 规则命中并渲染 `#ef6529` 流光 |
| P-29 | 「抓包」文案不够贴切 | `CaptureDialog.vue`、`NodeInspector.vue`、`TopologyCanvas.vue`、`main/index.ts`、`AboutDialog.vue`、`TrafficFilterDialog.vue` | 统一改为「报文捕获」/「新建报文捕获」/「开始捕获」/「停止捕获」 |
| P-30 | 窗口最大化后拓扑偏右 | `topology-kernel/bridge.js`、`TopologyCanvas.vue` | 新增 `fit` 消息与 `ResizeObserver`，容器尺寸变化后自动重新居中适配 |
| P-31 | 捕获工具栏换行、接口首次不显示、两个最小化按钮重复 | `CaptureDialog.vue` | 导出 pcap 移至状态栏且工具栏单行；等待实验状态同步后补选接口；合并窗口最小化为「缩小到右下角胶囊」一个按钮 |
| P-32 | 节点卡片过大且「接口」行无意义 | `NodeInspector.vue`、`LabWorkspace.vue`、`stores/ui.ts` | 删除「接口」行，收紧卡片宽度/高度/行距 |

验证：`npm test` 7 文件 68 项、双类型检查、`smoke-v9-filters.mjs`（真实规则命中与着色）、`smoke-v8.mjs`、`smoke-v7.mjs`、`smoke-update.mjs`、`smoke-ui-polish.mjs` 全部通过。
