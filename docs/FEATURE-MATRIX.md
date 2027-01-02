# iMrocket 功能矩阵

> 对应版本：v2.0.12（2027-01-02 稳定版冻结基线）。只记录仓库里已有实现与可复跑验证的能力；“规划中”表示尚未实现，不当作已有功能宣传。当前 Release 同时提供 macOS Universal、Windows x64、Linux x64 安装包，以及 Android / HarmonyOS 伴侣包。

## 一、内核与网络

| 能力 | 状态 | 实现位置 | 说明 |
| --- | --- | --- | --- |
| mihomo 内核 | ✅ | `src/main/kernel.ts`、`config-build.ts` | 默认内核，YAML 配置，预校验 `-t` 通过才落盘 |
| sing-box 第二内核 | ✅ | `src/main/kernel.ts`、`src/main/core-updater.ts` | JSON 配置，`check` 预校验；设置里一键切换，失败回滚 |
| 内核独立升级 | ✅ | `src/main/core-updater.ts` | 从上游 GitHub Releases 按架构挑包，SHA-256 校验，失败回滚 |
| TUN 模式 | ✅（macOS 真机验收） | `native/helperd.c`、`src/main/persistent-helper.ts`、`native/shell/Engine.swift` | 持久化 root 特权助手（一次授权后免密启停），pf 断网保护与系统代理漂移自愈；关闭 TUN 自动恢复进入 TUN 前的系统代理选择；mihomo 支持 mixed / mips / gVisor / system 四种 TUN 网络栈；高负载下瞬时控制器超时不误撤系统代理。Windows / Linux 代码保留，安装包待真机验收 |
| 系统代理防漂移 | ✅ | `native/shell/Support.swift`、`Engine.swift`、`src/main/sysproxy.ts` | 启动前快照原代理、退出还原、外部覆盖保护，异常退出自动还原网络；Windows 走注册表 / WinINET，Linux 走 GNOME gsettings |
| 订阅更新与筛选 | ✅ | `src/main/subscription.ts`、`src/main/streams.ts`、`src/worker/index.ts`（list-nodes） | 代理优先抓取、失败回退直连、退避重试、正则筛选、节点排序；原生壳未连接时也能浏览已导入节点，导入后首页 / 节点页立即刷新，点击自动连接并切换 |
| 单节点详情与编辑 | ✅ | `native/shell/AppUI.swift`、`native/shell/Engine.swift`、`src/worker/index.ts`（node-detail / node-update）、`src/main/node-edit.ts`、`src/renderer/src/views/NodesView.vue` | 原生详情卡片随侧边栏展开/收起自适应居中或底部形态；可编辑名称、服务器、端口、UUID/密码/用户名/加密/flow/传输、SNI、TLS、跳过证书校验、UDP、Tailscale Auth Key/Hostname/Exit Node/Control URL 与子网路由开关；写回订阅并热重载，改名同步引用；仅保留底部关闭入口；TLS 走 IP 且无 SNI 时告警并支持从节点名一键补全 SNI；详情页可复制分享链接并生成二维码（Electron 工具箱同样支持） |
| 订阅与单节点直接导入 | ✅ | `native/shell/AppUI.swift`（添加订阅表单）、`native/shell/Engine.swift`（import-sub --content）、`src/main/sub-ops.ts`、`src/main/subscription.ts` | 支持订阅链接、vless/vmess/trojan/ss/ssr/hysteria2/tuic/tailscale 等单节点分享链接与 Base64 内容；原生添加表单支持「从剪贴板粘贴」和「读取二维码图片」自动填入，后台自动识别类型并入库；不提供公开节点采集或节点池，节点仅来自用户主动添加的订阅与分享链接 |
| 协议覆盖 | ✅ 主流 | mihomo / sing-box | SS / SSR / VMess / VLESS / Trojan / Hysteria2 / TUIC / AnyTLS / WireGuard / AmneziaWG / ZeroTier / Mieru / Tailscale / Snell / SSH 等；Mieru 支持订阅配置与 `mieru://` 分享链接解析/回写；Tailscale 支持 YAML `type: tailscale` 与 `tailscale://` 链接，Auth Key 校验、节点单独托管持久状态目录与稳定 hostname、节点编辑与分享二维码；AmneziaWG / ZeroTier / Mieru / Tailscale 仅 mihomo（sing-box 跳过并给出原因） |

