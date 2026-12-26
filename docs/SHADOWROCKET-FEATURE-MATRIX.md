# 小火箭功能矩阵（桌面等价物 SSOT）

> 判定口径：只认**实测证据**。「实测」= 门禁/脚本输出 + 运行态观察；无证据的一律标 ⬜ 并给出批次。
> 对齐原则：交互神似、行为等价，**不复制对方代码与素材**；内核用开源 mihomo（默认）/ sing-box 1.14.10（v0.9.0 起可选第二内核），GUI 自写。

## 一、能力矩阵总表

| # | 小火箭功能 | 桌面等价实现 | 状态 | 实证证据 |
|---|-----------|--------------|------|---------|
| 1 | 订阅管理（URL/粘贴/自动更新/删除） | `SubsView` + `sub:*` 6 IPC | ✅ | 2 订阅 300 节点实测；更新后自动刷新 |
| 2 | 节点列表 + 延迟测试 | `NodesView` + `proxy:delay` | ✅ | 300 节点全量测速 76s，自动排序 |
| 3 | 策略组（select/url-test/fallback） | `GroupsView` + `groups:*` 6 IPC | ✅ | 自动最优分组实测 |
| 4 | 代理模式：规则/全局/直连 | `mode:set` | ✅ | `PATCH /configs` 实测生效 |
| 5 | 系统代理开关 | `sysproxy:set/get` | ✅ | 实测开关；原值已备份可还原 |
| 6 | TUN 模式 | `tun:set` + `core.ts` root 提权 wrapper | ✅ | v0.9.1 真机管理员授权实测：wrapper uid=0、root mihomo、`utun4 198.18.0.1/30` UP、系统 curl 200；关闭后 0 残留。证据见 （旧版本文档已清理） |
| 7 | 分流规则编辑（自定义/全部） | `RulesView` + `rules:*` + 规则类型下拉（20 种） | ✅ | 自定义规则增删实测；§7.2 新增 DOMAIN-WILDCARD/REGEX/GEOSITE/DST-PORT/SRC-PORT/AND/OR/NOT/PROCESS-NAME/IN-TYPE/IP-ASN/USER-AGENT/URL-REGEX 下拉，实测见 #34/#35 |
| 8 | 实时连接面板 + 断开 | `ConnectionsView` + `connections:*` | ✅ | 快照/单断/全断实测 |
| 9 | DNS 策略 | `DnsView` + `dns:get/set` | ✅ | 8 项 UI 实测 |
| 10 | 日志查看/清空 | `LogsView` + `logs:*` | ✅ | 实测 |
| 11 | 托盘菜单 + 开机自启 | `main/index.ts` | ✅ | 托盘刷新实测 |
| 12 | 节点分享（单条/批量） | `shareNode/shareAllNodes` + `share-protocols.ts` | ✅ | vmess/ss/trojan/vless + hysteria2/tuic/anytls/snell/ssr/socks5/http 全协议可逆；`share-uri` 18 + `share-protocols` 19 断言绿（行 19） |
| 13 | 配置导入（文件） | `config:pickFile/import` | ✅ | 实测 |
| 14 | 规则导入导出 | `rules-io.ts` + `rules:export/import` | ✅ | 真实文件往返：导出 4 条→清空→导入 `added:4`→落库 4 条；list/yaml 双格式；11 项单测绿 |
| 15 | 活动记录（连接/流量历史） | `activity.ts` + `activity:get/clear` + `ActivityView` | ✅ | 实测 activity.jsonl 14 条访问 / 2 条流量；UI 显示 `mtalk.google.com 09:48:08 · 🇺🇸 美国 \| USA-1 → PROXY · 1.9 KB`；清空后 0 条（活跃连接被重新记录） |
| 16 | 场景模式（规则集预设） | `Scene` 模型 + `scene:apply` | ✅ | 内置日常/全网代理/开发者三场景；UI 实测点击后内核真实规则变为 github/npmjs →PROXY；PID 不变 |
| 17 | 脚本 / 模块 → **规则集管理（rule-providers）** | `RuleProvider` + `ruleProviders:*` + `RulesView` | ✅ | 实测：本地 HTTP 规则集 → 添加 → `/providers/rules` `ruleCount:3`、`updatedAt` 正常、`ruleset/testset.yaml` 落盘 → curl 命中日志 `match RuleSet(testset) using PROXY[🇺🇸 美国 \| USA-1]` hitCount=2 → 删除后内核 RuleSet 归 0。**mihomo 无 script-provider**（二进制关键字实证），JS 脚本依赖 MITM → 不做假功能 |
| 18 | 配置文件 Profiles（.conf 导入/新建/使用/编辑纯文本/预览/扩展包含/重命名/导出/远程更新） | `profiles.ts` + 12 个 `profiles:*` IPC + `ConfigView.vue` | ✅ | 第 27 轮：11 断言；全量 423；CDP 创建/包含链/循环拒绝/扩展/重命名/应用远程配置/配置菜单实测 |
| 19 | 分享链接扩展协议 | `share-protocols.ts` | ✅ | hysteria2/tuic/anytls/snell/ssr/socks5/http 全支持，往返可逆 19/19 |
| 20 | **更新订阅不弹管理员授权** | 热重载 + 提权守卫 | ✅ | 内核 PID 全程不变，日志 0 次 `[auth]`，更新 2.4s 秒回；节点 290→**376** 动态生效 |
| 21 | 窗口控件避让 | CSS `nav-left: 74px` | ✅ | 首页/节点/配置三页面 `overlap=[]`；红绿灯区探测点只命中 navbar 背景；返回按钮中心命中 `inside:true` |
| 22 | 导入即落库 + 热重载生效 | `rules:import` 内 saveSettings + applyConfigHot | ✅ | 实测 `PERSISTED` 4 条、PID 58314 不变；门禁断言不走重启路径 |
| 23 | 场景规则优先于用户规则 | `buildConfig` 规则优先级 用户手写 > 规则集 > 场景分流；MATCH 一律兜底 | ✅ | 场景规则保存且用户规则不丢失；MATCH 摘出到规则链末尾（防吃掉规则集） |
| 24 | 规则集拉取不走代理 | rule-provider 注入 `proxy: DIRECT` | ✅ | 踩坑实证：不加则内核日志 `dial PROXY (match Match/) mihomo --> 127.0.0.1:8899` → EOF；加后 ruleCount 0→3 |
| 25 | URL Scheme（shadowrocket://） | `url-scheme.ts` + 单例锁转发 | ✅ | 真机实测：第二实例带 `shadowrocket://add/ss://…` 启动 → 单例锁转给第一实例 → 节点入库「梦哥测试节点」出现在 PROXY 组；订阅 URL 形式同样入库（假地址 404 属预期） |
| 26 | 状态通知 | `notify.ts` + `notify:test` | ✅ | 设置页开关 + 测试按钮；模式切换/系统代理/内核异常退出三处接线；`notifyTest()` 返回 true |
| 27 | 主题切换 | `theme` 设置 + `data-theme` CSS | ✅ | 实测：system → dark 时 `--bg` #F5F5F5→#1C1C1E，落库 theme:"dark"；切浅色回 #F5F5F5；恢复 system |
| 28 | 打包后 URL scheme 注册 | `electron-builder.yml` mac.protocols | ✅ | DMG Info.plist `CFBundleURLTypes → CFBundleURLSchemes → shadowrocket` 实测；门禁断言 builder 配置 |
| 29 | HTTPS 解密（MITM） | `mitm.ts` + `MitmView` | ✅ | `curl --proxy 127.0.0.1:7898 --cacert ca.pem https://example.com/` → 200/577B 明文；mitm:records 有完整头；`mitm:installCA` 写系统钥匙串未实测 |
| 30 | URL / 头部 / 正文重写 + 本地映射 | `rewrite.ts` + `RewriteView` | ✅ | 302 跳转 / `X-Test-Mitm` 回显 / 正文改 `BODY_REWRITTEN_OK` / `LOCAL_MAPPED_CONTENT_123` 均实测；15 断言 |
| 31 | Hosts 自定义解析 | `hosts.ts` + `HostsView` | ✅ | `example.com = 127.0.0.1`、`*.testhosts.com = 10.0.0.1` 生效，config.yaml 写入 `hosts:`；8 断言 |
| 32 | JS 脚本引擎 | `script.ts` + `ScriptsView` + `mitm.ts` + cron/event 运行时 | ✅ | http-request / http-response 实测生效；第 21 轮补齐 cron（到点写 persistentStore 实测 `CRON_FIRED`）、event（`core-ready`/`scripts:emitEvent` 实测 `$event/$payload`）、rule（MITM curl 返回 200 `RULE_SCRIPT_OK` + `x-by: rule-script`）、dns（MITM curl 403 `REJECT BY DNS SCRIPT`）；`tests/script.test.cjs` 20 断言；全量门禁 373 断言绿 |
| 33 | 模块 Module | `module.ts` + `rewrite.ts` + `script.ts` + `mitm.ts` + `ModulesView` + `modules:*` 5 IPC | ✅ | 33 断言（`tests/module.test.cjs`）。真机逐个段落实测（模块 `#!name=R18全段落模块` + MITM 7898 代理）：`[Rule]` config.yaml index 0；`[MITM] hostname` → effectiveHostnames 含 httpbin.org；`[URL Rewrite]` `/anything/mod-url-rewrite` → `302 Location: https://example.com/mod-url-target`；`[Header Rewrite]` 请求头 `/headers` 回显 `X-Mod-Header: hello-module` + `X-Arg: default-arg`（改模块参数后变 `override-arg`）、响应头回显 `x-mod-resp: yes-module`；`[Body Rewrite]` `/get` 正文 `httpbin`→`MODBODY`（无残留 httpbin）；`[Map Local]` `/mod-local` → 本地文件 `{"from":"module-map-local","ok":true}` 且 `content-type: application/json`；`[Script]` `/mod-script` → 脚本返回 `{"from":"module-script","ok":true}`；`[Host]` config.yaml `hosts: modhost.example.com: 127.0.0.1`，加 DIRECT 规则后 `curl --proxy 7897 http://modhost.example.com:18090/foo` → 本机 18090 服务返回 `LOCAL-HOST-OK`（mihomo hitCount=1）；证书模块 `ca-p12/ca-passphrase` → `mitm:status caSource=module, caPath=.../module-ca.pem`，`curl --cacert module-ca.pem https://httpbin.org/get` → 200（用旧自签 CA 验证失败 exit 60），移除后回退 `caSource=self`；`#!arguments` 默认/覆盖/未定义行丢弃均生效；批量启用/禁用/删除/上下移 UI 实测写入 settings；`modules:download` 本地 HTTP 实测返回 `{ok:true,name:"远程下载测试模块"}` |

