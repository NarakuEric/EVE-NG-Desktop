# 第三方组件与借鉴来源说明

本文件记录 EVE-NG Desktop 中受第三方许可或借鉴自第三方项目的部分。
如无特别说明，这些内容不适用本项目的 CC BY-NC-SA 4.0 以外的许可。

## 1. EVE-NG Lab Exam（同一作者的项目，参考与部分改编）

- 权利人 / 作者：Caigou / NarakuEric（与 EVE-NG Desktop 同一维护者）
- 许可：CC BY-NC-SA 4.0
- 来源：https://github.com/NarakuEric/EVE-NG-Lab-Exam · https://www.emulatedlab.com/forum.php
- 本项目中的体现与改动说明：
  - `src/main/eve-client.ts`：参照其 `EveClient` 的主进程 CookieJar 手动管理模式、
    自签证书仅对 EVE 请求放行、路径逐段 URL 编码、JSend 失败分类思路重写，
    并新增「会话失效不静默重登」（避免顶掉用户浏览器会话）与 `proxy: false`
    直连局域网服务器。
  - 节点操作：全量启停接口在 EVE-NG Pro 7.4 上已失效、`stop` 需带
    `/stopmode=3`、按节点逐台并发调用等结论来自其实现与实测记录；`export`
    改为 EVE Web 前端实际使用的 `PUT /nodes/{id}/export`。
  - `src/main/telnet.ts`：IAC 协商/子协商字节剥离思路来自其 Telnet 代理，
    重写为 Electron 主进程 ↔ 渲染进程 IPC 版本，并去掉了对裸串口转发不适用
    的协商回包。
  - 更新中心（`src/main/update-source.ts`、`src/main/update-download.ts`、
    `src/main/updater.ts`、`scripts/sign-manifest.mjs`、`scripts/release.mjs`、
    `scripts/publish-github.mjs`）参考并改编自 EVE-NG Lab Exam 的 GitHub
    Releases 更新源、Ed25519 清单验签、SHA512 校验下载与 NSIS 静默升级实现，
    按 CC BY-NC-SA 4.0 许可保留原作者署名与许可声明；签名密钥与本项目仓库
    绑定。
  - 界面、状态管理、UNL 合成器（`src/shared/unl.ts`）、控制台标签坞、拓扑
    画布适配层、关于/更新中心 Vue 组件与构建脚本均为本项目重新实现
    （Vue 3 + Element Plus + SCSS），未复用其 React 组件与业务代码。

## 2. UNL-topology 工作台（随包内置的内核文件）

- 作者：hbugs001（Emulatedlab 论坛 / eml 论坛、EVE-NG Pro 中国区代理）
- 来源：hbugs001 开发、用户提供的 `UNL-topology.zip`，其 `dist/` 目录被复制到
  `src/renderer/public/topology-kernel/`：
  - 原始文件：`app.js`、`objects.js`、`link-options.js`、`icons.js`、`layout.js`、
    `anchors.js`、`layers.js`、`links.js`、`style.css`、`icons/`（372 个图标）、
    `fonts/Roboto-Latin.woff2`、`vendor/jsplumb.js`。
  - 本项目新增：`kernel.html`（隐藏内核自带界面、只保留画布）、
    `kernel.css`（画布适配、状态徽标、选中高亮）、`bridge.js`（postMessage 桥）。
  - 未修改 `app.js` 等内核脚本的解析与渲染逻辑。
- 该 zip 自带的 `vendor/SOURCE.txt` 说明：`vendor/jsplumb.js` 取自
  `https://192.168.135.132/assets/jsplumb.browser-ui.es-CNieudsn.js`
  （SHA-256 `9613DCE5B679B23670D1DE995CB0A8FBDC724C3F82AE214255B0DDC0B4D59637`），
  是 EVE-NG 服务器静态资源的原样打包，上游版本号与许可声明未随附。
- 该 zip 的 README 未声明独立许可；本项目仅按其原始用途「在本地渲染 UNL
  拓扑」使用。若需对外分发或商用，请自行核实 jsPlumb、Roboto 字体与 EVE-NG
  图标资源的许可条款。

## 3. EVE-NG Pro助手（eve-ng-assistant v2.3.62.13-beta，仅作参考）

- 开发者：wamoyu
- 来源：用户提供的 Chrome MV3 扩展压缩包；仓库
  https://git.wamoyu.com/admin/eve-ng-assistant
- 使用方式：仅用于功能调研与未公开端点梳理（如 `PUT /labs/<lab>/nodes` 批量
  位置、`textobjects` / `lineobjects`、无线信号与抓包交互设计等），
  **未复制其任何代码或资源**。
- 该压缩包内未包含 LICENSE 文件；本项目不内置、不分发其内容。

## 3.1 社区与技术支持致谢

- hbugs001：Emulatedlab 论坛（eml 论坛，https://www.emulatedlab.com/forum.php）、
  EVE-NG Pro 中国区代理，也是第 2 节 UNL-topology 工作台的作者；
  在测试环境与 EVE-NG Pro 7.4 接口验证中给予了帮助。
- Caigou / NarakuEric：EVE-NG Lab Exam 作者，与本项目同一维护者；相关实现见第 1 节。

## 4. npm 运行与构建依赖

均通过 `package.json` 声明并在安装时获得各自许可（主要为 MIT / Apache-2.0 /
ISC 等），包括但不限于：

- Electron（MIT）、electron-vite（MIT）、Vite（MIT）、Vue 3（MIT）
- Element Plus 与 @element-plus/icons-vue（MIT）
- Pinia（MIT）、axios（MIT）、tough-cookie（BSD-3-Clause）
- @xterm/xterm 与 @xterm/addon-fit（MIT）
- TypeScript（Apache-2.0）、sass（MIT）、Vitest（MIT）、Playwright Core（Apache-2.0）

## 5. 商标声明

EVE-NG 为 EVE-NG Ltd. 的商标 / 产品名称；本项目为非官方项目，与 EVE-NG
官方无隶属关系，未获其认可或背书。