## 二、分流与规则

| 能力 | 状态 | 实现位置 | 说明 |
| --- | --- | --- | --- |
| 规则、策略组、全局路由 | ✅ | `src/main/subscription.ts`、`src/main/config-build.ts`、`src/main/ruletypes.ts` | 配置 / 代理 / 直连 / 场景四种全局模式；支持 USER-AGENT / URL-REGEX（MITM）、逻辑规则嵌套 PROTOCOL、extended-matching、pre-matching、no-resolve 等扩展参数 |
| 规则集（Rule Providers） | ✅ | `src/main/rule-provider.ts` | ETag / SHA-256 本地缓存，条件更新，失败保留旧缓存 |
| 规则测试 | ✅ | `src/main/rule-test.ts` | 单条规则命中推演 |
| 流量账本 Flow Ledger | ✅ | `src/main/flow-ledger.ts`、`FlowLedgerView.vue` | 连接结束按天 JSONL 落盘，域名 / 规则 / 订阅 / 节点 / 进程五维聚合，按进程下钻显示归因链，CSV/JSON 导出；原生壳常驻 worker 每秒轮询 `/connections` 结算并用 lsof 按源端口补进程归因（Studio 主进程检测采样锁自动去重） |
| 规则体检 2.0 | ✅ | `src/main/rule-audit.ts` | 用账本真实命中归因每条规则，给出 0 命中可删 / 顺序可疑 / 可合并建议；对未归因的高流量域名/进程给出候选规则推荐（仅推荐不自动写入）；一键清理前自动快照，可回滚 |
| 写操作审计 | ✅ | `src/main/audit-log.ts` | `audit-log.jsonl` 记录规则清理、快照回滚等写操作 |
| 配置快照与回滚 | ✅ | `src/main/snapshots.ts` | 关键写操作前自动留快照 |
| 场景（Wi-Fi / 网关自动切换） | ✅ | `src/main/net-scenes.ts` | 路由变化事件驱动 + 定时兜底复核 |

## 三、专业工具（按需工具箱）

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| URL / Header / Body 重写、Map Local | ✅ | 规则解析与热载；配置快照可回滚 |
| 脚本引擎 | ✅ | Worker 隔离 + 硬超时 + V8 内存上限，支持常见脚本 API 子集 |
| 模块（Module） | ✅ | 模块规则优先级最高，可解析并合并多个模块 |
| HTTPS 解密（MITM）与 Inspector | ✅ | 证书管理、连接查看、HAR 导出、cURL 复制、原字节重放 |
| DNS 进阶 | ✅ | fake-ip / DoH / 域名白名单 / 解析日志 |
| Hosts 自定义解析 | ✅ | 写入内核 hosts 配置 |
| 泄漏演练 | ✅ | DNS / IPv6 / WebRTC 等 6 项检查报表 |
| 网络时间线 | ✅ | 记录代理与网络状态变化事件 |