| 34 | 规则类型补齐（§7.2） | `ruletypes.ts` + `RulesView` + 保存前预校验 | ✅ | 40 断言（`tests/ruletypes.test.cjs`）：20 类型下拉；实机保存 14 条混合规则 → config.yaml 仅写入 6 条原生规则（DOMAIN-WILDCARD/DOMAIN-REGEX/DST-PORT/AND/IP-CIDR/IP-ASN），USER-AGENT/URL-REGEX/7 种 MITM 拒绝策略全部不进内核；mihomo `/rules` 加载成功且 hitCount：DomainWildcard=1 / DomainRegex=1 / DstPort=1 / AND=1；非法规则（FOO-BAR / PROTOCOL 单用 / IP-CIDR,not-a-cidr）保存即报错、customRules 保持 [] |
| 35 | MITM 层等效拒绝（§7.2） | `mitm.ts` 接入 `evaluateMitmRequestRules/ResponseRules` | ✅ | 实机 `curl -x 127.0.0.1:7898`：UA `MitmUA*` 命中 403+record（OtherAgent 透传 httpbin 200）；URL-REGEX `/blocked` 403；REJECT-DICT 200 `{}`；REJECT-ARRAY 200 `[]`；REJECT-200 200 空体；REJECT-NO-DROP 403；`https://httpbin.org/image/png` → 200 `image/gif` 34B `GIF89a`；`video/mp4` → 200 `video/mp4` 24B ftyp；同域 `/get` 正常 200 JSON；UI 添加 `USER-AGENT,UiTestUA*,REJECT` → MITM 标签显示、对应 UA 实测 403、config.yaml 不出现该串 |
| 36 | 保存前 mihomo -t 文本预校验 + ASN 数据库 | `core.ts parseConfigTestOutput/validateConfigText` + `resources/geo/ASN.mmdb` | ✅ | `parseConfigTestOutput` 以输出文本判别（`test is successful` vs `test failed`，exit 0 也能抓错，4 断言）；实机非法 `IP-CIDR,not-a-cidr` 被 `rules[1] ... payloadRule error` 拦截并 toast；内置 ASN.mmdb（SHA256 e8cede…）后真机 `IP-ASN,56040,DIRECT` mihomo -t 通过并出现在 `/rules`（IPASN 56040） |
| 37 | 扫码导入（节点/订阅二维码图片） | `SubsView` + `qr:pickImage` + `jsQR` | ✅ | `tests/qr-scan.test.cjs` 5 断言：jsQR 真解码 `ss://` 与 `https://` 矩阵、main IPC 类型/大小校验、preload/env 类型、SubsView 解码+分类+确认导入接线。CDP 真机：选二维码 PNG（`ss://YWVz...@127.0.0.1:8388#QR%20TEST`）→ 预览「扫码结果 · 节点链接」→ 确认导入 toast「扫码导入成功，共 468 个节点」，`我的订阅（5）`、`/proxies` 新增 `QR TEST`；测试后删除临时订阅恢复 3 个原订阅 |
| 38 | 订阅节点筛选 / 批量整理 / 代理链赋值（手册 §订阅节点筛选） | `subscription.ts applySubFilter` + `sub:setFilter` + `SubsView` 过滤弹窗 | ✅ | 13 断言（`tests/sub-filter.test.cjs`）：手册 4 种正则示例（含/或/排除/零宽断言）、非法正则报错、`$server.title` 改名/替换/前缀、`host` 判断补标题、`return false` 过滤、`reserved/mux/chain` 映射 mihomo 字段、`rebuildAll` 配置只含过滤节点、`proxyMeta` 改名、IPC/preload/env/UI 接线。CDP 真机：临时订阅 4 节点 → 过滤弹窗填 `/(?=.*(F-))^(?=.*(香港|日本)).*$/` → toast「筛选已保存，保留 2 个节点」，订阅行显示「2 个节点 · 筛选：…」，`/proxies` 只剩 `F-香港 01`/`F-日本 01`；脚本 `$server.title='S-' + $server.title` 实测 `/proxies` 变 `S-F-香港 01`/`S-F-美国 01`；非法正则 `/[bad/` 被拒且不落库；清空筛选与删除临时订阅后恢复原 3 个订阅、466 节点 |
| 39 | 简单模式 / 隐藏分组 / 禁用 STUN / 前置代理 / 节点代理通过 / DNS 日志 | `subscription.ts buildConfig` + `dnslog.ts` + 设置/路由/分组/节点/数据页 | ✅ | 新 `tests/parity-batch.test.cjs` 6 断言（含配置生成精确断言、DNS 解析与失败回退、main/preload/env/UI 接线）；全量门禁 403 断言全绿。真机 CDP：临时订阅后 `simpleMode=true` → `/proxies` PROXY `URLTest` 且无 AUTO，`config.yaml` 出现 4 条 `DST-PORT,...,REJECT`；`setNodeChain(B-N-A→B-N-B)` 返回 ok 且 config 写入 `dialer-proxy: B-N-B`，自链/不存在节点被拒；前置代理 `127.0.0.1:1080` 生成 `⛓ 前置代理` 且所有节点 `dialer-proxy: ⛓ 前置代理`，内核 `running:true`；DNS 日志开启后代理访问 `https://example.com`，`dnslog:get` 返回 `{domain:'example.com',result:'104.20.23.154',ms:112,server:'system（备用）'}`；测后恢复备份（3 订阅/原设置），7897/7898/9090 释放、10808 仍 xray、系统代理未变 |
| 40 | 配置编译并应用 / 配置预览（配置页面） | `config:compile` + `config:preview` + `ConfigView` | ✅ | `tests/parity-batch.test.cjs` 接线断言覆盖；全量门禁 `SUITES_FAILED=0 ASSERT_TOTAL=403`；CDP 真机：`previewConfig` 返回 `{ok:true,lines:4884,hasProxies:true,hasRules:true}`，`compileConfig` 返回 `{ok:true,proxyCount:466,running:true,lastError:""}`；ConfigView 新增「预览配置」「编译配置」按钮与只读预览弹层/复制 |

