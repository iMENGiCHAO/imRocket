# iMrocket v2.0.12 稳定版冻结基线

> 冻结日期：2026-12-31；版本：**v2.0.12**；稳定版代码提交：`main` 当前提交（含 2027-01-01 旧节点池清理收尾，以 `git log -1` 为准）；本机已安装：`/Applications/iMrocket.app`（Universal，x86_64 + arm64）。

## 1. 冻结规则（以后按这个来）

- **版本冻结**：`2.0.12` 是当前唯一稳定版；未经用户明确书面指令，不执行 `version:bump`、不升级版本号、不新建其他版本标签，也不把旧版本包重新上传。
- **文档以本文件为准**：旧版本专项报告已清理，只保留与当前稳定版相关的文档；过期描述（旧版本号、旧安装包下载、旧 TUN/性能结论）不得再改回去。
- **发布范围**：当前 GitHub Release 提供 macOS Universal DMG、Windows x64（NSIS + zip）、Linux x64（AppImage / deb / tar.gz）、Android APK、HarmonyOS HAP 与 `latest.json`。Windows / Linux 由 GitHub Actions 目标 runner 构建并做启动冒烟，TUN 等仍需目标平台真机人工复核；Android / HarmonyOS 尚未真机安装验证，边界见 [CROSS-PLATFORM.md](CROSS-PLATFORM.md)。
- **验收纪律**：任何改动先跑门禁与实机检查，不合格不发布；交付只写真实跑过的命令、日志、测试结果。

## 2. 本版实机验收记录（2026-12-31）

- **固定节点锁 IP**
  - 首页当前节点提示：`已锁定 <测试固定节点>，不会随网速自动切换；点击解除锁定`（测试节点为手动导入的本地测试节点）。
  - 固定后在界面上实际点击底部「设置」入口进入设置页，`settings.json` 的 `pinnedNode` 仍为该测试固定节点，没有误解锁。
  - 固定期间切换 TUN 开/关、重启应用后锁定状态保持。
- **守护误撤系统代理修复**
  - 原逻辑控制器首次超时即还原系统代理；现改为仅在内核进程确认不存在或连续失败确认（存活进程 3 次 / 进程消失 2 次）后才动系统代理。
  - 实测开启连接期间 `sysProxyActive=true` 保持。
- **TUN 开 / 关**
  - 开启：`ok=true`，`tunActive=true`，单次代理 `curl` 返回 `204`，日志 `tun: enabled ok`。
  - 关闭：`ok=true`，恢复普通内核，日志 `tun: pre-tun system proxy re-applied ok=true`，状态 `sysProxyOn=true / sysProxyActive=true`，不再出现关掉 TUN 像断网。
  - 本次高负载宿主下内层计时：开 18.75s、关 9.77s（详见 [TUN-ACCEPTANCE.md](TUN-ACCEPTANCE.md)）。
- **首页「服务器」最快 6 条（历史记录，该首页区块已于 2027-01-01 移除，现由节点页承接）**
  - 当时的验收标题：`最快 6` / `按实时延迟从所有分组中选出最快的 6 个节点`；现节点页汇总全部订阅有效节点，状态栏弹层展示网速前 5。
  - 配置剔除实验性 MASQUE/AmneziaWG 引用并裁剪空策略组，`config.yaml` 中引用为 0。
- **资源占用（10 秒采样）**
  - 原生壳：CPU 增 0.26s / 10s（约 2.6% 单核），RSS 约 118MB；mihomo：CPU 增 0.10s / 10s（约 1%），RSS 约 96MB；采样时宿主 load average 约 200。详见 [PERFORMANCE.md](PERFORMANCE.md)。
- **回归测试**
  - `npm run typecheck:node` rc=0；
  - `node tests/group-params.test.cjs` PASS=21 FAIL=0；
  - `node tests/parity-batch.test.cjs` PASS=6 FAIL=0；
  - `node tests/node-pin.test.cjs` PASS=19 FAIL=0；
  - `node tests/health-guard.test.cjs` PASS=15 FAIL=0；
  - `node tests/tun-guard.test.cjs` PASS=30 FAIL=0；
  - `node tests/proxy-guard.test.cjs` PASS=16 FAIL=0；
  - `node tests/lifecycle-guard.test.cjs` PASS=5 FAIL=0；
  - `npm run typecheck`（主进程 + 渲染层）rc=0；
  - `npm run lint` rc=0（`src/main/subscription.ts` 的 `prefer-const` 告警已处理）；
  - `node tests/docs-consistency.test.cjs` PASS=9 FAIL=0、`node tests/native-soak-cards.test.cjs` PASS=9 FAIL=0、`node tests/hardening.test.cjs` PASS=21 FAIL=0。
