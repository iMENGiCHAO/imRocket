# 工程审计与修复记录（2027-01-02，v2.0.12）

> 范围：macOS 原生壳（`native/shell/`）、Electron 高级工具与控制通道（`src/main/`）、本地 MCP（`resources/bin/imrocket-mcp.cjs`）、跨平台脚本与文档。
> 原则：只记录源码/测试/真机可复核的事实；未做真机验证的平台明确写边界，不用“已支持”掩盖未验证。

## 1. 结论摘要

- **节点板块“只显示几个节点”的根因不是没测速，而是取数口径割裂**：节点页原先只取主策略组 `PROXY` 的直接叶子，状态栏弹层只取本会话 `pickDelayCache`，两处各自实现延迟新鲜度判断。现已统一为 `allLeafProxyNames`（全部分组/订阅叶子）+ `resolveFreshDelay`（10 分钟内实测缓存与内核 history 取较新者），节点页、订阅展开、状态栏前五消费同一份数据。
- **状态栏点开显示网速前 5**：弹层过滤 `delay > 0`，按延迟升序取前 5，显示节点名、真实毫秒数、当前节点勾选；无 10 分钟内有效结果时给出“打开主窗口测速”的明确空态，不再拿无速度节点凑数。
- **AI 智能体能力补齐**：MCP 从 15 个工具扩到 17 个，新增 `imrocket_policy`（读取/配置组内与跨组智能选优，写操作必须 `confirm: true`，固定节点时不自动解锁/切换）与 `imrocket_import_source`（带 `confirm: true` 导入订阅 URL、单节点分享链接或 Base64 内容并热应用）。macOS 原生控制 Socket 与 Electron 控制通道（Windows/Linux）均接线。
- **免费节点边界**：应用不恢复手动免费节点池，也不内置网络爬取；智能体可自行检索公开节点后通过 `imrocket_import_source` 显式导入，工具说明与文档保留公开免费节点的稳定性/隐私/合规风险提示。
- **文档漂移修正**：`docs/USER-GUIDE.md` 中“12 个工具”“纸飞机图标”“v1.4.0 MCP”等过时描述已更新为当前 17 工具与品牌火箭状态图标；README、功能矩阵、文档一致性门禁同步为 `17 工具 / 2 资源 / 4 提示词`。

## 2. 本轮修复明细

| 问题 | 根因 | 修复 | 验证 |
| --- | --- | --- | --- |
| 节点板块只展示少量节点、与其他板块数据不互通 | `fetchNodeGroups` 用 `primaryLeaves`（只取主组直接成员），`fetchNodes` 只读 `pickDelayCache`，且各自判断 history 新鲜度 | 新增 `allLeafProxyNames(dict:primaryOrder:)` 汇总所有策略组/订阅叶子并补顶层真实节点；新增 `resolveFreshDelay` 统一 10 分钟新鲜度；节点页 `allLeaves`、订阅未映射节点归入“其他节点”、状态栏 `fetchNodes` 全部改用统一集合 | `swiftc -typecheck` rc=0；`tests/smart-pick-freshness.test.cjs` PASS=69 FAIL=0 |
| 状态栏弹层显示无速度节点/数量不符 | 弹层直接 `prefix(6)` 全量节点，未过滤延迟 | `topNodes = model.items.filter { ($0.delay ?? 0) > 0 }.prefix(5)`，显示 `N ms` 与空态提示 | 同上结构断言；真机安装后通过状态栏弹层核对（见第 5 节） |
| 智能体不能配置选网策略/导入节点来源 | MCP 与原生/Electron 控制通道只有连接、模式、选节点、测速等路由 | 新增 `/policy`、`/import` 路由与 MCP 工具；策略写入仅改 `smartPickGroup`/`smartPickCross`，固定节点时只保存不改出口；导入复用应用既有 `addSubscription`/`addSubscriptionPayload` 链路并热应用 | `tests/v110-mcp.test.cjs` PASS=43；`tests/v130-agent.test.cjs` PASS=15 |
| 文档残留旧工具数与旧品牌文案 | 历史文档节未随工具扩容和新品牌更新 | 更新 README/FEATURE-MATRIX/USER-GUIDE；`docs-consistency` 门禁从 15/2/4 升到 17/2/4 | `tests/docs-consistency.test.cjs` PASS=9 FAIL=0 |
| Windows/Linux 智能体新能力缺失 | Electron 控制服务未接 policy/import，仅 macOS 原生壳实现 | `ControlDeps` 增加 `getPolicy/setPolicy/importSource`，`parseControlRequest` 与 `handleControlRequest` 支持 `/policy`、`/import`，`buildControlDeps` 在 Electron 主进程接线 | `npm run typecheck:node` rc=0；`tests/v130-agent.test.cjs` 控制通道 policy/import 用例通过 |
| 节点名重复显示两枚国旗、部分地区无旗帜 | 节点名自带国旗 Emoji，界面又叠加 NodeAvatar / 国旗图标；地区映射缺少捷克、新西兰等 | 新增 `XTheme.displayNodeName` 去掉名称开头国旗，节点列表、订阅节点行、节点详情、首页当前节点卡、状态栏前五统一复用；补齐捷克、新西兰等常见地区旗帜映射 | `tests/smart-pick-freshness.test.cjs` PASS=69 FAIL=0；实机节点页/状态栏/首页截图核对 |

