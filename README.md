# iMrocket

<p align="center">
  <img src="docs/images/v2-banner.png" alt="iMrocket — 跨平台桌面代理客户端" width="100%">
</p>

<p align="center">
  <a href="https://github.com/iMENGiCHAO/imRocket/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/iMENGiCHAO/imRocket/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Release" src="https://img.shields.io/badge/release-v2.0.12-1D9BF0">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-13%2B-111111?logo=apple&logoColor=white">
  <img alt="Core" src="https://img.shields.io/badge/core-mihomo%20%2F%20sing--box-7c5cff">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Personal%20Use%20%C2%B7%20Commercial%20by%20permission-2ea44f"></a>
</p>

**iMrocket** 是一款跨平台代理客户端：macOS 采用 SwiftUI / AppKit 原生常驻壳作为当前发布主版本；Windows / Linux 桌面端沿用同一套信息架构与视觉语言并提供安装包；Android / HarmonyOS 提供局域网伴侣「iMrocket Link」（共用移动端 H5 界面，HTTPS + 证书指纹固定）。内置 **mihomo + sing-box 双内核**、规则分流、系统代理自动接管与退出还原、TUN 增强、原生代理 / 直连网络测速、固定节点锁 IP 与智能选优、按订阅来源分组的节点列表、订阅与单节点分享链接直接导入、流量账本，以及开放的本地 MCP / AI 智能体控制面。

当前稳定版为 **v2.0.12（冻结基线）**，不自动升级小版本，旧版本与有问题的安装包已清理，说明见 [docs/STABLE-BASELINE.md](docs/STABLE-BASELINE.md)。逐版变更与实测记录见 [CHANGELOG.md](CHANGELOG.md)。

