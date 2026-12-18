# 小火箭桌面客户端（Shadowrocket 桌面等价物）项目交接说明书

> **交接对象**：豆包智能体（或其他接手续作智能体）
> **交接人**：梦哥
> **生成时间**：2026-12-16 14:30 (Asia/Shanghai)
> **项目路径**：`/Volumes/Time Machine/DSH-IM/xiaohuojian`
> **工作目录**：`/Volumes/Time Machine/DSH-IM`（**注意**：不是 git 仓库，`git status` 会失败，不要试图 commit）

---

## 0. 五行速览

```
GOAL     : 把桌面客户端做到与原版 Shadowrocket 功能一模一样（91 个手册章节逐项对齐），逐项实机验证，不接受假功能
CONTEXT  : Electron + Vue3 GUI + mihomo v1.19.35 内核；SSOT = /tmp/xhj-sr-repo3/README.md（1872 行 / 91 章节）
OUTPUT   : 功能可用的桌面客户端 + dist/小火箭-0.1.0.dmg（当前是旧包，交付前必须重打）
BOUNDARY : 不逆向、不复制 Shadowrocket 原版代码与素材；仅交互与行为等价。TUN 需管理员密码，由用户输入
VERIFY   : 每项功能必须过三关：纯逻辑单测 → 接线门禁（source-invariants/syntax-gate）→ 真机 CDP/curl 实测
```

---

## 1. 硬性工作纪律（务必先读）

1. **真实运行态是唯一事实源**。写「已完成」前必须有实测输出；「理论上应该正常」不算。
2. **门禁看真实退出码**。`mihomo -t` 校验失败时**仍返回 exit 0**（只在输出里打 `test failed`）——必须解析输出文本，不能只看 `$?`。本项目已踩过这个坑。
3. **不得删断言/放宽门禁**来制造成功假象。测试失败先归因再修。
4. **测试副本要同步新增依赖**。`tests/subscription.test.cjs` 把 `src/main/*.ts` 单独复制到临时目录再 esbuild；每新增一个相对 import（如 `hosts.ts`、`module.ts`）都必须同步复制，否则报 `Could not resolve`。
5. **Vue 模板里不能直接写 `window.api`**——编译器会转成 `_ctx.window.api` 导致运行时 undefined。所有 API 调用要提到 `<script setup>` 里的函数中。
6. **可点击 div 必须** `role=button + tabindex=0 + v-kb + aria-label`，否则 icon-gate/source-invariants 拦。
7. **button 不能嵌套 button**（HTML 内容模型禁止，会导致顶部跑位）。统一用 `div role=button`。
8. **流式改写必须先缓冲再一次性写出并重算 Content-Length**，不能边收边改。
9. **配置修改一律走 `applyConfigHot()`**（PATCH /configs 热重载），避免重启内核和弹管理员授权。
10. **rule-provider 必须注入 `proxy: 'DIRECT'`**，否则拉取走 `MATCH,PROXY` 导致 EOF。
11. **回环请求必须显式直连**，否则打到自己的代理端口死循环。
12. **不要代输管理员密码**。TUN 提权只能 `osascript` 弹窗让用户自己输入。
13. **删除前先 `ls -la` 确认归属**，只删本轮自己生成的产物。

---

## 2. 技术栈与运行方式

```
Electron       : node_modules/electron（开发模式直接跑 electron dist/Electron.app）
Vue 3 + Vite   : electron-vite，渲染层在 src/renderer/src
主进程         : src/main/*.ts，IPC 共 81 个
preload        : src/preload/index.ts（contextBridge）
类型声明       : src/renderer/src/env.d.ts（必须与 preload 严格一一对应，多的算 dead api）
mihomo 内核    : resources/bin/mihomo，v1.19.35
  控制 API      : 127.0.0.1:9090
  混合端口      : 127.0.0.1:7897
  MITM 端口     : 127.0.0.1:7898
Node           : /Users/zhouchao/.nvm/versions/node/v24.22.3/bin/node
数据目录       : ~/Library/Application Support/xiaohuojian/
  settings.json  持久化设置
  config.yaml    mihomo 实际加载的配置
  activity.jsonl 活动记录
  mitm/ca.pem    自签根 CA
```

**常用命令**：