## 四、桌面体验

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 原生 SwiftUI / AppKit 常驻壳（macOS） | ✅ | 主窗口、菜单栏、内核生命周期、TUN 与代理守护均在原生层；主窗口/弹窗/设置页统一使用蓝底白火箭品牌 LOGO，菜单栏使用同形状火箭模板 + 连接态红焰；已移除旧版红色小飞机符号；状态栏弹层点开后展示全订阅 10 分钟内实测网速前 5（节点名、延迟毫秒、当前勾选），无有效结果时给出测速空态 |
| Windows / Linux 桌面端 | ✅ 安装包由原生 runner 构建并冒烟 | Electron 主窗口与高级工具箱；系统代理自动接管与还原；GitHub Actions 在 Windows / Ubuntu runner 构建 NSIS + zip 与 AppImage / deb / tar.gz，执行 `--smoke-test` / xvfb 启动检查后上传 Release；TUN 与各桌面环境交互仍需人工真机复核 |
| 跨平台应用内更新 | ✅ | latest.json 分平台资产；Windows zip 辅助脚本覆盖并重启，Linux AppImage 原位替换并重启；内核更新安装到用户目录并写指针 |
| 原生「连接」页 | ✅ | 直读内核 `/connections`：规则命中、节点链、进程、上下行；搜索、单条断开；规则编辑弹窗可选匹配方式（域名后缀/精确域名/域名关键字/IPv4/IPv6/进程名）与去向（代理/直连/拦截），支持命中自定义规则时直接改去向，保存后置顶热载，重建失败完整回滚；原生订阅弹窗统一随侧边栏自适应 |
| ⌘K 命令面板 | ✅ | 模糊搜索页面 / 节点 / 开关 / 模式并一步执行 |
| 首页 | ✅ | 连接开关、实时速率曲线、出口 IP/TUN 标签、原生网络测速卡、智能选优与健康自愈双卡；「当前运行」采用 Apple 设置风格的原生分组卡片，上行展示当前节点（名称 / 锁定或自动选择 / 实测延迟），下行三列展示路由模式、订阅节点数与本地端口；不做彩色数据瓦片看板，不重复放置服务器节点列表，节点统一收进节点页 |
| 节点页（有效有网速节点） | ✅ | 承接原首页服务器列表：汇总主策略组及所有子策略组/订阅的叶子节点，与状态栏弹层共用 `allLeafProxyNames` + `resolveFreshDelay`，跨全部订阅扁平展示当前有实测延迟（10 分钟内实测缓存或同样新鲜的内核 history 且延迟 > 0）的有效节点，按延迟排序，不按订阅分组；顶部显示「当前有网速 N 个 / 共 M 个」，提供「显示全部」切换查看未测通/无速度节点（灰色弱化、显示 `-- ms`），避免误以为测速结果丢失；支持搜索、单测/「全部测速」（可取消并显示进度）、切换、锁定、节点详情编辑、更新全部订阅；冷启动连接后自动测速、每 2 分钟复测刷新 |
| 订阅节点明细（展开/收起） | ✅ | 订阅页头部提供「全部测速 / 全部更新 / 添加」，边栏收起（紧凑模式）时只显示圆形图标按钮并通过 `.help` 提供悬停文字提示，边栏展开时显示图标 + 文字；每条订阅卡片提供「测速」单组测速（显示 done/total 与停止），展开明细每行提供显式「测速」单节点测速；节点支持切换、节点详情与编辑、复制名称；节点较多时分批展开；测速结果逐节点回写时效缓存并同步节点页展示 |
| 网络测速（原生首页） | ✅ | `native/shell/AppUI.swift`、`Engine.swift`、`Support.swift`（`SpeedHistoryStore`）、`src/worker/index.ts`（speedtest）、`src/main/speedtest.ts`、`tests/native-speedtest.test.cjs` | 首页原生分组卡提供「代理测速」（经当前混合端口 CONNECT 隧道）与「直连测速」（绕过系统代理），同时显示延迟 / 抖动 / 下载 / 上传 Mbps / 边缘节点 / 耗时（结果内保留出口 IP）；主端点 `speed.cloudflare.com` 返回 403 人机校验或失败时自动切备用线路（CacheFly 5MB 静态文件 + httpbin 上传，结果标记 `fallback` 并在界面显示「备用线路」），自定义 baseUrl / `IMROCKET_SPEEDTEST_BASE` 默认不访问外部备用；历史最多 30 条写入 `speed-history.json`，首页展示最近 3 条并可清空；控制路由 `/speedtest?via=proxy\|direct`；worker 强制代理模式端口校验，支持超时 110s 独立慢速队列 |
| 测速与选网时效性 | ✅ | 批量测速独立并发队列，不阻塞引擎队列和切换节点；成功即刷新带时间戳的缓存，失败/超时立刻清掉旧正缓存（守卫、单测、批量、自动选优、后台抽测统一走同一套缓存回写）；当前出口每 30 秒实测，存活变慢按 60 秒复评并做防抖切换，无响应立即撤系统代理并在 TUN 下先尝试切到实测可用节点，找不到活节点再走 2 次确认关 TUN 保网络的兜底；固定节点保持锁 IP 语义，失效时先撤代理、恢复后自动接回；节点页只认带新鲜时间戳的延迟，旧缓存/旧 history 正值不再冒充当前有速度；订阅分组优先读本地 node-sub-map 映射，单组 / 全部测速在订阅列表加载后即可启动，不依赖内核 /proxies 大响应或冷启动 worker |
| 紧凑悬浮底栏 | ✅ | 滚动收缩为首页图标胶囊（仅图标不显示文字），回顶展开（AppKit `boundsDidChange` 驱动） |
| 应用内更新 | ✅ | 设置 →「应用更新」：检查 GitHub Releases → 应用内下载并校验（SHA-256 + codesign + 包 ID + 版本号）→ 备份旧版 → 替换 → 自动重启 |
| 全局快捷键 | ✅ | Carbon `RegisterEventHotKey` |
| 单实例锁 | ✅ | 同机只允许一个实例运行，重复启动唤起已有实例 |
| 深色 / 浅色外观 | ✅ | 固定跟随系统浅色/深色，语义化 token，不提供自定义配色 |
| 长稳采样（原生壳） | ✅ | `native/shell/Support.swift` `SoakStore`、`native/shell/Engine.swift` 60s 定时器 | 原生壳常驻即写入 `soak-stats.json`（与 Electron `soak.ts` 同 schema，原子写 0600，72h / 4320 条窗口，损坏自动恢复），`npm run soak:report` 可直接读取 |

