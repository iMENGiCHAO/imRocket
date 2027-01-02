# iMrocket Link 移动端（Android / HarmonyOS）

`iMrocket Link` 是 macOS 主客户端的局域网远程控制伴侣：在手机上查看 Mac 上的 iMrocket 连接状态、切换模式与节点、体检节点、切到最快节点、一键自愈，不经过任何云端。设备级 VPN 需要各平台专用 VPN 权限与分发签名（见仓库 `docs/CROSS-PLATFORM.md` 的移动端规划），与这个伴侣端分开。

## 界面预览（390×844 手机视口，演示模式）

| 状态 | 节点 | 设置 | 配对 |
| --- | --- | --- | --- |
| ![状态](../docs/images/mobile-status.png) | ![节点](../docs/images/mobile-nodes.png) | ![设置](../docs/images/mobile-settings.png) | ![配对](../docs/images/mobile-pairing.png) |

## 目录

| 路径 | 说明 |
| --- | --- |
| `shared/www/` | Android WebView 与 HarmonyOS Web 组件共用的界面与配对协议（HTML/CSS/JS，零外部依赖） |
| `../android/` | Android 原生壳（Java + 系统 WebView）、证书指纹固定 HTTPS 桥、APK 构建脚本 |
| `../harmonyos/` | HarmonyOS Stage 模型工程（ArkTS + Web 组件）、把配对证书写入应用沙箱并作为 `caPath` 精确信任锚的 HTTPS 桥、HAP 构建脚本 |

## 共用界面能力

- **状态**：连接状态、当前节点、内核版本、规则/全局/直连模式切换、系统代理/TUN/出口 IP 指标、自愈守护统计、一键自愈结果。
- **节点**：搜索、点击切换、体检全部节点（只读，不切节点）、切到最快节点、体检结果（可用/超时/当前延迟/最快 Top 5）。
- **设置**：查看与复制配对链接、重新配对、解除配对、安全边界说明、演示模式。
- **演示模式**：在没有 Mac 的局域网环境也能查看完整的数据状态（数据全部为演示值，会明确标注“演示模式”）。

## 配对协议

Mac 的 iMrocket「设置 → 远程控制」生成：

```text
imrocketlink://pair?host=192.168.1.20&port=47821&token=<32字节URL安全令牌>&fp=<证书 DER 的 SHA-256 冒号指纹>&cert=<证书 DER 无填充 base64url>
```

- `fp` 是证书 DER 的 SHA-256（大写冒号分隔），`cert` 是同一张证书 DER 的 base64url，用来把证书本身作为信任锚，避免只信任系统 CA 时无法验证自签证书。
- 手机端配对时先校验 `cert` 解码后的 SHA-256 与 `fp` 一致，再把证书写入本机配置；不一致直接拒绝配对。
- Android 在原生 HTTPS 请求中只信任指纹匹配的证书（`PinningTrustManager`），Hostname 校验由证书指纹固定替代，以兼容使用私有 IP 的自签证书。
- HarmonyOS 在 `@ohos.net.http` 中通过 `caPath` 指定写入应用沙箱的配对证书文件作为精确信任锚（API 12 的 `HttpRequestOptions` 不含 `caData`）；缺少 `cert` 的旧配对链接会提示重新从 Mac 复制。
- 所有 API 请求带 `Authorization: Bearer <token>`，仅访问 `https://<host>:<port>/api/*`。

## 构建

```bash
# Android（需要 JDK 17+、Android SDK platform 35 与 build-tools 35.0.0）
ANDROID_HOME=~/Android/sdk bash android/build-apk.sh

# HarmonyOS（需要 DevEco Studio 或 Huawei Command Line Tools，hvigorw 在 PATH 中）
export PATH="$HOME/harmony-clt/command-line-tools/bin:$PATH"
export DEVECO_SDK_HOME="$HOME/harmony-clt/command-line-tools/sdk"
export DEVECO_NODE_HOME="$HOME/harmony-clt/command-line-tools/tool/node"
bash harmonyos/build-hap.sh
```

Android 签名密钥位于 `android/keystore/imrocket-link.p12`（别名 `imrocket-link`，口令 `imrocket-link`），用于保证后续版本可覆盖升级；对外分发时可替换为自己的密钥。

## 验证边界

- 共用 H5 界面通过 Playwright + 本机 Chrome 在 390×844 手机视口跑过状态/节点/体检/设置/配对（含证书指纹不匹配拒绝）检查。
- Android APK 使用 Android SDK 35 真实编译、签名，并用 `apksigner verify`、`aapt2 dump badging` 核对签名、包名、minSdk 26 / targetSdk 35、权限与内嵌资源；当前环境没有 Android 真机/模拟器，安装到设备后的运行状态尚未实机验证。
- HarmonyOS 工程已用 Huawei Command Line Tools（compileSdkVersion 5.0.1.106）真实编译：`hvigor BUILD SUCCESSFUL`，`CompileArkTS`、`PackageHap` 通过，产出 `harmonyos/dist/iMrocketLink-1.4.1-harmonyos-unsigned.hap`（232 KB，sha256 `bfcc4b0f…`），包内包含 `ets/modules.abc`、`module.json` 与 `resources/rawfile/www/{index.html,styles.css,app.js}`。未配置华为签名，hvigor 明确提示 `No signingConfig found for product default`，产物为 unsigned HAP；真机安装需在 DevEco Studio 登录华为开发者账号自动签名（或使用 AppGallery Connect 申请的 profile 签名），本环境没有 HarmonyOS 真机，安装后的运行状态尚未实机验证。
- 回归测试：`node tests/mobile-link.test.cjs`（已纳入 `bash tests/run-all.sh`）校验共用界面语法与安全约束、Android 权限/WebView/指纹固定、PinTrust JVM 单测、APK 与 HAP 结构、Mac 配对链接 `cert=` 参数。
