# iMrocket

<p align="center">
  <img src="docs/images/v2-banner.png" alt="iMrocket — 跨平台桌面代理客户端" width="100%">
</p>

<p align="center">
  <a href="https://github.com/iMENGiCHAO/imRocket/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/iMENGiCHAO/imRocket/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Release" src="https://img.shields.io/badge/release-v2.0.12-1D9BF0">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-13%2B-111111?logo=apple&logoColor=white">
  <img alt="Windows" src="https://img.shields.io/badge/Windows-10%2F11-0078D4?logo=windows&logoColor=white">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-x64-FCC624?logo=linux&logoColor=black">
  <img alt="Core" src="https://img.shields.io/badge/core-mihomo%20%2F%20sing--box-7c5cff">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Personal%20Use%20%C2%B7%20Commercial%20by%20permission-2ea44f"></a>
</p>

**iMrocket** 是一款跨平台桌面代理客户端：macOS 采用 SwiftUI / AppKit 原生常驻壳作为主版本，Windows / Linux 桌面端按同一套信息架构与视觉语言适配，移动端按移动端交互单独设计。内置 **mihomo + sing-box 双内核**、规则分流、系统代理自动接管与退出还原、TUN 增强、固定节点锁 IP 与智能选优、按订阅来源分组的节点列表、免费节点池、流量账本，以及开放的本地 MCP / AI 智能体控制面。

当前对外版本为 **v2.0.12**。仓库只保留通过发布门禁的最新版安装包，历史版本不再分发，逐版变更与实测记录见 [CHANGELOG.md](CHANGELOG.md)。

<p align="center">
  <b><a href="https://github.com/iMENGiCHAO/imRocket/releases/latest">下载最新版本</a></b>
  &nbsp;·&nbsp;
  <a href="docs/USER-GUIDE.md">用户指南</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">更新日志</a>
  &nbsp;·&nbsp;
  <a href="docs/FEATURE-MATRIX.md">功能矩阵</a>
</p>

---

## 下载

| 平台 | 架构 | 安装包 |
| --- | --- | --- |
| **macOS 13+** | Universal（Intel + Apple Silicon） | [iMrocket-2.0.12-universal.dmg](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-universal.dmg) |
| **Windows 10/11** | x64 | [安装包 setup.exe](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-win-x64-setup.exe) · [便携版 zip](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-win-x64.zip) |
| **Linux** | x64 | [AppImage](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-linux-x86_64.AppImage) · [deb](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-linux-amd64.deb) · [tar.gz](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-linux-x64.tar.gz) |

安装提示：

- **macOS**：打开 DMG 将 `iMrocket.app` 拖入「应用程序」。本包为开源 ad-hoc 签名，首次启动若被 Gatekeeper 拦截，请在「系统设置 → 隐私与安全性」点击「仍要打开」。
- **Windows**：运行 `setup.exe` 安装，或解压 `zip` 后直接运行 `iMrocket.exe`。当前构建未购买商业代码签名，SmartScreen 提示时选择「仍要运行」。
- **Linux**：`AppImage` 执行 `chmod +x` 后直接运行；deb 可用 `sudo apt install ./iMrocket-*.deb` 安装；tar.gz 解压后运行 `iMrocket`。
- **移动端**：Android / HarmonyOS 暂未发布原生客户端。

## 界面预览

<p align="center">
  <img src="docs/images/v2-home-wide.png" width="780" alt="iMrocket 2.0.12 宽屏首页：已连接 TUN 增强、实时速率曲线、出口 IP 与节点服务列表">
  <br><sub><b>宽屏首页</b> — 已连接 · TUN 增强，实时上下行速率与曲线、出口 IP、当前节点与服务列表；左侧栏在首页 / 节点 / 连接 / 订阅 / 设置之间切换</sub>
</p>

<p align="center">
  <img src="docs/images/v2-home-compact.png" width="300" alt="iMrocket 2.0.12 紧凑窗口首页">
  <br><sub><b>紧凑窗口</b> — 480×719 手机比例布局，底部胶囊导航；连接状态、当前节点、出口 IP 与 TUN 状态一屏可见</sub>
</p>

<p align="center">
  <img src="docs/images/v2-settings-wide.png" width="760" alt="iMrocket 2.0.12 设置页：TUN 网络栈、内核切换、智能选优、外观与启动">
  <br><sub><b>设置</b> — 系统代理与 TUN 增强、MIPS / gVisor / 系统网络栈、mihomo / sing-box 切换、组内与跨组智能选优、外观与启动项</sub>
</p>

> 以上截图取自 macOS 原生版 v2.0.12 真机运行界面。Windows / Linux 桌面端沿用相同的侧栏结构、卡片层级与配色 token，并按各自平台能力显示 TUN / 系统代理开关。

## 核心特性

### 桌面体验与网络

