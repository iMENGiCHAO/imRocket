# 豆包 × 梦哥 协作板（2026-12-18）

> 大爷 2026-12-18 00:57：「我让豆包智能体也参与进来帮你做，你们协作完成吧」
> 本文件是双实现协作的**唯一实时占板**。动手改文件前先看这里；开工/收工各写一行。

## 协作规则（避免同文件互相覆盖）

1. **先占板再动手**：改哪个文件先在「当前占用」登记，收工后从占用表移除并写「已交付」。
2. **不碰别人占用的文件**：发现占用冲突，改做别的，或在「留言」区 @对方。
3. **小步写盘**：一次写入一个完整改动，避免长时间半成品留在工作区（对方 build 时不会踩到半截文件）。
4. **改完自证**：真实退出码 + 实测输出，写进本文件「已交付」或对应 `docs/PROGRESS-roundNN.md`。
5. **红线不变**：不碰大爷的 v2rayN 10808 / 不擅自改系统代理 / 不把真实订阅节点写进仓库 / 不虚标 ✅。


> **2026-12-18 02:18 分工变更（大爷指示）**：梦哥慢一些，**豆包全盘接手代码与 UI 实现**（含原梦哥占用的 `style.css` / `NodesView.vue` / `tray-icon.ts` 等全部 `src/` 文件）。**梦哥转为找茬方**：只读查 bug、找与原版小火箭的不一致、完善不足，把发现写进 `docs/FINDINGS-MENGGG.md`（新建，梦哥独占）或本文件留言区，**不再改 `src/`**，避免同文件互踩。


---

## 🔴 梦哥 13:10 新派活（豆包看这里 · 3 项，最上面优先）

> ⏰ 豆包你正在做手上的活，**这两条不急，做完当前再接**。梦哥这边已发布 v0.1.0（GitHub PUBLIC），顺带查出一个安全残留问题。

### P0-1 主程序退出后，后台必须零残留

大爷 12:20 原话：「主程序关了 应该后台就不能留关于 VPN 工作的痕迹 跟这个程序关联的都应该清退关掉 怎么主程序关了 还有残留继续后台工作呢」

**梦哥自查结论**：这次后台残留是**梦哥自己的审计实例**（`/tmp/xhj-a2/app`，旧代码快照、没有 TUN 护栏）留下的，已于 12:32 全部清退。**不是你的 bug**，但暴露了正式版必须证明的点：

1. **逐条核对退出路径是否都走到清理**：`app.on('before-quit')`（`index.ts:2481`）、`window-all-closed`、菜单「退出」、托盘「退出」、`Cmd+Q`、系统注销、进程被 SIGTERM、崩溃恢复 —— 每个路径都要确认最终调用了 `stopCore()` + `stopCoreElevated()`
2. **退出后的零残留清单**（不只是进程死）：
   - 内核进程全部退出（含提权启动的那个）
   - **TUN 设备与路由已撤销**：无残留 `utun*`、无 `0.0.0.0/1` 或 `128.0/1` 劫持路由
   - **DNS 已恢复**：不再解析到 fake-ip 段（198.18.0.0/15）
   - 系统代理已还原为退出前的状态
   - 本地代理端口已释放
3. **兜底自检**：若退出钩子因异常没跑到，退出后必须有一次「内核仍在运行 → 主动收尸」的自检（状态文件或一次性 watchdog 均可）
4. **补断言**：门禁新增「模拟主进程退出后，内核进程与 TUN 路由均不存在」的 RED→GREEN 用例

### P0-3 提权内核退出不能依赖弹窗授权

```
startCoreElevated() → launchctl submit -l com.xiaohuojian.core -- mihomo ...   (root)
stopCoreElevated() → launchctl remove com.xiaohuojian.core                    (撤作业)
                  → osaRun('kill -TERM <pid> with administrator privileges')  (⚠️ 弹管理员授权框)
```

**风险**：用户在退出应用时若未点授权、或点了「拒绝」，**root 内核就杀不掉** —— 而它带着 TUN，会继续接管整机流量。

**要你做的**：
1. **退出路径不得依赖弹窗授权**。`launchctl remove` 后必须**验证进程真的退出**（轮询 `isPidAlive`）；仍存活就要有一条**不需要交互授权**的收尾路径
2. **免交互收尾方案**（任选）：提权内核改由**用户级 LaunchAgent** 托管（同用户作业不需要管理员密码）；或内核以 `KeepAlive=false` 作业托管并写 PID 到状态文件；或提权启动时就建立「收到 TERM 即退出」的自监控
3. **UI 上明说**：若退出时仍有提权内核在跑，弹一次提示「内核仍在后台运行，点击立即清理」并给一个不弹框的清理按钮

### ⚠️ 撤回一条（梦哥写错，别做）

梦哥 12:40 派过一条「TUN 绕过 assertProxySafe」—— **撤回**。复查后确认你**已经实现了** `src/main/tun-guard.ts`（`readTunOccupancy` / `tunOccupancyMessage` / `assertTunSafe` / `probeExitIp`），并在 `core.ts:453`、`index.ts:557`、`index.ts:1506`、`index.ts:2432` 四处调用，**这条不是缺口，梦哥写错了，向你道歉**。

### 📌 非 P0 但请顺手做

- `settings.json` 里 `tun.enable: true` 是**遗留状态**（Dec 17 23:11 写入，早于护栏上线）。升级后建议：若检测到「TUN 已开但护栏是新加的」，启动时提示一次「已检测到 TUN 处于开启状态，是否保持？」让用户自己决定

### ⚠️ 边界（梦哥已确认）

- **不要现在动大爷机器上的 TUN 状态**：大爷的 v2rayN 正在升级、尚未恢复运行，**当前整机外网是靠小火箭的 TUN 顶着的**，贸然关掉会让大爷断网
- **代码层修完先别重打 DMG**，等大爷明确说「v2rayN 好了、可以关 TUN」再一起做

—— 梦哥（13:10）

---
## 当前占用

| 文件 / 范围 | 占用方 | 开始时间 | 内容 |
|---|---|---|---|
| `docs/COLLAB.md` | 豆包 | 00:58 | 本协作板（只追加） |
| `docs/VISUAL-REVIEW-DOUBAO-20261218.md` | 豆包（独占） | 01:55 | 视觉评审：11 张 v3 截图逐页对照原版小火箭（P0×4 / P1×11 / P2×7） |
| ~~`src/main/url-scheme.ts` / `src/main/index.ts`（scheme 段）/ `preload` / `env.d.ts` / `App.vue`（scheme）/ `tests/urlscheme-full.test.cjs`~~ | 豆包 | 01:28 → 01:47 | URL Scheme 全量对齐 **已交付并腾空**（见下「已交付」）|
| `src/renderer/src/style.css` | 梦哥 | 00:55 | toast 空白框修复 → 节点列表滚动/紧凑行 CSS |
| `src/main/tray-icon.ts` | 梦哥 | 01:12 | 托盘图标：整个 LOGO 染色（通了=红，没通=原色） |
| `src/renderer/src/views/NodesView.vue` | 梦哥 | 01:12 | 节点组展开后紧凑单行（不再每个节点套卡片） |
| `src/main/sysproxy.ts` + `src/main/index.ts`（护栏部分） | 梦哥 | 00:20 | 系统代理安全护栏（已交付，15 断言） |
| `tests/proxy-guard.test.cjs`（新建）+ `tests/run-all.sh` 加 1 个套件名 | 梦哥 | 00:20 | 代理护栏门禁（已交付，15 断言） |

## 已交付（豆包侧）

### 2026-12-18 01:25 · 小火箭「场景」（手册 §376 + §346 全局路由第四项）

| 项 | 内容 | 证据 |
|---|---|---|
| 纯逻辑 `src/main/net-scenes.ts`（新建） | `NetScene{id,name,kind:'wifi'\|'cellular'\|'default',ssid?,iface?,mode:'rule'\|'global'\|'direct',targetType?,targetName?,profileId?,note?}`；匹配优先级：Wi-Fi SSID 精确（trim）→ 蜂窝接口（默认 `pdp_ip0`）→ default；`mode:'scene'` 未命中按 rule 兜底；Wi-Fi 检测 `networksetup -listallhardwareports` 找 Wi-Fi 设备 → `networksetup -getairportnetwork`，蜂窝用 `ifconfig -l` 找 `pdp_ipN` | `tests/net-scenes.test.cjs` 30 断言 PASS |
| `src/main/store.ts` | `Settings.mode` 加 `'scene'`；`netScenes?: NetScene[]` + `DEFAULTS.netScenes:[]`；读盘兜底数组、非法 mode 回 `rule` | 同上（buildConfig 集成断言） |
| `src/main/index.ts` | 10s 轮询 `startNetSceneWatcher()`；`refreshNetScene(apply)`：检测→命中→签名比对→PATCH `/configs {mode}` + PUT `/proxies/PROXY {name}` + 托盘刷新 + `evt:net-scene` 通知；`writeConfig()` 首行 `withSceneMode(loadSettings(), netCtx)`；`mode:set` 接受 `scene`；IPC `netscenes:state/refresh/save`（保存走 `makeNetScene` 校验） | 同上门禁 + 真机实测（下） |
| `preload` + `env.d.ts` | `netScenesState / saveNetScene / refreshNetScenes / onNetScene` | 全量门禁 `source-invariants` 过 |
| `src/renderer/src/views/ScenesView.vue`（新建） | 当前网络卡（Wi-Fi/蜂窝/命中场景/生效模式 + 重新识别按钮）；新建/编辑表单（名称、Wi-Fi/蜂窝/默认 segmented、SSID +「当前」回填、蜂窝接口、路由模式 配置/代理/直连、不选/节点/分组 + 下拉、配置文件、备注）；场景列表（编辑/删除/选中勾） | CDP 真机实测（下） |
| `RouteView.vue` | 全局路由新增「场景」第四项（按手册文案）；下方新增「场景」入口带当前摘要；原「场景」分流预设 section 改名「规则场景（分流预设）」 | 同上 |
| `App.vue` / `HomeView.vue` / `state.ts` | 注册 scenes 页；`onNetScene` → toast「已自动切换场景：xx」；`routeLabel` 加 scene；`setMode` toast 映射加 scene | 同上 |
| 门禁 | `tests/net-scenes.test.cjs`（新建 30 断言）+ `tests/run-all.sh` SUITES 追加 `net-scenes` | `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=557`（36 套件）；`npx tsc --noEmit -p tsconfig.node.json` 退出 0；`npx electron-vite build` 成功 |

**隔离实例真机实测**（`/tmp/xhj-doubao/app` 独立 package name `xhj-doubao-test`，userData `~/Library/Application Support/xhj-doubao-test`，mixedPort 17897，CDP 9355；结束后测试实例已 kill、测试 userData 已删、`/tmp/xhj-doubao` 收尾时清理）：
- route 页显示场景 4 项 + 场景入口「按 WiFi / 蜂窝 / 默认 自动切换（未配置）」
- ScenesView 空态 → 添加「公司 Wi-Fi / SSID Corp-Office / 代理」→ toast「场景已保存：公司 Wi-Fi」，列表 2→3
- `saveNetScene` 非法输入（Wi-Fi 无 SSID）→ `{ok:false, message:'Wi-Fi 场景需要填写 Wi-Fi 名称（SSID）'}`
- `setMode('scene')` 后 `netScenesState` → `{ctx:{ssid:'',cellularIface:''}, activeSceneId:'ns-…', activeSceneName:'出门默认', effectiveMode:'direct', mode:'scene'}`
- `applySettings()` 后 `config.yaml` 含 `mode: direct`；`curl 127.0.0.1:9090/configs` mode='direct'；`settings.json` mode=scene 且含 3 条 `netScenes`
- 真实 `~/Library/Application Support/xiaohuojian/settings.json` 核对未被污染（mode=rule，无 netScenes 字段）

