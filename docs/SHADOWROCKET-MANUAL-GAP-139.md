# Shadowrocket 手册（lowertop.github.io/Shadowrocket）对照与差距（第 139 轮）

来源：https://lowertop.github.io/Shadowrocket/ （正文 README.md，91 个小节）
目的：取长补短，只吸收对 macOS 桌面真正有用的；iOS 专属不硬抄。

## 一、我们已有（对照手册确认）
- 全局路由（配置/代理/直连/场景）、场景（Wi-Fi/网关指纹）、简单模式、启用回退、温和策略机制
- 订阅更新、节点筛选（正则）、节点排序、连通性测试、延迟测试方法、修改测试地址
- 代理通过 / 代理链（dialer-proxy）、前置代理（frontProxy）、负载均衡（LoadBalance）
- 测试规则（rule-test.ts + ConfigView 测试规则面板）、规则集/预览、Hosts、DNS 进阶
- URL 重写 / 头部重写 / 正文重写 / 本地映射 / HTTPS 解密 / 脚本 / 模块
- 隐藏代理分组（hiddenGroups）、节点跳过证书校验（skip-cert-verify）
- URL Scheme（shadowrocket:// 与 imrocket://）、MCP、RemoteLink、导出/导入
- 订阅流量统计（subscription-userinfo）、自动更新、免费节点池
- TUN、断网保护（pf）、特权助手免密、GEOIP 数据库
- v2.0 新增：原生连接页（规则命中/节点链/一键断开/＋规则）、⌘K 命令面板

## 二、真正还差的（值得后续做，按价值排序）
1. **协议广度**：Shadowrocket 支持 Snell / SSH / OpenConnect / TrustTunnel / MASQUE / Mieru / Brook / Juicity / Sudoku / Lua 等；我们 mihomo+sing-box 覆盖主流（SS/SSR/VMess/VLESS/Trojan/Hysteria2/TUIC/AnyTLS/WireGuard/SOCKS/HTTP）。
   → 缺口主要在 Snell、SSH、Juicity、Mieru 等长尾协议。
2. **节点感叹号（安全提示）**：Shadowrocket 对「TLS 用 IP 且没设 SNI」的节点显示 ⚠（它会把 allow-insecure 打开）。
   → 我们目前没有这个提示。做：节点详情里对「server 是 IP 且 sni 为空」给出安全提醒 + 一键补 SNI。
3. **流量统计归档**：Shadowrocket 可按每次连接归档流量（开始时间/时长/Wi-Fi+蜂窝上下行/分流柱形图）。
   → 我们只有实时速率曲线与累计流量，没有「按连接归档」。
4. **外观自定义配色方案（可导入/分享）**：Shadowrocket 支持自定义配色 + 配色文件分享。
   → 我们只有跟随系统 / 浅色 / 深色。
5. **iCloud 同步**：iOS/macOS 云同步配置。
   → 我们只有本地文件；可用 iCloud Drive 目录同步，但需要用户授权。

## 三、不学的（iOS 专属 / 无意义堆砌）
- 小组件（Today/屏幕小组件）、按需求连接（Apple Network Extension VPN on-demand）、隐藏 VPN 图标、权限引导、代理共享（我们已有 RemoteLink 等价物）
- 蜂窝数据、运营商 DNS 等 iOS 独有概念

## 四、本轮已修的硬伤（实测）
- **紧凑底栏上滑收缩 / 下滑展开在 macOS 上完全失效**：
  - 实测（离屏 SwiftUI harness）：`handleScroll` 只在初始调用 1 次，滚动后永远不更新（calls 恒为 1）。
  - 根因：macOS 上 SwiftUI ScrollView 滚动后 `onPreferenceChange` 不再重新触发（`.named` 与 `.global` 都试过，均无效）。
  - 修复：`ScrollOffsetSpy: NSViewRepresentable` 找 enclosing NSScrollView → 监听 clipView 的 `NSView.boundsDidChangeNotification` → 用 `bounds.origin.y` 通过通知驱动 `handleScroll`。
  - 验证：修复后 harness 的 calls 2→18；向下滚动 collapsed=true（收缩为首页胶囊），向上滚动 collapsed=false（展开底栏），回到顶部 offset<28 自动展开。
