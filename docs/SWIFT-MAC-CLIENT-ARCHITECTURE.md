# ShadowSpace — macOS 原生代理客户端 架构方案（待确认）

> 状态：**设计稿，尚未写代码**。按要求先出信息架构 + 页面线框图，确认后进入实现。
> 目标：功能与交互体验对齐 iOS 小火箭，形态是原生 macOS 应用（非 iOS 移植）。

---

## 0. 三个必须先拍板的技术事实（影响可行性，非偏好问题）

### 0.1 Network Extension 有分发门槛

| 事实 | 影响 |
|------|------|
| Packet Tunnel 需要 `com.apple.developer.networking.networkextension` entitlement | 个人免费 Apple ID **无法**分发带 NE 的应用 |
| 该 entitlement 每年需向 Apple 提交用途说明（加密出口合规），有被拒历史 | 付费开发者账号 + 审批周期，**不是当天能拿到的东西** |
| macOS 13+ 的 NE 进程生命周期由系统接管 | 崩溃自动拉起、但需处理 `sleep/wake` 与网络切换 |

**方案：双引擎并存，不是二选一。**

- **A 轨（零门槛，今天就能用）**：系统代理模式 —— 复用 `networksetup` + 本地混合端口，
  与当前 Electron 版已验证链路一致，**零 entitlement、零审核**，覆盖浏览器/常规 App 流量。
- **B 轨（付费账号后解锁）**：Packet Tunnel Provider —— 覆盖非代理感知 App（终端、游戏、Updater），
  代码提前写好，用 `NEProviderManager` 做特性探测： entitlement 缺失时自动降级到 A 轨，UI 明示原因。

> 结论：**A 轨先交付，B 轨作为可选增强随 entitlement 到位启用**。这样不会出现「做完了但装不上」。

### 0.2 sing-box 不能被 Swift 直接内嵌

sing-box 是 Go 实现。Swift 侧只有一条工程上可靠的路径：

```
Swift App ──Process 启动──> Resources/bin/sing-box (arm64 + x86_64 通用二进制)
          ◄──本地 mixed 端口 + HTTP 控制面──
```

- 二进制用 `Scripts/fetch-singbox.sh` 按版本下载并校验 SHA256（不盲用最新版）
- App **不** link 它，只负责启停、生成配置、读控制面 —— 与当前 Electron 版 mihomo 集成方式同构，链路已实测
- 备选「纯 Swift 协议栈」工作量约等于重写 sing-box，**明确不做**

### 0.3 TUN 仍需管理员授权

macOS 建 utun 设备与路由需要 root。原生版用 `SMJobBless` / `NSAppleScript` 提权时，
**由用户在系统弹窗输入密码，App 不代输**（与当前 Electron 版行为一致，已验证）。

---

## 1. 整体架构

```
┌─────────────────────────────────────────────────────────┐
│  UI 层  SwiftUI (窗口) + AppKit (菜单栏/弹窗)            │
│  ├ HomeView  ConfigView  DataView  SettingsView         │
│  ├ NodesView(节点/分组)  ActivityView(活动)              │
│  └ MenuBarPanel (NSHostingView)                         │
└───────────────────────┬─────────────────────────────────┘
                        │  @Observable State / SwiftData
┌───────────────────────┴─────────────────────────────────┐
│  应用层  AppState(单一状态源) + Feature Store            │
│  ├ ProxyEngine 协议 / EngineController 状态机            │
│  ├ SystemProxyManager / PacketTunnelProvider             │
│  ├ SubscriptionClient / ShareLinkParser / RuleEngine     │
│  └ TrafficCollector（滚动窗口聚合）                      │
└───────────────────────┬─────────────────────────────────┘
                        │
┌───────────────────────┴─────────────────────────────────┐
│  引擎层  sing-box 子进程（本地控制面 :9090 / mixed :7897） │
└─────────────────────────────────────────────────────────┘
```

**架构原则**

1. **单一状态源**：`AppState` 是唯一事实源；视图不持有业务状态，只读 + 发意图
2. **引擎可替换**：协议只定义 `ProxyEngine`，未来换 xray-core 不动 UI
3. **能力探测降级**：entitlement 缺失 → 自动降级系统代理模式，**不做假功能**
4. **无网络时可用**：UI 与本地数据全部离线可用，订阅/测速失败降级为本地缓存并明示

---

## 2. Xcode 工程结构