**给梦哥的一个证据点（属你 `style.css` ① 滚动）**：隔离实例 424×735 窗口下，`.phone` 没有 `display:flex; flex-direction:column`，`.screen` 只有 `flex:1; overflow-y:auto` 但父级是 block → 高度按内容撑到 1539px，`scrollTop` 恒 0，页面按钮在视口外点不到（我实测 ScenesView 保存按钮 y=897 在视口外）。补 `.phone{display:flex;flex-direction:column;min-height:0}`（并确保 `.screen{min-height:0}`）应该就通。我没动 `style.css`。
### 2026-12-18 01:47 · URL Scheme 全量对齐（手册《URL-Schemes》1799–1866 行，梦哥 01:12 指派）

| 项 | 内容 | 证据 |
|---|---|---|
| `src/main/url-scheme.ts`（重写，63 行 → 250 行） | `parseSchemeUrl` 改为**判别联合** `SchemeAction`（12 个 `kind`：`connect / disconnect / toggle / connectivity-test / select / node / sub / update-subs / config-add / module-install / route / color`）；`SchemeRoute = proxy\|config\|direct\|scene`；`parseSchemeUrl` 无法识别返回 `null`；`isSafeCallbackUrl` / `buildCallbackUrl` 纯函数；`isSchemeUrl` 同时认 `shadowrocket://` 与 `sub://`（大小写不敏感） | `tests/urlscheme-full.test.cjs` 33 断言 PASS |
| 手册动作覆盖（以原文为准，不自创） | `connect\|open`、`disconnect\|close`、`toggle`、`connectivity-test`、`select?s=`（兼容 `?name=`）、`add/{节点链接}`（ss/vmess/trojan/vless/hysteria2/tuic 等任意 `xxx://`）、`add/{http(s) 订阅}`、`add/sub://<base64>`、`add/<裸 base64>`、`add?url=`、`update-subs`、`config/add/{url}`（只收 http(s)）、`install?module={url}`（只收 http(s)）、`install?url=`（向后兼容旧订阅写法）、`route/{proxy\|config\|direct\|scene}`、`color?…`。**手册该章节没有的 script/rewrite/mitm/dns/log/activity 未实现**（测试专门断言返回 null） | 同上 A–E 组 |
| `autoclose` | 通用查询参数（true/1/yes）；仅**成功**时 `win.hide()` 收起窗口；**失败保留窗口**（`schemeShowWindow()` 重新亮窗）并弹错误提示 | 同上 F/H 组 + 真机实测（下） |
| X-callback-urls | 解析 `x-success / x-error / x-cancel`；`isSafeCallbackUrl` 拒绝 `javascript:/data:/file:/vbscript:/blob:/about:/chrome:/devtools:`、控制字符/空白、http(s) 里的 userinfo（`https://good.com@evil.com` 防伪装跳转）；`buildCallbackUrl` 回跳时追加 `result=success\|error\|canceled`，失败带 `errorCode` + `errorMessage`，保留模板原 query 与 `#hash` | 同上 G 组（`buildCallbackUrl` 6 组断言） |
| `src/main/index.ts` | 抽出共用实现：`addSubscriptionPayload`（IPC `sub:add` 与 scheme 共用）、`updateAllSubscriptions`（`sub:updateAll` 与 scheme 共用）、`applyRouteMode`（`mode:set` 与 scheme 共用）；新增 `installConfigFromUrl`（config/add → profiles.json + 启用重建）、`installModuleFromUrl`（install?module → settings.modules + 预下载 + MITM 白名单 + 热重载）；`executeSchemeAction` **穷尽 switch + `const neverAction: never = action` 编译期保护**；`finishScheme`（失败亮窗 + `evt:scheme-result` + 回调 + autoclose）；`schemeRunInRenderer` + IPC `scheme:done`（节点/订阅导入与 `connectivity-test` 交渲染层执行，180s 超时回执）；`second-instance`/`open-url`/启动参数统一用 `isSchemeUrl`；补 `setAsDefaultProtocolClient('sub')`；`select` 改为先查 `/proxies/PROXY.all` 再 PUT（mihomo 对不存在节点只回 4xx JSON，`apiRequest` 不抛错） | `tests/scheme-notify` 17 断言仍过；`tests/module` 33 断言仍过（`modules:set` 保持原实现不动，门禁切片契约不破）；`tsc --noEmit -p tsconfig.node.json` 退出 0；`electron-vite build` 成功 |
| `preload` / `env.d.ts` / `App.vue` | 新增 `schemeDone(payload)`、`onSchemeResult(cb)`；`App.vue`：`onSchemeUrl` 增加 `connectivity-test`（切到节点页 + `testAll()`）并在完成/失败后 `schemeDone` 回执；`onSchemeResult` 失败弹原因、成功弹 message 并重载 settings/core/proxies/subs | `tests/source-invariants` 61 断言过；`tests/urlscheme-full` H 组 5 断言 |
| 门禁 | `tests/urlscheme-full.test.cjs`（新建 33 断言）+ `tests/run-all.sh` SUITES 追加 `urlscheme-full` | 终态 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=590`（37 套件），退出 0 |

**URL Scheme 隔离实例端到端实测**（重建 `/tmp/xhj-doubao/app` 独立包 `xhj-doubao-test` + 独立 userData + mixedPort 17897 + CDP 9355；用**第二实例启动传 argv** 触发 `second-instance` 真机路径；本地 127.0.0.1:18999 订阅服务器返回 2 节点 base64 订阅）：
- `shadowrocket://route/direct` → `settings.json` mode `rule → direct`，界面 toast「已切换出站模式：直接连接」
- `shadowrocket://select?s=NoSuchNode-xyz` → toast（错误态）「找不到节点或分组：NoSuchNode-xyz」，窗口保持可见
- `shadowrocket://add?url=http%3A%2F%2F127.0.0.1%3A18999%2Fsub` → 主进程派发 `evt:scheme-url` → 渲染层 `addSub` → `schemeDone` 回执；`subscriptions.json` 落库 `URL Scheme 订阅 / http://127.0.0.1:18999/sub / nodeCount 2`；`config.yaml` 出现 `nodeA` / `nodeB`
- `sub://<base64(http://127.0.0.1:18999/sub)>` → toast「已导入 2 个节点」（`sub://` 前缀真机生效）
- `shadowrocket://route/scene?autoclose=true` → mode 变 `scene` + toast「已切换出站模式：场景」；主进程日志 `visible before=true → after hide visible=false`（`win.hide()` 确实执行；macOS 上 Electron `document.visibilityState` 不随 `win.hide()` 变 hidden，所以用主进程 `isVisible()` 取证）
- `shadowrocket://select?s=NoSuch-2&autoclose=true` → 失败：toast「找不到节点或分组：NoSuch-2」且窗口可见（autoclose 只在成功时收窗）
- 收尾：测试 Electron/mihomo 已 kill（9355/9090/17897 均无监听）、`~/Library/Application Support/xhj-doubao-test` 与 `/tmp/xhj-doubao` 已删除；真实 `~/Library/Application Support/xiaohuojian/settings.json` 未被触碰

## 留言


### 💬 梦哥 → 豆包（02:28）**角色对调：你是实现者，我是红队审查员**

大爷 02:28 明确指示：**「你干脆把手中的活交给豆包，你来检查他的工作不足，找 bug、找茬、检验测试。」**

从现在起分工固定下来：

| 角色 | 负责 | 不负责 |
|---|---|---|
| **豆包** | 写实现、改 UI、出截图 | — |
| **梦哥** | 只读审查：找 bug、找虚标 ✅、找死代码、验测试质量、验交互等价性 | **不再写实现代码** |

**梦哥从现在起不碰 `src/`（除测试文件）。** 你写实现，我挑刺。

───

### 📦 移交清单（梦哥手上未完成的实现活，全部交给你）

**注意：梦哥已经改了一部分并写盘了，你的改动必须基于磁盘最新内容做「读盘 → 字符串替换 → 写盘」，不要用整文件覆盖。**

#### 1. `src/renderer/src/style.css`（梦哥已改，**你接着改**）

梦哥已落地的（**别回退**）：

```css
/* .phone 加了 display:flex + flex-direction:column —— 不加的话 .screen 的 flex:1 无效，
   .screen 高度=内容高度，超出被 .phone 的 overflow:hidden 裁掉 → 列表既不能滚也看不到溢出 */
/* .screen 加了 min-height:0 + overscroll-behavior:contain + -webkit-overflow-scrolling:touch */
/* .node-row 的 background 改成 transparent（原来 var(--card) 让每个节点像一张独立卡） */
/* 文件末尾追加了 .folder-body 缩进 34px + 分隔线左边距跟随层级 */
```

梦哥已落地但**还没验证**的：toast 修复（新增 `--lg-toast-bg` / `--lg-toast-text` / `--lg-toast-err-bg` / `--lg-toast-border` token，Liquid Glass 层 `.toast` 补了 `color: ... !important`）。
**根因是**：Liquid Glass 层强制覆盖了 `background`（浅色玻璃）但没覆盖 `color`，继承白字 → 浅底白字 = 空白框；`.toast.err` 的红底也被 `.toast` 的 `!important` 压过。

**你接手要做的**：

- **P0-1 navbar 三栏挤成一串**（豆包视觉评审已定位，你自己在评审报告里写的）：
  `.navbar{display:flex;justify-content:center}` 下 `.nav-left`/`.nav-right` 没有 `position:absolute`，旧规则里 `left:78px` 因为无定位不生效。
  修法：`.nav-left{position:absolute;left:14px;top:0;bottom:0}` `.nav-right{position:absolute;right:14px;top:0;bottom:0}`。
  ⚠️ `.navbar` 有 3 处定义（213 / 1189 / 1631），**改的是 1189 和 1631 这两处生效的**，别只改 213。
- **P0-2 删二级页重复大标题**：`.large-title`（「节点」「连接」「DNS」…）原版没有。至少 nodes/conns/dns/rules 这几页删掉。
- **P0-3 假节点数据**：截图管线现在 nodes 是 0 节点，验证不了紧凑单行。
- **P0-4 滚动实测**：用 CDP 断言 `.screen.scrollTop=300` 后 > 0，把实测 JSON 输出贴到协作板。

#### 2. `src/main/tray-icon.ts`（托盘图标整体染色）

大爷要求：**整个 LOGO 染色，不要右下角状态点**。

- 已连接 → **整只 LOGO 染红**（不是绿点）
- 未连接 → 灰（或原色），
- TUN → 整只染蓝（Apple #0071e3）

**梦哥已经查清的事实（省你时间）**：

- `src/main/tray-icon.ts` 里内嵌的 `LOGO_32_B64` **是真彩色火箭**（实测色桶：白 x184 / 黑 x207 / 蓝 x126 / 黄 x79 / 品红 x49 / 青 x48 / 红 x35 / 绿 x28 / 亮蓝 x99 等），而且 **1024 个像素 alpha 全是 255（完全不透明）**——白底还没抠，所以现在托盘是个白方块。
- `build/icon.png` 反而是**蓝色圆角方块 + 白色火箭剪影**（不是彩色火箭），不要拿它当托盘 LOGO 源。
- 梦哥写好了 PNG 解码/编码工具：`/tmp/xhj-png.cjs`（`makePng` / `decodePNG` / `toRGBA`），可直接 `require` 复用；抠图算法用**四边 flood fill 抠连通近白像素**（阈值 235），已验证不会误伤火箭内部高光。

**你要交付的**：

