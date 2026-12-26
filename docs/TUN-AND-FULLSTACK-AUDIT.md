# iMrocket 全栈根因修复与对标原版小火箭审计报告

本报告基于真机源码审查、线上日志取证、隔离 root 真机测试与 GitHub 开源竞品源码学习编写。所有「已修复」项均经过测试或编译验证。

## 一、用户反馈的 6 类症状与对应根因（全部查实）

| 用户现象 | 根因（代码级实锤） | 处理状态 |
| --- | --- | --- |
| TUN 启动不了、不能用 | 原生壳 `setTunSync` 只改 settings 不 rebuild `config.yaml`（内核根本没加载 tun 段）；`checkTunActive` 用 `route get default` 查 utun 而 mihomo 用 /1 二分路由；关闭 TUN 用热载导致 utun 路由撤不掉；失败不回滚系统代理造成断网；Studio 提前写脏 `tun.enable` | **已修复并真机验证 8/8**（见下文） |
| 节点详情弹窗关不掉 | 原生 `NodeDetailSheet` 源码里**没有任何关闭按钮**；测速回调重写 `detailNode` 引用触发 `.sheet(item:)` 重呈现 | **已修复**：右上角 X + 底部关闭按钮 + Esc + ⌘W + 关闭回调显式解绑，且禁止测速回调重置 item 源 |
| 弹窗交互差、一碰就关 / Esc 失灵 | Studio `ConfirmSheet` 遮罩未加 `.self`（点内部 padding 都触发取消）；全局 `modal.ts` 按 Esc 用 `mask.click()` 合成冒泡点击会误关多层弹窗；`AppSheet` 未 `Teleport` 到 body 受父级布局裁剪 | **已统一重构**：全部改用真实关闭/取消按钮触发、`.self` 防冒泡、`Teleport to=body` |
| 点订阅更新没反应、不知道是更新了还是没更新 | 订阅核心层无条件覆盖 `content` 并刷新 `updatedAt`（内容完全没变也显示「刚刚更新」）；批量更新只要 HTTP 通了就报 `ok:true`；原生壳热重载结果 `_ =` 吞掉；首页/节点页/订阅页各自维护本地缓存，只刷当前页 | **已重构**：内容哈希（SHA-256）差异对比，真实返回 `changed`/`nodeDelta`/`contentChangedCount`；未变化明确提示「已检查，内容无变化（N 节点）」，有变化提示「N 节点（+Δ），已同步到节点组」；热重载失败如实报失败；新增 `engine.dataRevision` 全局广播让首页/节点页/订阅页同时刷新；顺带修复原生自动更新把 ISO 时间字符串当数字解析成 0 导致每次误判到期的 Bug |
| 终端能开很多个 App / 工具箱多开 | 原生壳 `openStudio` 只要 `studioProcess` 不在手里就每次 spawn 一个新 Electron，靠「新实例触发 Electron 单实例锁自己退出」来唤醒窗口；连点时还会并发 spawn；「返回主控制台」依赖关闭窗口即 `app.quit()` 退出主进程 | **已彻底重构**：原生壳有 Studio 在跑时直接通过 `userData/studio.sock` 发送 `SHOW` 命令唤醒原窗口（不再 spawn 任何新 Electron 进程）+ `studioLaunching` 连点防抖；`studio.sock` 监听严格放在拿到单实例锁之后防止第二实例误删 socket |
| 点状态栏退出，应用没全退 | 原生壳 `shutdownForQuit` 只停 mihomo 和自身控制 socket，从不通知 Studio 退出 | **已修复**：原生壳退出先给所有 `studio.sock` 发 `QUIT` 并兜底清理属于本应用包的 Studio 进程，实现一键全退 |
| 切窗口 / 关工具箱，内核更新就中断 | Studio 的窗口 `close` 事件写死了 `app.quit()`（「返回主控制台」也故意走退出主进程）；内核更新走 Electron 自己的 `startCore()` 拉起非原生壳托管的内核导致原生壳守护冲突；下载用 `arrayBuffer()` 一次性读内存无进度 | **已重构为原生壳常驻后台状态机**：Studio 关窗口只隐藏不退出；内核更新由原生壳后台启动独立子进程流式下载（每 1% 回调进度），安装到用户目录 `userData/kernels/bin/`（**不修改 `.app` 包内签名文件，因此不需要输入管理员密码、不破坏代码签名**），写指针 `kernel-bin-mihomo.path` 后由原生壳统一重启验证，启动失败自动回滚旧指针；原生与 Studio 进度条均从原生状态机轮询，切窗口/关窗口重开进度实时恢复 |

