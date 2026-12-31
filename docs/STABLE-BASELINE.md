# iMrocket v2.0.12 稳定版冻结基线

> 冻结日期：2026-12-31；版本：**v2.0.12**；稳定版代码提交：`main` 当前提交（含 2027-01-01 旧节点池清理收尾，以 `git log -1` 为准）；本机已安装：`/Applications/iMrocket.app`（Universal，x86_64 + arm64）。

## 1. 冻结规则（以后按这个来）

- **版本冻结**：`2.0.12` 是当前唯一稳定版；未经用户明确书面指令，不执行 `version:bump`、不升级版本号、不新建其他版本标签，也不把旧版本包重新上传。
- **文档以本文件为准**：旧版本专项报告已清理，只保留与当前稳定版相关的文档；过期描述（旧版本号、旧安装包下载、旧 TUN/性能结论）不得再改回去。
- **发布范围**：当前 GitHub Release 仅保留 macOS Universal 安装包与 `latest.json`；Windows / Linux 旧安装包因存在未在目标平台真机验收的问题已下架，源码保留在仓库，待目标平台真机验收通过后再发布。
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
- **首页「服务器」最快 6 条**
  - 界面标题：`最快 6` / `按实时延迟从所有分组中选出最快的 6 个节点`；辅助功能枚举到 6 个节点按钮。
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
