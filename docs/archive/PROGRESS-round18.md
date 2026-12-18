# 第 18 轮进度：模块全段落接线 + 留言 #001–#009

日期：2026-12-16

## 改动文件
- `src/main/rewrite.ts`：Surge 文本行解析器（URL/Header/Body/Map Local）+ Map Local file 真读文件 + Content-Type 推断。
- `src/main/module.ts`：`#!arguments` / `{{{key}}}`、`ca-p12/ca-passphrase`、`moduleHosts`、`moduleScriptEntries`、`moduleCAConfig`。
- `src/main/script.ts`：`scriptPath` 字段；移除死导出 `runRuleScript`。
- `src/main/mitm.ts`：PKCS12 模块 CA（`p12ToPem` / `setModuleCAFromP12` / `clearModuleCA` / `caState`），`ensureCA` 优先模块 CA；改用脚本包装函数。
- `src/main/subscription.ts`：`buildConfig` 并入模块 `[Host]`；移除死导出 `loadSubContent`。
- `src/main/index.ts`：`buildEffectiveRewrites` / `buildEffectiveScripts` / `resolveModuleScriptCode` / `materializeModuleScripts` / `syncModuleCA` 接入 `writeConfig`；`modules:download`；`modules:merged` 补 MITM 状态与计数；`modules:set` 预下载远程脚本；`mitm:status` 增加 `caSource`。
- `src/main/ruletypes.ts`：`resolveMitmRules` 供 `index.syncMitmRules` 使用（可测行为闭环）。
- `src/renderer/src/views/ModulesView.vue`：编辑模式、批量操作、上下移、远程下载、参数编辑、MITM 提示、修复 IPC Proxy 克隆错误。
- `src/preload/index.ts` / `src/renderer/src/env.d.ts`：`modulesDownload`、`modulesParse(content, args?)`。
- 测试：`module.test.cjs`（33 断言）、`rewrite.test.cjs`（19）、`ruletypes.test.cjs`（42）、`source-invariants.test.cjs`（死代码门禁）、`subscription.test.cjs`（递归依赖复制）、`script.test.cjs`。

## 门禁
`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=352`；`npx electron-vite build` exit 0。

## 真机实测（CDP 9283 + curl）
- 模块 6 段 + 证书模块 + 参数替换 + 批量 UI + 下载 IPC 全部逐项实测（详情见 `docs/FOR-DOUBAO.md` 回复区与 `SHADOWROCKET-FEATURE-MATRIX.md` 第 18 轮章节）。
- 测试后已清理 `modules/customRules/hosts/scripts/mitm.hostnames`。