## 二、「高级工具里分流/重写/Hosts/脚本/模块/场景是不是伪功能？」深度审计

结论：功能代码本身大多存在且单测能过，但在「原生壳主程序 + 按需 Studio」的新架构下存在 3 条真实断流，导致用户在主程序里根本用不出效果，体验上就成了伪功能：

1. **重写 / 脚本 / UA 规则断流（本次已打通）**：
   - 旧实现保存 `rewrite:set` 和 `scripts:set` 只更新内存变量 `setRewriteConfig`/`setScripts`（不写配置、不启动 MITM 增强服务、不切代理端口）。而分流规则里的 `USER-AGENT`/`URL-REGEX`/`REJECT-*` 规则在 mihomo 里被丢弃只存于 MITM 层，只有流量走到 `7898` 增强端口才执行，但系统代理固定走 `7897`——结果**配置成功保存但 0 条被执行**。
   - 打通方案：新增 `hasHttpEnhancements` 与 `ensureEnhancementsSync`——检测到存在启用的重写/HTTP 脚本/UA 降级规则时，自动拉起 7898 增强代理服务，自动把规则关联域名并入解密白名单（其余 HTTPS 仍走纯 TCP 透传不拆证书），并将系统代理入口切换到 7898（上游仍走 mihomo 7897 分流）。原生壳 `sysProxyApplyPort()` 带 TCP 存活探活保护，增强服务未监听时自动回退 7897，绝不把系统代理指向死端口。
2. **场景功能双字段脱节（本次已打通）**：
   - 场景管理页 `ScenesView.vue` 读写 `settings.netScenes`；而 `subscription.ts` 生成规则时读 `settings.scenes`、`scene:apply` handler 也只查 `s.scenes`——两套字段名各说各话，用户在场景页建的场景进不到内核规则！
   - 已修复：`buildConfig` 和 `scene:apply` 均同时兼容合并读取 `settings.scenes` 与 `settings.netScenes`。
3. **Hosts / 场景 / 原生分流的生效边界明确化（消除「以为生效其实没跑」）**：
   - Hosts 和原生分流规则由 mihomo `config.yaml` 直接执行，走 7897 或 TUN 都会生效（`hosts:set` 已调 `applyConfigHot()` 热载）。但 `toMihomoHosts` 对 `server:` 形式的 Hosts 规则会放进 `skipped` 返回——本次在 UI 新增统一的 **`FeatureStatusBanner` 实时生效状态条**，挂载在重写/脚本/Hosts/模块/分流规则五个页面顶部，每 4 秒轮询真实后端接口（检测增强端口是否真实监听、系统代理是否接管），并配「立即生效」按钮（点击真的去开启系统代理并刷新状态）。

## 三、向 GitHub 优秀竞品学习的先进做法（已吸收落地）
通过 `gh api` 直接阅读了 `clash-verge-rev/clash-verge-rev` 的 `src/pages/_navigation-meta.ts` 与 `rules.tsx`：
- **顶级导航极度克制**：Verge 一级页面只有 8 个（home/proxies/profiles/connections/rules/logs/unlock/settings），绝不在顶级导航堆砌 20 个标签。
  → 落地：我们把工具箱侧边栏收敛为 **3 组各 ≤5 项、与主窗口零重复**（剔除重复的节点管理/订阅管理/配置档案平铺项），主窗口负责首页/节点/订阅/设置，工具箱专注「监控与诊断 / 分流与网络 / 重写与增强」。
- **按页面可见性刷新数据**：Verge 使用 `useVisibility` 仅在页面可见时拉取规则/连接。
  → 对应：原生壳在窗口关闭释放视图树、`visibleCount` 计数配对后不再做无效 `/connections` 轮询。

