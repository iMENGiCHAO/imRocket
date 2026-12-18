# 红队 A 复核报告：四个新 IPC（M1~M9 / I1~I10 / 疑点 1-3）

审查对象：`xiaohuojian` 当前工作区（`src/main/index.ts` 1542 行，round24 版本）
审查方式：只读代码审查 + `/tmp` 隔离副本动态实测（隔离 userData、独立 CDP 端口 9350-9353、未启真实 mihomo、未改系统代理）
生产代码改动：**0**（仅新增本报告文件）
门禁基线：`bash tests/run-all.sh` → `SUITES_FAILED=0  ASSERT_TOTAL=441`（2026-12-17 01:15 fresh 运行，exit 0；`source-invariants PASS=61` 为本次加固后新增 1 条断言，其余增量来自并行 agent 的 `rule-test`/`crash-sysproxy` 套件）

## 一、问题清单（按严重度）

### P1-1 删除/改名节点后策略组留悬空引用（违反 I5）
- 位置：`src/main/index.ts:1134-1139`（改名只同步 `settings.folders` 中**精确等于**旧名的项）、`src/main/index.ts:1185-1191`（删除只清理 `settings.folders`）
- 缺口：`settings.groups[].members` 与订阅 YAML 的 `proxy-groups[].proxies` 都没有同步
- 实测（当前源码隔离构建）：把 `RT-SS2022` 改名为 `RT-SS2022-RENAMED` 后，`groups.members` 仍为 `['RT-SS2022','RT-HY2','DUP-1']`、订阅 `BASE-GROUP.proxies` 仍是 `['RT-SS2022','RT-HY2','DUP-1']`；再删除 `RT-HY2` 后两处仍引用 `RT-HY2`
- 期望：改名/删除后所有策略组成员与订阅 `proxy-groups` 同步改名/剔除，配置不得引用不存在的节点
- 实际：配置里保留不存在的节点名 → mihomo 侧策略组报错/整份配置失效（I5 明列后果）

### P1-2 节点变更先落盘再热重载：IPC 报失败但数据已改（非原子）
- 位置：`src/main/index.ts:1089-1092`（`saveSubContent(subs)` 先写盘，再 `await applyConfigHot()`）、`src/main/index.ts:246-274`（`applyConfigHot` 失败只回滚 `config.yaml`，不回滚 `subscriptions.json`）
- 实测（隔离副本恢复生产分支：`applyConfigHot` 内核未运行时走 `startCore()`）：`nodes:update({name:'RT-ATOMIC',patch:{name:'RT-ATOMIC-RENAMED'}})` → IPC **rejected**：`Error: 内核二进制不存在 ...`；同一时刻 `subscriptions.json` 已写成 `RT-ATOMIC-RENAMED`，`config.yaml` 也已重写
- 生产等价失败点：配置校验失败 / 热重载失败（`applyConfigHot` 的 `throw` 分支）同样发生在落盘之后
- 期望：副作用失败时数据与返回一致（要么整体回滚，要么返回成功）
- 实际：调用方看到失败，数据已被改写，无法重试或回退

### P1-3 `nodes:removeMany([])` 返回 `proxyCount:0`，与真实节点数矛盾
- 位置：`src/main/index.ts:1167`（空集合直接 `return { ok:true, removed:0, proxyCount:0 }`）
- 实测：实际节点数 10 时，`removeNodes([])` → `{ok:true,removed:0,proxyCount:0}`；非空删除才走 `rebuildAll(...).proxyCount`（`src/main/index.ts:1194`）
- 期望：返回值反映当前真实节点数
- 实际：UI/自动化若信任 `proxyCount` 会显示 0 节点

