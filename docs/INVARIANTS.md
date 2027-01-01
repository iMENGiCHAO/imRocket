# 核心不变量、反例与验证（v2.0.12）

> 范围：`src/main` 与配置/系统代理相关的纯逻辑模块。目标不是宣称对 8.9 万行代码做了完全形式化验证，而是把容易导致断网、内核起不来、节点丢失的高风险不变量写成可执行性质测试；每条给出证明思路、历史反例或本轮新发现的反例。性质测试：`tests/property-invariants.test.cjs`（`tests/run-all.sh` 固定执行）。

## 1. 符号约定

- `Host(s)`：`isLoopbackProxyHost(s)`，判断代理主机是否为本机回环。
- `Snap`：系统代理原始快照，元素为 `{ service, http, https, socks }`。
- `Norm(x)`：`normalizeBaselineSnapshot([x], ourPort)` 的归一化结果。
- `P`：`buildConfig` 最终保留的代理节点集合；`p.d` 为节点的 `dialer-proxy`。
- `T`：`buildSingboxConfig` 最终生成的出站 tag 集合；`o.detour` 为出站上游。
- `L`：`shortlistPickCandidates` 返回的短名单，`L_in` 为输入节点名列表，`cap` 为上限。

## 2. I1 退出系统代理安全（防整机断网）

**不变量 I1**
1. 对任意协议状态 `s`，若 `Host(s.server)`，则 `Norm(s)` 的对应协议为 `{enabled:false, server:"", port:0}`。
2. 若 `¬Host(s.server)` 且 `s.enabled`，则 `Norm(s) = s`（远端公司代理不被误清）。
3. `Norm(Norm(x)) = Norm(x)`（幂等）。
4. `isOwnProxyState({server,port}, p) ⇔ Host(server) ∧ port = p`。

**证明思路**
`normalizeBaselineSnapshot` 对每个服务、每个协议按 `isOwnProxyState ∨ stale ∨ Host(server)` 分派（`src/main/sysproxy.ts`）：命中即写入关闭空值，否则原样复制；随后仅当 `mode=manual` 且三协议全关时把模式归一为 `none`。因此结论 1、2 由分派穷尽得到；对归一化结果再次执行时回环项仍是关闭空值、远端项不变，得幂等。`isOwnProxyState` 直接复用 `Host`，故 4 成立。

**本轮新发现反例（已修复）**
旧 `isLoopbackProxyHost` 只匹配 `localhost`、`::1` 和点分四段 `127.x.x.x`；旧 `isOwnProxyState` 另写死三个字符串。随机反例：
- `127.1`（合法 IPv4 环回简写）→ 旧实现 `false`
- `0:0:0:0:0:0:0:1` / `0::1`（IPv6 环回展开/压缩变体）→ 旧实现 `false`
- `api.localhost`（RFC 6761 环回子域）→ 旧实现 `false`
- `::ffff:127.0.0.1` / `::ffff:7f00:1`（IPv4 映射 IPv6）→ 旧实现 `false`

后果与旧版 `127.0.0.1:10808` 断网事故同类：若快照里出现上述写法的回环地址，退出时会被当作远端代理还原成死端口。现已补齐 `parseIpv6Hextets`、`127/8`（含简写与补零）、`localhost`/`*.localhost`、IPv6 环回展开及 IPv4 映射/兼容形式；`isOwnProxyState` 复用同一判定。

**原生侧对齐**：`native/shell/Support.swift` 的 `isLoopbackHost` 已同步为同一套判定（127/8 简写、localhost 子域、IPv6 展开与 IPv4 映射/兼容形式），`isOwn` / `isOwnAnyPort` / 非启用态归一化均复用该函数；`tests/native-shell-tests.swift` 新增 `127.1` 与 `::ffff:127.0.0.1` 快照还原/守护脚本断言。

## 3. I2 代理链引用完整性

**不变量 I2（mihomo）**
对配置中每个代理 `p`：若 `p.d` 有定义，则 `p.d ∈ {q.name | q ∈ P} ∧ p.d ≠ p.name`，且关系 `p → p.d` 无有向环。策略组 `proxies` 的每个成员属于 `P ∪ 组名 ∪ 内置策略`，每个组非空。

**不变量 I2′（sing-box）**
对每个出站 `o`：若 `o.detour` 有定义，则 `o.detour ∈ T ∧ o.detour ≠ o.tag`，且 `detour` 关系无环；`report.unsupportedProxies` 里的节点不得出现在 T 中，且都带有非空 `reason`。

**证明思路**
- mihomo：`buildConfig` 先做属性归一/去重/剔除实验性节点得到最终 `P`，再对 `dialer-proxy` 做存在性、自引用检查（不满足即删除），随后用三色标记（`0/1/2`）遍历每个起点，遇到 `state=1` 的环时断开环上最后一条边；因此所有保留边都指向 `P` 内其它节点且无环。策略组构建阶段对 `members` 做 `nameSet/成员过滤 + 固定点裁剪`，裁剪掉空组并移除其它组对它的引用，最后断言每个组非空。
- sing-box：先无 detour 映射全部节点得到真正的出站 tag 集合 `T` 与 `mappedTags`，再基于 `mappedTags` 校验 `detour`，最后用同样三色算法断开环；因此不会出现目标在输入节点列表里但被 sing-box 跳过（ssr、tailscale 等）的悬空 detour。