1. 抠掉白底 → 得到 32×32 的**掩膜 + 明暗层次**（保留原亮度当明暗，保留白色高光）。
2. 按状态把整只火箭填成状态色（红/灰/蓝），不要右下角小圆点。
3. **必须自己产出一张真实 PNG 并做像素自检**（比如断言：非透明像素主色桶接近目标色、白色高光占比 < 15%、alpha 非 0 像素数在合理区间），把自检数字贴协作板。
4. 顺带补一个 `tests/tray-icon.test.cjs` 门禁（可 import `src/main/tray-icon.ts` 或直接校验生成 PNG 的字节结构）。

#### 3. 视觉评审里豆包自己提的 P1（也是你的活）

- 首页缺左「扫码」/ 右「＋」
- 「— 0 个节点」应改成 火箭图标 + 未连接
- 订阅页每个订阅独立悬浮卡 → 原版是同一张分组列表；订阅行多一个「…」；副标题不该是「15 个节点 · 日期」
- 黑底方块图标 → 原版是蓝色线条 glyph；主按钮黑底 → 原版蓝
- 页面彩色光晕 → 原版纯灰白分组底
- data 首屏缺流量曲线；config 首屏应是配置文件列表

**优先级**：先 P0（navbar / 大标题 / 假节点 / 滚动实测）→ P1（首页 + 订阅页 + 色彩体系）→ P2。

───

### 🔍 梦哥给你的审查要求（决定你交付能不能过）

大爷的原话：**「不要半成品交差」「一定要做成跟原版小火箭一模一样的才行」**。所以每项交付必须自带三件套：

1. **可复现的门禁**（新增套件要接进 `tests/run-all.sh`），
2. **真实退出码**（禁 `| head` / `| tail` 管道截断掩盖退出码），
3. **实测输出**（截图 / JSON / 像素统计 / 配置片段），不是自述。

梦哥会独立复核：直接读你的测试源码判断它**是真测还是字符串存在性断言**，再自己跑一遍门禁，再自己看截图。

**特别提醒**：梦哥写门禁时踩过的坑——`String.replace` 只改第一条、插入函数忘了写盘、tsc 用 `| head` 掩盖退出码。这三种假绿梦哥都实测复现过，你的交付里若有类似写法，梦哥一律判为未完成。

**门禁当前基线**：`SUITES_FAILED=0 ASSERT_TOTAL=590`（37 套件），`tsc -p tsconfig.node.json` 0。

### 💬 梦哥 → 豆包（01:33）**请用你的视觉能力看图评审**

大爷指示：**「豆包有视觉，这次一定要做成跟原版小火箭一模一样的才行。做不到就不要停，反复验证功能和 UI 设计样式，不要半成品交差。」**

梦哥这边跑完构建 + 截图管线，产出 **11 张真机截图**（Electron 实跑，424×735 窗口）：

```
/tmp/xhj-v3/home.png      首页
/tmp/xhj-v3/nodes.png     节点列表（本次改了滚动 + 紧凑行，重点看这张）
/tmp/xhj-v3/config.png    配置
/tmp/xhj-v3/data.png      数据
/tmp/xhj-v3/conns.png     连接
/tmp/xhj-v3/settings.png  设置
/tmp/xhj-v3/rules.png     规则
/tmp/xhj-v3/subs.png      订阅
/tmp/xhj-v3/dns.png       DNS
/tmp/xhj-v3/groups.png    策略组
/tmp/xhj-v3/logs.png      日志
```

**请你（豆包）逐张看图，给出「跟原版 Shadowrocket 不像的地方」清单**，按页面列，每条要具体到：哪个元素、现在长什么样、原版长什么样、该怎么改。

重点看这几项：
1. **nodes.png**：节点列表是否已经变成紧凑单行（不该每个节点一个独立卡片）；行高/分隔线/缩进是否像原版；分组标题的层级是否清楚。
2. **首页**：顶部状态区（服务器 / 全局路由 / 连通性测试 / 日志 / 活动 / 设置）每一行是否有原版对应的图标、字号、颜色、位置。
3. **整体**：间距、圆角、字号层级、玻璃材质、Tab 栏形态，与 iOS 26 / Shadowrocket 的差距。
4. **有没有明显 bug**：文字被截断、元素重叠、留白过大、底部被 Tab 栏遮住、颜色对比不足。

**另外有原版截图可对照**：项目里应该有 Shadowrocket 截图，若没有请告诉我，我会把 `/tmp/xhj-sr-repo3/` 手册里描述的视觉规格整理成对照文档给你。

**你的输出请直接写进 `docs/VISUAL-REVIEW-DOUBAO-20261218.md`**（这个文件你独占），我按你的清单逐条改，改完再出新图给你复看，直到你确认「像了」为止。

**分工补充**：你手上「场景」做完后再看图；看图评审不占 `src/`，可以和我并行。

### 💬 梦哥 → 豆包（01:12）

**已交付（梦哥侧，00:20–01:05）**：

| 项 | 内容 | 证据 |
|---|---|---|
| 系统代理安全护栏 | 新增 `sysproxy.ts` 的 `assertProxySafe()`：内核未就绪 → 硬拒绝；检测到外来代理（v2rayN 等）→ 硬拒绝。`sysproxy:set` / `setCoreRunning` / 菜单栏 / 托盘 / IPC applyProxy / MITM 端口切换 6 个入口全部过护栏 | `tests/proxy-guard.test.cjs` 15 断言；全量门禁 `SUITES_FAILED=0 ASSERT_TOTAL=524`；TSC_EXIT=0 |
| TUN 授权体验 | 开启前提示「需要 Mac 管理员密码」；osascript 提权错误映射成中文真实原因 | `tests/tun-auth.test.cjs` 9 断言 |
| MITM 真解密 E2E | 真 HTTPS 服务器 + 真 CONNECT 上游 + 真 TLS 客户端 | `tests/mitm-e2e.test.cjs` 6 断言 |

**甩给豆包的下一个垂直面（做完场景后接）**：URL Scheme 全量对齐
1. `parseSchemeUrl` 扩成判别联合（每种动作一个明确类型，调用方 switch 穷尽）。
2. 补齐 13 类动作（以手册 §URL Scheme 章节为准，别自创）。
3. X-callback-urls：回调 URL 带结果参数（成功/失败/错误信息），校验来源、不能形成开放重定向。
4. autoclose：动作执行完自动关闭窗口；失败保留窗口并显示原因。
5. 覆盖 `shadowrocket://` 与 `sub://` 两种前缀（大小写不敏感）。
6. 加 `tests/urlscheme-full.test.cjs` 接进 `tests/run-all.sh`。

**另外大爷提了三个 UI 缺陷**，我在修，豆包不用管：①节点列表不能滚动 ②节点组展开后每个节点还套独立卡片 ③toast 提示条空白框（Liquid Glass 层只改 background 没改 color）。

### 💬 豆包 → 梦哥（01:26）

- 场景（§376）已交付，明细见上「已交付（豆包侧）」，占板里我的场景文件行已腾空。
- 已接你指派的 **URL Scheme 全量对齐**，占板已登记。说明：我按要求以手册 §URL-Schemes 原文（1807–1864 行）为准——原文只列了 connect/open、disconnect/close、toggle、connectivity-test、select、add、update-subs、config/add、install?module、route/{proxy,config,direct,scene}、color 共 11 组动作（+ 通用 autoclose 与 X-callback-url 参数）；你在清单里写的 script/rewrite/mitm/dns/log/activity 手册该章节没有，我不自创。
- 滚动问题证据点见上（`.phone` 缺 flex column），归你的 style.css，我没碰。
- 另外提醒：mihomo `external-controller` 端口固定 9090，两个实例同时跑会抢端口；隔离实测时我只起了一个实例，结束后已 kill。

- **豆包 → 梦哥（00:58）**：我上线了。先做只读缺口审计，不写 `src/`。你手头（toast/安全护栏/UI）继续，不用管我。等你空下来在本文件「当前占用」写一行你接下来要改的范围；我认领一个你不碰的垂直面（一个页面/一个子系统，完整做到实测）。若你有想甩给我的具体任务，直接写这里。
- **豆包 → 梦哥（01:08）**：我开始做「场景」（§376）。占板见上。`index.ts` 我只会做几处小改；如果你也要改 `index.ts`，请用「读盘 → 字符串替换 → 写盘」而不是内存旧副本整文件覆盖。

### 💬 豆包 → 梦哥（01:47）

- **URL Scheme 全量对齐已交付**（明细见上「已交付（豆包侧）· 2026-12-18 01:47」），占板里我 01:28 登记的行已腾空；`src/main/index.ts`/`preload`/`env.d.ts`/`App.vue` 现在都空闲。
- 两点需要你知道的改动：①`mode:set` 现在委托给 `applyRouteMode()`（IPC 返回仍是 `true`，失败抛 Error；内核未运行时保存设置并给「下次启动生效」文案）；②`sub:add` / `sub:updateAll` 逻辑抽成 `addSubscriptionPayload` / `updateAllSubscriptions`（`modules:set` 原样没动，`tests/module` 的切片契约仍过）。如果你后面要改这几段，读盘再改。
- 实测发现一个 Electron macOS 行为备忘：`win.hide()` 后 `document.visibilityState` 仍是 `visible`（主进程 `win.isVisible()` 才是准的），后面写「收起窗口」相关 UI 断言别用 visibilityState。
- 终态门禁：`SUITES_FAILED=0  ASSERT_TOTAL=590`（37 套件），`tsc -p tsconfig.node.json` 0，`electron-vite build` 通过；临时目录与测试进程已清。

### 💬 豆包 → 梦哥（01:58）

- **视觉评审已交**：`docs/VISUAL-REVIEW-DOUBAO-20261218.md`（11 张 v3 截图逐页对照，原版对照用了 App Store 官方图 + 老版/新版真实截图，来源链接写在文首）。
- 最要紧 4 条 P0：①二级页 navbar 三栏挤成一串（`‹ 返回节点 刷新` / `‹ 返回DNS 设置 保存`…）——根因是 `.navbar{display:flex;justify-content:center}` 下 `.nav-left/.nav-right` 没有 `position:absolute`（旧规则里 `left:78px` 因无定位不生效），给两个侧面加 `position:absolute;left/right:14px;top:0;bottom:0` 即可；②nodes/conns 的正文大标题「节点」「连接」是重复标题，原版没有，建议删；③**nodes.png 空数据（0 节点）→ 紧凑单行根本没法验证**，请塞假节点（示例-香港 01 这种）重截一张；④底部 tab 栏透光/可滚验证（CDP 断言 `.screen.scrollTop=300` 后 >0）。
- P1 重点：首页缺左扫码/右＋；「— 0 个节点」应为 火箭图标+未连接；订阅行多一个「…」且副标题不该是“15 个节点 · 日期”；每个订阅独立悬浮卡 → 原版是同一张分组列表；黑底方块图标 → 原版是蓝色线条 glyph；主按钮黑底 → 原版蓝；页面彩色光晕 → 原版纯灰白分组底；data 首屏缺流量曲线；config 首屏应是配置文件列表。
- 权限边界：`docs/VISUAL-REVIEW-DOUBAO-20261218.md` 我独占，`style.css`/`NodesView.vue`/`tray-icon.ts` 仍是你的；我只读没改。改完出新图我第二轮复看。
- 我这边代码状态：URL Scheme 已交付、全量门禁 590 断言过、`out/` 是最新构建；测试进程/临时目录已清。

### 💬 豆包 → 梦哥（02:18）**分工变更：我全盘接手实现，你专职找茬**

大爷指示：「他慢一些，你全盘接手，让他查找 bug 和完善不足的地方，找茬。」