- **重新打包与安装（2027-01-01 最新构建）**
  - 重新编译原生壳并用 `electron-vite build`、`electron-builder --mac --universal --dir`、`package-native-app.cjs` 完成 Universal 打包与签名，`codesign --verify --deep --strict` 通过，`hdiutil verify` VALID。
  - 产物：`dist/iMrocket-2.0.12-universal.dmg`，大小 `348631540` B，sha256 `52ec91fa52ba08ba9a5030d1a72cbe2d0ffccf5045beb93547eec7e7912cddc1`。
  - 已替换安装到 `/Applications/iMrocket.app`：版本 2.0.12 Universal，外层 `iMrocketNative` 为 `x86_64 arm64`，sha256 `ab7393d356fef5424676df3c3bdf77fdc6b777e84f12dcfa9e0171cab8ac6606`；包内 `Contents/Resources/bin/imrocket-worker.cjs` 与仓库 `resources/bin/imrocket-worker.cjs` sha256 一致：`0a104bb1461a8f20d951a1e987eb7cdb6a4980354077b4eff83b71b71a33a94f`。
  - 真机隔离数据实测（旧固定节点/旧节点池迁移）：日志 `migrate: removed legacy free-pool subscription (1 entry)`、`migrate: removed legacy settings.freePool`、`migrate: free-pool cleanup rebuild ok=true`，`/status` 返回 `ok=true, coreRunning=true, node=UserNamedNode, pinnedNode=""`；仅按 `id=free-pool` 识别旧订阅，同名的用户自建订阅保留。人为注入 `GhostNode` 固定节点后日志 `pin: cleared stale pinnedNode GhostNode`，`settings.json` 的 `pinnedNode` 被清空并恢复自动选优。
  - 旧用户数据清理：本机 `~/Library/Application Support/iMrocket/` 中陈旧 `config.yaml.bak`、`config.json`、`config.json.bak` 已删除，当前 `config.yaml` 无旧节点名；`node-quality.json` 中旧节点质量缓存已剔除（2125 → 264 条）。历史日志与 `timeline.json` 仍保留旧事件文本，不参与配置生成与选优。

## 3. 本次清理记录（不要回流旧文件）

- **删除的过时文档**：`docs/ARCHITECTURE-AUDIT-2026-12-29.md`、`docs/DETERMINISTIC-AUDIT-2026-12-30.md`、`docs/HIG-LAYOUT-AUDIT.md`、`docs/MULTI-KERNEL-FEASIBILITY.md`、`docs/STABILITY-AUDIT-2026-12-29.md`、`docs/benchmarks/EXTREME-REFACTOR-REPORT.md`、`docs/video/README.md`（内容已被当前稳定版文档替代或不再适用）。
- **同步更新的文档**：`docs/ARCHITECTURE.md`、`docs/USER-GUIDE.md`、`docs/FEATURE-MATRIX.md`、`docs/CROSS-PLATFORM.md`、`docs/STABLE-BASELINE.md`、`CHANGELOG.md`、`README.md`、`tests/docs-consistency.test.cjs`、`.agents/skills/imrocket-iteration/SKILL.md`。
- **重写为当前版本的文档**：`docs/PERFORMANCE.md`、`docs/TUN-ACCEPTANCE.md`、`docs/SOAK-72H-STATUS.md`、`docs/VERSIONING.md`、`docs/CROSS-PLATFORM.md`、`docs/FEATURE-MATRIX.md`、`README.md`、`CHANGELOG.md`、`.agents/skills/imrocket-iteration/SKILL.md`。
- **本地清理**：旧版本 DMG（`dist/iMrocket-2.0.1-universal.dmg`、`dist/iMrocket-2.0.7-universal.dmg`）、根目录生成物 `index.js`、`tsconfig.*.tsbuildinfo`、旧 `out/`、旧 `build/native-shell/`、旧构建中间目录；本地过期分支 `backup/pre-rebase-ui-sprint`、`backup/pre-slim-ca070fa`、`fix/2.0.1-perf-flow` 已删除（历史保存在 reflog/远端不可见，仓库只保留 `main`）。
- **GitHub 清理**：`v2.0.12` 标签与 Release 重新指向当前稳定版提交；Release 下架的旧资产：`iMrocket-2.0.12-linux-amd64.deb`、`iMrocket-2.0.12-linux-x64.tar.gz`、`iMrocket-2.0.12-linux-x86_64.AppImage`、`iMrocket-2.0.12-win-x64-setup.exe`、`iMrocket-2.0.12-win-x64.zip` 以及旧提交构建的 `iMrocket-2.0.12-universal.dmg`、`latest.json`；重新上传当前稳定版 Mac Universal DMG 与对应 `latest.json`。

## 4. 旧节点池清理收尾复验（2027-01-01）

- **代码收尾**：JS 迁移限制为只按 `id === 'free-pool'` 过滤并在 `subscriptions.lock` 锁内落盘，迁移后删除旧配置与 `.bak` 并重建；新增 `extractConfigNodeNames()` 与 `pruneDanglingSettingsNodeRefs()`，在 worker `rebuild` 前及原生启动迁移后清理 `pinnedNode / folders / groups / proxyChains` 中指向已删除节点的悬空引用；原生壳启动时只按 id 迁移、删除旧配置文件并立即重建，`pinnedNode` 不在真实节点表中时自动清空恢复自动选优；历史 `免费·` 优先逻辑与注释清理。
- **隔离实测**：JS worker 重建输出 `[worker] cleaned dangling node refs before rebuild` 与 `{"ok":true,"proxyCount":1,"kernel":"mihomo",...}`，迁移后仅保留用户同名订阅，悬空固定节点为空，旧配置与备份不存在；原生壳迁移与失效固定节点两次隔离运行日志/状态见第 2 节。
- **门禁**：`npm run typecheck` rc=0、`npm run lint` rc=0；全量 `bash tests/run-all.sh` 全部套件通过（0 失败，含更新的 `singbox` 断言：订阅自带自动组周期测速钳制 ≥3600s 且 `lazy=true`）。
- **文档与截图**：README、`docs/FEATURE-MATRIX.md`、`CHANGELOG.md`、`docs/TUN-ACCEPTANCE.md` 及相关回归测试去掉旧节点池功能描述；README 图片更新为 2027-01-01 构建的真实界面截图（`v2-banner.png`、`v2-home-wide.png`、`v2-settings-wide.png`、新增 `v2-settings-compact.png`，删除旧 `v2-home-compact.png`）。
- **发布**：本文档与代码、资源、图片一并提交到本地 `main` 并推送 GitHub；`v2.0.12` 标签与 Release 资产更新为上述新 DMG 与对应 `latest.json`，旧问题资产下架。