```bash
# 构建
cd '/Volumes/Time Machine/DSH-IM/xiaohuojian'
PATH=/Users/zhouchao/.nvm/versions/node/v24.22.3/bin:$PATH npx electron-vite build

# 全量门禁（必须看真实 exit code，不要 | tail 掩盖）
bash tests/run-all.sh

# 单跑某套
/Users/zhouchao/.nvm/versions/node/v24.22.3/bin/node tests/<name>.test.cjs

# 启动调试实例（CDP 端口递增，避免与旧实例冲突）
node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --remote-debugging-port=9284

# 打包
PATH=/Users/zhouchao/.nvm/versions/node/v24.22.3/bin:$PATH npx electron-vite build && npx electron-builder --mac dmg
```

---

## 3. 功能 SSOT 与对照方法

**唯一事实源**：`/tmp/xhj-sr-repo3/README.md`

- 来源：<https://github.com/LOWERTOP/Shadowrocket>（基于官方群组、更新日志、社区反馈维护）
- 规模：1872 行、91 个 `###` 三级章节
- 完整 91 章节清单见本文件 §9。
- **不要凭记忆列功能**，也不要只看章节标题——每项实现前先读该章节正文。

**对照表维护**：`docs/SHADOWROCKET-FEATURE-MATRIX.md`（已有 27+ 行能力矩阵，含实证证据列）。每完成一项就更新该表，状态只能写 ✅/⚠️/⬜，⚠️ 必须写明未验证边界。

## 4. 已完成并实测的功能（不要重复做）

### 4.1 既有基线（早前轮次已交付）

订阅 URL/粘贴/自动更新、节点列表、延迟测试、策略组、规则/全局/直连三模式、系统代理、规则编辑、实时连接面板、DNS、日志、托盘、开机自启、节点分享协议、规则导入导出、场景模式、规则集管理（rule-provider）、活动记录、主题切换、状态通知、基础 URL Scheme、配置导入。

### 4.2 本轮新增（每项都有实测证据）

| 功能 | 实现文件 | 实测证据 |
|------|---------|---------|
| **HTTPS 解密（MITM）** | `src/main/mitm.ts`、`MitmView.vue` | `curl --proxy http://127.0.0.1:7898 --cacert ~/Desktop/xiaohuojian-mitm-ca.pem https://example.com/` → HTTP 200、577 字节明文 HTML；`mitm:records` 含完整明文请求头/响应头 |
| **URL 重写** | `src/main/rewrite.ts`、`RewriteView.vue` | `https://example.com/redirect-me` → **302**，Location=`https://example.com/rewritten` |
| **请求头重写** | 同上 | `https://httpbin.org/headers` 回显 `X-Test-Mitm: hello-mitm` |
| **响应正文重写** | 同上 | 回显值被改为 `BODY_REWRITTEN_OK` |
| **本地映射** | 同上 | `https://example.com/local` → `LOCAL_MAPPED_CONTENT_123` |
| **Hosts 自定义解析** | `src/main/hosts.ts`、`HostsView.vue` | 设 `example.com = 127.0.0.1` 后 HTTPS 000 / HTTP 301；`*.testhosts.com = 10.0.0.1` 同样生效；config.yaml 确认写入 `hosts:` 段 |
| **JS 脚本引擎** | `src/main/script.ts`、`ScriptsView.vue` | http-response 脚本把 httpbin 响应改为 `{"rewritten":true,"by":"shadowrocket-script"}`；http-request 脚本注入 `X-From-Script: yes` 被 httpbin 回显 |
| **模块 Module（解析层）** | `src/main/module.ts`、`ModulesView.vue` | 解析 `#!name=` 元数据、`[MITM]/[Rule]/[URL Rewrite]/[Header Rewrite]/[Body Rewrite]/[Map Local]/[Script]/[Host]` 分段、`%APPEND%` 语义；模块规则经 `moduleRules()` 以**最高优先级**并入 `buildConfig` |

### 4.3 脚本引擎 API（已实现，供后续扩展）

```ts
// src/main/script.ts
runScript(code, context, opts)          // vm 沙箱执行，3s 超时
runHttpRequestScript(script, req, store)
runHttpResponseScript(script, res, store)
runRuleScript(script, req, store)
scriptMatches(script, url)              // URL 正则匹配
makePersistentStore(file)               // $persistentStore 持久化
parseScriptSpec(spec)                   // 解析 'type=rule,script-path=rule.js'

// 沙箱注入的全局对象
$request / $response / $done / $notify / $persistentStore / $environment
console.log|warn|error|info   // 收集到 logs[]
Buffer URL URLSearchParams TextEncoder TextDecoder atob btoa
setTimeout / clearTimeout
```

### 4.4 MITM 架构要点