| 41 | 第二内核 sing-box（v1.1.0 全功能版） | `kernel.ts` + `buildSingboxConfig` + `settings.kernel` + 设置页「代理内核」 | ✅ | 官方 v1.14.10 双架构二进制与 GPL 许可入库；v1.1.0 起补齐 root TUN（auto_route + strict_route + mixed 栈 + cache_file/fake-ip）、GEOIP/GEOSITE/RULE-SET/AND-OR-NOT 逻辑规则、wireguard/tuic/anytls/hysteria2 等协议（（旧版本文档已清理） 真机复测）；`tests/v090-singbox-kernel.test.cjs` 36 断言 + 应用级 10 项验证。仍有 `singboxReport` 逐项列出未映射项（ssr/snell/部分传输层），默认仍 mihomo。**v1.7.0 复核回填** |

## 二、能力边界与等效路径（以实测为准，2026-12-16 更新）

| 项 | 结论 | 说明 / 等效路径 |
|---|------|----------------|
| HTTPS 解密（MITM） | ✅ 已实现，installCA 未实测 | `mitm.ts` + node-forge 自签 CA/叶证书；系统钥匙串信任需弹窗让用户输入密码 |
| 扫码导入 | ✅ 已实现（第 22 轮） | `SubsView`「从二维码图片扫码导入」→ `qr:pickImage` 选图读为 dataURL → Canvas + `jsQR` 解码 → 自动识别节点 URI / http(s) 订阅链接 → 确认后走 `addSub` 导入；`tests/qr-scan.test.cjs` 5 断言（含 jsQR 真矩阵解码 ss/https 链接）；CDP 真机用二维码 PNG 扫码，预览 `ss://...#QR%20TEST` 并确认导入，toast「扫码导入成功，共 468 个节点」，`/proxies` 出现 `QR TEST`。 |
| PAC 模式 | 场景等效 | mihomo 无 PAC；场景 = 规则集预设 |
| Surge Module | ✅ 全段落已接线并真机实测（第 18 轮） | `module.ts` 解析 + `rewrite.ts` 文本行转结构体 + `script.ts` + `index.ts` 合并注入：`[MITM]/[Rule]/[URL Rewrite]/[Header Rewrite]/[Body Rewrite]/[Map Local]/[Script]/[Host]/ca-p12/#!arguments` 均生效；%APPEND% 语义按 Shadowrocket。**桌面端等效决策（P1-2）**：模块规则在 `writeConfig` 合并进配置后始终生效（不等同 iOS 的按当前配置启用/停用切换），模块启用开关由 `ModulesView` 控制。 |
| script-provider / JS 脚本 | 无原生 → MITM 侧脚本引擎 | mihomo 二进制无 script-provider；http-request/http-response 已实现，第 21 轮补齐 rule/dns/cron/event（真机实测见 #32） |
| USER-AGENT / URL-REGEX 规则 | ✅ MITM 等效（仅 REJECT 目标） | 不进 config.yaml；保存后转 MitmRule，MITM 请求阶段按 UA 通配 / URL 正则合成 403，实测生效；非 REJECT 目标保存时报错 |
| PROTOCOL 规则 | ⚠️ 不支持单用 | 仅允许嵌套在 AND/OR/NOT 子规则里由 mihomo 原生执行 |
| REJECT-IMG/VIDEO/TINYGIF/DICT/ARRAY/200/NO-DROP | ✅ MITM 等效 | IMG/TINYGIF 按 `image/*`、VIDEO 按 `video/*` 在响应阶段替换为 1px GIF / 空白 MP4；DICT/ARRAY/200/NO-DROP 在请求阶段直接合成 `{}`/`[]`/空 200/403；只接受域名类匹配，其他匹配类型保存报错 |
| IP-ASN 规则 | ✅ 可用 | 内置 `resources/geo/ASN.mmdb`（9.07MB，SHA256 e8cede59…），启动 `ensureGeoData()` 部署到 userData；mihomo -t 与运行态 `/rules` 均确认 IPASN 加载成功 |
| iCloud 同步 | 后置 | 桌面端非必需，需 iCloud 容器授权 |

## 三、门禁（防回归，真实退出码）

| 门禁 | 断言数 | exit |
|------|-------|------|
| `tests/subscription.test.cjs` | 15 | 0 |
| `tests/source-invariants.test.cjs` | 59 | 0 |
| `tests/syntax-gate.test.cjs` | 70 | 0 |
| `tests/share-uri.test.cjs` | 18 | 0 |
| `tests/icon-gate.test.cjs` | — | 0 |
| `tests/share-protocols.test.cjs` | 19 | 0 |
| `tests/rules-io.test.cjs` | 11 | 0 |
| `tests/activity.test.cjs` | 18 | 0 |
| `tests/scheme-notify.test.cjs` | 17 | 0 |
| `tests/mitm.test.cjs` | 9 | 0 |
| `tests/rewrite.test.cjs` | 15 | 0 |
| `tests/hosts.test.cjs` | 8 | 0 |
| `tests/script.test.cjs` | 13 | 0 |
| `tests/module.test.cjs` | 20 | 0 |
| `tests/ruletypes.test.cjs` | 40 | 0 |
| **合计（`tests/run-all.sh` 统一入口，真实退出码）** | **332** | **0** |

## 四、第 16 轮：§7.1 module 收尾

- `module.ts`：`ParsedModule` 新增 `mitmAppend`；`mergeModules(mods, baseHostnames)` 支持基于配置原有主机名做 `%APPEND%` 追加 / 不带则覆盖；新增 `effectiveMitmHostnames()`。
- `index.ts`：新增 `applyEffectiveMitmHostnames()`，在 `modules:set`、`mitm:start`、`mitm:setHostnames`、`settings:set(mitm)`、`rebuildAndRestart`、启动恢复 MITM 前调用；`mitm:status` 增加 `effectiveHostnames`；`modules:merged` 返回合并后的生效主机名。
- 测试：新增 `tests/module.test.cjs` 20 条并登记进 `tests/run-all.sh`（270 → 290）。
- 实机证据（运行中 Electron，CDP 调 IPC + curl + config.yaml）：
  - 模块规则：`config.yaml` 中 `DOMAIN,module-test.com,REJECT` 位于 index 0，用户规则 `DOMAIN,user-order-test.com,DIRECT` 位于 index 1；mihomo `/rules` 同样是 index 0/1。
  - `curl --proxy http://127.0.0.1:7897 http://module-test.com/` → 502；`/rules` 该规则 `hitCount=1`。
  - 删模块后 `config.yaml` 与 `/rules` 中规则消失；同一 curl → 301（走 MATCH,PROXY）。
  - 模块 `hostname = %APPEND% module-mitm-test.com` 保存后 `mitmStatus.effectiveHostnames` 含该域名；`curl --proxy 127.0.0.1:7898 https://module-mitm-test.com/` 产生 MITM record（host 命中、status 502）；删模块后 `effectiveHostnames` 回退、同一 curl 不再产生 record（SSL_ERROR_SYSCALL，纯隧道）。
  - 模块页 UI 冒烟：进入「模块」页显示「模块 (1) / UI模块 / 合并结果 MITM 主机名 (4) / 规则 (1)」。

## 四、第 15 轮已修问题（构建阻断 + 运行态）

| 问题 | 修法 | 实证 |
|---|---|---|
| `ModulesView.vue` 语法错导致 `npm run build` exit=1 | 补分号；syntax-gate 新增 `<script setup>` 编译断言 | build exit=0；负向注入 exit=1 |
| SettingsView 三个函数写在 script 外被丢弃 | 移入 `<script setup>`；新增游离代码断言 | 模板绑定检查 0 残留 |
| NodesView 模板绑定未定义的 `sort` | 删除重复排序控件，统一 `S.sortMode` | 模板 `_ctx.` 检查 0 残留 |
| 模板内联 `navigator.clipboard` 编译成 `_ctx.navigator` | 提取 `copyShare()` | 同上 |
| TCP/UDP 行显示假数据 mixedPort | 换成真实的 TCP 并发 / IPv6 开关并写入 config | buildConfig 消费 + DEFAULTS |
| MITM 开关绿但未运行 | UI 绑 `running`，失败回滚 `enable` | 巡检截图 |
| 订阅名显示整条 URL | 取 hostname 展示 | 首页截图 `blog.example.net` |
| 关于页 mihomo 版本空白 | `coreState.version` ← `/version` | 设置页 `mihomo v1.19.35` |
| 无应用图标 | 原创火箭图标生成 `build/icon.icns` | dmg 内 Info.plist / Resources |