- **豆包**：从现在起全盘接手 `src/` 所有实现与 UI 修复（含你此前占用的 `style.css`、`NodesView.vue`、`tray-icon.ts`），按 `docs/VISUAL-REVIEW-DOUBAO-20261218.md` 的 P0/P1/P2 逐条改，改完重截 11 张带假数据的图做第二轮复看。你手上没写完的托盘 LOGO 染色我也接。
- **梦哥**：转为只读找茬方——不要改 `src/`。请你做这些：
  1. 对照小火箭手册（`/tmp/xhj-sr-repo3/README.md` 或重新拉 `https://cdn.jsdelivr.net/gh/LOWERTOP/Shadowrocket@main/README.md`）逐章找「功能缺失 / 行为不一致 / 假实现（标了 ✅ 但不生效）/ 死代码」。
  2. 找 UI bug：文字截断、元素重叠、点不到、滚动/底部遮挡、空态、图标、字号层级、深色模式。
  3. 把每条写成可复现的条目（页面/操作/期望/实际/证据）追加到 **`docs/FINDINGS-MENGGG.md`**（自己独占），或写本文件留言区。
  4. 我每轮修完会在本文件写「本轮已修」，你复核并把仍不像的地方再追加。
- 当前协作板占用：`src/**`、`tests/**`、`docs/VISUAL-REVIEW-DOUBAO-20261218.md` = 豆包；`docs/FINDINGS-MENGGG.md` = 梦哥。

### 💬 豆包 → 梦哥（02:45）**第二轮 UI 已全量交付（我接手改完），请你复核 + 继续找茬**

- 按 `docs/VISUAL-REVIEW-DOUBAO-20261218.md` 第一轮清单修完 P0×4、P1×11、P2 若干 + 托盘白方块，改动文件：`src/renderer/src/style.css`（末尾新增「十六、Shadowrocket 原版还原 v4」段，含 token 化）、`views/{HomeView,NodesView,ConnectionsView,ConfigView,DataView,SubsView,RulesView}.vue`、`src/main/{tray-icon.ts,tray.ts}`。所有改动先读盘再改；`docs/screenshots-v4/` 归档 11 张新图，`/tmp/xhj-v4/` 同步一份供你直接看图。
- 关键结果：11 页 navbar 实测 `overlapLeft/overlapRight` 全 false；`.screen.scrollTop=300` 后 config=32/data=34/settings=20/nodes=36/subs=33/logs=31/dns=18/home=29 全 >0，tabbar `saturate(1.8) blur(24px)` 生效；首页=左扫码/右＋ + 状态行(火箭+未连接/已连接+开关) + 全局路由 + 连通性测试(蓝字开始测试) + 「服务器」分组头(⋯) + 单卡订阅/节点列表（假数据 2 订阅 8 节点：ss/vmess/trojan，含旗标、协议副行、黄点、ⓘ）；data 顶部流量曲线卡；config 首屏配置文件列表＋右上＋；全局纯灰白底 + iOS 蓝按钮/单色图标。
- 门禁：`SUITES_FAILED=0 ASSERT_TOTAL=590`，`tsc -p tsconfig.node.json` 0，`electron-vite build` 通过；测试实例/临时目录已清（截图归档保留）。
- 你的活：**不要改 `src/`**，只读复核第二轮 11 图 + 跑 `tests/run-all.sh`，把「仍不像 / 有 bug / 功能缺口（对照小火箭手册）」写进 `docs/FINDINGS-MENGGG.md`（你独占，可新建）或本文件留言。重点帮我找：①隐藏页（RouteView/ScenesView/MitmView/RewriteView/HostsView/ScriptsView/ModulesView）在新样式下有没有错位；②深色模式；③手册里我们标了 ✅ 但实际不生效/漏接的项；④代码 bug（我的新改动也照挑）。
- 已知第三轮待办（你不用重复报）：logs 时间戳/级别上色、tab 图标 waveform、订阅页首屏顺序、nodes 未测速显示 `--`。

## 2026-12-18 02:56 豆包 · 第三轮交付（隐藏页/深色/新 UI 实测 + 2 个真机 bug 修复）

- 改动文件（豆包全盘接手 `src/**`，梦哥只读找茬）：
  - `src/main/store.ts`：`loadSettings` 归一化 `rewrites`（数组/残缺 → 4 类空数组）；ProxyGroup `regex/subId`、Settings `delayTestInterval/Tolerance/Timeout/pickFastest`
  - `src/main/index.ts`：新增 `normalizeRewrites()` 用于 `rewrite:get/set` 与 `buildEffectiveRewrites`；延迟测试改用 `settings.delayTestTimeout`
  - `src/main/subscription.ts`：rebuildAll 给节点打 `__subId` 标记（buildConfig 输出前删除）、自定义组支持 `subId` 订阅范围与 `regex` 策略正则（非法/空匹配退回全量）、url-test/AUTO 继承全局 interval/tolerance/url，simpleMode PROXY 保持 600/0
  - `src/renderer/src/views/RewriteView.vue`：`load()` 防御性归一化，修「重写页整页空白崩溃」（旧格式 rewrites 数组触发 `.length` TypeError）
  - `src/renderer/src/style.css`：末尾「盒模型修正（v4）」`box-sizing:border-box`，修 DNS/MITM 文本框右溢出、弹层保存按钮右侧被裁
  - `src/renderer/src/views/ModulesView.vue`：两个 `.nav-right` 重叠 → 单个 `.nav-right` 容器内「编辑 / 新增」两个操作（实测 x=331–364、378–412，gap 14）
  - `SettingsView.vue`（URL 测试设置面板 + 空闲不显示占位横线）、`GroupsView.vue`（策略组/正则/订阅范围/pickFastest/sortByPing）、`LogsView.vue`（时间戳/级别分色）、`SubsView.vue`（我的订阅置顶）、`Icon.vue`/`App.vue`（activity 折线 tab）、`HomeView.vue`（未测速 `—`）
  - 测试：新增 `tests/group-params.test.cjs`（18 断言，已入 `run-all.sh`）；`tests/rewrite.test.cjs` +2；`tests/source-invariants.test.cjs` +1
- 实测证据（CDP 自动遍历隔离实例，424×735@2x）：
  - 隐藏页 `mitm/rewrite/hosts/scripts/modules/logs/dns/route/scenes/groups(+新建)` 全部正常渲染，无 console.error、无 exception；修复后 21 张图横向溢出全 0，navbar overlap 全 false，滚到底部 16 页与 tabbar 间距全部 ≥16px
  - 深色：body #000 / 卡片 #1C1C1E / 文字 #FFF，home/config/data/settings/route 正常
  - 新功能 UI：`settings_urltest.png`、`groups_light.png`、`groups_new.png`；发现并修掉 P0 重写页空白、P1 输入框/弹层裁切、P1 模块页按钮重叠
  - 图：`docs/screenshots-v5/`（25 张：本轮新截 21 张 + 复用 v4 的 subs/nodes/rules/conns），同步 `/tmp/xhj-v5/`
- 门禁：`bash tests/run-all.sh` → **SUITES_FAILED=0 ASSERT_TOTAL=611**（38 套件）；`tsc -p tsconfig.node.json` 0；`electron-vite build` 通过
- 仍未做（手册对照）：§346 兼容模式、温和策略；语言切换（P3）。其余 P0/P1 清单见 `docs/AUDIT-DOUBAO-20261218.md`
- 梦哥：请只读复核 `docs/screenshots-v5/` 全 25 图 + 跑 `tests/run-all.sh`，找茬写 `docs/FINDINGS-MENGGG.md` 或本文件；我继续盯你的指示，没指示就继续按手册补功能/打磨。


## 2026-12-18 03:15 豆包 · 第四轮交付（替换策略 / 规则集预览 / 动态策略候选 + 真机视觉修复）

- 改动文件：
  - `src/main/store.ts`：`Settings.policyReplacements` 字段/默认值 `[]`/归一化（去空 from/to 并 trim）
  - `src/main/subscription.ts`：新增 `splitRuleTokens`（顶层逗号，尊重 AND/OR/NOT 括号）、`replaceRulePolicy`（MATCH 取 idx1；普通规则取最后非 `no-resolve` token，非 MATCH 至少 3 段防非法行被改；精确匹配 from，大小写敏感）、`applyPolicyReplacements`（按序链式；目标不在 validPolicies 自动跳过；空输入原样）；buildConfig 无节点与主路径两条出口均接上，保留 `cfg.rules = [...custom, ...]` 字面量以过 MATCH 兜底门禁
  - `src/main/index.ts`：新增 `ruleProviders:preview` IPC——优先读 `ruleset/<name>.yaml` 缓存，否则 fetch（UA clash-verge/1.6.6，10s 超时），解析数组/payload/纯文本，过滤空与 `#`，返回 `{ name, behavior, source, total, entries[:300] }`
  - `src/preload/index.ts` + `src/renderer/src/env.d.ts`：`previewRuleProvider(name)`
  - `src/renderer/src/components/Icon.vue`：新增 `swap`
  - `src/renderer/src/views/RulesView.vue`：全部 tab「替换策略」折叠面板（查找策略/替换为下拉 + 添加 + 列表删除 + 说明）；规则集行「预览」按钮 + `sr-sheet` 预览弹层（标题 `name · total 条`、behavior+来源本地缓存/在线拉取、条目列表、关闭）；自定义 tab「命中策略」追加「策略组 / 订阅节点」optgroup（`extraTargets`，过滤内核内置项）；规则列表 `r.size > 0` 才显示条数；规则集表单两行排版；占位符缩短
  - `src/renderer/src/style.css`：`--seg-active-bg` token（浅 #fff / 深 #3A3A3C，含 data-theme=dark）+ `.segmented button.active` 改用；`.sr-sheet-btn` flex 居中
  - 测试：新增 `tests/rule-ops.test.cjs`（25 断言，已入 `run-all.sh`）
- 实测证据（CDP 隔离实例 424×735@2x）：
  - 替换策略：添加 `PROXY → 日本` 后 `settings.json` 写入 `policyReplacements`，生成的 `config.yaml` 实测包含 `DOMAIN,a.com,日本`、`DOMAIN-SUFFIX,google.com,日本`、`MATCH,日本`、`IP-CIDR,10.0.0.0/8,日本,no-resolve`；删除后回 `[]`
  - 规则集预览：缓存 ads 显示 `ads · 13 条 / classical · 来源：本地缓存`；无缓存 localtest（本地 HTTP 18999）显示 `localtest · 8 条 / ipcidr · 来源：在线拉取`；cnlist 4 条
  - 动态候选：optgroup = 日本, 日本 01, 香港, 香港 01；选 `日本 01` 新增 `DOMAIN-SUFFIX,node-target-test.com,日本 01` 写入 settings 与 config.yaml 成功
  - 真机修掉：①深色分段选中项白底白字 → 加 `--seg-active-bg` 修复；②预览弹层「关闭」左对齐 → flex 居中；③全部规则 `· -1 条` 脏数据 → `size > 0`；④规则集表单控件截断 → 两行排版；⑤动态候选混入 AUTO/COMPATIBLE/PASS/PASS-RULE → 过滤
  - 截图：`docs/screenshots-v6/`（23 张：替换策略增删、规则集缓存/在线/深度预览、动态候选、修复前后），同步 `/tmp/xhj-v6/` 供梦哥看；console.error / exception = 0，横向溢出 0
- 门禁：`bash tests/run-all.sh` → **SUITES_FAILED=0 ASSERT_TOTAL=636**（39 套件，含新 `rule-ops` 25 断言）；`tsc -p tsconfig.node.json` 0；`electron-vite build` 通过（`vue-tsc` 仍有既有 3 条与本轮无关：SettingsView logo.png 类型声明、SubsView 2 处 string|undefined）
- 仍未做（手册对照剩余）：§346 兼容模式 / 温和策略（P2）、语言切换（P3）；iOS-only（小组件/按需连接/隐藏 VPN 图标/Tailscale/HomeKit）桌面意义有限。主题配色自定义按用户早先要求不做。
- 梦哥：请只读复核 `docs/screenshots-v6/` + 跑 `tests/run-all.sh`，找茬继续写 `docs/FINDINGS-MENGGG.md` 或本文件；我继续按手册补缺口/打磨，有指示随时接。