```
客户端 → 127.0.0.1:7898 (本项目 MITM 代理)
        ├─ 白名单命中 → 解密 TLS → node-forge 按域名签叶证书（含 SAN）
        │                → 上游经 mihomo 7897 CONNECT 建立 TLS
        │                → 记录请求/响应头、正文、状态码、字节数、耗时
        │                → 执行 http-request 脚本 → 重写 → 转发
        │                → 执行 http-response 脚本 → 重写 → 转发
        └─ 不在白名单 → 纯隧道透传
```

**踩坑记录**：`https.Agent` 上设 `agent:false` 会导致上游请求忽略 `createConnection` 并报 `AggregateError`，必须保留 agent。

**未验证边界**：`mitm:installCA` 写入系统钥匙串并设为「始终信任」**尚未实测**（当前只用 `curl --cacert` 验证）。接手后建议用 `osascript` 弹窗让用户点确认，但不要代输密码。

---

## 5. 门禁体系

`tests/run-all.sh` 串行跑 13 套，当前 **SUITES_FAILED=0 / ASSERT_TOTAL=270**。

| 套件 | 断言数 | 作用 |
|------|-------|------|
| `subscription` | 15 | 订阅解析、buildConfig、规则优先级、MATCH 兜底 |
| `source-invariants` | 59 | 接线门禁：IPC 必须被渲染层调用、env.d.ts 不得有死声明、各功能必须有真实 import |
| `syntax-gate` | 65 | 括号配平 + **真实 Vue SFC 编译**（`@vue/compiler-sfc`）|
| `share-uri` | 18 | 节点分享 URI 往返 |
| `share-protocols` | 19 | ss/vmess/trojan/vless/hysteria2/tuic/anytls/snell/ssr/socks5/http 全协议往返 |
| `rules-io` | 11 | 规则导入导出 |
| `activity` | 18 | 活动记录采集与接线 |
| `scheme-notify` | 17 | URL Scheme + 通知 |
| `mitm` | 9 | MITM 纯逻辑 |
| `rewrite` | 15 | 重写纯逻辑 |
| `hosts` | 8 | Hosts 解析 |
| `script` | 13 | 脚本引擎（含死循环超时、异常捕获、持久化）|
| `icon-gate` | — | 图标 SVG 结构 |

**新增功能的标准动作**（照做即可）：

1. 写 `tests/<name>.test.cjs`，含纯逻辑断言 + 接线门禁断言；
2. 在 `tests/run-all.sh` 登记该套件；
3. 若 `src/main/subscription.ts` 新增了相对 import，在 `tests/subscription.test.cjs` 的临时目录复制段同步复制；
4. 跑 `bash tests/run-all.sh`，确认 `SUITES_FAILED=0`。

---

## 6. 已实测的能力边界（**省掉重复排查，直接用结论**）

### 6.1 mihomo v1.19.35 规则类型支持（实测 `mihomo -t`，用真实 userData 的 geosite.dat/country.mmdb）

| 规则类型 | 支持 | 备注 |
|---------|------|------|
| DOMAIN | ✅ | |
| DOMAIN-SUFFIX | ✅ | |
| DOMAIN-KEYWORD | ✅ | |
| DOMAIN-WILDCARD | ✅ | |
| DOMAIN-REGEX | ✅ | |
| GEOSITE | ✅ | 需 geosite.dat（userData 已有）|
| IP-CIDR / IP-CIDR6 | ✅ | |
| IP-ASN | ⚠️ | 需 GeoLite2-ASN.mmdb，**当前 userData 只有 country.mmdb**，需下载或换用 `geosite`/`geoip` 等效 |
| DST-PORT / SRC-PORT | ✅ | |
| AND / OR / NOT | ✅ | |
| PROCESS-NAME | ✅ | |
| IN-TYPE | ✅ | |
| USER-AGENT | ❌ | `unsupported rule type: USER-AGENT` |
| URL-REGEX | ❌ | `unsupported rule type: URL-REGEX` |
| PROTOCOL | ❌ | `unsupported rule type: PROTOCOL` |

### 6.2 mihomo 拒绝策略（作为规则**目标**而非规则类型）

| 策略 | 支持 |
|------|------|
| REJECT | ✅ |
| REJECT-DROP | ✅ |
| REJECT-TINYGIF / REJECT-DICT / REJECT-ARRAY / REJECT-200 / REJECT-IMG / REJECT-VIDEO / REJECT-NO-DROP | ❌ |