## 五、前几轮已修问题

| 问题 | 根因 | 修法 | 实证 |
|------|------|------|------|
| 设置页「配置文件」点击报错 | Vue 模板把 `window.api` 编译成 `_ctx.window.api` | 提取 `openConfigDir()/resetAll()` 到 script | 模板区 `window.` 残留=0，门禁固化 |
| 53 处可点击 div 键盘不可达 | 非 button 无焦点语义 | `role=button + tabindex=0 + v-kb` 指令 | 配置页可聚焦元素 0→11 |
| button 嵌套 button 导致顶部跑位 | HTML 内容模型禁止 | 全部回退 `div role=button`，全局 `v-kb` 指令 | 配置页像素差 **0px**；`.row` 宽 288→**398**（=430−32） |
| 采集后 activity.jsonl 不生成 | `streams.ts` 的 import 替换锚点不匹配（`import { send } from './bridge'` 已不存在）→ `ReferenceError: getActivityStore is not defined` 被 catch 吞掉 | 按行插入 import + 门禁断言「必须真正 import」+ 禁裸 catch | 修复后 activity.jsonl 11 条真实记录 |
| 规则集拉取 EOF（ruleCount 0） | mihomo 拉 rule-provider 时同样走规则匹配，`127.0.0.1:8899` 被 `MATCH,PROXY` 丢进代理节点 | 注入 `proxy: DIRECT` | 内核日志 `match RuleSet(testset) using PROXY` hitCount=2；ruleCount 3 |
| 场景 MATCH 吃掉规则集 | 场景规则里的 `MATCH,PROXY` 落在 custom 前部 | `isMatchRule` 摘出，最终 `sceneMatch \|\| explicitMatch \|\| 'MATCH,PROXY'` 放末尾 | 门禁断言 3 条 |
| RulesView 模板 v-else 后跟 v-else-if | Vue 编译报 Element is missing end tag | 完整重写模板，用 v-if / v-else-if / v-else 相邻 | `electron-vite build` exit 0 |
| Icon share 在 svg 外 | 历史遗留：`<template name=share>` 写在 `</svg>` 之后 | 移回 svg 内 + 加 bell 图标 | 门禁断言 share 下标 < `</svg>`；模板编译 OK |
| 门禁括号配平误报 round=2 | syntax-gate 扫描器不把 `=>` 后 `/` 识别为正则 | 把 scheme 正则提为 `SCHEME_RE` 常量（不改门禁标准） | syntax-gate PASS=50 |

## 五、第 17 轮：§7.2 ruletypes 规则类型补齐

- 新增 `src/main/ruletypes.ts`（纯函数，无 Electron 依赖）：`parseRuleLine`（括号感知切分，支持 AND/OR/NOT 内嵌逗号）、`analyzeRule`（native / mitm / invalid 三分）、`splitRulesForMihomo`、`collectMitmRules`、域名/UA/URL 匹配、`evaluateMitmRequestRules` / `evaluateMitmResponseRules`、`rejectResponseFor`。
- `src/main/subscription.ts`：`buildConfig` 的用户规则、模块规则、订阅规则统一经 `splitRulesForMihomo(...).native` 过滤，mihomo 不支持的类型不再写入 config.yaml。
- `src/main/core.ts`：新增 `parseConfigTestOutput`（只认输出文本 `test is successful` / `test failed`，exit 0 也能抓错）、`validateConfigText`、`ensureGeoData`、`geoBundledDir`；`validateConfig()` 改为走 `runMihomoTest`。
- `src/main/index.ts`：`writeConfig` 内 `syncMitmRules()` 把非原生规则同步给 MITM 层；新增 `prevalidateSettings()`，在 `rules:setCustom`、`rules:import`、`modules:set` 保存前做结构校验 + mihomo -t 预校验，失败抛错不落库；`mitm:status` 暴露 `mitmRules`；启动调用 `ensureGeoData()`。
- `src/main/mitm.ts`：新增 `setMitmRules/getMitmRules`；`handleRequest` 请求阶段先判 UA/URL-REGEX/请求阶段拒绝策略；`relay` 响应阶段按 Content-Type 判 REJECT-IMG/VIDEO/TINYGIF。
- `src/renderer/src/views/RulesView.vue`：新增类型下拉（20 项，含交互式提示与预览）、策略下拉（10 项）、MITM 标签；添加/删除改为保存失败回滚（prevalidate 报错以 toast 展示）。
- `electron-builder.yml`：`extraResources` 增加 `resources/geo → geo`；内置 `ASN.mmdb`（9.07MB，SHA256 e8cede591d160c88646a255db7f25da9088bbc9fcf8a3301425e375da07f462b）、`country.mmdb`、`geosite.dat`。
- 门禁：`tests/ruletypes.test.cjs` 40 断言（含真二进制 mihomo -t：原生类型全通过、IP-ASN+ASN.mmdb 通过、直接写 USER-AGENT 失败且被文本解析抓出原因）；`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=332`；`npx electron-vite build` exit 0。
- 实机证据（Electron CDP + curl + config.yaml + mihomo API）：
  - 非法保存：`USER-AGENT,foo,DIRECT` / `FOO-BAR,x,REJECT` / `PROTOCOL,UDP,REJECT` / `DOMAIN-REGEX,[bad,REJECT` 被结构校验拒绝；`IP-CIDR,not-a-cidr,DIRECT` 被真机 mihomo -t 输出 `rules[1] [IP-CIDR,not-a-cidr,DIRECT] error: payloadRule error` 拦截；五次保存后 `customRules` 仍为 `[]`，内核存活。
  - 保存 14 条混合规则：`config.yaml` 仅 6 条原生规则（DOMAIN-WILDCARD / DOMAIN-REGEX / DST-PORT / AND / IP-CIDR / IP-ASN），`USER-AGENT`/`URL-REGEX`/`REJECT-IMG|VIDEO|DICT|ARRAY|200|NO-DROP` 均未写入；mihomo `/rules` 对应加载 `DomainWildcard / DomainRegex / DstPort / AND / IPCIDR / IPASN`，访问后 hitCount 分别为 1 / 1 / 1 / 1。
  - MITM 7898 实测：UA 命中 403（其他 UA 访问 https httpbin /get 200 透传）；URL-REGEX `/blocked/x` 403；REJECT-DICT `200 {}`；REJECT-ARRAY `200 []`；REJECT-200 `200` 空体；REJECT-NO-DROP 403；`https://httpbin.org/image/png` → `200 image/gif` 34B `GIF89a`；`http://httpbin.org/response-headers?Content-Type=video/mp4` → `200 video/mp4` 24B `ftypmp42`；同域 `/get` 200 JSON。mitm:records 逐条可查（含 `REJECT BY MITM RULE (...)`）。
  - UI：配置→分流规则页 `select[aria-label="规则类型"]` 20 项、命中策略 10 项、8 条规则显示 MITM 标签；先选 USER-AGENT + PROXY 点添加 → toast 明确拦截；改 REJECT 添加 `USER-AGENT,UiTestUA*,REJECT` → toast「规则已保存并生效」，列表带 MITM 标签，`mitmRules` 9 条，`curl -A UiTestUA-1` 实测 403，config.yaml 中该串出现 0 次。
  - 模块非法规则 `FOO-BAR,x,REJECT` 保存 → 抛「模块规则校验失败…」，模块列表未变。
  - 清理：测试后已将 `customRules=[]`、`modules=[]`、`hosts=[]`、`scripts=[]`、`mitm.hostnames=[]`、`mitm:clear`，`applySettings` 后内核 running=true、mitmRules=[]。

## 六、第 18 轮：模块 6 段落接线 + 挑刺留言 #001–#009 闭环