## 3. 全仓审计结果

### 3.1 业务 bug 与数据链路

- 已修复：节点页/状态栏数据源割裂、无速度节点进入状态栏、跨平台控制通道新能力缺口。
- 已复核：`startDelayTest` 逐节点失败调用 `invalidatePickCache`，`testSingleDelay` 失败同时触发当前节点守卫；`updatePickCache` 对失败探测清理旧正缓存；节点页默认仅展示 10 分钟内 `delay > 0`，全部视图对无速度节点灰色弱化并显示 `-- ms`。
- 已知设计约束（非 bug）：`pinnedNode` 只能由用户显式解除；策略开关保存不解除锁定，避免“开智能选优导致 IP 漂移”。

### 3.2 伪功能 / 半成品检查

- 主窗口（原生 SwiftUI）：连接、订阅、节点、规则、连接面板、设置、测速历史、MCP 入口均走真实原生/worker/内核链路；本轮节点页与状态栏为真实数据链路，不是静态占位。
- 高级工具窗口（Electron Studio）：`src/main/index.ts` 与 `src/renderer/src/views/*` 为实际 IPC/控制器/账本实现；本轮补齐 policy/import 控制路由，未新增无后端承接的占位按钮。
- 未完成/需如实标注的边界：
  - **Android**：已真实构建签名 APK 并通过 PinTrust JVM 单测，但当前无 Android 真机/模拟器，未做真机安装运行验证。
  - **HarmonyOS**：已用 Huawei CLI 真实编译产出 HAP，但未配置华为签名、无真机，未做真机安装运行验证。
  - **Windows/Linux**：由 GitHub Actions 目标 runner 构建并冒烟；本轮新增控制能力需随 CI 重打包；TUN 真机人工验证未在 Windows/Linux 设备上完成。
  - **72 小时长稳**：`docs/SOAK-72H-STATUS.md` 仍保持“待积累”，没有把短时采样写成 72h 通过。

### 3.3 冗余、废代码、临时文件与过时信息

- `tsconfig.node.tsbuildinfo`、`tsconfig.web.tsbuildinfo`、`dist/`、`build/`、`out/` 均为 `.gitignore` 覆盖的本地产物，未入库；仓库根目录未发现 `*.tmp`、`*.bak`、`*.log`、`.DS_Store` 等未清理临时文件。
- `native/menubar.swift` 与 `resources/bin/imrocket-menubar` 是 Electron 原生菜单栏伴侣（`src/main/menubar.ts` 调用），不是当前 macOS 原生壳的托盘实现；保留但文档已纠正“纸飞机”过时描述，状态图标统一为品牌火箭资源。
- `scripts/bench-baseline.cjs`、`scripts/perf-v080.cjs`、`scripts/perf-sub-list.cjs`、`scripts/perf-bench.cjs` 等为手工性能复现脚本，未被 npm 脚本或 CI 默认调用，保留用于回归测量，不在产品运行时加载。
- `CHANGELOG.md` 顶部已说明更早的 `free-pool`/采集源记录为历史日志，当前版本不再提供；README/功能矩阵/用户指南不再出现免费节点池功能宣传。