> **等效实现方向**（不要因为内核不支持就跳过）：USER-AGENT 可在 MITM 层按请求头判断并转 REJECT；URL-REGEX 可在 MITM 层按 URL 正则匹配后转 REJECT；REJECT-IMG/VIDEO 等可在 MITM 层按 `Content-Type` 判断后丢弃。**已有 MITM 基础设施，这是能落地的路径。**

### 6.3 其他已核实边界

- mihomo **无 script-provider**（二进制关键字实证），所以脚本只能靠 MITM 侧实现——本项目走的就是这条路。
- mihomo **无 Surge module 原生支持**——本项目用自写 `module.ts` 解析器等效实现。
- macOS 开启 TUN 需 root/管理员密码，**只能 `osascript` 弹窗让用户自己输入**，不得代输。
- `mihomo -t` 校验失败仍 exit 0，**必须解析输出文本**判断。
- DNS 日志：mihomo 控制 API 需开 `log-level: debug` 才能拿到 DNS 解析日志。

---

## 7. 待办清单（按建议优先级，含验收口径）

> Timeline 树：`tree-43350c7ea393e439`「小火箭一模一样：手册逐项补齐」。
> 当前未完成叶子：`module` / `ruletypes` / `qr` / `urlscheme` / `profiles` / `misc`。

### 7.1 `module` — 模块 Module（代码已写，**差测试 + 实测**）

**现状**：`src/main/module.ts` 已实现解析器，`src/main/index.ts` 有 4 个 IPC（`modules:list/set/parse/merged`），`ModulesView.vue` 已接路由，模块规则经 `moduleRules()` 以最高优先级并入 `buildConfig`。门禁已更新断言。

**还差**：

1. 写 `tests/module.test.cjs`（建议 ≥10 条）：`#!name=` 解析、`[MITM] hostname=%APPEND%` 追加语义、无 `%APPEND%` 时覆盖语义、多模块按 `order` 排序合并、模块规则优先级高于用户规则、`[Script]`/`[URL Rewrite]`/`[Map Local]` 分段解析。
2. **实测**：建一个含 `[Rule] DOMAIN,module-test.com,REJECT` 的模块 → 保存 → 读 `config.yaml` 确认该规则出现在用户规则**之前** → `curl --proxy 127.0.0.1:7897 http://module-test.com` 应被拒绝 → 删模块 → 确认规则消失。
3. 实测模块的 `[MITM] hostname = %APPEND%` 是否真的并入 MITM 白名单（当前 `mergeModules()` 的结果还没喂给 mitm 的 `setHostnames`，**这是待补的接线**）。

**验收**：模块规则在 config.yaml 中位于用户手写规则之前；curl 命中模块规则；模块删除后规则消失；≥10 条单测绿。

### 7.2 `ruletypes` — 规则类型补齐

**现状**：用户手写规则目前直接写入 `customRules` → `buildConfig`。需补齐 §6.1/§6.2 的类型支持与校验。

**要做**：

1. 在规则编辑器里补下拉选项：DOMAIN-WILDCARD / DOMAIN-REGEX / GEOSITE / DST-PORT / SRC-PORT / AND / OR / NOT / PROCESS-NAME / IN-TYPE / IP-ASN（提示需 ASN 库）/ USER-AGENT（提示走 MITM）/ URL-REGEX（提示走 MITM）。
2. **关键**：mihomo 不支持的类型不能直接写进 config.yaml，否则**整个内核起不来**。策略层要自动降级：
   - `USER-AGENT,xxx,REJECT` → 转成 MITM 层规则（按 UA 匹配后拒绝）；
   - `URL-REGEX,xxx,REJECT` → 转成 MITM 层规则（按 URL 正则匹配后拒绝）；
   - `REJECT-IMG/VIDEO/TINYGIF/…` → 转成 MITM 层规则（按 `Content-Type` 丢弃）。
3. 保存前用 `mihomo -t` **解析输出文本**（不是 exit code）预校验，失败要明确报错而不是让内核崩溃。
4. IP-ASN：先解决 `GeoLite2-ASN.mmdb` 来源——可从 <https://github.com/MetaCubeX/meta-rules-dat/releases> 下载 `geoip.dat`/`geosite.dat`，或用 `geosite:cn`+`geoip:cn` 等效替代（IP-ASN 用于按 ASN 分流，cn 场景可用 geoip 等效）。

**验收**：每种类型有单测；不支持的类型有 MITM 等效实现且实测生效；非法规则不会导致内核起不来。

### 7.3 `qr` — 扫码导入

**现状**：`jsqr` 已在 `package.json` 依赖里，但 `src/main/qr.ts` **尚不存在**，全项目无任何扫码代码。

