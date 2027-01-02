# 跨平台路线与现状（v2.0.12 基线）

> 本文区分三件事：仓库与 Release 已交付的代码、需要在目标平台真机复核的细节、移动端伴侣的交付边界。没有经过目标平台真机验证的能力，不写成“已真机验证”。

## 1. 当前真实状态

| 平台 | 形态 | 状态 | 说明 |
| --- | --- | --- | --- |
| macOS 13+ | 原生 SwiftUI 常驻壳 + 内嵌 Electron Studio | ✅ 当前发布主版本（v2.0.12 真机验收） | 主窗口、菜单栏、系统代理、TUN 特权助手、固定节点锁 IP、应用与内核更新均已跑通；应用内统一蓝底白火箭 LOGO，菜单栏使用同形状火箭模板 + 连接态红焰 |
| Windows 10/11 | Electron 桌面端 + 平台适配 | ✅ 安装包由 GitHub Actions Windows runner 原生构建并做启动冒烟 | NSIS 安装包 + zip；旧包已清理。WinINET 注册表系统代理、自启、托盘等已实现；TUN（UAC + wintun.dll）仍需 Windows 真机人工复核 |
| Linux x64 | Electron 桌面端 + 平台适配 | ✅ 安装包由 GitHub Actions Ubuntu runner 原生构建并做 xvfb 启动冒烟 | AppImage / deb / tar.gz；旧包已清理。GNOME gsettings 系统代理已实现；TUN 暂未开放，界面提示使用系统代理 |
| Android | 原生 WebView 壳 + PinTrust + 共用 H5 界面 | ✅ 已签名 APK 构建交付（iMrocket Link 局域网伴侣） | package `com.imengichao.imrocketlink`、versionName 1.4.1、minSdk 26、targetSdk 35，仅 INTERNET 权限；`apksigner` v3 校验通过；无 Android 真机/模拟器，未做实机安装运行验证 |
| HarmonyOS | ArkTS Stage 工程 + LinkBridge + 共用 H5 界面 | ✅ unsigned HAP 编译交付（iMrocket Link 局域网伴侣） | bundleName `com.imengichao.imrocketlink`、versionName 1.4.1、compileSdk 5.0.1.106；caPath 写入应用沙箱做证书精确信任；未配置华为签名，未实机验证 |
| iOS | 原生 App | ⛔ 受账号限制 | 无 Apple Developer 账号，无法使用 Network Extension 签名分发；仓库中的 `ios/` 是局域网 RemoteLink 伴侣 |

Windows / Linux 与 macOS 使用同一套 Electron Studio 界面、订阅/规则/配置生成、mihomo / sing-box 双内核与 MCP 工具语义；平台差异集中在系统代理、自启、窗口/托盘、更新安装器和权限边界。Android / HarmonyOS / iOS 当前均为局域网伴侣（iMrocket Link），不是设备级 VPN 客户端。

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

- Windows 10/11：CI 已执行 `--smoke-test` 与启动检查；人工真机复核重点为安装后启动即自动接管系统代理、退出后恢复原代理；TUN 点击开关出现 UAC → 确认后虚拟网卡出现且可访问网络 → 关闭 TUN / 退出应用后内核与虚拟网卡无残留，并确认未破坏原系统代理。
- Linux（Ubuntu GNOME 优先）：CI 已用 xvfb 做启动与 smoke 检查；人工真机复核重点为 AppImage 与 deb 启动后 gsettings 接管/还原、托盘显示、AppImage 应用内更新；KDE 等非 GNOME 桌面的错误提示是否清晰。
- Android：已通过 `PINTRUST` 8 项单测与 APK 结构门禁；需要 Android 8+ 真机/模拟器安装，验证配对、HTTPS 证书指纹固定、状态/节点/设置页与退出释放。
- HarmonyOS：已通过 ArkTS 编译与 HAP 结构门禁；需要华为开发者账号签名后在 DevEco Studio 真机运行，验证深链配对、`caPath` 信任锚与共用 H5 页面。

## 4. 移动端交付边界

- 当前交付的是局域网伴侣 **iMrocket Link**：手机与 Mac 在同一局域网，Mac 开启 RemoteLink 后展示配对二维码/链接（包含 HTTPS 证书信任锚与指纹），手机端通过 HTTPS + 证书指纹固定 + Bearer 鉴权访问状态、节点、模式、体检与自愈接口。
- **未做**：设备级 VPN（Android VPNService / HarmonyOS VpnExtensionAbility / iOS Network Extension）与内核库集成；因此不宣称可用作手机全局代理。
- 移动端不搬 Electron；三端共用一份零外部依赖的 `mobile/shared/www/`（`index.html` / `styles.css` / `app.js`）。Android 壳用 Java + 系统 WebView，HarmonyOS 壳用 ArkTS Stage + Web 组件，iOS 伴侣为 SwiftUI。

## 5. 验证记录

- 2026-12-30：`node tests/tun-guard.test.cjs` PASS=30 FAIL=0（含 Windows/Linux 占用探测不执行 macOS 命令、macOS 失败仍 fail-closed）。
- 2026-12-30：`node tests/platform-adapters.test.cjs` PASS=15 FAIL=0（含 Windows/Linux 系统代理读写、图标一致性、启动自动接管平台适配、Windows 更新脚本）。
- 2026-12-30：`node tests/ruletypes.test.cjs`、`node tests/v070-profiles-conf.test.cjs` 通过；完整门禁与构建结果见发布说明。
- 2026-12-30：`node tests/win-tun.test.cjs` PASS=6 FAIL=0（Windows 平台放行、wintun.dll 随包与 PE 校验、UAC 包装脚本生成/停止监听/提前失败标记、sing-box 参数）。
- 2027-01-02：macOS build4 真机验收（`coreRunning=true, sysProxyActive=true`，`/speedtest?via=direct` HTTP 200，返回 `latencyMs=430, jitterMs=194.8, downMbps=15.6, upMbps=25.1`，退出后 `scutil --proxy` 三个 Enable 全归 0）；`tests/v150-native.test.cjs` PASS=69 FAIL=0；`npm run typecheck`、`npm run lint` 通过。
- 2027-01-02：Android 签名 APK 构建成功（`android/dist/iMrocketLink-1.4.1-android.apk`，144,390 B，sha256 `8226b3186d9501d4a2099a2258c0ba8a79c140f81377cb87f1441b3d087a3396`，`aapt2 dump badging` minSdk 26 / targetSdk 35，`apksigner` v3 true，`android/test-pin.sh` PINTRUST PASS=8 FAIL=0）。
- 2027-01-02：HarmonyOS unsigned HAP 构建成功（`harmonyos/dist/iMrocketLink-1.4.1-harmonyos-unsigned.hap`，232 KB，sha256 `bfcc4b0fb7d8865d7c879d76c0169fb81097f0cedd4bac811e96fe4f2d58c947`，hvigor BUILD SUCCESSFUL，未签名）。
- 2027-01-02：共用移动端 H5 用本机 Chrome + playwright-core 在 390×844 验证无 JS 错误、无横向溢出，错指纹证书被拒绝；`tests/mobile-link.test.cjs` PASS=29 FAIL=0 并接入 `tests/run-all.sh`。