### 3.4 底层业务逻辑与资源优化

- 合并重复的新鲜度判断到 `resolveFreshDelay`，避免节点页与弹层对同一节点给出不同延迟结论。
- 状态栏弹层仍保持“仅在打开时拉一次节点、关闭释放视图树、不轮询”的低功耗行为；新增前五过滤在内存中对已取回列表完成，无额外网络/内核请求。
- 批次测速失败清缓存、节点页默认只展示实测可用节点、2 分钟界面刷新与 3 分钟守卫复评均沿用既有节流，不引入常驻测速风暴。
- **实机复验修复的节点页卡死**：`collectProxyLeaves` 用数组 `contains` 给上千节点去重，`allLeafProxyNames` 汇总全部策略组时退化为平方级比较，导致节点页长期停在“正在同步 0/0”。改为共享 `Set<String>` 做 O(1) 去重，并增加门禁断言防止再次引入数组线性查重。

### 3.5 外部参考评审（glash）

对照公开仓库 `https://github.com/gangz1o/glash` 的 README、`internal/autoswitch`、`internal/mcp` 与 `internal/config/autoswitch.go` 后，按“先验证是否适合本产品再吸收”的原则处理：

- **值得借鉴且与本项目方向一致**：
  1. 智能选路不能只看延迟，应把出口 IP 风险分纳入评分，并用最小分数差、切换冷却、连续确认避免频繁换出口；当前 iMrocket 已有 10 分钟时效、22% 质量分滞回、连续两轮确认和慢节点 40% 加速阈值，后续可在现有 `SmartNodeScorer` 上增加可选的出口纯净度维度。
  2. MCP 写操作分级授权、写前预检、配置快照与回滚、持久审计日志；当前 iMrocket 已有 `confirm: true` 高风险确认与 Electron 侧本地审计，本轮新增的策略/导入写操作后续应统一纳入跨端审计与快照回滚。
  3. 订阅融合、节点清洗过滤、远程规则库检索、跨端加密同步适合作下一阶段独立能力，不应塞进当前稳定版收尾。
- **不直接照搬**：
  - glash 是纯 Go 控制面 + Web 控制台，iMrocket 是 macOS 原生 SwiftUI 壳 + Electron 高级工具 + 多端构建；语言和发布链路不同，直接移植代码会引入双栈维护成本。
  - 出口 IP 风控需要切换节点并请求第三方探测服务，会改变出口并产生隐私/稳定性风险，必须做成显式开启、可关闭、隔离探测通道后再上线，不能默认开启。
  - 本轮不新增依赖、不复制外部代码，只吸收可验证的工程约束；上述后续项在独立分支验收后再进入版本。

## 4. AI 智能体能力清单（本轮后）

- 只读：`status`、`list_nodes`、`diagnose`、`test_delay`、`node_health`、`flow_query`、`rule_attribution`、`audit_log`、`policy`（不带开关参数）。
- 控制（写前需 `confirm: true` 的按工具 schema 执行）：`connect`、`disconnect`、`set_mode`、`select_node`、`pick_fastest`、`autoheal`、`policy`（带 `smartPickGroup`/`smartPickCross`）、`import_source`。
- 安全边界：仅本机 Unix Socket（目录 0700 / socket 0600，无 TCP），不读取订阅链接与节点密码；策略写入不解锁固定节点；来源导入不自动执行抓取，第三方公开节点风险提示随返回附带。

## 5. 本轮验收记录

