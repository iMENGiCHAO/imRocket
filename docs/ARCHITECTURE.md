# 梦火箭（imRocket）架构说明

本文面向想了解实现细节、参与开发或排查问题的读者。对应版本 **v0.2.0**。

---

## 1. 总体设计

- **技术栈**：Electron 45（主进程 TypeScript）+ Vue 3.5（渲染层）+ electron-vite + electron-builder；代理内核为内置的 **mihomo v1.19.35**（`with_gvisor`，按 CPU 架构加载 `mihomo-x64` / `mihomo-arm64`），安装包为 macOS universal（x64 + arm64），最低 macOS 13.0。
- **职责边界**：
  - 渲染层负责界面与交互，不直接操作系统或网络；
  - `preload` 只通过 `contextBridge` 暴露白名单 IPC API；
  - 主进程负责配置生成、内核生命周期、系统代理、TUN、托盘、订阅下载、脚本/重写/Hosts/MITM 编排；
  - 实际的代理转换、分流、DNS 解析、TUN 数据面由 mihomo 执行。
- **核心原则**：
  1. **启动即可用、退出即干净**：默认自动接管系统代理；关闭窗口即退出并还原系统网络；
  2. **安全护栏优先**：内核未就绪不设系统代理；检测到外代理/TUN 不抢占；TUN 与系统代理不叠加；
  3. **单一状态源**：首页、节点页、策略组、数据页与托盘共享同一套状态；
  4. **危险操作可回滚**：TUN 授权取消/启动失败回滚标志并恢复内核；系统代理还原失败保留快照重试。

---

## 2. 目录与模块

```
src/main/
├── index.ts             应用入口：窗口、IPC、托盘绑定、生命周期、订阅更新
├── store.ts             设置/订阅/配置持久化与默认值（DEFAULTS）
├── userdata.ts          用户数据目录定位与旧品牌迁移
├── settings-migrate.ts  设置迁移（只加字段/改语义/删废弃，不丢用户数据）
├── atomic-file.ts       原子写盘 + 备份，避免异常退出写坏配置
├── subscription.ts      节点/订阅解析、过滤、config.yaml 生成
├── share-protocols.ts   扩展协议解析/反向生成（hysteria/tuic/socks5/http 等）
├── core.ts              内置 mihomo 进程启动/停止、配置校验、控制器 API
├── core-updater.ts      内核独立检查与更新
├── sysproxy.ts          networksetup 读写、快照、归一化基线、还原、外代理检测
├── tun-guard.ts         TUN 占用检测（路由/DNS/外代理）与出口 IP 探测
├── health-guard.ts      内核健康守护与异常退出处理
├── streams.ts           流量采样、连接列表、日志流
├── net-scenes.ts        网络环境（Wi-Fi/蜂窝/默认）识别与场景规则
├── mitm.ts              CA 证书、HTTPS 解密代理与解密记录
├── rewrite.ts / hosts.ts / script.ts / module.ts  重写、Hosts、JS 脚本、模块
├── ruletypes.ts         规则类型能力分层（native / MITM 等效 / invalid）
├── rule-test.ts / rules-io.ts / node-refs.ts      规则命中测试、导入导出、节点引用
├── url-scheme.ts        shadowrocket:// / sub:// / imrocket:// 解析、回执与回调
├── security.ts          导航/开窗/webview/权限/下载拦截
├── crash.ts             全局异常兜底、崩溃日志、渲染进程恢复
├── tray.ts / tray-icon.ts / autostart.ts / updater.ts
├── profiles.ts / detect.ts / installer.ts / notify.ts / activity.ts
└── types/ws.d.ts

src/preload/index.ts     window.api（IPC 类型封装、事件订阅）
src/renderer/src/
├── App.vue              页面切换、全局事件、Toast、底部 Tab、滚动管理
├── state.ts             响应式共享状态、测速与延迟、流量历史、toast
├── site-rules.ts        站点规则生成/解析/改策略纯函数
├── views/*.vue          18 个页面
└── style.css            主题变量与组件样式（浅色/深色跟随系统）
```