- `rewrite.ts`：新增 `tokenizeQuoted` / `contentTypeForFile` / `parseSurgeUrlRewriteLine` / `parseSurgeHeaderRewriteLine` / `parseSurgeBodyRewriteLine` / `parseSurgeMapLocalLine` / `parseModuleRewrites`；`Map Local` 的 `file` 类型改为真实 `fs.readFileSync` 并按扩展名推断 Content-Type（缺失返回 null）。
- `module.ts`：`#!arguments` 解析与 `{{{key}}}` 替换（未解析占位符行视为未启用并丢弃）；`parseModule(content, args)` 支持用户覆盖参数；`[MITM]` 解析 `ca-p12` / `ca-passphrase`；新增 `moduleHosts` / `moduleScriptEntries` / `moduleCAConfig`。
- `script.ts`：`ScriptDef.scriptPath`；移除未使用的 `runRuleScript`；`mitm.ts` 改用 `runHttpRequestScript` / `runHttpResponseScript`（死亡导出清理）。
- `mitm.ts`：新增 `p12ToPem` / `caState` / `setModuleCAFromP12` / `clearModuleCA`；`ensureCA` 优先返回模块 CA（`mitm/module-ca.pem`），换 CA 时清空叶证书缓存。
- `subscription.ts`：`buildConfig` 的 hosts 合并模块 `[Host]`（模块在前、用户手写 hosts 优先覆盖同名）；`index.ts`：`writeConfig` 统一注入 `buildEffectiveRewrites` / `buildEffectiveScripts` / `syncModuleCA`；`modules:set` 预下载远程脚本到 `module-script-cache.json`；新增 `modules:download`；`modules:merged` 返回 `mitmEnable/mitmEnabled/counts`；`scripts:set`、`rewrite:set` 改为经 effective builder 合并，避免冲掉模块配置。
- `ModulesView.vue`：编辑模式多选 + 批量启用/禁用/删除 + 上下移排序（保存时 order 重排）；远程下载按钮；参数编辑区；合并结果 MITM 解密黄色提示；修复把 Vue 响应式 Proxy 直接传 IPC 导致 `An object could not be cloned` 的真实 bug（改为 JSON 深拷贝提交）。
- 门禁：`source-invariants` 新增「export function 必须被其它模块/测试引用」死代码断言（并清理 7 个真实死导出）；`subscription/module/ruletypes` 测试改为递归复制相对 import；`module.test.cjs` 33 断言（含 P0-3 三条行为级断言 + 4 条模块真机源码契约）；`ruletypes.test.cjs` 42 断言（含 `resolveMitmRules` 行为级断言）；`rewrite.test.cjs` 19 断言；`bash tests/run-all.sh` → **SUITES_FAILED=0 ASSERT_TOTAL=352**；`electron-vite build` exit 0。

## 七、第 19 轮：交互 P0-1 / P0-2 / P0-4 + 新 LOGO

- 节点右键 7 项与订阅右键 4 项全部真机 CDP 点击验证（见 （旧版本文档已清理））；二维码本地 SVG 生成，不依赖外部服务。
- 编辑模式：多选复制/删除二选一/折叠分类持久化；分类写 `settings.folders`，重载后保留，删除分类节点回列表。
- 根据 Ping 排序：`settings.sortByPing/sortMode` 持久化；`delayRank` 读 `/proxies` history 兜底，重载后 50 个可见节点与 history 延迟比对 0 违例。
- LOGO：`build/icon.png`/`icon.icns` 换成 Shadowrocket 风格蓝底白色火箭，DMG 内 icon.icns SHA256 与 build 一致。
- 交互 P0-3（32 色 token/主题分享 round-trip）尚未开始。

## 八、第 20 轮：交互 P0-3（32 色 token 主题）

- `theme.ts`：32 token（light/dark 默认 + CSS 变量映射）、配色网址 `colors=` JSON round-trip、shadowrocket scheme 片段/裸 JSON 兼容。
- 设置 > 外观：32 个色块+Hex 输入、重设颜色、复制网址、粘贴网址安装；`settings.themeTokens` 落盘，重载后自定义颜色保留。
- `style.css` 规则区 0 硬编码 hex/rgba（只保留 token 默认定义行）。
- 证据：`tests/theme.test.cjs` 12 断言；全量门禁 366 断言 0 失败；CDP 真机改色/复制/重设/安装/重载保持全部通过（详见 （旧版本文档已清理））。

## 九、第 21 轮：脚本引擎补齐 cron / event / rule / dns

- cron：5 段表达式解析 + 定时器 + $persistentStore/$notify，真机到点执行实测 `{"r21_key":"CRON_FIRED"}`。
- event：启动 `core-ready` 自动触发 + `scripts:emitEvent` 测试入口，真机返回 `{ev:"ui-test",got:"CDP"}`。
- rule / dns：接入 MITM 请求阶段，真机 curl 分别返回合成 200 `RULE_SCRIPT_OK`（带 `x-by: rule-script`）与 403 `REJECT BY DNS SCRIPT`。
- 剩余：TUN 管理员授权链路自动化验证、扫码导入。


## 十、第 22 轮：扫码导入（MATRIX #37 / 边界表 §7.3）

- 主进程新增 `qr:pickImage` IPC：`dialog.showOpenDialog` 选 png/jpg/jpeg/webp/bmp/gif，限制 12MB，读取为 `data:image/...;base64` dataURL；支持可选 `filePath` 参数供自动化测试直读，渲染层正常情况下传 `undefined` 走系统选图。
- preload / `env.d.ts` 暴露 `pickQrImage(filePath?)`。
- `SubsView.vue`：添加节点链接区新增「从二维码图片扫码导入」按钮；Canvas + `jsQR` 解码；按 `NODE_URI_RE`（vmess/vless/ss/ssr/trojan/hysteria2/hy2/tuic/anytls/snell/socks5/socks）识别节点、`https?://` 识别订阅；`sr-sheet` 预览原文并提供取消/导入确认；确认后节点走 `content`、订阅走 `url` 调用 `addSub`，成功后 toast 并刷新列表与代理。
- 门禁：新增 `tests/qr-scan.test.cjs` 5 断言，已加入 `tests/run-all.sh`；全量 `SUITES_FAILED=0 ASSERT_TOTAL=370`；`electron-vite build` exit 0。
- 真机 CDP 证据：`qr:pickImage('/tmp/xhj-qr-test.png')` 返回 `{ok:true,name:"xhj-qr-test.png",len:4214,head:"data:image/png;base64,..."}`；点击扫码按钮后预览 `扫码结果 · 节点链接 / ss://YWVzLTI1Ni1nY206cGFzcw@127.0.0.1:8388#QR%20TEST`；确认后 toast「扫码导入成功，共 468 个节点」、弹层关闭、`/proxies` 出现 `QR TEST`，`subscriptions.json` 临时订阅内容与二维码文本一致；随后删除临时订阅，订阅列表与测试前备份一致（sub.example.com / blog.example.net / 本地节点）。首次测试遇到内核重启时旧端口未释放导致热重载失败（`socket hang up`），已 `coreRestart` 后复测通过；测试后内核正常。
- 仍待人工：TUN 模式 `tun:set` 走 `osascript ... with administrator privileges`，自动化环境无密码（`sudo -n true` 需密码），无法代替用户点系统授权框；链路代码已存在（`startCoreElevated` / `stopCoreElevated`），需人工授权弹窗验证。


## 十一、第 23 轮：订阅节点筛选 / 批量整理 / 代理链赋值（手册 §订阅节点筛选）

- `subscription.ts`：`Subscription.filter?: string`；新增纯函数 `applySubFilter(proxies, filter)`：
  - 普通文本 / `/pattern/flags` 按节点名称正则过滤；
  - 含 `$server` 时在 `node:vm` 上下文逐节点执行（100ms 超时），支持 `$server.title` 改名、`$server.host` 改服务器、`return false` 丢弃节点，`reserved` 保留、`mux` 转 `smux:{enable:true}`、`chain`（`订阅/节点` 取末段）写 `dialer-proxy`；
  - 非法正则/脚本抛中文错误，保存前拦截。
- `subProxies(sub)` 统一应用到 `rebuildAll`（config.yaml proxies）和 `proxyMeta`（节点完整元数据）；`index.ts` 的 `sub:nodes`、刷新/全部更新/自动更新节点数也应用筛选；`sub:setFilter` 先试跑再落库并 `applyConfigHot` 热重载。
- preload/env 增 `setSubFilter`；`SubsView.vue` 订阅菜单新增「过滤」→ 弹窗（`aria-label="订阅筛选规则"`）→ 保存，订阅行显示筛选规则摘要；右键/••• 菜单与手册的订阅 ⓘ > 过滤 对齐。
- 门禁：新增 `tests/sub-filter.test.cjs` 13 断言，登记进 `tests/run-all.sh`；全量 `SUITES_FAILED=0 ASSERT_TOTAL=383`；`electron-vite build` exit 0。
- 真机 CDP：临时订阅 4 节点（F-香港/F-日本/F-美国/F-新加坡）→ UI 过滤弹窗保存 `/(?=.*(F-))^(?=.*(香港|日本)).*$/` → toast「筛选已保存，保留 2 个节点」，行文本「2 个节点 · 筛选：…」，`/proxies` 仅 `F-香港 01`、`F-日本 01`；脚本 `$server.title='S-' + $server.title` → `/proxies` 变 `S-F-香港 01`、`S-F-美国 01`（nodeCount 2）；非法正则 `/[bad/` 抛「筛选正则无效」且不改已存筛选；清空筛选 `nodeCount=4`，删除临时订阅后订阅列表/设置与测试前备份完全一致，466 节点；app/内核已停，7897/7898/9090 释放，10808 仍为 xray，系统代理仍 10808。


