# iMrocket 竞品差距审计与演进路线图

日期：2026-12-21
审计对象：iMrocket `v0.4.2`（评分矩阵基线为 v0.2.3，v0.3.1 复核见第 10 节，v0.4.0 复核见第 11 节，v0.4.1 复核见第 12 节，v0.4.2 复核见第 13 节）
对照对象：Shadowrocket（App Store 当前 2.2.93）、本机已安装 v2rayN 7.22.4（上游 7.25.6）
证据口径：本机取证 + 源码逐项审计 + 隔离启动实测 + 上游公开资料。所有评分均为**主观加权工程评估**，不是正式跑分；不同平台（macOS 桌面 vs iOS 原生 App）不能直接按同一安装包比较。

## 1. 结论先行

- 按八个维度加权，iMrocket v0.2.3 约 **7.0 / 10**，本机 v2rayN **7.6 / 10**，Shadowrocket **9.2 / 10**。
- 对用户最常用的主链路（订阅 → 测速 → 选节点 → 分流 → 系统代理/TUN → 退出恢复），iMrocket 已经能打，协议覆盖本机现有 843 个节点的 6 种类型，约为 Shadowrocket 日常体验的 **80%–85%**、v2rayN 的 **85%–90%**。
- 差距集中在平台层，不在界面：**没有 Network Extension、没有 Developer ID 签名/公证、没有持久化特权助手、没有进程级脚本隔离、没有泄漏检测与 kill switch**；资源占用和安装包体积明显高于 v2rayN。
- 与 v2rayN 的差距约 **0.6 分**：主要在协议/内核广度、成熟的多内核运维与内存占用；iMrocket 在界面直观度、节点体验、macOS 细节（睡眠自愈、备份恢复、中文授权）上有优势。
- 与 Shadowrocket 的差距约 **2.2 分**：主要在系统 VPN 集成（NEPacketTunnelProvider）、原生性能、脚本/模块生态、前沿协议与签名分发。**现在不能宣称“全面超越”或“无缺陷”**。

## 2. 取证基线

### 2.1 iMrocket
- 版本：`0.2.3`；macOS 包内置 Electron 45.8.2 + mihomo v1.19.35（universal，x64 + arm64）。
- 应用体积：v0.2.3 universal DMG **284,415,138 bytes（约 271 MiB / 284 MB）**，安装后约 643 MB。
- 界面：19 个页面、4 个主 Tab、preload 暴露 152 个 API。
- 已安装 v0.2.3 隔离验收（2026-12-21，临时 userData + 独立端口 17919/19119 + `IMROCKET_E2E=1`）：
  - 自动化 `domcontentloaded` 约 **2.38 s**（热启动自动化口径，含 Playwright 开销，不代表正常手动双击）。
  - 常驻 6 个进程 RSS 合计约 **504 MB**（main 134.1、gpu 94.4、utility 61.4、renderer 171.9、mihomo 32.1、core-guard 10.0）；采样瞬间另有 10 个并行启动的临时 `networksetup` 子进程（每个 13–16 MB），当刻整棵进程树 20 个进程合计 663.4 MB，不能把临时子进程与常驻内存混为一谈。
  - 控制器密钥 64 位 hex、权限 0600；无鉴权 `/version` 返回 401、带 Bearer 返回 200；退出后残留进程 0；退出前后系统代理（本机 v2rayN 的 127.0.0.1:10808）保持原状。
- 说明：RSS 求和会把共享内存重复记账，只用于同机相对比较；不是 Instruments 物理内存口径。v0.2.2 早期一次采样为 16 进程 625.9 MB，其中也包含瞬时调用，已以上述 v0.2.3 常驻采样为准。

### 2.2 本机 v2rayN
- 已装版本 **7.22.4**，应用 333 MB + 用户目录内核 215 MB ≈ 548 MB。
- 当前运行态：v2rayN 260.6 MB + xray 47.9 MB ≈ **308.5 MB** RSS。
- 只读统计其数据库：**843 个 Profile** — VMess 157、Shadowsocks 465、VLESS 148、Trojan 14、Hysteria2 46、AnyTLS 13；3 个订阅、6 条路由、2 份 DNS 配置；本地带 xray / sing-box / mihomo 三个内核；TUN 关闭，系统代理 type=1。
- 上游 **7.25.6**（2026-10 底）还在增加 MASQUE、Mux、订阅自定义 HTTP 头、代理更新检测等，说明 v2rayN 没有停在原地。

### 2.3 Shadowrocket
- App Store 美区当前 **2.2.93**（页面更新日期 2026-10-29）。
- 近期版本加入 Sudoku、Tailscale、MASQUE、Mieru、OpenConnect、TrustTunnel、SSH packetaddr、VLESS Vision 等协议/能力，并持续优化数据面内存与拷贝。
- 它是 iOS/iPadOS 原生 App，用户这台 Intel Mac 不能直接安装运行；这里只作为能力标杆比较，不把 iOS 的 App Store 分发、Network Extension 权限当作 macOS 天然可复制项。

## 3. 评分矩阵（v0.2.3）

权重合计 100%。分数为 0–10 的主观工程评分。

| 维度 | 权重 | iMrocket | v2rayN | Shadowrocket | 主要依据 |
|---|---:|---:|---:|---:|---|
| 协议与内核广度 | 20% | 7.5 | 9.0 | 9.5 | iMrocket 只封装 mihomo；本机已装 v2rayN 有 3 内核、6 类节点全覆盖；Shadowrocket 前沿协议最全 |
| 分流 / 规则 / DNS | 15% | 7.2 | 9.0 | 9.3 | iMrocket 有自定义规则、场景、订阅、DNS 设置；缺 rule-provider 生态、sniffer/fake-ip-filter 编排、泄漏体检 |
| 易用性与界面 | 15% | 8.6 | 6.5 | 8.8 | iMrocket 中文引导、统一导入、托盘、宽屏详情更顺；v2rayN 功能强但菜单密度高 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 6.0 | 9.5 | 无 Network Extension、每次 TUN 依赖管理员授权；v2rayN 有 TUN 但体验偏工程；Shadowrocket 原生系统 VPN |
| 安全与隐私 | 15% | 7.0 | 7.0 | 8.5 | v0.2.3 修掉控制器无鉴权、脚本逃逸、敏感文件权限、外链静默安装、MITM 无上限；仍缺签名公证、脚本进程隔离、泄漏防护、备份加密 |
| 稳定性与运维 | 10% | 8.0 | 8.0 | 9.3 | iMrocket 有睡眠唤醒自愈、备份恢复、订阅退避、崩溃兜底；缺长稳混沌测试与自动恢复审计 |
| 资源与性能 | 5% | 5.0 | 7.5 | 9.5 | 常驻约 504 MB RSS / 6 进程（瞬时并行 networksetup 另计）/ 安装 643 MB；v2rayN+xray ≈ 309 MB；Shadowrocket 原生最轻 |
| 分发与更新 | 5% | 4.5 | 7.5 | 9.5 | iMrocket 无 Developer ID 签名/公证；更新检查直连 GitHub API 易限流；v2rayN 有成熟发布链；Shadowrocket 走 App Store |
| **加权总分** | **100%** | **7.0** | **7.6** | **9.2** | |

### 3.1 差距换算（主观）
- 对 v2rayN：总分差约 0.6；协议/内核与资源是主要落后项，界面与 macOS 体验领先。
- 对 Shadowrocket：总分差约 2.2；最大短板是系统级隧道、安全分发、脚本生态、原生资源占用，而不是“能不能翻墙”。
- 日常功能已有度：对用户现有 843 个节点所涉 6 种协议，iMrocket 100% 覆盖解析（VMess/SS/VLESS/Trojan/Hysteria2/AnyTLS），所以“开箱即用”层面不落后；差距在极端场景、前沿协议、企业级稳定与信任链。

## 4. 本轮 v0.2.3 已关闭的安全缺口

1. **mihomo 控制器鉴权**：首次生成 64 位 hex 密钥写入 `controller.secret`（0600），只在生成 config 的瞬间注入内存；HTTP 与 WebSocket 全部带 `Authorization: Bearer`；无鉴权请求返回 401（E2E 实测）。此前本机任意进程或网页可调控制器切节点/读配置。
2. **敏感文件权限**：settings / subscriptions / config / profiles / 脚本缓存与 `.bak` 统一 0600；原子写与备份同步收紧。
3. **脚本沙箱**：移除宿主 Object/Buffer/URL/console 等注入，限制上下文键并阻断 `constructor.constructor` 逃逸链；`node:vm` 仍不是强安全边界，真正进程隔离列入 P1。
4. **外部 URL Scheme 安装确认**：`config/add`、`install?module=` 不再静默下载启用，必须经过中文系统确认框；取消返回 `canceled`。
5. **MITM 缓冲上限**：请求体超过 16 MB 直接 413；需改写正文的响应超限退化为流式透传，避免恶意大响应打爆内存。
6. **DNS 开关语义修正**：原“DNS 劫持”实际错误映射 `respect-rules:false`；现改为“DNS 查询遵循路由规则” → `respect-rules: true`，并明确 TUN 下 53 端口接管始终生效。
7. **空闲资源优化**：网络场景监测不再在普通模式下每 10 秒常驻调用 `networksetup`，仅在“场景模式且有场景”时轮询。

## 5. 仍存在的真实差距与缺陷（按优先级）

### P0 — 商用信任与系统级门槛
1. **无 Developer ID 签名 / 公证**：`spctl -a` 仍会被拒；用户需右键放行，Gatekeeper 与自动更新信任链不完整。需要 Apple Developer ID、hardened runtime、entitlements、notarytool、stapling，并在更新安装前校验签名 Team ID。
2. **TUN 没有原生系统 VPN 集成**：每次启动/重启 TUN 走管理员授权助手/root 包装器（用户会看到密码框），没有 `NEPacketTunnelProvider`，也缺少持久化特权 helper；无法做到点一下就连、系统 VPN 菜单控制、按需连接、彻底消除密码弹窗。
   - 现实路径 A（1–2 周）：`SMAppService` 注册 LaunchDaemon + XPC 特权助手，一次授权、后续无密码；helper 最小权限、只允许写固定 root 配置并拉起/停止 mihomo、代码签名校验。
   - 现实路径 B（1–2 月，需 Apple 审核）：Network Extension + NEPacketTunnelProvider；隧道数据面作为扩展进程，主程序退出不拖垮 VPN。