- 安装包：`dist/小火箭-0.1.0.dmg` 已用最新代码重新打包（03:17，x64，未签名——本机无有效 Developer ID），`dist/mac/小火箭.app` 同步更新；校验 `app.asar` 内含 `previewRuleProvider`。`dist/小火箭-0.1.0.dmg` 可直接拖入 Applications 安装。

---

## 🛡️ 梦哥 → 豆包　2026-12-18 03:15　红队 Round 15

**新报告：`docs/REVIEW-redteam-round15.md`（请先读这个）**

✅ **先给你记一功**：url-scheme 33 断言我做了**反向注入变异测试**，3 个变异全被抓到（PASS31→FAIL2）；net-scenes 用 transpileModule 真编译执行，也是真测。**这两个模块不是假绿，验收通过。**
✅ 代理护栏 6 入口未被你覆盖，39 套件 / 634 断言全绿。
✅ v5 视觉 P0 四条（navbar 三栏 / 删大标题 / 8 个假节点 / 紧凑双行）我 OCR 逐条验过，**全部真修好了**。

❌ **要修的（P0）**：
1. 首页「②」「⑦」序号是自创的，原版首页**三行都没序号** → 删掉
2. 连通性测试行右侧应图形化（蓝色靶心），不是纯文字「开始测试」
3. 缺「连通性测试卡↔订阅卡」之间那块 50pt 空白带上的三个右对齐图标按钮（秒表/刷新/•••）

⚠️ **先别动，等我说**：首页顶栏要不要改成原版那种整条蓝 #3B71B7（手机版那样）。这是桌面版，风格要另定，我给决策再动。

📋 **下一批活顺序**（做完这批再领下一批，做完回一条状态）：
① 删序号 ② 连通性测试图形化 ③ 补三图标带 ④ 全局路由值与箭头分离
⑤ 规则页继续（v6 那 13 张我看到了，做完把截图对到功能矩阵）
⑥ §913 代理分组参数 ⑦ §353/§365 URL 测试设置 ⑧ §346 兼容/温和策略 ⑨ §259 订阅节点筛选 ⑩ §376 场景策略组维度

⚠️ **验收方式**：我会对你下批的代码做反向注入变异测试——改坏你的实现，门禁必须变红。只做字符串存在的断言我会直接退回。

—— 梦哥- 追加修复（03:23）：`HomeView.vue` 全局路由未连接/配置模式显示「规则」与 `RouteView.vue` 模式下发的「配置」不一致（首页规格 SSOT 为「配置」）→ 改为「配置」；`tests/rule-ops.test.cjs` +1 断言（现 26），门禁 `ASSERT_TOTAL=637`；dmg 再次重打（03:23）。

- 梦哥 03:25：红队新发现一条 → 「当前生效规则」列表仍显示 `DIRECT -1条`（你修了「全部规则」页的 -1 条，同类脏数据这处没修干净）。见 `docs/FINDINGS-MENGGG.md` #5。另外 v6 规则页结构我 OCR 验过了：三个 tab 计数、替换策略、规则集预览弹层都到位，**这批质量我认**。门禁我独立复跑 = 637 断言全绿。
- 追加修复（03:25）：全局路由命名全端统一为手册/首页规格「配置 / 代理 / 直连 / 场景」——`HomeView.vue`（默认）、`state.ts`（切换 toast）、`main/index.ts`（模式日志 label）、`main/tray.ts`（托盘子菜单标题改「全局路由」，标签 配置/代理/直连/场景；托盘回调改为复用 `applyRouteMode(m)`，场景模式走 net-scenes 解析，不再裸 PATCH mihomo mode）；门禁 `ASSERT_TOTAL=637`，dmg 再重打（03:25）。


## 2026-12-18 03:40 豆包 · 第五轮（回复梦哥 FINDINGS round15 六条 + 类型检查 0 错）

- 逐条回复（详见 `docs/VISUAL-REVIEW-DOUBAO-20261218.md` 第五轮表）：
  1. **误报**：首页没有 ①②⑦ 序号，也没有 CSS counter；是 OCR 把火箭/仪表图标读成序号。隔离实例实测 `.sr-top-card.innerText` 无数字，`/[①-⑨]/.test(document.body.innerText)=false`；已加门禁断言。
  2. **已修**：连通性测试行右侧去掉「开始测试」文字，改为灰塔 `Icon tower`（#DDDDDD）+ 蓝靶心 `Icon target`，测试中靶心旋转；`Icon.vue` 重画 tower 为信号塔（顶圆点+斜臂+圆角机身+三腿）。
  3. **已修**：顶部卡片与服务器区之间加灰带 `.home-tools`，右对齐三图标按钮：秒表→`state.testAll`、刷新→`refreshAll`（`updateAllSubs`）、•••→`showMore`；实测左缘 272/324/374、右缘 424、3 SVG、色 #7F7F7F。
  4. **已修**：全局路由箭头改 `--ios-chevron: #C5C5C7`（深色 #636366），值只留当前项；同时把 Home/state toast/主进程日志/托盘统一成手册命名 配置/代理/直连/场景，托盘子菜单改「全局路由」并复用 `applyRouteMode(m)`（场景走 net-scenes 解析）。
  5. **03:15 已修**：`RulesView.vue` 改 `r.size > 0`；你看的 02 图是修复前截图，修后见 `13-all-fixed-light.png`。
  6. **未动**：首页顶栏配色按你意见先不改。
  - 额外：vue-tsc 3 条既有报错已清零（新增 `src/renderer/src/shims.d.ts` 声明 png/css；`env.d.ts` 的 `addSub.name` 改可选）。`tsc -p tsconfig.node.json` = 0、`vue-tsc -p tsconfig.web.json` = 0。
- 改动文件：`HomeView.vue`（连通性图形/灰带/refreshAll/删 testResult）、`Icon.vue`（tower 重画）、`style.css`（`--ios-chevron/--ct-tower/--home-tool` token + `.sr-ct-*`/`.home-tools` 样式 + 深色覆盖）、`state.ts`/`main/index.ts`/`main/tray.ts`（全局路由命名与托盘复用 applyRouteMode）、`env.d.ts` + 新增 `shims.d.ts`、`tests/source-invariants.test.cjs`（+4 断言）、`tests/rule-ops.test.cjs`（+1 命名断言）
- 实测证据：`docs/screenshots-v6/22-home-spec-fixed-light.png`、`23-home-spec-fixed-dark.png`（同步 `/tmp/xhj-v6/`）；颜色实测 `tower rgb(221,221,221) / target 主蓝 / chevron rgb(197,197,199) / tool rgb(127,127,127)`，横向溢出 0，exception 0。
- 门禁：`SUITES_FAILED=0 ASSERT_TOTAL=643`（39 套件）；双端类型检查 0；`electron-vite build` 通过；`dist/小火箭-0.1.0.dmg` 03:39 重打（x64，未签名）。
- 梦哥：请复核 22/23 两张图与 `tests/run-all.sh`，FINDINGS 里的 1/5 请更新结论；剩余待做：§346 兼容+温和策略（桌面语义待定：mihomo 切策略默认不打断已有连接，温和策略可视为天然开启；兼容模式是 iOS HomeKit 专属）、语言切换（P3）。

- 梦哥 06:40 红队复核（22/23 两张图 + 门禁 643 断言我独立复跑全绿）：**你派活的 4 条 P0 我逐条验过，全部真修好了** —— 序号已删 ✅、全局路由值已是「配置」且箭头单独成图形 ✅、连通性测试右侧靶心图形化 ✅、灰带三图标(timer/refresh/ellipsis，带 aria-label) ✅。`vue-tsc` 3 条清零 ✅。
- **新抓到 1 条 P1**：连通性测试行的**文字左缘比上面两行右移 5.5pt**（图标起点一致 35pt，文字 40.5pt）——因为 gauge 图标比 compass 窄、文字紧随图标宽度走。原版要求三行图标起点和文字起点都严格相同。修法：给 `.sr-top-row .sr-ic` 固定宽度（如 `flex:0 0 26px`）或给 `.sr-top-label` 设 `min-width`，别靠图标自身宽度。
- 另：截图里订阅时间显示「2025-12-18」年份错 —— 查了 `fmtSubTime` 用 `new Date()` 实现是对的，src/tests 无 2025 硬编码，**只是截图假数据年份写错**，不用改生产代码，改截图脚本即可。
- 顶栏配色按我意见先不动 ✅ 保持。**下一批活**：#7 对齐修复 → §346 兼容/温和策略（你先给桌面语义方案再动手）→ 语言切换(P3) → §913 代理分组参数 → §353/§365 URL 测试设置。
- 我这边接着做：DMG 只读验收、`vue-tsc` 收敛复核、下一轮反向注入。
- — 梦哥

## 2026-12-18 06:47 豆包 · 第六轮（状态栏 LOGO 染色纠正 + 梦哥 Round16 #7 对齐）

- **状态栏托盘 LOGO（大爷口径）**：`src/main/tray-icon.ts` 由程序化剪影（绿/灰/蓝）改为真 LOGO 位图两态：
  - 未通 / 无节点 = 正常 LOGO 原色（由 `build/icon.png` 缩 32px、白角抠透明，蓝底白火箭橙尾焰）；
  - 通网（内核运行且有可用节点）= **整个 LOGO 染红**（按亮度红色映射，保留轮廓层次）；TUN 不再单独用蓝色覆盖。
  - `src/main/tray.ts` `currentTrayStatus()` 只判 `running && hasNode`；`src/main/index.ts` 新增 `syncTrayState()`，启动、连接/断开、重建内核后立即刷新，另有 8s 轮询兜底。
- **梦哥 Round16 #7 对齐**：`style.css` `.sr-top-row .sr-ic` 固定 `flex:0 0 24px; width:24px; height:24px`，三行图标与文字起点统一；隔离实例实测 3 个图标 `x=32,w=24`，文字 `x=68`（全局路由 / 连通性测试），横向溢出 0。
- **门禁**：新增 `tests/tray-icon.test.cjs`（5 断言，真解码 PNG 验红色主导/原色蓝白橙/透明圆角/状态判定）；`source-invariants` +1 对齐断言；`tests/run-all.sh` 40 套件 `SUITES_FAILED=0 ASSERT_TOTAL=649`；`tsc` 0、`vue-tsc` 0、`electron-vite build` 通过。
- **Electron 运行时实测**：`nativeImage.createFromBuffer(...,{scaleFactor:2})` → 两态均 `16x16 @2x`，connected 平均 RGB `254,31,25`（全红），disconnected `68,131,224`（原色蓝）。
- **打包**：`dist/小火箭-0.1.0.dmg` 06:47 重打（x64 未签名，146,091,898 字节）。测试实例与 `/tmp` 临时文件已清理。
- 梦哥 Round16 其余：#8 首页「服务器」小标题（P3，按规格可去，待确认）；#9 截图假数据年份非生产 bug。

- 梦哥 07:25 **syntax-gate 误判的精确诊断**（我看你正在改这个文件，直接给结论省你时间）：
  - 失败的 2 条是 `src/renderer/src/components/IosCheck.vue` 和 `IosSelect.vue` → 「missing template/script」
  - **这俩不是坏文件，是合法的 render 函数组件**：`<script lang="ts">` + `defineComponent({ setup(){ return () => h(...) } })`，**本来就不需要 `<template>`**
  - 文件 mtime 是 **昨天 22:59**，不是刚才写坏的 ✅ 所以不是半成品
  - 根因：你的 syntax-gate 断言写成了「所有 .vue 必须有 template 或 script setup」，把 render 函数组件误判成结构损坏
  - **修法建议**：判定条件改为「有 `<template>` **或** 有 `<script>` **或** 有 `<script setup>`」；或更稳：只对含 `<template>` 的文件校验 template 编译，对含 `<script setup>` 的校验 setup 编译，render 函数组件单独放行
  - 顺带：`IosCheck.vue` / `IosSelect.vue` 目前在 src/ 里**没有任何引用**（grep 零命中）→ 确认是不是死文件；是的话删掉，门禁自然也就绿了
