# Changelog

本项目的版本变更记录，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [2.0.1] - 2026-12-26（紧凑底栏滚动收缩修复 · 手册对照）

### Fixed

- **紧凑底栏上滑收缩 / 下滑展开在 macOS 上完全失效（实测复现）**：`handleScroll` 只在初始调用 1 次、滚动后永不更新；根因是 macOS SwiftUI ScrollView 滚动后 `onPreferenceChange` 不再触发（`.named` / `.global` 都无效）。改为 `ScrollOffsetSpy: NSViewRepresentable` 找 enclosing NSScrollView → 监听 clipView `NSView.boundsDidChangeNotification` → 用 `bounds.origin.y` 驱动 `handleScroll`。修复后离屏 harness 实测：向下滚动 collapsed=true（收缩首页胶囊），向上 collapsed=false（展开底栏），回到顶部自动展开。
- 去掉死掉的 `ScrollOffsetKey` PreferenceKey；`handleScroll` 改为正 offset 语义（向下滚动 offset 增大）。
- 新增 `docs/SHADOWROCKET-MANUAL-GAP-139.md`：对照 lowertop.github.io/Shadowrocket 手册 91 节的差距清单（已有 / 值得补 / 不学）。

## [2.0.0] - 2026-12-25（新基线 · 原生连接页 + ⌘K 命令面板 + 紧凑底栏重做）

> **取代全部旧版本**：v2.0.0 为唯一起点基线。

### Added

- **原生主窗口「连接」页**：直读内核 `/connections`，显示每条连接的域名/IP、命中规则（rule + payload）、节点链、进程、网络类型与上下行字节；支持搜索、单条断开、全部断开，2 秒自动刷新。不用开工具箱。
- **⌘K 命令面板**（显示 → 打开命令面板）：模糊搜索「页面 / 节点 / 开关 / 模式」并一步执行（切页、切节点、开关连接、系统代理、TUN、规则/全局/直连模式）。
- 新增 `tests/e2e-quit-cleanup.cjs`、`tests/e2e-kernel-update.cjs`（均隔离真机，不碰线上代理）。

### Changed

- **紧凑窗口尺寸** 430×790 → 400×760（最小 360×560），无侧栏时保持手机比例；窗口 frame autosave 恢复的过宽尺寸自动收回 400。
- **紧凑悬浮底栏**：展开态也留 12pt 底部呼吸空间（以前只有收起态有）；滚动收缩阈值 7→4px 更及时；Tab 按钮宽 74→64 以容纳第 5 个「连接」Tab。
- 版本号统一升为 2.0.0（package.json / package-lock.json / MCP VERSION / 测试断言）。

### Fixed

- 去掉工具箱宽屏每页多余「返回」按钮（仅留侧栏底部唯一「主窗口」入口）。
- 修复「一键体检修复」读错字段而永远显示「体检通过」的假成功；状态栏「体检」加真实结果反馈。
- 修复「退出」死锁（`applicationShouldTerminate` 返回 `.terminateLater` 后模态嵌套 runloop 不消化 main dispatch queue）；超时走 `forceQuitCleanup` 先杀内核退 Studio。
- 原生 SwiftUI 设置页补「内核升级」入口；修内核下载代理路径无进度 / 管道无行缓冲 / v 前缀版本比较 / 坏代理 10 分钟才回退。
- 补回 `stopStaleCoreProcesses()` 与 `isTcpPortBusy` 端口等待；新增 `/quit` 控制路由与 `imrocket quit` CLI。

### Verified (v2.0.0)

- 已安装 `/Applications` 整包真机 E2E：`e2e-kernel-switch` 7/7、`e2e-kernel-update` 9/9、`e2e-quit-cleanup` 10/10。
- 全量门禁 `tests/run-all.sh`：1840 断言 0 失败。

> 旧版本的变更记录已随旧版本清理；当前唯一基线为 v2.0.1。