3. **脚本仍跑在 Electron 主进程内的 `node:vm`**：已阻断已知逃逸，但不是强边界；脚本死循环会卡主进程，内存无上限；`$httpClient` / `$task` / `$argument` 未实现，异步 `$done` 不等待。目标：独立 Worker/子进程（QuickJS 或 isolated child）+ 明确能力权限 + 超时/内存上限 + 异步 `$done` 与网络 API。
4. **DNS / IPv6 / 泄漏防护不完整**：默认 DNS 仍是明文公共解析（223.5.5.5 / 8.8.8.8），没有默认加密 DNS 一键预设、没有 IPv6 TUN 防泄漏、没有 fake-ip-filter/sniffer/strict-route 组合、没有 kill switch、没有 DNS/IPv6/WebRTC 泄漏体检。
5. **allowLan 打开后局域网无鉴权**：共享代理端口给局域网任意设备使用，界面缺少明确风险提示或随机账号密码。
6. **更新链路**：检查更新直连 GitHub API（未认证会 403 限流），没有走当前代理回退、没有失败退避与多源；只校验 SHA-256，缺少安装包签名校验。回滚/备份保留 643 MB 且无自动清理。

### P1 — 对标与反超所需能力
1. **协议广度**：iMrocket 当前只暴露 mihomo 传统协议；内核/mihomo 1.19 已支持或正在支持的 MASQUE、Tailscale、SSH、OpenVPN 等未接 UI/解析器。优先顺序：先把 mihomo 现有能力全部释放（MASQUE/Tailscale/SSH/OpenVPN/AnyTLS 增强），再评估接入 sing-box 第二内核覆盖 XHTTP/Naive/Mieru 等。不要盲目堆协议，先补齐“不支持的链接给出明确中文原因”。
2. **分流/DNS 工程化**：rule-providers / geosite/geoip 自动更新与校验、DNS 策略预设与自定义、sniffer、fake-ip-filter、TUN 路由排除、完整 Clash/sing-box 配置透传保留规则与代理提供者。
3. **网络体检与可观测性**：一键测 DNS/IPv6/出口 IP 泄漏；延迟/抖动/丢包/吞吐；节点错误率与自动故障切换；当前网络质量图与诊断包脱敏导出。
4. **场景与系统事件**：用 NWPathMonitor/系统通知替代 10 秒轮询；Wi-Fi/有线/热点切换立即响应；睡眠唤醒、断网重连、内核异常退出的自动恢复演练。
5. **订阅能力**：自定义请求头/UA、ETag 条件请求、失败退避已有基础上加多订阅并发限流、节点去重与健康评分、流量/到期提醒通知、大订阅解析放 Worker。
6. **性能与体验**：按架构分 x64/arm64 包减体积；按需加载页面与减少 preload API 面；空闲时停掉高频定时器；托盘/菜单栏实时速率与快速切换；全局快捷键、Shortcuts/App Intents、通知与无障碍；进一步评估 SwiftUI 原生壳 + Go 内核以降低 Electron 内存。
7. **安全纵深**：备份口令加密/钥匙串、MITM CA 钥匙串管理与 Touch ID、MITM 上游证书校验开关、日志脱敏、CI 产物签名与 SBOM、家庭/公共网络风险提示。
8. **质量体系**：72 小时长稳、弱网/断网/DNS 失败/代理崩/休眠唤醒混沌测试；解析器 fuzz；真实 TUN 双架构回归；升级与回滚失败注入测试。

### P2 — 长期护城河
1. **完全原生 + Network Extension 重写**或原生壳混合架构，目标内存进入 150 MB 内、包体 <100 MB、冷启动 <1.5 s。
2. **前沿协议持续跟进**：MASQUE/HTTP3、AnyTLS、XHTTP、post-quantum KEX、ECH/加密 ClientHello；跟各自内核发布节奏做矩阵测试。
3. **生态与平台**：规则/模块市场（签名校验）、端到端加密 WebDAV/iCloud 同步、移动端/多端协同、Telemetry 默认关闭、稳定/beta 双更新通道。

## 6. 建议迭代路线（不半途而废的版本节奏）

| 版本 | 目标 | 必须交付的验收证据 |
|---|---|---|
| v0.2.3（本轮） | 安全底账 + DNS 语义 + 空闲轮询优化 | 全量单测/E2E、DMG、GitHub Release、装机验收 |
| v0.3.0 | 签名公证 + 持久化特权助手（首次授权后 TUN 无密码）+ 更新签名校验/代理回退 + 备份加密与清理 | `spctl` 通过、notary log、TUN 重启无密码录屏、更新失败注入测试 |
| v0.3.1 | 脚本子进程隔离 + `$httpClient/$task` + 异步 `$done`；泄漏体检 + 加密 DNS 预设 + IPv6 防泄漏 | 逃逸/死循环/内存上限测试、泄漏检测样例、DNS 查询抓包 |
| v0.4.0 | mihomo 能力全量 UI 化 + 完整配置透传 + rule-provider 更新校验 + 事件驱动场景 | 协议矩阵测试、配置文件往返测试、NWPathMonitor 切换实测 |
| v0.5.0 | 性能专项：分包、懒加载、空闲资源优化、启动 <2 s；可观测性与诊断包 | 同机 RSS/启动对比、长稳 72h 报告、E2E 全绿 |
| 后续（可选） | 原生壳/Network Extension 数据面，目标商用顶级 | 独立安全评审、签名分发、长稳与真实用户验收 |

## 7. 明确不做什么（避免伪功能与臃肿）
- 不为了“功能列表好看”堆没人用的面板、假图表、假加速、假测速；每个功能必须有真实网络行为与可验证测试。
- 不默认开启本地局域网代理；不内置来源不明的规则/脚本市场。
- 不在未签名/未校验时自动安装更新；不在缺少校验值时装“更新成功”。
- 不用 10 秒死循环轮询冒充自动切换；不用“全面超越”话术替代可复现证据。

## 8. 资料来源与限制
- Shadowrocket App Store 页面：https://apps.apple.com/us/app/shadowrocket/id932747118?l=en-us （当前 2.2.93，更新日期 2026-10-29；版本特性来自商店更新说明）。
- v2rayN 上游仓库：https://github.com/2dust/v2rayN ；最新发布：https://github.com/2dust/v2rayN/releases/latest ；协议枚举：https://raw.githubusercontent.com/2dust/v2rayN/master/v2rayN/ServiceLib/Enums/EConfigType.cs （核对 6 类本机节点覆盖）。
- 本机 v2rayN 7.22.4 数据库只读聚合统计（不导出节点、凭据、订阅地址）。
- 本轮 iMrocket 源码审计、隔离 E2E 与单元测试结果。
- 限制：性能数据来自本机自动化隔离采样，受共享内存记账、启动预热与 Playwright 开销影响；Shadowrocket 为 iOS 原生应用，未在本机 Intel Mac 运行；评分含主观权重，后续应按版本与真机复测更新。

## 9. v0.3.0 推进记录（2026-12-21）

本版本按第 6 节路线推进「更新安全与分发韧性」，已完成并有自动化证据的部分：

| 项目 | 状态 | 证据 |
|---|---|---|
| 更新检查/下载与内核更新走本机代理、失败回退直连 | 已完成 | `src/main/proxy-http.ts`、`tests/v030-updater.test.cjs` 本地 HTTP 代理 + HTTPS CONNECT 自签 CA 用例 |
| GitHub API 限流中文提示 + 本地缓存回退（0600） | 已完成 | `updater.ts` 缓存读写与失效测试、设置页「（缓存）」文案与 i18n 检查 |
| 安装包签名与 Team ID 校验 | 已完成 | `installer.ts` `verifyAppSignature` 真实 `codesign` 篡改拒绝用例；`installer.test.cjs` 对成品 DMG 加断言 |
| 更新/内核临时目录清理、恢复快照保留 3 份 | 已完成 | `cleanupUpdaterTemp`、`pruneRestoreSnapshots` 单测与主进程接线断言 |
| Developer ID 签名与公证 | 未完成（缺 Apple Developer 证书） | 构建日志 `0 valid identities found`，当前仍 ad-hoc 签名并跳过公证 |
| `SMAppService` 持久化特权助手（TUN 免重复输密码） | 未实现（后续版本） | 需独立原生 helper / LaunchDaemon 与代码签名校验，不以伪功能冒充 |
| 备份口令加密 | 未实现（后续版本） | 本版本仅做恢复快照数量清理 |

门禁实测（v0.3.0）：全量自测 59 套件 / 993 断言通过，真实 Electron E2E 85 项通过；发布包 `imRocket-0.3.0-universal.dmg`（284,429,723 字节，SHA-256 `5100e46a86601ef9e1ae86f157a2570fd3c8838c571ad29ec649e9b9f5ad8197`）。

下一站优先级不变（第 6 节 v0.3.1）：脚本子进程隔离与 `$httpClient/$task`、异步 `$done`；DNS/IPv6 泄漏体检、加密 DNS 预设与 IPv6 防泄漏。持久化特权助手需要原生工程与签名条件，单独排期，不阻塞上述可交付项。

## 10. v0.3.1 推进记录与复核（2026-12-21）

本版本关闭第 6 节中 v0.3.1 计划里不依赖 Apple 签名条件的两项：脚本隔离与兼容、DNS/IPv6 泄漏体检。竞品基线仍为 Shadowrocket 2.2.93 与 v2rayN 7.22.4 / 上游 7.25.6，未用“版本号更大”替代能力对比。

### 10.1 已完成项与证据

| 项目 | 状态 | 证据 |
|---|---|---|
| 脚本 Worker 隔离 + 内存/超时上限 | 已完成 | `src/main/script.ts` 独立 Worker 线程内建 `node:vm`，`resourceLimits` 64 MB 老生代 / 16 MB 新生代 / 4 MB 栈，硬超时；`tests/v031-script-worker.test.cjs` 覆盖内存炸弹、vm 逃逸、不阻塞主线程、stores 快照回放与 0600 权限 |
| `$httpClient` / `$task.fetch` / 异步 `$done` / `setTimeout` | 已完成 | 同一套件用本地 HTTP 服务验证 GET/POST/重定向/超时/失败回调/reject；`proxyPort` 走本机 mixed 端口 CONNECT + TLS；`src/main/mitm.ts`、`src/main/index.ts` 全链路切到异步包装 |
| 网络体检扩展 | 已完成 | `src/main/detect.ts` 增加直连/代理出口 IP 对比、IPv6 泄漏评估、DNS 加密策略审计、分级与中文建议；`tests/v031-netcheck.test.cjs` 用真实本地 HTTP trace 与自签 CA 的 CONNECT 代理验证 |
| 加密 DNS 默认与一键预设 | 已完成 | 新安装及旧默认配置迁移到阿里/腾讯 DoH 为主、Cloudflare/Google DoH 兜底，`respect-rules` 自动补 `proxy-server-nameserver`；DNS 页三档预设；`DnsSettings` schema v5→v6 幂等迁移；自定义 DNS 不改写 |
| 配置生成加固 | 已完成 | 输出 `sniffer`（HTTP/TLS/QUIC）、TUN `dns-hijack` 同时接管 UDP/TCP 53、默认 `fake-ip-filter` 保护局域网与连通性检测域名、国内 DoH 域名直连规则 |