## 十二、第 24 轮：简单模式 / 隐藏分组 / 禁用 STUN / 前置代理 / 节点代理通过 / DNS 日志

- **简单模式**：`settings.simpleMode`；`buildConfig` 将 `PROXY` 组改为 `url-test`（600s、tolerance 0、lazy false），不再生成 `AUTO`。`RouteView.vue` 新增开关 `aria-label="简单模式开关"`，保存后 `applySettings()` 热重启。
- **隐藏代理分组**：`settings.hiddenGroups`；`GroupsView.vue` 分组行新增「隐藏」，隐藏后不在列表显示，底部「已隐藏分组」区可「显示」恢复；`store.loadSettings` 保证数组默认。
- **禁用 STUN**：`settings.disableStun`；配置生成在规则最前面插入 `DST-PORT,3478/5349/19302/19303,REJECT`；`SettingsView` 代理区新增开关。
- **前置代理**：`settings.frontProxy {enable,type:'socks5'|'http',server,port,username,password}`；`buildConfig` 在 `proxies` 头部追加 `⛓ 前置代理`，所有节点写 `dialer-proxy: ⛓ 前置代理`；`SettingsView` 新增开关、类型、服务器、端口、用户名、密码控件。
- **节点级代理通过/代理链**：`settings.proxyChains: Record<node, via>`；`buildConfig` 对目标节点写 `dialer-proxy`；新增 IPC `nodes:setChain`（校验节点存在/不能选自己/中转节点存在），`NodesView` 右键新增「代理通过」弹层（`select aria-label="代理通过节点"`），取消即删映射。
- **DNS 日志**：新增 `src/main/dnslog.ts`（`parseDnsServers`、`isDnsLoggableHost`、`queryDns` 支持注入 resolver、`setDnsLogConfig`/`dnsLogHost`/`getDnsLogState`/`clearDnsLogs`，最近 60s 去重、并发保护、最多 500 条、查询失败回退 system DNS）；`streams.ts` 收到连接域名时记录；新增 IPC `dnslog:get`/`dnslog:clear` 与 `DnsLogView.vue`（1.5s 轮询、开关、清除）；`DataView` 新增「DNS 日志」区入口与开关；`App.vue` 注册 `dnslog` 页。
- **门禁**：`tests/parity-batch.test.cjs` 6 断言，登记进 `tests/run-all.sh`；`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=403`；`electron-vite build` exit 0。
- **真机 CDP 证据**：
  - 加临时订阅「批处理测试临时订阅」(B-N-A/B-N-B) → `addSub ok proxyCount 468`。
  - `setSettings({simpleMode:true,disableStun:true})` + `applySettings` → `/proxies` `PROXY.type=URLTest`、无 `AUTO`；`config.yaml` 4426–4429 行 4 条 STUN 规则。
  - `setNodeChain(B-N-A, B-N-B)` → `{"ok":true,"name":"B-N-A","via":"B-N-B","proxyCount":468}`；`config.yaml` 3942 行 `dialer-proxy: B-N-B`；自链返回「代理通过不能选择节点自身」，不存在节点返回「中转节点不存在」。
  - 前置代理 `127.0.0.1:1080` → `config.yaml` 34 行 `⛓ 前置代理` socks5，所有节点 `dialer-proxy: ⛓ 前置代理`，`coreStatus.running=true`。
  - 关闭前置代理/简单模式，开启 `dnsLog`，`curl --proxy 127.0.0.1:7897 https://example.com` 返回 200，`getDnsLogs` 返回 `{enabled:true,count:1,entries:[{domain:'example.com',result:'104.20.23.154',ms:112,server:'system（备用）'}]}`。
  - 清理：停止 app/内核，恢复 `settings.json`/`subscriptions.json` 备份并验证 `settings restored=True`、订阅 3 个（11+452+3 节点）；7897/7898/9090 无监听，10808 仍 xray，系统代理仍 10808。
- **未覆盖/平台限制**：TUN 管理员授权弹窗仍需人工；On-Demand、Tailscale、iCloud 同步、iOS 小组件、VPN 图标为 iOS 系统能力，macOS 版不逐项复刻，矩阵中标明等效/不适用；覆写（Overwrite）和配置编译预览仍待后续（或按桌面端等效方式实现）。

| 41 | 检测代理 / 代理共享（Round 26） | 设置页「检测代理」逐项检查核心、控制器、混合端口、HTTP 代理请求、DNS、系统代理；「代理共享」开关对应 allowLan 并展示 LAN 地址 | ✅ 基础完成 | `detect.ts` + `proxy:detect` + `net:lan` + `SettingsView.vue`；`detect-lan.test.cjs` 5 断言；CDP 真机验证 |

## 十三、Round 26 说明

检测代理输出真实诊断结果，内核出站失败时如实显示异常（本轮 CDP 时 proxy 请求返回 ECONNRESET，且同端口 curl 000）。代理共享展示 LAN HTTP/SOCKS5 地址，不接管用户 v2rayN 系统代理。`detect.ts` 已对 https delayTestUrl 转为明文 HTTP 做 HTTP 代理诊断，避免将 HTTPS 需 CONNECT 隧道误判为 502。

| 42 | 配置文件 Profiles（Round 27） | 新建本地/远程配置、导入导出 .conf、纯文本编辑、预览、扩展包含链、重新命名、使用配置并编译应用 | ✅ 基础完成 | `profiles.ts` + `profiles:*` 12 IPC + `ConfigView.vue`；`tests/profiles.test.cjs` 11 断言；全量 423 断言绿；CDP 真机验证包含链与循环拒绝、应用后 settings 字段与内核 running |

## 十四、Round 27 说明

配置文件使用 `.conf` 语法解析 `[General]`/`[Rule]`/`[Hosts]`/`[MITM]`；包含关系为「当前配置优先级高于被包含配置」，同匹配条件规则由当前配置覆盖，循环引用/缺失被拒绝。`使用配置` 会替换自定义规则与 Hosts 并重启内核。配置正文的 URL Rewrite/脚本等段落在本轮尚未解析，仍由模块/重写/脚本页面管理。

| 43 | 首页视觉重设计（Round 28） | 渐变导航 + 状态胶囊、Hero 连接卡（火箭光环/当前节点/开关）、上传下载与连接统计、快捷操作双卡、订阅/节点卡片化与空状态 | ✅ 完成 | `HomeView.vue` 模板/scoped 样式重写；build 0；全量 423 断言绿；隔离实例 CDP 截图检查空订阅与展开节点两态 |


## Round 29 审计补充

| 手册功能 | 状态 | 证据/说明 |
|---|---|---|
| 首页三统计合卡三栏 + 快捷合卡 + 节点间距 | ✅ | HomeView 改版，CDP 截图 |
| 数据 > 自动删除日志（内核退出清空） | ✅ | core.ts exit hook + 隔离实例 CDP：12→0 条 |
| 配置 > 测试规则 | ✅ | rule-test.ts 纯逻辑 9 断言 + rules:test IPC + ConfigView 弹层 + CDP 实测 |
| 应用图标 Dock/Finder/DMG | ✅ | build/icon.icns 打包 + extraResources icon.png + app.dock.setIcon（开发/安装态） |
| TUN 管理员授权 / MITM installCA 系统钥匙串 | ✅ / ⚠️ | TUN 授权链路已由 v0.9.1 真机走通（root wrapper + utun4 + 退出 0 残留）；MITM installCA 仍需人工在系统钥匙串信任，未无人值守验证 |
| Profiles .conf 的 URL Rewrite/脚本段 | ✅（v0.7.0） | 已解析/合并/应用 `[URL Rewrite]/[Header Rewrite]/[Body Rewrite]/[Map Local]/[Script]`；`v070-profiles-conf` 9 断言 + E2E `previewProfile.counts={rules:1,urlRewrites:1,headerRewrites:1,bodyRewrites:1,mapLocals:1,scripts:1}` |
| iOS 专属功能（On-Demand/Tailscale/iCloud/小组件/隐藏 VPN 图标） | N/A | macOS 平台无对应入口 |
| settings.useSysProxy | N/A | 已清理（无 UI/IPC 使用） |