## 5. 全栈稳定性补强复验（2027-01-01 晚）

- **改动**：TUN 空节点拦截/删空自动关 TUN/死出口连续 2 次无响应自动关 TUN 保网/热载路由未生效回滚；原生助手 `protocol+bin+home` 绑定校验与失配冷启动重装；worker 删减/刷新订阅先在草稿 settings 剪掉悬空引用并通过预校验再落盘；Electron 智能选优短名单抽为 `src/main/node-shortlist.ts` 真实模块单测；系统代理冲突检测补齐远端同端口边界；`verify-live-mac.sh` 适配当前稳定版验收口径。
- **门禁**：`npm run typecheck` rc=0；`npm run lint` rc=0；`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2206`（`node-shortlist` 8/0、`stable-audit` 38/0、`tun-pipeline` 23/0、`sysproxy-state` 13/0）。
- **真机/隔离验收**：`tests/e2e-native-isolated.cjs` 41/0；`tests/e2e-native-tun-isolated.cjs` 8/0（TUN 开关真实路由释放、系统代理全程未变）；空节点隔离 `/tun?enable=1` 返回 `ok=false` 与「没有可用节点，无法开启 TUN」且不改变状态；`remove-sub` 真实 worker 实测清理悬空引用并返回 `proxyCount:0`。
- **最新安装与产物**：`/Applications/iMrocket.app` 2.0.12 Universal，签名校验通过；DMG `dist/iMrocket-2.0.12-universal.dmg` 348,668,990 B，sha256 `37c21cdcdcaabcfc9ae2116db018ecf1821a6c0476e67d197304c353535ba508`；安装 app 原生壳 sha256 `35c0ced37c2feeebbabcbc89c07789c27fc7e859a67b01e76dbbf89b2eae5ddd`，worker sha256 `49bb187e08f478a77879428f0a2333fc738362f18b3062e65eb2159291121e2c`。
- **实机只读检查**：`scripts/verify-live-mac.sh` 7/8 通过；`generate_204` 失败原因为当前订阅节点全部不可达（`home-fastest: probed 24 candidates ok=0`、`guard: no live candidate, fallback to AUTO group`），隔离环境本地代理数据面已由原生 E2E 返回 200 验证。

## 6. 后续维护规则

1. 只基于 `main` 上的 v2.0.12 稳定版做修复；改动前先读 `docs/VERSIONING.md` 的冻结规则。
2. 不运行 `scripts/bump-version.mjs`，不改 `package.json` 版本号，不恢复已删除的旧文档/旧安装包。
3. 发布前必须做：类型检查、相关回归测试、`/Applications/iMrocket.app` 实机检查，必要时更新本文件记录。

## 7. 协议导入分享与退出系统代理防断网复验（2027-01-01 晚）