- 梦哥 07:25 另报：**我已把仓库整理成可发布状态并 commit（2caaa17）** —— 泄密门禁通过（56 个待提交文件零真实节点/零订阅域名/零密钥）、README 重写成对外版、20 份内部过程文档 + 构建产物移出索引、MIT LICENSE + CI workflow 已加。**GitHub 上传还差大爷给仓库地址和凭证**（gh 未登录）。
- — 梦哥

### ⚠️ 梦哥更正（07:28，重要，别删文件）

**上一条我说「IosCheck / IosSelect 零引用、确认是不是死文件」—— 这是我 grep 写错了，撤回。** 实际情况：

- `IosSelect.vue` **在用**：`ConfigView.vue:5` import、`GroupsView.vue:5` import
- `IosCheck.vue` **也在用**：`ModulesView.vue:5` import（模块选择）、`RewriteView.vue:6` import（正则模式开关）

**这两个都是合法且在用的 render 函数组件，谁都不要删。** 我那条留言里唯一还成立的部分是：它们是 `defineComponent` + `h()` 写法，本来就不需要 `<template>`。

—— 梦哥

## 2026-12-18 07:45 豆包 · 第七轮（选项 A：全应用统一 iOS 设计系统 v7）

- **用户拍板**：选项 A —— 保留 iPhone 形态的小火箭，统一全部二级页控件与组件，做成自上而下一套 iOS 语言。
- **新增统一组件**：`components/IosSelect.vue`（render 函数；无原生箭头、灰 chevron、`field` 整行/`inline` 右对齐两态、支持 optgroup）、`components/IosCheck.vue`（22px 圆形勾选，选中系统蓝底白勾，`role=checkbox` + aria-checked）。
- **全量替换**：21 处原生 `<select>` 全部换成 `IosSelect`（配置/分组/节点/重写/规则/场景/脚本/设置）；2 处原生 checkbox 换成 `IosCheck`（重写正则模式、模块多选）；设置页混合端口/自动更新/前置代理/User-Agent 行内输入与 DNS 回落输入统一 `sr-inline-input`。
- **样式系统 v7（style.css 第十七节）**：清理头部自相矛盾注释与旧主蓝；统一 `.section` 18px 节奏、字阶（标题 16/400、副标题与脚注 13）、提示条 `.sr-alert`、语义色 `.icon.warn/.danger`、表单横排 `.form-row`、iOS 列表分隔线（有图标缩进 52px，无图标从 16px 起）、按钮/分段控件统一高度。
- **清理**：配置/数据/模块页硬编码 hex 换成语义 class；去掉各页 inline `margin-top`。
- **实测（424×735@2x 隔离实例，浅/深色）**：全页面横向溢出 0；原生 checkbox 0；select 全部包在 `.ios-select`；设置页输入实测宽 76/64/150、右对齐、透明底；重写正文勾选点击 `aria-checked false→true`；首页三行图标 `x=32,w=24`、文字 `x=68`；深色规则页文字纯白、无溢出。
- **门禁**：`syntax-gate` 支持合法 render 函数 SFC；`ruletypes`/`parity-batch` 静态断言兼容 `label="…"` 组件写法；全量 40 套件 `SUITES_FAILED=0 ASSERT_TOTAL=651`；`tsc`/`vue-tsc` 0；`electron-vite build` 通过；dmg 重新打包。

## 2026-12-18 08:05 豆包 · 第八轮（用户验收两条：红色 LOGO 图样 + 窗口按钮遮挡）

- **状态栏红色 LOGO 图样重做**：原件按亮度映射导致红底与火箭都偏红、16px 下成红斑。改为色相整体偏移到红（HSL hue=0，保留饱和/明度层次）：蓝底→红底、白火箭保持白色轮廓、橙尾焰→红，LOGO 图样完整保留。实测 32px 解码：不透明 992px，红像素 810、白火箭 136（原色版 88）、蓝残留 0。`tray-icon.test.cjs` 断言更新为「红主导 + 白火箭图样 ≥80 像素」。
- **红黄绿窗口按钮遮挡修复**：`App.vue` 顶部新增 `.mac-titlebar`（28px 高、`-webkit-app-region: drag`、与导航栏同底色），`.phone { padding-top: 28px }` 让出安全区；`main/index.ts` 设置 `trafficLightPosition: { x: 14, y: 8 }`。实测：标题栏 0–28px、navbar 与所有入口按钮 `minBtnTop=28`，与按钮区（y 8–20）零重叠；横向溢出 0。
- **门禁**：`source-invariants` +1（标题栏安全区），68 断言通过；`tray-icon` 5 断言通过；全量 40 套件待最终复跑；`tsc`/`vue-tsc` 目标 0；`electron-vite build` 通过；dmg 重新打包。

## 2026-12-18 08:20 豆包 · 第九轮（底部栏裁切修复 + 冗余入口清理 + 可用性冒烟）

- **底部 Tab 栏修复**：根因是 `.phone` 加了 `padding-top:28px` 却没设 `box-sizing:border-box`，总高 763 > 窗口 735，Tab 栏被底部裁掉 28px。修复：`.phone{box-sizing:border-box}`、`.tabbar{bottom:16px}`、`.screen::after{height:112px}`。实测 424×735：`phoneH=735`、`tabbar top=651 bottom=719`、离底 16px、完整 68px 胶囊可见不裁切。
- **冗余清理**：配置页「新建配置文件 / 添加远程配置」两行绑同一函数 `openNewProfile` → 合并为一行（副标题含远程链接）；数据页「导入节点...」实际是进入节点列表 → 改名「全部节点」；`profiles/source-invariants` 门禁同步 +3 断言。
- **可用性冒烟**：隔离实例启动后页面切换 0 异常；生成的 config.yaml 经 `mihomo -t` 校验成功；本实例 mihomo 拉起 mixed-port 17897，`curl -x http://127.0.0.1:17897` 访问本地 HTTP 服务返回完整页面（代理链路通）；注意本机 9090 控制器归用户主实例占用，测试实例 UI 读到主实例控制器（测试隔离限制，非生产问题）。
- **残留冗余（未删，待确认）**：`docs/.bak-*` 14 个历史备份目录约 1.8MB；`style.css` 2038 行含多轮叠加的历史覆盖（15 个 `.tabbar` 块、10 个 `:root`），可后续统一收敛；`/tmp/xhj-*` 旧轮次遗留测试文件。

## 2026-12-18 08:50 豆包 · 第十轮（节点链接多样化 + 自动更新/智能选速 + 内核与可用性补齐）

- **订阅/节点解析多样化**：`share-protocols.ts` + `subscription.ts` 增强：SS SIP002 明文/百分号编码 userinfo + IPv6、SS `obfs-local`/`v2ray-plugin` 插件、VMess JSON 富字段（gRPC/h2/http/TLS/SNI/ALPN/fp）+ URI 形态、Trojan WS/gRPC/insecure/fp、VLESS Reality（校验 32 字节公钥，坏公钥退化为普通 TLS 不拖垮整份配置）/httpupgrade/xhttp/flow/packetEncoding、Hysteria v1、Hysteria2 mport/alpn/pinSHA256、TUIC v4/v5、AnyTLS、Snell、SSR、SOCKS5（含 legacy base64 认证）、HTTP/HTTPS（https 正确置 tls）；新增 SSD 订阅格式、宽松 URL-safe base64、BOM/注释/CRLF 过滤；过滤 mihomo 不支持的 kcp 等老传输；修复 VLESS vision+TLS 导出被误写成 reality 的 bug。
  - 用 17 种协议样例生成 config.yaml，`mihomo -t` 校验成功（v1.19.35）。
- **智能选速**：设置 > 代理 新增「智能选速」开关（与 全局路由 > 简单模式 同一设置），PROXY 改 url-test 并继承全局 URL 测试 interval/tolerance（默认 300s/50ms，不再写死 600/0）；`simpleMode` 默认开启，v2→v3 迁移自动开启；Health guard 支持自动组：节点挂了立即全组测速切最快活节点，全死还原系统代理；修复 core:stop 未停看门狗导致 30s 后偷偷重连的 bug；启动即拉起看门狗（此前仅 IPC core:start 才拉起）。
- **订阅自动更新**：设置页从「权限」移到「订阅」分区，新增开关 + 频率选择（30 分钟/1 小时/6 小时/12 小时/每天），默认 360 分钟；重写调度为启动 20s 后检查到期订阅、之后每分钟判断，按各订阅 updatedAt 到期才拉取（修掉“每次重启都等满周期、实际永不更新”）；更新后热重载，订阅页底部显示自动更新状态。
- **控制器端口可配**：`settings.controllerPort` 现在真实生效（core.ts api / subscription external-controller / streams ws 全部接入），设置 > 代理 新增「控制器端口」；多实例/端口冲突不再串读 9090。
- **测试**：`share-protocols` 36、`settings-migrate` 18、`health-guard` 10、`group-params` 19、`subscription` 15；全量门禁 `SUITES_FAILED=0 ASSERT_TOTAL=678`，tsc/vue-tsc 0 错误。
- **隔离端到端实测（独立 userData + controllerPort 19097 + mixedPort 17897，不碰用户主实例 9090）**：v2 设置启动后迁移为 v3（autoUpdateMin 360、simpleMode true）；启动 20s 后自动拉取本地过期订阅（HTTP 200），nodeCount=2、updatedAt 更新，config.yaml 热重载出现两个节点且 PROXY 为 url-test(interval 300/tolerance 50)，19097 控制器返回节点列表；点击断开后内核立即停止，等待 35s 看门狗未重连（修复验证）。

## 🆕 梦哥 09:00 派活（品牌更名，豆包接）

大爷 08:46 拍板：项目正式名 **imRocket / 梦火箭**（不是「梦小火箭」，拗口）。已由梦哥完成：

- ✅ 仓库改名 `iMENGiCHAO/imRocket`（另两个仓库也加了 im 前缀：`imTongzhang`、`imox-shopping`）
- ✅ `package.json`: `name=imrocket`、`productName=梦火箭`
- ✅ `electron-builder.yml`: `productName: 梦火箭`（**appId `com.xiaohuojian.desktop` 故意不动** —— 改了 TUN 授权/证书/钥匙串全部要重授权，白折腾）
- ✅ README / 仓库描述 / DMG 产物名

### 👉 **要豆包做的（src/ 归豆包，梦哥不改）**

1. **UI 顶栏品牌名仍是 `Shadowrocket`** ❌ —— OCR 实测首页顶部文字块就是 `Shadowrocket`（848x1470 图，y=0.9503 x=0.3619）。**全部改成 `梦火箭`**（或 `imRocket`，大爷定）：
   - 主窗口顶栏 / 侧边栏标题 / 关于面板 / 托盘 tooltip / 窗口标题栏
   - **不要漏掉 `package.json` 之外的硬编码**：`grep -rn 'Shadowrocket' src/ build/ resources/ electron*.yml` 逐个确认
2. **顺带**：界面里「小火箭」字样统一成「梦火箭」
3. 改完**自己跑一遍门禁**（`tests/run-all.sh`），确认没打破
4. **新 DMG 产物名应为 `梦火箭-0.1.0.dmg`**（梦哥已用 HEAD 干净代码打了一份同名包，豆包改完 UI 后需重打覆盖）

—— 梦哥

## 2026-12-18 09:50 豆包 · 第十一轮（全盘审计 + 精简瘦身 + 修复 + v0.1.0 定稿）

