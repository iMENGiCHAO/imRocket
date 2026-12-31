# iMrocket v2.0.12 稳定版冻结基线

> 冻结日期：2026-12-31；版本：**v2.0.12**；稳定版代码提交：`cb5bab2` + 本次文档/清理提交；本机已安装：`/Applications/iMrocket.app`（Universal，x86_64 + arm64）。

## 1. 冻结规则（以后按这个来）

- **版本冻结**：`2.0.12` 是当前唯一稳定版；未经用户明确书面指令，不执行 `version:bump`、不升级版本号、不新建其他版本标签，也不把旧版本包重新上传。
- **文档以本文件为准**：旧版本专项报告已清理，只保留与当前稳定版相关的文档；过期描述（旧版本号、旧安装包下载、旧 TUN/性能结论）不得再改回去。
- **发布范围**：当前 GitHub Release 仅保留 macOS Universal 安装包与 `latest.json`；Windows / Linux 旧安装包因存在未在目标平台真机验收的问题已下架，源码保留在仓库，待目标平台真机验收通过后再发布。
- **验收纪律**：任何改动先跑门禁与实机检查，不合格不发布；交付只写真实跑过的命令、日志、测试结果。

## 2. 本版实机验收记录（2026-12-31）

- **固定节点锁 IP**
  - 首页当前节点提示：`已锁定 免费·http-node-86，不会随网速自动切换；点击解除锁定`。
  - 固定后在界面上实际点击底部「设置」入口进入设置页，`settings.json` 的 `pinnedNode` 仍为 `免费·http-node-86`，没有误解锁。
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
- **重新打包与安装（2026-12-31）**
  - 重新编译 arm64 原生壳并与同源码 x86_64 产物 `lipo` 合成 Universal 二进制；`electron-builder --mac --universal --dir` + `package-native-app.cjs` 完成重构、嵌套 ad-hoc 签名并通过 `codesign --verify --deep --strict`、`hdiutil verify`。
  - 产物：`dist/iMrocket-2.0.12-universal.dmg`，大小 `349154280` B，sha256 `482ad4731420ed2b873e97d981726f62157de817a40def6f9df2fbdc973daf8d`。
  - 已替换安装到 `/Applications/iMrocket.app`：外层 `iMrocketNative` 为 `x86_64 arm64`，sha256 `589f92f7afab20a3857a045c60b075a2916b502324ccd6ac84a2087a9f82ddfc`；真机启动验证：旧 `cache.db` 中已失效的固定节点会被 `preselect AUTO` 覆盖，出口失效时守护自动撤下系统代理，切到可用节点后重新接管；实测 `unpin: cleared pin -> ...`、`guard: egress dead -> suspended system proxy restored=true`、`guard: egress recovered -> re-applied system proxy ok=true`，`generate_204` 返回 204、`scutil --proxy` 三项为 0 或指向 `127.0.0.1:7897` 与应用状态一致。
  - 随包 `Contents/Resources/bin/imrocket-worker.cjs` 与仓库 `resources/bin/imrocket-worker.cjs` sha256 一致：`399d472db76c592974a9f22eaf3b4186955ff7d6dc417c5bc01693ce7dc00481`。

## 3. 本次清理记录（不要回流旧文件）

- **删除的过时文档**：`docs/ARCHITECTURE-AUDIT-2026-12-29.md`、`docs/DETERMINISTIC-AUDIT-2026-12-30.md`、`docs/HIG-LAYOUT-AUDIT.md`、`docs/MULTI-KERNEL-FEASIBILITY.md`、`docs/STABILITY-AUDIT-2026-12-29.md`、`docs/benchmarks/EXTREME-REFACTOR-REPORT.md`、`docs/video/README.md`（内容已被当前稳定版文档替代或不再适用）。
- **同步更新的文档**：`docs/ARCHITECTURE.md`、`docs/USER-GUIDE.md`、`docs/FEATURE-MATRIX.md`、`docs/CROSS-PLATFORM.md`、`docs/STABLE-BASELINE.md`、`CHANGELOG.md`、`README.md`、`tests/docs-consistency.test.cjs`、`.agents/skills/imrocket-iteration/SKILL.md`。
- **重写为当前版本的文档**：`docs/PERFORMANCE.md`、`docs/TUN-ACCEPTANCE.md`、`docs/SOAK-72H-STATUS.md`、`docs/VERSIONING.md`、`docs/CROSS-PLATFORM.md`、`docs/FEATURE-MATRIX.md`、`README.md`、`CHANGELOG.md`、`.agents/skills/imrocket-iteration/SKILL.md`。
- **本地清理**：旧版本 DMG（`dist/iMrocket-2.0.1-universal.dmg`、`dist/iMrocket-2.0.7-universal.dmg`）、根目录生成物 `index.js`、`tsconfig.*.tsbuildinfo`、旧 `out/`、旧 `build/native-shell/`、旧构建中间目录；本地过期分支 `backup/pre-rebase-ui-sprint`、`backup/pre-slim-ca070fa`、`fix/2.0.1-perf-flow` 已删除（历史保存在 reflog/远端不可见，仓库只保留 `main`）。
- **GitHub 清理**：`v2.0.12` 标签与 Release 重新指向当前稳定版提交；Release 下架的旧资产：`iMrocket-2.0.12-linux-amd64.deb`、`iMrocket-2.0.12-linux-x64.tar.gz`、`iMrocket-2.0.12-linux-x86_64.AppImage`、`iMrocket-2.0.12-win-x64-setup.exe`、`iMrocket-2.0.12-win-x64.zip` 以及旧提交构建的 `iMrocket-2.0.12-universal.dmg`、`latest.json`；重新上传当前稳定版 Mac Universal DMG 与对应 `latest.json`。

## 4. 后续维护规则

1. 只基于 `main` 上的 v2.0.12 稳定版做修复；改动前先读 `docs/VERSIONING.md` 的冻结规则。
2. 不运行 `scripts/bump-version.mjs`，不改 `package.json` 版本号，不恢复已删除的旧文档/旧安装包。
3. 发布前必须做：类型检查、相关回归测试、`/Applications/iMrocket.app` 实机检查，必要时更新本文件记录。