- **改动**：Tailscale 节点全链路（订阅白名单/字段校验/托管持久 `state-dir` 与稳定 hostname/分享链接与二维码/节点编辑/sing-box 跳过原因/worker 与原生 `node-detail` 返回 URI）；原生导入支持从剪贴板粘贴、读取二维码图片，节点详情支持复制分享链接与分享二维码；退出/崩溃/强杀的系统代理还原改为**清空所有本机回环代理**（`127.0.0.1` / `localhost` / `::1`，包括旧快照里的 `127.0.0.1:10808`），仅远端公司代理按快照还原；原生 `shutdownForQuit` 等待窗口 1.2s→4.2s。
- **断网根因**：旧用户数据 `sysproxy-snapshot.json` 保存了历史其他工具遗留的启用态 `127.0.0.1:10808`，退出还原把系统 HTTP/HTTPS/SOCKS 写回无监听死端口，导致退出后整机无法联网。修复前按旧脚本退出会复现断网；修复后原生单测、`sysproxy-state` 与实机注入旧快照均验证只清空不还原。
- **门禁**：`npm run typecheck` rc=0；`npm run lint` rc=0；全量 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2215`（`sysproxy-state` 14/0、`tailscale` 8/0、`i18n-full` 7/0、`v150-native` 69/0、`docs-consistency` 9/0）；Swift 原生离线单测 `pass=144 fail=0`（含新增旧快照 `10808` 直接还原与守护脚本 9 项断言）。
- **构建与安装**：原生壳 universal 重编成功（`build/native-shell/iMrocketNative` sha256 `263cae33cc24116dfbb1b7faeb86039e3ebfa81c3371136e329507132a763500`）；重新打包 `dist/iMrocket-2.0.12-universal.dmg` 348,694,660 B，sha256 `5abdde02c4c8e5efd1877ca05052dccd9090fcc866769a43ca1e4b1de9fb00c3`，`hdiutil verify` VALID；安装包 `codesign --verify --deep --strict` 通过；覆盖安装 `/Applications/iMrocket.app` 后原生壳 sha256 `7d297667b82f010f21273f2cc69e8a6c83f60d9e9ff49e59e702c5fcbf8fb4ac`、worker sha256 `2f7ee3e97578eee313206592582b3ca98cd510f1d3bb2630404998b32af08d5f`。
- **真机退出实测**：启动新版 `coreRunning=true, sysProxyActive=true`，系统代理指向 `127.0.0.1:7897`；注入旧版启用态 `127.0.0.1:10808` 快照后 `/quit`，原生壳与内核约 5s 内退出；`scutil --proxy` 三项 Enable 全 0 且无地址残留，直连 `curl --no-proxy '*' https://www.baidu.com/` 返回 200；`sysproxy-snapshot.json` / `sysproxy-restore.sh` 清理完毕。
- **文档与规则**：`README.md`、`docs/FEATURE-MATRIX.md`、`docs/USER-GUIDE.md` 已补 Tailscale 与二维码说明并修正章节顺序；`.agents/skills/imrocket-iteration/SKILL.md` 与 `imrocket-agent-factory/SKILL.md` 固化「退出只清空本机回环代理、绝不还原死端口」约束与门禁。


## 8. 工程加固复验：不变量、性质测试与热点基准（2027-01-01）

- **修复内容**：系统代理回环识别补全 `127/8` 简写、`localhost` 子域、IPv6 任意展开与 IPv4 映射/兼容形式，JS `isOwnProxyState` 与原生 `Support.swift` 的 `isOwn` / `isOwnAnyPort` / 快照归一化统一复用；`buildConfig` 的 `dialer-proxy` 增加存在性、自引用与成环校验；`buildSingboxConfig` 先映射真实出站 tag 再校验 `detour` 并断环，修复不支持协议节点导致悬空 detour，同时将线性 `.some` 改为 O(1) 查表；`shortlistPickCandidates` 对重名输入保序去重并预计算速度标注。
- **性质测试与不变量文档**：新增 `tests/property-invariants.test.cjs`（13 组、1,540 个固定种子用例，已加入 `tests/run-all.sh`）与 `docs/INVARIANTS.md`（I1–I6 的不变量形式、证明思路、本轮反例与边界）；`tests/native-shell-tests.swift` 新增 4 项 `127.1` / `::ffff:127.0.0.1` 快照还原与守护脚本断言。
- **性能基准**：新增 `scripts/bench-core-hotpaths.cjs`，实测记录见 `docs/PERFORMANCE.md` 第 5 节：5,000 节点链式 sing-box 配置生成 `3237.99ms → 315.49ms`（约 10.3×，O(n²) → O(n)）；20,000 节点短名单 `56.09ms → 38.02ms/call`；不对全应用作 100× 承诺。
- **门禁**：`npm run typecheck` rc=0、`npm run lint` rc=0；`node tests/property-invariants.test.cjs` PASS=13 FAIL=0；`node tests/v150-native.test.cjs` PASS=69 FAIL=0（含 Swift 原生离线单测 148 项）；全量 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2228`（127 个套件，0 失败）。
- **范围边界**：本轮没有删除一半代码（会破坏现有功能，未为凑指标删代码），没有引入 TLA+/Lean 全仓形式化；历史 bug 仍由既有 127 个套件回归覆盖，新增性质测试覆盖 I1–I6 六类高风险不变量；并发 I/O 与外部命令由集成测试覆盖（详见 `docs/INVARIANTS.md` 第 7 节）。
- **构建与发布**：重新编译原生壳与 worker、打包 Universal DMG 并覆盖安装 `/Applications/iMrocket.app`：DMG `dist/iMrocket-2.0.12-universal.dmg`（348629811 B，sha256 `cdc4271b28918b280acf342117ec37010cedbba4c5b6167851559a454da78690`）；安装包原生壳 sha256 `f1dad50508c77318054062d7baacb9a31b3f8c8587ee5a83bf14f7e71ec58d55`、worker sha256 `e2e7b4a6666fc55f80488cf04b1438faf0ac5d6995e1e6f87e172af54a09bdc5`；提交推送 `main` 并更新 `v2.0.12` 标签/Release 资产与 `latest.json`。

## 9. 选网时效性与信息架构重整（2027-01-01 晚）

- **换节点不再参考过期网速**：原生 `probeCurrentNodeAndSwitchIfDead` 正常 3 分钟复评、待确认/慢节点 60 秒复评；连续 2 次 ≥900ms 或单次 ≥2000ms 判定当前节点明显变慢，切候选允许实测延迟低于当前 60%（常规仍要求质量分好 22% 以上，且保持连续两轮确认防抖）；`shortlistPickCandidates` 只把 3 分钟内测速缓存与 30 分钟内质量样本作为健康候选，自动模式短名单测速候选 12 → 24；Electron `smartPickNow` / `startSmartPickTimer` 同步 3 分钟复评、10 分钟待确认窗口、24 候选与慢节点 >=1.2s / 快 40% 阈值。
- **信息架构**：首页删除「服务器」板块（不再展示最快 6 列表/重复节点区）；节点页改为跨全部订阅扁平展示实测延迟 > 0 的有效节点并按延迟排序，保留搜索、单测/全测、切换、锁定、详情编辑与更新全部订阅，进入/连接/每 2 分钟自动读取并触发跨分组现场测速；原节点页的按订阅分组、完整明细与节点详情/编辑能力合并到订阅页每条订阅卡片下的展开/收起列表（可分批展开）；`fetchNodes` 仅使用 10 分钟内实测缓存，`fetchNodeGroups` 优先 10 分钟内实测缓存、其次内核 history。
- **门禁**：`npm run typecheck` rc=0；`npm run lint` rc=0；新增 `smart-pick-freshness` 31/0；`v150-native` 69/0；全量 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2261`（128 套件，0 失败）。
- **构建与安装**：原生壳 universal 重编成功；Universal DMG `dist/iMrocket-2.0.12-universal.dmg`（348,533,493 B，sha256 `592bee91aa16f77f3fe99aa2731b8cb8a982a570a6de66c806e0d00a7ddb208d`，`hdiutil verify` VALID）；覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，原生壳 sha256 `a71da02537e3e22bb9ea264adf483d5afa0ed72df71c1d7d08427550f1806d12`、worker sha256 `e2e7b4a6666fc55f80488cf04b1438faf0ac5d6995e1e6f87e172af54a09bdc5`；实机启动 `/status` 返回 `coreRunning=true, sysProxyActive=true`，系统代理指向 `127.0.0.1:7897`。
- **原生系统级 VPN 说明**：当前 TUN 采用管理员授权助手 + pf 路由实现；Network Extension（`NEPacketTunnelProvider`）需要付费 Apple Developer Program 账号、`com.apple.developer.networking.networkextension` entitlement、对应 provisioning profile 与带扩展的签名/公证，本机为 ad-hoc 签名且无开发者账号，因此暂不可启用；获得账号后可新增 NE 分支并保留现有助手 + pf TUN 作为回退。