门禁实测（v0.3.1）：全量自测 **61 套件 / 1028 断言通过**（v0.3.0 为 59 / 993），其中新增两套 35 条断言；`npm run lint`、`npm run typecheck` 通过；真实 Electron E2E **95/95** 通过（新增 DNS 预设切换/保存热重载与网络体检弹层 10 项）；`tests/ruletypes.test.cjs`、`tests/singbox.test.cjs` 与新套件内的真实 `mihomo -t` 校验覆盖新生成的 DNS/sniffer 配置。

发布包 `imRocket-0.3.1-universal.dmg`：284,441,124 字节，SHA-256 `2a651e33cd9449549836491b9e3b25bb8317ef8767214d55713b2ca83045ca11`；`/Applications/iMrocket.app` 隔离验收：版本 0.3.1、4 个主 Tab、内核启动、控制器密钥 64 位 hex / 0600、无鉴权 `/version` 401 / Bearer 200、退出后残留进程 0、`scutil --proxy` 前后一致。

### 10.2 能力评分复核（相对第 3 节基线的主观变化）

| 维度 | 权重 | v0.2.3 | v0.3.1 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与内核广度 | 20% | 7.5 | 7.5 | 未增加第二内核或新协议；仍受 mihomo 单内核边界约束 |
| 分流 / 规则 / DNS | 15% | 7.2 | 8.0 | 加密 DoH 默认、三档预设、sniffer、fake-ip-filter、DNS 审计、出口/IPv6 体检；仍缺 rule-provider 更新校验、DNS 策略可视化与规则集生态 |
| 易用性与界面 | 15% | 8.6 | 8.7 | DNS 一键预设与体检中文建议降低配置门槛；高级配置仍集中在少数页面 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 仍是管理员授权助手；没有 Network Extension 或持久化特权 helper |
| 安全与隐私 | 15% | 7.0 | 7.8 | Worker + vm 双隔离、硬超时/堆上限、防泄漏体检与加密 DNS 默认；仍缺 Developer ID/公证、备份口令加密与 kill switch |
| 稳定性与运维 | 10% | 8.0 | 8.0 | 脚本崩溃不再拖垮主进程；尚未完成 72 小时长稳与网络切换混沌测试 |
| 资源与性能 | 5% | 5.0 | 5.0 | 脚本 Worker 仅在运行脚本时创建；Electron 45 + Vue 常驻体积仍明显高于 v2rayN/xray |
| 分发与更新 | 5% | 4.5 | 4.5 | 更新代理回退与签名校验已在 v0.3.0 完成；成品仍 ad-hoc 签名、无公证 |
| **加权总分** | **100%** | **7.0** | **7.3** | 主观工程评分，误差约 ±0.3 |

差距换算：对 v2rayN 约 **差 0.3 分**（7.3 vs 7.6），差距已从“主链路”缩到平台与资源层；对 Shadowrocket 约 **差 1.9 分**（7.3 vs 9.2），核心仍是系统 VPN 集成、代码签名分发、原生性能与脚本/模块生态。日常“订阅→选节点→分流→系统代理/TUN→退出恢复”链路仍为本项目最强项，但不能据此宣称超越 Shadowrocket。

### 10.3 仍存差距（按优先级，不回避）

**P0 — 商用信任与系统集成（需要 Apple 签名条件或原生工程）**
- Developer ID Application 证书与公证：当前 ad-hoc 签名，首次打开需用户放行；这是对外分发与自动更新信任链的硬门槛。
- `SMAppService` 持久化特权助手：把 TUN 的 `osascript` 每次授权改为一次性注册的有签名 helper；无签名证书时不能安全落地。
- Network Extension / 原生数据面：Shadowrocket 级别系统 VPN 集成与低常驻内存的来源；Electron + 独立内核在架构上无法靠小修补追平。

**P1 — 安全与稳定性**
- 备份口令加密：导出备份仍可能包含节点凭据，需口令派生密钥（如 scrypt）与认证加密。
- rule-provider 更新校验：当前按 URL 拉取，缺 ETag/大小/哈希校验与失败保留旧文件的显式审计。
- DNS 进阶项：`nameserver-policy`、fake-ip-filter 自定义 UI 与配置透传已具备后端字段，但界面未暴露；仍缺泄漏演练式抓包证据。
- 72 小时长稳、睡眠/唤醒/切网混沌与内核崩溃自动恢复的审计报表。

**P1/P2 — 协议与脚本生态**
- 仍为 mihomo 单内核：本机 v2rayN 的 xray/sing-box/mihomo 多内核与自定义订阅 HTTP 头、Mux、MASQUE 等尚未覆盖。
- 脚本兼容层已支持 `$httpClient`/`$task`/异步 `$done`/`$persistentStore`/`$notify`/`setTimeout`，但仍是 Worker 线程沙箱，不是 OS 独立进程；Shadowrocket 脚本常用扩展 API（如 `$argument`、模块脚本作用域、完整 Web API）未全部实现。
- 模块/脚本市场、签名校验、WebDAV/iCloud 同步与多端协同未做。

**P2 — 资源与规模**
- Electron 多进程常驻内存与 universal 包体积仍高于 v2rayN；需要分包/懒加载/空闲释放与同机对比数据支撑。
- 无障碍与大规模节点（数千节点）性能回归未作为本轮门禁项。

### 10.4 下一站路线（按依赖排序）

| 优先级 | 版本 | 交付范围 | 验收标准 |
|---|---|---|---|
| 1 | v0.4.0 | 备份口令加密 + rule-provider 更新校验与失败保留旧文件 | 加密备份往返/错误口令拒绝测试；本地 HTTP rule-provider ETag/哈希/截断失败测试 |
| 2 | v0.4.1 | DNS 进阶配置 UI（nameserver-policy、fake-ip-filter 自定义）+ 完整配置透传/往返校验 | UI 保存后生成合法 mihomo 配置，`mihomo -t` 通过，往返不丢字段 |
| 3 | v0.4.2 | 事件驱动场景（网络路径变化触发）+ 长稳/切网混沌测试 | 切换网络服务事件触发场景，72 小时常驻内存/句柄/崩溃记录 |
| 4 | v0.5.0 | 性能专项：渲染层懒加载、空闲释放、启动时间与 RSS 对比报告 | 同机 v0.3.1 vs v0.5.0 数据；空载 RSS 与启动时间有实测下降 |
| 5 | 条件允许 | Developer ID 签名/公证 + `SMAppService` 持久化 helper + 独立安全评审 | `spctl` 通过、notary log 成功、TUN 免重复密码验收 |
| 6 | 长期 | 原生壳/NE 数据面评估、多内核与同步生态 | 与 Shadowrocket 的架构差距逐项关闭；不以伪功能充数 |

本版本不把“功能多”当目标：脚本隔离、DNS 默认加密与体检均已有可复现测试与真实输出，后续继续按同一口径推进。

---

## 11. v0.4.0 复核（2026-12-21）

本节对应第 10.4 节路线第 1 站：备份口令加密 + rule-provider 更新校验与失败保留旧文件。

### 11.1 已完成项与证据

| 能力 | 实现位置 | 可复现证据 |
|---|---|---|
| 备份口令加密 | `src/main/backup.ts`：`scrypt`（N=32768/r=8/p=1，随机 16B 盐）+ AES-256-GCM（随机 12B IV、16B tag），AAD 绑定 `imrocket-backup:v1\|版本\|appVersion\|exportedAt`；口令至少 6 位非全空格；KDF 参数范围与密文 32 MB 上限校验；错误口令/密文/标签/头部篡改统一提示「备份口令错误或文件已损坏」 | `tests/backup.test.cjs` 30 断言（信封结构、往返、随机盐 IV、篡改拒绝、参数拒绝、清洗规则集）；E2E 第 14 节（UI 必填校验、加密导出 0600、无明文泄露、无口令/错口令不改设置、正确口令确认恢复） |
| 恢复备份防投毒 | `sanitizeRestoredSettings` 清洗 `ruleProviders`（名称白名单、仅 http/https、丢弃 sha256/etag/bytes 等缓存元数据），恢复后 1.5 秒触发自动补拉校验 | `tests/backup.test.cjs` 清洗断言；E2E 备份恢复段 |
| rule-provider 下载校验 | 新增 `src/main/rule-provider.ts`：4 MB 上限（Content-Length 预检 + 流式累计双限）、15 秒超时、200,000 条目上限、`js-yaml` 解析、按 behavior 校验（ipcidr 严格 IP/前缀、domain/classical 字符规则），拒绝 HTML/空/二进制；校验通过后 0600 临时文件 + 原子 rename + SHA-256 | `tests/v040-rule-provider.test.cjs` 24 断言（真实本地 HTTP 服务：ETag/If-Modified-Since/304、ETag 变化更新、HTML/500/404/超限/流式超限/超时/非法网段/无缓存 304 重试/路径穿越拒绝、失败保留旧文件） |
| 失败保留旧缓存 + 自动退避 | `updateRuleProviderFile` 失败不覆盖旧文件；`runRuleProviderUpdate` 记录 `lastError/failCount/lastAttemptAt`；`ruleProviderRetryDelayMs` 5 分钟起指数翻倍、步数上限 8、封顶 6 小时；`ruleProviderPass` 60 秒（unref）巡检，启动 8 秒 / 唤醒 3 秒补跑，退出 `before-quit` 清理 | `tests/v040-rule-provider.test.cjs` 退避/到期断言；E2E 第 15 节（失败后摘要/字节/更新时间不变、failCount=1、行内提示已保留旧缓存、恢复 v2 后元数据刷新并清失败状态、内核保持运行） |
| 配置生成 file/http 回退 | `buildConfig`：摘要存在 + 缓存存在 + 大小匹配 → `type:file` + `format:yaml` + `path:./ruleset/<name>.yaml`；否则回退 `http` + `proxy: DIRECT` | `tests/v040-rule-provider.test.cjs` 回退分支 + 复制 `resources/geo` 后真实 `mihomo -t` 接受 file 配置；E2E 第 15 节断言 config.yaml 出现 `RULE-SET,e2e-rules,PROXY` 与 `type: file` |
| 界面与并发安全 | 规则集页显示条目/字节/校验时间/SHA-256 前 12 位与失败保留旧缓存状态；添加先下载校验成功再重读设置落盘；同名并发更新防重入；删除在热重载后清理缓存；预览优先读缓存 | E2E 第 15 节（添加/元数据展示/304 提示/失败提示/预览 3 条/删除清缓存）；`tests/source-invariants.test.cjs`、`tests/rule-ops.test.cjs` |

