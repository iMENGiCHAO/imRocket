# iMrocket Link（iOS 伴侣端）

iMrocket Link 是 iMrocket for Mac 的 iPhone / iPad 局域网远程控制端：和 Mac 连在同一个 Wi‑Fi 下，扫码配对后即可查看代理状态、开关连接、切换出站模式、搜索与切换节点、给全部节点体检、切到最快节点、一键自愈，以及查看自愈守护统计。

- 版本：1.4.1（build 15），与 iMrocket for Mac 1.4.1 配套
- 最低系统：iOS 16.0
- 工程生成：[XcodeGen](https://github.com/yonaskolb/XcodeGen)（`ios/project.yml` 为唯一工程配置源，`.xcodeproj` 不入库）

## 功能

| 页面 | 能力 |
| --- | --- |
| 状态 | 连接状态与核心版本、一键开关、规则 / 全局 / 直连切换、系统代理 / TUN / 出口 IP / 内核版本指标、一键自愈结果卡、自愈守护统计 |
| 节点 | 当前节点高亮、搜索、点击切换、只读体检全部节点（可用 / 超时 / 当前延迟 / 最快节点 / Top 5）、切到最快 |
| 设置 | 配对信息（地址 / 端口 / 脱敏令牌 / 证书指纹）、复制配对链接、重新扫码、解除配对、安全边界与版本 |
| 配对 | 相机扫码 + 粘贴 `imrocketlink://pair?...` 配对链接；Keychain 持久化 |

## 安全设计

- 传输层：Mac 端生成 RSA 2048 自签名证书，iPhone 端按配对时下发的 SHA‑256 证书指纹做 TLS Pinning，只信任这一张证书。
- 鉴权：`Authorization: Bearer <token>` 或 `X-IMrocket-Token`，令牌为 32 字节随机数，常量时间比较。
- 存储：配对配置写入 Keychain（`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`），不上传云端。
- 网络范围：Mac 端只监听局域网私有网段（10/8、172.16/12、192.168/16），接口统一挂在 `/api/` 下，请求体上限 64 KB。

## 边界说明

iOS 端定位是 **Mac 的远程控制伴侣**，不是设备级 VPN 客户端。设备级 VPN 需要使用 Network Extension（`NEPacketTunnelProvider`），该能力需要 Apple Developer 账号签发带对应 entitlement 的描述文件与专用网络扩展权限；在没有开发者账号的前提下无法安装到真机。当前版本用不依赖开发者账号的方式，把 iMrocket 的核心控制、AI 自愈与节点健康巡检完整带到 iPhone。

## 本地构建（macOS + Xcode）

```bash
brew install xcodegen
cd ios
xcodegen generate
open iMrocketLink.xcodeproj
```

或命令行跑单元测试：

```bash
xcodebuild -project ios/iMrocketLink.xcodeproj -scheme iMrocketLink \
  -destination 'platform=iOS Simulator,name=iPhone 16' \
  CODE_SIGNING_ALLOWED=NO test
```

## 演示模式与截图

模拟器没有 Mac 可连时，用启动参数 `--demo` 注入演示数据（不写 Keychain）：

```bash
xcrun simctl launch booted com.imengichao.imrocket.link --demo
xcrun simctl launch booted com.imengichao.imrocket.link --demo --demo-tab nodes
xcrun simctl launch booted com.imengichao.imrocket.link --demo --demo-tab settings
```

不带参数且 Keychain 中没有配对记录时，会进入扫码 / 粘贴链接的配对页。

## CI

`.github/workflows/ci.yml` 的 `ios` job 在 `macos-latest` 上自动完成：XcodeGen 生成工程 → iOS 模拟器编译与单元测试 → 启动演示模式截取状态 / 节点 / 设置页与配对页截图 → 构建未签名 `iphoneos` 真机包 → 上传模拟器 zip、未签名真机 zip、测试日志与截图产物。

## 目录

```
ios/
├── project.yml                 XcodeGen 工程定义
├── iMrocketLink/
│   ├── App/iMrocketLinkApp.swift
│   ├── Models/LinkModels.swift
│   ├── Services/
│   │   ├── PairingLink.swift
│   │   ├── KeychainPairingStore.swift
│   │   ├── LinkClient.swift
│   │   ├── DemoLinkService.swift
│   │   └── LinkStore.swift
│   ├── Views/
│   │   ├── Theme.swift
│   │   ├── StatusView.swift
│   │   ├── NodesView.swift
│   │   ├── SettingsView.swift
│   │   └── PairingView.swift
│   ├── Assets.xcassets/
│   └── Info.plist
└── iMrocketLinkTests/
    ├── PairingLinkTests.swift
    └── LinkClientTests.swift
```