## 五、自动化与开放能力

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 本地 MCP Server | ✅ | 17 工具 / 2 资源 / 4 提示词；含 `imrocket_policy`（读写智能选优策略，写需 confirm 且不解锁固定节点）、`imrocket_import_source`（带 confirm 导入订阅/节点来源，不内置抓取或免费节点池）、`imrocket_flow_query`、`imrocket_rule_attribution`、`imrocket_audit_log`，打包态原生壳下也可用 |
| `imrocket` CLI | ✅ | 与 MCP 共用 worker 能力 |
| URL Scheme | ✅ | `imrocket://` 动作（连接、选节点、加订阅、切路由、配色等），同时兼容历史 deep link 前缀 |
| 本地 HTTP 控制接口 | ✅ | Unix Socket 控制面：`/status`、`/show`、`/quit`、`/app-update`、`/speedtest` 等 |
| 健康自愈 | ✅ | 体检 → 修复 → 反馈闭环 |
| 局域网伴侣 iMrocket Link（iOS / Android / HarmonyOS） | ✅ | iOS：SwiftUI 伴侣；Android：原生 WebView 壳 + 证书指纹固定签名 APK；HarmonyOS：ArkTS Stage 工程（caPath 精确信任锚）编译产出 unsigned HAP（需华为签名安装）。共用 `mobile/shared/www/` 界面，HTTPS + 证书指纹固定 + Bearer 鉴权，支持状态 / 节点 / 模式 / 体检 / 自愈 |

## 六、已知边界与路线图