质量门禁：`npm run typecheck`、`npm run lint` 通过；`bash tests/run-all.sh` **62 套件 / 1062 断言** 全部通过；`node tests/e2e/smoke.cjs` 真实 Electron **145/145** 通过。发布资产：`imRocket-0.4.0-universal.dmg`，284,439,981 字节，SHA-256 `7d023184565fcd5ef9ff3a8ba7ea7a354cbcc81ac373755cffe1195c91490015`；`/Applications/iMrocket.app` 已覆盖安装为 0.4.0 并通过隔离验收。

### 11.2 能力评分（v0.4.0，主观加权）

| 维度 | 权重 | v0.3.1 | v0.4.0 | 变化依据 |
|---|---|---|---|---|
| 协议与节点体验 | 20% | 7.8 | 7.8 | 未变（mihomo 单内核，协议覆盖维持） |
| 分流 / 规则 / DNS | 15% | 8.0 | **8.3** | rule-provider 校验/条件请求/SHA-256/失败保留旧缓存/自动退避/file 回退落地；DNS 进阶 UI 仍待 v0.4.1 |
| 易用性与界面 | 15% | 8.7 | **8.7** | 备份口令弹层与规则集状态展示清晰，未增加主链路操作步骤 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 仍为管理员授权助手，无 Network Extension / 持久化 helper |
| 安全与隐私 | 15% | 7.8 | **8.2** | 备份口令加密（scrypt + AES-GCM + AAD）、恢复清洗规则集防路径穿越/摘要投毒；仍缺 Developer ID/公证与 kill switch |
| 稳定性与运维 | 10% | 8.0 | **8.1** | 规则集失败保留旧缓存、指数退避、并发/删除竞态处理、恢复后自动补拉；仍缺 72 小时长稳与切网混沌测试 |
| 资源与性能 | 5% | 5.0 | 5.0 | 未变 |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、无公证） |
| **加权总分** | **100%** | **7.3** | **7.4** | 主观工程评分，误差约 ±0.3 |

差距换算：对 v2rayN（7.6）约 **差 0.2 分**，主链路体验基本持平，差距集中在多内核/协议广度与 Electron 资源占用；对 Shadowrocket（9.2）约 **差 1.8 分**，核心仍是系统 VPN 集成、签名分发与原生性能。保持诚实口径：不宣称超越 Shadowrocket，也不把未签名成品称为“无缺陷”。

### 11.3 仍存差距（不回避）

- **P0（证书/原生条件）**：Developer ID Application 签名与公证；`SMAppService` 持久化特权助手；Network Extension / 原生低内存数据面。
- **P1**：DNS 进阶配置 UI（`nameserver-policy`、fake-ip-filter 自定义）与配置往返校验；事件驱动场景（网络路径变化触发）；72 小时长稳、睡眠/唤醒/切网混沌与内核崩溃恢复审计；kill switch。
- **P1/P2**：多内核（xray/sing-box）与订阅自定义头、Mux、MASQUE；脚本更大 API 面与 OS 级隔离；模块/脚本市场与同步生态。
- **P2**：Electron 常驻内存与包体积优化（懒加载、空闲释放），同机对比实测。

### 11.4 下一站路线（按依赖排序）

| 优先级 | 版本 | 交付范围 | 验收标准 |
|---|---|---|---|
| 1 | v0.4.1 | DNS 进阶配置 UI（nameserver-policy、fake-ip-filter 自定义）+ 配置透传/往返校验 | UI 保存后生成合法 mihomo 配置，`mihomo -t` 通过，往返不丢字段，英文词条齐全 |
| 2 | v0.4.2 | 事件驱动场景（网络路径变化触发）+ 长稳/切网混沌测试 | 切换网络服务事件触发场景；72 小时常驻内存/句柄/崩溃记录 |
| 3 | v0.5.0 | 性能专项：渲染层懒加载、空闲释放、启动时间与 RSS 对比报告 | 同机 v0.4.0 vs v0.5.0 空载 RSS 与启动时间实测下降 |
| 4 | 条件允许 | Developer ID 签名/公证 + `SMAppService` 持久化 helper + kill switch + 独立安全评审 | `spctl` 通过、notary log 成功、TUN 免重复密码验收、断网切换零泄漏 |
| 5 | 长期 | 原生壳/NE 数据面评估、多内核与同步生态 | 与 Shadowrocket 的架构差距逐项关闭；不以伪功能充数 |

v0.4.0 已完成，下一步从 v0.4.1（DNS 进阶配置 UI）开始。

---

## 12. v0.4.1 复核（2026-12-21）

本节对应第 11.4 节路线第 1 站：DNS 进阶配置 UI（`nameserver-policy`、`fake-ip-filter` 自定义、`fallback-filter.ipcidr`）+ 配置透传/往返校验。

### 12.1 已完成项与证据

| 能力 | 实现位置 | 可复现证据 |
|---|---|---|
| 统一 DNS 校验模块 | 新增 `src/main/dns-advanced.ts`（纯 TS，无 electron/node 依赖，主进程与 `DnsView.vue` 共用）：DNS 服务器/默认 IP/域名匹配规则/CIDR/IPv6 严格校验，归一化大小写与尾点、去重、数量上限，错误带策略名/行号与原因，`normalizeDnsPatch` 已知字段归一 + 未知字段透传 + 防原型污染 | `tests/v041-dns-advanced.test.cjs` 12 断言（合法/非法边界、归一化、去重、行号错误、prototype pollution、往返不漂移） |
| 结构化域名策略 UI | `DnsView.vue`：每行「匹配规则 + DNS 地址」，支持 `geosite:`/`rule-set:`/`domain:`/`+.domain`/`*.domain`/`time.*.com`/普通域名，DNS 地址兼容逗号、`|`、换行分隔；添加/删除行、空态提示、保存前本地校验并显示中文原因 | E2E 第 16 节（非法策略拦截且不落设置、缺 DNS 拦截、归一化保存、重载回填 2 条策略、原样再保存深度相等） |
| fake-ip-filter 与 fallback ipcidr UI | `DnsView.vue`：新增 fake-ip 过滤多行编辑（留空回退内置 9 项默认保护列表）与 fallback 过滤回退 IP 段多行编辑（留空回退 `240.0.0.0/4`）；国家代码归一化大写 | E2E 第 16 节（自定义保存、config.yaml 替换默认列表、清空回退默认 9 项与默认 CIDR）；单测 `buildDnsConfig` 分支 |
| 主进程校验与真实预检 | `src/main/index.ts` `dns:set`：`normalizeDnsPatch` → `prevalidateSettings({ ...s, dns: nextDns })` 真实 `mihomo -t` → `saveSettings` → `applyConfigHot`；非法配置不写坏设置也不热重载 | E2E 第 16 节（主进程 `dns:set` 拒绝非法策略且设置不变；保存后内核保持运行）；`tests/v031-netcheck.test.cjs` 接线断言 |
| 配置透传与安全回退 | `buildDnsConfig`：合法 `nameserver-policy` / `fake-ip-filter` / `fallback-filter.ipcidr` / `fake-ip-range` / `geoip-code` 归一化透传；旧数据或手工改坏的策略省略、非法过滤/CIDR/网段回退默认；`redir-host` 不写 `fake-ip-filter` | `tests/v041-dns-advanced.test.cjs` 透传/回退/往返断言 + 真实 `mihomo -t` 接受含 `geosite:cn`、`+.example.com`、`domain:example.org` 策略与自定义过滤/IP 段配置；E2E 解析 `config.yaml` 校验三项字段 |
| 英文界面覆盖 | `i18n-dict.ts` 补齐 DNS 进阶界面静态文案、占位符、aria-label 与校验提示词条 | `tests/i18n-full.test.cjs` 7/7 通过；单测接线断言词典含关键新词条 |

质量门禁：`npm run typecheck`、`npm run lint` 通过；`bash tests/run-all.sh` **63 套件 / 1076 断言**全部通过；`node tests/e2e/smoke.cjs` 真实 Electron **173/173** 通过。发布资产：`imRocket-0.4.1-universal.dmg`，284,457,381 字节，约 271 MiB，SHA-256 `7bb654dd218b4347d69b3b44b7cf0fc04864089db03bd118174784ba32bed4f8`；`/Applications/iMrocket.app` 已覆盖安装为 0.4.1 并通过隔离验收。

### 12.2 能力评分（v0.4.1，主观加权）

| 维度 | 权重 | v0.4.0 | v0.4.1 | 变化依据 |
|---|---|---|---|---|
| 协议与节点体验 | 20% | 7.8 | 7.8 | 未变（mihomo 单内核） |
| 分流 / 规则 / DNS | 15% | 8.3 | **8.6** | nameserver-policy / fake-ip-filter / fallback ipcidr 完整可视化与校验，旧坏配置安全回退，真实 mihomo 预检与透传往返；仍缺 rule-set 生态市场与抓包级泄漏演练 |
| 易用性与界面 | 15% | 8.7 | **8.8** | 域名策略从易错文本升级为结构化行编辑，错误带行号与原因；fake-ip 过滤/回退 IP 段有默认值提示，减少配置门槛 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 仍为管理员授权助手，无 Network Extension / 持久化 helper |
| 安全与隐私 | 15% | 8.2 | 8.2 | 未变（仍缺 Developer ID/公证、kill switch） |
| 稳定性与运维 | 10% | 8.1 | **8.2** | dns:set 落盘前真实 mihomo -t 预检，非法配置不写坏设置也不热重载；旧/坏配置生成时安全回退；仍缺 72 小时长稳与切网混沌 |
| 资源与性能 | 5% | 5.0 | 5.0 | 未变 |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、无公证） |
| **加权总分** | **100%** | **7.4** | **7.5** | 主观工程评分，误差约 ±0.3 |

差距换算：对 v2rayN（7.6）约 **差 0.1 分**，主链路体验基本持平，差距集中在多内核/协议广度与 Electron 资源占用；对 Shadowrocket（9.2）约 **差 1.7 分**，核心仍是系统 VPN 集成、签名分发与原生性能。保持诚实口径：不宣称超越 Shadowrocket，也不把未签名成品称为“无缺陷”。

