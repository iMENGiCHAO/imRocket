# 第 16 轮：§7.1 module 收尾（测试 + MITM 接线 + 实机）

## 改动
- `src/main/module.ts`：`mitmAppend` 标记；`mergeModules(mods, baseHostnames)` 支持配置原有主机名 + `%APPEND%` 追加 / 覆盖语义；`effectiveMitmHostnames()`。
- `src/main/index.ts`：`applyEffectiveMitmHostnames()` 接入 `modules:set` / `mitm:start` / `mitm:setHostnames` / `settings:set(mitm)` / `rebuildAndRestart` / 启动恢复；`mitm:status` 增加 `effectiveHostnames`；`modules:merged` 带 base 合并。
- `tests/module.test.cjs`：20 条断言（元数据/分段解析、%APPEND%/覆盖/排序合并、各分段、buildConfig 规则优先、三层接线）。
- `tests/run-all.sh`：登记 module 套件。

## 门禁
- `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=290`（原 270，+20）。
- `npx electron-vite build` → exit 0。

## 实机证据（运行中 Electron + CDP + curl）
1. 加模块（`[MITM] hostname = %APPEND% module-mitm-test.com` + `[Rule] DOMAIN,module-test.com,REJECT`）+ 用户规则 `DOMAIN,user-order-test.com,DIRECT`：
   - `config.yaml`：module rule index=0，user rule index=1；mihomo `/rules` 同为 0/1。
   - `curl --proxy http://127.0.0.1:7897 http://module-test.com/` → HTTP 502，`/rules` `hitCount=1`。
   - `mitmStatus.effectiveHostnames` = `["example.com","www.google.com","httpbin.org","module-mitm-test.com"]`。
   - `curl --proxy http://127.0.0.1:7898 https://module-mitm-test.com/` → MITM record `{host:"module-mitm-test.com", status:502}`。
2. 删模块后：
   - config.yaml / `/rules` 无 module rule；同 curl → 301。
   - `effectiveHostnames` 回退为 3 项；7898 请求不再产生 record（curl exit 35 纯隧道）。
3. 模块页 UI：`模块 (1) | UI模块 | 合并结果 | MITM 主机名 (4) | 规则 (1) | DOMAIN,module-test.com,REJECT`。
4. 测试后已还原：`customRules=[]`、`modules=[]`、`mitmClear`；未触碰系统代理（仍为 v2rayN 10808）。
