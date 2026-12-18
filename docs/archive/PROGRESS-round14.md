# 小火箭桌面客户端 — 本轮进度（timeline 工具 429 限流时的落盘通道）

## 已完成并实测通过

| 项 | 状态 | 证据 |
|---|---|---|
| 节点列表窗口化 | ✅ | 展开 290 节点订阅，内存仅 +0.7MB，渲染 50 条 |
| 流量/日志节流 | ✅ | 静止 CPU 0.1% |
| 测速并发上限 16 | ✅ | 300 节点 76s 完成 |
| 页面栈导航 | ✅ | 跳转边 31→14 |
| 测速自动按延迟排序 | ✅ | 测速后顺序 509→514→516→564→1247→超时 |
| 节点分享链接 | ✅ | 300 节点全部生成；往返测试 17/17 |
| DNS 完整选项 | ✅ | 主进程+UI 双向对齐 |
| 配置文件导入 | ✅ | Clash YAML 节点/规则/策略组 |
| 托盘节点快速切换 | ✅ | 8s 轮询 + PUT 回写 |
| 全局快捷键 | ✅ | ⌘⇧C / ⌘⇧L |
| 配置页白屏修复 | ✅ | computed 未导入；已加门禁 |
| 小火箭像素级 UI 对齐 | ✅ | #3B71B7/#F5F5F5/圆角24/地球图标/Tab 半透明 |
| 暗色模式 | ✅ | 像素实测：#1c1c1e/#2c2c2e/白字 |
| 无障碍 | ✅ | 64 个按钮全部 aria-label + focus-visible |

## 质量门禁（真实退出码）

```
subscription        PASS=15 exit=0
source-invariants   PASS=21 exit=0
syntax-gate         PASS=39 exit=0   （含真实 Vue SFC 编译，已验证注入错误→exit=1）
share-uri           PASS=17 exit=0   （含 proxyMeta SSOT 回归）
icon-gate           PASS     exit=0
```

合计 92 项断言 + 图标门禁，全绿。

## 修复的真 bug（全部固化成门禁）

1. `proxyMeta` 只返回 server/port/type → 分享链接丢密码和节点名。改为返回完整节点对象。
2. ConfigView 用 computed 未导入 → 整个页面白屏。加 Vue API 导入完整性门禁。
3. state.ts `reactive({...}` 缺右括号 → 整个渲染层挂掉。括号配平门禁抓住。
4. aria-label 自动插入算法命中 `@click` 里 `()=>` 的 `>` → Vue 编译失败。真实 Vue 编译门禁抓住。
5. 分享依赖剪贴板，窗口失焦即失败 → 加文本框降级。

## 已知边界（诚实声明）

- HTTPS MITM 不支持（mihomo 无 CA 中间人体系）
- TUN 需 macOS 管理员授权，授权后链路未在自动化环境验证
- 场景切换 / Apple TV / iCloud 同步 / JS 脚本引擎 未实现
- 分享链接覆盖 vmess/ss/trojan/vless，hysteria2 等未覆盖