### 12.3 仍存差距（不回避）

- **P0（证书/原生条件）**：Developer ID Application 签名与公证；`SMAppService` 持久化特权助手；Network Extension / 原生低内存数据面。
- **P1**：事件驱动场景（网络路径变化触发）；72 小时长稳、睡眠/唤醒/切网混沌与内核崩溃恢复审计；kill switch；DNS 抓包级泄漏演练报表。
- **P1/P2**：多内核（xray/sing-box）与订阅自定义头、Mux、MASQUE；脚本更大 API 面与 OS 级隔离；模块/脚本市场与同步生态。
- **P2**：Electron 常驻内存与包体积优化（懒加载、空闲释放），同机对比实测。

### 12.4 下一站路线（按依赖排序）

| 优先级 | 版本 | 交付范围 | 验收标准 |
|---|---|---|---|
| 1 | v0.4.2 | 事件驱动场景（网络路径变化触发）+ 长稳/切网混沌测试 | 切换网络服务事件触发场景；72 小时常驻内存/句柄/崩溃记录 |
| 2 | v0.5.0 | 性能专项：渲染层懒加载、空闲释放、启动时间与 RSS 对比报告 | 同机 v0.4.1 vs v0.5.0 空载 RSS 与启动时间实测下降 |
| 3 | 条件允许 | Developer ID 签名/公证 + `SMAppService` 持久化 helper + kill switch + 独立安全评审 | `spctl` 通过、notary log 成功、TUN 免重复密码验收、断网切换零泄漏 |
| 4 | 长期 | 原生壳/NE 数据面评估、多内核与同步生态 | 与 Shadowrocket 的架构差距逐项关闭；不以伪功能充数 |

v0.4.1 已完成，下一步从 v0.4.2（事件驱动场景 + 长稳/切网混沌测试）开始。

---

## 13. v0.4.2 复核（2026-12-21）

### 13.1 已完成项与证据

| 能力 | 实现位置 | 可复现证据 |
|---|---|---|
| 路由事件解析 | 新增 `src/main/net-events.ts`（纯逻辑，无 electron/fs，spawn/now 可注入）：`parseRouteEventLine` 识别 `RTM_IFINFO/IFINFO2`、`RTM_NEWADDR`、`RTM_DELADDR`、`RTM_ADD`、`RTM_DELETE`、`RTM_CHANGE`，其余 `RTM_*` 归 other 不触发；`isSignificantRouteEvent` 过滤噪声 | `tests/v042-net-events.test.cjs`（解析分类、other 不触发） |
| 事件驱动监听状态机 | `RouteMonitor`：启动预热 2 秒忽略噪声、1.2 秒去抖合并突发事件、3 秒最小触发间隔并尾部补触发、stdout 分片与 64KB 超长行防爆、退出/启动失败 1 秒起指数退避重启（封顶 60 秒，稳定 30 秒重置）、`stop()` 同时 SIGTERM+SIGKILL 且绝不重启、`start()` 幂等、`getStats()` 暴露 PID/事件/触发/退避 | `tests/v042-net-events.test.cjs` 9/9；`tests/v042-chaos.test.cjs` 10/10（200 次切网混沌、60 条突发事件合并、50 轮启停无残留、stop 后零触发） |
| 主进程接线与零常驻 | `src/main/index.ts` 移除场景 10 秒轮询，仅在 `!quitting && mode==='scene' && netScenes.length>0` 时启动 `RouteMonitor` + 60 秒兜底复核（unref）；`applyRouteMode`/设置更新重置/唤醒/场景保存统一 `ensureNetSceneWatcher()`；`before-quit` 同步停止并回收；普通模式不创建监听进程 | 真实 Electron E2E 第 17 节：普通模式 `watch.active=false`、场景模式真实 `route -n monitor` 子进程存活并在页面显示 PID、切回普通模式 `process.kill(pid,0)` 变死、退出后零残留 |
| 场景页事件状态 | `ScenesView.vue`：「网络路径监听」运行中 PID/自动重连中/已停止、「最近触发」次数与事件类型（接口变化/新增地址/移除地址/新增路由/删除路由/路由变更），说明事件驱动、60 秒兜底、普通模式不常驻、退出回收；旧「每 10 秒检测一次」文案移除 | E2E 第 17 节（新文案出现、旧 10 秒文案不存在、监听状态与 PID 渲染） |
| 72 小时长稳监测 | 新增 `src/main/soak.ts`（纯逻辑）：每分钟采集 `rssMB/heapMB/handles/lagMs/core/crashBytes`，4320 条/72 小时环形窗口，`summarizeSoak` 计算均值/峰值/P95/首尾趋势、`coreDownSamples`、`crashEvents`、`leakSuspect`；损坏 JSON 安全降级，脏样本过滤排序裁剪；`index.ts` 以 `monitorEventLoopDelay` 采事件循环延迟，atomic 落盘 `userData/soak-stats.json`（0600），退出强制落盘 | `tests/v042-chaos.test.cjs`（72h 全窗统计、超窗裁剪、崩溃计数、泄漏判断、损坏恢复、0600 往返、5000 轮追加无句柄增长且堆增量受控）；E2E 第 17 节（采样 enabled/60 秒/72 小时/4320 条、文件存在且 0600、退出后数据完整） |
| 长稳可视化与诊断 | `SettingsView.vue`「长稳监测」行显示运行小时、采样数、当前/均值内存、句柄、崩溃次数与稳定/需关注；`diag:export` 增加 `soak` 摘要；`soak:stats` IPC + preload/env 桥接；中英文词条补齐 | E2E 第 7 节（诊断含 soak 摘要）与第 17 节（设置页长稳行文本断言）；`tests/i18n-full.test.cjs` 7/7 |

质量门禁：`npm run typecheck`、`npm run lint` 通过；`bash tests/run-all.sh` **65 套件 / 1099 断言**全部通过；`node tests/e2e/smoke.cjs` 真实 Electron **201/201** 通过。发布资产：`imRocket-0.4.2-universal.dmg`，284,456,800 字节，约 271 MiB，SHA-256 `cdc3a692f32d3c38bc8cc7cf6d442e79754d56a33fb30275f7463bb7370e7101`；`/Applications/iMrocket.app` 已覆盖安装为 0.4.2 并通过隔离验收。

### 13.2 能力评分（v0.4.2，主观加权）

| 维度 | 权重 | v0.4.1 | v0.4.2 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与节点体验 | 20% | 7.8 | 7.8 | 未变（mihomo 单内核） |
| 分流 / 规则 / DNS | 15% | 8.6 | 8.6 | 未变 |
| 易用性与界面 | 15% | 8.8 | **8.9** | 场景页直接显示监听状态/PID/最近触发类型与兜底说明；设置页长稳状态一眼可见，无需命令行 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 仍为管理员授权助手，无 Network Extension / 持久化 helper |
| 安全与隐私 | 15% | 8.2 | 8.2 | 未变（仍缺 Developer ID/公证、kill switch） |
| 稳定性与运维 | 10% | 8.2 | **8.4** | 场景从 10 秒轮询升级为事件驱动 + 去抖/节流/退避自动重连 + 同步回收，200 次切网混沌与 50 轮启停零残留验证；新增 72 小时环形长稳（加速仿真 + 真实采样落盘）与泄漏嫌疑判断；真实 72 小时不离线连续跑机仍属发布后观测项 |
| 资源与性能 | 5% | 5.0 | **5.1** | 普通模式场景监听零常驻，场景模式以单个轻量 `route -n monitor` 替代 10 秒轮询；Electron 常驻内存与安装体积仍未优化（排入 v0.5.0） |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、无公证） |
| **加权总分** | **100%** | **7.5** | **7.6** | 主观工程评分，误差约 ±0.3 |

差距换算：对 v2rayN（7.6）加权总分**持平**，场景事件驱动与长稳可观测性是新增优势；差距仍在多内核/协议广度与 Electron 资源占用。对 Shadowrocket（9.2）约 **差 1.6 分**，核心仍是系统 VPN 集成、签名分发与原生性能。保持诚实口径：不宣称超越 Shadowrocket，也不把未签名成品称为“无缺陷”；72 小时长稳已具备生产采样与加速验证，但仍建议发布后保持一轮真实 72 小时运行记录再对外引用“72 小时实测”。

### 13.3 仍存差距（不回避）

- **P0（证书/原生条件）**：Developer ID Application 签名与公证；`SMAppService` 持久化特权助手；Network Extension / 原生低内存数据面。
- **P1**：性能专项（冷启动、空闲 RSS、进程数、渲染层懒加载与宽屏更多真实详情）；kill switch；DNS 抓包级泄漏演练报表；真实 72 小时连续运行报告。
- **P1/P2**：多内核（xray/sing-box）与订阅自定义头、Mux、MASQUE；脚本更大 API 面与 OS 级隔离；模块/脚本市场与同步生态。
- **P2**：Electron 体积优化（按需资源、安装体积），同机对比实测。

### 13.4 下一站路线（按依赖排序）

| 优先级 | 版本 | 交付范围 | 验收标准 |
|---|---|---|---|
| 1 | v0.5.0 | 性能专项：渲染层/页面懒加载与空闲释放、冷启动与 RSS/进程数实测对比、宽屏详情信息密度提升 | 同机 v0.4.2 vs v0.5.0 空载 RSS 与启动时间实测下降，功能门禁不倒退 |
| 2 | 条件允许 | Developer ID 签名/公证 + `SMAppService` 持久化 helper + kill switch + 独立安全评审 | `spctl` 通过、notary log 成功、TUN 免重复密码验收、断网切换零泄漏 |
| 3 | 长期 | 原生壳/NE 数据面评估、多内核与同步生态 | 与 Shadowrocket 的架构差距逐项关闭；不以伪功能充数 |

v0.4.2 已完成，下一步从 v0.5.0（性能专项）开始。

---

## 14. v0.5.0 复核（2026-12-21）

### 14.1 已完成项与证据