- **启动即用，退出还原**：启动自动连接并按规则分流；临时接管系统代理前先快照原设置（macOS 各网络服务 / Windows 注册表 / Linux GNOME gsettings），退出、关闭窗口、崩溃或强杀后自动恢复，不把系统留在失效代理上。
- **双内核可选**：默认 mihomo，可切换 sing-box；事务式切换失败自动回滚，旧内核端口彻底让出。
- **原生效率**：macOS 原生「连接」页、⌘K 命令面板、全局快捷键；Windows / Linux 桌面端提供完整主窗口与高级工具箱。
- **TUN 与断网保护**：macOS 支持持久化特权助手（一次授权免密启停）+ pf 断网保护 + 系统代理漂移自愈；Windows 通过系统管理员授权（UAC）+ `wintun.dll` 接入 TUN，Linux 当前使用系统代理模式。
- **应用与内核自动更新**：启动后自动巡检并在主窗口提示新版本；macOS 应用内下载 DMG 校验替换，Windows 下载 zip 由辅助脚本覆盖安装并重启，Linux AppImage 原位替换重启；内核更新安装到用户目录，免管理员授权，失败自动回滚。

### 节点、订阅与稳定出口

- **固定节点 / 智能优选**：手动选定节点后会固定当前出口 IP，不再自动跳转；解除固定后恢复自动选优。
- **组内 / 跨组选优**：可单独启用组内选优，也可交叉启用跨组选优（相当于把各组节点合并后统一挑选更快节点），两种模式可同时运行。
- **智能节点优选**：结合实时延迟与历史质量分（成功率、延迟 EWMA、时间衰减）选路，带滞回与双次确认，避免节点抖动时来回切换。
- **免费节点池**：公开免费源聚合（去重 → 代理优先抓取 → 真内核测活 → 写入内置订阅），支持自动 / 手动采集、自定义采集源管理。
- **订阅格式兼容**：自动识别 Clash / mihomo YAML、sing-box、V2Ray / Xray JSON、Surge、Quantumult X、Loon、SSD、多层 base64 与裸 URI；抓取遇 UA 拦截或 HTML 自动切换 UA 重试，失败保留旧节点。
- **单节点详情与编辑**：可改名称、服务器、端口、凭据、TLS / SNI / UDP 并热重载；TLS 用 IP 且无 SNI 时给出告警并支持从节点名补全 SNI。

### 规则与专业工具

- **自定义规则**：规则热载、快速添加站点分流、规则集缓存与规则体检（按真实命中给出可删 / 顺序可疑 / 可合并建议，一键清理可回滚）。
- **工具箱**：Surge 风格脚本 / 模块、URL / Header / Body Rewrite、Map Local、MITM Inspector（HAR 导出 / cURL 复制 / 原字节重放）、DNS 进阶（fake-ip / DoH）、策略组、Hosts、场景、配置快照与写操作审计。
- **流量账本**：每条已结束连接按天 JSONL 记账（域名 / 规则 / 订阅 / 节点 / 进程 / 上下行），支持聚合下钻与 CSV / JSON 导出。
- **备份与同步**：本地明文 / 口令加密备份，支持连接用户自己的 WebDAV 上传密文并恢复，不经过任何自有云端；强制至少 6 位备份口令。

### 自动化与开放能力

- **本地 MCP Server**：**19 工具 / 2 资源 / 5 提示词**，包含 `imrocket_flow_query`、`imrocket_rule_attribution`、`imrocket_audit_log`，直接读取本机账本与控制器。
- **CLI / URL Scheme**：`imrocket` CLI 与 `imrocket://` 深度链接，支持连接 / 断开 / 切换节点 / 更新订阅等动作。
- **AI 安全护栏**：MCP 工具标注只读 / 破坏性；高风险操作（断开连接、切换 rule / global / direct）需用户确认并携带 `confirm: true`。
- **一键健康自愈**：体检 → 修复 → 反馈；局域网 iPhone 伴侣 RemoteLink（HTTPS + 证书指纹固定）。

## 平台能力对照

| 能力 | macOS | Windows | Linux |
| --- | :---: | :---: | :---: |
| 主窗口与高级工具箱 | 原生 SwiftUI 常驻壳 | Electron 桌面端 | Electron 桌面端 |
| 系统代理接管与退出还原 | ✅ | ✅ 注册表 / WinINET | ✅ GNOME gsettings |
| 规则分流 / 双内核 / 订阅 / 免费节点池 | ✅ | ✅ | ✅ |
| 智能节点优选与固定节点 | ✅ | ✅ | ✅ |
| 应用内自动更新 | ✅ DMG | ✅ zip | ✅ AppImage |
| 内核独立更新与回滚 | ✅ | ✅ | ✅ |
| TUN 模式与 pf 断网保护 | ✅ | Windows TUN 已接入（待真机复核）；pf 断网保护仅 macOS | — |

## 性能实测

