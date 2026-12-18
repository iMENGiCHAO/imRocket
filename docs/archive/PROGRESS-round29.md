# Round 29 — 首页视觉收口 + 伪功能审计修复

## UI（HomeView）
- Hero 统计由三张独立卡片合并为一张 `.hero-stats` 卡，内部 3 列 + 竖分隔线（上传/下载/连接）。
- 快捷入口合并为一张 `.quick-card`（两栏 + 分隔线）。
- 订阅节点卡片间距放大：`sr-subwrap` 14px、`sr-subcard` padding 14px、`sr-nodelist` gap 9/padding 10、`sr-node` min-height 62/padding 12；截图实测通过。

## 伪功能修复（已实证）
1. `autoClearLogs`：`core.ts` 新增 `setCoreExitHook`，内核退出/停止时按设置清空 `coreState.logs`，`main/index.ts` 注册。隔离实例 CDP 实测：开启 autoClearLogs 后停止内核，日志 12 条 → 0 条。
2. 配置「测试规则」：新增纯逻辑 `src/main/rule-test.ts`（DOMAIN/DOMAIN-SUFFIX/DOMAIN-KEYWORD/DOMAIN-WILDCARD/DOMAIN-REGEX/IP-CIDR/DST-PORT/SRC-PORT/PROCESS-NAME/URL-REGEX/USER-AGENT/MATCH；GEOIP/GEOSITE/RULE-SET/ASN/逻辑组合计入 skipped），新增 `rules:test` IPC + preload + env + ConfigView 弹层（输入 host/port/url/UA，展示命中规则/策略/序号/跳过数）。单测 9 断言 + CDP 真实调用通过。
3. 应用 LOGO：开发态与安装态都显式 `app.dock.setIcon`（优先 `process.resourcesPath/icon.png`，回退 `build/icon.png`），`electron-builder.yml` extraResources 增加 `icon.png`；About 面板应用名/版本补齐。

## 门禁
- `bash tests/run-all.sh`：SUITES_FAILED=0，ASSERT_TOTAL=434（新增 rule-test 9 断言）。
- `npx electron-vite build` 通过。
- 真机 CDP：`window.api.testRule({host:'github.com'})` 返回 `{ok:true,matched:true,rule:'MATCH,PROXY',policy:'PROXY',index:2,total:3,skipped:2}`；ConfigView 弹层 UI 实测返回“策略：PROXY / MATCH,PROXY / 第 3 条 / 共 3 条”。

## 仍受平台/权限限制（未虚标）
- TUN 需 macOS 管理员密码授权，无法在无人值守脚本中自动化验证。
- MITM installCA 触发系统钥匙串授权，未做无人值守真机验证。
- Profiles 的 .conf 解析覆盖 [General]/[Rule]/[Hosts]/[MITM]，URL Rewrite / 脚本段未映射。
- iOS 专属 On-Demand / Tailscale / iCloud 同步 / 小组件 / 隐藏 VPN 图标不适用于 macOS。
- `settings.useSysProxy` 为旧字段，当前无 UI/IPC 使用，不影响功能（后续可清理）。

## 产物
- `dist/小火箭-0.1.0.dmg` 第 29 轮重新打包（含新 icon.png extraResource）。

## Round 30 修正：对齐 v2rayN 的本地端口模式
- 撤销连接开关/启动时的系统代理自动修改；`useSysProxy` 默认改为 false。
- 连接只启动 mihomo 本地混合端口 7897（HTTP/SOCKS5 同端口），不改 macOS 系统参数；系统代理仅保留手动开关。
- 实测：隔离实例启动后系统代理仍为关闭；本地 7897 访问 Google 正常；直连 baidu 正常。
- 重新打包 `dist/小火箭-0.1.0.dmg`（含本轮修正）。