- **类型与静态检查**：`swiftc -typecheck native/shell/*.swift` rc=0（`/tmp/imr-typecheck-build9.log`）；`npm run typecheck` rc=0；`npm run lint` rc=0。
- **全量测试门禁**：`bash tests/run-all.sh` 130 个套件全部通过：`SUITES_FAILED=0 ASSERT_TOTAL=2311 FULL_RC=0`（`/tmp/imr-full-test-build9-rerun.log`）。首轮 129/130 通过，唯一失败是 `v171-xig-native.test.cjs` 仍在匹配已删除的旧 `ensureItem` 延迟赋值文案；已改为断言 `resolveFreshDelay` 与 `now - ht < 600` 的 10 分钟新鲜度约束，单跑 `PASS=34 FAIL=0` 后重跑全量通过。
- **定向证据**：`smart-pick-freshness` PASS=69 FAIL=0（全订阅节点汇总、10 分钟新鲜度、状态栏前五、policy/import、Set 去重、国旗去重）；`v171-xig-native` PASS=34 FAIL=0；`v150-native` PASS=69 FAIL=0（含 Swift 原生离线单测）；`v110-mcp` PASS=43 FAIL=0；`v130-agent` PASS=15 FAIL=0；`docs-consistency` PASS=9 FAIL=0。
- **构建与本机实机验收**：原生壳 universal（`x86_64 arm64`）重编并打包 `dist/iMrocket-2.0.12-universal.dmg`（348,901,711 B，sha256 `38762ab8c370c97a60a4a6600efa10ada123d2735530ad2b6cfe039f2aeee38d`，`hdiutil verify` VALID）；`build/native-shell/iMrocketNative` sha256 `01c3f8e94e4fcb82c2c2ba6e825d7ba601ee4496585ee52a01affd7d06482b91`；覆盖安装 `/Applications/iMrocket.app` 后包内原生壳 sha256 `821e7b0bade71e1dbff811395cb5c5c6a56883f4435d543cb9dd944cd0add3fd`，`codesign --verify --deep --strict` rc=0，版本 2.0.12、`x86_64 arm64`。`scripts/verify-live-mac.sh` PASS=8 FAIL=0；真机节点页 AX 显示“全部订阅 · 当前有网速 2 个 / 共 1163 个 · 最快 224 ms”，列出法国01 224ms、美国242 1202ms；状态栏弹层显示“网速前 5 · 10 分钟内实测”法国01 239ms / 美国242 1202ms。控制通道 `/quit` 后 `scutil --proxy` HTTP/HTTPS/SOCKS Enable 全 0，无 `iMrocketNative` / `mihomo` 残留，用户设置已恢复为 `wideLayout=false, theme=light, sysProxyOn=false`。
- **截图与文档**：用已安装 build9 应用在真机连接状态捕获 14 张真实界面图（13 张宽屏/紧凑/深色 + 1 张状态栏弹层）归档 `docs/images/v2-*.png`，`v2-banner.png` 同批重合成；README / CHANGELOG / FEATURE-MATRIX / USER-GUIDE / SCREENSHOTS / STABLE-BASELINE 已同步。
- **GitHub 提交与 Release 发布**：`main` 推送 build9 构建提交 `f2fe2d7` 与发布记录文档提交，`v2.0.12` 标签移动至最终 build9 提交（未新建 tag、未改版本号）。首次 `gh release upload` 因外层 240 秒超时中断导致旧 DMG 资产被移除，随后重新上传并在 Release API 核对 `iMrocket-2.0.12-universal.dmg` 为 348,901,711 B；CI `release-desktop.yml` run `53308823026` 的 `build-windows`、`build-linux`、`finalize-manifest` 全部 success，Windows/Linux 五个安装包已刷新；通过 Release API 读取 `latest.json` 核对 version=2.0.12、tag=v2.0.12，darwin / win32 / linux 的 sha256 与文件大小均为本轮构建（darwin `38762ab8…ee38d`、win32 `2ce19233…1198`、linux `91e6a526…d363`）。
- **边界如实说明**：Android APK 与 HarmonyOS HAP 为同一代码基线构建，无 Android/HarmonyOS 真机，HAP 未签名（需华为账号签名）；Windows/Linux 包由 CI 构建并做打包冒烟，未做实体机 TUN 人工验收；macOS 72 小时长稳未跑。
