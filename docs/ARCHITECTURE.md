# iMrocket 架构说明

本文面向想了解实现细节、参与开发或排查问题的读者。对应版本 **v2.0.10**。

> **v2.0.1 双壳说明（先看这一段）**
>
> 现在打包出来的 `iMrocket.app` 不是单一 Electron 应用，而是两层：
>
> - 外层 `Contents/MacOS/iMrocketNative`：SwiftUI/AppKit 原生常驻壳，负责主窗口、菜单栏、系统代理、TUN、引擎生命周期、应用自更新；源码在 `native/shell/`（`main.swift`、`AppUI.swift`、`Engine.swift`、`ControlServer.swift`、`Support.swift`、`AppUpdater.swift` 等），日常启动走这一层。
> - 内层 `Contents/Helpers/iMrocketStudio.app`：原 Electron + Vue 3 高级工具箱，按需启动，复用外层 `Resources/bin` 与 `Resources/geo`；源码在 `src/`。
>
> 下面第 1–4 节写于 v0.3.0 时期，描述的是 Electron Studio 的内部结构（模块清单、系统代理 `networksetup` 逻辑、Electron 生命周期）；原生壳的细节以 `native/shell/` 源码和 `docs/FEATURE-MATRIX.md` 为准。跨平台路线见 `docs/CROSS-PLATFORM.md`。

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
├── subscription.ts      节点/订阅解析（Clash/sing-box/URI）、过滤、config.yaml 生成、订阅抓取
├── request-options.ts   订阅请求头/UA 校验与解析、Mux 参数归一（纯 TS，主进程/测试共用）
├── dns-advanced.ts      DNS 进阶纯校验/归一化（域名策略、fake-ip 过滤、fallback CIDR；主进程与 DnsView 共用）
├── share-protocols.ts   扩展协议解析/反向生成（hysteria/tuic/socks5/http 等）
├── controller-auth.ts   控制器随机密钥生成/读取（0600）与 Bearer 请求头
├── core.ts              内置 mihomo 进程启动/停止、配置校验、控制器 API
├── core-updater.ts      内核独立检查与更新
├── sysproxy.ts          networksetup 读写、快照、归一化基线、还原、外代理检测
├── tun-guard.ts         TUN 占用检测（路由/DNS/外代理）与出口 IP 探测
├── health-guard.ts      内核健康守护与异常退出处理
├── streams.ts           流量采样、连接列表、日志流
├── net-scenes.ts        网络环境（Wi-Fi/蜂窝/默认）识别与场景规则
├── net-events.ts        路由事件监听（route -n monitor 解析/去抖/退避重启）
├── soak.ts              72 小时长稳环形采样、摘要与泄漏嫌疑判断
├── mitm.ts              CA 证书、HTTPS 解密代理与解密记录
├── rewrite.ts / hosts.ts / module.ts  重写、Hosts、模块
├── script.ts            JS 脚本：Worker 线程 + node:vm 双隔离、$httpClient/$task、存储快照回放
├── ruletypes.ts         规则类型能力分层（native / MITM 等效 / invalid）
├── rule-test.ts / rules-io.ts / node-refs.ts      规则命中测试、导入导出、节点引用
├── url-scheme.ts        imrocket:// / sub:// / 历史兼容前缀 解析、回执与回调
├── security.ts          导航/开窗/webview/权限/下载拦截
├── crash.ts             全局异常兜底、崩溃日志、渲染进程恢复
├── tray.ts / tray-icon.ts / autostart.ts / updater.ts
├── profiles.ts / installer.ts / notify.ts / activity.ts
├── detect.ts            网络体检：直连/代理出口 IP、IPv6 泄漏评估、DNS 加密审计
└── types/ws.d.ts