## 四、与原版小火箭的真实差距与精品化方向（诚实评估）
- **当前真实水位**：解决本次查出的 TUN、弹窗、订阅假更新、多开和生命周期脱节之后，桌面日常核心链路的可靠性大幅追近；但在「一个 App 里原生直达规则/策略组/连接面板」上，仍有工具箱窗口切换这一层物理隔阂。
- **与小火箭比还差在哪（下一步超越路线）**：
  1. **原生主窗口内直接集成高频页**：把「实时连接（看这条连接为什么走这个节点、一键加规则）」和「规则快速增删/分流预览」做成原生 SwiftUI 抽屉页或侧栏项（直接读 mihomo `/connections` 的 `rule`/`rulePayload` 字段），用户 90% 的操作不用离开原生轻量主窗口。
  2. **统一 Apple 视觉体系**：主窗口与高级页统一系统语义色（`Color.accentColor` 动态品牌色替代硬编码 X 蓝）、统一的 12–14pt 连续圆角材质卡片、去掉卡片底部多余的解释性灰字（改用 hover 提示或 info 按钮按需查看）。
  3. **Developer ID 签名公证 + 原生键盘 ⌘K 快捷操作面板**：消除非公证分发拦截；用键盘模糊搜索一步完成切节点/切模式/开关 TUN（桌面端独有的超越手机小火箭体验）。

## 六、最新线上实测追加验证（最后一轮收尾）

1. **线上真实 TUN 开/关测试发现并根治了「关闭指令被队列丢弃」的致命稳定性 Bug**：
   - 线上实测新版 TUN 已成功拉起 root 内核并建立 utun 路由（`tunActive: true`），但第一次关闭请求返回了 `控制队列繁忙，过期请求已丢弃`。
   - 根因：原生壳把 `applyPostCoreConnectedState` 中的出口 IP 外网 HTTP 探测（最长同步阻塞 10 秒）放在控制串行队列里执行，连续操作把队列堵满超过 20 秒后，触发了「排队超 20 秒丢弃」策略，把用户关 TUN 的救命请求丢了。
   - 根治修复：① 出口 IP 探测改到独立后台队列异步执行，绝不阻塞串行控制队列；② `on / off / tun / sysproxy` 关键用户开关指令标记为 `isCriticalControl` 永不丢弃、等待上限放宽到 240 秒；③ 已新增防回归断言并在线上热切换最新二进制（内核 PID 不变、代理 204 不断）。
2. **全机防多开线上实证**：替换后连续从 `open -a`（2 次）+ 终端直接执行二进制（1 次）同时启动 iMrocket，日志显示 `another native shell is running; notify /show and exit`，全机最终只有 1 个原生壳进程。
3. **最终全量验收记录**：100 个门禁套件 **1838 项断言 0 失败**；隔离真机 E2E 全绿——生命周期单实例与全退 6/6、原生全链路 41/41、TUN 隔离 8/8、免费池 11/11、密钥 401 保护 3/3。

## 七、第 135 轮实测修复（2026-12-25 下午，真机取证）