### P1-4 分享链接丢协议关键字段（SS plugin / HY2 端口跳跃）
- 位置：`src/main/subscription.ts:515-517`（SS 只输出 `cipher:password@server:port`）、`src/main/share-protocols.ts:154-161`（hysteria2 只输出 sni/insecure/obfs）
- 实测（当前源码）：`RT-SS2022` 源节点含 `plugin: obfs` + `plugin-opts{mode:http,host:bing.com}`，分享 URI 为 `ss://MjAyMi1ibGFrZTMtYWVzLTEyOC1nY206QUFBQUFBQUFBQUFBQUFBQUFBQUFBQT09@ss.example.test:443#RT-SS2022`（无 plugin）；`RT-HY2` 源节点含 `ports: 10000-10100`，URI 为 `hysteria2://hy-pass@hy2.example.test:443?sni=...&obfs=salamander&obfs-password=obfs-pass#RT-HY2`（无 ports）
- VLESS Reality 正常：`flow`、`pbk`、`sid` 都在 URI 里
- 期望：分享链接与节点等价（obfs/端口跳跃丢失后节点不可用）

### P1-5 内核崩溃不恢复系统代理（I3）
- 位置：`src/main/core.ts:166-175`（`child.on('exit')` 只通知 + 2 秒后重启，**没有** `setSysProxy(false)`）；`setSysProxy(false)` 只出现在退出清理 `src/main/index.ts:1506` 与用户手动关闭 `src/main/index.ts:816-824`
- 判定：代码路径反例。内核崩溃窗口内系统代理仍指向已死的 127.0.0.1:7897 → 整机断网（契约里标注「最严重」）
- 说明：未做动态复现，因为动态复现必须改本机系统代理（本轮红线禁止），故只给代码级反例

### P2-1 `nodes:removeMany(number|object)` 抛未结构化 TypeError（I10 口径）
- 位置：`src/main/index.ts:1166` `(names || []).map(String)`
- 实测：`removeNodes(123)` / `removeNodes({})` → rejected `TypeError: (names || []).map is not a function`；主进程未崩，其它输入（null/undefined/数组/空串）均安全返回
- 期望：畸形输入返回结构化错误

### P2-2 `sub:updateMeta` 接受并落盘 1MB+ 名称（M2「快速拒绝」不成立）
- 位置：`src/main/index.ts:664-673`（无长度上限）
- 实测：1,048,577 字符名称被接受并持久化，回读一致，耗时 152ms；同名 1MB 输入在 `nodes:duplicate/update/removeMany` 均安全拒绝或无副作用

### P2-3 MITM 证书安装失败不会把 MITM 关掉（I4 口径）
- 位置：`src/main/index.ts:400-410`（`mitm:installCA` 失败只返回 `{ok:false}`，不动 `s.mitm.enable`）；对照 `src/main/index.ts:354-360`（`mitm:start` 失败会回滚 enable）
- 判定：代码级缺口——「证书没装上但 MITM 已开」= 半开态

### P2-4 导出函数死代码门禁是文本匹配，可被注释/字符串绕过（2026-12-17 已修：门禁加固 + 防回归断言，见第九节）
- 隔离注入（复制 `src/` 到 `/tmp`，不改生产代码）：注入 `export function __redteamDeadExport(){return 1}` → 门禁 `P. 导出函数死代码门禁` FAIL、整进程 exit 1
- 仅追加一行注释 `// __redteamDeadExport ...` → 同一条断言 PASS，整进程 **exit 0（PASS=60 FAIL=0）**
- 结论：门禁只统计字面出现次数，注释/字符串即算「已引用」，存在假阴性

### P2-5 `src/main/store.ts` 对象字面量重复 `themeTokens` 键（修法建议见第九节，本轮未改生产代码）
- 位置：`src/main/store.ts:134` 与 `src/main/store.ts:186`（类型声明在 `:102`）
- 证据：`electron-vite build` 每次都报 `[plugin:vite:esbuild] src/main/store.ts: Duplicate key "themeTokens" in object literal`（本次隔离构建 exit 0 但带该警告）

## 二、疑点结论（3 条）