---

## 3. 生命周期

### 3.1 启动

1. 单实例锁：第二次唤起（如 URL Scheme 打开）将链接转交已有实例；
2. 读取并迁移设置，加载用户数据目录与打包 Geo 数据；
3. 检查上次异常退出遗留的系统代理快照并先做对账；
4. 创建窗口并加载渲染层；
5. 启动 mihomo 内核（普通或已有的提权内核），等待控制器 API 就绪；
6. 启动流量/连接/日志流、健康守护、MITM（若启用）、场景网络监听与托盘状态同步；
7. 若 `sysProxyMode === auto` 且内核就绪、且系统代理未被其他代理/TUN 占用，自动设置系统代理 `127.0.0.1:<mixedPort>`。

### 3.2 关闭 / 退出

`window-all-closed` 触发 `app.quit()`（`closeToTray = false` 为默认值）。`before-quit` 中统一执行清理并拦截二次退出请求：

1. 停止健康守护；
2. 若系统代理已开启或存在快照，调用还原逻辑恢复基线（失败保留快照，下次启动继续对账）；
3. 停止流量/连接/日志流；
4. 停止 MITM 代理；
5. 请求提权内核停止（禁止弹授权框，通过 `core.stop` / 父 PID 机制收尾）；
6. 停止普通 mihomo 内核；
7. `app.exit(0)`。

SIGTERM/SIGINT/SIGHUP 也走同一套收尾逻辑，避免终端退出、系统注销时留下进程或系统代理。

---

## 4. 系统代理管理（sysproxy.ts）

- **读写方式**：通过 `/usr/sbin/networksetup` 查询与设置所有启用网络服务的 HTTP / HTTPS / SOCKS 代理。
- **快照与基线**：
  - 接管前保存所有服务的代理快照（`sysproxy-snapshot.json`）；
  - `normalizeBaselineSnapshot` 把指向本应用端口的残留视为「关闭 + 空地址 + 端口 0」，避免把本应用旧配置误存成用户原设置；
  - 其他代理工具（v2rayN 等）的地址、端口、开关原样保留。
- **还原保护规则**：
  - 当前已是目标状态则不重复下发命令，避免瞬断；
  - 当前协议被其他程序启用（非本应用端口）时不覆盖，避免关闭时冲掉用户后来切换的代理；
  - 快照之后新增的网络服务只清理指向本应用端口的字段；
  - 部分服务还原失败会保留快照，供下次启动/退出重试。
- **占用检测**：`detectForeignProxy` 识别指向其他端口的代理，用于启动接管与 TUN 状态提示，避免抢占。
- **三种模式**：`auto`（启动接管、退出还原）、`clear`（清除并保持不接管）、`keep`（完全不读写系统代理）。

---

## 5. TUN 提权与安全护栏

- **开启前检查** `assertTunSafe()`：读取系统路由表与 DNS，以及 `detectForeignProxy()` 的结果；检测到其他 TUN 路由、DNS 劫持或外部系统代理时拒绝开启并返回原因。
- **互斥处理**：开启 TUN 前如果系统代理开启，先 `restoreSystemProxy()` 并同步设置；热关闭 TUN 后若模式为自动，重新走 `ensureAutoSystemProxy()`。
- **提权内核**：
  - 首次开启 TUN 通过系统管理员授权启动带 root 权限内核；`APP PID` 与 `stop` 标志/launchd 作业用于保证应用退出后提权内核自动清理；
  - 已提权运行期间切换 TUN 使用 `setTunLive()` 热改配置（零重启、不重复弹窗）；
  - 授权取消或启动失败调用 `rollbackTun()` 回滚设置并恢复原内核；
  - 退出流程调用 `stopCoreElevated({ allowPrompt: false })`，绝不弹授权框。
