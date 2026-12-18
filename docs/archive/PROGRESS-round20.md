# 第 20 轮：交互 P0-3（32 色 token 主题 + 链接分享/安装 round-trip）

## 实现
- 新增 `src/renderer/src/theme.ts`：32 个 `ThemeToken`（key/label/cssVar/light/dark），`normalizeHex` / `sanitizeThemeTokens` / `effectiveColor` / `applyThemeTokens` / `buildThemeUrl` / `parseThemeLink`。
- `style.css` 全部规则改用 CSS 变量取色：32 个变量在 `:root`、`@media (prefers-color-scheme: dark)`、`:root[data-theme="dark"]`、`:root[data-theme="light"]` 定义默认值；规则区硬编码 hex/rgba 为 0（主题单测扫描验证）。
- `settings.themeTokens` 落盘（默认 `{}`，store 合并兼容旧 settings.json）；App.vue watch 后把自定义 token 写到 `:root`（未自定义的 removeProperty 回落 CSS 明暗默认）。
- 设置 > 外观：32 项色块（`input[type=color]`）+ Hex 输入 + 重设颜色 + 复制网址（生成 `https://xiaohuojian.app/theme?colors=...`，失败时显示文本框）+ 粘贴配色网址安装。
- 版本：新 DMG 143,594,472 B，挂载校验 asar 含 `xiaohuojian.app/theme` 与 `qrcode-generator`，icon.icns SHA 与 build 一致。

## 三关证据
- 单测：新增 `tests/theme.test.cjs` 12 断言（32 token 唯一、默认色合法、hex 规范化、sanitize 丢弃非法、round-trip 32 项全还原、裸 JSON / shadowrocket scheme 解析、apply 只写自定义、CSS 32 变量齐全、CSS 规则区无硬编码色、Settings/App 接线）。
- 门禁：`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=366`；`electron-vite build` exit 0。
- 真机 CDP（最新构建 reload 进运行中实例）：
  - 设置页 `.theme-item` = 32，`input[type=color]` 与 `.theme-hex` 存在，默认主题蓝 `#F5F5F5` 背景 / `#3468AD` 主题蓝正常显示。
  - 修改主题蓝为 `#AA3366` → `:root --blue=#AA3366`、`settings.themeTokens={blue:'#AA3366'}`、计数 `1 / 32`、settings.json 写入。
  - 点「复制网址」→ 预览网址 `https://xiaohuojian.app/theme?colors=%7B%22blue%22%3A%22%23AA3366%22%7D`；CDP 无焦点下剪贴板写入失败自动降级显示文本框（toast「已生成配色网址，请从下方文本框复制」）。
  - 点「重设颜色」→ tokens `{}`、`:root --blue` 清空。
  - 粘贴上面网址点「安装」→ toast「配色已安装（1 项颜色）」，`:root --blue=#AA3366`，色块/Hex 显示恢复 `#AA3366`；随后重设清理。
  - 改色 `#1188CC` 后 `location.reload()` → `:root --blue=#1188CC` 重启保持；重设后清空。
  - 测试后已恢复 `themeTokens={}`。