```
ShadowSpace.xcodeproj
├── Sources/
│   ├── App/
│   │   ├── ShadowSpaceApp.swift          # @main + WindowGroup + MenuBarExtra
│   │   ├── AppDelegate.swift              # 生命周期、唤醒、路径
│   │   └── Info.plist                     # ATS 豁免、LSUIElement=false
│   ├── Core/
│   │   ├── Engine/
│   │   │   ├── ProxyEngine.swift          # protocol：start/stop/reload/select/mode
│   │   │   ├── SingBoxEngine.swift         # 子进程封装 + 控制面 client
│   │   │   ├── EngineController.swift      # 状态机：stopped/running/degraded
│   │   │   └── EngineModels.swift          # Proxy/Traffic/Log DTO
│   │   ├── Networking/
│   │   │   ├── SystemProxyManager.swift    # networksetup 多网卡读写 + 还原
│   │   │   ├── PacketTunnelProvider.swift  # B 轨（entitlement 到位才编入）
│   │   │   └── DNSManager.swift            # DoH/DoT 配置生成
│   │   ├── Parsing/
│   │   │   ├── ShareLinkParser.swift       # ss/vmess/vless/trojan/hy2/tuic/anytls/socks/http/ssr/snell
│   │   │   ├── ClashYAMLParser.swift       # YAML → Proxy/Rule/Group
│   │   │   └── SubscriptionClient.swift    # HTTP 拉取 + 缓存 + 定时更新
│   │   ├── Rules/RuleEngine.swift         # DOMAIN/IP-CIDR/GEOIP/FINAL 匹配
│   │   └── Sharing/ShareSheet.swift       # 分享链接生成/解析（与 Parser 对称）
│   ├── Data/
│   │   ├── Models.swift                   # SwiftData @Model 定义
│   │   ├── Store.swift                    # ModelContainer + 迁移
│   │   └── Backup.swift                   # 本地 JSON 导出/导入（iCloud 后置）
│   ├── Features/
│   │   ├── Home/  Config/  Data/  Settings/  Nodes/  Activity/
│   ├── DesignSystem/                      # Theme(蓝/深色)、Row、Switch、Badge、Sheet
│   └── Resources/                         # Assets.xcassets + bin/sing-box
├── Tests/                                 # XCTest：解析器/规则引擎/往返可逆
└── Scripts/fetch-singbox.sh               # 下载 + SHA256 校验
```

---

## 3. 数据模型（SwiftData）

```swift
@Model final class ProxyNode {
  var id: UUID
  var name: String
  var kind: ProtocolKind      // ss/ss2022/vmess/vless/trojan/hysteria2/tuic/anytls/wireguard/http/socks5
  var server: String
  var port: Int
  var password: String?
  var username: String?
  var uuid: String?
  var cipher: String?
  var tls: Bool
  var sni: String?
  var skipCertVerify: Bool
  var transport: TransportKind // tcp/ws/grpc/http/h2
  var wsPath: String?
  var wsHost: String?
  var realityPublicKey: String?
  var realityShortID: String?
  var flow: String?
  var groupID: UUID?
  var sortIndex: Int
  var latencyMs: Int?
  var lastTestedAt: Date?
  var subscriptionID: UUID?
}

@Model final class Subscription {
  var id: UUID
  var name: String
  var url: String?
  var rawContent: String
  var nodeCount: Int
  var updatedAt: Date
  var autoUpdateMinutes: Int
  var lastError: String?
}

@Model final class RuleEntry {
  var id: UUID
  var pattern: String        // DOMAIN-SUFFIX,example.com / IP-CIDR,1.1.1.1/32 / FINAL
  var target: String         // PROXY / DIRECT / REJECT / 策略组名
  var isEnabled: Bool
  var sortIndex: Int
  var source: RuleSource     // custom / imported / geo
}

@Model final class Profile {
  var id: UUID
  var name: String
  var mode: RoutingMode      // config / global / direct / scene
  var currentGroup: String
  var currentNode: String
  var sceneID: UUID?
  var dns: DNSConfig
}

@Model final class TrafficSample {          // 活动记录
  var id: UUID
  var timestamp: Date
  var uploadBytes: Int64
  var downloadBytes: Int64
}
```

**SSOT 约定**：`Profile.currentNode` 与 `ProxyNode` 不重复存协议参数，只存名字引用；
节点参数只在 `ProxyNode` 一处，UI/引擎都从那里读。

---

## 4. 页面线框图

### 4.1 首页 Home（宽 460 / 高 720，居中，macOS 下可调）

