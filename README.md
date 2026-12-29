# <img src="docs/images/v2-banner.png" alt="iMrocket" width="100%">

<p>
  <a href="https://github.com/iMENGiCHAO/imRocket/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/iMENGiCHAO/imRocket/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Release" src="https://img.shields.io/badge/release-v2.0.3-1D9BF0">
  <img alt="macOS 13+" src="https://img.shields.io/badge/macOS-13%2B-111111?logo=apple&logoColor=white">
  <img alt="Universal" src="https://img.shields.io/badge/universal-x64%20%7C%20arm64-4c8bf5">
  <img alt="Core" src="https://img.shields.io/badge/core-mihomo%20%2F%20sing--box-7c5cff">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Personal%20Use%20%C2%B7%20Commercial%20by%20permission-2ea44f"></a>
</p>

> **iMrocket** 是面向 macOS 的原生优先代理客户端：融合 X / Instagram 的现代视觉与交互，内置 **mihomo + sing-box 双内核**、原生 SwiftUI 常驻壳、启动自动规则分流与系统代理退出还原、持久化 TUN 断网保护、流量账本与规则体检 2.0、免费节点池，以及开放的本地 MCP / AI 智能体控制面。

**[介绍视频（38 秒）](https://aka.doubaocdn.com/s/aFIp7HG569)** — 用当前版本真实界面与真实应用图标制作的 iMrocket 短片：无侧栏 / 有侧栏两种主窗口形态、启动自动规则分流与系统代理还原、实时流量曲线、实时连接、高级工具箱与流量账本可视化（全部界面为已连接状态实拍）。

<p align="center">
  <a href="https://github.com/iMENGiCHAO/imRocket/releases/latest"><b>⬇ 下载最新版 DMG（Universal · Intel + Apple Silicon）</b></a>
  &nbsp;·&nbsp;
  <a href="docs/USER-GUIDE.md">用户指南</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">更新日志</a>
  &nbsp;·&nbsp;
  <a href="docs/FEATURE-MATRIX.md">功能矩阵</a>
</p>

---

## 目录

- [为什么是 iMrocket](#为什么是-imrocket)
- [界面预览](#界面预览)
- [核心特性](#核心特性)
- [功能一览](#功能一览)
- [性能实测](#性能实测)
- [下载与安装](#下载与安装)
- [从源码构建](#从源码构建)
- [架构概览](#架构概览)
- [安全与隐私](#安全与隐私)
- [文档导航](#文档导航)
- [参与贡献](#参与贡献)
- [作者与许可](#作者与许可)

---

## 为什么是 iMrocket

- **原生优先，不是套壳**：主窗口 / 菜单栏由 SwiftUI + AppKit 常驻壳承担（后台常驻 RSS 约 35MB 级别），高级规则 / 脚本 / MITM 工作台按需以 Electron 工具箱打开，关闭即退、不断网。
- **双内核可选**：默认 mihomo，一键切 sing-box 全功能第二内核（TUN、fake-ip / DoH、逻辑规则、WireGuard、Hysteria2、TUIC、AnyTLS…）。
- **启动即用、退出还原**：启动自动连接并按规则分流；临时接管系统代理前先完整快照原设置，退出、崩溃或强杀后自动恢复，不把系统留在失效代理上。
- **桌面级效率**：原生「连接」页（规则命中 / 节点链 / 一键断开 / ＋规则）、⌘K 命令面板、全局快捷键、本地 MCP / CLI / URL Scheme。
- **不折腾的 TUN**：持久化特权助手（一次授权后免密启停）+ pf 断网保护 + 系统代理漂移自愈，异常退出自动还原网络。
- **开源、可审计**：全量测试门禁 1800+ 断言、隔离真机 E2E（内核切换 / 内核升级 / 退出清理）、个人学习免费（商业用途需作者书面授权）。

## 界面预览

<p align="center">
  <img src="docs/images/v2-connections-wide.png" width="700" alt="原生连接页：规则命中 / 节点链 / 一键断开 / ＋规则">
  <br><sub><b>原生「连接」页</b> — 每条连接的命中规则、节点链、进程、流量；支持搜索 / 断开 / 「＋规则」一键加规则并热载</sub>
</p>

<p align="center">
  <img src="docs/images/v2-compact-home.png" width="330" alt="紧凑首页：已连接 · 系统代理、实时流量曲线、出口 IP、节点列表">
  <img src="docs/images/v2-connections-compact.png" width="330" alt="紧凑连接页">
  <br><sub><b>紧凑手机比例窗口</b> — 400×760，悬浮胶囊底栏，上滑收缩为首页胶囊、下滑展开</sub>
</p>

<p align="center">
  <img src="docs/images/v2-connections-wide-dark.png" width="660" alt="v2 连接页（深色）">
  <br><sub><b>深色模式</b> — 连接页（深色）</sub>
</p>

<p align="center">
  <img src="docs/images/v2-studio-rules.png" width="660" alt="高级工具箱：分流规则（已连接 · 内核直接执行中）">
  <br><sub><b>高级工具箱 · 分流规则</b> — 自定义规则、快速添加站点分流、一键切换代理 / 直连并热载生效（已连接状态实拍）</sub>
</p>

<p align="center">
  <img src="docs/images/v2-studio-ledger.png" width="540" alt="高级工具箱：流量账本（已连接 · 域名占比与趋势）">
  <br><sub><b>高级工具箱 · 流量账本</b> — 记录数 / 累计流量 / 上下行、域名占比环形图与排行，支持按域名 / 规则 / 订阅 / 节点 / 进程下钻</sub>
</p>

---

## 核心特性

### 原生主窗口
- **原生「连接」页**：主窗口直接读内核 `/connections` —— 每条连接的域名/IP、命中规则（rule + payload）、节点链、进程、网络类型、上下行字节；搜索、单条断开、全部断开、**「＋规则」一键把该域名加入自定义规则并立即热载**；2 秒自动刷新。
- **⌘K 命令面板**（显示 → 打开命令面板）：模糊搜索「页面 / 节点 / 开关 / 模式」并一步执行（切页、切节点、开关连接 / 系统代理 / TUN、切换路由模式）。
- **首页即服务器列表**：与菜单栏一致的状态火箭图标（未连接灰黑模板，已连接红色火箭 + 右下角绿点）、大字号上下行速率与 Canvas 实时曲线，下方直达订阅节点列表（国家旗帜头像、彩色延迟胶囊），未连接时也能浏览已导入节点，点一下自动连接并切换节点、点延迟胶囊单独测速；智能选优 / 健康自愈双卡等高、按钮等宽贴底。宽屏侧栏保留品牌 LOGO，主窗口内不再重复。
- **X / Instagram 视觉与交互**：`#1D9BF0` 强调色、0.5px 细分隔线、连续圆角分组卡；紧凑悬浮底栏上滑收缩为仅首页图标的胶囊（AppKit `boundsDidChange` 实测驱动）、下拉刷新、节点行左滑「测速 / 链接」、骨架屏微光、弹簧胶囊 Toast，尊重系统「减弱动态效果」。
- **单节点详情与编辑**：原生壳点击节点信息按钮弹出详情，宽屏（侧边栏展开）居中卡片、收起边栏为底部面板，尺寸随窗口自适应；可直接修改节点名称、服务器、端口、UUID / 密码 / 用户名 / 加密方式、TLS / SNI / UDP 等并写回订阅热重载（改名同步策略组与分组引用）；检测到「服务器为 IP 且未配置 SNI」的 TLS 节点时给出告警，并可从节点名提取域名一键补全 SNI。
- **应用内更新**：设置 →「应用更新」直连本仓库 GitHub Releases 检查新版（优先读取 Release 资产 `latest.json` 清单，匿名 API 限流时仍可用；内核运行时请求走本机混合端口代理）；应用内下载并校验（SHA-256、代码签名、包 ID、版本号），备份旧版后替换并自动重启，校验失败不动当前版本。
- **菜单栏**：连接态显示透明底红色火箭图标（无蓝色背景块），未连接显示系统模板色火箭；Popover 实时速率、快捷切节点、体检、主窗口 / 高级工具 / 退出。

### 网络与内核
- **双内核引擎**：mihomo + sing-box 自由切换（标准 `kernel` 枚举 SSOT、flow 白名单规整、事务式切换失败自动回滚、旧内核端口彻底让出）。
- **启动自动分流与系统代理还原**：启动后自动连接并按规则模式分流；临时接管 macOS 系统代理前先快照各网络服务原有的 HTTP / HTTPS / SOCKS 配置（用户已有代理原样保留），退出、关闭应用、崩溃或被强杀时由守护脚本按快照还原并清理孤儿内核。
- **TUN 与断网保护（无需 $99 证书）**：持久化特权助手（LaunchDaemon，一次授权免密启停）+ pf 断网保护 + 系统代理防漂移自愈 + 异常退出自动还原网络；mihomo 支持 mixed / mips / gVisor / system 四种 TUN 网络栈，切换热载生效。
- **内核在线升级**：原生设置页「内核升级」— 下载进度条、SHA-256 校验、用户目录安装、失败自动回滚。
- **免费节点池**：公开免费源聚合（去重 → 代理优先抓取 → 真内核测活延迟过滤 → 写入内置订阅），采集源可增删改 / 开关 / 单源测试 / 恢复默认。
- **订阅格式兼容**：自动识别 Clash / mihomo YAML（含内联 `proxy-providers`）、sing-box、V2Ray / Xray JSON、Surge、Quantumult X、Loon、SSD、多层 base64 与裸 URI；订阅抓取遇到 UA 拦截或返回 HTML 时自动切换常见客户端 UA 重试，失败保留旧节点。

### 专业工具（按需工具箱）
- Surge 风格脚本 / 模块、URL / Header / Body Rewrite、Map Local、MITM Inspector（HAR 导出 / cURL 复制 / 原字节重放）
- **流量账本**（每条已结束连接按天 JSONL 记账：域名 / 规则 / 订阅 / 节点 / 进程 / 上下行，可聚合下钻、CSV/JSON 导出）+ **规则体检 2.0**（用账本真实命中归因每条规则，给出 0 命中可删 / 顺序可疑 / 可合并建议，一键清理自动存快照可回滚）
- 规则集 ETag / SHA-256 缓存、规则体检、网络时间线、配置快照、写操作审计（audit-log.jsonl）、6 项泄漏演练、场景（Wi-Fi / 网关指纹自动切换）
- 策略组、DNS 进阶（fake-ip / DoH / 域名白名单）、全局路由、Hosts、重写、脚本、模块

### 自动化与开放能力
- 本地 **MCP Server**（19 工具 / 2 资源 / 5 提示词，含 `imrocket_flow_query` / `imrocket_rule_attribution` / `imrocket_audit_log`，直接读本机账本与控制器，打包态原生壳下也可用）、`imrocket` CLI、URL Scheme（`imrocket://`，兼容历史 deep link 前缀）
- **AI 配对与安全护栏**：设置页「复制配对指令」一次复制操作规范（安全红线、工具用法、工作流）与本机 MCP 配置；MCP 工具带只读 / 破坏性标注，高风险操作（断开连接、切换 rule / global / direct）必须先得到用户确认并带 `confirm: true` 才会执行
- 一键健康自愈（体检 → 修复 → 反馈）、局域网 iPhone 伴侣 **RemoteLink**（HTTPS + 证书指纹固定）
- 单实例全机锁（同一台 Mac 只有一个 iMrocket 在跑）、退出清理全部关联进程、`/quit` 控制路由

---

## 功能一览

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 全局路由（配置 / 代理 / 直连 / 场景） | ✅ | 含 Wi-Fi / 网关指纹自动切换场景 |
| 订阅更新、节点筛选（正则）、排序、测速 | ✅ | 延迟测试方法、测试地址可改 |
| 单节点详情与编辑 | ✅ | 原生详情卡片随边栏切换居中/底部形态，可改名称、服务器、端口、凭据、TLS/SNI/UDP 并热重载 |
| 代理链（dialer-proxy）、前置代理、负载均衡 | ✅ | 可批量设置 |
| 规则测试、规则集、Hosts、DNS 进阶 | ✅ | 含 fake-ip / DoH |
| URL / 头部 / 正文重写、本地映射、HTTPS 解密 | ✅ | MITM Inspector / HAR 导出 |
| 脚本、模块、隐藏代理分组 | ✅ | |
| 原生「连接」页 + 一键加规则 | ✅ | 桌面端原生能力 |
| ⌘K 命令面板、全局快捷键、MCP / CLI / URL Scheme | ✅ | 桌面端自动化能力 |
| 双内核（mihomo / sing-box） | ✅ | 一键切换，失败自动回滚 |
| 流量账本 + 规则体检 2.0 + 写操作审计 | ✅ | 按天 JSONL 账本，聚合域名/规则/订阅/节点/进程，可导出；按真实命中清理规则并可回滚 |
| 协议覆盖（SS / VMess / VLESS / Trojan / Hysteria2 / TUIC / AnyTLS / Snell / SSH…） | ✅ 主流 + WireGuard / AmneziaWG / ZeroTier / Mieru | WireGuard `wireguard://`、`awg://`、`amneziawg://` 链接与 YAML 订阅（含 `amnezia-wg-option`）可导入导出；ZeroTier（Network ID）与 Mieru（TCP/UDP、端口或端口范围）在 mihomo 下可订阅识别、校验与编辑；未随包内核提供出站的协议（如 Juicity / Brook）会在导入时明确提示并跳过，不会静默丢节点或拖垮整份配置 |
| TLS 用 IP 且无 SNI 的节点告警 | ✅ | 详情/编辑面板提示握手风险，从节点名提取候选域名并支持一键补全 SNI |
| 外观配色 | ✅ | 固定跟随系统浅色/深色外观，界面统一使用语义化色板（不提供自定义配色） |
| 长稳采样 | ✅ | 原生常驻壳每 60 秒记录 RSS / 句柄 / 内核运行态 / 崩溃日志增量，保留 72 小时窗口，可导出长稳报告 |
| 备份与 WebDAV 加密上传 | ✅ | 本地明文/口令加密备份；可连接用户自己的 WebDAV（坚果云、NAS 等）上传密文并从远端恢复，不经过任何自有云端；强制至少 6 位备份口令 |
| iCloud 同步 | 🚧 未实现 | 需要 Apple 开发者账号与 CloudKit；当前可用 WebDAV 加密备份自行同步，不做未兑现的宣传 |

## 性能实测

同机同口径（Intel x86_64 / macOS，隔离环境，3 次取中位数；完整报告见 [docs/benchmarks/EXTREME-REFACTOR-REPORT.md](docs/benchmarks/EXTREME-REFACTOR-REPORT.md)）：

| 指标 | 重构前 | 重构后 | 变化 |
| --- | --- | --- | --- |
| 冷启动到控制面 `/ping` 响应 | 2924.2 ms | **171.4 ms** | **-94.1%** |
| worker 重复配置重建 | 2826.1 ms | **652.7 ms** | **-76.9%** |
| 纯后台 `--menubar` 原生壳 RSS | 56.5 MB | **35.5 MB** | **-37.2%** |
| 真实 1465 节点后台常驻总 RSS | 147.3 MB | **118.8 MB** | **-19.3%** |

### 主窗口交互（2026-12-28，同一台 Intel Mac 实机点击 + `native.log` 渲染耗时）

| 操作 | 修复前 | 修复后 |
| --- | --- | --- |
| 侧栏切到 首页 / 节点 / 连接 / 订阅 | 1.5–4 s（点击后等下一次引擎轮询才重绘） | **首帧 0.10–0.31 s**（设置页控件最多，约 0.30–0.42 s） |
| 启动后连通性 | 需手动点连接，系统代理不会自动跟随 | **启动自动连接并开启规则分流**：先快照各网络服务原代理，再把系统代理临时指向本机 `127.0.0.1:7897`；退出 / 关闭窗口 / 崩溃 / 强杀均由还原脚本恢复原设置 |

根因与修法：导航状态改成 SwiftUI 可观察对象并拆成「布局 / 页面选择」两层，侧栏、顶栏、内容区各自只观察自己需要的状态；宽屏侧栏从 AppKit `NavigationSplitView + List` 改为轻量 SwiftUI 侧栏，切换页面只重算内容区。启动策略改为自动连接（规则模式）并临时接管系统代理：快照只把本应用自己的回环端口当作本应用状态，用户已有的代理（如 `127.0.0.1:10808`）原样保留；退出前先还原系统代理再停内核，另设 guard 守护进程在应用被强杀时按快照还原并清理孤儿内核；内核自更新重启期间保持系统代理接管并在新内核就绪后重新应用。

> 数据诚信：未达标项如实标注（例如「内存 -70%」未达、代理吞吐未提升）；所有数字来自本机实测脚本，可复跑。

## 下载与安装

1. 前往 [Releases](https://github.com/iMENGiCHAO/imRocket/releases/latest) 下载 `iMrocket-2.0.3-universal.dmg`（Intel 与 Apple Silicon 通用）。
2. 打开 DMG，将 `iMrocket.app` 拖入「应用程序」。
3. 首次启动若遇到 Gatekeeper 拦截（本包为开源 ad-hoc 签名，未使用付费 Apple Developer 证书公证），请在「系统设置 → 隐私与安全性」点击「仍要打开」。
4. 开启 TUN 时按系统提示输入一次管理员密码安装特权助手，此后 TUN 启停免密。

## 从源码构建

```bash
# 环境：macOS 13+、Node.js 20+、Command Line Tools（Swift 编译器）
git clone https://github.com/iMENGiCHAO/imRocket.git
cd imRocket
npm ci

# 日常开发调试
npm run dev

# 类型检查与全量测试门禁
npm run typecheck
npm run lint
bash tests/run-all.sh

# 打包 Universal DMG（原生 Swift 外壳 + 按需 Studio）
npm run build:worker
npx electron-vite build
npx electron-builder --mac --universal --config electron-builder.yml --dir
bash scripts/build-native-shell.sh
node scripts/package-native-app.cjs
```

## 架构概览

| 层 | 位置 | 职责 |
|---|---|---|
| 原生常驻壳 | `native/shell/*.swift` | 主窗口 UI、菜单栏、内核生命周期、TUN/代理守护、RemoteLink 服务 |
| 一次性 worker | `src/worker/index.ts` | 订阅导入/刷新、免费节点池采集、配置预校验与写盘（跑完即退） |
| Electron 工具箱 | `src/main/` + `src/renderer/` | 高级分流规则、脚本、模块、MITM 工作台、DNS 进阶 |
| 特权助手 | `native/helperd.c` + `src/main/persistent-helper.ts` | root 守护 TUN 内核与 pf 断网保护（uid 校验 + 固定命令白名单） |
| iOS 伴侣 | `ios/iMrocketLink/` | iPhone 局域网控制伴侣（HTTPS + 证书指纹固定） |

## 安全与隐私

- 代理密钥、节点配置与控制器密钥仅存储在本机用户目录（文件权限 0600）。
- 免费节点池中的节点来自公开互联网共享，稳定性与隐私无法保证，**请勿用于登录账号、支付或处理敏感信息**。
- 本项目为独立开发的开源客户端，与任何第三方代理客户端官方均无关联。

## 文档导航

| 文档 | 适合谁看 | 内容 |
| --- | --- | --- |
| [用户指南](docs/USER-GUIDE.md) | 所有用户 | 界面地图、订阅与节点、分流规则、TUN、DNS/MITM/脚本、数据与日志、URL Scheme、设置项、常见问题 |
| [功能矩阵](docs/FEATURE-MATRIX.md) | 想快速了解能力的人 | 内核与网络、分流规则、专业工具、桌面体验、自动化、已知边界与路线图、验证门禁 |
| [架构概览](docs/ARCHITECTURE.md) | 开发者 / 贡献者 | 原生常驻壳、一次性 worker、Electron 工具箱、特权助手、iOS 伴侣的分工与数据流 |
| [路由规则说明](docs/ROUTING-RULES.md) | 配置规则的用户 | 规则优先级 8 层、`MATCH` 唯一性、去重与常见问题 |
| [性能实测](docs/PERFORMANCE.md) | 关注性能的人 | 同机同口径基准、冷启动 / RSS / 配置重建数据与测量方法 |
| [TUN 验收](docs/TUN-ACCEPTANCE.md) | 使用 TUN 的用户 | 特权助手、断网保护、系统代理漂移自愈的验收项 |
| [多内核并行可行性](docs/MULTI-KERNEL-FEASIBILITY.md) | 关注路线图的人 | 双内核单活现状、并行方案对比、工作量估算与建议 |
| [72h 长稳状态](docs/SOAK-72H-STATUS.md) | 关注稳定性的人 | 采样器接线、混沌测试实测结果、真实 72h 样本现状与补齐路径 |
| [重构基准报告](docs/benchmarks/EXTREME-REFACTOR-REPORT.md) | 关注性能的人 | 冷启动、RSS、配置重建的前后对比原始记录 |
| [更新日志](CHANGELOG.md) | 所有人 | 按版本记录新增、变更、修复与验证证据 |

## 参与贡献

- 欢迎 Issue / PR：bug、体验建议、协议映射、文档改进都欢迎。
- 提交前请跑 `npm run typecheck` 与 `bash tests/run-all.sh`；新增功能请附测试。
- 感谢所有开源上游：mihomo、sing-box、Electron、Vue、SwiftUI 等（详见 `THIRD-PARTY-NOTICES.md`）。

## 作者与许可

- 作者：**梦哥（iMENGiCHAO）** · [GitHub](https://github.com/iMENGiCHAO) · 邮箱：[zchaom@gmail.com](mailto:zchaom@gmail.com)
- 许可：[iMrocket Personal Use License 1.0](LICENSE) — 个人学习、研究与非商业使用免费；任何商业用途需联系作者获得书面授权（zchaom@gmail.com）。第三方组件（mihomo / sing-box 等）仍按各自许可证分发，详见 `THIRD-PARTY-NOTICES.md`。