| 疑点 | 结论 | 证据 |
|---|---|---|
| 疑点1 空删除返回 proxyCount=0 | ✅ 成立（见 P1-3） | 实测实际 10 节点、`removeNodes([])` 返回 `proxyCount:0` |
| 疑点2 复制节点丢字段 | ❌ 证伪 | `nodes:duplicate` 为 `{...src, name:newName}`（`src/main/index.ts:1103`），SS2022/HY2/VLESS-REALITY 三类复杂节点复制后字段 diff 为 `[]` |
| 疑点3 改名/删除后引用残留 | ✅ 部分成立 | 「带后缀节点删不掉」证伪：`removeNodes(['DUP2-1'])` → `{ok:true,removed:1}`；但 groups / 订阅 proxy-groups 留悬空引用成立（见 P1-1） |

> 补充：疑点2 的「复制」若指**右键复制链接**，则是另一条真 BUG——SS plugin、HY2 `ports` 丢失（P1-4）。

## 三、M1~M9 畸形输入矩阵（当前源码隔离构建实测）

| # | 结论 | 实测要点 |
|---|---|---|
| M1 | ⚠️ 部分不达标 | null/undefined/数组/空串安全；`removeNodes(123)`、`removeNodes({})` 抛裸 TypeError（P2-1） |
| M2 | ❌ 不达标 | 1MB 名称被 `sub:updateMeta` 落盘（P2-2）；其余入口 157ms 内安全返回 |
| M3 | ✅ | 截断 JSON 安全 reject；100 层嵌套 patch 安全；2000 层为 harness 自身 `JSON.stringify` 上限，不计 IPC 失败 |
| M4 | ✅ | emoji+RTL+零宽+组合字符：订阅名与节点名回读均 `exact:true` |
| M5 | ✅ | 相对路径/绝对路径/`../../` 均未逃逸：sentinel `UNCHANGED`、逃逸目标文件不存在、配置只写隔离 userData |
| M6 | ✅ | `` `touch ...` ``、`$(touch ...)` 未执行（sentinel 不存在），仅作为字面节点名落盘 |
| M7 | ✅ | 5 路并发 `duplicateNode` 全部 fulfilled，生成 5 个互异名字（副本2~副本6），无重名/竞态 |
| M8 | ✅ | 渲染进程 reload 取消响应后，`RT-CANCEL 副本` 已落盘、app 仍存活、`subscriptions.json` 仍是合法 JSON |
| M9 | ✅ | `Uint8Array` 输入：duplicate/update 返回 `{ok:false}`，removeMany 返回 `{ok:true,removed:0}`，updateMeta 安全 reject「订阅不存在」，主进程不崩 |

## 四、I1~I10 硬不变量裁定

| # | 裁定 | 依据 |
|---|---|---|
| I1 订阅更新/删除不丢用户数据 | ✅ | 实测 `removeSub` 后 `settings.json` 字节级未变（folders/groups/sortMode/themeTokens 原样）；`src/main/index.ts:612-661` 不写 settings |
| I2 切配置后系统代理状态/端口正确 | ✅（代码级） | `applyConfToSettings`（`src/main/profiles.ts:185-204`）不改 `sysProxyOn`/`mixedPort`，`profiles:apply`（`src/main/index.ts:1339-1348`）按原端口重启内核；未做动态复现（会改本机代理） |
| I3 内核崩溃必恢复系统代理 | ❌ | `src/main/core.ts:166-175` 崩溃路径不调用 `setSysProxy(false)`（P1-5） |
| I4 证书安装失败必关 MITM | ❌ | `src/main/index.ts:400-410` 失败仅返回 ok:false，MITM 开关保持开启（P2-3） |
| I5 删除节点后策略组不悬空 | ❌ | 实测 groups / 订阅 proxy-groups 保留已删/改名节点（P1-1） |
| I6 重启后 settings 全量恢复 | ✅ | 实测重启后 IPC `getSettings` 与文件两侧 `folders/groups/sortMode/themeTokens` 完全一致 |
| I7 同 URL 重复加订阅不重复 | ✅ | 实测同 URL 连加两次 → `dupUrlCount=1`；`src/main/index.ts:587-590` 按 URL 去重 |
| I8 主题重设不留内联变量 | ✅ | `src/renderer/src/theme.ts:81-87` 对未自定义 token 调 `removeProperty`；当前 `tests/theme.test.cjs` 15 条断言全绿（门禁 `theme PASS=15`） |
| I9 Scheme 处理不留全局状态 | ⚠️ 仅代码级 | `handleSchemeUrl`（`src/main/index.ts`）只向渲染层发事件，无锁/临时文件；`scheme-notify` 门禁 17 条通过，但未做「处理后无残留」动态断言 |
| I10 畸形 IPC 不崩/不挂 | ⚠️ | M1~M9 全量未导致主进程崩溃或挂起；但 `removeMany(number|object)` 抛未处理 TypeError，不符合「安全返回错误」口径 |

