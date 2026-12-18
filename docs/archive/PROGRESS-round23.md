# 第 23 轮进度：订阅节点筛选 / 批量整理 / 代理链赋值

对齐手册 §订阅节点筛选（`/tmp/xhj-sr-repo3/README.md` 259–337 行）与代理通过/代理链。

## 实现

- `src/main/subscription.ts`：`Subscription.filter` 字段；`applySubFilter`（正则模式 + `$server` vm 脚本模式）；`subProxies` 统一给 `rebuildAll` 和 `proxyMeta` 使用。
- `src/main/index.ts`：`sub:setFilter`（试跑校验→落库→`applyConfigHot`）；`sub:nodes`/刷新/全部更新/自动更新节点数均应用筛选。
- `src/preload/index.ts`、`src/renderer/src/env.d.ts`：`setSubFilter` 桥接与类型。
- `src/renderer/src/views/SubsView.vue`：订阅菜单新增「过滤」，弹窗 `aria-label="订阅筛选规则"`，保存按钮 `aria-label="保存订阅筛选"`；订阅行展示「筛选：…」。

## 三关证据

1. **纯逻辑单测**：`tests/sub-filter.test.cjs` 13 断言全绿：
   - 手册四种正则：`A|B`、`/^((?!(A|B)).)*$/`、`/(?=.*(A))^(?=.*(B))^.*$/`、空筛选；
   - 非法正则抛「筛选正则无效」；
   - `$server.title` 加前缀、关键词替换、按 `host` 补标题、`return false` 过滤；
   - `reserved` / `mux`(→smux) / `chain`(→dialer-proxy) 映射；
   - `rebuildAll` 的 config.yaml 不含被过滤节点且 `proxyCount=2`；
   - `proxyMeta` 应用脚本改名；
   - main/preload/env/SubsView 接线。
2. **接线门禁**：`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=383`；`npx electron-vite build` exit 0。
3. **真机 CDP**：
   - 新增临时订阅「过滤测试临时订阅」4 节点（F-香港 01 / F-日本 01 / F-美国 01 / F-新加坡 01）。
   - UI：首页右上角 + → 订阅页 → 该行 ••• → 过滤 → 填 `/(?=.*(F-))^(?=.*(香港|日本)).*$/` → 保存：
     `{"toast":"筛选已保存，保留 2 个节点","filterOpen":false,"rowText":"过滤测试临时订阅\n2 个节点 · ...\n筛选：/(?=.*(F-))^(?=.*(香港|日本)).*$/...","stored":{"filter":"...","nodeCount":2},"proxyNames":["F-日本 01","F-香港 01"]}`。
   - 脚本模式：`setSubFilter` 传 `$server.title='S-' + $server.title` → `{"f":{"ok":true,"nodeCount":2,"proxyCount":468},"names":["S-F-美国 01","S-F-香港 01"]}`。
   - 非法正则：`/[bad/` → 抛出 `筛选正则无效：Invalid regular expression...`，已存筛选不变。
   - 清空筛选 `nodeCount=4` → 删除临时订阅；`subscriptions.json`、`settings.json` 与操作前备份逐字节 JSON 相等；最终订阅 3 个（sub.example.com 11 / blog.example.net 452 / 本地节点 3）。
   - 清理：测试 app/内核已停，7897/7898/9090 无监听，10808 仍 xray，`scutil --proxy` 仍 10808。

## 备注

- 正则模式不会改节点名，节点右键编辑/删除/复制全部可用；脚本改名后节点列表与配置名一致，但 `findNodeTarget` 仍按原始节点名定位，后续可把节点编辑操作改为按 `subProxies` 名称定位。