- **状态观测**：`tun:status` 汇总占用情况、自身 TUN 状态、外代理占用、出口 IP 与摘要文案，供设置页展示。

---

## 6. 配置生成与规则优先级

`subscription.ts` 把用户设置编译成 `config.yaml` 并交给 `core.ts` 校验/热重载：

1. 节点来源：订阅/本地节点解析结果 + 过滤规则 + 改名；节点名称需满足 mihomo 约束并去重；
2. 代理组：内置 `PROXY`、`AUTO` + 用户自定义分组 + 订阅自带分组；自定义组支持成员范围、订阅限定、正则筛选、策略组参数（url/interval/tolerance/lazy）；
3. 规则分层（自上而下首次命中生效）：
   1. 禁用 STUN 时的端口拦截规则（可选）；
   2. 模块规则（Shadowrocket 契约：模块规则优先）；
   3. 局域网/私有地址直连规则 `LAN_DIRECT_RULES`（防断网）；
   4. 需直连的国外服务 `DIRECT_SERVICE_RULES`（NVIDIA 等）；
   5. 用户自定义规则 + 规则集 + 场景规则（`MATCH` 统一移到链尾兜底）；
   6. 策略替换 `applyPolicyReplacements()`；
   7. 无节点时补 `MATCH,DIRECT`，有节点时按 `mode` 生成最终路由规则/兜底。
4. 规则类型分流：`splitRulesForMihomo()` 只把 mihomo 原生支持的类型写进 YAML；`USER-AGENT`、`URL-REGEX` 与 MITM 层拒绝策略转交 MITM 执行；非法规则直接丢弃/拒绝保存，避免整份配置启动失败；
5. 规则集：启用的 `rule-providers` 以 HTTP + classical/其他 behavior 写入配置，并强制 `proxy: DIRECT`，防止内核拉规则集时落入本地代理造成 EOF；
6. DNS、Hosts、TUN、前置代理、认证信息按设置合并生成；
7. 配置写盘 → `mihomo -t` 校验 → 热重载或重启内核（端口变更/关键配置变更时）。

---

## 7. 渲染层状态与联动

- `state.ts` 维护 `S` 响应式状态：设置、运行状态、代理节点/延迟、订阅、流量历史、Toast、当前页与 Tab 映射；
- 首页、节点页、策略组、数据页、托盘共用后端状态；
- 主进程通过 `evt:*` 事件（连接状态、系统代理、TUN、场景切换、URL Scheme 回执、通知等）推送到渲染层，避免轮询孤岛；
- 延迟测试：主进程 `proxy:delay` 封装 mihomo `/proxies/{name}/delay`，支持 `CONNECT`（HTTP 探测）、`TCP`（`expected=0`）、`ICMP`（系统 ping）；测速结果写回共享状态并驱动排序/筛选；
- 主题：`theme = system`（默认），CSS 媒体查询跟随系统深浅色，样式变量集中在 `style.css`。

---

## 8. 安全与数据可靠性

- **数据目录**：`~/Library/Application Support/梦火箭/`（旧品牌数据迁移与设置迁移保底）；
- **原子写盘**：设置、订阅、配置写入使用临时文件 + rename/备份，避免断电/崩溃写坏；
- **凭据**：仓库 `.gitignore` 与 `scripts/check-no-secrets.sh` 双重拦截；运行时数据不写入安装目录；
- **MITM**：私钥 `0600`；默认关闭；仅解密配置的主机名；CA 信任由用户显式触发并走系统授权；
- **提权与退出**：退出不弹管理员授权弹窗；提权内核有父 PID/stop 标志/launchd 清理路径；健康守护处理异常退出；
- **URL Scheme 安全**：回调地址拒绝 `javascript:`、`data:`、`file:` 等不安全协议；结果回执与取消处理可追踪；
- **渲染层边界（v0.2）**：`contextIsolation + sandbox`，禁用 `nodeIntegration` 与 `webviewTag`；CSP 限制 `default-src 'self'`、`object-src/base-uri/form-action/frame-ancestors 'none'`；
- **导航与权限（v0.2）**：`will-navigate` / `setWindowOpenHandler` / `will-attach-webview` 一律拦截，外链只交给系统浏览器且限制协议；摄像头、麦克风、屏幕共享、下载等权限全部拒绝；
- **崩溃兜底（v0.2）**：`uncaughtException` / `unhandledRejection` / `render-process-gone` / `child-process-gone` 统一写 `userData/logs/crash.log`（2MB 轮转），渲染进程 60 秒内崩溃超过 3 次停止自动重载，避免死循环；设置页可查看日志尾部；
- **更新完整性（v0.2）**：更新包必须携带 SHA-256，缺失直接拒绝；下载后校验体积与摘要，失败清理半截文件。