```
┌──────────────────────────────────────────────┐
│  Shadowrocket                        ＋      │  ← 蓝色顶栏，右上「+」加节点/订阅
├──────────────────────────────────────────────┤
│  🚀  🇩🇪 德国 | DEU #1              [ ●━━ ]   │  ← 当前节点行 + 连接大开关
│  🧭  全局路由                    配置 ›      │  ← 点击进模式选择
│  📶  连通性测试                    C          │  ← 状态徽章
├──────────────────────────────────────────────┤
│  默认          延迟        名称        测速   │  ← 表头（可点表头排序）
├──────────────────────────────────────────────┤
│  🌐  sub.example.com                    │  ← 订阅行，点标题折叠/展开
│      11 个节点        2026/12/16 07:04      │
│      ▸ 🇩🇪 德国/DEU#1            285 ms      │  ← 展开后的节点行
│      ▸ 🇺🇸 美国/USA#2             超时       │
│  🌐  blog.example.net                          │
│      376 个节点       2026/12/16 07:04      │
├──────────────────────────────────────────────┤
│  ⌂ 首页    ⚙ 配置    📊 数据    ⚙ 设置        │  ← 底部四段导航
└──────────────────────────────────────────────┘
```

- 当前选中节点：**左侧实心圆点**（小火箭同款），不用勾选框
- 延迟数字：绿色 <300 / 橙 300-800 / 红 >800 / 超时显示「超时」
- 测速自动排序开关在表头右上，点一次即按延迟升序

### 4.2 配置 Config

```
┌──────────────────────────────────────────────┐
│  ‹  配置                                     │
├──────────────────────────────────────────────┤
│  通用                                          │
│  ┌ 路由模式 ───────────────────────────────┐  │
│  │ ● 配置    规则分流，按下方规则匹配         │  │
│  │ ○ 代理    全部走代理                       │  │
│  │ ○ 直连    全部直连                         │  │
│  │ ○ 场景    按场景切换规则组      切换 ›     │  │
│  └──────────────────────────────────────────┘  │
│  ┌ 代理组 ─────────────────────────────────┐  │
│  │  🚀 节点选择        德国/DEU#1        ›   │  │
│  │  ⚡ 自动选择        285ms              ›   │  │
│  │  🛡 故障转移        可用                ›   │  │
│  └──────────────────────────────────────────┘  │
│  ┌ 规则 ───────────────────────────────────┐  │
│  │  自定义 (12)      导入   导出            │  │  ← 规则导入导出入口
│  │  DOMAIN-SUFFIX,apple.com      PROXY  删除│  │
│  │  DOMAIN-SUFFIX,icloud.com     DIRECT 删除│  │
│  └──────────────────────────────────────────┘  │
│  ┌ DNS ────────────────────────────────────┐  │
│  │  默认 DNS / DoH / DoT / Fake-IP   配置 ›  │  │
│  └──────────────────────────────────────────┘  │
│  ┌ 订阅 ───────────────────────────────────┐  │
│  │  2 个订阅        全部更新   添加订阅 ›    │  │
│  └──────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

### 4.3 数据 Data

```
┌──────────────────────────────────────────────┐
│  ‹  数据                                     │
├──────────────────────────────────────────────┤
│  ┌ 实时流量 ────────────────────────────────┐ │
│  │   ↑ 128 KB/s          ↓ 1.2 MB/s         │ │
│  │   ▁▂▃▅▇▅▃▂▁  (双条形图, 60s 窗口)       │ │
│  │   本次会话  ↑ 12.4 MB   ↓ 86.1 MB        │ │
│  └──────────────────────────────────────────┘ │
│  ┌ 活动记录 ────────────────────────────────┐ │
│  │  时间        应用        目标       流量  │ │
│  │  08:12:01   Chrome     github.com  ↑2.1MB │ │
│  │  08:11:47   Telegram   149.154.x  ↑840KB │ │
│  │  08:10:22   App Store  apple.com    ↓18MB │ │
│  │           [清空记录]                     │ │
│  └──────────────────────────────────────────┘ │
│  ┌ 连接 ────────────────────────────────────┐ │
│  │  12 个活动连接        全部断开            │ │
│  │  github.com:443  →  DEU#1    12.3 MB     │ │
│  └──────────────────────────────────────────┘ │
└──────────────────────────────────────────────┘
```

### 4.4 设置 Settings

```
┌──────────────────────────────────────────────┐
│  ‹  设置                                     │
├──────────────────────────────────────────────┤
│  代理                                          │
│  系统代理              [ ●━━ ]               │
│  完整流量(TUN)          [  ○─ ]  需管理员授权 │
│  允许局域网             [ ●━━ ]               │
│  混合端口  7897                               │
├──────────────────────────────────────────────┤
│  订阅                                          │
│  打开时自动更新         [ ●━━ ]               │
│  自动更新间隔           60 分钟                │
│  订阅 User-Agent        clash-verge/1.6.6     │
├──────────────────────────────────────────────┤
│  内核                                          │
│  状态  运行中 · PID 12345                      │
│  版本  sing-box 1.11.x                         │
│  日志级别  info                                │
│  延迟测试 URL  http://www.gstatic.com/...      │
├──────────────────────────────────────────────┤
│  其他                                          │
│  开机自启           [ ●━━ ]                   │
│  关闭窗口时隐藏到托盘 [ ●━━ ]                 │
│  配置文件           ~/Library/... ›           │
│  备份与恢复         导出 / 导入 ›             │
│  关于               ShadowSpace 0.1.0         │
├──────────────────────────────────────────────┤
│  [ 保存并应用 ]                                │
└──────────────────────────────────────────────┘
```

### 4.5 菜单栏（NSStatusItem + NSHostingView 弹窗）

```
┌───────────────────────────┐
│  🛰 ShadowSpace      ●    │  ← 状态点：灰=未连接，蓝=已连接，黄=降级
├───────────────────────────┤
│  [ 连接 / 断开 ]          │  ← 整行大按钮
│  当前  🇩🇪 德国/DEU#1  › │
│  模式  配置            › │
├───────────────────────────┤
│  ↑ 128 KB/s  ↓ 1.2 MB/s  │
├───────────────────────────┤
│  打开主窗口               │
│  订阅设置…                │
│  退出                     │
└───────────────────────────┘
```

---

## 5. 关键实现要点

| 议题 | 决策 |
|------|------|
| 大开关语义 | 「连接」= 起引擎 + 开系统代理；「断开」= 关代理 + 停引擎。**断开后流量直连**，与小火箭一致 |
| 模式切换 | 走引擎控制面 `PATCH /configs`，**不重启引擎**（已在 Electron 版实测可行） |
| 订阅更新 | 同样走引擎 **热重载**，不重启进程 → **不触发 macOS 提权弹窗**（已在 Electron 版实测：PID 不变、0 次授权） |
| 节点解析 | `ShareLinkParser` 与 `ShareSheet` **对称可逆**，round-trip 单测固化 |
| 测速 | 引擎延迟 API + 真实 URL（HTTP HEAD）双通道；结果**自动按延迟升序** |
| 规则导入导出 | `.list` / `.yaml` 双向，导入先预览再落库 |
| 活动记录 | 环形缓冲 + 采样落 SwiftData，保留 7 天，可清空 |
| 深色模式 | 跟随系统 `preferredColorScheme`，自建 Theme token（蓝主色 `#2F6FED`） |
| 签名公证 | Developer ID + `notarytool` + stapler，**需付费账号**；未公证版本仅本地 Gatekeeper 放行 |

