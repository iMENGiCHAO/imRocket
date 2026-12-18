# 第 24 轮进度：简单模式 / 隐藏分组 / 禁用 STUN / 前置代理 / 节点代理通过 / DNS 日志

## 实现清单

1. **简单模式**（手册 §简单模式）：`settings.simpleMode`，`buildConfig` 把 `PROXY` 生成 `url-test`（600s、tolerance 0），不再生成 `AUTO`；`RouteView.vue` 开关。
2. **隐藏代理分组**（§隐藏代理分组）：`settings.hiddenGroups`；`GroupsView.vue` 每组「隐藏」按钮 + 「已隐藏分组」列表可恢复。
3. **禁用 STUN**（§禁用STUN）：`settings.disableStun`；配置规则头部写 `DST-PORT,3478/5349/19302/19303,REJECT`；`SettingsView` 开关。
4. **前置代理**（§前置代理）：`settings.frontProxy`（socks5/http + server/port/username/password）；生成 `⛓ 前置代理` 节点并给所有节点写 `dialer-proxy`；`SettingsView` 完整表单。
5. **节点代理通过/代理链**（§代理通过/代理链）：`settings.proxyChains`；IPC `nodes:setChain` 校验自链/不存在；`NodesView` 右键「代理通过」弹层。
6. **DNS 日志**（§DNS日志）：新增 `src/main/dnslog.ts`，`streams.ts` 采集连接域名并异步解析；`dnslog:get/clear` IPC；`DnsLogView.vue` + `DataView` 入口与开关。

## 三关证据

- **纯逻辑单测**：`tests/parity-batch.test.cjs` 6 断言全绿（配置精确断言：PROXY url-test/无 AUTO、4 条 STUN 规则、前置代理字段与 `dialer-proxy`、节点链、DNS 服务器解析/域名校验、失败回退、全部接线）。`tests/run-all.sh` 已登记 `parity-batch`。
- **接线门禁**：`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=403`；`npx electron-vite build` exit 0。
- **真机 CDP**：
  - 临时订阅 2 节点 B-N-A/B-N-B → `addSub ok proxyCount 468`。
  - 简单模式 + STUN → `/proxies.proxies.PROXY.type = URLTest`，无 AUTO；`config.yaml` 4426-4429 行 4 条 `DST-PORT,...,REJECT`。
  - `setNodeChain` 返回 `{"ok":true,"name":"B-N-A","via":"B-N-B","proxyCount":468}`，`config.yaml` 3942 行 `dialer-proxy: B-N-B`；自链/不存在节点分别报中文错误。
  - 前置代理 → `config.yaml` 34 行 `⛓ 前置代理` (socks5 127.0.0.1:1080)，节点均 `dialer-proxy: ⛓ 前置代理`，内核 `running:true`。
  - DNS 日志 → `curl --proxy 127.0.0.1:7897 https://example.com` 返回 200，`getDnsLogs` 返回 `{enabled:true,count:1,entries:[{ts:...,domain:"example.com",result:"104.20.23.154",ms:112,server:"system（备用）"}]}`。
  - 测后已停 app/内核、恢复 `settings.json`/`subscriptions.json` 备份：`settings restored=True`，订阅 3 个（11+452+3 节点）；7897/7898/9090 无监听，10808 仍 xray，系统代理仍 10808。

## 已知边界

- DNS 日志当配置里只有 DoH/DoT 名称服务器时会退回系统 DNS，记录中标注 `system（备用）`。
- 前置代理开启后所有节点（含链式设置的节点）`dialer-proxy` 被前置代理覆盖，这是按要求“所有流量先经过前置代理”。
- TUN 管理员授权弹窗仍需真机人工验证；On-Demand/Tailscale/iCloud/小组件/VPN 图标为 iOS 平台能力；覆写与配置编译预览尚未实现。