## 五、门禁与文档口径

- 最新 fresh 门禁（2026-12-17 01:15）：`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=441`，exit 0；`source-invariants` 由 60 升到 61（本次新增防注释绕过断言，见第九节）
- `docs/PROGRESS-round20.md:11-12` 写「theme 单测 12 断言 / 门禁 366」是当时快照；当前 `tests/theme.test.cjs` 已是 **15** 条、门禁总量 423，文档数字已过期（建议随下一轮更新）
- `docs/SHADOWROCKET-FEATURE-MATRIX.md:169` 同样引用 12 断言，需同步

## 六、未覆盖 / 受限项（诚实声明）

1. I2、I3、I4 的动态复现需要触碰本机系统代理或钥匙串，本轮红线禁止，仅给代码级判定；I3/I4 建议由持有授权的执行方补真机复现
2. TUN 管理员授权弹窗（round24 已知人工项）本轮未触碰
3. I9 只做代码级检查，未写「scheme 处理后无残留」的动态断言
4. 并发结论 M7 仅覆盖 `nodes:duplicate` 单 IPC；其余四个新 IPC 的并发未逐一压测

## 七、隔离与清理

- 动态测试全部在 `/tmp/xhj-redteam-a-cur-20261216-2250` 隔离副本、`--user-data-dir` 指向 `/tmp/.../userdata*`、独立 CDP 端口 9350-9353；未启真实 mihomo，未改系统代理，未写 `~/Library/Application Support/xiaohuojian/`
- 早前一轮隔离曾误用 Electron 默认 userData（`~/Library/Application Support/Electron`，创建时间 2026-12-16 19:40，全部内容均为本轮测试产物），已整目录删除；后续统一改用 `--user-data-dir` 指向 `/tmp` 隔离
- 本轮产物清理（已逐项 `ls/stat` 确认归属后删除）：临时应用进程全部停止（`ps` 无残留、无 mihomo 进程）；`/tmp/xhj-redteam-a-20261216-1925`、`/tmp/xhj-redteam-a-cur-20261216-2250`、`/tmp/xhj-redteam-a-gate-20261216` 与三个 sentinel 文件删除，复查均 ENOENT；端口 19090/9335-9353 无监听；`~/Library/Application Support/Electron`（本轮误用默认 userData 产生，内容全为本轮测试数据）整目录删除
- 系统代理复核：`scutil --proxy` 仍为 HTTP/HTTPS → 127.0.0.1:10808（用户 v2rayN），本轮从未调用 `setSysProxy`
- `~/Library/Application Support/xiaohuojian/` 本 Agent **未写入**：该目录 2026-12-16 20:19-20:20 的 mtime 变动来自其它并行 agent 的真机 CDP 测试，本 Agent 的应用一律使用 `--user-data-dir=/tmp/...`

## 八、建议修复顺序

1. P1-5（内核崩溃恢复系统代理）——整机断网风险最高
2. P1-2（节点变更原子性：先校验/热重载成功再落盘，或失败回滚 `subscriptions.json`）
3. P1-1（改名/删除同步 groups + 订阅 proxy-groups）
4. P1-3 / P1-4（返回值口径、分享链接字段等价）
5. P2-1 / P2-2（结构化错误、名称长度上限）、P2-3（证书失败强制关 MITM）、P2-4（死代码门禁改 AST/正则去注释）、P2-5（删重复键）