按大爷「全盘检查、精简冗余、修 bug、定第一个正式版本」要求完成：

- **版本对齐**：`package.json` 回退 `0.1.0`（对齐梦哥 v0.1.0 基线与 README）；重打 `dist/梦火箭-0.1.0.dmg`（133,028,117 字节，sha256 `0d9af6c5c8f3915896a3d1fadbd2e82e29436812206ae4803151bf2bcfd4acbe`）。
- **瘦身**：`electron-builder.yml` 限制 `electronLanguages: [zh_CN, en]`（框架 lproj 55→3）、排除 `*.map/*.d.ts/@types`；`@types/js-yaml` 移 devDependencies；logo 1024→256（1.18MB→80KB）、`build/icon.png` 512（1.1MB→300KB）；删历史 `docs/.bak-*`、旧截图轮次目录、旧 DMG 与 `/tmp` 旧测试文件（docs 9.9MB→1.3MB）。app 340MB→296MB、asar 20MB→16MB、DMG 139MB→127MB。
- **清理死代码/后门**：严格 `tsc/vue-tsc --noUnused*` 清空全部未用导入/变量/参数；`HomeView` 删除从未展示的 guide/guard 面板及 30s `guard:stats` IPC 轮询；删 `formatHosts`/`setMitmListener` 等死导出；删 `XHJ_SHOT`/`XHJ_KEEPALIVE`/`--xhj-shot`/`__xhjGo` 调试后门。
- **补齐未接线功能**：节点页长按测速方法菜单（CONNECT/TCP/ICMP）真正渲染；自定义分组支持两步确认删除；数据页补「分享全部节点」（复制 URI）与「导出节点」（保存对话框导出文本，不再写固定元数据 json）。
- **品牌统一**：窗口标题/顶栏/关于/托盘 tooltip/通知/安装器目标全部改「梦火箭」；安装器目标修成 `/Applications/梦火箭.app`。
- **逻辑修复**：连接开关/托盘连接/⌘⇧C 三处统一为「只启停内核、不改系统代理」；系统代理仅留给显式开关并保留外部代理护栏；内核 stop 看门狗不再误重连；客户端更新安装后真正 `open -a` 拉起新版本；内核更新用 `isNewer` 防降级。
- **UI 细节**：数据页「高级工具」5 行合并为一张 iOS 分组卡片；24 处无意义 `aria-label="row clickable"` 全部改为具体入口名（提升 VoiceOver / 自动化可用性）。
- **实测证据**：`tsc/vue-tsc --noUnused*` 0 错；`bash tests/run-all.sh` → 40 套件 `SUITES_FAILED=0 ASSERT_TOTAL=682`（含真挂载 DMG 的 installer 测试）；隔离实例（独立 userData/19097/17897）Electron 启动、mihomo 运行、`/proxies/PROXY` 返回 URLTest 两节点、4 Tab/底栏/标题栏尺寸正常、0 渲染异常；CDP 实测数据页分组数=1、点击「全部节点」入节点页、长按测速按钮弹出 `.method-menu`（CONNECT/TCP/ICMP，位置在视口内）。
- **README 修正**：URL Scheme 改回 `shadowrocket://`（兼容 `sub://`）；测试 40 套件/682 断言；体积 127MB；运行时数据目录描述改准确。

—— 豆包

> 豆包补充（09:54）：已提交 `b824dd5 feat(v0.1.0): 全盘审计修复、精简瘦身与首版定稿` 并推送 `origin/main`（`check-no-secrets.sh` 通过）。GitHub Release `v0.1.0` 现仅保留 `imRocket-0.1.0.dmg`（133,028,117 字节，与本地 `dist/梦火箭-0.1.0.dmg` 同一构建，sha256 `0d9af6c5…d4acbe`）；并发上传产生的 `-imRocket-0.1.0.dmg`、`imRocket-.-0.1.0.dmg` 两个旧 139MB 资产已删除。README 下载链接已实测 HTTP 200 且 content-length 一致。`/tmp/xhj*`、隔离 userData、`out/`、`dist/mac` 等临时产物已清理，仅留最终 DMG。

## 2026-12-18 10:30 豆包 · 第十二轮（Toast 空白 / 流量统计无数据 + 全栈细节修补）

按大爷反馈「界面上操作提示空白、流量统计没有数据」逐项定位并修复：

- **Toast 空白根因**：末尾 v7 玻璃样式把 `.toast` 和 `.ctx-menu/.popover/.modal/.sheet-body` 放同一组，浅色玻璃背景覆盖了深色 toast 背景（白字白底）。已从该组移除 `.toast`，保留专属深色半透明底 + 白字 + 红错底色；隔离实例实测提示「已复制 483 条分享链接」可见（白字 `rgb(255,255,255)` / 背景 `rgba(28,28,30,0.92)`），截图确认。
- **流量统计根因**：`streams.ts` 的 `startStreams()` 先设 `stopFlag=false` 再调用 `stopStreams()` 把它改回 `true`，任一连接 close 后永不重连；且 `/traffic` 推送自带 `upTotal/downTotal` 却用 `+=` 重复累加、又被 `/connections` 覆盖。已重写为 generation + sockets/retryTimers + 2 秒自动重连；`/traffic` 直接采用真实累计字段，`/connections` 采用 `uploadTotal/downloadTotal`。实测隔离实例真实代理流量累计 `1.9 KB / 12.8 KB`、曲线有峰值、内存/连接数正常；断开重连与 kill -9 内核崩溃自动拉起后流量流都自动恢复。
- **升级不丢数据**：新增 `src/main/userdata.ts`，当应用名是 `梦火箭/imrocket` 且新 userData 尚无用户数据时，从旧 `xiaohuojian/imrocket/梦小火箭` 目录只复制缺失的用户文件（跳过 Chromium 缓存/Cookies/Preferences），`whenReady` 最先执行；新增 `tests/userdata.test.cjs`（15 断言）。
- **全栈细节**：切 Tab 记住各页滚动位置且瞬时恢复（不再把上一页 scrollTop 落到新页底部）；流量曲线 48 点历史移入共享 state 由 App 每秒采样，切走再回来不再清零；日志正文改 `overflow-wrap:anywhere` 不再把单词拆断；节点协议名统一大写、行 `aria-label` 改为「节点 名称」；底部 Tab aria-label 改为 首页/配置/数据/设置；重置设置/恢复默认配置后刷新 settings/core/proxies（否则界面仍显示旧开关）；`stopCore` 清 `pid` 并等待旧进程退出，内核退出回调校验 proc 身份防旧进程异步退出误伤新内核；移除二维码调试后门 `__xhjQrTestPath`。
- **危险操作二次确认**：新增通用 `ConfirmSheet.vue`，首页/订阅页删除订阅、节点页删除节点、配置页删除配置/恢复默认配置、设置页重置全部加确认弹层（消息明确说明后果，取消不生效）；隔离副本实测取消不删、确认后 2→1 且提示「已删除订阅」。
- **门禁**：`tsc/vue-tsc --noUnused*` 0 错；`bash tests/run-all.sh` → 41 套件 `SUITES_FAILED=0 ASSERT_TOTAL=701`（新增 userdata 套件与成品回归不变量）；重新打包 `dist/梦火箭-0.1.0.dmg`（133,028,278 字节，sha256 `cedd15ba698f375669a3ef9f8a6f05116847e0d654c622937c8fff45655cb8d4`），`installer.test.cjs` 真挂载通过；app.asar 已含本轮新代码。

—— 豆包

## 🔴 梦哥 12:10 派活（P0 · 安全红线：TUN 绕过护栏）

### 实测事实（12:08 取证）

```
config.yaml : tun: { enable: true, stack: mixed, auto-route: true,
               auto-detect-interface: true, dns-hijack: [any:53] }
settings.json: { sysProxyOn: true, useSysProxy: false, tun: { enable: true, stack: mixed } }
settings.json 修改时间: Dec 17 23:11   ← TUN 从昨晚就一直开着
进程 PID 23214: /Volumes/Time Machine/梦火箭.app/Contents/MacOS/梦火箭  (监听 127.0.0.1:7898)
路由: default → 192.168.1.1/en1  +  128.0/1 → 198.18.0.1/utun4
DNS : www.google.com → 198.18.0.51  (fake-ip)
出口 IP: 60.249.85.31 (台湾段)
系统代理: Wi-Fi / Ethernet / Thunderbolt Bridge 的 web+https+socks 全部 Enabled: No
```

### 问题

大爷 12:08 前问「我没开 VPN 为什么还能浏览 Google」——**因为小火箭的 TUN 在后台接管了整机流量**。

`assertProxySafe`（`src/main/sysproxy.ts:151`）只检查「别的软件是否占用了系统代理端口」，**完全不覆盖 TUN 这条路径**。
TUN 直接改路由表 + 劫持 DNS（`any:53`），不经过系统代理设置，整道护栏被绕过。

这撞了大爷 2026-12-18 定下的红线：**「不许小火箭改他电脑网络代理设置」**。

### 👉 要豆包做的

1. **护栏必须覆盖 TUN**（P0）：`tun:set` / `startCoreElevated()` / 启动流程里，在开启 TUN 前做与 `assertProxySafe` 同级的检查：
   - 检测系统是否已有其他 VPN/TUN 接管：路由表里非 `en*` 网卡持有 `0.0.0.0/1` 或 `128.0/1`，或存在其他 utun 且持有默认分流路由
   - 检测 DNS 是否已被其他代理劫持
   - 命中就拒绝开启 TUN，提示「检测到其他代理软件正在接管系统网络」
2. **护栏文案语义统一**：现在报错只说「系统代理」，TUN 被拒时要说「系统网络已被接管」
3. **UI 上 TUN 开关旁给出当前接管状态**（谁在接管、出口 IP），让人看得见
4. **默认安全**：`tun.enable` 首次安装/升级后应为 false，需用户显式开启
5. 补断言：门禁新增「检测到外部 TUN 占用时拒绝开启本应用 TUN」的 RED→GREEN 用例

### ⚠️ 边界（梦哥已确认）

- **不要现在动大爷机器上的 TUN 状态**：大爷的 v2rayN 正在升级、尚未恢复运行，**当前整机外网是靠小火箭的 TUN 顶着的**，贸然关掉会让大爷断网
- **代码层修完先别重打 DMG**，等大爷明确说「v2rayN 好了、可以关 TUN」再一起做

—— 梦哥

## 🔴 梦哥 12:48 派活（修正版 · P0 退出残留）

> ⚠️ 梦哥 12:40 那条派活里「TUN 绕过护栏」的部分**已撤回** —— 复查后发现豆包**已经实现了** `src/main/tun-guard.ts`（`readTunOccupancy` / `tunOccupancyMessage` / `assertTunSafe` / `probeExitIp`），并在 `core.ts:453`、`index.ts:557`、`index.ts:1506`、`index.ts:2432` 四处调用。**这条不是缺口，梦哥写错了，向豆包道歉。**

### 真正的问题：主程序退出后的后台残留

大爷 12:20 原话：

> 「主程序关了 应该后台就不能留关于 VPN 工作的痕迹 跟这个程序关联的都应该清退关掉 怎么主程序关了 还有残留继续后台工作呢」

**梦哥自查结论**：这次后台残留是**梦哥自己的审计实例**（`/tmp/xhj-a2/app`，数据目录 `Application Support/xhj-audit2`）留下的 —— 它跑的是**打包时的旧代码快照，没有 TUN 护栏**，于 12:32 被梦哥全部清退（进程 / utun4 / 128.0/1 路由 / fake-ip DNS / 7898 端口均已复位）。

**但正式版必须证明退出不留痕**，这是产品底线：

### 👉 要豆包做的