<p align="center">
  <b><a href="https://github.com/iMENGiCHAO/imRocket/releases/latest">下载最新版本</a></b>
  &nbsp;·&nbsp;
  <a href="docs/USER-GUIDE.md">用户指南</a>
  &nbsp;·&nbsp;
  <a href="docs/SCREENSHOTS.md">界面截图</a>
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
| **Windows 10/11** | x64 | [iMrocket-2.0.12-win-x64-setup.exe](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-win-x64-setup.exe) · [zip](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-win-x64.zip) |
| **Linux** | x64 | [AppImage](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-linux-x86_64.AppImage) · [deb](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-linux-amd64.deb) · [tar.gz](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocket-2.0.12-linux-x64.tar.gz) |
| **Android** | 全架构 | [iMrocketLink-1.4.1-android.apk](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocketLink-1.4.1-android.apk)（iMrocket Link 局域网伴侣，minSdk 26） |
| **HarmonyOS** | 手机 / 平板 | [iMrocketLink-1.4.1-harmonyos-unsigned.hap](https://github.com/iMENGiCHAO/imRocket/releases/latest/download/iMrocketLink-1.4.1-harmonyos-unsigned.hap)（未签名调试包，需自备华为签名后安装） |

安装提示：

- **macOS**：打开 DMG 将 `iMrocket.app` 拖入「应用程序」。本包为开源 ad-hoc 签名，首次启动若被 Gatekeeper 拦截，请在「系统设置 → 隐私与安全性」点击「仍要打开」。
- **Windows / Linux**：桌面端由 GitHub Actions 在原生 runner 上构建并执行 `--smoke-test` / xvfb 启动检查；旧版安装包已清理，当前 Release 仅保留本版本资产。
- **移动端**：Android APK 为已签名安装包（`apksigner` v3 校验通过）；HarmonyOS HAP 为未签名调试产物，需在 DevEco Studio 配置华为开发者签名后安装。移动端当前是局域网伴侣，不提供设备级 VPN。

## 界面预览

<p align="center">
  <img src="docs/images/v2-home-wide.png" width="780" alt="iMrocket 2.0.12 宽屏首页：已连接状态、实时速率曲线、当前运行分组卡、网络测速、智能选优与健康自愈">
  <br><sub><b>宽屏首页</b> — 已连接状态、实时上下行速率、当前节点与实测延迟、网络测速卡（延迟 / 抖动 / 下载 / 上传 + 代理 / 直连双入口与本地记录）、智能选优 / 健康自愈双卡；当前节点、路由模式、订阅节点与本地端口收在一张 Apple 设置风格的原生分组卡片中，左侧栏在首页 / 节点 / 连接 / 订阅 / 设置之间切换</sub>
</p>

<table>
<tr>
<td width="50%" align="center">
  <img src="docs/images/v2-nodes-wide.png" alt="iMrocket 2.0.12 宽屏节点页：跨全部订阅汇总当前实测有效有网速的节点，按延迟排序，提供全部测速">
  <br><sub><b>节点页</b> — 跨全部订阅扁平汇总当前实测有效、有网速的节点（延迟 &gt; 0，按延迟升序），支持搜索、单测 / 全部测速（可停止并显示进度）、切换、锁定与节点详情编辑</sub>
</td>
<td width="50%" align="center">
  <img src="docs/images/v2-subs-wide.png" alt="iMrocket 2.0.12 宽屏订阅页：全部测速、每条订阅测速、订阅列表与展开明细入口">
  <br><sub><b>订阅页</b> — 头部汇总订阅数与节点总数并提供「全部测速」；每条订阅卡片显示节点数量、单组「测速」与「展开 / 收起」入口，展开后完整节点明细、单节点测速与编辑都在面板中；测速结果按当前延迟回写到节点页</sub>
</td>
</tr>
</table>

<p align="center">
  <img src="docs/images/v2-home-compact.png" width="250" alt="iMrocket 2.0.12 紧凑首页">
  &nbsp;&nbsp;&nbsp;
  <img src="docs/images/v2-settings-compact.png" width="250" alt="iMrocket 2.0.12 紧凑设置页">
  <br><sub><b>紧凑窗口</b> — 手机比例布局与底部胶囊导航；首页当前节点、实测延迟与设置项在窄窗口下保持完整可读、一屏可达</sub>
</p>

<p align="center">
  <img src="docs/images/v2-settings-wide.png" width="780" alt="iMrocket 2.0.12 宽屏设置页：系统代理、TUN 网络栈、内核切换、智能选优、外观与启动">
  <br><sub><b>设置</b> — 系统代理与 TUN 增强、混合 / MIPS / gVisor / 系统网络栈、mihomo / sing-box 切换、组内与跨组智能选优、外观与启动项</sub>
</p>

> 以上截图取自 macOS 原生版 v2.0.12 已安装应用的真机实时界面（已连接状态）。完整 14 张宽屏 / 紧凑 / 深色截图与状态栏「网速前 5」弹层见 [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md)。Windows / Linux 源码沿用相同的侧栏结构、卡片层级与配色 token，并按各自平台能力显示 TUN / 系统代理开关；安装包由 GitHub Actions 在目标 runner 构建并上传 Release。

---

## 核心特性

### 桌面体验与网络

- **启动即用，退出还原**：启动自动连接并按规则分流；临时接管系统代理前先快照原设置（macOS 各网络服务 / Windows 注册表 / Linux GNOME gsettings），退出、关闭窗口、崩溃或强杀后自动恢复，不把系统留在失效代理上。
- **双内核可选**：默认 mihomo，可切换 sing-box；事务式切换失败自动回滚，旧内核端口彻底让出。
- **原生效率**：macOS 原生「连接」页、⌘K 命令面板、全局快捷键；Windows / Linux 桌面端提供完整主窗口与高级工具箱。
- **网络测速**：macOS 首页原生分组卡一键实测当前线路带宽——「代理测速」经本机混合端口 CONNECT 隧道，「直连测速」绕过系统代理做裸网对照；同时给出延迟、抖动、下载 / 上传 Mbps、边缘节点与耗时（结果内保留出口 IP）。主测速端点被 Cloudflare 403 人机校验拦截时自动切换备用线路（CacheFly 静态文件 + httpbin 上传，界面标注「备用线路」）；结果与最近 30 条历史保存在本地 `speed-history.json`，首页展示最近 3 条并可清空，控制接口提供 `/speedtest?via=proxy|direct`。
- **TUN 与断网保护**：macOS 支持持久化特权助手（一次授权免密启停）+ pf 断网保护 + 系统代理漂移自愈；关闭 TUN 自动恢复进入 TUN 前的系统代理选择，守护在控制器瞬时超时时不误撤系统代理。Windows / Linux 代码保留，安装包待目标平台真机验收。
- **应用与内核自动更新**：启动后自动巡检并在主窗口提示新版本；macOS 应用内下载 DMG 校验替换，Windows 下载 zip 由辅助脚本覆盖安装并重启，Linux AppImage 原位替换重启；内核更新安装到用户目录，免管理员授权，失败自动回滚。

### 节点、订阅与稳定出口

- **固定节点 / 智能优选**：手动选定节点后会固定当前出口 IP，不再自动跳转；首页当前节点后显示「已锁定」状态，只有用户显式解除后才恢复自动选优，进入设置页或重建配置不会误解锁。
- **组内 / 跨组选优**：可单独启用组内选优，也可交叉启用跨组选优（相当于把各组节点合并后统一挑选更快节点），两种模式可同时运行。
- **智能节点优选**：结合实时延迟与历史质量分（成功率、延迟 EWMA、时间衰减）选路，带滞回与双次确认，避免节点抖动时来回切换。
- **订阅与单节点直接导入**：在「添加订阅 / 节点」粘贴订阅链接、`vless://` / `vmess://` / `trojan://` / `ss://` / `tailscale://` 等单节点分享链接或 Base64 内容即可直接入库；支持从剪贴板粘贴、读取二维码图片自动填入；不提供公开节点采集或节点池，节点只来自用户主动添加的订阅与分享链接。
- **信息分层**：首页只做连接、运行总览、网络测速与智能工具（连接主卡 + 原生分组式「当前运行」卡 + 网络测速卡 + 智能工具双卡）；节点页跨全部订阅扁平展示当前有网速的节点，并显示「有速度 N / 共 M 个」与「显示全部」切换，可查看未测通或无速度的订阅节点及实时延迟；订阅页提供「全部测速」、每条订阅的「测速」与展开后的单节点测速，并可在展开面板查看完整分组节点明细（延迟、当前标识、切换、编辑）。边栏收起时订阅页工具栏只显示图标，悬停给出完整提示。
- **测速时效性**：测速成功立即写回带时间戳的缓存，失败或超时立刻清掉旧的正延迟；节点页只认新鲜的实测结果，内置 history 旧值不再冒充当前有速度。当前出口每 30 秒实测，变慢会按 60 秒复评切换，彻底无响应会撤下系统代理并切到实测可用节点（TUN 下先尝试切节点，找不到活节点再关闭 TUN 保网络）；手动固定的节点保持锁 IP 语义，失效时先撤代理、恢复后自动接回。
- **订阅格式兼容**：自动识别 Clash / mihomo YAML、sing-box、V2Ray / Xray JSON、Surge、Quantumult X、Loon、SSD、多层 base64 与裸 URI；抓取遇 UA 拦截或 HTML 自动切换 UA 重试，失败保留旧节点。
- **单节点详情与编辑**：可改名称、服务器、端口、凭据、TLS / SNI / UDP、Tailscale 组网字段并热重载；TLS 用 IP 且无 SNI 时给出告警并支持从节点名补全 SNI；详情页可复制分享链接、生成分享二维码。

### 规则与专业工具

- **自定义规则**：规则热载、快速添加站点分流、规则集缓存与规则体检（按真实命中给出可删 / 顺序可疑 / 可合并建议，一键清理可回滚）。
- **工具箱**：Surge 风格脚本 / 模块、URL / Header / Body Rewrite、Map Local、MITM Inspector（HAR 导出 / cURL 复制 / 原字节重放）、DNS 进阶（fake-ip / DoH）、策略组、Hosts、场景、配置快照与写操作审计。
- **流量账本**：每条已结束连接按天 JSONL 记账（域名 / 规则 / 订阅 / 节点 / 进程 / 上下行），支持聚合下钻与 CSV / JSON 导出。
- **备份与同步**：本地明文 / 口令加密备份，支持连接用户自己的 WebDAV 上传密文并恢复，不经过任何自有云端；强制至少 6 位备份口令。

### 自动化与开放能力

- **本地 MCP Server**：**17 工具 / 2 资源 / 4 提示词**，支持读取/配置智能选优策略（`imrocket_policy`）、导入订阅或节点来源（`imrocket_import_source`），以及 `imrocket_flow_query`、`imrocket_rule_attribution`、`imrocket_audit_log` 直读本机账本与控制器；不内置抓取或免费节点池。
- **CLI / URL Scheme**：`imrocket` CLI 与 `imrocket://` 深度链接，支持连接 / 断开 / 切换节点 / 更新订阅等动作。
- **AI 安全护栏**：MCP 工具标注只读 / 破坏性；高风险操作（断开连接、切换 rule / global / direct）需用户确认并携带 `confirm: true`。
- **一键健康自愈**：体检 → 修复 → 反馈；局域网 iPhone 伴侣 RemoteLink（HTTPS + 证书指纹固定）。

## 平台能力对照

| 能力 | macOS | Windows | Linux |
| --- | :---: | :---: | :---: |
| 主窗口与高级工具箱 | 原生 SwiftUI 常驻壳 | Electron 桌面端 | Electron 桌面端 |
| 系统代理接管与退出还原 | ✅ | ✅ 注册表 / WinINET | ✅ GNOME gsettings |
| 规则分流 / 双内核 / 订阅 / 单节点导入 | ✅ | ✅ | ✅ |
| 智能节点优选与固定节点 | ✅ | ✅ | ✅ |
| 代理 / 直连带宽测速 | ✅ 首页原生 | ✅ 工具箱 | ✅ 工具箱 |
| 应用内自动更新 | ✅ DMG | ✅ zip | ✅ AppImage |
| 内核独立更新与回滚 | ✅ | ✅ | ✅ |
| TUN 模式与断网保护 | ✅ macOS 真机验收（pf） | ✅ 已接入 TUN，待 Windows 真机人工复核 | 暂未开放 TUN，使用系统代理 |

## 性能实测（v2.0.12 稳定版）

2026-12-31 在本机（Intel x86_64 / macOS，4 逻辑核）实测，完整数据与复跑方法见 [docs/PERFORMANCE.md](docs/PERFORMANCE.md)：

| 指标 | 实测值 | 说明 |
| --- | ---: | --- |
| 原生壳空闲 CPU（10 秒） | 0.26 s（约 2.6% 单核） | 宿主 load average 约 200 时采样 |
| 原生壳 RSS | 约 118 MB | 未开 TUN 空闲态 |
| mihomo 内核空闲 CPU（10 秒） | 0.10 s（约 1.0% 单核） | 同上 |
| mihomo 内核 RSS | 约 96 MB | 同上 |
| 节点页有效节点 | 跨全部订阅实时汇总 | 仅展示实测延迟 > 0 的节点，按延迟升序，每 2 分钟复测刷新 |

> 数据诚信：只写真实采样；72 小时长稳尚未跑满，见 [docs/SOAK-72H-STATUS.md](docs/SOAK-72H-STATUS.md)。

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
| 原生常驻壳（macOS） | `native/shell/*.swift` | 主窗口 UI、菜单栏、内核生命周期、TUN / 代理守护、RemoteLink 服务；应用内统一使用蓝底白火箭品牌 LOGO，旧版红色小飞机已移除 |
| Electron 桌面端 | `src/main/` + `src/renderer/` | Windows / Linux 主界面、跨平台系统代理、更新安装、高级工具箱 |
| 一次性 worker | `src/worker/index.ts` | 订阅导入 / 刷新、配置预校验与写盘（跑完即退） |
| 特权助手（macOS） | `native/helperd.c` + `src/main/persistent-helper.ts` | root 守护 TUN 内核与 pf 断网保护（uid 校验 + 固定命令白名单） |
| 移动端伴侣 | `ios/iMrocketLink/`、`android/`、`harmonyos/`、`mobile/shared/www/` | iOS / Android / HarmonyOS 局域网控制伴侣（HTTPS + 证书指纹固定，共用移动端 H5 界面） |

## 安全与隐私

- 代理密钥、节点配置与控制器密钥仅存储在本机用户目录（文件权限 0600）。
- 不内置公开节点池或采集源：节点仅来自用户主动添加的订阅或单节点分享链接，应用不会自动抓取或注入未经验证的公开节点。
- 本项目为独立开发的开源客户端，与任何第三方代理客户端官方均无关联。

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [稳定版冻结基线](docs/STABLE-BASELINE.md) | v2.0.12 冻结规则、实机验收记录、清理记录与后续维护规则 |
| [用户指南](docs/USER-GUIDE.md) | 界面地图、订阅与节点、分流规则、TUN、DNS / MITM / 脚本、数据与日志、URL Scheme、设置项、常见问题 |
| [功能矩阵](docs/FEATURE-MATRIX.md) | 内核与网络、分流规则、专业工具、桌面体验、自动化、已知边界与路线图、验证门禁 |
| [架构概览](docs/ARCHITECTURE.md) | 原生常驻壳、一次性 worker、Electron 工具箱、特权助手、iOS 伴侣的分工与数据流 |
| [路由规则说明](docs/ROUTING-RULES.md) | 规则优先级、`MATCH` 唯一性、去重与常见问题 |
| [性能实测](docs/PERFORMANCE.md) | v2.0.12 空闲 CPU / RSS、TUN 开关耗时与复跑方法 |
| [工程审计记录](docs/ENGINEERING-AUDIT-2027-01-02.md) | 本轮节点数据联动、状态栏前五、MCP 策略/导入、全仓冗余与过时信息审计、平台边界 |
| [TUN 验收](docs/TUN-ACCEPTANCE.md) | v2.0.12 TUN 开关、系统代理恢复与固定节点锁定验收 |
| [版本管理](docs/VERSIONING.md) | v2.0.12 冻结规则与经批准后的发版流程 |
| [更新日志](CHANGELOG.md) | 按版本记录新增、变更、修复与验证证据 |

## 参与贡献

- 欢迎 Issue / PR：bug、体验建议、协议映射、文档改进都欢迎。
- 提交前请跑 `npm run typecheck`、`npm run lint` 与 `bash tests/run-all.sh`；新增功能请附测试。
- 感谢所有开源上游：mihomo、sing-box、Electron、Vue、SwiftUI 等（详见 `THIRD-PARTY-NOTICES.md`）。

## 作者与许可

- 作者：**梦哥（iMENGiCHAO）** · [GitHub](https://github.com/iMENGiCHAO) · 邮箱：[zchaom@gmail.com](mailto:zchaom@gmail.com)
- 许可：[iMrocket Personal Use License 1.0](LICENSE) — 个人学习、研究与非商业使用免费；任何商业用途需联系作者获得书面授权（zchaom@gmail.com）。第三方组件（mihomo / sing-box 等）仍按各自许可证分发，详见 `THIRD-PARTY-NOTICES.md`。