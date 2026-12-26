# v0.5.0 性能专项实测（对比 v0.4.2）

本报告只记录可以复现的实测结果，不估算、不修饰。测量脚本随仓库提供：`scripts/perf-bench.cjs`。

## 1. 测试环境与方法

| 项 | 值 |
|---|---|
| 测试日期 | 2026-12-21 |
| 机器 | MacBook Pro，Intel Core i5-2415M @ 2.30 GHz，16 GB 内存 |
| 系统 | macOS 15.8.1（24H32） |
| 对照 A | v0.4.2，由提交 `b64c3af` 在 `/tmp/imr-042-src` 用同一套 electron-builder 重建的 x64 `.app`（与 universal 包在 Intel 上运行同一架构） |
| 对照 B | v0.5.0，`dist/imRocket-0.5.0-universal.dmg` 安装到 `/Applications/iMrocket.app` |
| 每次启动 | 全新临时 `userData`，写入固定最小设置（端口 17990 / 19190、`sysProxyOn: false`、窄窗、中文、关闭自动更新），`IMROCKET_E2E=1`，不改系统代理、不读写真实用户配置 |
| 采样 | 从拉起进程到 `.app-shell` 可见记 `tVisible`；记录 `DOMContentLoaded`；再空闲等待 4 秒，读取 `app.getAppMetrics()` 汇总进程数与 `workingSetSize`，读取 `performance.memory.usedJSHeapSize` |
| 顺序 | A/B 交替 6 对并轮换先后顺序（奇数次先 A 后 B，偶数次先 B 后 A），共 12 次独立启动 |
| 负载说明 | 测试期间宿主负载较高（load average 一度约 36），绝对耗时偏大且波动明显，因此同时给出中位数、均值与逐次原始值 |

复现命令（单版本 3 次）：

```bash
node scripts/perf-bench.cjs --exe "/Applications/iMrocket.app/Contents/MacOS/iMrocket" --label v0.5.0 --runs 3
```

## 2. 汇总结果（n = 6 / 版本）

| 指标 | v0.4.2 中位数 | v0.5.0 中位数 | 变化 | v0.4.2 均值 | v0.5.0 均值 | 变化 |
|---|---:|---:|---:|---:|---:|---:|
| 启动到首屏可见 `tVisible` | 6667 ms | **5119 ms** | **-23.2%** | 6700.2 ms | **5064.7 ms** | **-24.4%** |
| `DOMContentLoaded` | 1805 ms | **1209 ms** | **-33.0%** | 1947.7 ms | **1276.8 ms** | **-34.5%** |
| 空闲 4 秒后总工作集 | 327.6 MB | **307.2 MB** | **-6.2%** | 359.7 MB | **308.3 MB** | **-14.3%** |
| 进程数 | 3 | **2.5** | **-0.5** | 3.3 | **2.5** | **-0.8** |
| 渲染层 JS 堆 | 9.5 MB | 9.5 MB | 持平 | 9.5 MB | 9.5 MB | 持平 |

进程类型拆分后的对比更直接（GPU 进程由 Chromium 按需拉起/退出，两版都会出现，带 GPU 时总工作集约多 70–75 MB）：

| 运行形态 | v0.4.2 | v0.5.0 | 变化 |
|---|---|---|---|
| 无 GPU 进程（Browser + Tab，v0.4.2 另含 Utility） | 326.1 / 326.8 / 326.9 / 328.2 MB，3 进程 | **261.9 / 262.2 / 263.1 MB，2 进程** | **约 -64 MB（-19.5%），少 1 个 Utility 进程** |
| 含 GPU 进程 | 423.3 / 426.8 MB，4 进程 | **351.3 / 355.6 / 355.9 MB，3 进程** | **约 -71 MB（-16.8%），少 1 个 Utility 进程** |

## 3. 逐次原始数据（交替顺序）

| 次序 | 版本 | tVisible (ms) | DCL (ms) | 工作集 (MB) | 进程数 | 进程类型 | JS 堆 (MB) |
|---:|---|---:|---:|---:|---:|---|---:|
| 1 | v0.4.2 | 7097 | 1798 | 328.2 | 3 | Browser, Utility, Tab | 9.5 |
| 1 | v0.5.0 | 5192 | 1362 | 355.9 | 3 | Browser, Tab, GPU | 9.5 |
| 2 | v0.5.0 | 5514 | 1760 | 355.6 | 3 | Browser, Tab, GPU | 9.5 |
| 2 | v0.4.2 | 7305 | 1599 | 423.3 | 4 | Browser, Utility, Tab, GPU | 9.5 |
| 3 | v0.4.2 | 6089 | 1595 | 426.8 | 4 | Browser, Utility, Tab, GPU | 9.5 |
| 3 | v0.5.0 | 5046 | 1084 | 261.9 | 2 | Browser, Tab | 9.5 |
| 4 | v0.5.0 | 5484 | 1185 | 263.1 | 2 | Browser, Tab | 9.5 |
| 4 | v0.4.2 | 5685 | 2138 | 326.8 | 3 | Browser, Utility, Tab | 9.5 |
| 5 | v0.4.2 | 6237 | 1812 | 326.9 | 3 | Browser, Utility, Tab | 9.5 |
| 5 | v0.5.0 | 4278 | 1233 | 351.3 | 3 | Browser, Tab, GPU | 9.5 |
| 6 | v0.5.0 | 4874 | 1037 | 262.2 | 2 | Browser, Tab | 9.5 |
| 6 | v0.4.2 | 7788 | 2744 | 326.1 | 3 | Browser, Utility, Tab | 9.5 |