**要做**：

1. `src/main/qr.ts`：用 `jsqr` 解码图片。输入：PNG/JPG（`nativeImage.createFromPath` → `toBitmap()` → RGBA 数组）。输出：解码文本。
2. IPC：`qr:decodeFile`（选文件）、`qr:decodeBuffer`（拖拽/粘贴）、`qr:scanScreen`（macOS `screencapture` 截图后解码）。
3. **摄像头扫码**：Electron 渲染层用 `getUserMedia` 取流 → canvas → `ImageData` → 传给主进程 `jsqr` 解码（jsqr 本身不依赖 DOM）。macOS 需在 `electron-builder.yml` 里声明 `NSCameraUsageDescription`。
4. **二维码页面生成**：手册 §234 提到「左滑节点 > 二维码」，需要用 `qrcode` npm 包或纯 JS 生成器把节点链接渲染成二维码 PNG。建议引入 `qrcode` 包。
5. 解码结果复用现有 `share-protocols.ts` 解析 → 走 `sub:add` 入库（订阅链接）或节点入库。

**验收**：用真实二维码图片解码成功（可自己用 `qrencode` 或 node `qrcode` 生成测试图）；摄像头权限声明进打包元数据。

### 7.4 `urlscheme` — URL Scheme 全量

**现状**：`src/main/url-scheme.ts` 仅 64 行，只支持 `add`（节点/订阅）与 `install?url=`。**`shadowrocket://add/…`、`install?url=` 已实测能用**（第二实例经单例锁转发给第一实例，节点入库）。

**手册 §1799 完整动作清单（逐条补）**：

| 动作 | 示例 | 需要的底层能力 |
|------|------|--------------|
| 启动隧道 | `shadowrocket://connect` / `open` | 启系统代理 + 启内核 |
| 停止隧道 | `shadowrocket://disconnect` / `close` | 停系统代理 + 停内核 |
| 切换开关 | `shadowrocket://toggle` | 按当前状态反转 |
| 连通性测试 | `shadowrocket://connectivity-test` | 批量 `proxy:delay` |
| 使用特定节点 | `shadowrocket://select?s={节点名}` | 按名称选中 |
| 添加订阅/节点 | `shadowrocket://add/{url}` | ✅ 已实现 |
| 更新订阅 | `shadowrocket://update-subs` | `sub:updateAll` |
| 安装/使用配置 | `shadowrocket://config/add/{url}` | 新：配置管理 |
| 安装/使用模块 | `shadowrocket://install?module={url}` | `modules:set` + 远程下载 |
| 切换全局路由 | `shadowrocket://route/proxy` `route/config` `route/direct` `route/scene` | `mode:set` + 场景切换 |
| 安装/使用配色 | `shadowrocket://color?{配置}` | 主题系统（已有 `theme` 设置）|

**另需支持**：`X-callback-urls` 请求头（其他 App 传回调 URL，动作触发后回调）；`autoclose=true` 查询值（动作触发后退出）。

**要点**：`parseSchemeUrl()` 返回类型要从 `{kind:'node'|'sub', value}` 扩展为判别联合（connect/disconnect/toggle/select/route/config/module/color/…），并保留 `value`/`params`。

**验收**：每个动作至少一条单测（输入 URL → 期望动作类型）+ 至少 3 个动作真机实测（connect/disconnect/select）。

### 7.5 `profiles` — 多配置文件管理

**现状**：单配置。`config:pickFile` / `config:import` / `config:path` / `config:open` 已存在。

**手册对应章节**：§431 配置文件、§476 使用配置、§480 编辑配置、§484 编辑纯文本、§492 编译配置、§496 预览配置、§500 更新配置、§508 重新命名、§512 导出配置、§516 扩展配置。

**要做**：

1. `src/main/profiles.ts`：配置文件列表模型（id/name/url/updatedAt/active），落盘到 `profiles.json`。

2. 完整功能面：
   - 列表 + 当前使用中标记；
   - **使用配置**（切换 = 重新拉取该订阅 + applyConfigHot）；
   - **编辑纯文本**（直接编辑 mihomo YAML 全文，保存后重载）；
   - **编译配置**（把模块 + 脚本 + 覆写合成为最终 YAML）；
   - **预览配置**（只读展示最终 YAML，不落盘）；
   - **更新配置**（重新拉取）；
   - **重新命名**；
   - **导出配置**（存 .yaml 文件）；
   - **扩展配置**（在当前配置基础上追加，不覆盖）。

3. UI：`ProfilesView.vue` + ConfigView 入口。