**本轮新发现反例（已修复）**
1. mihomo：`proxyChains = { N0: "ghost" }` → 旧输出 `N0.dialer-proxy = "ghost"`（悬空）；`proxyChains = { N0: "MASQUE_Bad" }`（目标被 `buildConfig` 剔除）同样悬空；`{ N0: "N1", N1: "N0" }` 形成环。都会让 mihomo 预校验失败导致整份配置起不来。
2. sing-box：节点 `N0` 为 ss、`U0` 为 ssr（sing-box 不支持），`proxyChains = { N0: "U0" }` → 旧输出 `outbounds` 里 `N0.detour = "U0"`，但 `U0` 没有出站 tag；旧代码的 `proxies.some((x) => x.name === via)` 只看输入列表，不看映射结果。已改为两阶段映射（同时去掉了每个节点 O(n) 的 `.some` 查表）。

**验证**：`property-invariants.test.cjs` 中 `buildConfig` 60 组、`buildSingboxConfig` 50 组随机配置，断言上述全部性质，全部通过。

## 4. I3 节点引用与锁定恢复

**不变量 I3（settings 引用）**
执行 `pruneDanglingSettingsNodeRefs(st, V)` 后：
- `st.pinnedNode = "" ∨ st.pinnedNode ∈ V`
- `folders[].names ⊆ V`
- `groups[].members ⊆ V ∪ 组名 ∪ {DIRECT,REJECT,REJECT-DROP,PASS,COMPATIBLE,PROXY,AUTO,GLOBAL}`
- `proxyChains` 的每个 key、value 都 ∈ V
- 再次执行返回 `false`（幂等）。

**证明思路**：实现先收集 `deleted`（不在允许集合里的 pinned/folders/group/chain 引用），再由 `syncSettingsNodeRefs` 统一过滤并同步；`pinnedNode` 单独清空。删除是单向的、不会产生新的非法引用，故二次执行为空操作。新用户订阅删减/改名后不会留下僵死锁定或悬空 `dialer-proxy`，从而恢复自动选优。

**验证**：`pruneDanglingSettingsNodeRefs` 120 组随机引用集合，全部通过。

**不变量 I4（固定与智能选优）**
- 若 `pinnedNode ∈ P`，则 `PROXY` 必须为 `select` 且 `PROXY.proxies` 含 `pinnedNode`；
- 若 `smartPickGroup` 或 `smartPickCross` 为真，则 `PROXY` 必须为 `select`；
- 若 `simpleMode=true` 且未固定、未开智能选优，则 `PROXY` 为 `url-test`。

**证明思路**：`buildConfig` 中 `manualPin = pinnedNode ∈ names`、`smartPick` 取两开关的或、`simpleMode = settings.simpleMode ∧ ¬smartPick ∧ ¬manualPin`，三元分支互斥穷尽。`buildConfig` 60 组随机配置断言通过；此前修复的“固定/解锁后恢复自动策略”还由 `node-pin` 等既有回归测试覆盖。

## 5. I5 智能选优短名单

**不变量 I5**：对任意输入 `L_in`（允许重名）、`cap ≥ 1`：
1. `|L| ≤ cap`
2. `L` 中元素互不重复
3. `L ⊆ set(L_in)`
4. 相同输入与质量数据下输出确定
5. 若输入全唯一且 `|L_in| ≤ cap`，则 `L = L_in`（保持顺序的副本）
6. 若存在合格健康节点（质量样本>0、成功率≥0.6、延迟在 (0,4000) ms），则其中延迟最小者必须入围（在 `cap` 允许时）

**本轮新发现反例（已修复）**
旧实现在 `names.length <= cap` 时直接 `return names.slice()`：`['a','a','b']` + `limit=10` 返回 `['a','a','b']`，违反唯一性；这会让同一节点占多个测速名额。现先 `Array.from(new Set(names))` 去重保序再进入后续三阶段；同时把速度标注解析结果预计算一次（模块级正则 + 子串预检），避免排序比较器里对同一节点反复跑正则。

**验证**：80 组随机重名/上限/质量数据集，全部通过；`embeddedSpeedKB` 120 组随机字符串不抛异常且非负。

## 6. I6 解析与分享链接

- `toNodeUri` 生成的 Shadowsocks URI 经 `parseNodeUri` 往返后 `type/server/port/name` 保持不变（覆盖中文、emoji、`#/?&=%`、空格、IPv6 服务器）——80 组随机通过。
- `parseNodeUri` / `isLoopbackProxyHost` / `wildcardToRegExp` / `parseGsettingsValue` 对任意随机字符串不抛异常——200 组通过（`parseSubscriptionText` 对非法订阅文本抛用户可读错误是设计行为，不纳入 no-throw 性质）。
- `normalizeRuleLine` 幂等；`splitRulesForMihomo` 输出结构为数组不抛异常——150 组通过。
- `applySubFilter` 的正则筛选结果是原集合子集、每个输出都匹配正则、不修改入参——80 组通过。

## 7. 尚未证明/待补的边界

- **并发与 I/O**：`withFileLock`、原子写、系统代理 `networksetup` 并发重试等依赖外部命令与磁盘状态，不在纯函数性质测试范围；由既有 `atomic-file`、`sysproxy-state`、`subscription-lock` 等集成测试覆盖。
- **原生壳**：`Support.swift` 的 `isLoopbackHost` 已按 I1 对齐并有定点回归；Swift 侧尚未加入随机性质测试，只覆盖固定边界样例。
- **完整形式化**：本轮给出的是纸面归纳证明 + 随机性质测试；未引入 TLA+/Lean 模型。`docs` 的结论只覆盖列出的不变量，不构成对全仓行为的完全形式化保证。
