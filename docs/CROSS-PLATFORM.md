# 跨平台路线与现状（v2.0.12 基线）

> 本文区分三件事：仓库与 Release 已交付的代码、需要在目标平台真机复核的细节、尚未开始的移动端。没有经过目标平台真机验证的能力，不写成“已真机验证”。

## 1. 当前真实状态

| 平台 | 形态 | 状态 | 说明 |
| --- | --- | --- | --- |
| macOS 13+ | 原生 SwiftUI 常驻壳 + 内嵌 Electron Studio | ✅ 当前发布主版本（v2.0.12 真机验收） | 主窗口、菜单栏、系统代理、TUN 特权助手、固定节点锁 IP、应用与内核更新均已跑通 |
| Windows 10/11 | Electron Studio + 平台适配 | ⚠️ 源码保留，当前 Release 未发布 | 旧 NSIS / zip 安装包存在未完成真机验收的问题，已下架；WinINET 注册表系统代理、自启、托盘等源码保留；TUN（UAC + wintun.dll）待 Windows 真机验收后重新发布 |
| Linux x64 | Electron Studio + 平台适配 | ⚠️ 源码保留，当前 Release 未发布 | 旧 AppImage / deb / tar.gz 安装包已下架；GNOME gsettings 系统代理等源码保留；TUN 暂未开放，待目标平台真机验收后重新发布 |
| Android | 原生 App + 内核库 | ⛔ 未开始 | 需要 VPNService、前台服务、移动端 UI 与安装包体系 |
| HarmonyOS | 原生 ArkTS App + 内核库 | ⛔ 未开始 | 需要 VpnExtensionAbility、ArkUI 页面与分发签名流程 |
| iOS | 原生 App | ⛔ 受账号限制 | 无 Apple Developer 账号，无法使用 Network Extension 签名分发；仓库中的 `ios/` 是局域网 RemoteLink 伴侣 |

Windows / Linux 与 macOS 使用同一套 Electron Studio 界面、订阅/规则/配置生成、mihomo / sing-box 双内核与 MCP 工具语义；平台差异集中在系统代理、自启、窗口/托盘、更新安装器和权限边界。

## 2. 平台适配现状

| 能力 | macOS | Windows | Linux |
| --- | --- | --- | --- |
| 系统代理 | `networksetup` + 基线快照 + 退出/崩溃还原 | `HKCU\...\Internet Settings` + WinINet 刷新 + 快照还原 | GNOME `gsettings` 代理 + 快照还原 |
| 启动自动接管 | 内核就绪后自动接管系统代理 | 同一启动链路；TUN 占用探测按平台返回，不再被 macOS 命令阻断 | 同一启动链路；不依赖 macOS `netstat/scutil/route` |
| 外部代理冲突 | 检测到其他代理/TUN 占用时拒绝抢占并提示 | 检测系统代理占用时拒绝抢占，保留用户原有配置 | 检测 GNOME 代理占用时拒绝抢占，保留用户原有配置 |
| TUN / 数据面 | 提权助手 + pf + utun | UAC 提权隐藏包装器 + wintun.dll（待 Windows 真机复核） | 暂未开放，界面明确提示使用系统代理 |
| 开机自启 | LaunchAgent | 登录启动项 | XDG autostart |
| 托盘与窗口 | AppKit + SwiftUI 壳 | Electron 托盘 + 应用彩色图标 + 固定 AppUserModelID | Electron 托盘 + 应用彩色图标 |
| 内核与脚本 | mihomo / sing-box Mach-O | 官方 Windows PE；脚本引擎与出口 IP 探测适配 `curl.exe` | 官方 Linux ELF；沿用系统 `curl` |
| 更新与分发 | 应用内 DMG 更新；universal DMG | 应用内 zip 覆盖更新；NSIS + zip | AppImage 原位替换；AppImage / deb / tar.gz |

## 3. 仍需真机复核的项目

- Windows 10/11：安装 v2.0.9 后确认启动即自动接管系统代理、退出后恢复原代理；重点真机复核 TUN：点击开关出现 UAC → 确认后 `Mihomo`/`sing-box` 虚拟网卡出现且可访问网络 → 关闭 TUN / 退出应用后内核与虚拟网卡无残留，并确认未破坏原系统代理。
- Linux（Ubuntu GNOME 优先）：AppImage 与 deb 启动后确认 gsettings 接管/还原、托盘显示、AppImage 应用内更新；KDE 等非 GNOME 桌面的错误提示是否清晰。
- Windows TUN 已按独立提权（UAC 包装器）+ wintun.dll 接入，仍需在 Windows 10/11 真机复核驱动加载与退出无残留；Linux TUN 需要独立提权/路由恢复方案，完成前不开启开关。

## 4. 移动端规划

- Android：mihomo gomobile 绑定 + Kotlin/Compose 壳 + VPNService 前台服务；验收真机安装后启动 VPN、切换节点、退出释放。
- HarmonyOS：ArkTS/ArkUI + Native C/Go 动态库 + VpnExtensionAbility；按华为要求签名上架。
- 移动端不搬 Electron；复用同一份协议、配置格式与 MCP 工具语义，按平台重写薄适配层。

## 5. 验证记录

- 2026-12-30：`node tests/tun-guard.test.cjs` PASS=30 FAIL=0（含 Windows/Linux 占用探测不执行 macOS 命令、macOS 失败仍 fail-closed）。
- 2026-12-30：`node tests/platform-adapters.test.cjs` PASS=15 FAIL=0（含 Windows/Linux 系统代理读写、图标一致性、启动自动接管平台适配、Windows 更新脚本）。
- 2026-12-30：`node tests/ruletypes.test.cjs`、`node tests/v070-profiles-conf.test.cjs` 通过；完整门禁与构建结果见发布说明。
- 2026-12-30：`node tests/win-tun.test.cjs` PASS=6 FAIL=0（Windows 平台放行、wintun.dll 随包与 PE 校验、UAC 包装脚本生成/停止监听/提前失败标记、sing-box 参数）。