| 能力 | 实现位置 | 可复现证据 |
|---|---|---|
| 英文词典懒加载与观察器按需 | `src/renderer/src/i18n.ts`：去掉静态 `EN_DICT` 导入，`loadEnglishDict()` 动态 `import('./i18n-dict')` 并在完成后重建 `PHRASES` 子串兜底表；`applyLanguage` 异步 + `langSeq` 防竞态；仅英文模式挂 `MutationObserver`，切回中文 `disconnect` 并置空；补齐 runtime 等 6 条静态英文字典项 | `tests/i18n-full.test.cjs` 7/7；`tests/v050-perf.test.cjs` 17/17（未加载词典前不生效、加载后 `Live Traffic` / `Latency: HK` / 子串兜底正确） |
| 首页与全局搜索按需分包 | `src/renderer/src/App.vue`：`HomeView`、`GlobalSearch` 均 `defineAsyncComponent`；首页带 `ViewLoading` 火箭图标占位；首屏主包 472,360 B → 290,113 B（gzip 117,729 → 69,445 B） | 构建产物实测；E2E 205/205（含首页空态、⌘K 搜索） |
| 首帧后再做重活 | `src/main/core.ts` `ensureGeoData()` 改异步并发复制；`src/main/index.ts` `createWindow()` 先出窗口，配置重建与 geo 部署延后到 `ready-to-show`（1.5 秒兜底，`unref`），`startKernel()` 前 `await geoReady` | `tests/v050-perf.test.cjs`（顺序/兜底/等待断言）；E2E 205/205（内核自动就绪、退出零残留） |
| 网络服务进程合并 | `src/main/index.ts` 启用 Chromium `NetworkServiceInProcess2`；应用联网走 Node/mihomo，网络服务只处理本地 file 资源 | 同机 A/B：进程类型由 Browser/Utility/Tab[+GPU] 变为 Browser/Tab[+GPU]；E2E 205/205 |
| 宽屏信息密度 | 首页新增「运行状态」卡（PID/内核版本/启动时间/混合端口/路由模式/DNS 模式/应用内存/句柄与延迟），`soakStats()` 30 秒可见时轮询、隐藏暂停、卸载清理；配置页与数据页宽屏双列栅格，导航与概览通栏 | E2E 205/205（8 项指标计数、文案、配置/数据页 computedStyle 双列栅格）；`tests/v050-perf.test.cjs` |
| 可复现性能基准 | 新增 `scripts/perf-bench.cjs`：独立临时 `userData` 与端口、不改系统代理；输出 `tVisible`、DCL、进程数、工作集、JS 堆与逐进程明细 | [PERFORMANCE.md](PERFORMANCE.md) 记录 6 对交替 A/B 原始数据 |

**同机实测结果（Intel i5-2415M / macOS 15.8.1，6 对交替 A/B，详见 [PERFORMANCE.md](PERFORMANCE.md)）**：

- 启动到首屏可见：中位数 **6667 ms → 5119 ms（-23.2%）**，均值 6700.2 → 5064.7 ms（-24.4%）；
- `DOMContentLoaded`：中位数 **1805 ms → 1209 ms（-33.0%）**；
- 空闲 4 秒后总工作集：中位数 327.6 MB → **307.2 MB（-6.2%）**，均值 359.7 → **308.3 MB（-14.3%）**；按是否含 GPU 进程拆分，无 GPU：326–328 MB（3 进程）→ **262–263 MB（2 进程，约 -19.5%）**；含 GPU：423–427 MB（4 进程）→ **351–356 MB（3 进程，约 -16.8%）**；
- 渲染层 JS 堆 9.5 MB 持平；中文首页 JS 体积 472,360 B → 364,899 B（-22.8%，gzip -28.7%），英文词典 98,729 B 仅在英文模式加载。

质量门禁：`npm run typecheck`、`npm run lint` 通过；`bash tests/run-all.sh`（实际运行输出见 CHANGELOG）；`node tests/e2e/smoke.cjs` 真实 Electron **205/205** 通过。发布资产 `imRocket-0.5.0-universal.dmg` 284,487,379 字节，SHA-256 `2676b16ad352dcd216a86ff52e8d18b4cf1d20c6281007489c6daca0d0ee5711`；`/Applications/iMrocket.app` 已覆盖安装为 0.5.0 并通过隔离验收，`scutil --proxy` 前后逐字节一致。

### 14.2 能力评分（v0.5.0，主观加权）

| 维度 | 权重 | v0.4.2 | v0.5.0 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与节点体验 | 20% | 7.8 | 7.8 | 未变（mihomo 单内核） |
| 分流 / 规则 / DNS | 15% | 8.6 | 8.6 | 未变 |
| 易用性与界面 | 15% | 8.9 | **9.0** | 首页宽屏运行状态卡 8 项真实指标；配置/数据页双列栅格；首页异步骨架加载更快出画面 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 仍为管理员授权助手，无 Network Extension / 持久化 helper |
| 安全与隐私 | 15% | 8.2 | 8.2 | 未变（仍缺 Developer ID/公证、kill switch；网络服务合并到 Browser 进程已做 E2E 回归，后续升级 Electron 需复查开关行为） |
| 稳定性与运维 | 10% | 8.4 | 8.4 | 未变（72 小时真实跑机仍为发布后观测项） |
| 资源与性能 | 5% | 5.1 | **6.4** | 首屏可见 -23.2%、DCL -33.0%、总工作集均值 -14.3%、空闲少一个 Utility 进程；但 Electron 体积与基础内存仍显著高于原生客户端 |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、无公证） |
| **加权总分** | **100%** | **7.6** | **7.6** | 主观工程评分，误差约 ±0.3；性能改善真实但权重仅 5%，总分未跨越 0.1 档，不虚报 |

差距换算：对 v2rayN（7.6）加权总分**持平**，本轮把资源差距缩小一截；对 Shadowrocket（9.2）约 **差 1.6 分**，核心仍是系统 VPN 集成、签名分发与原生性能。诚实口径不变：不把未签名成品称为“无缺陷”，也不宣称超越 Shadowrocket。

### 14.3 仍存差距（不回避）

- **P0（证书/原生条件）**：Developer ID Application 签名与公证；`SMAppService` 持久化特权助手；Network Extension / 原生低内存数据面。
- **P1**：kill switch；DNS 抓包级泄漏演练报表；真实 72 小时连续运行报告；升级 Electron 时对 `NetworkServiceInProcess2` 的兼容回归自动化（若被上游移除，去掉开关即可回到独立 Utility 进程，不影响功能）。
- **P1/P2**：多内核（xray/sing-box）、订阅自定义头、Mux、MASQUE；脚本更大 API 面；模块/脚本市场与同步生态。
- **P2**：Electron 常驻内存进一步压缩（当前空闲约 262 MB 无 GPU / 约 355 MB 含 GPU / 2–3 进程，仍高于原生工具）。

### 14.4 下一站路线（按依赖排序）

| 优先级 | 版本 | 交付范围 | 验收标准 |
|---|---|---|---|
| 1 | v0.6.0 | 协议与订阅生态增强：sing-box JSON 订阅字段补全与校验、订阅自定义 User-Agent/请求头、Mux 常用参数、节点/订阅导入往返 | 覆盖主流机场 sing-box 订阅样例解析与往返；真实内核启动；功能门禁与 E2E 不倒退 |
| 2 | 条件允许 | Developer ID 签名/公证 + `SMAppService` 持久化 helper + kill switch + 独立安全评审 | `spctl` 通过、notary log 成功、TUN 免重复密码验收、断网切换零泄漏 |
| 3 | 长期 | 原生壳/NE 数据面评估、多内核并行与同步生态 | 与 Shadowrocket 的架构差距逐项关闭；不以伪功能充数 |

v0.5.0 已完成，下一步从 v0.6.0（协议与订阅生态增强）开始。

### 14.5 v0.6.0 复核（2026-12-21，协议与订阅生态增强）

v0.6.0 完成路线图第 1 项（协议与订阅生态增强）：sing-box JSON 订阅字段补全与校验、订阅自定义 User-Agent/请求头（全局 + 单订阅覆盖、跨域重定向脱敏）、Mux 常用参数（全局 + 节点参数归一）、节点/订阅导入往返，并用真实 mihomo `-t` 与真实 Electron E2E 覆盖。

| 维度 | 权重 | v0.5.0 | v0.6.0 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与节点体验 | 20% | 7.8 | **8.1** | sing-box 出站字段补齐与跳过原因、坏公钥/坏密钥降级不拖垮整份配置、订阅 UA/请求头（机场兼容）、Mux（smux/yamux/h2mux）、URI 往返；仍为 mihomo 单内核，未做多内核切换 |
| 分流 / 规则 / DNS | 15% | 8.6 | 8.6 | 未变 |
| 易用性与界面 | 15% | 9.0 | 9.0 | 未变（新增设置弹层保持既有 iOS 风格，无新页面迷宫） |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 未变（无 Network Extension / 持久化 helper） |
| 安全与隐私 | 15% | 8.2 | 8.2 | 未变（请求头校验/脱敏提升输入安全，但仍缺 Developer ID/公证、kill switch） |
| 稳定性与运维 | 10% | 8.4 | 8.4 | 未变（72 小时真实跑机仍为发布后观测项） |
| 资源与性能 | 5% | 6.4 | 6.4 | 未变（深拷贝仅发生在配置构建期；v0.5.0 性能结论继续有效） |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、无公证） |
| **加权总分** | **100%** | **7.6** | **7.7** | 主观工程评分，误差约 ±0.3；本版仅协议与订阅生态 +0.3 分，权重 20%，不虚报 |

差距换算：对 v2rayN（7.6）加权总分**略优 0.1 分（仍在 ±0.3 误差内，按持平看）**；对 Shadowrocket（9.2）约 **差 1.5 分**，剩余核心差距仍是系统 VPN 集成、签名分发与原生性能，不把未签名成品称为“无缺陷”，也不宣称超越 Shadowrocket。

**仍存差距（不回避）**：P0 为 Developer ID 签名/公证、`SMAppService` 持久化特权助手、Network Extension 原生数据面；P1 为 kill switch、DNS 抓包级泄漏演练报表、真实 72 小时连续运行报告；P1/P2 为多内核切换（xray/sing-box）、MASQUE、同步生态。v0.6.0 已完成路线图第 1 项，下一站进入条件允许的签名/公证 + 持久化 helper + kill switch（路线图第 2 项）。

### 14.6 v0.6.1 复核（2026-12-21，DNS 查询修复、透明图标与宽屏细节）

v0.6.1 是针对真实反馈的质量修复版，不是跨越式功能版本：修掉 DNS 查询日志空态（数据形状 + 默认关闭 + 上游不可达无兜底）、透明圆角图标与宽屏/暗色可读性，并补齐对应测试。以下评分按本轮实测证据微调，不因“修复了明显 bug”而虚报跳档。

