# 跨平台路线与现状（v2.0.4 基线）

> 本文只区分三件事：仓库里已经存在的代码、还需要补的平台适配、以及尚未开始的移动端。没有经过目标平台真机验证的能力，一律不算“已支持”。

## 1. 当前真实状态

| 平台 | 形态 | 状态 | 说明 |
| --- | --- | --- | --- |
| macOS 13+ | 原生 SwiftUI 常驻壳 + 内嵌 Electron Studio | ✅ 已交付并真机验证 | 主窗口、菜单栏、系统代理、TUN 特权助手、应用自更新均已跑通；当前 Release 仅有 macOS universal DMG |
| Windows 10/11 | Electron Studio + 平台适配 | 🚧 未交付 | UI 与纯 TS 业务层可复用；系统代理、TUN、开机自启、托盘、更新器、IPC 路径仍是 macOS 实现 |
| Linux | Electron Studio + 平台适配 | 🚧 未交付 | 同上；还需要适配发行版差异（systemd / polkit / GSettings / nftables） |
| Android | 原生 App + 内核库 | ⛔ 未开始 | 需要 VPNService、前台服务、移动端 UI 与安装包体系，不能直接套 Electron |
| HarmonyOS | 原生 ArkTS App + 内核库 | ⛔ 未开始 | 需要 VpnExtensionAbility、ArkUI 页面与华为分发/签名流程 |
| iOS | 原生 App | ⛔ 受账号限制 | 无 Apple Developer 账号，无法使用 Network Extension 签名分发；仓库里的 `ios/` 只是局域网 RemoteLink 伴侣 |

本次提交已经落地的跨平台基础改动只有一处：Windows 下内核文件名按 `<name>-<arch>.exe` 解析，用户目录自定义内核指针在 Windows 上不再用 POSIX 可执行位判断（`src/main/kernel.ts`、`src/main/core.ts`，有测试覆盖）。这只是命名与路径层准备，不等于 Windows 版可用。

## 2. 可复用的部分与必须重写的部分

**可直接复用（与平台无关）**

- 内核：mihomo、sing-box 的配置生成、规则/策略组、订阅解析、校验命令与控制器 API。
- 纯逻辑模块：`src/main/subscription.ts`、`config-build.ts`、`flow-ledger.ts`、`rule-audit.ts`、`dns-advanced.ts`、`request-options.ts`、`share-protocols.ts` 等。
- 界面：`src/renderer` 的 Vue 3 页面、状态管理、中英文词典；Electron Studio 的整套前端。
- 控制面：`resources/bin/imrocket-worker.cjs`、MCP Server、`imrocket-skill.md` 的协议与工具清单。

**每个平台都要单独实现的适配层**

| 能力 | macOS（已有） | Windows 需要 | Linux 需要 | Android / HarmonyOS 需要 |
| --- | --- | --- | --- | --- |
| 系统代理 | `networksetup` + 快照还原 | 注册表 Internet Settings + WinINet 通知 + 还原快照 | 桌面环境代理设置（GSettings/KDE）+ 环境变量提示 + 还原 | 无系统代理概念，走 VPN 隧道 |
| TUN / 数据面接管 | 提权助手 + pf + utun | Wintun + 路由/DNS 恢复 + 服务提权 | `/dev/net/tun` + nftables/iptables + polkit/systemd | VPNService / VpnExtensionAbility |
| 开机自启 | LaunchAgent | 计划任务 / 启动项 | systemd user unit / autostart | 前台服务 / 系统开机代理 |
| 托盘与窗口壳 | AppKit + SwiftUI | Electron Tray 或原生 WinUI 壳 | Electron Tray / AppIndicator | 系统通知与常驻通知 |
| 权限与提权 | 管理员授权助手 | UAC / Windows 服务 | polkit / sudo 助手 | 系统 VPN 授权弹窗 |
| 内核二进制 | mihomo/sing-box Mach-O（x64/arm64） | 官方 Windows PE（x64/arm64） | 官方 Linux ELF（x64/arm64） | 需用 gomobile/库方式编译嵌入 |
| 更新与分发 | DMG + GitHub Release + ad-hoc 签名 | NSIS/MSIX 或免安装 zip + 代码签名 | AppImage/deb + 仓库签名 | APK / HAP 与各自应用市场 |

## 3. 建议实施顺序（每阶段有可验收出口）

### 阶段 A：Windows / Linux 桌面版（Electron Studio 路线）

1. 平台适配层接口化：把系统代理、TUN、自启、更新器拆成 `PlatformAdapter` 接口，先落 Windows/Linux 的“系统代理 + 内核启停 + 自动还原”最小闭环。
2. 打包与内核：`resources/bin` 按平台放置官方 mihomo/sing-box 二进制，补齐 electron-builder 的 `win` / `linux` 配置与产物命名；产物体积和校验写入 Release。
3. 真机验收：Windows 10/11 x64 与 Ubuntu 22.04/24.04 各跑一遍启动自动分流、退出还原系统代理、节点测速、订阅更新、MCP 状态查询；未通过前不发布“支持 Windows/Linux”的表述。
4. 权限与 TUN 作为第二阶段：先保证系统代理模式稳定，再补 Wintun 与 Linux TUN。

### 阶段 B：Android 版

- 以 mihomo 的 Go 移动端绑定（gomobile）为核心，Kotlin + Jetpack Compose 做原生壳，VPNService 接管流量，前台服务保活，导入订阅/免费池/规则/账本复用同一套纯逻辑协议。
- 验收：真机（至少一台 Android 13+）安装后启动 VPN、切换节点、退出释放 VPN 与通知。

### 阶段 C：HarmonyOS 版

- ArkTS + ArkUI 原生工程，内核通过 Native C/Go 动态库接入，VpnExtensionAbility 管理隧道，按华为要求签名与上架。
- 验收：DevEco 工程可构建、真机或模拟器完成 VPN 授权与启停；在此之前不宣称有鸿蒙版。

### 移动端共用决策

- 不把 Electron 搬到手机；桌面端的纯 TS 逻辑通过协议/接口对齐（同一份 MCP 工具语义、同一份 `settings`/订阅格式），移动端按语言重写薄适配层。
- 移动端内核是否需要自研封装，需先做一次 1 周以内的可行性验证（mihomo gomobile 包体积、内存、启动耗时、VPNService 兼容性），结果写入本文件后再开工。

## 4. 与桌面版功能差距的如实盘点

- Windows / Linux 当前连“可安装可运行”的构建配置都没有；不能把现有 DMG 改个扩展名当跨平台版本。
- macOS 原生壳已经完成主窗口、节点、连接、设置、高级工具箱入口、自动更新；Electron Studio 仍保留更完整的 19+ 页面（规则体检、流量账本、MITM、脚本、模块等），两套界面能力不是完全对齐，后续需要明确哪些页面只保留在 Studio、哪些迁入原生壳。
- Release 仅有 macOS DMG，且当前为 ad-hoc 签名；在补上 Windows/Linux 产物前，Release 资产清单就是唯一可信的“已发布平台”依据。

## 5. 验证记录

- 2026-12-28：`node tests/v090-singbox-kernel.test.cjs`（含新增 Windows/Linux 内核命名断言）PASS=37 FAIL=0；`node tests/hardening.test.cjs` PASS=21 FAIL=0。
- 其余平台相关能力均未在目标平台真机验证，标记为未交付。