| 项 | 状态 | 说明 |
| --- | --- | --- |
| Developer ID 签名与公证 | ⚠️ 未做 | 当前为 ad-hoc 签名，首次打开需在「隐私与安全性」放行；没有付费 Apple 开发者证书 |
| 系统级 VPN（Network Extension） | ⚠️ 未做 | TUN 通过管理员授权助手 + pf 实现，不是 NEPacketTunnelProvider |
| 多内核并行 | 🚧 未实施 | 评估结论：短期不做并行，保留双内核单活一键切换与协议能力检测 |
| 72 小时真实长稳样本 | 🚧 待积累 | 采样器已接入原生常驻壳，真实 72h 样本随日常运行自动积累；目前尚无连续 72h 实测结论，见 `docs/SOAK-72H-STATUS.md` |
| Windows / Linux TUN 模式 | ⚠️ Windows 已接入待真机复核；Linux 暂未开放 | Windows 通过 UAC 提权隐藏包装器 + wintun.dll 托管 mihomo / sing-box，启动校验真实 TUN 虚拟网卡，退出/崩溃清理内核；Linux 仍使用系统代理。pf 断网保护仅 macOS 提供 |
| 自定义外观配色 | ✅ 已收口 | 产品固定跟随系统浅/深色，不提供自定义配色；旧配色入口返回明确不支持提示，文档不再宣传 |
| WebDAV 加密备份 | ✅ | `src/main/webdav.ts` + 设置页「WebDAV 加密备份」：用户自带 WebDAV 地址/账号/应用密码，强制至少 6 位备份口令，本机加密后 PUT 上传、GET 下载并复用备份恢复确认流程；`tests/webdav.test.cjs` 实测 Basic Auth / MKCOL / PUT / GET / 超限 / 加解密 |
| 端到端加密云同步（iCloud / CloudKit） | 🚧 需 Apple 账号 | 当前不做自有云同步宣传；可用 WebDAV 加密备份自行同步 |
| Windows / Linux 桌面版 | ✅ 已发布 / ⚠️ 人工复核边界 | 安装包由 CI 原生 runner 构建并上传当前 Release；Windows TUN（UAC + wintun.dll）与 Linux GNOME 系统代理等桌面交互未在真机人工复核前不宣称全部通过 |
| Android / HarmonyOS 设备级 VPN | 🚧 未做 | 当前发布的是局域网伴侣 iMrocket Link（Android 签名 APK 已编译、HarmonyOS unsigned HAP 已编译）；设备级 VPN 需要各平台 VPNService / VpnExtensionAbility 与分发签名，见 `docs/CROSS-PLATFORM.md` |
| 长尾协议（Juicity / Brook 等） | ⛔ 随包内核无出站 | ZeroTier / Mieru / Tailscale 已接入（订阅识别、校验、mihomo 配置实测、节点编辑，Tailscale 另支持分享链接与二维码）；Juicity / Brook 当前随包 mihomo / sing-box 无对应出站，导入时明确提示并跳过，不伪造支持 |

## 七、验证与质量门禁

- 测试套件集中在 `tests/`，单文件独立运行，`tests/run-all.sh` 全量门禁 130 个套件（含文档一致性 `docs-consistency` 与 P0 稳定性 `p0-stability`）。
- 隔离真机 E2E（临时 userData + 动态端口，不碰正在运行的代理）：`tests/e2e-flow-ledger.cjs`（流账本 / 体检 / MCP 闭环）、`tests/e2e-quit-cleanup.cjs`、`tests/e2e-kernel-update.cjs` 等。
- 原生层 Swift 离线单测：`tests/native-shell-tests.swift`（148 项，含应用自更新与 release 清单、本机代理回退及旧快照 127.0.0.1:10808 清空 9 项）；原生壳静态与集成约束：`tests/v150-native.test.cjs`。
- 前端国际化：`tests/i18n-full.test.cjs`（中英切换不残留未翻译文案）。

## 节点锁定

- 手动选择具体节点即锁定固定 IP，锁定状态在首页当前节点后、节点页与托盘可见（「已锁定 … 不会随网速自动切换；点击解除锁定」），支持一键解除恢复智能选优；进入设置页或重载配置不会误解锁。