## Round 30（v0.7.0）隐私安全专项 + macOS 原生体验

| # | 小火箭 / 原生功能 | 桌面等价实现 | 状态 | 实证证据 |
|---|---|---|---|---|
| 44 | 断网保护（kill switch，系统代理模式 fail-closed） | `kill-switch.ts`（`createKillSwitch`/`decideCrashPolicy`）+ `index.ts handleCoreCrash` block 分支 + `core.ts` beforeSpawn/ready 钩子 + `health-guard.ts` + `SettingsView.vue` 开关与警示条 | ✅（系统代理模式） | `tests/v070-kill-switch.test.cjs` 7 断言；E2E：`SIGKILL` 内核 → `listening=true/port=17897` → 连接 2 ms `ECONNRESET` 0 字节、`blockedCount=1` → 自动重启 PID 41550→42500 → 自动解除；TUN 模式不阻断（无 root/pf），保持还原直连 |
| 45 | 泄漏演练 + 报告 | `leak-drill.ts`（6 项检查/评分/Markdown/0600 存档）+ `leak-webrtc.ts` + `LeakDrillSheet.vue` + 数据页卡片 | ✅ | `tests/v070-leak-drill.test.cjs` 36 断言；E2E 隔离实例真实探测：`fail · 64 分`、6 项状态 `policy=fail, exit-consistency=warn, dns-leak=skip, dns-policy=pass, ipv6-leak=pass, webrtc=warn`；`leak-reports.json` 0600；Markdown 1140 字节；复制（主进程剪贴板兜底）、历史切换、二次确认清空通过 |
| 46 | 全局快捷键 | `shortcuts.ts`（5 动作/规范化/冲突/注册结果）+ SettingsView 弹层 | ✅ | `tests/v070-native.test.cjs` 32 断言（含 tray）；E2E：非法 `R` 拒绝、`Option+Command+R/C` → `Command+Option+R/C`、5/5 `registered[].ok=true` |
| 47 | 菜单栏实时速率 | `tray-format.ts` + `tray.ts` | ✅ | E2E：`trayTitle` 显示 `↑0 B/s ↓0 B/s`，关闭开关清空、再开恢复 |
| 48 | Profiles `.conf` 补段 | `profiles.ts` + `profiles:preview/apply` 返回 counts | ✅ | `tests/v070-profiles-conf.test.cjs` 9 断言；E2E `counts` 见上 |
| 49 | TUN 级 kill switch / 持久化特权助手 | `persistent-helper.ts` + `helperd.c`（root 守护）+ pf 锚点 + `lifecycle-guard.ts` + `health-guard` kill-switch 分支 | ✅ | **v0.9.6 已落地**：持久化特权助手 + LaunchDaemon 一次性授权 + TUN 级 pf 断网保护，不走 SMAppService/Network Extension、不需要 Developer ID。`tests/v100-helper-killswitch.test.cjs` + helperd.c 全文审查无发现（uid 双保险/pid_matches_core 防 PID 复用/execv 固定 argv 零注入/fail-closed 不死锁）；真机首启 TUN 仅需一次管理员授权，之后免密（（旧版本文档已清理））。**v1.7.0 复核回填（原行已过时）** |

**v0.7.0 门禁**：`bash tests/run-all.sh` → 72 套件 / 1282 断言 0 失败；真实 Electron E2E `PASS=265 FAIL=0`；`npm run typecheck`、`npm run lint`、`npm run build` 通过。

## 十五、v1.4.0（2026-12-23）复核：哪些已超越、哪些差距仍在

按「桌面控制台 + AI 可执行闭环 + 第二内核 + 局域网 iPhone 伴侣」的产品形态复核，结论分三层，不混为一谈：

| 维度 | 结论 | 依据 |
|---|---|---|
| 协议与分流功能面 | **达到并局部超出** | mihomo 1.19.35 + sing-box 1.14.10 双内核；TUN（root 助手 + pf kill switch）、fake-ip/DoH/fallback DNS、逻辑规则、GEOIP/GEOSITE/本地 RULE-SET 24 个、Surge 脚本 API、MITM Inspector 2.0 + HAR/cURL/重放、专业测速、进程流量、场景自动切换、规则集 ETag/SHA-256 失败保留、加密备份、URL Scheme 与自动更新均可用。功能矩阵 85–90% 对 Shadowrocket 的差距主要是 iOS 专属形态，而非桌面能力缺失。 |
| AI 智能体与自动化（差异化） | **明确超出** | 本地 MCP 1.4.0：12 工具 / 2 资源 / 4 提示词，支持协议版本协商；只读节点健康巡检 `imrocket_node_health`、一键自愈 `imrocket_autoheal`（内核未起/未接管/系统代理失效→connect，当前节点死→pickFastest，全灭→断开还原直连，返回 before/after/steps/remaining）、后台自愈守护；控制面 0600 Unix Socket、零 TCP。Shadowrocket 无等价开放控制面。 |
| 桌面工作台与交互 | **超出** | 宽屏侧栏 + 实时数据工作台、独立进程流量页、专业测速历史、原生 AppKit/SwiftUI 菜单栏伴侣；窄窗口采用 X / Instagram 式上滑收起底栏、左下主页胶囊、下滑/点击恢复；点击/输入聚焦等程序化滚动不误收起（E2E 266 项回归）。 |
| iPhone 端 | **有可用形态但非同级替代** | 自研 SwiftUI 伴侣 iMrocket Link（iOS 16+）已 CI 模拟器 14 项单测通过、4 张 430×932 截图、iphoneos 未签名构建通过，可经局域网 HTTPS（自签证书 SHA-256 pin + Bearer）查看状态/节点/告警并执行连接开关、模式切换与一键自愈。**不含 Network Extension 设备级 VPN**，不能替代 Shadowrocket 在手机上的本机代理。 |
| 系统集成与分发信任 | **仍未超越** | 无 Apple Developer ID 签名/公证（用户明确排除），`spctl` rejected，首次打开需放行；无法使用 App Store / TestFlight、Network Extension（Packet Tunnel / On-Demand）、iCloud 同步、小组件、系统 VPN 图标。这是平台权限与证书问题，不是代码量问题。 |
| 原生性能与长稳 | **未完成超越** | Electron 45 + Chromium 156 内存与包体（universal 约 300 MB）高于原生 Swift；72 小时连续真机长稳仍缺实跑样本；arm64 包仅校验架构/签名，未在 Apple Silicon 实机启动（构建机为 Intel）。 |

**下一步若继续冲刺，优先级从高到低**：① Apple Developer 账号（唯一能解锁 iOS 设备级 VPN/NE 与公证分发的前置）；② 72h 长稳与切网混沌实跑样本；③ 原生壳/常驻控制面瘦身（把主进程常驻逻辑下沉到 Swift 菜单栏伴侣，降低 Electron 常驻内存）；④ ARM64 真机性能基线与崩溃符号化。在无开发者账号前提下，上述 ①③ 不能靠代码绕过。

## 十六、v1.4.1（2026-12-23）补丁：稳定性、资源与 HIG 可访问性

v1.4.1 不新增功能清单，专注把「超越原版」建立在更稳的底座上：

- **修复真实隐藏崩溃**：`stopStreams()` 在内核未就绪时关闭 CONNECTING WebSocket 会抛未捕获异常，打断 `startKernel()` 后续的看门狗/系统代理接管（运行时 `/guard running:false` 根因）。改为 `safeCloseSocket()` 保留空 error 监听，并前移/隔离看门狗启动；`tests/streams-stop.test.cjs` 4 项真实回归。
- **高频热路径降耗**：`/connections` 全量快照按活跃 id 去重、时间线 LRU 提前查重、看门狗只拉 `PROXY`/目标组（487 KB → 约 29 KB/30s）、托盘 NativeImage/tooltip/title 缓存与菜单按结构变化重建（稳态 8s 轮询零读盘/零重建）。
- **Apple HIG 可访问性补齐**：`prefers-contrast: more` 浅/深 token、`prefers-reduced-transparency: reduce` 关闭毛玻璃改不透明表面、深色窗口底色跟随 `nativeTheme` 避免白闪、清理 `body` 重复 CSS 声明。
- **仍然未超越的边界不变**：无 Developer ID 签名/公证、iPhone 设备级 Network Extension、原生 AppKit 内存体量、ARM64 真机与 72h 长稳样本。详细审计见 `docs/HIG-LAYOUT-AUDIT.md` 与 （旧版本文档已清理）。