同机同口径（Intel x86_64 / macOS，隔离环境，3 次取中位数；完整报告见 [docs/benchmarks/EXTREME-REFACTOR-REPORT.md](docs/benchmarks/EXTREME-REFACTOR-REPORT.md)）：

| 指标 | 重构前 | 重构后 | 变化 |
| --- | --- | --- | --- |
| 冷启动到控制面 `/ping` 响应 | 2924.2 ms | **171.4 ms** | **-94.1%** |
| worker 重复配置重建 | 2826.1 ms | **652.7 ms** | **-76.9%** |
| 纯后台 `--menubar` 原生壳 RSS | 56.5 MB | **35.5 MB** | **-37.2%** |
| 真实 1465 节点后台常驻总 RSS | 147.3 MB | **118.8 MB** | **-19.3%** |

> 数据诚信：未达标项如实标注；所有数字来自本机实测脚本，可复跑。

## 从源码构建

```bash
# 环境：Node.js 20+；macOS 需 Command Line Tools（Swift 编译器）
git clone https://github.com/iMENGiCHAO/imRocket.git
cd imRocket
npm ci

# 类型检查、Lint 与测试门禁
npm run typecheck
npm run lint
bash tests/run-all.sh

# macOS Universal DMG
npm run dist:universal

# Windows x64（在 Windows 上）
node scripts/prepare-platform-bins.cjs --target win-x64
npm run build
npx electron-builder --win --x64 --config electron-builder.win.yml --publish never

# Linux x64（在 Linux 上）
node scripts/prepare-platform-bins.cjs --target linux-x64
npm run build
npx electron-builder --linux --x64 --config electron-builder.linux.yml --publish never
```

## 架构概览

| 层 | 位置 | 职责 |
|---|---|---|
| 原生常驻壳（macOS） | `native/shell/*.swift` | 主窗口 UI、菜单栏、内核生命周期、TUN / 代理守护、RemoteLink 服务 |
| Electron 桌面端 | `src/main/` + `src/renderer/` | Windows / Linux 主界面、跨平台系统代理、更新安装、高级工具箱 |
| 一次性 worker | `src/worker/index.ts` | 订阅导入 / 刷新、免费节点池采集、配置预校验与写盘（跑完即退） |
| 特权助手（macOS） | `native/helperd.c` + `src/main/persistent-helper.ts` | root 守护 TUN 内核与 pf 断网保护（uid 校验 + 固定命令白名单） |
| iOS 伴侣 | `ios/iMrocketLink/` | iPhone 局域网控制伴侣（HTTPS + 证书指纹固定） |

## 安全与隐私

- 代理密钥、节点配置与控制器密钥仅存储在本机用户目录（文件权限 0600）。
- 免费节点池中的节点来自公开互联网共享，稳定性与隐私无法保证，**请勿用于登录账号、支付或处理敏感信息**。
- 本项目为独立开发的开源客户端，与任何第三方代理客户端官方均无关联。

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [用户指南](docs/USER-GUIDE.md) | 界面地图、订阅与节点、分流规则、TUN、DNS / MITM / 脚本、数据与日志、URL Scheme、设置项、常见问题 |
| [功能矩阵](docs/FEATURE-MATRIX.md) | 内核与网络、分流规则、专业工具、桌面体验、自动化、已知边界与路线图、验证门禁 |
| [架构概览](docs/ARCHITECTURE.md) | 原生常驻壳、一次性 worker、Electron 工具箱、特权助手、iOS 伴侣的分工与数据流 |
| [路由规则说明](docs/ROUTING-RULES.md) | 规则优先级、`MATCH` 唯一性、去重与常见问题 |
| [性能实测](docs/PERFORMANCE.md) | 同机同口径基准、冷启动 / RSS / 配置重建数据与测量方法 |
| [TUN 验收](docs/TUN-ACCEPTANCE.md) | 特权助手、断网保护、系统代理漂移自愈的验收项 |
| [更新日志](CHANGELOG.md) | 按版本记录新增、变更、修复与验证证据 |

## 参与贡献

- 欢迎 Issue / PR：bug、体验建议、协议映射、文档改进都欢迎。
- 提交前请跑 `npm run typecheck`、`npm run lint` 与 `bash tests/run-all.sh`；新增功能请附测试。
- 感谢所有开源上游：mihomo、sing-box、Electron、Vue、SwiftUI 等（详见 `THIRD-PARTY-NOTICES.md`）。

## 作者与许可

- 作者：**梦哥（iMENGiCHAO）** · [GitHub](https://github.com/iMENGiCHAO) · 邮箱：[zchaom@gmail.com](mailto:zchaom@gmail.com)
- 许可：[iMrocket Personal Use License 1.0](LICENSE) — 个人学习、研究与非商业使用免费；任何商业用途需联系作者获得书面授权（zchaom@gmail.com）。第三方组件（mihomo / sing-box 等）仍按各自许可证分发，详见 `THIRD-PARTY-NOTICES.md`。