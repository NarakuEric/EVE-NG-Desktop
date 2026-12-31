# 安全策略（SECURITY）

## 支持的版本

| 版本 | 是否接收安全修复 |
| --- | --- |
| 1.0.x | 是 |
| < 1.0.0 | 否（请升级到最新 Release） |

## 报告安全问题

请优先通过 GitHub 仓库的 **Security → Report a vulnerability**（私密漏洞报告）提交，或发送邮件给维护者（GitHub: [@NarakuEric](https://github.com/NarakuEric)）。请勿在公开 Issue 中披露可利用细节、账号密码或真实实验环境信息。

报告时请尽量说明：受影响版本与构建号、复现步骤、影响范围、相关日志或截图（请先脱敏服务器地址、账号、密码、Cookie 与拓扑信息）。

## 更新与安装包真实性

- 安装包只在本仓库 Releases 页面发布：`https://github.com/NarakuEric/EVE-NG-Desktop/releases`。
- 更新源在编译期固化为主仓库 `NarakuEric/EVE-NG-Desktop`；运行时若通过环境变量覆盖更新源（仅用于开发与测试），生产安装版不依赖用户数据目录中的可变配置。
- 更新清单 `latest.json` 使用 Ed25519 私钥签名，公钥 `signing/public-key.json` 随源码分发并内置于应用；签名验证不通过时不会自动安装，只允许前往官方 Release 页面手动下载。
- 自动下载的 exe 还会校验 SHA512 与文件大小；本地选择的安装包必须与已验签清单的 SHA512 一致才会启动安装。
- 安装包启动 NSIS 静默升级前会确认下载文件位于临时目录且校验通过；升级后保留 `%APPDATA%\eve-ng-desktop` 下的本地配置与逻辑拓扑缓存。

## 本地数据与凭据

- 密码仅在用户勾选「记住密码」且系统安全存储可用时，通过 Electron `safeStorage` 加密后写入 `%APPDATA%\eve-ng-desktop\profile.json`；不会上传到任何第三方服务。
- EVE-NG 登录 Cookie 仅保存在主进程内存中，退出登录即清理；应用不保存 EVE 设备密码或实验内配置。
- `capture-agent` 需由管理员手动部署到 EVE-NG 主机（`agent/install.sh`），仅监听 `127.0.0.1:8898`，通过 Apache 同源反代并复用 EVE 登录 Cookie 鉴权；不向公网暴露端口。
- 逻辑拓扑图片与本地设置只保存在本机；清理应用数据目录会丢失这些本地数据，请自行备份。

## 权限与网络行为

- 渲染进程启用 `contextIsolation`、关闭 `nodeIntegration`，并配置内容安全策略（CSP）；主窗口与独立控制台窗口阻止跨源导航，外链仅允许打开官方 GitHub / 许可页面。
- 与 EVE-NG 服务器通信走用户填写的 HTTP/HTTPS API，允许自签证书；与 GitHub 更新源通信走 Chromium 网络栈（遵循系统代理），仅使用 HTTPS。
- 应用不包含遥测、统计或广告 SDK，也不会主动上传使用数据。

## 依赖与许可

- 项目采用 CC BY-NC-SA 4.0（禁止商用）；第三方组件及借鉴来源见 `THIRD-PARTY-NOTICES.md` 与 `NOTICE`。
- 若发现依赖组件（Electron、Vue、Element Plus、xterm、jsPlumb 等）存在安全公告，请同时参考上游公告并等待本项目发布修复版本。