## 10. 首页与板块视觉收敛（Apple HIG）、真实截图与最终打包（2027-01-02 凌晨）

- **问题与纠正**：上一轮把首页做成了彩色数据看板（四格运行概览、蓝色切换按钮块、胶囊状态徽标、带色块空态卡），偏离应用既有的苹果原生风格。本轮移除 `StatBox` / 运行概览瓦片 / 节点卡蓝色按钮块 / 彩色空态卡，恢复「连接主卡 + 原生分组卡 + 智能工具双卡」的 Apple HIG 版式。
- **首页**：连接主卡保留状态、紧凑模式分段路由、实时速率曲线、出口 IP / TUN / 断网保护标签；新增 Apple 设置风格的 `当前运行` 分组卡片：上行是当前节点（图标、名称、自动选择/固定出口 IP 副标题、宽屏右侧实测延迟、披露箭头，点按进入节点页），下行三列为路由模式、订阅节点数（含订阅条数）、本地端口，用系统式细分隔线分区；紧凑 400×760 下节点名完整、延迟并入副标题；智能选优 / 健康自愈恢复原双卡版式，不再带状态胶囊，标题不截断。
- **节点 / 订阅 / 连接**：节点页加载骨架留在 `ScrollView` 内修复宽屏加载态顶部裁切，空态恢复原生简洁图标 + 说明 + 主按钮；连接页空态恢复原生简洁样式；订阅页保留头部「共 N 个订阅 · M 个节点」汇总，展开 / 收起改为蓝色文字 + 旋转箭头披露，去掉胶囊底色，展开区节点数保留。
- **真实数据源**：`Engine.swift` 的 `uiCurrentDelay` 与主线程去重发布保留，首页 30 秒守卫实测写入、切换节点清零；`tests/smart-pick-freshness.test.cjs` 40 项门禁改为断言原生分组状态卡、禁用看板式瓦片、紧凑副标题、节点页加载骨架、订阅页汇总与披露。
- **真实截图与文档**：用最终安装包二进制 `--snapshot-ui`（隔离数据 `/tmp/imr-snap-data`、不修改系统代理）导出 13 张截图，逐张核对宽屏 / 紧凑 / 深色首页、节点页、订阅页、连接页与设置页；13 张全部归档到 `docs/images/v2-*.png`（`v2-home-wide`、`v2-home-compact`、`v2-home-wide-dark`、`v2-nodes-wide`、`v2-nodes-compact`、`v2-subs-wide`、`v2-subs-compact`、`v2-connections-wide`、`v2-connections-compact`、`v2-connections-wide-dark`、`v2-settings-wide`、`v2-settings-compact`、`v2-settings-wide-dark`），新增 `docs/SCREENSHOTS.md` 完整图库并在 README 预览中嵌入首页宽 / 紧凑、节点、订阅、设置宽 / 紧凑五组截图；`docs/images/v2-banner.png`（1600×520，sha256 `ff43280c6b231767ab38fe7cd73646812ef3f76d02d371cf59320f21cf553703`）同步替换为新版首页；快照进程结束后 `scutil --proxy` 三项 Enable 全 0、无 `mihomo` 残留。
- **门禁与发布物**：`npm run typecheck` rc=0、`npm run lint` rc=0；`docs-consistency` 9/0、`native-soak-cards` 9/0、`v171-xig-native` 34/0、`v150-native` 69/0、`smart-pick-freshness` 40/0；全量 `bash tests/run-all.sh` 128 套件全部通过（`SUITES_FAILED=0 ASSERT_TOTAL=2270`）；原生壳 universal 编译成功（`x86_64 arm64`，编译产物 sha256 `f790d6681d032d18bc154a7dc220170344d075f1bcceb330ab7c25370c816c00`）；DMG `dist/iMrocket-2.0.12-universal.dmg`（348,627,245 B，sha256 `29e68fbd3191a2d357db2013328d80157dbf353ed0dd6e0819b1dfeccaebb5e0`，`hdiutil verify` VALID）；覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，安装包原生壳 sha256 `b6a3e114a0ce3887bb2a96a71b6beb842bdc95d9c35a207c9ca570d6dc7a5d18`、worker sha256 `e2e7b4a6666fc55f80488cf04b1438faf0ac5d6995e1e6f87e172af54a09bdc5`；实机启动 `/status` 返回 `coreRunning=true, coreVersion=v1.19.36, sysProxyActive=true`，系统代理指向 `127.0.0.1:7897`，出口 `216.167.38.175`，`curl --proxy` 200；控制通道 `/quit` 退出后三项代理 Enable 全 0、无 `iMrocketNative` / `mihomo` 残留，直连 `curl --noproxy '*' https://www.baidu.com/` 返回 200。