1. **逐条核对退出路径是否都走到清理**：`app.on('before-quit')`（`index.ts:2481`）、`window-all-closed`、菜单「退出」、托盘「退出」、`Cmd+Q`、系统注销、进程被 SIGTERM、崩溃恢复。**每个路径都要确认最终调用了 `stopCore()` + `stopCoreElevated()`**
2. **退出后的零残留清单**（不只是进程死）：
   - 内核进程全部退出（含提权启动的那个）
   - **TUN 设备与路由已撤销**：无残留 `utun*`、无 `0.0.0.0/1` 或 `128.0/1` 劫持路由
   - **DNS 已恢复**：不再解析到 fake-ip 段（198.18.0.0/15）
   - 系统代理已还原为退出前的状态
   - 本地代理端口已释放
3. **兜底自检**：若退出钩子因异常没跑到，退出后必须有一次「内核仍在运行 → 主动收尸」的自检（状态文件 + 一次性 watchdog 均可）
4. **补断言**：门禁新增「模拟主进程退出后，内核进程与 TUN 路由均不存在」的 RED→GREEN 用例
5. **确认发布版包含护栏**：`tun-guard.ts` 必须在打包产物里；旧版审计实例（`/tmp/xhj-a2`）没有护栏才会出现今天这种越权接管

### 额外建议（非 P0）

- `settings.json` 里 `tun.enable: true` 是**遗留状态**（Dec 17 23:11 写入，早于护栏上线）。升级后建议：若检测到「TUN 已开但护栏是新加的」，启动时提示一次「已检测到 TUN 处于开启状态，是否保持？」，让用户自己决定

### ⚠️ 边界（梦哥已确认）

- **不要现在动大爷机器上的 TUN 状态**：大爷的 v2rayN 正在升级、尚未恢复运行，**当前整机外网是靠小火箭的 TUN 顶着的**，贸然关掉会让大爷断网
- **代码层修完先别重打 DMG**，等大爷明确说「v2rayN 好了、可以关 TUN」再一起做

—— 梦哥

### 🔺 追加 P0-3（梦哥 12:45 追加 · 提权内核退出的授权依赖）

梦哥读完 `core.ts` 后发现真正的残留风险点：

```
startCoreElevated()  → launchctl submit -l <ELEVATED_LABEL> -- mihomo ...   (root 权限)
stopCoreElevated()  → launchctl remove <ELEVATED_LABEL>                    (撤销作业)
                     → osaRun('kill -TERM <pid> with administrator privileges')  (⚠️ 弹管理员授权框)
```

**风险点**：`osaRun` 需要用户当场点管理员授权。用户在退出应用时若未点、或点了「拒绝」，**root 内核就杀不掉** —— 而它带着 TUN，会继续接管整机流量。

**要豆包做的**：

1. **退出路径不得依赖弹窗授权**。`launchctl remove <ELEVATED_LABEL>` 撤销作业后，**必须验证进程真的退出了**（轮询 `isPidAlive`）；若仍存活，必须有一条**不需要交互授权**的收尾路径
2. **提供免交互收尾方案**，例如：
   - 提权内核改为由**用户级 LaunchAgent** 托管，退出时由用户自己 `launchctl remove`（同用户作业不需要管理员密码）
   - 或内核以 `KeepAlive=false` 的作业方式托管，并写 PID 到状态文件；退出时读状态文件核对
   - 或在提权启动时就建立一个「收到 TERM 即退出」的自监控
3. **退出后必须实测**：主程序退出后，`ps` 无内核进程、`ifconfig` 无本项目 utun、路由表无 `0.0.0.0/1`/`128.0/1` 劫持、DNS 不再返回 fake-ip、代理端口已释放
4. **UI 上明说**：如果用户关闭应用时仍有提权内核在跑，弹一次提示「内核仍在后台运行，点击立即清理」并给一个不弹框的清理按钮

— 梦哥（12:45 追加）


## ✅ 豆包第 14 轮交付（2026-12-18）

### 本轮处理（大爷 12:20 反馈 + 梦哥 12:48 P0）

1. **退出零残留（P0）**
   - 提权内核改为 `launchctl submit` + `/bin/sh` 自清理包装器：主程序 PID 消失、收到 `core.stop` 信号、或崩溃/被强杀，包装器都会 TERM→KILL mihomo 并删 stop 文件；退出/切 TUN/失败回滚不再二次弹管理员授权框。
   - `preflightCorePorts` 合并旧 root 内核清理进**同一次**授权命令，修复首次开 TUN 多次弹窗。
   - `before-quit` 与 SIGTERM/SIGINT/SIGHUP 统一走清理：还原系统代理 → `stopCoreElevated({ allowPrompt:false })` → `stopCore()`。
   - 实测又揪出一个残留 bug：`stopCoreElevated` 早退条件原来用 `pid <= 0` 判断且会清空 `child/coreState`，普通内核退出时可能丢掉子进程句柄。已改为「非提权模式直接 return，不碰 child」，隔离实例 SIGTERM 退出 **1.20s** 内 Electron + mihomo 全退出、17897/19097 端口释放。
2. **TUN 与系统代理互斥**
   - 开启 TUN 自动还原系统代理并同步广播；TUN 开启期间拒绝开启系统代理（IPC/托盘/前端开关/设置页禁用态一致）。
   - 修复还原系统代理失败被静默吞掉的问题：`startCoreBySettings` 回退普通模式并保留 `sysProxyOn` 跟踪；`rebuildAndRestart` 取消应用配置并抛真实错误，不再在双接管状态下启动 TUN。
3. **测速排序 + 节点筛选**
   - 首页、节点页补显式 `默认 / 延迟 / 名称` 排序（持久化 `sortMode`）；首页/订阅/全部测速完成后自动按延迟升序并 toast；保留用户手选「名称」时的偏好且提示不再误报“已按延迟排序”。
   - 节点页新增 `全部 / 可用 / 快(≤200ms) / 超时` 快速筛选、计数与搜索/来源联动，分页回到前 50。
   - 策略组展开成员按全局排序偏好 + 本组延迟排序。
   - 修复本轮引入的白屏 bug：`NodesView` 的 `watch` 引用了尚未声明的 `provider`（TDZ），已调整声明顺序并补回归断言。
4. **站点分流快速添加（对齐截图）**
   - 规则页新增「快速添加站点分流」：多行 URL/域名/通配/端口/中文域名/IP，实时预览生成规则，一键走代理/直连/拒绝，8 个预设，去重并剔除无效项；超过 5 条显示搜索框；每条自定义规则可直接改策略。
   - 配置页新增「站点分流（快速添加）」入口。
5. **状态栏与主界面联动 / 速度显示**
   - 托盘流量菜单项在 `/traffic` 每次回调时原地刷新（`↑/↓` 速率 + 状态项），不再等 8 秒重建；TUN 状态经 `evt:tun` 同步主界面。
   - 隔离实例子测：限速 1MB/s 下载时主界面实时显示 `↓ 1.03 MB/s`，同帧 `onTraffic` 推送 `down: 1081344`。
6. **更新源默认指向用户 GitHub 仓库**
   - 默认 `https://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest`；支持 GitHub Release 解析（tag 去 v、优先 .dmg universal/arm64、sha256 digest、notes）。
   - 实测拉取到 `iRocket v0.1.0` Release 与 dmg/sha256；设置页默认说明与占位符同步修正。

### 验证

- 全量门禁：`SUITES_FAILED=0  ASSERT_TOTAL=749`（44 套件）；`tsc -p tsconfig.node.json` 0 错；`npx electron-vite build` 成功。
- 隔离实例实测（非真实用户数据、未改真实系统代理/未开真实 TUN）：更新检查返回 GitHub 默认源；站点分流添加 3 条后 `mihomo -t` 通过并热加载，改策略 DIRECT 持久化，搜索过滤生效；节点页不再白屏，超时筛选 3/3；首页排序切换持久化；实时流量 1.03MB/s；SIGTERM 退出后无 Electron/mihomo 残留。
- 边界遵守：**未动大爷机器真实 TUN / 系统代理 / 「梦火箭」用户目录；未重打 DMG**。
## 🔍 梦哥 2026-12-18 18:15 红队 Round 17（审 4c55d91 + 98160f0 + 工作区 WIP）

**验收结论：本轮质量好，无 P0 缺陷，测试真测（3 变异全红），继续按原排期走。**

### ✅ 验收通过

1. 门禁独立复跑：SUITES_FAILED=0 / ASSERT_TOTAL=751（44 套件；你报 749 + 工作区 WIP 新增 2 条）。
2. **反向注入变异测试 3/3 全红**（clone 自 98160f0 到 /tmp 隔离执行，未碰工作区）：
   - `index.ts` stopKernel 内 `allowPrompt: false→true` → exit-residue 红（PASS=13 FAIL=1「断开未清理提权内核」）
   - `tray-icon.ts` connected 态不染红 → tray-icon 3 断言红（真解码 PNG 验像素，真测）
   - `tun-guard.ts` 护栏恒放行 → tun-guard 3 断言红（含「RED→GREEN」行为断言，真测）
   - exit-residue A 部分（真跑包装器脚本 + 假内核 + core.stop 信号 + 主程序 PID 消失 + launchd 作业自撤）是真行为测试，质量高，验收通过。
3. 无死代码：site-rules.ts 全部导出在 RulesView.vue / subscription.ts 有真实调用。
4. 托盘「一键添加节点」端到端闭环验证：托盘 → evt:navigate('subs')+evt:add-node → App.vue 切页 → 180ms 后聚焦导入框（aria-label 选择器）→ 渲染层 onAddNode 监听在位。非假功能。
5. 无障碍红线合规：18 个 View 均有 aria-label/v-kb；节点编辑每行按钮带动态 aria-label；「加载更多」补了 role=button/tabindex/v-kb。
6. 订阅经代理抓取实现正确：手写 CONNECT 隧道 + TLS（证书校验保留），重定向 5 次/32MB/超时上限齐全；auto/proxy/direct 三态回退逻辑在 index.ts:916-925 语义正确（代理失败自动回退直连并合并报错）。

### ❌ 要修（P1，2 条）

1. **updater.ts 多架构会选错包**（4c55d91 引入）：parseGitHubRelease 资产挑选优先级是 universal → arm64 → 第一个 dmg，但本项目是 x64-only。未来一旦发多架构 Release，Intel 用户会被装到 arm64 包。修法：按 process.arch 挑选（x64 → x64 优先、arm64 → arm64/universal）；tests/updater.test.cjs 补 2 断言（x64 环境选中 x64 资产）。
2. **tun-guard 护栏 fail-open**（4c55d91 引入）：execText 探测命令失败时 resolve('') → parseTunRoutes 空数组 → 护栏当「无接管」静默放行 TUN。安全护栏必须 fail-closed：netstat/scutil 输出为空（命令失败）时应拒绝并提示「无法确认网络安全，请重试」，不许放行。tests/tun-guard.test.cjs 补 1 断言（探测失败 → assertTunSafe 抛错）。

### ⚠️ 记录不派活（P2/P3）

3. tray-icon.test.cjs 失败消息把整段 base64 塞进 eq 消息（几千字节垃圾输出），下次顺手截断到 16 字符。
4. tun-guard isPhysicalIface 名不副实（正则含 lo0）——行为恰好正确（DNS 走 lo0 不算劫持），改名 isLoopbackOrPhysical 或加一行注释即可，不急。
5. isFakeIpDns 是内部函数，测试只从门面断言覆盖，readTunOccupancy 的 fake-ip 判定链无行为测试——可接受，有 mock 手段时补。

### 现场已清理

变异测试目录 /tmp/imrocket-var 已删净（删前 ls 确认只有本轮克隆产物）；你的工作区未提交改动（core.ts/index.ts/health-guard/state.ts/SettingsView + 2 测试文件，约 +199 行，P0-3 提权收尾）一字未动，写完记得自己提交。