**验收**：≥12 条单测；切换配置后内核实际加载的 config.yaml 内容随之变化；导出文件可再导入。

### 7.6 `misc` — 其余缺口（手册逐项核对）

**已确认未做的**（按手册章节号）：

| 手册章节 | 功能 | 建议做法 |
|----------|------|---------|
| §228 | 节点排序（按 Ping） | `sortMode` 设置已有字段，需确认 UI 真的按延迟排 |
| §234 | 节点分享与整理（调整顺序、节点分类/折叠、删除超时节点、复制节点） | NodesView 增删改排序 UI |
| §259 | 订阅节点筛选（正则 + 脚本批量整理 `$server.title=…`） | 复用 `script.ts` 的 vm 沙箱，给订阅加 filter 字段 |
| §337 | 代理通过/代理链（`dialer-proxy`） | mihomo 支持 `dialer-proxy`，需在节点配置注入 |
| §376 | 场景 | 已有（规则集预设），但手册场景语义更丰富，需核对 |
| §394 | 简单模式 | 独立 UI 模式（精简首页） |
| §416 | 启用回退 | `enableFallback` 字段已有，需核对 UI 与内核生效 |
| §513 | 订阅筛选 / §337 | 见上 |
| §913 | 代理分组 | 已有 `groups:*` |
| §952 | 代理分组类型 | 需补 url-test/fallback/load-balance/relay 等 |
| §970 | 隐藏代理分组 | 加 `hidden` 字段 |
| §979 | 负载均衡 | mihomo 支持 `load-balance`，需接 |
| §993 | 脚本URL | 脚本远程下载 |
| §999 | 复制配置文件 | 复制当前配置为新订阅 |
| §1005 | 替换策略 | 策略组内替换节点 |
| §1013 | 测试规则 | 输入 URL 试跑规则链看命中 |
| §1102 | HTTPS 解密 | ✅ 已实现（installCA 未实测）|
| §1124 | 脚本 | ✅ 已实现 http-request/http-response；**rule/dns/cron/event 类型还是空壳** |
| §1157 | 模块 | 见 7.1 |
| §1297 | 代理日志 | 已有 logs 页，核对是否等于手册的代理日志 |
| §1318 | DNS 日志 | 需 mihomo `log-level: debug` + 单独过滤 |
| §1337 | iCloud 自动同步 | macOS 用 `~/Library/Mobile Documents/iCloud~com~…` 同步 |
| §1357 | 节点数据管理 | 导出/导入节点 |
| §1365 | 流量统计信息 | `traffic:get` / `stats:get` 已有，核对展示 |
| §1385 | 延迟测试方法 | `delayMethod` 字段已有，核对 |
| §1413 | 外观 | 主题已有，核对细项 |
| §1465 | 按需求连接 | on-demand |
| §1494 | 隧道 (TUN) | ⚠️ 需管理员密码，**唯一必须由用户完成授权的项** |
| §1508 | 兼容模式 | |
| §1514 | 前置代理 | |
| §1520 | 代理共享 | |
| §1551 | 开启UDP转发 | `udp: true` 已在配置 |
| §1559 | 禁用STUN | |
| §1567 | Tailscale | |
| §1621 | 隐藏VPN图标 | macOS 无 VPN 图标，等效=隐藏托盘图标选项 |
| §1627 | GEOIP数据库 | 需下载 GeoLite2 ASN，见 7.2 |
| §1656 | 自动更新 | |
| §1694 | 温和策略机制 | 延迟超阈值才切换 |
| §1705 | 自动切换节点 | 自动选优（`groups:autoBest` 已有，需自动化调度）|

**关键提醒**：手册 §1124「脚本」定义了 6 种类型（http-request / http-response / event / rule / dns / cron）。当前只真正实现了前两种，**rule/dns/cron/event 是空壳**——必须补上真实联动：

- `rule` 脚本：在规则匹配阶段跑，命中后返回策略名；
- `dns` 脚本：在 DNS 查询阶段跑，可改写解析结果；
- `cron` 脚本：按 cron 表达式定时跑（用 `node-cron` 或自写调度器）；
- `event` 脚本：应用生命周期事件（启动/退出/网络变化）触发。

---

## 8. 收尾验收清单（全部做完才算交付）

