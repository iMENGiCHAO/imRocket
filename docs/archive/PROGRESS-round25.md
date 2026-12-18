# 第 25 轮进度：配置编译并应用 / 配置预览

- 主进程新增 `config:compile`（`rebuildAndRestart()` 生成 config.yaml、校验、重启内核，返回 proxyCount/running/lastError）与 `config:preview`（只读返回 config.yaml 全文、行数、路径）。
- preload/env 暴露 `compileConfig()` / `previewConfig()`。
- `ConfigView.vue` 新增「配置操作」区：预览配置按钮 → 弹层只读 textarea（`aria-label="配置预览内容"`）+ 复制；编译并应用配置按钮 → toast 显示节点/规则数。
- 门禁：`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=403`（`parity-batch` 增加接线断言）；`electron-vite build` exit 0。
- 真机 CDP：`previewConfig` → `{"ok":true,"lines":4884,"hasProxies":true,"hasRules":true}`；`compileConfig` → `{"ok":true,"proxyCount":466,"running":true,"lastError":""}`，随后 `coreStatus.running=true`。
- 测后已停 app/内核并恢复 settings/subscriptions 备份，10808 xray 与系统代理未动。