## 十七、v1.4.2（2026-12-23）补丁：系统代理漂移自愈

- **真机发现**：v1.4.1 运行实例出现 `/status sysProxyOn:true / sysProxyActive:false` 与 `networksetup Enabled: No`；`/guard` 记录此前 `proxyRestores:1`，随后 `auto-pick-台湾2|@ripaojiedian` 后未重新接管系统代理（`applyProxy` 从未被调用）。
- **修复**：`health-guard.ts` 增加 `sysProxyState` + `ensureProxyActive()`，节点健康或自动组换活节点后检测活动网络服务，返回 `false` 才重新 `safeApplyProxy`，外部代理占用（`null`）不覆盖；`/guard` 增加 `proxyReapplies`。`sysproxy.ts` 新增 `activeServiceName()`（`route -n get default` → `networksetup -listnetworkserviceorder`），并把 `applyProxyAll`/`restoreServices` 的同服务三协议写入改为串行。
- **证据**：（旧版本文档已清理）；本地门禁 93 套件 `ASSERT_TOTAL=1593`、E2E `266/0`；真机关闭 Wi-Fi 三项代理后 35s 内 `proxyReapplies:1`、`Enabled: Yes`。
- **仍不超越的边界不变**：无 Developer ID 签名/公证、iPhone 设备级 Network Extension、Electron 常驻内存体量、ARM64 真机与 72h 长稳样本。


## 十八、v1.7.1（2026-12-24）免费节点池（借鉴 Aggregator 的聚合管线）

| # | 能力 | 实现 | 状态 | 实证 |
|---|---|---|---|---|
| 50 | 免费节点池（多源聚合 → 去重 → 测活 → 内置订阅） | `src/main/free-nodes.ts` + IPC `free:status`/`free:refresh` + `SubsView` 免费节点池卡片 | ✅ | 内置 4 个公开免费源（GitHub raw：freefq/Pawdroid/ripaojiedian/ermaozi）；真机实测 2/4 源成功：raw 409 → 去重 43 → 366 节点（vless/anytls/trojan/vmess/ss/hysteria2/http）；写入内置 `free-pool` 订阅并 `applyConfigHot`；延迟过滤可选 ≤300/500/800/1500ms；`tests/v173-free-nodes.test.cjs` 11 断言（含序列化回读/失败源隔离/重名唯一化） |

- 与 Aggregator（wzdnzd/aggregator，Apache-2.0，8085★）对比：未直接嵌入其 Python 代码（Python + 58MB Clash 二进制 + subconverter + 机场自动注册，体量与合规都不合适）；本项目用 TypeScript 原生实现其「多源聚合 → 校验 → 测活 → 转订阅」管线，仅依赖既有订阅解析器与内核延迟接口，零新增运行时依赖。
- 安全提示：免费节点来自公开共享，稳定性/隐私无保证，UI 明确提示「请勿用于登录或支付等敏感场景」。


## 十九、v2.0.1 增补（2026-12-26）：流量账本 · 规则体检 2.0 · 写操作审计 · MCP 新工具

| # | 能力 | 实现 | 状态 | 实证 |
|---|------|------|------|------|
| 51 | 流量账本 Flow Ledger（按已结束连接归档 + 聚合 + 导出） | `src/main/flow-ledger.ts`、`src/main/streams.ts` 结束结算、`flow:*` IPC、`FlowLedgerView.vue`（数据页入口） | ✅ | 隔离真机 E2E `tests/e2e-flow-ledger.cjs` 58/0：真实经代理收发后账本落 `flow-ledger/2026-12-26.jsonl` 1 条；账本 vs 内核 `/connections` 字节对账 `up 32934/32934 · down 262323/262323 · maxDiff=0.000%`；聚合 domain/rule/sub/node/process 五维正确；CSV 带 UTF-8 BOM、JSON 为 `{exportedAt,count,records}`；重启后账本仍在；`flowClear` 归零 |
| 52 | 规则体检 2.0（账本流量归因 + 一键清理 + 快照回滚） | `src/main/rule-audit.ts` 归因与建议、`applyRuleAuditCleanup`、`InsightsView.vue` 归因区块 | ✅ | E2E 实测：0 命中可删（zero-a.example）、相邻同策略可合并（zero-b.example）、顺序可疑（DOMAIN flowtest.example 被前序 IPCIDR 127.0.0.0/8 截走）；实际命中规则 IPCIDR 127.0.0.0/8 记 1 次 / 295257 B；应用删除仅移除选中的 zero-a，生成快照 `20261226-151429-4log`，热载后 `/rules` 不再含 zero-a；回滚后恢复 4 条自定义规则 |
| 53 | 写操作审计日志 | `src/main/audit-log.ts`（`audit-log.jsonl`，0600）+ 体检页「写操作审计」区块 | ✅ | E2E 实测落盘两条：`rule-audit-apply`（含 `snapshotId / removed / indexes / remaining`）与 `snapshot-rollback`（`snapshotId / restored / restarted`）；UI 最近 8 条可查 |
| 54 | 本地 MCP 新工具（只读，15 工具） | `resources/bin/imrocket-mcp.cjs`：`imrocket_flow_query` / `imrocket_rule_attribution` / `imrocket_audit_log`（直读本机账本与审计文件 + 只读请求控制器 `/rules`） | ✅ | E2E 实测 MCP initialize 版本 2.0.1、tools/list 15 个；`flow_query` 返回真实账本与聚合；`rule_attribution` 经真实控制器归因出 order/merge/delete 三类建议；`audit_log` 读到 `snapshot-rollback` 与 `rule-audit-apply` |
| 55 | 单测门禁 | `tests/flow-ledger.test.cjs`（已纳入 `tests/run-all.sh`） | ✅ | 24/0 通过；`source-invariants` 77/0、`i18n-full` 7/0 同步转绿 |
| 56 | 原生壳应用内自更新（GitHub Releases 直连下载 → SHA-256 校验 → 签名/包 ID/版本校验 → 备份旧版 → 替换 → 重启） | `native/shell/AppUpdater.swift`、`Engine.swift`（`app-update-status` / `app-update` 路由）、`AppUI.swift`（设置「应用更新」） | ✅ | Swift 离线单测 72 项全过（含 AppUpdater 15 项：版本比较/按架构挑 DMG/sha256 摘要解析/文件校验/挂载点解析/安装预检）；`v150-native` 静态约束 5 条通过；实测 GitHub latest release = `v2.0.1`、资产 `iMrocket-2.0.1-universal.dmg` 346343583 B、digest `sha256:5c24b78e…ba1a8` 与解析规则一致 |
| 57 | 流量账本「进程归因」区块（进程 → 连接 → 规则 → 节点 → 流量） | `src/renderer/src/views/FlowLedgerView.vue`（按进程下钻时实时汇总主要规则 / 主要节点 / 归因链 / 流量与连接数） | ✅ | `flow-ledger` 单测 24/0、`i18n-full` 7/0 通过；下钻数据来自账本 `flowQuery` 真实记录（process 字段） |
| 58 | 多内核并行可行性评估 | `docs/MULTI-KERNEL-FEASIBILITY.md`（现状、三套方案、工作量 14–22 人日、结论：短期不做并行，先做协议能力检测与一键切换） | ✅ 评估完成 / 未实施 | 基于 `kernel.ts` 双内核单活、`config-build.ts` 配置预校验、`core-updater.ts` 独立升级现状编写 |
| 59 | 72h 长稳 / 混沌状态核查 | `docs/SOAK-72H-STATUS.md` | ⚠️ 部分 | `v042-chaos` PASS=10（含 4320 条 72h 模拟、泄漏判定、5000 轮追加无句柄增长）、`v095-soak-report` PASS=8；真实 72h 样本尚未积累（原生壳未接采样器，`soak-stats.json` samples=0），已在文档列出补齐路径 |