---

## 6. 实施顺序（对齐大爷给的 8 步）

| 阶段 | 产出 | 验收方式 |
|------|------|---------|
| 0 | 工程骨架 + SwiftData 模型 + Theme | `xcodebuild` 通过；窗口可开 |
| 1 | 导航框架 + 4 页空壳 | 截图对照线框图 |
| 2 | 节点/订阅解析器 | XCTest：各协议 parse↔to 往返可逆 |
| 3 | sing-box 引擎封装 + 系统代理 | 实测：代理开启后 `curl` 出口 IP 变化 |
| 4 | 规则引擎 + 模式切换 | 实测：规则命中、模式生效 |
| 5 | 菜单栏 / 流量 / 测速 / 自动排序 | 实测：菜单栏弹窗、测速排序 |
| 6 | 活动记录 / 规则导入导出 / 场景 | 实测：往返、持久化 |
| 7 | 签名公证 + 打包 | `xcrun notarytool` 成功 |

> B 轨（Packet Tunnel）单列为可选阶段，**不阻塞主线交付**。

---

## 7. 需要大爷拍板的 4 个点

1. **A/B 轨取舍**：是否接受「先系统代理、NE 后置」？（有付费 Apple 账号则可并行做 B 轨）
2. **引擎**：确认 sing-box（推荐）还是 xray-core？
3. **现有 Electron 版**：保留作为并行开发线，还是 Swift 版完成后收敛掉？
4. **iCloud 同步**：本阶段做本地备份/恢复即可，iCloud 放后置？