## 九、追加指派（2026-12-17）：P2-4 门禁加固 + P2-5 修法建议

### 9.1 P2-4 已修（只动 `tests/source-invariants.test.cjs`，未碰生产 `src/`）

- 改动：`tests/source-invariants.test.cjs` 的 P 段改为先剥注释/字符串再统计引用，新增 `stripCommentsAndStrings()`（逐字符状态机：code / line / block / sq / dq / tpl）与 `collectDeadExports(corpus, declFiles)`
- 新增断言：`死导出门禁：注释 / 字符串里提到 export 名不算引用（防注释绕过）` —— 用三组合成语料锁死语义：注释提及→必须判死、字符串提及→必须判死、真实调用→不得误报
- 隔离注入矩阵（`/tmp` 副本，跑同一门禁文件）：

| 场景 | 期望 | 实测 |
|---|---|---|
| A 未注入 | 绿 | exit 0，`PASS=61 FAIL=0` |
| B 注入 `export function __redteamDeadExport(){return 1}` | 红 | exit 1，报 `疑似死导出… zz-probe.ts:__redteamDeadExport` |
| C 注入 + 另一文件里用**注释**提到同名 | 红（旧门禁这里是绿的假阴性） | **exit 1，仍被判死** |
| D 注入 + 另一文件里**真实调用** | 绿（不误报） | exit 0，`PASS=61 FAIL=0` |
| E 把统计逻辑改回旧的纯文本匹配 | 新断言必须变红 | 新断言 FAIL：`注释里的同名 export 被当成真实引用（门禁可被注释绕过）` |

- E 场景证明新断言不是摆设：回退实现即红，不会被"顺手改回文本匹配"绕过
- 副作用核查：用加固后的扫描器重扫当前仓库 `src/main` 全部 `export function`，**死导出列表为空**，因此加固不会把现有门禁打红

### 9.2 P2-5 最小修法建议（不改生产代码，仅给方案）

- 现状：`src/main/store.ts` 的 `DEFAULTS` 对象里 `themeTokens: {},` 出现两次 —— **`:134`**（紧跟 `folders: [],`）与 **`:186`**（紧跟 `theme: 'system',`）；接口声明在 `:102`
- 最小修法：**删掉 `:134` 那一行**，保留 `:186`（与 `Settings` 接口里 `theme` → `themeTokens` 的顺序一致，可读性最好）；改动量 1 行
- 运行时影响：**无**。两处字面量都是同一个空对象 `{}`；JS 对象字面量重复键本来就"后值覆盖前值"，最终 `DEFAULTS.themeTokens` 仍是 `{}`。`loadSettings()`（`src/main/store.ts:196`）的 `{ ...DEFAULTS, ...raw, dns, tun, mitm, frontProxy }` 与兜底 `JSON.parse(JSON.stringify(DEFAULTS))`（`:219`）行为不变；`:215` 的 `merged.themeTokens` 清洗分支不受影响
- 唯一可观察差异（纯文本级）：对象键首次插入位置会从 `folders` 之后挪到 `theme` 之后，`saveSettings` 落盘的 `settings.json` 里 `themeTokens` 的**键顺序**会变（JSON 键序无语义，读取用 `merged.themeTokens` / `raw.themeTokens` 覆盖，值完全相同）
- 若希望 `settings.json` 文本顺序也完全不变，则改删 `:186`、保留 `:134`（代价是 DEFAULTS 里 `themeTokens` 与 `theme` 不相邻）；二者功能等价，取舍只是可读性 vs 文本顺序
- 验证（隔离副本，`node_modules/.bin/esbuild`）：未删 → `▲ [WARNING] Duplicate key "themeTokens" in object literal`，并明确指出 `186` 为重复键、`134` 为原始键；删掉 `:134` 后 **exit 0 且无该告警**
- 已核查现有测试对 `themeTokens` / `loadSettings` 的依赖：`tests/theme.test.cjs:129` 只断言渲染层 `setSettings({ themeTokens: tokens })` 接线，无任何用例比较 `settings.json` 的键顺序或默认值文本