## 4. 产物体积变化

| 产物 | v0.4.2 | v0.5.0 | 说明 |
|---|---:|---:|---|
| 首屏主 JS（未压缩 / gzip） | 472,360 B / 117,729 B | **290,113 B / 69,445 B** | 主包 -38.6%（gzip -41.0%），首屏骨架只需主包即可绘制 |
| 首页 chunk（未压缩 / gzip） | 包含在主包内 | 74,786 B / 14,510 B | 异步加载，带火箭图标加载占位，不再阻塞主包解析 |
| 中文首页总 JS（主包 + 首页 chunk） | 472,360 B / 117,729 B | **364,899 B / 83,955 B** | -22.8%（gzip -28.7%）；英文词典在中文模式下完全不加载 |
| 英文词典 chunk（未压缩 / gzip） | 包含在主包内 | 98,729 B / 32,902 B | 仅切换到英文时动态加载，且加载完成后才重建子串翻译表 |
| 首屏 CSS（未压缩） | 110,524 B | 95,563 B + 首页 15,191 B = 110,754 B | 基本持平（新增运行状态卡与双列栅格样式） |
| DMG 安装包 | 284,456,800 B | 284,487,379 B | 体积基本持平，主要来自 Electron/mihomo 与双架构资源 |

## 5. 改动如何对应到指标

1. **首屏 JS 更小、骨架先出**：`HomeView` 与 `GlobalSearch` 都改为 `defineAsyncComponent`，主包从 472 KB 降到 290 KB；中文默认不再静态打入英文词典，且 `i18n.ts` 只在英文模式挂 `MutationObserver`，切回中文立即断开并置空；`loadEnglishDict()` 加载完成后才重建 `PHRASES` 子串兜底表（修复懒加载后的英文翻译缺口）。对应 `tVisible` 与 `DOMContentLoaded` 下降。
2. **首帧后再做重活**：首次启动的配置重建、约 20 MB geo 数据库复制改到窗口 `ready-to-show` 之后执行（1.5 秒兜底），`startKernel()` 仍会等待 geo 完成；`ensureGeoData()` 使用 `fs.promises` 并发复制。避免与首屏绘制争抢主线程与磁盘。
3. **常驻进程更少**：启用 Chromium `NetworkServiceInProcess2`，把网络服务合并进 Browser 主进程。本应用对外请求全部走 Node/mihomo，网络服务只负责本地 `file://` 资源，合并后空闲时少一个约 60 MB 的 Utility 进程（进程类型从 Browser/Utility/Tab[+GPU] 变为 Browser/Tab[+GPU]）。对应总工作集与进程数下降。E2E 205 项在本开关下完整通过。
4. **宽屏信息密度**：首页宽屏新增「运行状态」卡（PID、内核版本、启动时间、混合端口、路由模式、DNS 模式、应用内存、句柄 / 延迟；30 秒可见时轮询、卸载清理），配置页与数据页改为双列栅格（导航与首屏概览通栏）。

## 6. 口径与边界

- 工作集是把 Electron 各进程 `workingSetSize` 相加，共享页会被重复计入，因此只用于同机相对比较，不等于整机实际物理内存增量。
- GPU 进程是否驻留由 Chromium 决定，同一版本不同次运行可能相差约 70–75 MB；上表同时给出总体与按是否含 GPU 拆分的对比。
- 宿主机负载变化会让单次耗时出现秒级波动，报告以 6 对交替测量的中位数和均值为主，并附上全部原始值供复核。
- 本专项只覆盖冷启动、空载 4 秒后的进程数/工作集/JS 堆与产物体积；真实 72 小时长稳仍需发布后持续观察，不在此报告内宣称已完成。
---

# v0.8.0 审计与性能对比（v0.7.0 → v0.8.0）

本节只列本轮同脚本、同机、隔离实例（独立临时 userData、端口 27897/29090、`IMROCKET_E2E=1`、`wideLayout: false`、`--disable-gpu`）的实测值。测量期间宿主负载很高（load average 53/78/68），启动类绝对耗时的单次波动达到数秒，因此只报中位数并注明波动，不对启动宣称显著提升。

## 7.1 方法