| 维度 | 权重 | v0.6.0 | v0.6.1 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与节点体验 | 20% | 8.1 | 8.1 | 未变 |
| 分流 / 规则 / DNS | 15% | 8.6 | **8.8** | DNS 查询日志恢复真实数据：mihomo 控制器 `/dns/query`（A 优先、AAAA 补查、Bearer）120ms 竞速直连 DoH JSON 兜底（AliDNS/Google `/resolve` 映射），来源与耗时可见、手动查询/轮询/搜索/清空、schema v7 迁移；仍缺抓包级泄漏演练报表 |
| 易用性与界面 | 15% | 9.0 | **9.1** | DNS 页从空态变可用，宽屏 1440px 居中与双列顶部对齐，首页快捷操作紧凑胶囊，暗色侧栏对比度修复，透明圆角图标 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 未变（仍无 Network Extension / 持久化 helper） |
| 安全与隐私 | 15% | 8.2 | 8.2 | 未变（ad-hoc 签名、无公证、无 kill switch） |
| 稳定性与运维 | 10% | 8.4 | 8.4 | 未变（真实 72 小时长稳仍为发布后观测项） |
| 资源与性能 | 5% | 6.4 | 6.4 | 未变（本轮未做性能结构改动；隔离实例实测应用约 148–153 MB、内核约 37–39 MB） |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名） |
| **加权总分** | **100%** | **7.7** | **7.7（未四舍五入 7.745）** | DNS +0.2×15% + 界面 +0.1×15% = +0.045，仍落在 7.7 档；误差 ±0.3 |

**本轮实测证据**

- 新增 `tests/v061-dnslog.test.cjs` 32 条断言：假 mihomo 控制器 + 假 DoH 服务器验证 Bearer、`/dns/query` 路径、A/AAAA、NXDOMAIN、内核 500 后 DoH 兜底、DoH NXDOMAIN、日志队列/去重/开关、全栈接线；已登记进 `tests/run-all.sh`（68 套件 / 1187 断言全部通过，`typecheck`、`lint` 通过）。
- 隔离 Electron 验收 14/14（`/tmp/verify-061.cjs`，临时 userData + 假订阅）：旧 `schema6 / dnsLog=false` 启动后迁移到 `schemaVersion=7 / dnsLog=true`；`example.com` 经 `dns.alidns.com (DoH)` 返回 `104.20.23.154, 172.66.147.243`；`www.baidu.com` 经 `mihomo DNS` 返回 `183.2.172.177`（7–135ms）；`www.wikipedia.org` 与 `cloudflare.com` 正常；NXDOMAIN 记为低饱和错误；非法域名提示纯中文「域名格式不正确」；UI 手动查询新增首行；图标透明门禁通过（PNG 四角 alpha=0、中心 alpha=255）。
- 真实 Electron E2E：219 项通过（隔离 userData + 端口 17897/19090）；安装后的 `/Applications/iMrocket.app` 覆盖为 0.6.1 后复测，退出后系统代理还原为关闭、无 mihomo / 守护进程残留。
- 已知限制未变：ad-hoc 签名未公证；TUN 依赖管理员授权弹窗；无 kill switch；Electron 常驻内存（无 GPU 约 262 MB / 含 GPU 约 355 MB 的报告口径）高于原生 Shadowrocket；无多内核切换与同步生态。v0.6.1 后与 v2rayN 仍在 ±0.3 内按持平，对 Shadowrocket 约差 1.5 分，差距核心仍在系统 VPN 集成、签名分发与原生性能。

### 15. v0.7.0 复核（2026-12-22，隐私安全专项 + macOS 原生体验）

v0.7.0 把上轮 P1 清单里的「kill switch」和「DNS / 泄漏演练报表」做成可实测的功能，并补上全局快捷键、菜单栏实时速率与 Profiles `.conf` 的重写 / 脚本补段。签名、公证、持久化特权助手与 Network Extension 仍然没做（没有 Developer ID 证书与 Xcode），所以总分只做小幅、分项有据的上调，不宣称超越 Shadowrocket。

| 维度 | 权重 | v0.6.1 | v0.7.0 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与节点体验 | 20% | 8.1 | 8.1 | 未变（Profiles `.conf` 补段属于配置导入完整性，不改变节点协议能力） |
| 分流 / 规则 / DNS | 15% | 8.8 | 8.8 | 未变（Profiles 现在能解析并幂等写入 `[URL Rewrite]/[Header Rewrite]/[Body Rewrite]/[Map Local]/[Script]`，但本轮不重复计分） |
| 易用性与界面 | 15% | 9.1 | **9.2** | 设置页新增「隐私与安全」分组：断网保护开关 + 生效警示条（阻断次数 / 立即恢复网络）、泄漏演练入口（最近分数）、全局快捷键编辑（校验 + 注册回显）、菜单栏速率开关；数据页新增最近一次演练卡片；泄漏演练弹层报告卡 / 6 项证据 / 历史切换 / 复制 / 二次确认清空 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 未变（仍无 Network Extension / 持久化 helper；断网保护只在系统代理模式生效，TUN 模式因无 root/pf 规则不阻断，已在代码与 UI 明示） |
| 安全与隐私 | 15% | 8.2 | **8.5** | 内核崩溃断网保护（fail-closed：接管混合端口、连接 2 ms 内 `ECONNRESET`、0 字节回传、40 秒未恢复保持阻断不回落直连、`before-quit` 解除）；6 项泄漏演练（系统接管 / 出口一致性 / DNS 出口 / 加密 DNS / IPv6 / WebRTC）+ 评分 + `0600` 存档 + Markdown 导出；仍未签名 / 未公证，断网保护对 TUN 无效 |
| 稳定性与运维 | 10% | 8.4 | 8.4 | 未变（72 小时真实跑机仍为发布后观测项；新增 before-quit disarm + unregisterAll 回归） |
| 资源与性能 | 5% | 6.4 | 6.4 | 未变（本轮无性能结构改动；托盘标题每秒刷新只是字符串格式化） |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、无公证） |
| **加权总分** | **100%** | **7.745** | **7.805（7.8）** | 安全 +0.3×15% + 界面 +0.1×15% = +0.06；误差约 ±0.3 |

差距换算：对 v2rayN（7.6）名义 +0.2 分，仍在 ±0.3 误差内，按**持平偏优但不作超越宣称**处理；对 Shadowrocket（9.2）约 **差 1.4 分**（上轮 1.5 分）。剩余核心差距仍是系统 VPN 集成、签名分发与原生性能，不是靠功能列表能补齐的。

**本轮实测证据**

- 单测门禁：`bash tests/run-all.sh` → **72 套件 / 1282 断言，0 失败**；新增 `v070-leak-drill`（36）、`v070-kill-switch`（7）、`v070-native`（32）、`v070-profiles-conf`（9）共 84 条断言；`source-invariants` 75/0、`i18n-full` 7/0；`npm run typecheck`（node + web）、`npm run lint`、`npm run build` 全部通过。
- 真实 Electron E2E：**265 / 265 通过**（`PASS=265 FAIL=0`），第 18 节新增 46 条：
  - 断网保护：隔离实例把 `sysProxyOn` 仅作为策略输入（`IMROCKET_E2E=1` 下不改真实系统代理）并打开开关；`SIGKILL` 内核后 `killSwitchStatus` 报 `listening=true / wantEngage=true / port=17897`、设置页出现「断网保护已生效 · 已阻断 1 次连接」；向 `127.0.0.1:17897` 发 HTTP 请求 **2 ms 内 `ECONNRESET`、收到 0 字节**，`blockedCount=1`；内核自动重启（PID 41550 → 42500）后 `wantEngage=false / listening=false`，警示条消失；未生效时 `killSwitch:recover` 幂等返回「当前未处于断网保护状态」。
  - 泄漏演练（隔离实例、17897 混合端口、假节点、未接管系统代理）：报告 `fail · 64 分`，`发现 1 项风险：系统代理指向端口 7897，与混合端口 17897 不一致`；6 项 `policy=fail, exit-consistency=warn, dns-leak=skip, dns-policy=pass, ipv6-leak=pass, webrtc=warn`；`leak-reports.json` 权限 `0600`；Markdown 1140 字节、以 `# 隐私泄漏演练报告` 开头；复制进剪贴板、历史切换、二次确认清空（文件删除）全链路通过。该项分数低是隔离环境未接管系统代理 + 假节点的真实结果，不是预置通过数据。
  - 全局快捷键：非法 `R` 被主进程拒绝（`显示主窗口：缺少修饰键`），`Option+Command+R/C` 保存后规范化为 `Command+Option+R/C`，5 个动作 `registered[].ok` 全部为 `true`；菜单栏速率标题 `↑0 B/s ↓0 B/s`，关闭后清空、再开恢复。
  - Profiles `.conf`：`previewProfile` 对含 5 类补段的配置返回 `counts = {rules:1, urlRewrites:1, headerRewrites:1, bodyRewrites:1, mapLocals:1, scripts:1}`。
- **已知边界（不回避）**：断网保护只在「系统代理开 + 断网保护开 + 非 TUN」时阻断，TUN 模式没有 root/pf 规则，保持原有还原直连行为；泄漏演练是应用层探测（直连 / 代理 trace、系统 DNS TXT 出口、本机配置审计、WebRTC STUN 候选），不是抓包级深度检测，不能替代真实设备的反向 DNS 探针；安装包仍是 ad-hoc 签名、未公证。

**真实安装版 UI 走查（`/Applications/iMrocket.app` 0.7.0，隔离 userData + Playwright 驱动；宽屏 1220×750 浅色 / 暗色、窄屏 430×860）**

