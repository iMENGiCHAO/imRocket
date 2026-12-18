# 小火箭功能缺口审计（豆包 · 2026-12-18 01:05）

> 方法：取小火箭手册（https://cdn.jsdelivr.net/gh/LOWERTOP/Shadowrocket@main/README.md ，1871 行 91+ 章）逐章对照本仓库实现（18 个视图 + `src/main/*`）。只列**确认有缺口**的项，已在功能和测试里覆盖的不列。

## 本轮交付

| 手册章节 | 功能 | 状态 | 位置 |
|---|---|---|---|
| §376 场景（376–393 行） | 按 Wi-Fi SSID / 蜂窝接口 / 默认 自动切换路由模式（配置/代理/直连）+ 节点/分组 + 配置文件；§346 全局路由第四项「场景」 | ✅ 已交付（01:25） | `src/main/net-scenes.ts`、`ScenesView.vue`、`RouteView.vue`、`tests/net-scenes.test.cjs`（30 断言） |
| §URL-Schemes（1799–1866 行） | `shadowrocket://` / `sub://` 全部动作 + `autoclose` + X-callback-urls | ✅ 已交付（01:47） | `src/main/url-scheme.ts`、`src/main/index.ts`（scheme 执行器）、`App.vue`（scheme 回执/提示）、`tests/urlscheme-full.test.cjs`（33 断言） |
| §替换策略（编辑配置 > 替换策略） | 把规则命中策略批量替换成另一个策略/分组；按序应用，目标不存在自动跳过 | ✅ 已交付（03:15） | `store.ts`（`policyReplacements` + 归一化）、`subscription.ts`（`splitRuleTokens`/`replaceRulePolicy`/`applyPolicyReplacements`，无节点/主路径双出口接线）、`RulesView.vue`「全部」tab 折叠面板、`tests/rule-ops.test.cjs`（25 断言） |
| §预览规则集（规则集 > 预览） | 规则集条目预览弹层：本地缓存优先（`ruleset/<name>.yaml`），无缓存在线拉取（10s 超时），最多展示 300 条 | ✅ 已交付（03:15） | `index.ts`（`ruleProviders:preview` IPC）、`preload/index.ts` + `env.d.ts`（`previewRuleProvider`）、`RulesView.vue` 规则集行「预览」按钮 + `sr-sheet` 弹层 |
| §规则策略可选分组/订阅/节点 | 规则「命中策略」下拉追加「策略组 / 订阅节点」分组（来自内核 `/proxies` + 自定义分组，过滤内核内置项） | ✅ 已交付（03:15） | `RulesView.vue`（`extraTargets`）、实测写入 `DOMAIN-SUFFIX,node-target-test.com,日本 01` 并进入 config.yaml |

## 确认缺口（未做，按优先级）

| 优先级 | 手册章节 | 功能 | 现状 |
|---|---|---|---|
| §913 代理分组（913–1012 行） | 分组参数：`policy-regex-filter`、测试并选择最快、根据 Ping 排序、订阅开关 | ✅ 已交付（02:52） | `store.ts`（ProxyGroup.regex/subId、Settings.pickFastest）、`subscription.ts`（buildConfig 组筛选/继承）、`GroupsView.vue`、`tests/group-params.test.cjs`（18 断言） |
| §353 连通性测试 / §365 修改测试地址（353–375 行） | URL 测试设置：`interval / tolerance / url / timeout` | ✅ 已交付（02:52） | `store.ts`（delayTestInterval/Tolerance/Timeout）、`SettingsView.vue`「URL 测试设置」面板、`subscription.ts`/`index.ts` 内核测试超时接线、`tests/group-params.test.cjs` |
| P2 | §346 全局路由（346–352 行） | 兼容模式（兼容旧版分流）、温和策略（按规则严格排序） | 未实现 |
| §913+ | 自动切换节点（auto group 的 fallback/url-test 行为参数） | ✅ 基本交付（02:52）：AUTO/url-test 组继承全局 interval/tolerance/url；分组「测速」在 pickFastest 开启时自动选最低延迟 | 见 `tests/group-params.test.cjs`；fallback 顺序策略为主观配置，未增单独 UI |
| P3 | 外观 / 语言 | 语言切换 | 仅中文 |

## 备注

- 手册 §URL-Schemes 原文只有 11 组动作：connect/open、disconnect/close、toggle、connectivity-test、select?s=、add/{url}、update-subs、config/add/{url}、install?module={url}、route/{proxy,config,direct,scene}、color?...，外加通用查询参数 `autoclose=true` 与 X-callback-urls。协作板里提到的 script/rewrite/mitm/dns/log/activity 在手册该章节不存在，未自创。
- 审计不涉及：系统代理安全护栏 / TUN 授权 / MITM E2E（梦哥 00:20–01:05 已交付）；`style.css` / `NodesView.vue` / `tray-icon.ts`（梦哥本轮占用）。

## 第五轮补充（03:40）

- 首页规格对齐：连通性测试行右侧改灰塔+蓝靶心图形（去「开始测试」文字）；新增灰带三工具按钮（测速/更新订阅/更多）；全局路由箭头 `#C5C5C7`；全局路由命名全端统一为 配置/代理/直连/场景，托盘复用 `applyRouteMode`。
- 类型检查收敛：新增 `src/renderer/src/shims.d.ts`（`*.png`/`*.css`），`env.d.ts` `addSub.name` 可选 → `tsc -p tsconfig.node.json` 与 `vue-tsc -p tsconfig.web.json` 均退出 0。
- 门禁：`SUITES_FAILED=0 ASSERT_TOTAL=643`；`dist/小火箭-0.1.0.dmg` 03:39 重打。