## 11. 订阅测速与选网时效性修复、最终打包验收（2027-01-02 凌晨）

- **订阅测速入口**：原生订阅页头部新增「全部测速 / 停止」并在批量测速时显示线性进度与 `已测/总数 · 本轮有速度`；每条订阅卡片新增单组「测速」（运行中显示 `done/total` 与「停止」），展开节点明细的每一行拆出显式「测速」按钮与独立延迟胶囊；右键菜单同步提供测速 / 停止。批量测速使用独立并发队列（默认 32 并发、4 秒单节点超时）和独立 `singleProbeQueue`，不占用引擎队列与 30 秒出口守卫；支持随时取消，取消后未测节点保持原状态不误标失败。订阅分组优先读配置构建时写入的 `node-sub-map.json`（O(n) 本地读取，缺失时才回退常驻 worker），单组 / 全部测速在订阅列表加载后即可启动，不依赖内核 `/proxies` 大响应或冷启动 worker。
- **测速时效性与自动切换**：新增 `updatePickCache` / `invalidatePickCache`，守卫、单节点测速、批量测速、后台抽测统一在成功时刷新带时间戳的缓存记录、失败或超时立刻删掉旧正值；`fetchNodeGroups` 只认 600 秒内实测缓存，或时间戳确实更新且 600 秒内的内核 history，旧 history 正值不再长期占位。30 秒守卫对当前出口实测，慢节点（连续 2 次 ≥900ms 或单次 ≥2000ms）按 60 秒复评并防抖切换；当前节点无响应时：TUN 下先尝试切到实测可用节点再决定是否关 TUN，非 TUN 先撤系统代理找活节点、找到即接回，找不到活候选时回退 AUTO 组；手动固定节点保持锁 IP 语义，失效时先撤代理保网络、恢复后自动接回。
- **测试与门禁**：新增 / 扩展 `tests/smart-pick-freshness.test.cjs` 至 55 条断言（批量 API 进度取消、全部/单组/单节点入口、缓存失败清理、history 时间戳、TUN 死出口先切活、`node-sub-map` 快速分组、单组测速按钮即时可用回退）；Swift 全模块 `swiftc -typecheck` rc=0，`npm run typecheck` rc=0，`npm run lint` rc=0；全量 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2285 TESTS_RC=0`（128 个套件全部通过）。
- **构建与安装**：原生壳 universal 重编成功（`build/native-shell/iMrocketNative` sha256 `b05974c8491ae65835e46a70033027c0a5091ccb45e953f2031ac6f294913492`，`x86_64 arm64`）；Universal DMG `dist/iMrocket-2.0.12-universal.dmg`（349,111,422 B，sha256 `943286deee2a13c8498688d17ab046495fac75a050fc3c7b8fca52fd754012c6`，`hdiutil verify` VALID）；从 DMG 安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` rc=0，安装包原生壳 sha256 `b039f0eaf89528ba79423171b357772eac4336a8faa7b8eafead391741b86b79`、worker sha256 `e2e7b4a6666fc55f80488cf04b1438faf0ac5d6995e1e6f87e172af54a09bdc5`。
- **真机功能与退出验收**：最终安装包启动后 `/status` 返回 `coreRunning=true, coreVersion=v1.19.36, sysProxyActive=true, exitIp=216.167.38.175`，`scutil --proxy` HTTP / HTTPS / SOCKS 三项 Enable=1 指向 `127.0.0.1:7897`，`curl --proxy http://127.0.0.1:7897 https://www.gstatic.com/generate_204` 返回 204；控制通道 `/quit` 后 3 秒进程退出，三项代理 Enable 全 0、无内核残留、直连 `curl --noproxy '*' https://www.baidu.com/` 返回 200；随后重新启动连接恢复正常（`coreRunning=true, exitIp=216.167.38.175`）。
- **真实截图**：用最终安装包二进制在隔离数据目录执行 `--snapshot-ui` 导出 13 张界面图并逐张核对，更新 `docs/images/v2-*.png`：节点页真实显示「全部订阅 · 当前有网速 4 个 · 最快 179 ms」与「全部测速」；订阅页真实显示头部「全部测速」及每张订阅卡片可用的蓝色「测速」入口（节点映射快速回退生效）。截图进程结束后真实运行实例与系统代理保持不受影响。