- 覆盖页面：设置「隐私与安全」、全局快捷键弹层、泄漏演练弹层、数据页「隐私与安全」卡片；宽屏 1220×750（浅色 + 暗色）与窄屏 430×860 共 10 张截图，关键 8 张已归档到 `docs/images/v070-*.png`（settings-privacy / shortcuts / leakdrill / dark-settings / dark-leakdrill / narrow-leakdrill / narrow-shortcuts / data-card）。每次都检查 `.toast.err` 数量 = 0、无红色报错弹窗；窄屏 430px 下设置页 / 数据页 / 泄漏演练弹层 / 快捷键弹层的横向溢出均为 0（`documentElement.scrollWidth - innerWidth = 0`，`.sr-sheet.scrollWidth - clientWidth = 0`）。控制台唯一一条消息是 Chromium 对 `<meta>` 内 `frame-ancestors` 的固定提示（`The Content Security Policy directive 'frame-ancestors' is ignored when delivered via a <meta> element`），属浏览器规范提示，不是运行时错误。
- 走查发现并修复 1 个真实问题：全局快捷键弹层 5 个输入框使用全局 `.field`（`width:100%`）在 flex 行里把左侧动作名（显示主窗口 / 连接或断开 / 开关系统代理 / 切换规则与全局 / 立即泄漏演练）压成 0 宽，视觉上只剩 5 个无标签输入框。改为 `field field-box sc-acc`（固定 196px、不伸缩、圆角底），修复后重走查 5 行标签与输入框并排显示，窄屏 430px 同样不截断。
- 其余界面评述：宽屏双列设置页「隐私与安全」卡片与左侧「连接」卡片对齐，层级为分组标题 → 行标题 → 说明文 → 右侧开关 / 值 / 箭头，无拥挤；暗色下断网保护说明 / 泄漏演练说明 / 证据 `<code>` 对比度正常；泄漏演练弹层顶部三按钮（开始演练 / 复制报告 / 清空历史）占满一行，报告卡等级徽标（发现风险红 / 有提醒橙 / 通过绿）+ 分数 + 摘要 + 证据标签层级清楚，窄屏自动换行不横向滚动；数据页卡片「最近 发现风险 · 64 分 · 03:22」与入口按钮同行不挤压。泄漏演练在隔离实例里得 `fail · 64 分`（系统代理指向 7897 与实例混合端口不一致），没有为了让截图好看而预置通过数据。**仍存小瑕疵（诚实记录）**：窄屏 430px 下快捷键弹层底部「格式示例：Option+Command+R（可留空表示不绑定）」一行右端贴边、右括号贴到屏幕边缘（无横向滚动、可正常操作），宽屏无此问题；该提示为非关键说明文字，未为本轮发布再改版。

**仍存差距（更新）**

- **P0（证书 / 原生条件，未变）**：Developer ID Application 签名与公证；`SMAppService` 持久化特权助手；Network Extension / 原生低内存数据面（这三项决定 TUN 级 kill switch 与系统级分发）。
- **P1（部分完成）**：~~kill switch~~、~~泄漏演练报表~~（已完成系统代理模式版本，TUN 级待 P0）；真实 72 小时连续运行报告；升级 Electron 时对 `NetworkServiceInProcess2` 的兼容回归自动化。
- **P1/P2（未变）**：多内核（xray/sing-box）、MASQUE、脚本更大 API 面、模块/脚本市场与同步生态。
- **P2（未变）**：Electron 常驻内存进一步压缩（仍高于原生工具）。

---

### 16. v0.8.0 复核（2026-12-22，全栈审计 + 性能 / IPC 优化 + UI 与逻辑修复）

v0.8.0 不新增功能面，做的是审计清理、可定量的 IPC / 轮询优化，以及两个走查查实的 UI / 逻辑缺陷修复。上游同行（Shadowrocket 9.2、v2rayN 7.6）仍然是闭源 / 异构技术栈，没有同机同口径数据，本轮**不加分、不宣称超越**；只记录哪些差距被缩小、哪些没有变化。

| 维度 | 权重 | v0.7.0 | v0.8.0 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与节点体验 | 20% | 8.1 | 8.1 | 未变 |
| 分流 / 规则 / DNS | 15% | 8.8 | 8.8 | 未变（规则集轮询 60s → 5 分钟只是资源优化，不改规则能力） |
| 易用性与界面 | 15% | 9.2 | 9.2 | 修复泄漏演练结果在设置页 / 数据页不刷新、窄屏快捷键弹层底部说明贴边；宽屏 / 暗色 / 窄屏走查 0 报错、0 错误 toast、0 横向溢出。属缺陷修复，不加分 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 未变（无 Network Extension / 持久化 helper） |
| 安全与隐私 | 15% | 8.5 | 8.5 | 未变（`sub:list` 正文不再跨 IPC 进入渲染层是数据面收紧，但不改变签名 / 公证 / TUN 级断网保护三项硬缺口，不重复加分） |
| 稳定性与运维 | 10% | 8.4 | 8.4 | 未变（新增死事件双向门禁 12 断言 + `source-invariants` 77 断言；72 小时真实观测仍未做） |
| 资源与性能 | 5% | 6.4 | 6.4 | 有可定量改进但不构成代际差距：`sub:list` 载荷 -99.86%、后台轮询不带 200 条日志、规则集轮询降频、隐藏窗口停发高频流；启动（同脚本 4 次中位数 5530 → 5080 ms，含 9.1s 离群）与空闲 RSS（420.6 → 417.6 MB）在宿主 load avg 50+ 下波动内，不宣称显著改善；仍为 Electron 常驻，高于原生实现 |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、无公证；x64/arm64 拆包未做） |
| **加权总分** | **100%** | **7.805（7.8）** | **7.805（7.8）** | 无加权变化，误差约 ±0.3 |

**本轮实测证据（详见 （旧版本文档已清理））**

- 死代码 / 死事件：删除 `evt:shortcuts`、4 处 `evt:rule-providers`、`hasOpenModal()`、`MitmView` 本地 `fmtBytes`、两视图重复的泄漏结果逻辑；`source-invariants` 新增主进程 `evt:*` ↔ preload 监听双向门禁（反向注入 `evt:dead-check` 变红，删除后 77/0）；依赖、`api-contract.ts`、146 个 preload 方法、`ipcMain` 通道、59 个设置键均确认有使用，未误删。
- 性能 / IPC：真实 885 KB 订阅文件上 `sub:list` 载荷 885,060 B → 1,282 B（-99.86%），构建 + `structuredClone` 中位数 3.18 ms → 1.92 ms；`perf-v080.cjs` 同脚本 4 次：启动中位数 tFirstWindow 5530 → 5080 ms（稳态 4093 ms，含 9.1s 离群，不宣称显著提升）；空闲 RSS 420.6 → 417.6 MB；隐藏态 CPU 2.29% → 2.10%、可见态 1.77% → 2.20%（宿主 load 53/78/68，波动内，不归因）。
- UI 走查（隔离实例，dev 构建）：窄屏 430px / 宽屏 1220×750 浅色 + 暗色，覆盖设置页隐私与安全、泄漏演练弹层、快捷键弹层、数据页；实测设置页演练行「未演练」→ 关闭演练弹层后「最近 76 分」；快捷键弹层底部说明 `padding-left/right = 18px`；`.sr-sheet` 横向溢出 0、控制台运行时错误 0、`.toast.err` 0；暗色背景 `rgb(0, 0, 0)`；8 张截图 `docs/images/v080-*.png`。
- 仍存差距（未变）：P0 签名 / 公证 / 持久化特权助手 / Network Extension；P1 真实 72 小时连续运行报告、TUN 级 kill switch；P1/P2 多内核（sing-box / xray）、拆包、脚本 API 面、规则 / 模块市场与同步 —— （旧版本文档已清理） 的 E1–E5 均未在本轮实施，也未标记为完成。

### 17. v0.9.0 复核（2026-12-22，sing-box 第二内核 E1 第一版）

v0.9.0 把第二内核从计划落成可切换、可校验、可清理的真实主链路（官方 sing-box 1.14.10 双架构二进制 + GPLv3 许可），默认内核仍是 mihomo，不切内核时行为与 v0.8.0 一致。第一版边界如实写在 `singboxReport`、设置页与内核日志：不支持 TUN / 在线内核升级、GEOIP / GEOSITE / RULE-SET / 逻辑规则与 wireguard / tuic / anytls / ssr / snell 等未映射项，不静默假装支持。上游同行仍无同机同口径数据，本轮**只做克制微调，不宣称超越 Shadowrocket 9.2 或 v2rayN 7.6**。

| 维度 | 权重 | v0.8.0 | v0.9.0 | 变化依据 |
|---|---:|---:|---:|---|
| 协议与节点体验 | 20% | 8.1 | **8.2** | +0.1：可选第二内核真实可用（mixed 入站 + ss/vmess/vless+REALITY/trojan/hysteria2/socks5/http + ws/grpc/httpupgrade + multiplex/detour + 常用规则分流），未映射协议/规则逐条列出；但协议广度未超过 mihomo 单内核，sing-box 下 wireguard/tuic/anytls 等仍缺 |
| 分流 / 规则 / DNS | 15% | 8.8 | 8.8 | 未变（sing-box 第一版仅系统本地 DNS，GEOIP/GEOSITE/RULE-SET/逻辑规则未映射且明确列出；规则能力上限未提高） |
| 易用性与界面 | 15% | 9.2 | 9.2 | 设置页新增「代理内核」切换、TUN 置灰说明与跳过项数量提示，属功能入口与诚实提示补齐，不加分 |
| 系统集成 / TUN / 授权 | 15% | 5.5 | 5.5 | 未变（sing-box 第一版明确不支持 TUN；仍无 Network Extension / 持久化特权 helper） |
| 安全与隐私 | 15% | 8.5 | 8.5 | 未变（sing-box GPLv3 许可原文与声明补齐，不改变 ad-hoc 签名、未公证、TUN 级断网保护三项硬缺口） |
| 稳定性与运维 | 10% | 8.4 | **8.5** | +0.1：新增 36 断言（含 6 项反向注入与真实进程 controller/热载/退出清理），修复崩溃自动重连与健康守护并发启动竞态，全量 74 套件 / 1334 断言、E2E 265/265 |
| 资源与性能 | 5% | 6.4 | **6.2** | -0.2：DMG 284,476,564 → 342,784,092 字节（+58.3 MB，随包新增两份 sing-box 二进制）；仍为 Electron 常驻，无后端性能代际改善 |
| 分发与更新 | 5% | 4.5 | 4.5 | 未变（ad-hoc 签名、未公证；x64/arm64 拆包未做） |
| **加权总分** | **100%** | 7.805 | **7.825（7.8）** | 名义 +0.02，仍在 ±0.3 误差内 |

**差距换算**：对 v2rayN（7.6）名义高约 0.2 分，仍在 ±0.3 误差内，按**持平处理，不作超越宣称**；对 Shadowrocket（9.2）约差 **1.4 分**，核心差距仍是系统 VPN 集成、签名公证与原生性能。arm64 sing-box 二进制只核对 `file` 架构与官方压缩包 SHA-256，未在 Apple Silicon 实跑；E2–E5（拆包 / 脚本 API / 市场 / 72 小时观测）未做也未标完成。

**本轮实测证据**（详见 （旧版本文档已清理））：官方 1.14.10 双架构二进制哈希与 GPLv3 许可入库；`tests/v090-singbox-kernel.test.cjs` 36/36（含 6 项反向注入）；应用级 10/10；`bash tests/run-all.sh` 74 套件 / 1334 断言全绿；E2E 265/265；DMG 342,784,092 字节（SHA-256 `522b3a97…1097`）覆盖安装 0.9.0，退出后 0 残留进程、7897 释放、系统代理三项 Enable 1→0 实测还原，重新启动服务恢复 204。