src/preload/index.ts     window.api（IPC 类型封装、事件订阅）
src/renderer/src/
├── App.vue              页面切换、全局事件、Toast、底部 Tab、滚动管理
├── state.ts             响应式共享状态、测速与延迟、流量历史、toast
├── site-rules.ts        站点规则生成/解析/改策略纯函数
├── views/*.vue          19 个页面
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
   2. 模块规则（模块规则优先）；
   3. 局域网/私有地址直连规则 `LAN_DIRECT_RULES`（防断网）；
   4. 需直连的国外服务 `DIRECT_SERVICE_RULES`（NVIDIA 等）；
   5. 用户自定义规则 + 规则集 + 场景规则（`MATCH` 统一移到链尾兜底）；
   6. 策略替换 `applyPolicyReplacements()`；
   7. 无节点时补 `MATCH,DIRECT`，有节点时按 `mode` 生成最终路由规则/兜底。
4. 规则类型分流：`splitRulesForMihomo()` 只把 mihomo 原生支持的类型写进 YAML；`USER-AGENT`、`URL-REGEX` 与 MITM 层拒绝策略转交 MITM 执行；非法规则直接丢弃/拒绝保存，避免整份配置启动失败；
5. 规则集：启用项若已通过应用校验并落盘（元数据含 `sha256`，且 `userData/ruleset/<name>.yaml` 存在且大小与 `bytes` 一致）则输出 `type: file` + `format: yaml` + `path: ./ruleset/<name>.yaml`；否则（旧数据/缓存缺失/大小不符/恢复备份后尚未补拉）回退 `type: http` 并强制 `proxy: DIRECT`，防止内核拉规则集时落入本地代理造成 EOF；
6. DNS、Hosts、TUN、前置代理、认证信息按设置合并生成：
   - DNS 默认使用加密 DoH 预设（阿里/腾讯为主、Cloudflare/Google 兜底），`respect-rules: true` 时补 `proxy-server-nameserver`，fake-ip 模式写入默认 `fake-ip-filter`；`nameserver-policy` 等自定义字段原样透传；
   - 顶层写入 `sniffer`（HTTP/TLS/QUIC），TUN 的 `dns-hijack` 为 `['any:53','tcp://any:53']`，并对 `alidns.com` / `doh.pub` 加直连规则；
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

- **数据目录**：`~/Library/Application Support/iMrocket/`（旧品牌数据迁移与设置迁移保底）；
- **原子写盘**：设置、订阅、配置写入使用临时文件 + rename/备份，避免断电/崩溃写坏；
- **跨进程合并写**：`settings.json` 用 `settings.lock` + 加载基线三向合并顶层字段，`subscriptions.json` 用 `subscriptions.lock` + `updateSubs` 锁内按订阅 id 合并，网络下载/校验留在锁外；两者损坏时均从 `.bak` 原子恢复；
- **凭据**：仓库 `.gitignore` 与 `scripts/check-no-secrets.sh` 双重拦截；运行时数据不写入安装目录；
- **MITM**：私钥 `0600`；默认关闭；仅解密配置的主机名；CA 信任由用户显式触发并走系统授权；
- **提权与退出**：退出不弹管理员授权弹窗；提权内核有父 PID/stop 标志/launchd 清理路径；健康守护处理异常退出；
- **URL Scheme 安全**：回调地址拒绝 `javascript:`、`data:`、`file:` 等不安全协议；结果回执与取消处理可追踪；
- **渲染层边界（v0.2）**：`contextIsolation + sandbox`，禁用 `nodeIntegration` 与 `webviewTag`；CSP 限制 `default-src 'self'`、`object-src/base-uri/form-action/frame-ancestors 'none'`；
- **导航与权限（v0.2）**：`will-navigate` / `setWindowOpenHandler` / `will-attach-webview` 一律拦截，外链只交给系统浏览器且限制协议；摄像头、麦克风、屏幕共享、下载等权限全部拒绝；
- **崩溃兜底（v0.2）**：`uncaughtException` / `unhandledRejection` / `render-process-gone` / `child-process-gone` 统一写 `userData/logs/crash.log`（2MB 轮转），渲染进程 60 秒内崩溃超过 3 次停止自动重载，避免死循环；设置页可查看日志尾部；
- **更新完整性（v0.2）**：更新包必须携带 SHA-256，缺失直接拒绝；下载后校验体积与摘要，失败清理半截文件；
- **脚本隔离（v0.3.1）**：每个脚本在独立 Worker 线程内的 `node:vm` 上下文执行，`resourceLimits` 限制堆与栈（64/16/4 MB），带硬超时；`codeGeneration` 禁用字符串/WASM 代码生成；宿主函数去掉原型链并吞掉异常；沙箱只暴露 `$request`/`$response`/`$httpClient`/`$task`/`$persistentStore` 等白名单能力，无 `require`/`process`/`Buffer`/`global`；`$persistentStore` 启动时拍快照、结束后由主线程回放，文件权限 0600；
- **备份口令加密（v0.4.0）**：`src/main/backup.ts` 新增 `EncryptedBackupEnvelope`（`format` 仍为 `imrocket-backup`，`encrypted: true` 表示加密信封）：`scrypt`（N=32768/r=8/p=1，随机 16 字节盐，输出 32 字节密钥）→ `AES-256-GCM`（随机 12 字节 IV，16 字节 tag，AAD 绑定格式版本/appVersion/exportedAt）；解密前校验 KDF 参数在安全范围（N 2^14–2^18 且为 2 的幂、r 1–16、p 1–4）、盐/IV/tag/密文长度与 32 MB 上限；口令错误、密文/标签/信封头被篡改或解密后 payload 非法统一返回「备份口令错误或文件已损坏」并标记 `wrongPassword`，不泄露细节；明文旧备份保持兼容；恢复时 `sanitizeRestoredSettings` 清洗 `ruleProviders`（丢弃缓存摘要元数据、过滤非法名称/URL，防止路径穿越与信任未知缓存）。
- **规则集校验缓存（v0.4.0）**：新增 `src/main/rule-provider.ts`（纯 Node，单测直接打包）：下载走条件请求（ETag / If-Modified-Since），响应流式读取且上限 4 MB（Content-Length 预检 + 分块累计超限取消）、15 秒超时；`js-yaml` 解析后按 `behavior` 校验（classical 需类型前缀、domain 禁空白逗号尖括号、ipcidr 严格 IP/CIDR），拒绝 HTML 错误页/空内容/二进制/非字符串条目；校验通过后写 0600 临时文件 + `rename` 原子替换 `userData/ruleset/<name>.yaml`，计算 SHA-256；失败绝不覆盖旧文件并返回 `keptOld/hasOld/reason/lastAttemptAt`；`src/main/index.ts` 的 `runRuleProviderUpdate` 维护 `etag/lastModified/sha256/bytes/entries/updatedAt/lastAttemptAt/lastError/failCount/lastHttpStatus`，成功才热重载配置，失败记录原因与退避计数；`ruleProviderPass` 由 60 秒定时器（`unref`）驱动，启动 8 秒后、休眠唤醒 3 秒后、恢复备份后 1.5 秒后触发，到期/缓存缺失/缺摘要/大小不符才拉取；失败退避 5 分钟起翻倍、封顶 6 小时；退出 `before-quit` 清理定时器，删除规则集在热重载后清理缓存文件；添加规则集先下载校验成功再写设置（下载完成后重新读取设置避免覆盖并发改动）；预览优先读本地缓存；界面展示校验元数据与「已保留旧缓存」失败状态。
- **DNS 进阶校验与配置透传（v0.4.1）**：新增 `src/main/dns-advanced.ts`（纯 TS，无 electron/node 依赖，渲染层 `DnsView.vue` 直接复用）：`validateDnsServer`（IP/端口/IPv6/udp/tcp/tls/quic/h3/http/https/dhcp URL/#策略，拒绝空白、逗号、管道、尖括号、引号、`@`、多 `#`）、`validateDnsIp`（默认 DNS 仅 IP）、`validateDnsMatcher`（geosite/rule-set/domain 前缀与 `+.`/`*` 通配域名标签校验）、`normalizeNameserverPolicy`/`normalizePolicyRows`（大小写与尾点归一、服务器去重、重复键/缺 DNS/行号错误、上限 200 条策略 × 16 DNS）、`normalizeFakeIpFilter`（空列表回退内置默认、上限 500）、`normalizeFallbackIpcidr`（CIDR 严格校验）、`validateFakeIpRange`、`validateCountryCode`、`normalizeDnsPatch`（已知字段严格归一、未知字段完整透传、忽略原型污染键）。`dns:set` 先 `normalizeDnsPatch` 合并，再用 `prevalidateSettings` 跑真实 `mihomo -t` 才 `saveSettings` + `applyConfigHot`；`buildDnsConfig` 对旧数据/手工改坏的值安全回退（非法策略省略、非法 fake-ip 过滤与 fallback CIDR 回退默认、非法 fake-ip-range 回退 `198.18.0.1/16`），合法进阶字段原样透传；`DnsView` 用结构化行编辑域名策略、textarea 编辑 fake-ip-filter 与 fallback ipcidr，保存后用归一化结果回填，实现保存—重载—再保存往返零丢字段。
- **DNS 与防泄漏（v0.3.1）**：- **DNS 与防泄漏（v0.3.1）**：默认加密 DNS 与 `respect-rules`、sniffer、fake-ip-filter 默认值，schema v5→v6 仅迁移旧默认明文配置；体检区分直连出口与代理出口，评估关闭 IPv6 但 TUN 下直连仍走 IPv6 的风险，并审计上游是否全部为 DoH/DoT/DoQ。

---

## 9. 测试与质量门禁

`tests/run-all.sh` 使用当前 PATH 中的 Node（或 `NODE` 环境变量），逐个运行 65 个 `.test.cjs` 套件并以退出码判定，不经管道吞错误。当前基线：**65 套件 / 1099 断言**（以实际运行输出为准）；真实 Electron E2E 共 **201 项**断言。

覆盖范围：

- **解析与配置**：subscription、share-protocols、share-uri、sub-filter、profiles、settings-migrate、userdata、node-refs、ruletypes、rules-io、routing-rules、rule-ops、rule-test、group-params、site-rules；
- **系统与生命周期**：sysproxy-state、sysproxy-switch、resume-guard、crash-sysproxy、tun-auth、tun-guard、proxy-guard、lifecycle、exit-residue、activity、health-guard、atomic-file、detect-lan、net-scenes；
- **功能与安全**：mitm、mitm-e2e、rewrite、hosts、script、module、qr-scan、urlscheme-full、scheme-notify、updater、core-updater、installer、icon-gate、tray-icon、theme、parity-batch、source-invariants、syntax-gate、hardening、security-v023、v030-updater、v031-script-worker、v031-netcheck、v040-rule-provider、v041-dns-advanced、v042-net-events、v042-chaos；
- **安全门禁**：`scripts/check-no-secrets.sh` 扫描暂存区文本文件，检测真实节点凭据、用户数据文件、密钥 Token、已知订阅域名与带凭据订阅链接。

CI（`.github/workflows/ci.yml`）在 `macos-latest` 执行 `npm ci`、泄密门禁、全量测试门禁。

---

## 10. 构建与发布

- `npm run build`：electron-vite 构建主进程、preload、渲染层到 `out/`；
- `npm run dist`：electron-vite build + electron-builder 生成 universal DMG；
- `electron-builder.yml`：
  - `appId: com.imengichao.imrocket`，`mac.minimumSystemVersion: 13.0`；
  - `extraResources` 打包 `resources/bin`（双架构 mihomo）、`resources/geo`、`resources/licenses` 与第三方声明；
  - macOS 目标 `dmg` / `universal`，注册 `imrocket` 与历史兼容 URL Scheme；
  - `hardenedRuntime: true` + `build/entitlements.mac.plist`；`asar: true`；应用名「iMrocket」；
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

- 内置 mihomo 内核；支持解析 sing-box JSON 订阅并转换到 mihomo 配置，但多内核（xray / sing-box）切换与独立 GeoFiles 更新界面尚未实现；
- **安全边界**：mihomo 控制器只监听 127.0.0.1 且要求 Bearer 密钥（密钥文件 0600）；settings/subscriptions/config/profiles 及其备份统一 0600；脚本运行于独立 Worker 线程 + `node:vm` 双隔离（堆上限/硬超时/防逃逸），与主线程隔离但不是 OS 独立进程；外部 Scheme 安装模块/配置前强制中文确认；MITM 请求/响应缓冲上限 16 MB，超限流式透传；
- **事件驱动场景与长稳监测（v0.4.2）**：`net-events.ts` 纯逻辑封装 `route -n monitor` 子进程，预热 2 秒忽略启动噪声、1.2 秒去抖、3 秒最小触发间隔、超长输出行截尾，退出/启动失败 1 秒起指数退避重启（封顶 60 秒，稳定 30 秒重置），`stop()` 同时发 SIGTERM+SIGKILL 且绝不重启；`index.ts` 仅在场景模式且存在场景时创建监听并挂 60 秒兜底复核（unref），普通模式/退出零常驻，`before-quit` 同步停止并释放。`soak.ts` 每分钟采样 `rssMB/heapMB/handles/lagMs/core/crashBytes` 写入 72 小时/4320 条环形状态，原子落盘 0600，摘要给出均值/峰值/P95/趋势与 `leakSuspect`；设置页与诊断导出可查看。
- **性能专项（v0.5.0）**：`i18n.ts` 去掉英文词典静态导入，`loadEnglishDict()` 动态 `import('./i18n-dict')` 并在完成后重建 `PHRASES` 子串兜底表；`applyLanguage` 异步化并用 `langSeq` 防竞态，仅英文模式挂 `MutationObserver`、切回中文立即 `disconnect` 并置空；`App.vue` 的 `HomeView`（带 `ViewLoading` 火箭占位）与 `GlobalSearch` 改为 `defineAsyncComponent` 按需加载（首屏主包 472→290 KB）；`ensureGeoData()` 改为异步并发复制 geo 文件，`app.whenReady` 先 `createWindow()`/`installAppMenu()`，配置重建与 geo 部署延后到 `ready-to-show`（1.5 秒兜底），`startKernel()` 前才 `await geoReady`；`app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2')` 将网络服务合并进 Browser 进程（空闲 2–3 进程）；首页宽屏新增「运行状态」卡（PID/内核版本/启动时间/混合端口/路由模式/DNS 模式/应用内存/句柄与延迟，`soakStats` 30 秒可见时轮询、卸载清理），配置页与数据页宽屏改双列栅格；`scripts/perf-bench.cjs` 固定流程复测冷启动与空闲 4 秒进程数/工作集/JS 堆，结果见 [PERFORMANCE.md](PERFORMANCE.md)。
- **协议与订阅生态（v0.6.0）**：新增 `request-options.ts` 作为订阅请求头与 Mux 的 SSOT（`normalizeSubHeaders` 限制 20 项、token 名称、禁止 Host/Connection/UA 等传输层头与 CRLF，`sanitizeUserAgent` 去控制字符，`resolveSubRequest` 实现单订阅覆盖全局，`normalizeMuxSettings` 归一协议与 1–128/1–64 边界，`applyMuxToProxies` 仅作用于 SS/VMess/VLESS/Trojan/SOCKS5/HTTP、节点自带参数优先且全局关闭时不固化默认字段）。`store.ts` 新增 `subHeaders` / `mux` 默认与迁移归一；`index.ts` 的 `settings:set` / `sub:updateMeta` 校验新增字段，所有订阅抓取路径（新增/刷新/全部更新/自动更新）统一经 `resolveSubRequest` 并由 `fetchSubUrl` 透传请求头；直连与代理下载均支持跨域重定向剥离 `Authorization`/`Cookie`/`Proxy-Authorization`。`subscription.ts` 补全 sing-box 出站字段（SS/VMess/VLESS/Trojan multiplex 与 packet-encoding、hy2 server_ports/hop/up/down/fp、tuic disable-sni/reduce-rtt/udp-over-stream/heartbeat、WireGuard ip/ipv6 与 32 字节密钥校验、SOCKS5/HTTP 出站、ws 自定义头/max_early_data、httpupgrade/h2/http）、坏 REALITY 公钥退化普通 TLS、坏 WireGuard 密钥跳过，新增 `parseSingBoxConfig(report)` 与 `validateSingBoxConfig()` 返回跳过原因与结构错误；`buildConfig` 深拷贝节点后归一 wireguard 旧字段（`peer-public-key`→`public-key`、`address`→`ip`）并应用 Mux。分享链接往返补齐 hy2 `up/down/hop-interval/fp`、tuic `udp_over_stream` 与 trojan/vmess 传输层。渲染层在设置页高级区新增「订阅请求头」「多路复用 (Mux)」弹层，在订阅编辑弹层新增单订阅 UA/请求头，`header-utils.ts` 共用文本解析并补齐中英文词条。
- **DNS 查询日志与界面细节（v0.6.1）**：`dnslog.ts` 改为优先调用 mihomo 控制器 `GET /dns/query?name=...&type=A`（Bearer secret，A 成功但无记录时再查 AAAA，控制器超时 1500ms）；120ms 内内核未响应即并发直连配置中的 DoH JSON API 兜底（`dns.alidns.com` / `dns.google` 的 `/dns-query` 自动映射到 `/resolve`，`doh.pub` 保留），内核成功时不会额外发 DoH 请求；最后保留旧 UDP / 系统 DNS 兜底。`streams.ts` 在 start/stop 注入 / 清理控制器端口与密钥，`index.ts` 7 处 DNS 配置统一合并 `nameserver + fallback`。preload 将 `{enabled, entries}` 归一为数组，`LogsView.vue` 每 2 秒轮询（仅 DNS 标签且页面可见）、支持手动查询 / 搜索 / 清空 / 一键开启，错误前缀清洗为纯中文；`DataView.vue` 增加直达入口。`store.ts` 默认 `dnsLog=true`，schema 升至 7（`v6ToV7` 一次性置 true，之后尊重用户关闭）。`build/icon.png`（1024 RGBA）、`build/icon.icns` 与侧栏 `logo.png`（256 RGBA）四角 alpha=0；`icon-gate.test.cjs` 增加透明度门禁。`style.css` 内容区 1440px 居中、双列栅格 `align-items:start`，暗色 `:root` 补 `--fg` / `--fg-2`；`HomeView.vue` 快捷工具在宽屏收为紧凑胶囊。
- **平台差距（v0.6.1 审计）**：尚未购买 Developer ID 签名/公证，TUN 仍走管理员授权助手而非 Network Extension 或持久化特权 helper，仍缺 kill switch；v0.6.1 改进 DNS 查询日志、透明图标与宽屏暗色可读性，v0.6.0 补齐协议与订阅生态（sing-box 字段补全/校验、订阅自定义 UA/请求头、Mux），v0.5.0 已补齐性能专项（懒加载、启动关键路径、宽屏信息密度与实测基准），v0.4.2 已补齐事件驱动场景监听与 72 小时长稳/切网混沌验证，v0.4.1 已补齐 DNS 进阶配置 UI、统一校验与 mihomo 预检/透传往返，v0.4.0 已补齐备份口令加密与 rule-provider 下载校验/失败保留旧缓存/自动退避，v0.3.1 已补齐脚本 Worker 隔离与网络 API、加密 DNS 默认预设、DNS/IPv6 泄漏体检，v0.3.0 已完成更新代理回退/签名校验；完整能力与已知边界见 [FEATURE-MATRIX.md](FEATURE-MATRIX.md)；
- 规则类型 `USER-AGENT` / `URL-REGEX` / `PROTOCOL` 与内容类型拒绝策略依赖 MITM 等效实现；
- 发布包为 universal，但仓库默认产物是 ad-hoc 签名；对外分发需自备 Developer ID 证书并配置公证凭据；
- 当前截图文档基于隔离测试实例生成，新增界面截图时请继续保持假数据与脱敏。

相关文档：[README](../README.md) · [用户指南](USER-GUIDE.md)