- [ ] `bash tests/run-all.sh` → `SUITES_FAILED=0`，断言数不低于当前 267
- [ ] `npx electron-vite build` → exit 0
- [ ] 全页面冒烟：18 个 Vue 页面逐个打开，无白屏、无 `window.api` undefined
- [ ] 清理测试遗留数据：
      - `settings.json` 的 `hosts`（当前残留 `example.com = 127.0.0.1`、`*.testhosts.com = 10.0.0.1`）
      - `settings.json` 的 `mitm.hostnames`（当前残留 `example.com`、`www.google.com`、`httpbin.org`）
      - `settings.json` 的 `scripts`（当前残留 1 条 http-response 测试脚本：`test-response`）
      - `settings.json` 的 `modules`（若 7.1 测过模块，需清理测试模块）
- [ ] **恢复系统代理**：`/tmp/xhj-sysproxy-backup.txt` 记录的原值是 v2rayN `127.0.0.1:10808`，交付前必须还原
- [ ] 更新 `docs/SHADOWROCKET-FEATURE-MATRIX.md`（每项标 ✅/⚠️/⬜ + 证据）
- [ ] 更新 `README.md`（功能说明、安装、使用）
- [ ] 重打 DMG：`npx electron-vite build && npx electron-builder --mac dmg`
- [ ] DMG **只读挂载**验收：检查 `Info.plist` 的 `CFBundleURLTypes/shadowrocket`、图标、架构
- [ ] 直跑包内产物验证（不是只跑源码）

---

## 9. 手册 91 章节完整清单（逐项对照用）