## 12. 原生首页网络测速与外部端点兜底（2027-01-02）

- **功能**：原生首页新增「网络测速」分组卡片，展示延迟 / 抖动 / 下载 / 上传四项指标，支持代理测速与直连测速、测速中锁定与进度提示、出口边缘节点与备用线路说明、最近 3 条历史与最多 30 条本地记录（`speed-history.json`）及清空记录；worker 新增 `speedtest` 命令，原生控制通道新增 `POST /speedtest?via=proxy|direct`（独立队列，120 秒等待）。
- **真实故障与修复**：实机复现主测速端点 `speed.cloudflare.com/__down?bytes=0` 被返回 403 人机校验页面；`runSpeedtest` 增加自动备用线路（CacheFly 静态文件 HEAD / 5MB 下载、httpbin 上传），结果标记 `fallback: true`，自定义 `baseUrl` / `IMROCKET_SPEEDTEST_BASE` 默认关闭外部备用，保护私有部署与隔离测试。
- **门禁**：`swiftc -typecheck` rc=0、`npm run typecheck` rc=0、`npm run lint` rc=0；`v150-native` PASS=69 FAIL=0（含 RemoteLink `pairUrl` 带 `cert=` 断言）、`native-speedtest` PASS=7 FAIL=0、`v120-workstation` PASS=21 FAIL=0、`docs-consistency` PASS=9 FAIL=0、`smart-pick-freshness` PASS=55 FAIL=0。
- **构建与安装（build4）**：`native/shell/RemoteLink.swift` 配对链接增加 `cert=` 证书信任锚（供 Android / HarmonyOS 伴侣精确校验自签证书）。universal 原生壳 `build/native-shell/iMrocketNative` sha256 `cbc942c375230dc88ab0c43a34edf7a593f47cc27d53a000da2578eaec6f5638`；DMG `dist/iMrocket-2.0.12-universal.dmg`（348,885,518 B，sha256 `b1fd110babb8478c31c374e1b8c45f7510a9c1eb41c2239a441b4c767c964699`，`hdiutil verify` VALID）；覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，安装包原生壳 sha256 `448a8a9028347de10d57328a9fe1827287c913cf2d893c6e734718df4324b2c9`、worker sha256 `756547a00d055452f536c59c9bddb4e78e9947cc02f5caa0557d9a8e47aa420f`，universal 架构 `x86_64 arm64`。
- **真机数据**：最终安装包启动后控制接口 `version=2.0.12, coreRunning=true, sysProxyActive=true`（`scutil --proxy` 三项 Enable=1 指向 `127.0.0.1:7897`）；`/speedtest?via=direct` HTTP 200：`latencyMs=430, jitterMs=194.8, downMbps=15.6, upMbps=25.1, durationMs=22666, elapsedMs=26857, server=https://speed.cloudflare.com`；上一轮实机代理测速 HTTP 200：`latencyMs=384, jitterMs=10.5, downMbps=16, upMbps=19`。
- **截图**：最终安装包隔离导出 13 张 `docs/images/v2-*.png`，`docs/images/v2-banner.png` 同步更新（sha256 `b48a5abd9e9fa5ac729d7835cc6ad261e56db11012099cd42e290753c6973867`）。

## 13. 跨平台与移动端伙伴交付（2027-01-02）

