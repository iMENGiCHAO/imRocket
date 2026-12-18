# Changelog

本项目的版本变更记录，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [0.2.0] - 2026-12-18

发布硬化版本。功能面与 0.1.0 一致，重点补齐「能安全交给别人用」的工程底座。

### Added

- **macOS universal 安装包**：同一条 DMG 同时包含 x86_64 与 arm64，Apple Silicon 不再走 Rosetta；最低系统版本 macOS 13.0。
- **双架构 mihomo 内核**：`resources/bin/mihomo-x64` 与 `mihomo-arm64`，运行时按 `process.arch` 选择；内核在线升级只替换当前架构，不影响另一种架构。
- **开源许可页**：设置 → 关于 → 开源许可，展示应用/Electron/Chromium/内核版本、第三方组件清单、GPL-3.0 全文与第三方声明；`resources/licenses/` 随包分发。
- **崩溃日志**：`userData/logs/crash.log` 记录未捕获异常、未处理 Promise、渲染进程/子进程崩溃，2MB 轮转；设置页可直接查看最近 200 行。
- **全局异常兜底**：主进程 `uncaughtException` / `unhandledRejection`、渲染层 Vue `errorHandler` / `window.error` / `unhandledrejection` 全部接住；渲染进程 60 秒内崩溃超过 3 次停止自动重载。
- **安全边界**：CSP（`default-src 'self'`、禁 object/base/form/frame）、`sandbox`、禁用 `webviewTag`、导航/开窗/webview/权限/下载统一拦截，外链只交给系统浏览器。
- **签名与公证流水线**：`scripts/after-pack.cjs` 校验双架构内核与 geo 数据；`scripts/after-sign.cjs` 有 Developer ID 时正式签名，有 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` 时自动公证并装订，无证书时 ad-hoc 签名并明确告警。
- **`imrocket://` URL Scheme**：与 `shadowrocket://`、`sub://` 并存，品牌动作不再借用他人 scheme。
- **发布门禁**：新增 `tests/hardening.test.cjs`，锁定版本、universal/签名配置、双架构内核、CSP、安全拦截、崩溃兜底、GPL 文本与许可页接线。

### Changed

- Electron 33 → **45.8.2**（Chromium 142），脱离已停止维护的版本线。
- `package.json` 升级到 `0.2.0`，补齐 `author` / `license` / `repository` / `engines`；`@electron/notarize` 改为显式开发依赖。
- 更新包校验改为强校验：缺少 SHA-256 直接拒绝，下载后同时校验体积与摘要。
- 构建不再依赖本地 `electronDist`，universal 打包由 electron-builder 下载双架构 Electron。
- **界面视觉层重做**：首页/配置/数据/设置统一为液态拟物（Liquid Neumorphism）软胶材质，橙色作为唯一高亮色；卡片外凸、开关与指标内凹，按压回弹，`prefers-reduced-motion` 下自动降级。
- 配置页指标拆成三枚内凹 widget，数据页流量卡与四枚统计 widget 同一材质；底部 dock 增加安全留白，最后一行不再被遮挡。
- README、架构说明、用户指南补充架构、签名、许可、崩溃日志与 v0.2 边界。

### Fixed

- 修复内核文件改名后，`mihomo -t` 相关测试与开发脚本找不到二进制的问题（测试按架构选择，保留旧名回退）。
- 修复渲染层错误回传未被静态门禁识别的问题，`reportError` 现在是真实调用链的一部分。
- 更新模块测试在严格 SHA-256 策略下会挂起的问题：补齐校验值并新增「缺 SHA-256 直接拒绝」用例。

### Known limitations

- 仓库默认产物为 **ad-hoc 签名**，不能通过 Apple 公证；对外分发必须自备 Developer ID 证书与公证凭据。
- 仍只内置 mihomo 内核，xray / sing-box 多内核切换与独立 GeoFiles 管理界面未实现。
- `USER-AGENT` / `URL-REGEX` / `PROTOCOL` 等内容型规则仍依赖 MITM 等效实现。

## [0.1.0] - 2026-12-18

首个可用版本：Shadowrocket 风格首页与交互、订阅/节点、策略组、分流规则、场景自动切换、DNS、MITM、重写、Hosts、脚本、模块、流量与日志、托盘、URL Scheme、系统代理与 TUN 安全护栏。