---

## 9. 测试与质量门禁

`tests/run-all.sh` 使用当前 PATH 中的 Node（或 `NODE` 环境变量），逐个运行 46 个 `.test.cjs` 套件并以退出码判定，不经管道吞错误。当前基线：**46 套件 / 796 断言**（以实际运行输出为准）。

覆盖范围：

- **解析与配置**：subscription、share-protocols、share-uri、sub-filter、profiles、settings-migrate、userdata、node-refs、ruletypes、rules-io、routing-rules、rule-ops、rule-test、group-params、site-rules；
- **系统与生命周期**：sysproxy-state、crash-sysproxy、tun-auth、tun-guard、proxy-guard、lifecycle、exit-residue、activity、health-guard、atomic-file、detect-lan、net-scenes；
- **功能与安全**：mitm、mitm-e2e、rewrite、hosts、script、module、qr-scan、urlscheme-full、scheme-notify、updater、core-updater、installer、icon-gate、tray-icon、theme、parity-batch、source-invariants、syntax-gate、hardening；
- **安全门禁**：`scripts/check-no-secrets.sh` 扫描暂存区文本文件，检测真实节点凭据、用户数据文件、密钥 Token、已知订阅域名与带凭据订阅链接。

CI（`.github/workflows/ci.yml`）在 `macos-latest` 执行 `npm ci`、泄密门禁、全量测试门禁。

---

## 10. 构建与发布

- `npm run build`：electron-vite 构建主进程、preload、渲染层到 `out/`；
- `npm run dist`：electron-vite build + electron-builder 生成 universal DMG；
- `electron-builder.yml`：
  - `appId: com.imengichao.imrocket`，`mac.minimumSystemVersion: 13.0`；
  - `extraResources` 打包 `resources/bin`（双架构 mihomo）、`resources/geo`、`resources/licenses` 与第三方声明；
  - macOS 目标 `dmg` / `universal`，注册 `shadowrocket` 与 `imrocket` URL Scheme；
  - `hardenedRuntime: true` + `build/entitlements.mac.plist`；`asar: true`；应用名「梦火箭」；
- `scripts/after-pack.cjs`：校验 x64 / arm64 内核与 geo 数据齐全，chmod 755 并 ad-hoc 签名；
- `scripts/after-sign.cjs`：有 Developer ID 则正式签名；同时提供 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` 时自动公证并装订；无证书则 ad-hoc 签名并明确告警。

发布前建议执行：

```bash
bash tests/run-all.sh
git add -A
bash scripts/check-no-secrets.sh
npm run dist
```

---

## 11. 已知边界与后续方向

- 仅内置 mihomo 内核；多内核（xray / sing-box）与独立 GeoFiles 更新界面尚未实现；
- 规则类型 `USER-AGENT` / `URL-REGEX` / `PROTOCOL` 与内容类型拒绝策略依赖 MITM 等效实现；
- 发布包为 universal，但仓库默认产物是 ad-hoc 签名；对外分发需自备 Developer ID 证书并配置公证凭据；
- 当前截图文档基于隔离测试实例生成，新增界面截图时请继续保持假数据与脱敏。

相关文档：[README](../README.md) · [用户指南](USER-GUIDE.md)