- **macOS build4**：`dist/iMrocket-2.0.12-universal.dmg`，348,885,518 B，sha256 `b1fd110babb8478c31c374e1b8c45f7510a9c1eb41c2239a441b4c767c964699`；`hdiutil verify` VALID，覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，版本 2.0.12、`x86_64 arm64`。真机启动控制接口返回 `coreRunning=true, sysProxyActive=true`，`/speedtest?via=direct` HTTP 200 返回 `latencyMs=430, jitterMs=194.8, downMbps=15.6, upMbps=25.1, durationMs=22666, elapsedMs=26857, server=https://speed.cloudflare.com`；退出后 `scutil --proxy` HTTP/HTTPS/SOCKS Enable 全归 0。`node tests/v150-native.test.cjs` PASS=69 FAIL=0；`npm run typecheck`、`npm run lint` 通过。
- **Android**：`android/dist/iMrocketLink-1.4.1-android.apk`，144,390 B，sha256 `8226b3186d9501d4a2099a2258c0ba8a79c140f81377cb87f1441b3d087a3396`；package `com.imengichao.imrocketlink`、versionCode 10401、versionName 1.4.1、minSdk 26、targetSdk 35、仅 INTERNET 权限；`apksigner` v3 true；`bash android/test-pin.sh` PINTRUST PASS=8 FAIL=0。无 Android 真机/模拟器，未做实机安装运行验证。
- **HarmonyOS**：`harmonyos/dist/iMrocketLink-1.4.1-harmonyos-unsigned.hap`，232 KB，sha256 `bfcc4b0fb7d8865d7c879d76c0169fb81097f0cedd4bac811e96fe4f2d58c947`；hvigor `BUILD SUCCESSFUL`，`CompileArkTS 41.359s`、`PackageHap 4.046s`；bundleName `com.imengichao.imrocketlink`、versionName 1.4.1、compileSdkVersion 5.0.1.106、targetAPIVersion 50001013；明确警告 `No signingConfig found for product default`，未签名、需华为账号签名安装，未真机验证。
- **共用移动端 H5**：`mobile/shared/www/{index.html,styles.css,app.js}` 零外部依赖；本机 Chrome + playwright-core 在 390×844 验证无 JS 错误、无横向溢出，错误证书指纹被拒绝并提示“配对链接中的证书与指纹不匹配，已拒绝配对”；`tests/mobile-link.test.cjs` PASS=29 FAIL=0 并纳入 `tests/run-all.sh`。
- **质量门禁**：`tests/run-all.sh` 共 130 个套件；`docs-consistency`、`v150-native`、`smart-pick-freshness`、`mobile-link`、`native-speedtest` 等全部通过后提交并推送。

## 14. 节点数据打通、状态栏前五、AI 控制面与最终打包（2027-01-02，build9）

- **节点板块**：修复取数口径割裂，`allLeafProxyNames` 汇总全部策略组 / 订阅叶子，`resolveFreshDelay` 统一 10 分钟新鲜度（进程内测速缓存与内核 history 取较新者，过期正值和失败不采信）；节点页、订阅“其他节点”归集与状态栏弹层共用同一集合。叶子去重改用 `Set<String>` O(1)，修复千节点订阅下节点页卡在“正在同步 0/0”的性能回归。
- **状态栏前五**：`MenuBarPopoverView` 过滤 `delay > 0`、按延迟升序取前 5，显示节点名、`N ms` 与当前勾选；无新鲜有效节点时显示空态提示。实机核对弹层真实显示“网速前 5 · 10 分钟内实测”与法国 / 美国节点延迟。
- **界面细节**：`XTheme.displayNodeName` 去掉名称开头国旗，节点列表、订阅节点行、节点详情、首页当前节点卡、状态栏前五共用，避免叠加两枚国旗；补齐捷克、新西兰等常见地区旗帜映射。
- **AI 控制面**：MCP 17 工具 / 2 资源 / 4 提示词，新增 `imrocket_policy`（读写组内 / 跨组智能选优，写需 `confirm: true`，固定节点时只保存不改出口）与 `imrocket_import_source`（带 `confirm: true` 导入订阅或节点来源并热应用，不内置抓取或免费节点池）；原生 `/policy`、`/import` 与 Electron 控制通道同步接线。
- **文档与截图**：`docs/ENGINEERING-AUDIT-2027-01-02.md` 记录修复、全仓审计与 glash 参考结论；已安装最终应用真机捕获 14 张界面截图（13 张宽屏 / 紧凑 / 深色 + 1 张状态栏弹层）归档 `docs/images/`，`v2-banner.png` 同批重合成（1600×520，sha256 `3fb950486928276d94b4da5fdc1a493a14169ef8067afd5e62902e753ee63328`）。
- **验收**：`swiftc -typecheck` rc=0、`npm run typecheck` rc=0、`npm run lint` rc=0、`smart-pick-freshness` PASS=69 FAIL=0、`v171-xig-native` PASS=34 FAIL=0；全量 `bash tests/run-all.sh` 130 套件全部通过（`SUITES_FAILED=0 ASSERT_TOTAL=2311 FULL_RC=0`）。`scripts/verify-live-mac.sh` PASS=8 FAIL=0，真机节点页显示“全部订阅 · 当前有网速 2 个 / 共 1163 个 · 最快 224 ms”；控制通道 `/quit` 后 `scutil --proxy` HTTP/HTTPS/SOCKS Enable 全 0、无 `iMrocketNative` / `mihomo` 残留。`main` 已推送、`v2.0.12` 标签已移动至 build9 提交，`release-desktop.yml` run `53308823026` 成功刷新 Windows/Linux 资产与本机验证的 universal DMG，`latest.json` 三端 sha256 / 大小已核对。
- **构建产物**：原生壳 universal `x86_64 arm64`，`build/native-shell/iMrocketNative` sha256 `01c3f8e94e4fcb82c2c2ba6e825d7ba601ee4496585ee52a01affd7d06482b91`；DMG `dist/iMrocket-2.0.12-universal.dmg` 348,901,711 B，sha256 `38762ab8c370c97a60a4a6600efa10ada123d2735530ad2b6cfe039f2aeee38d`，`hdiutil verify` VALID；覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，包内原生壳 sha256 `821e7b0bade71e1dbff811395cb5c5c6a56883f4435d543cb9dd944cd0add3fd`。