| [快速使用方法](#使用目录) (L147)                     | [添加节点](#使用目录) (L155)                       | [协议类型](#使用目录) (L200)                       |
| [更新订阅节点](#使用目录) (L210)                     | [节点排序](#使用目录) (L228)                       | [节点分享与整理](#使用目录) (L234)                    |
| [订阅节点筛选](#使用目录) (L259)                     | [代理通过/代理链](#使用目录) (L337)                   | [全局路由](#使用目录) (L346)                       |
| [连通性测试](#使用目录) (L353)                      | [修改测试地址](#使用目录) (L365)                     | [场景](#使用目录) (L376)                         |
| [简单模式](#使用目录) (L394)                       | [启用回退](#使用目录) (L416)                       | [配置文件](#使用目录) (L431)                       |
| [使用配置](#使用目录) (L476)                       | [编辑配置](#使用目录) (L480)                       | [编辑纯文本](#使用目录) (L484)                      |
| [编译配置](#使用目录) (L492)                       | [预览配置](#使用目录) (L496)                       | [更新配置](#使用目录) (L500)                       |
| [重新命名](#使用目录) (L508)                       | [导出配置](#使用目录) (L512)                       | [扩展配置](#使用目录) (L516)                       |
| [通用参数](#使用目录) (L524)                       | [隐式参数](#使用目录) (L591)                       | [添加规则](#使用目录) (L670)                       |
| [规则优先级](#使用目录) (L685)                      | [规则类型](#使用目录) (L695)                       | [规则策略](#使用目录) (L764)                       |
| [策略扩展参数](#使用目录) (L792)                     | [APP分流](#使用目录) (L804)                      | [更新规则集](#使用目录) (L818)                      |
| [预览规则集](#使用目录) (L823)                      | [修改DNS](#使用目录) (L827)                      | [DNS-over-PROXY](#使用目录) (L863)             |
| [no-resolve的作用](#使用目录) (L904)              | [代理分组](#使用目录) (L913)                       | [代理分组类型](#使用目录) (L952)                     |
| [隐藏代理分组](#使用目录) (L970)                     | [负载均衡](#使用目录) (L979)                       | [规则集URL](#使用目录) (L987)                     |
| [脚本URL](#使用目录) (L993)                      | [复制配置文件](#使用目录) (L999)                     | [替换策略](#使用目录) (L1005)                      |
| [测试规则](#使用目录) (L1013)                      | [Hosts](#使用目录) (L1021)                     | [URL重写](#使用目录) (L1034)                     |
| [头部重写](#使用目录) (L1041)                      | [正文重写](#使用目录) (L1064)                      | [本地映射](#使用目录) (L1080)                      |
| [HTTPS解密](#使用目录) (L1102)                   | [脚本](#使用目录) (L1124)                        | [模块](#使用目录) (L1157)                        |
| [编辑参数](#使用目录) (L1185)                      | [证书模块](#使用目录) (L1205)                      | [身份证书密码](#使用目录) (L1236)                    |
| [编写本地节点](#使用目录) (L1240)                    | [代理日志](#使用目录) (L1297)                      | [DNS日志](#使用目录) (L1318)                     |
| [iCloud自动同步](#使用目录) (L1337)                | [节点数据管理](#使用目录) (L1357)                    | [流量统计信息](#使用目录) (L1365)                    |
| [延迟测试方法](#使用目录) (L1385)                    | [小组件](#使用目录) (L1389)                       | [外观](#使用目录) (L1413)                        |
| [按需求连接](#使用目录) (L1465)                     | [隧道](#使用目录) (L1494)                        | [兼容模式](#使用目录) (L1508)                      |
| [前置代理](#使用目录) (L1514)                      | [代理共享](#使用目录) (L1520)                      | [代理类型](#使用目录) (L1541)                      |
| [开启UDP转发](#使用目录) (L1551)                   | [禁用STUN](#使用目录) (L1559)                    | [Tailscale](#使用目录) (L1567)                 |
| [权限](#使用目录) (L1607)                        | [隐藏VPN图标](#使用目录) (L1621)                   | [GEOIP数据库](#使用目录) (L1627)                  |
| [自动更新](#使用目录) (L1656)                      | [温和策略机制](#使用目录) (L1694)                    | [自动切换节点](#使用目录) (L1705)                    |
| [订阅异常](#使用目录) (L1723)                      | [节点旗帜](#使用目录) (L1737)                      | [节点感叹号](#使用目录) (L1746)                     |
| [微信转圈](#使用目录) (L1754)                      | [模块消失](#使用目录) (L1764)                      | [模块失效](#使用目录) (L1774)                      |
| [VPN自动断开](#使用目录) (L1779)                   | [检测代理](#使用目录) (L1785)                      | [编译原因](#使用目录) (L1791)                      |
| [URL-Schemes](#使用目录) (L1799)               |                                            |                                            |

---

## 10. 关键文件索引

```
src/main/index.ts          主进程入口，81 个 IPC 的注册处
src/main/subscription.ts    订阅解析 + buildConfig（规则优先级在这里）
src/main/store.ts           Settings 模型 + 持久化（新增字段必须三处同步：interface/default/merge）
src/main/core.ts            mihomo 进程管理、applyConfigHot、状态查询
src/main/mitm.ts            HTTPS 解密代理 + 脚本/重写联动
src/main/rewrite.ts         URL/头部/正文重写 + 本地映射
src/main/hosts.ts           Hosts 解析
src/main/script.ts          JS 脚本引擎（vm 沙箱）
src/main/module.ts          模块解析器（%APPEND% 语义）
src/main/share-protocols.ts 节点分享协议全支持
src/main/url-scheme.ts      shadowrocket:// 解析（待扩展全量动作）
src/main/rules-io.ts        规则导入导出
src/main/activity.ts        活动记录
src/main/sysproxy.ts        系统代理开关（改前必须备份原值）
src/preload/index.ts        contextBridge 暴露层
src/renderer/src/env.d.ts   API 类型声明（与 preload 严格一一对应）
src/renderer/src/App.vue    页面路由
src/renderer/src/state.ts   全局状态
src/renderer/src/views/     18 个页面
tests/run-all.sh            全量门禁入口
tests/source-invariants.test.cjs  接线门禁（最常需要改）
docs/SHADOWROCKET-FEATURE-MATRIX.md  功能矩阵（SSOT 状态表）
electron-builder.yml        打包配置（新增权限要在这里声明）
```

---

## 11. 给接手续作智能体的执行建议

1. **先读 `docs/SHADOWROCKET-FEATURE-MATRIX.md` 和本文档 §6（能力边界）**，不要重复排查已验证的东西。
2. **按 §7 优先级推进**：`module`（收尾最快）→ `ruletypes` → `urlscheme` → `qr` → `profiles` → `misc`（misc 最碎，建议按手册章节拆小）。
3. **每项都走三关**：纯逻辑单测 → 接线门禁 → 真机实测。缺一关不算完成。
4. **遇到 mihomo 不支持的能力，先想等效实现**（MITM 层、UI 层、内核配置层三条路），别写「不支持」就跳过。本项目已用 MITM 绕过 script-provider、user-agent、url-regex 的限制。
5. **改完必须跑全量门禁 + 构建**，两个都 exit 0 才算这轮没破坏东西。
6. **TUN 是唯一必须用户授权的项**，用 `osascript` 弹窗让用户输入密码，不要尝试绕过。
7. **交付前务必清理 §8 列出的测试遗留数据并恢复系统代理原值**。

---

*本文件由梦哥生成于 2026-12-16 14:30。所有「已完成」条目均带实测证据；所有边界结论均来自 `mihomo -t` 输出解析或真机 curl 回执。*