1. **高级工具箱每页左上角多出的「返回」按钮**：根因是 `NavBar.vue` 的 `back` 默认 `true`，20+ 个工具箱页面只有 4 个显式关闭；宽屏模式左侧栏一直可见，返回按钮纯属重复。修复：`.app-shell.wide .navbar .nav-back { display:none }`（紧凑窗口仍保留返回），并在工具箱侧栏底部加唯一「主窗口」入口（关闭工具箱并回到主控制台），不再每页重复。
2. **主窗口「一键体检修复」永远显示「体检通过」**：`runHeal()` 读的是 `r["repaired"] as? [String]` / `r["remainingIssues"]`——但 `autoHeal()` 实际契约是 `repaired: Bool / remaining: [String] / summary / changed / steps`，两个 key 都不存在→永远为空→永远「体检通过」。已按真实契约读 `summary` 与 `remaining`。
3. **状态栏下拉「体检」点了没反应**：只是 `engine.queue.async { _ = autoHeal() }` 静默执行、没有任何结果反馈。已加 `healBusy` / `healText` 状态，按钮变「体检中…」，结果显示真实 summary 或剩余问题。
4. **点退出后进程还在/资源不释放（真死锁）**：`applicationShouldTerminate` 返回 `.terminateLater` 后主线程进入 AppKit 的 `_shouldTerminate` 嵌套 runloop，该 runloop 不消化 main dispatch queue；`shutdownForQuit` 的 completion 用 `DispatchQueue.main.async` 回调 → 永远不到 → `NSApp.reply(toApplicationShouldTerminate:)` 发不出去 → 退出永久卡住。修复：completion 改在引擎队列直接调用，主线程用信号量同步等待后直接 `return .terminateNow`。
5. **退出清理排在长任务后面导致超时留孤儿**：sample 抓栈证明退出时 `imrocket.engine` 队列正卡在 `guardTick → SysProxyManager.apply → networksetup Shell.run`（每调用 15s 超时）；12 秒等待超时后直接 terminateNow 会把 mihomo 与 Studio 留在后台。修复：超时即走主线程 `forceQuitCleanup()`：先 `HelperBridge STOP` + `stopStaleCoreProcesses()` + Studio `QUIT`/pkill（必须快），系统代理还原放独立线程最多等 3 秒，再等端口空闲。
6. **原生 SwiftUI 主窗口根本没有内核升级入口**（上轮提交说明写了但实际没加）：已加「内核升级」分组：显示 `uiKernel + uiCoreVersion`、常驻「更新内核」按钮、进度条、真实阶段文案（downloading/verifying/installing/restarting/error/done）。
7. **内核更新状态解析没有行缓冲**：`readabilityHandler` 拿到的 pipe 数据可任意分片，一行可能被截成两半 → `__CORE_PROGRESS__` JSON 解析丢失；还接了 `p.standardError = Pipe()` 但从不读 → 子进程写满 64KB 会阻塞。修复：加 pending 行缓冲 + stderr 合并到同一管道。
8. **代理下载没有进度、且坏代理要等 10 分钟才回退直连**：`downloadViaProxy` 没有 `onProgress`；把 10 分钟整段 timeout 当 socket 空闲超时→节点不通时进度条长期卡 0%。修复：`buffer` 用 Transform 逐块计数回传 `onProgress`；新增 `idleTimeoutMs`（代理下载 30 秒无新数据即判定失败）快速回退直连。实测：真实 GitHub 下载 101 条 `__CORE_PROGRESS__`（0→100%），最终 `__WORKER_JSON__ ok:true`。
9. **`v1.19.35` vs `1.19.36` 版本比较**：`runningVer.lowercased() == version.lowercased()` 永远不等（v 前缀），重复下载同一版本。已统一去 v 前缀后再比，相等直接 done。回滚分支补 `refreshCoreState()`。
10. **「停净所有旧内核并等端口释放」上轮写了但没落地**：`stopDirectChild()` 仍只停 `childProc` 或 pid 文件那一个。已补 `stopStaleCoreProcesses()`（ps 枚举 command 含 `userData/config.yaml|json` 的 mihomo/sing-box 才杀，绝不误伤）与 `isTcpPortBusy` 等待 mixed/controller 端口 ≤5s 释放。
11. **新增 `/quit` 控制路由 + `imrocket quit` CLI**（与 `imrocket status/on/off/show` 一致）：走 `NSApp.terminate → applicationShouldTerminate → shutdownForQuit` 完整清理链。新增 `tests/e2e-quit-cleanup.cjs`（隔离真机）。
12. **工具箱补全出口检验**：`window.api.*` 201 个方法 0 缺失；preload 的 181 个 `ipcRenderer.invoke` 通道全部有 `ipcMain.handle`（无假按钮）；`TODO/FIXME/占位/未实现` 0 处；RouteView / ScenesView / GroupsView / InsightsView / ConnectionsView 的按钮均接真实后端。
13. **新增 `tests/e2e-kernel-update.cjs`**：隔离原生壳 `/kernel-update` → 下载进度 >0 → verifying/installing/restarting → 指针落地 → `/on` 后 coreVersion 变成新版本，全链路真机校验。