- 新脚本 `scripts/perf-v080.cjs`：每次启动记录 `tFirstWindow / tDom / tShell / tHome / tCore`（首窗出现 / DOMContentLoaded / `.app-shell` 出现 / 首页卡片出现 / 内核端口就绪），空闲 15 秒采可见态 RSS+CPU，再 `win.hide()` 空闲 15 秒采隐藏态 RSS+CPU。RSS 为主进程全部后代进程 `rss` 求和；CPU% 为采样窗口内后代进程 CPU 时间增量 / 墙钟时间。
- 基线：v0.7.0 源码（HEAD `7e4ff2a`）`npm run build` 后的 `out/`，4 次启动，`/tmp/perf-base-v070.json`；优化后：v0.8.0 同机 `out/`，4 次启动，`/tmp/perf-v080-new.json`。
- `sub:list`：`node scripts/perf-sub-list.cjs "/Users/zhouchao/Library/Application Support/iMrocket/subscriptions.json" 20`（只读真实订阅文件）。

## 7.2 产物（dev `out/`）

| 产物 | v0.7.0 | v0.8.0 | 变化 |
|---|---:|---:|---:|
| `out/main` | 615,137 B | 615,138 B | +1 B |
| `out/preload` | 12,173 B | 12,194 B | +21 B |
| `out/renderer`（47 文件） | 1,679,082 B | 1,679,298 B | +216 B（+0.01%） |

包体基本持平：本版没有新增页面或依赖，只增加了轻量状态字段与几行门控代码。

## 7.3 启动（4 次，dev 构建，宿主高负载）

| 指标 | v0.7.0 中位数 | v0.8.0 中位数 | v0.8.0 稳态中位数（去第 1 次冷启动） |
|---|---:|---:|---:|
| tFirstWindow | 5530 ms | 5080 ms | 4093 ms |
| tDom | 6193 ms | 5372 ms | 4572 ms |
| tShell | 6369 ms | 6814 ms | 5804 ms |
| tHome | 6467 ms | 6899 ms | 5951 ms |
| tCore | 10322 ms | 11057 ms | 10482 ms |

逐次原始值：v0.7.0 `tFirstWindow` = 3868 / 5937 / 5530 / 5451；v0.8.0 = 9168 / 5080 / 4093 / 3445（第 1 次为离群值，同一时段宿主 load avg 50+）。**结论：启动未变慢也没有可证的显著改善；本轮没有针对启动路径做改动**（`sub:list` 瘦身只减少 IPC 载荷，不改变首窗呈现时机）。

## 7.4 空闲资源（15 s 窗口）

| 状态 | v0.7.0 | v0.8.0 | 说明 |
|---|---|---|---|
| 可见 RSS | 420.6 MB | 417.6 MB | -0.7%，共享页计数口径，波动内 |
| 可见 CPU | 1.77% | 2.20% | 宿主负载波动，不能归因于本版 |
| 隐藏 RSS | 416.8 MB | 416.7 MB | 持平 |
| 隐藏 CPU | 2.29% | 2.10% | -0.19 个百分点；空闲实例 0 连接，高频门控省下的 payload 很小，**不宣称量化收益** |
| 进程数 | 6 | 6 | main + renderer + gpu + helper + mihomo + guard |

高频推送门控（`evt:traffic/connections/memory/log` 只在窗口可见时发送）收益随活跃连接数与日志量线性增长；本轮没有构造 100+ 并发连接压力场景，只保留静态与行为断言（`tests/v080-audit.test.cjs`）+ E2E 回前台对账路径不回归。

## 7.5 IPC / 轮询（本轮可定量的部分）

| 项 | 改前 | 改后 | 证据 |
|---|---|---|---|
| `sub:list` IPC 载荷（真实 885 KB 订阅文件） | 885,060 B | 1,282 B（-99.86%） | `scripts/perf-sub-list.cjs` |
| `sub:list` 构建 + `structuredClone` 中位数（20 次） | 3.18 ms | 1.92 ms | 同上 |
| `core:status` 后台轮询（每 2 s） | 200 条日志 + bin/configPath | `logs: []`、不 stat、不拼路径 | `App.vue` `coreStatus(true)`；`tests/v080-audit.test.cjs` |
| 规则集自动更新轮询 | 60 s/次，每次同步读盘解析 settings.json | 5 分钟/次 | `tests/v080-audit.test.cjs` |
| `syncTrayState` | 每次 3 次 `loadSettings()` | 1 次 | `tests/v080-audit.test.cjs` |
| MITM 页（停留时） | 每 2 s 拉 status + records（隐藏也拉） | 隐藏不拉；未运行只拉 status | `tests/v080-audit.test.cjs` |
| 弹层观察者 | 每次 DOM 变更加一次 `sync()`（全量查询弹层） | 每帧最多 1 次 | `modal.ts` |

## 7.6 与 Shadowrocket / v2rayN 的口径

- 两家客户端都是闭源/异构技术栈（Shadowrocket 为 iOS/macOS App Store 应用，v2rayN 为 Windows 桌面 .NET/WPF），没有与本机同口径（同一脚本、同一台 2011 款 i5、同一环境）的公开启动/内存/CPU 数据，**不做数字对比，也不宣称在资源占用上超越它们**。
- 可比较的是能力维度，继续沿用 `docs/COMPETITIVE-AUDIT-2026-12.md` §16 的评分口径与差距说明（资源性能 6.4、分发更新 4.5 等低分维度本轮没有结构性变化）。
