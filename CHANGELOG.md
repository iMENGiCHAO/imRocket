# Changelog

> 说明：下方更早版本记录中的旧节点池 / 采集源 / `free-pool` 条目均为历史记录，相关能力已在 2027-01-01 移除，当前版本不再提供。

## 2027-01-02 — v2.0.12 节点数据打通、状态栏前五与 AI 控制面收尾（build9）

- **节点板块跨全部订阅汇总**：根因是 `fetchNodeGroups` 只取主策略组直接叶子、`fetchNodes` 只读进程内 `pickDelayCache`，两处各自判断新鲜度。新增 `allLeafProxyNames` 汇总全部策略组/订阅叶子并补齐顶层节点，新增 `resolveFreshDelay` 统一 10 分钟新鲜度（进程缓存与内核 history 取较新者，过期正值/失败不采信）；节点页、订阅未映射节点归入“其他节点”、状态栏统一使用同一集合。叶子去重改用共享 `Set<String>` O(1)，修复千节点订阅下节点页卡在“正在同步 0/0”的平方级退化。
- **状态栏点开显示网速前 5**：`MenuBarPopoverView` 只取 `delay > 0` 的 10 分钟内实测节点，按延迟升序最多展示 5 个，显示节点名、真实 `N ms` 与当前勾选；无有效结果时显示“暂无 10 分钟内测通的节点，打开主窗口测速”。实机弹层截图归档为 `docs/images/v2-menubar-top5.png`。
- **节点名国旗去重与地区补齐**：新增 `XTheme.displayNodeName` 移除名称开头自带的国旗 Emoji，节点列表、订阅节点行、节点详情、首页当前节点卡、状态栏前五统一复用；补齐捷克、新西兰、瑞士、波兰等常见地区旗帜映射，避免与 NodeAvatar 叠加成两枚国旗。
- **AI 智能体控制面扩到 17 工具**：新增 `imrocket_policy`（不带参数只读；写 `smartPickGroup`/`smartPickCross` 必须 `confirm: true`，固定节点只保存开关、不解锁不改出口）与 `imrocket_import_source`（必须 `confirm: true`，接受订阅 URL、单节点分享链接或 Base64，复用应用已有 `addSubscription` 导入链路热应用，返回公开免费节点稳定性/隐私/合规风险提示）。macOS 原生 `Engine.swift` 新增 `GET/POST /policy`、`POST /import`；Electron `control-server.ts`/`index.ts` 同步接线。应用不恢复免费节点池、不内置网络爬取。
- **文档与截图刷新**：真实界面截图为已安装最终应用真机窗口捕获（宽屏 980×697、紧凑 480×697、状态栏弹层 350×334），覆盖 13 张宽屏/紧凑/深色界面 + 1 张状态栏前五共 14 张归档 `docs/images/`；`v2-banner.png` 用同批首页重新合成（1600×520，sha256 `3fb950486928276d94b4da5fdc1a493a14169ef8067afd5e62902e753ee63328`）。README、SCREENSHOTS、FEATURE-MATRIX、USER-GUIDE、STABLE-BASELINE 同步 17 工具/2 资源/4 提示词与节点数据口径；新增 `docs/ENGINEERING-AUDIT-2027-01-02.md` 记录全仓审计、外部 glash 参考评审与验收证据。
- **构建与验收（build9）**：`swiftc -typecheck` rc=0，`npm run typecheck:node` rc=0，`tests/smart-pick-freshness.test.cjs` PASS=69 FAIL=0；原生壳 universal（`x86_64 arm64`）重编，`build/native-shell/iMrocketNative` sha256 `01c3f8e94e4fcb82c2c2ba6e825d7ba601ee4496585ee52a01affd7d06482b91`；DMG `dist/iMrocket-2.0.12-universal.dmg` 348,901,711 B，sha256 `38762ab8c370c97a60a4a6600efa10ada123d2735530ad2b6cfe039f2aeee38d`，`hdiutil verify` VALID；覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，包内原生壳 sha256 `821e7b0bade71e1dbff811395cb5c5c6a56883f4435d543cb9dd944cd0add3fd`；`scripts/verify-live-mac.sh` PASS=8 FAIL=0，真机节点页显示“全部订阅 · 当前有网速 2 个 / 共 1163 个 · 最快 224 ms”，控制通道 `/quit` 后系统代理三项 Enable 归零；全量 `bash tests/run-all.sh` 130 套件全部通过（`SUITES_FAILED=0 ASSERT_TOTAL=2311 FULL_RC=0`）。发布已闭环：commit `f2fe2d7` 已推送 `main`，`v2.0.12` 标签已移动至该提交；GitHub Actions `release-desktop.yml` run `53308823026` 成功重编 Windows（NSIS 161,424,526 B / zip 205,378,604 B）与 Linux（AppImage 190,208,146 B / deb 153,068,092 B / tar.gz 181,069,344 B），本机已验证的 universal DMG（348,901,711 B）同步上传；`latest.json` 中 darwin / win32 / linux 三端 sha256 与大小均已刷新为本次构建（darwin `38762ab8…ee38d`，win32 `2ce19233…1198`，linux `91e6a526…d363`）。

## 2027-01-02 — v2.0.12 界面适配补丁：边栏展开时内容区不重复显示 LOGO（build6）

- **响应式品牌图标**：`HomeTabView.connectionCard` 与 `SettingsTabView` 页头仅在 `!wideMode`（边栏收起/紧凑窗口）时显示 `MainStatusIcon`；边栏展开时 LOGO 只在左侧边栏出现，右侧首页连接主卡与设置页头不再重复显示图标，避免同一屏出现两枚品牌标识。
- **回归与截图**：`tests/smart-pick-freshness.test.cjs` 新增响应式断言（PASS=58 FAIL=0）；`swiftc -typecheck` rc=0。最终安装包 `--snapshot-ui` 重导 13 张 `docs/images/v2-*.png`，确认 `v2-home-wide.png`/`v2-settings-wide.png` 内容区无 LOGO、`v2-home-compact.png` 保留 LOGO；`v2-banner.png` 同步更新（sha256 `25ea006bc0b2df57…`）。
- **build6 构建与真机验收**：`dist/iMrocket-2.0.12-universal.dmg` 348,807,055 B，sha256 `b872abc6227c148e2fa35d7e0f6b71bfa2570f1156eafd32013474118a79bc2e`，`hdiutil verify` VALID；`build/native-shell/iMrocketNative` sha256 `dd7eaa3aa52ca0e1f0f0b293e977c20b7263c9f7f6966817469034c9073b71a0`；覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，版本 2.0.12、`x86_64 arm64`，安装包原生壳 sha256 `b4c624d35aa3d6b66b83592d5f2a981e6c577b589995e5a251d585a8555652d6`。真机启动 `coreRunning=true, sysProxyActive=true, coreVersion=v1.19.36, node=🇫🇷 法国 03`，`curl --proxy http://127.0.0.1:7897 https://www.gstatic.com/generate_204` 返回 204；退出后 `scutil --proxy` HTTP/HTTPS/SOCKS Enable 全 0、无 `iMrocketNative`/`mihomo` 残留，直连百度返回 200。
- **跨平台 CI**：`release-desktop.yml` workflow_dispatch（tag `v2.0.12`，commit `8eb534d`）成功，Windows NSIS + zip、Linux AppImage + tar.gz + deb 已上传 Release 并刷新 `latest.json`。

## 2027-01-02 — v2.0.12 界面打磨：节点总数/全部节点视图、紧凑工具栏图标化、品牌图标统一（build5）

- **节点板块“只显示几个节点”排查与修复**：核对真实本机数据（5 条订阅共 1,168 个节点，mihomo `PROXY` 组 1,167 项，`native.log` 记录 `delay batch __all__: 5/1153 alive`，快照时实测仅 2 个节点有正延迟），确认不是板块数据未打通，而是节点页按既定规则只展示当前 10 分钟内实测有速度（`delay > 0`）的节点。为避免用户误以为测速结果丢失，`NodePageView` 顶部改为显示「全部订阅 · 当前有网速 N 个 / 共 M 个 · 最快 xxx ms」，并新增「显示全部」切换条：其余未测通/无速度节点会明确计数，切换后展示全部订阅节点（无速度节点灰色弱化、延迟显示 `-- ms`），仍保持默认扁平、不按订阅分组。测速结果的时效缓存、失败即清除旧正缓存、单测/批量测速回写与 `dataRevision` 刷新逻辑不变。
- **紧凑模式订阅页工具栏不再折行**：`XPrimaryButtonStyle` / `XSecondaryButtonStyle` 增加 `iconOnly` 圆形模式；边栏收起（`wideMode == false`）时「全部测速 / 全部更新 / 添加」只显示 32×32 圆形图标按钮并各自带 `.help` 悬停提示与无障碍标签，边栏展开时仍显示图标 + 文字。
- **图标与 LOGO 统一、移除旧版红色飞机**：`MainStatusIcon` 改为直接使用与边栏、设置页、程序坞一致的蓝底白火箭 `BrandIcon.image`（不再混用黑红剪影，也不叠加状态色点）；菜单栏弹窗头部改用同一品牌 LOGO；`updateStatusIcon` 资源缺失兜底由红色 `paperplane.fill` 改为品牌 LOGO；旧版 `native/menubar.swift` 的 `paperplane` 也替换为火箭托盘资源。全仓主应用源码不再出现 `paperplane` 与 `planeTint`。
- **截图与文档**：最终安装包 `--snapshot-ui` 重新导出 13 张 `docs/images/v2-*.png` 覆盖归档；`docs/images/v2-banner.png` 替换为含新首页与统一 LOGO 的横幅（sha256 `553c0abcda147999…`）；`docs/SCREENSHOTS.md`、`docs/FEATURE-MATRIX.md`、`docs/CROSS-PLATFORM.md`、`docs/STABLE-BASELINE.md`、`README.md`、`CHANGELOG.md` 同步节点总数/全部视图、紧凑图标工具栏、品牌统一与多平台下载表。
- **回归门禁**：更新 `tests/tray-icon.test.cjs`、`v110-menubar`、`v160-consolidation`、`v171-xig-native`、`smart-pick-freshness`、`docs-consistency` 断言并新增紧凑工具栏/全部节点视图检查。`swiftc -typecheck`（9 个原生模块）rc=0；`npm run typecheck` rc=0；`npm run lint` rc=0；`bash tests/run-all.sh` 130 套件首轮 128 通过，`tray-icon` 因旧断言失败已更新后重跑 PASS=7 FAIL=0，`v090-singbox-kernel` 在高宿主负载下延迟测试超时、单独重跑 PASS=37 FAIL=0；`smart-pick-freshness` PASS=57 FAIL=0、`docs-consistency` PASS=9 FAIL=0、`mobile-link` 通过、`native-speedtest` PASS=6 FAIL=0。
- **build5 构建与真机验收**：`dist/iMrocket-2.0.12-universal.dmg` 348,828,816 B，sha256 `10484dc2593cc61aaa9f6425a32a056dee9495636b0cd9194ae834a7c0cf1cd5`，`hdiutil verify` VALID；`build/native-shell/iMrocketNative` sha256 `7548be925920c0fd1a8420c65aa6d27f1ec26d91bf5889122851efcb4a27c902`。覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，版本 2.0.12，`lipo -archs` 为 `x86_64 arm64`，安装包原生壳 sha256 `9f8c5981273312759b00718b48e3b4bc8344a4fc01394dd71be2ecc9fbcaf15a`、worker sha256 `756547a00d055452f536c59c9bddb4e78e9947cc02f5caa0557d9a8e47aa420f`。真机启动控制接口返回 `version=2.0.12, coreRunning=true, sysProxyActive=true, coreVersion=v1.19.36, node=🇫🇷 法国 03, exitIp=62.210.124.146`；`curl --proxy http://127.0.0.1:7897 https://www.gstatic.com/generate_204` 返回 204；`POST /speedtest?via=direct` HTTP 200 返回 `latencyMs=240.2, jitterMs=79.3, downMbps=3.5, upMbps=3, durationMs=34295, elapsedMs=36681, server=https://speed.cloudflare.com`；退出后 `scutil --proxy` HTTP/HTTPS/SOCKS Enable 全归 0，无 `iMrocketNative`/`mihomo` 残留，直连百度返回 200。

## 2027-01-02 — v2.0.12 跨平台交付：Android / HarmonyOS 局域网伴侣与配对证书信任锚

- **配对链接新增 `cert` 信任锚**：`native/shell/RemoteLink.swift` 的 `info().pairUrl` 追加 `cert=<证书 DER 无填充 base64url>`；移动端配对时用 WebCrypto 计算 `cert` 的 SHA-256 并与 `fp` 比对，不一致拒绝配对；Android 保存配置保留 `certPem`，HarmonyOS 将证书写入应用沙箱并以 `caPath` 作为精确信任锚（API 12 `HttpRequestOptions` 无 `caData`）。`tests/native-shell-tests.swift` 与 `tests/mobile-link.test.cjs` 校验该参数；原有 iOS 解析器会忽略额外参数。
- **共用移动端界面**：新增 `mobile/shared/www/{index.html,styles.css,app.js}`（零外部依赖，状态 / 节点 / 设置三栏，演示模式、配对、体检、切最快、一键自愈、自愈守护），Chrome 390×844 实测无横向溢出与 JS 错误，错误指纹证书被拒绝并显示明确提示；真实 Mac `remote-link-cert.pem` 构造的带 `cert` 链接可保存，配对链接复制保留 `cert`。4 张 1x 真机视口截图归档到 `docs/images/mobile-{status,nodes,settings,pairing}.png`。
- **Android 原生壳**：`android/` 原生 Java + 系统 WebView，`PinTrust` 仅信任配对指纹匹配的证书（SHA-256 常量时间比较、拒绝客户端证书），禁用明文流量/混合内容/跨文件源访问，配置存应用私有存储；原生 `imrocketlink://pair` 深链。使用 Android SDK 35（`aapt2/javac/d8/zipalign/apksigner`）真实构建 `android/dist/iMrocketLink-1.4.1-android.apk`（141 KB，sha256 `8226b3186d9501d4a2099a2258c0ba8a79c140f81377cb87f1441b3d087a3396`，签名证书 SHA-256 `d318f52559f82ba61257a6435fa287528c34f36b91693ed3a9713b822bcaa68a`，包名 `com.imengichao.imrocketlink`，versionName 1.4.1，minSdk 26 / targetSdk 35，仅 INTERNET 权限，内嵌共用界面资源）；`bash android/test-pin.sh` JVM 单测 `PASS=8 FAIL=0`；当前环境无 Android 真机/模拟器，安装运行未实机验证。
- **HarmonyOS Stage 工程**：`harmonyos/` ArkTS + Web 组件，AppScope 包名 `com.imengichao.imrocketlink`，API 12（5.0.0）；`@ohos.net.http` 使用 `caPath`、`usingProxy: false`，配置与证书存应用沙箱。使用 Huawei Command Line Tools（compileSdk 5.0.1.106）真实编译：`CompileArkTS` 41.4 s、`PackageHap` 4 s、`hvigor BUILD SUCCESSFUL`，产出 `harmonyos/dist/iMrocketLink-1.4.1-harmonyos-unsigned.hap`（232 KB，sha256 `bfcc4b0fb7d8865d7c879d76c0169fb81097f0cedd4bac811e96fe4f2d58c947`），包内含 `ets/modules.abc`、`module.json`、`resources/rawfile/www/{index.html,styles.css,app.js}`。未配置华为签名（hvigor 提示 `No signingConfig found for product default`），真机安装需在 DevEco Studio 登录华为开发者账号自动签名；当前无 HarmonyOS 真机，安装运行未实机验证。
- **移动端门禁**：新增 `tests/mobile-link.test.cjs`（29 项）覆盖共用界面语法与安全约束、Android 权限/WebView/指纹固定、PinTrust JVM 单测、APK/HAP 结构、HarmonyOS 配置与 Mac 配对链接 `cert=`，已纳入 `tests/run-all.sh`。
- **跨平台桌面**：Windows / Linux 由 GitHub Actions `release-desktop.yml` 在目标 runner 上真实构建并执行打包冒烟、启动检查后上传 Release；本轮通过 `workflow_dispatch`（tag `v2.0.12`）重跑，结果与资产见 `docs/CROSS-PLATFORM.md` 与 `docs/STABLE-BASELINE.md`。

## 2027-01-02 — v2.0.12 原生首页网络测速与外部端点兜底

- **原生首页网络测速**：`native/shell/AppUI.swift` 首页新增 Apple 设置风格分组卡片「网络测速」，四列展示平均延迟、抖动、下载、上传；提供「代理测速 / 直连测速」两个按钮，运行中锁定并显示进度提示，代理测速要求内核已连接；卡片底部显示测速方式、出口边缘节点、备用线路标记与耗时，并展示最近 3 条历史与「测速记录 · 最多 30 条」说明、支持清空记录。`native/shell/Support.swift` 新增 `SpeedHistoryStore`（`speed-history.json`，倒序追加、最多保留 30 条、权限 0600，忽略非法 JSON）。
- **worker 与控制通道**：`src/worker/index.ts` 新增 `speedtest` 命令（`--via proxy|direct`、`--port`、`--proxy-host`、`--base-url`、超时与窗口参数；代理模式缺少本地端口返回明确错误），复用 `src/main/speedtest.ts` 的 `runSpeedtest`；`native/shell/Engine.swift` 新增 `runSpeedtest` 与独立控制路由 `POST /speedtest?via=proxy|direct`（120 秒等待、不占用引擎串行队列），成功结果自动写入历史。
- **外部端点兜底**：真实网络复现 `speed.cloudflare.com/__down?bytes=0` 被 Cloudflare 人机校验返回 403 后，`runSpeedtest` 增加可关闭的备用线路：主延迟失败时改用 CacheFly 静态文件 HEAD 采样；主下载/上传失败时分别切换 CacheFly 5MB 测试文件与 httpbin POST，并在结果中标记 `fallback: true`；设置自定义 `baseUrl` 或 `IMROCKET_SPEEDTEST_BASE` 时默认不访问外部备用端点。补充 `tests/native-speedtest.test.cjs` 7 项（worker 直连/代理/环境覆盖/缺端口校验、主端点 403 两条兜底路径与原生接线静态断言），`native-shell-tests.swift` 增加测速历史断言，`tests/run-all.sh` 纳入新套件。
- **最终构建与验收（build4，含 RemoteLink 配对证书参数）**：native 全模块 `swiftc -typecheck` rc=0、`npm run typecheck` rc=0、`npm run lint` rc=0；`v150-native` PASS=69 FAIL=0（含 Swift 原生离线单测与 RemoteLink `pairUrl` 带 `cert=` 断言）、`native-speedtest` PASS=7 FAIL=0、`v120-workstation` PASS=21 FAIL=0、`docs-consistency` PASS=9 FAIL=0、`smart-pick-freshness` PASS=55 FAIL=0；全量 `bash tests/run-all.sh` 在 build4 上重跑（结果见下条跨平台交付记录）。Native 壳 universal 重编（`x86_64 arm64`，编译产物 `build/native-shell/iMrocketNative` sha256 `cbc942c375230dc88ab0c43a34edf7a593f47cc27d53a000da2578eaec6f5638`）；DMG `dist/iMrocket-2.0.12-universal.dmg`（348,885,518 B，sha256 `b1fd110babb8478c31c374e1b8c45f7510a9c1eb41c2239a441b4c767c964699`，`hdiutil verify` VALID）；覆盖安装 `/Applications/iMrocket.app` 后 `codesign --verify --deep --strict` 通过，安装包原生壳 sha256 `448a8a9028347de10d57328a9fe1827287c913cf2d893c6e734718df4324b2c9`、worker sha256 `756547a00d055452f536c59c9bddb4e78e9947cc02f5caa0557d9a8e47aa420f`。最终安装包真机启动后控制接口返回 `version=2.0.12, coreRunning=true, sysProxyActive=true`（系统代理指向 `127.0.0.1:7897`），真机直连测速 HTTP 200：延迟 430 ms、抖动 194.8 ms、下载 15.6 Mbps、上传 25.1 Mbps、耗时约 26.9 秒；此前同一测速链路的实机代理测速 HTTP 200：延迟 384 ms、抖动 10.5 ms、下载 16 Mbps、上传 19 Mbps。
- **截图与文档**：用最终安装包二进制在隔离数据目录重新导出 13 张 `docs/images/v2-*.png`，宽屏与紧凑首页均确认显示网络测速卡且紧凑历史行不截断；`docs/images/v2-banner.png` 同步用新宽屏首页合成（1600×520，sha256 `b48a5abd9e9fa5ac729d7835cc6ad261e56db11012099cd42e290753c6973867`）；README、`docs/FEATURE-MATRIX.md`、`docs/USER-GUIDE.md`、`docs/SCREENSHOTS.md` 同步更新。

## 2027-01-01 — v2.0.12 选网时效性修复与节点信息架构重整

- **智能选优时效性**：原生守卫不再等 10 分钟才复评存活节点，改为正常 3 分钟复评、待确认 60 秒复核；当前节点实测连续 2 次 ≥900ms（或单次 ≥2000ms）判定明显变慢，60 秒内进入复评并允许“实测快 40% 以上”的候选切换，不再被历史成功率长期卡在慢节点；自动选优现场测速短名单由 12 扩到 24，短名单只把 3 分钟内测速缓存、30 分钟内质量样本当健康优先，过期记录重新落入等距抽样。Electron 侧同步 3 分钟自动复评、10 分钟确认窗口、24 候选与慢节点阈值。
- **节点/首页/订阅信息架构**：首页移除「服务器」节点列表，只保留连接状态、实时速率、智能选优与健康自愈；节点页承接原服务器列表并改为跨全部订阅扁平展示“当前有效且有实测网速”的节点（延迟 > 0，按延迟排序，不按订阅分组），支持搜索、单节点/全量测速、切换、锁定、查看编辑、更新全部订阅，冷启动连接后自动测速、每 2 分钟自动刷新；原节点页的分组展开、完整明细与编辑能力合并到订阅页每条订阅卡片下的展开/收起节点列表（含协议、实时延迟、当前标识、切换、单测、节点详情编辑、复制名称，较多节点分批展开）；节点页与首页不再用内核 history 旧值冒充当前网速，首页实测延迟只取 10 分钟内缓存；节点页延迟优先使用 10 分钟内实测缓存。
- **首页与板块视觉收敛（Apple HIG）**：移除上一轮过度设计的彩色「运行概览」四瓦片、蓝色「切换」按钮块、胶囊式状态徽标与带色块的空态卡片，恢复应用既有的原生苹果风格；首页使用一张 Apple 设置风格分组卡片承载「当前运行」：上行是当前节点（名称 / 锁定或自动选择 / 实测延迟 / 右侧披露箭头），下行三列是路由模式、订阅节点数与本地端口，节点名与副标题在紧凑窗口完整显示；智能选优 / 健康自愈恢复原双卡版式，紧凑布局标题不再截断；节点页加载骨架保留在 `ScrollView` 内修复顶部裁切；订阅展开 / 收起恢复为克制的文字 + 箭头披露，保留头部「共 N 个订阅 · M 个节点」汇总与展开区节点数。
- **回归门禁**：`tests/smart-pick-freshness.test.cjs` 扩到 40 项（覆盖首页原生分组式当前运行卡、禁用看板式数据瓦片、紧凑副标题、节点页加载骨架、订阅页汇总与展开披露）；同步更新 `v171-xig-native`、`p0-stability`、`stable-audit` 的旧口径断言；`docs/FEATURE-MATRIX.md` 更新首页信息架构与 128 个套件。
- **验证与发布物**：`npm run typecheck` rc=0、`npm run lint` rc=0；`smart-pick-freshness` PASS=40 FAIL=0；`v150-native` PASS=69 FAIL=0；全量 `bash tests/run-all.sh` 128 套件全部通过（`SUITES_FAILED=0 ASSERT_TOTAL=2270`）；原生壳 universal 重编（`x86_64 arm64`，编译产物 sha256 `f790d6681d032d18bc154a7dc220170344d075f1bcceb330ab7c25370c816c00`）并打包、覆盖安装 `/Applications/iMrocket.app`（`codesign --verify --deep --strict` 通过，安装包原生壳 sha256 `b6a3e114a0ce3887bb2a96a71b6beb842bdc95d9c35a207c9ca570d6dc7a5d18`，worker sha256 `e2e7b4a6666fc55f80488cf04b1438faf0ac5d6995e1e6f87e172af54a09bdc5`）；实机启动 `coreRunning=true, coreVersion=v1.19.36, sysProxyActive=true`（系统代理指向 `127.0.0.1:7897`，出口 `216.167.38.175`，`curl --proxy` 返回 200），控制通道 `/quit` 退出后系统代理三项 Enable 全 0、无 `iMrocketNative`/`mihomo` 残留、直连 `curl --noproxy` 返回 200；DMG `dist/iMrocket-2.0.12-universal.dmg`（348,627,245 B，sha256 `29e68fbd3191a2d357db2013328d80157dbf353ed0dd6e0819b1dfeccaebb5e0`，`hdiutil verify` VALID）；13 张宽屏 / 紧凑 / 深色真实界面截图全部归档到 `docs/images/v2-*.png`，新增 `docs/SCREENSHOTS.md` 完整图库；README 界面预览扩展为首页（宽屏 / 紧凑）、节点页、订阅页、设置页（宽屏 / 紧凑）并链接完整图库，横幅同步更新为修正后的首页。

## 2027-01-01 — v2.0.12 工程加固：代理链与回环地址不变量、性质测试、热点基准

- **系统代理回环识别补齐（JS + 原生）**：`isLoopbackProxyHost` 支持 `127/8` 简写（如 `127.1`）、`localhost` / `*.localhost`、IPv6 环回任意展开（如 `0:0:0:0:0:0:0:1`、`0::1`）以及 IPv4 映射/兼容形式（`::ffff:127.0.0.1`、`::ffff:7f00:1`）；`isOwnProxyState` 复用同一判定。原生 `native/shell/Support.swift` 同步这套判定，`isOwn` / `isOwnAnyPort` / 非启用态归一化均复用，退出/崩溃/强杀还原不会把非标准写法的回环地址当作远端代理写回死端口。
- **代理链悬空与成环修复**：`buildConfig` 在最终保留节点集合上校验 `dialer-proxy` 目标存在且非自引用，并用三色标记断开有向环；`buildSingboxConfig` 改为先无 detour 映射得到真实出站 tag 集合，再校验 `detour` 存在/非自引用并断环，修复上游节点为 sing-box 不支持协议（如 ssr、tailscale）时写出悬空 `detour` 的问题，同时将逐节点线性 `.some` 查找改为 O(1) 查表。
- **智能选优短名单去重与解析预计算**：`shortlistPickCandidates` 输入含重名时先保序去重，不再让同一节点重复占测速名额；速度标注解析预计算一次并对不含 `/s` 的节点名做快速返回。
- **性质测试固化**：新增 `tests/property-invariants.test.cjs`（13 组性质、1,540 个固定种子随机/边界用例），覆盖回环分类、快照归一化幂等、`isOwnProxyState` 一致性、Windows ProxyServer 编解码往返、短名单、悬空引用剪枝、mihomo/sing-box 配置引用完整与无环、Shadowsocks 分享 URI 往返、解析器不抛异常、规则幂等与订阅筛选子集；已加入 `tests/run-all.sh`。原生 `tests/native-shell-tests.swift` 新增 4 项 `127.1` 与 `::ffff:127.0.0.1` 快照还原/守护脚本断言。
- **性能基准**：新增 `scripts/bench-core-hotpaths.cjs`，同机相邻对比记录在 `docs/PERFORMANCE.md` 第 5 节。5000 节点链式 sing-box 配置生成由 `3237.99ms` 降至 `315.49ms`（约 10.3×，复杂度由 O(n²) 降为 O(n)）；20,000 节点短名单单次耗时由 `56.09ms` 降至 `38.02ms`。其余热路径在极高宿主负载下噪声较大，未宣称稳定提升；全应用 100× 与“删除一半代码且不破坏功能”未作为事实承诺，避免凑指标破坏功能。
- **不变量文档**：新增 `docs/INVARIANTS.md`，给出 I1–I6 的不变量形式、证明思路、本轮反例与验证方式，并注明并发 I/O 由集成测试覆盖、未引入 TLA+/Lean，不宣称全仓完全形式化。
- **验证**：`npm run typecheck` rc=0、`npm run lint` rc=0；`node tests/property-invariants.test.cjs` PASS=13 FAIL=0；`node tests/v150-native.test.cjs` PASS=69 FAIL=0（含 Swift 原生离线单测）；全量 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2228`。

## 2027-01-01 — v2.0.12 协议与导入分享补强、退出清空系统代理（杜绝整机断网）

- **Tailscale 节点全链路**：订阅/单节点解析白名单加入 `tailscale://`，规范化并校验字段（auth-key、exit-node、state-dir、hostname 等），应用托管持久 `state-dir`（`<userData>/tailscale/<哈希前缀>`）并生成缺省 hostname；分享协议支持 `tailscale://` 双向解析/生成；节点编辑支持 Tailscale 分支并禁止改写托管 `state-dir`；sing-box 内核给出明确的跳过原因；worker `node-detail` 与原生壳节点详情返回分享 URI；原生与 Electron 节点表单同步加入 Tailscale 字段。
- **原生导入与分享**：原生「添加订阅」支持「从剪贴板粘贴」「读取二维码图片」导入；节点详情支持「复制分享链接」「分享二维码」；订阅输入自动识别 `tailscale://` / `anytls://` / `snell://` / `mieru://` / `ssh://` / `awg://` / `amneziawg://` / `http(s)://` 等节点前缀并交给统一导入通道。
- **退出清空系统代理（修复退出后整机断网）**：定位到旧用户数据 `sysproxy-snapshot.json` 保存了历史其他工具遗留的本机回环代理 `127.0.0.1:10808`（已无进程监听），退出还原时把系统 HTTP/HTTPS/SOCKS 重新写回该死端口，导致退出应用后整机无法联网。现在原生壳与 Electron 两端在快照归一化、退出还原、脱离进程守护脚本中统一把所有回环地址（`127.0.0.1` / `localhost` / `::1`）快照清空为关闭+空白，只还原真正的远端公司代理；原生 `shutdownForQuit` 等待还原窗口从 1.2s 放宽到 4.2s，确保系统代理清空后再停内核。
- **回归门禁**：`tests/sysproxy-state.test.cjs` 新增/改写为“退出清空本机回环代理、远端代理保留”；`tests/native-shell-tests.swift` 增加旧快照启用态 `127.0.0.1:10808` 的直接还原与守护脚本回归；`tests/tailscale.test.cjs` 8 项覆盖协议解析往返、状态目录托管、真实随包 mihomo `-t` 校验与真实 worker `node-detail` 返回分享 URI。
- **验收与发布物**：`npm run typecheck` rc=0、`npm run lint` rc=0；全量 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2215`（`sysproxy-state` 14/0、`tailscale` 8/0、`i18n-full` 7/0、`v150-native` 69/0、`docs-consistency` 9/0）；Swift 原生离线单测 `pass=144 fail=0`。原生壳重新编译 universal 成功（`build/native-shell/iMrocketNative` sha256 `263cae33cc24116dfbb1b7faeb86039e3ebfa81c3371136e329507132a763500`）；Universal DMG `dist/iMrocket-2.0.12-universal.dmg`（348,694,660 B，sha256 `5abdde02c4c8e5efd1877ca05052dccd9090fcc866769a43ca1e4b1de9fb00c3`，`hdiutil verify` VALID，`codesign --verify --deep --strict` 通过），安装包内原生壳 sha256 `7d297667b82f010f21273f2cc69e8a6c83f60d9e9ff49e59e702c5fcbf8fb4ac`、worker sha256 `2f7ee3e97578eee313206592582b3ca98cd510f1d3bb2630404998b32af08d5f`。
- **退出防断网实机验收（2027-01-01）**：新版安装到 `/Applications/iMrocket.app` 启动正常（`coreRunning=true, sysProxyActive=true`, 系统代理三项指向 `127.0.0.1:7897`）；实机向 `~/Library/Application Support/iMrocket/sysproxy-snapshot.json` 注入旧版遗留的启用态 `127.0.0.1:10808`（HTTP/HTTPS/SOCKS 全启用）后通过控制接口 `/quit` 退出：退出接口 1s 内返回，原生壳与内核约 5s 内全部退出，守护脚本清空完成，系统代理 `scutil --proxy` 的 `HTTPEnable / HTTPSEnable / SOCKSEnable` 全部为 0 且无残留地址，直连 `curl --noproxy '*' https://www.baidu.com/` 返回 200，磁盘 `sysproxy-snapshot.json` 与 `sysproxy-restore.sh` 均已清理；`native.log` 记录 `shutdownForQuit` 等待窗口 4.2s 后由守护脚本完成清空。

## 2027-01-01 — v2.0.12 全栈稳定性补强：TUN 防锁网、助手绑定校验、删空节点自动关 TUN

- **TUN 防锁网**：开启 TUN 前校验可用节点（运行内核 `/proxies` 与落盘配置 worker `list-nodes` 双通道），无节点或无法确认节点配置时拒绝开启并提示原因；订阅删空或更新后无节点时自动关闭 TUN 恢复网络；TUN 开启后当前出口连续 2 次探测无响应（约 60 秒确认）自动关闭 TUN 并撤下刚恢复的系统代理，避免整机流量被死节点锁死；热载配置成功但系统路由未生效时立即回滚关闭 TUN。
- **特权助手绑定校验**：原生壳解析 helper `PING` 的 `protocol + bin + home`，切换内核、更新内核或应用迁移后助手绑定失配时先重装/更新 helper 配置再启动；热重载与 TUN 热切检测到绑定失配直接走冷启动，绝不把新配置热载给旧内核。
- **删除/刷新订阅先剪枝**：worker 的 `remove-sub`、`import-sub`、`refresh-sub`、`update-subs` 先在草稿 settings 上清理 `pinnedNode / folders / groups / proxyChains` 悬空引用并内核预校验，通过后才落盘清理结果；预校验失败回滚订阅时不会误丢用户设置。实测 `remove-sub` 删除唯一订阅返回 `proxyCount:0`，`pinnedNode` 清空、`proxyChains:{}`、`folders[].names:[]`、`groups[].members:["DIRECT"]`。
- **Electron 智能选优短名单**：抽出纯模块 `src/main/node-shortlist.ts`：优先近期健康节点、名称自带速度标注节点，其余等距抽样覆盖节点池首尾；主进程 `smartPickNow` 对超过上限（自动 12 / 手动 32）的候选使用该短名单，不再只取遍历顺序前 N 个。
- **系统代理冲突识别**：`detectForeignProxyInServices` 跳过本应用代理时同时校验回环主机与端口，远端主机即使端口号与本应用相同也按外来代理处理。
- **验收脚本补齐**：`scripts/verify-live-mac.sh` 适配当前稳定版（TUN 不强制开启，只检查 enabled/active 一致；系统代理仅允许未开启或指向本应用本地端口；联网检查改为单次 `curl --proxy` 本地端口，不依赖系统代理）。
- **验证证据**：`npm run typecheck` rc=0、`npm run lint` rc=0；全量 `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=2206`（新增真实模块单测 `node-shortlist` 8/0，`stable-audit` 38/0，`tun-pipeline` 23/0，`sysproxy-state` 13/0）。隔离原生端到端 `tests/e2e-native-isolated.cjs` 41/0；真实 root helper TUN 隔离测试 `tests/e2e-native-tun-isolated.cjs` 8/0（开/关 TUN、路由释放、系统代理未变）；空节点隔离调用 `/tun?enable=1` 返回 `{"ok":false,"tun":false,"message":"没有可用节点，无法开启 TUN（请先添加订阅或节点）"}` 且状态 `tunEnabled=false,tunActive=false`。重新打包安装 `/Applications/iMrocket.app`（2.0.12 Universal，`codesign --verify --deep --strict` 通过）：DMG `dist/iMrocket-2.0.12-universal.dmg`（348,668,990 B，sha256 `37c21cdcdcaabcfc9ae2116db018ecf1821a6c0476e67d197304c353535ba508`），安装 app 原生壳 sha256 `35c0ced37c2feeebbabcbc89c07789c27fc7e859a67b01e76dbbf89b2eae5ddd`、worker sha256 `49bb187e08f478a77879428f0a2333fc738362f18b3062e65eb2159291121e2c`。已安装应用实机只读检查 `scripts/verify-live-mac.sh` 7/8：应用版本、双架构 helper、控制接口/内核运行、TUN 状态一致、系统代理状态、helper 协议均通过；`generate_204` 1 项失败为用户当前订阅节点均不可达（日志 `home-fastest: probed 24 candidates ok=0`、`guard: no live candidate, fallback to AUTO group`），隔离环境真实代理转发链路已由原生 E2E 验证 200。
- **流程沉淀**：`.agents/skills/imrocket-agent-factory/SKILL.md` 新增已固化高频门禁（断网保护成对覆盖、助手身份校验、删减订阅草稿剪枝、代理归属识别、纯逻辑抽模块实测）。

## 2027-01-01 — v2.0.12 后续整理：下线旧节点池功能，单节点分享链接直接导入

- **移除旧节点池功能**：删除公开源采集、手动/自动采集、采集源管理与内置 `free-pool` 订阅（主进程模块、IPC、worker 命令、preload、Studio 订阅页卡片与源管理面板、原生订阅页卡片与弹窗、MCP 旧采集工具/提示词与随包技能说明）；公开文档与界面统一为「节点仅来自用户主动添加的订阅或单节点分享链接」。
- **旧数据安全迁移**：原生启动与 JS 启动/worker 迁移会按稳定 id 清理 `subscriptions.json` 中的 `free-pool` 订阅（不按名称误删用户同名自建订阅），清理 `settings.json` 中的 `freePool` 配置；JS 迁移落盘改为在 `subscriptions.lock` 文件锁内执行。迁移时删除旧生成配置及 `.bak`，随后立即从剩余订阅重建，避免旧节点继续参与配置生成或从备份回流。
- **迁移后遗症修复**：重建配置前从生成结果提取真实节点名，清理 `pinnedNode`、自定义分组、`folders`、`proxyChains` 中指向已删除节点的悬空引用，避免僵死锁定跳过智能选优与悬空 `dialer-proxy` 导致内核启动失败；原生壳同步内核代理表时若发现固定节点已不存在会自动解除锁定恢复自动选优；自动选优候选中移除旧节点名前缀优待逻辑，注释与 48 条候选上限对齐。
- **单节点直接导入修复**：原生「添加订阅」改为把输入统一交给 `import-sub --content`，由后台识别订阅地址、`vless://` / `vmess://` / `trojan://` / `ss://` 等单节点分享链接或 Base64 内容，修复之前原生表单把节点分享链接当 HTTP 订阅拒绝的问题。
- **测试与文档同步**：重写旧节点池移除与直接导入门禁，新增迁移/悬空引用清理/原生固定节点失效清理断言；更新 MCP 工具数量（15 工具 / 2 资源 / 4 提示词）、功能矩阵、稳定基线、TUN 验收、用户指南、README 与界面截图；删除旧采集源测试与旧 E2E 脚本。
- **复验与发布物（2027-01-01）**：`npm run typecheck`、`npm run lint` 通过；专项门禁与全量 `bash tests/run-all.sh` 通过（含 `singbox` 订阅自动组周期测速钳制断言更新为 3600s 懒测速）。隔离环境实测 JS worker 与原生壳迁移：日志出现 `[worker] cleaned dangling node refs before rebuild`、`migrate: removed legacy free-pool subscription (1 entry)`、`migrate: removed legacy settings.freePool`、`migrate: free-pool cleanup rebuild ok=true`；同名用户订阅保留，`pinnedNode/folders/groups/proxyChains` 悬空引用与旧 `config.yaml.bak` 清理。人为注入失效固定节点后原生壳日志 `pin: cleared stale pinnedNode GhostNode`，`/status` 返回 `coreRunning=true, pinnedNode=""`，恢复自动选优。重新打包安装 `/Applications/iMrocket.app`（2.0.12 Universal，签名校验通过）：DMG `dist/iMrocket-2.0.12-universal.dmg`（348,631,540 B，sha256 `52ec91fa52ba08ba9a5030d1a72cbe2d0ffccf5045beb93547eec7e7912cddc1`），包内原生壳 sha256 `ab7393d356fef5424676df3c3bdf77fdc6b777e84f12dcfa9e0171cab8ac6606`，包内 worker sha256 `0a104bb1461a8f20d951a1e987eb7cdb6a4980354077b4eff83b71b71a33a94f`。README 截图与横幅全部换成当前版本真实界面（本地代理模式、当前订阅节点），旧 `v2-home-compact.png` 删除；本机用户数据中陈旧 `config.yaml.bak`、`config.json`、`config.json.bak` 与 `node-quality.json` 中旧节点记录已清理。

## 2026-12-31 — v2.0.12 稳定版冻结：固定节点锁 IP、TUN 关闭恢复系统代理、守护误断网修复与资料清理

- **固定节点锁 IP**：修复进入设置页/回填智能选优开关/重建配置时误解锁 `pinnedNode`；首页当前节点后显示「已锁定 <节点>，不会随网速自动切换；点击解除锁定」，只有用户显式解除后才恢复组内/跨组自动选优。实机通过界面点击设置入口后锁定仍保持。
- **守护进程误撤系统代理修复**：控制器首次瞬时超时不再直接还原系统代理（此前会把正常网络“守卫”成断网）；改为仅内核进程确认不存在或连续失败确认（存活 3 次 / 进程消失 2 次）后才恢复系统代理并重启内核。
- **TUN 关闭恢复原系统代理**：开启 TUN 时保存 `sysProxyBeforeTun`，关闭 TUN 后若进入 TUN 前开着系统代理则自动重新接管，修复关闭 TUN 后流量直连像断网；修正 `applyPostCoreConnectedState` 覆盖该偏好导致恢复失效的问题。实测 `tun: pre-tun system proxy re-applied ok=true`，状态 `sysProxyOn=true / sysProxyActive=true`。
- **首页「服务器」最快节点**：从全部策略组汇总节点按实时/缓存延迟升序展示最快 6 条（原 10 条过长），后台探测收敛为 24 候选 / 16 并发 / 1.2 秒超时 / 90 秒节流；标题「最快 6」与说明同步。
- **配置构建**：剔除当前内核不稳定的 `MASQUE_` / `AmneziaWG-` 引用，并迭代裁剪空策略组及对已删组的引用；worker 重建通过，配置中两类引用均为 0。
- **Windows 弹窗**：非 macOS 主窗口/高级工具箱未指定位置时居中（源码同步）。
- **文档与仓库清理**：新增 `docs/STABLE-BASELINE.md` 冻结规则；重写 `docs/PERFORMANCE.md`、`docs/TUN-ACCEPTANCE.md`、`docs/SOAK-72H-STATUS.md`、`docs/VERSIONING.md`，更新 README、功能矩阵、跨平台说明与用户指南；删除过时的 v0.2/v0.5/v2.0.1 审计报告与失效视频说明；删除旧版 DMG/临时生成物与过期本地分支。
- **GitHub Release 清理**：下架旧提交构建的 macOS/Windows/Linux 资产与旧 `latest.json`，重新上传当前稳定版 macOS Universal DMG 与对应 `latest.json`；`v2.0.12` 标签指向当前稳定版提交。
- **启动与解锁后断网修复**：定位到热重载/重启会从 `cache.db` 恢复旧固定节点（实测为已失效的俄罗斯节点），解锁后若智能选优全部失败就继续挂在死节点上，系统代理又把全机流量导向死节点，看起来像整机断网。现在：① 启动连接、解锁固定、切换选优开关时先显式切回 `AUTO` 安全兜底，再实测选优，失败也保留 `AUTO`；② 守护每 30s 校验当前出口真实可用性，发现死节点且系统代理由本应用接管时立即还原系统代理保命，固定节点只暂停接管、不清 `pinnedNode`，节点恢复或切到活节点后自动重新接管系统代理；③ 设置页「解除固定」改走 `unpinCurrentNode()` 完整重建+选优链路；④ 智能选优短名单优先纳入近期实测健康节点，再等距抽样覆盖整个节点池，修复上千条历史失败记录挤掉可用快节点的问题。真机验证日志：`smart-pick: preselect AUTO for safety (was <旧固定节点>)`、`guard: egress dead (当前节点无响应) -> suspended system proxy restored=true`、`unpin: cleared pin -> smart-pick unavailable, kept AUTO fallback`、`guard: switched <旧节点> -> <新节点> (243ms)`、`guard: egress recovered -> re-applied system proxy ok=true`，恢复后 `generate_204` 返回 204、出口 IP 正常、`scutil --proxy` 三项为 0 或指向 7897 与应用状态一致。
- **验证**：`npm run typecheck:node` rc=0；`group-params` 21/0、`parity-batch` 6/0、`node-pin` 19/0、`health-guard` 15/0、`tun-guard` 30/0、`proxy-guard` 16/0、`lifecycle-guard` 5/0、`docs-consistency` 9/0。

## 2026-12-31 — v2.0.12 全量门禁修复与自治迭代流程落地

- 修复全量测试门禁中的三组失败：主题规则区不再硬编码颜色值，节点锁定徽标改用 `--pin-badge-*` / `--pin-ring` token；英文界面补齐「解除节点锁定」「展开或折叠订阅分组」；节点详情形态回归断言同步当前 `NodesTabView` 调用签名。
- 新增 `scripts/verify-live-mac.sh` 实机只读验收脚本：核对已安装应用版本、内置 helper 可执行性与双架构、控制接口与内核状态、TUN 生效、helper 协议、系统代理开关和 `generate_204` 返回码，把真实验收固化为可重复执行的命令。
- 修正本机 `/Applications/iMrocket.app` 内置 helper 与仓库最新版不一致的问题，更新后只重签外层应用并通过 `codesign --verify --deep --strict`。
- 借鉴 pstack 的工程方法新增 `.agents/skills/imrocket-agent-factory/SKILL.md`：把退出条件前置、复现优先、根因修复、小步验证、真实产物验收与重复错误固化写进项目级工作流，并在 `imrocket-iteration` 入口接入。

## 2026-12-30 — v2.0.11 流量账本采样迁入原生壳，常驻内存再省约 100MB

- 把流量账本采样从常驻 Electron-as-Node worker 迁入原生 Swift 壳（新增 `native/shell/FlowSampler.swift`）：仍按活跃 3 秒/空闲 6 秒轮询 `/connections`，连接结束时按最终字节落盘 JSONL 并维护 `.ids` 幂等索引；保留 30 天滚动清理与 `.sampler.lock`，Studio 打开时不会重复记账。
- 订阅节点映射改由配置构建/节点分组写出 `node-sub-map.json` 小缓存，原生采样器直接读取，流量账本按订阅聚合不丢失；删除 `src/worker/native-flow-sampler.ts` 冗余实现，同时移除 `FlowLedger` 已失效的 `writeOnly` 参数。
- 常驻快速 worker 空闲 120 秒无请求自动退出，需要时按需冷启动；后台常驻时不再长期占用约 100MB 内存，启动/退出路径均先结算在表连接再清理锁文件。
- 修复 TUN 模式无法启动：特权助手启动清理残留 pf/killswitch 时，`pfctl` 在异常状态下会无限阻塞，而 `run_fixed()` 的 `waitpid` 没有超时，导致助手卡死在监听 socket 之前、所有 TUN 请求都只能报「特权助手未就绪」。现在所有 `pfctl` 子进程最多等待 2 秒，超时强制结束并继续进入事件循环；安装命令在重启前额外清理残留 helper 进程与旧 socket；helper 协议号升级，安装命令会清理残留旧助手与 socket。
- 修复 TUN 启停在高负载机器上误判超时：内核启动需要加载完整 GeoSite 规则，CPU 繁忙时可能超过 22 秒，原先等待超时会主动停掉已启动的 TUN 内核并回退，造成 `tunActive`/`tunEnabled` 状态错乱。现已把 TUN 启动等待放宽到 75 秒、关闭 TUN 后恢复普通内核等待放宽到 60 秒、helper 拉起内核等待放宽到 30 秒，慢机器上也能稳定完成切换。
- 修复特权助手在磁盘繁忙时整体卡死：助手每次保存运行态都会对 `/Library/Application Support/iMrocket/helper.state` 调用 `fsync()`，该调用落在主线程，磁盘 I/O 繁忙时可无限阻塞，之后所有 TUN 启停请求都收不到响应。现已去掉运行态文件的 `fsync`（仅用于崩溃后恢复，写入仍走临时文件+原子重命名），并将 helper 协议号升到 3 强制替换旧助手；helper 的命令等待超时改用单调时钟并在超时后限时回收子进程，避免高负载下 `usleep` 漂移把主线程长期卡住；安装 plist 移除 `ProcessType Background`，防止 launchd 在 CPU 繁忙时无限节流后台守护进程（实测启动从数分钟降到约 5 秒）。
- 验证：`npm run typecheck` 通过；worker 重新构建并实测 `node-groups` 生成 195 条节点订阅映射；原生采样器用桩 `/connections` 做端到端落盘验证，JSONL 字段、`.ids`、订阅 id/名称、起止时间与上下行字节均正确；核心回归 `hardening` 21、`source-invariants` 77、`flow-ledger` 24、`p0-stability` 11、`docs-consistency` 9 等通过。

## 2026-12-30 — v2.0.10 修复进入设置页误解锁固定节点

- 修复 Mac 原生版进入「设置」页就解除节点锁定并弹出“已解除固定”提示的问题：根因是设置页回填 `smartPickGroup` / `smartPickCross` 时触发了 SwiftUI `onChange`，被误当成用户开启智能选优并写入清空 `pinnedNode`。
- 改为绑定 setter，仅在用户实际拨动开关时解除固定；进入设置页回显状态不再改写锁定节点，固定 IP 保持生效。
- 节点页改为按订阅链接来源分组为独立卡片（如「iM」等，与订阅页来源一致），每组可点击标题展开或收起，保留当前/锁定徽标、分组计数与单独测速；未归属节点收进「其他节点」。Mac 原生壳与 Windows/Linux 桌面节点页同步采用该分组方式，不再用策略组混排节点。
- Windows / Linux / 高级工具弹层统一居中显示：此前弹层 Teleport 到 body，`.app-shell.wide` 的居中规则匹配不到而落到屏幕底部；现默认居中并使用缩放淡入动画。
- 节点排序选择提升到窗口级状态：点「延迟/名称」或测速后自动按延迟排名，切换页面、点击别处或重进节点页均保持所选排序，不再回退默认；测速后与桌面端一致自动切到延迟排名（手动选「名称」除外）。
- 底层资源优化：流量账本常驻采样器改为活跃 3 秒/空闲 6 秒轮询，`lsof` 进程归因仅在确有缺进程名的 TCP 连接时每 15 秒补采一次（原为无条件 2.5 秒）；流量账本改为按需读盘 + 紧凑连接 ID 索引（`.ids`），重启时不再把整天 JSONL 解析成对象常驻内存，查询时临时读取；订阅映射缓存从 30 秒放宽到 5 分钟，降低常驻 CPU 与内存占用。

## 2026-12-30 — v2.0.9 节点锁定固定 IP 与桌面布局对齐

- 节点手动选择即固定出口 IP：写入 `pinnedNode`，主组强制保持 `select` 并置顶锁定节点；启动、热重载、订阅重建后自动恢复锁定，健康守护与后台智能选优在锁定期间全部跳过，不再自行换节点或回退直连；只有解除锁定后才恢复组内/跨组智能选优。
- 锁定状态可见且不打扰：首页状态卡、节点行与详情、节点页、策略组页、侧栏品牌区、Mac 原生首页/节点列表/侧栏/菜单栏提示与 Electron 托盘状态都显示「已锁定」，点击徽标或「解除锁定」即可恢复自动；去掉选择/固定节点后的成功弹窗。
- 智能选优桌面端补齐：Windows/Linux 主进程增加定时巡检与按组内/跨组策略实测选优，锁定时按钮禁用并拒绝覆盖，解锁后立即按策略选一次。
- 其他桌面平台宽屏外壳对齐 Mac 主打版：侧栏宽度 208px、顶栏 46px、概览固定为 首页 / 节点 / 连接 / 订阅，移除侧栏搜索框，搜索仍保留顶栏入口与快捷键。
- Windows TUN 模式落地：此前 Windows 在 `assertTunSafe` 与 `doStartCoreElevated` 两处被硬编码拒绝，所以点击开关只能看到「仅支持 macOS」。现在改为通过 Windows UAC 以管理员身份拉起隐藏 PowerShell 包装器托管 mihomo / sing-box，随包补齐 `wintun.dll`（含许可声明）；启动、停止、崩溃/退出时主进程消失都会回收内核，切换栈仍优先热更新；启动后校验 `Get-NetAdapter`/网卡列表确认真实 TUN 虚拟网卡出现，不只读 `/configs` 字段。Linux 暂仍使用系统代理模式。

## 2026-12-30 — v2.0.8 专业测速慢速链路修复

- 修复专业测速在慢速代理或裸网下固定 25MB 下载 / 10MB 上传容易整包超时报错的问题：下载改为 12 秒窗口结算已接收字节，上传改为分块流式写出并按窗口内真实写出字节计算吞吐。
- 窗口截断后仍返回延迟、抖动与可用吞吐，不再因为没下完整包把整次测速判失败；高速链路保持完整载荷测量。
- 更新测速说明文案与慢速链路端到端回归测试，真实 Cloudflare 端点在本机代理链路实测延迟 133ms、下载 8.4Mbps、上传 7.9Mbps，直连慢速链路 0.7/0.4Mbps 亦正常出结果。
- 本机 `/Applications/iMrocket.app` 升级到 v2.0.7，验证启动自动接管系统代理三项开关正常、控制通道版本与运行状态正常。

## 2026-12-30 — v2.0.7 Windows 图标统一

- 新增多尺寸 `build/icon.ico`（16–256），由同一份 `build/icon.png` 生成；Windows exe、NSIS 安装/卸载器与头部图标、快捷方式统一使用该 ICO。
- 主窗口在 Windows 下显式加载 `resources/icon.ico`，并设置固定的 AppUserModelID，避免任务栏与通知使用 Electron 默认身份。
- Windows / Linux 托盘不再使用不随主题反色的黑色剪影，改为与窗口、安装包一致的彩色应用图标；macOS 菜单栏继续保留模板剪影与连接火焰。
- 打包冒烟增加 Windows `icon.ico` 存在性与 ICO 多尺寸断言。
- 修复 Windows / Linux 启动后未自动接管系统代理：TUN 占用探测此前在非 macOS 平台仍执行 `netstat/scutil/route` 并因探测失败整段拒绝；现按平台分流，非 macOS 不再被 macOS 命令阻断，自动接管系统代理回归正常（TUN 仍仅在 macOS 开放）。
- 脚本引擎与出口 IP 探测适配 Windows `curl.exe`，不再写死 `/usr/bin/curl`，Windows / Linux 与 macOS 共用同一套启动与脚本能力。

## 2026-12-30 — v2.0.6 规则边界修正与发布前双视角审查

- `pre-matching` 语义收紧：只有 REJECT 类规则会前置，普通 PROXY / DIRECT 规则即使带该标记也保持原顺序，避免配置导入意外改变分流。
- 嵌套 `PROTOCOL` 校验改为逐项检查，不再因为同时存在一个合法子规则而放过非法子规则。
- 规则归一化收敛为单一纯函数结果，去掉重复解析与占位变量；配置导入的 TUN 路由校验复用现有 CIDR 解析器，拒绝 `999.999.999.999/99` 这类伪 CIDR。
- 新增项目内 `.agents/skills/imrocket-review`，把正确性/安全审查、可维护性审查和真实性核对固化为发版前流程。

## 2026-12-30 — v2.0.5 规则兼容补强与跨平台发布修复

- 规则扩展参数：支持 `extended-matching`、`pre-matching`、`no-resolve` 解析与保存；`pre-matching` 规则自动前置到普通规则之前，MITM 规则同样优先执行；界面新增对应勾选项并修正改策略时丢失尾部参数的问题。
- 逻辑规则兼容：`PROTOCOL,UDP/TCP` 嵌套子规则自动映射为内核的 `NETWORK`；逻辑规则中的 `REJECT-NO-DROP` 归一化为 `REJECT` 原生执行，不再被误判为非法规则。
- 配置导入补强：`[General]` 新增 `proxy-dns-server` → `proxyServerNameserver`、`tun-included-routes` → TUN 路由字段映射；功能矩阵清理 Windows/Linux 未交付的过期表述。
- Windows 启动修复：`process.getuid` 仅在 POSIX 平台调用，Windows 使用用户名锁路径；`--smoke-test` 移回 `app.whenReady()` 内并输出报告，打包冒烟可覆盖真实启动路径。

## 2026-12-30 — v2.0.4 跨平台桌面版：Windows / Linux 打包发布与系统代理适配

- 新增 Windows x64 与 Linux x64 桌面构建：NSIS 安装包 + 便携 zip；AppImage + tar.gz + deb，随包内置 mihomo / sing-box 双内核与 geo / worker 资源。
- Windows / Linux 系统代理真实生效与退出还原：Windows 注册表 WinINET、Linux GNOME gsettings；启动前快照原代理并在退出时还原，检测到外部代理时不覆盖。
- 跨平台启动与清理：Windows 登录自启、进程识别与孤儿内核清理、跨平台托盘/菜单/窗口；TUN 模式在 Windows / Linux 暂未开放并明确提示，系统代理模式可用。
- 双平台应用内更新：latest.json 分平台资产；Windows 下载 zip 后由辅助脚本覆盖安装目录并重启，Linux AppImage 原位替换并重启；不再把 macOS DMG 下给其他平台。
- 内核更新改到用户目录并写指针，避免修改只读包体也无需管理员授权；修复 Windows 内核 zip 下载与解压。
- 新增 `tests/platform-adapters.test.cjs` 并纳入统一测试门禁。

## 2026-12-30 — v2.0.3 确定性工程加固：订阅/设置不再互相覆盖，智能选优记忆节点健康度

- **订阅存储单一写入口**：新增 `subscriptions.lock` 与 `updateSubs()` 事务；Studio、常驻 worker、自动更新与节点编辑全部在锁内合并目标记录，下载/测速放到锁外；修复刷新期间并发新增/改名被旧快照覆盖的问题。
- **订阅损坏可恢复**：`subscriptions.json` 损坏时从 `.bak` 原子修复，保留 `.corrupt-*` 现场；拿锁后先重读主文件，避免旧备份覆盖其它进程刚写入的有效数据；删除旧 `saveSubContent` 与 worker 整文件回滚，改为按订阅 id 定向恢复。
- **设置文件三向合并**：`loadSettings()` 记录加载基线，`saveSettings()` 锁内只合并变化过的顶层字段；失败回滚/重置/恢复走显式 `replaceSettings()`，旧快照不再覆盖原生壳或其它模块写入的 `pinnedNode` 等字段。
- **智能选优历史质量分**：新增 `SmartNodeScorer`（EWMA 延迟 + 成功率 + 时间衰减 + 4000 节点裁剪），真实探测写入 `node-quality.json`（0600、60 秒节流、退出落盘）；后台自动选优按质量分比较并保留 22% 滞回与双次确认，手动选最快仍按实测延迟；抖动节点会被降权，连续成功后恢复。
- **测试与审计**：新增 `tests/subscription-lock.test.cjs`（11 断言）、扩充 `p0-stability` 与 Swift 原生单测；新增 `docs/DETERMINISTIC-AUDIT-2026-12-30.md` 记录根因、原则映射与复跑门禁。

## 2026-12-29 — v2.0.2 自动更新巡检与版本发布流水线

- **应用更新自动巡检**：原生壳 `startTimers` 新增启动后 25 秒首查、之后每 6 小时一次的后台巡检；静默检查不打断设置页，发现 GitHub 新版本后发布 `available` 状态并点亮 Dock 角标。
- **内核更新自动提示**：worker 新增轻量 `core-check-update` 命令；原生壳后台检查 mihomo / sing-box 上游最新版，发现新版后提示用户确认再更新；`startKernelUpdate` 增加预检查，已是最新时不再下载安装包，并用 SemVer 比较避免降级。
- **全局提示与入口收口**：主窗口内容区顶部新增应用/内核更新提示条（可忽略当前版本组合），设置 tab 在侧栏与底栏显示红点；设置页内核版本区显示“发现新内核版本”。
- **版本发布机制**：新增 `scripts/bump-version.mjs`（`npm run version:bump patch|minor|major`）统一同步 package、原生兜底版本、MCP、文档、测试与工作流版本锚点；版本升到 `2.0.2`。
- **GitHub Release 自动化**：`release-dmg.yml` 在 Release 发布后自动构建 universal DMG 并上传，同时生成/上传 `latest.json`；`release-manifest.yml` 在 DMG 未就绪时跳过而非失败。Releases 标题与说明统一使用英文。

## 2026-12-29 — UI/交互体验与隐私护栏（订阅脱敏 · 底栏安全区 · 无障碍）

- **订阅/源链接脱敏**：原生 `SubCard`（SwiftUI）与 Studio 免费源列表都不再裸展示完整 URL；展示改为 `host + 截断 path + ?•••`，token 等敏感参数不入列表，完整链接仍可通过「复制订阅链接 / 编辑订阅」获取。
- **悬浮底栏安全区**：紧凑窗口 `CompactShellHost` 从 ZStack overlay 改为 `.safeAreaInset(edge: .bottom)`，内容自动避让，不再用硬编码 92/96 底 padding（各页统一回到 12pt 收尾留白）；解决末行被胶囊压住/半透明穿透。
- **无障碍补齐**：底栏 5 个 tab 按钮与收缩态主页胶囊增加 `accessibilityLabel` / `accessibilityAddTraits(.isSelected)`。
- **清理死导入**：`src/worker/index.ts` 未使用的 `saveSettings` 导入移除；并修复并行重构后 worker 的 `withSettingsLock` / `syncSettingsNodeRefs` 旧导入（改用 `updateSettings` + `node-refs`）。
- **门禁修复**：`source-invariants` 死导出扫描语料纳入 `src/worker`，避免 worker 独有引用被误判为死导出；新增 `tests/ui-sprint-2026-12-29.test.cjs`（13 断言）保护上述改动。

## 2026-12-29 — 底层架构审计：设置单一事实来源与资源收尾

- 新增跨进程文件锁 `withFileLock`：原生壳 / 常驻 worker / Studio 写 settings.json 统一排队，锁内读最新值合并写回，修复多进程互相覆盖设置。
- settings.json 损坏时自动从 `.bak` 原子恢复；备份改为原子写，避免主备同时损坏。
- Studio 纯显示设置（主题 / 语言 / 布局等）改走原生 `reload=0` 快路径，不再触发配置重建与内核热重载；原生应用失败自动回滚设置快照。
- worker 节点改名改为锁内引用合并、预校验不再长时间持锁；订阅回滚改为原子写；自然退出结算在线流量并清理采样锁。
- 审计日志超过 2MB 自动压回最近 2000 条；流量账本/审计/活动记录写入权限收紧为 0600。
- 新增 `docs/ARCHITECTURE-AUDIT-2026-12-29.md`，记录问题、取舍、公开资料参考与未完成边界。

## 2026-12-29 — 稳定性加固与审计跟进

- 原生壳常驻 worker 新增流量账本采样（每秒 `/connections` 结算 + lsof 源端口进程归因），Studio 主进程检测采样锁去重；真机账本已产出 `process=curl` / `process=iMrocketN` 的非空归因记录。
- 原生壳接入 TUN 级 pf 断网保护：TUN + 断网保护开启时调用持久化助手 `KILLSWITCH 1`，关闭 TUN/断开/退出时解除，并同步界面徽标。
- 规则体检 2.0 新增账本驱动的规则推荐：对未归因的高流量域名/进程给出候选规则（只读建议，不自动写入），并在 InsightsView 展示。
- 协议长尾：新增 `mieru://` 分享链接解析与回写（transport / port-range）。
- 同步更新 FEATURE-MATRIX、新增 `docs/STABILITY-AUDIT-2026-12-29.md` 记录 P0/P1/P2 落实状态与未完成边界。

## 2026-12-29 — P0 稳定性加固：选优滞回与守护退避、真实进程/规则归因、免费池协议过滤、文档门禁
- **智能选优止抖**：后台自动选优要求新节点比当前延迟低至少 22%（≤ 当前 78%），且连续两轮命中同一候选才真正切换；冷却由 3 分钟拉长到 10 分钟（候选待确认时 60 秒复测），候选短名单缩到 12 个；后台自动选优只热切 Selector，遇到 url-test 等自动组直接交给内核，不再重建配置。
- **守护进程防误杀**：控制器探测要求连续失败确认（进程存活 3 次 / 进程消失 2 次）才重启内核，并按连续重启次数指数退避（120s 起，上限 30 分钟）；系统代理缺失需连续 2 个周期确认且退避重写（15s 起，上限 5 分钟），稳定 30 分钟后重置计数。
- **真实进程归因**：非 root 下 mihomo 不回填 process 时，使用 macOS `/usr/sbin/lsof` 按本地源端口反查发起进程名，并在表连接也会补齐后再结算，修复流量账本 process 字段 100% 为空的问题；`find-process-mode` 仍保持 strict，不要求管理员权限。
- **规则归因不再硬猜**：空 rule 的流量（UDP/DNS 等）不再按域名/端口猜一条规则计入命中，统一进入「未归因」；配置新增 `DST-PORT,53,DIRECT` 显式规则，明文 DNS 直连，避免落入空规则桶。
- **免费池协议过滤**：入库前剔除 masque / wireguard / openvpn / zerotier 这类免费源基本不可活的异常协议并计入 `excludedCount`；无论是否设置延迟阈值，自动采集都会真实测活并剔除死节点。
- **文档数字门禁**：README、功能矩阵、用户指南的 MCP 数量统一更新为 19 工具 / 2 资源 / 5 提示词；新增 `docs-consistency` 测试从源码目录推导数量并校验文档与版本号，防止再次漂移。
- **测试**：新增 `p0-stability` 行为用例（lsof 端口解析、在表连接进程补齐、空 rule 不误归因、免费池协议剔除、DNS 53 规则），并扩充 `stable-audit` 断言。

## 2026-12-29 — 稳定版巡检：设置排版居中、重复入口收敛、一键选优与并发写保护
- **设置页「智能选优」说明居中**：状态说明改为左右 Spacer 居中 + 单行缩放，避免左对齐悬在一侧；设置页移除重复的「版本」行（应用版本已在「应用更新」分组展示）。
- **侧栏入口收敛**：移除宽屏侧栏里与顶部操作条重复的「高级工具箱」按钮及误切换设置页的副作用，只保留顶部「高级工具」与设置页入口。
- **默认 url-test 模式「自动选最快」修复**：此前 `simpleMode=true` 且智能选优关闭时，`pickFastestSync` 直接早退返回内核当前节点，按钮实测无效；现在手动/后台接口选优会强制实测候选池，若主组是 url-test 则固定最优节点、重建为 Selector 并真正切换；配置重建统一串行在 worker 写锁内。
- **并发设置写保护**：原生 `updateSettings` 增加串行写锁，避免智能选优开关、固定节点、免费源配置等后台队列并发写 `settings.json` 时互相覆盖。
- **健康自愈校验**：选优返回 0ms 或空节点时不再误报「已切换到最低延迟节点」，直接按不可用处理并断开还原直连；默认自动测速组失效时交由内核自身切换，守护不再误记「切回原节点」。
- **测试回归修复**：`v130-agent` 的工具/提示词数量断言同步到当前 19 个 MCP 工具 / 5 个提示词；新增 `stable-audit` 巡检用例。

## 2026-12-29 — 智能选优收敛与组内/跨组自动切换、免费采集入口与来源表单重做、CI 门禁修复
- **设置页文案精简**：智能选优分组里两个开关说明改为「当前分组内自动选最快 / 合并全部分组选全局最快」，底部说明缩为两三行短句，避免长文案挤压行高影响排版。
- **固定节点（锁定出口 IP）**：手动点击任意节点后自动写入 `pinnedNode` 并固定该节点；此时即使开启组内/跨组智能选优，自动巡检也不再跳节点，`simpleMode` 下会自动把主组重建为 `select` 并锁定该节点，启动/热重载后自动恢复固定节点。点击「立即智能选优」、开启智能选优开关或设置页「解除固定」后恢复自动；设置页新增「已固定节点」提示与解除按钮，`/status` 返回 `pinnedNode`。

- **智能选优入口收敛**：原生主窗口保留首页「智能选优」卡 + 设置页「智能选优」分组两个入口，移除菜单栏弹层的「选最快」与节点空态的「自动选最快」重复按钮；工具箱策略组页把「全部分组自动选优」、`测试并选择最快服务器`、`根据 Ping 排序` 收拢为一张「智能选优」卡，删除每组重复的「选优」按钮与已无调用方的 `groups:autoBest` IPC / preload / 类型声明，操作不再像迷宫。
- **组内选优与跨组合并**：新增共享设置 `smartPickGroup`（组内自动选优）与 `smartPickCross`（跨组合并选优），可同时开启。原生引擎 `pickFastestSync` 递归收集策略组真实叶子节点（跳过分组名与内置策略），仅组内时在当前分组范围测速；跨组时把全部策略组的叶子合并去重成一个候选池选全局最快；两者同时开启时先把每个 Selector 子分组切到组内最快，再把主组切到合并池全局最快。自动测速组（URLTest 等）不再强行 PUT，改为同步展示最快节点。
- **自动巡检切换**：30 秒守卫在节点存活且开启智能选优时按 3 分钟冷却复测；当前节点超时/失效时立即按当前模式选优并切换，记录 `nodeSwitches` 与日志，避免只在手动点击时生效。
- **simpleMode 兼容修正**：开启组内或跨组合并智能选优时，配置生成会强制把 `PROXY` 设为 `select`（即使历史 `simpleMode=true`），避免内核 `url-test` 无视分组边界导致“仅组内选优”失效；切换开关后原生壳立即重建配置并执行一次选优，关闭后恢复 `simpleMode` 原有自动测速。自动测速组模式下只展示内核实际选中的节点，不再误报测速最优值；未开启智能选优且主组为内核自动测速组时直接返回其当前叶子，不再白测几十个节点导致切换配置后短暂卡顿。
- **千节点选优提速**：实测免费池 1256 个节点时，直接调用内核分组测速会 504 超时、整次选优耗时约 1 分钟；改为先按近期实测延迟（10 分钟缓存）与节点名自带速度标注挑出 32/48 个候选短名单再以 32 并发测速（1.8 秒单节点超时，跨组模式每个分组保留 3 个名额），避免全量逐节点测速，守卫复测也能在数秒内完成。
- **免费节点采集**：原生订阅页免费池按钮改为「自动采集」（一键抓取全部已启用采集源、去重、真实测活并更新池）与「手动采集」（打开采集源管理，手动测试/启停/添加来源）；工具箱订阅页同步提供「手动采集 / 自动采集」双按钮。原生添加采集源改为独立子页表单（返回按钮、分组字段、格式提示、真实抓取测试进度与错误态），不再挤在滚动列表的蓝框里；工具箱添加采集源也改为带图标/标签/说明的卡片表单。
- **连通性细节**：Electron Studio 托盘图标换成与原生壳同源的透明底红色火箭/深色模板（去掉蓝色圆角背景块），未连接使用系统模板随菜单栏明暗反色。
- **CI 门禁修复**：`FlowLedgerView` 改用可静态扫描的 `window.api.flowTrend`；补齐流量账本中英词条与「活跃 N 天 · 峰值 X」动态规则；托盘图标、HIG 品牌图标、原生双卡最小高度与生命周期测试更新为当前启动自动代理/退出快照还原与透明火箭设计；6 个原失败套件恢复通过。

## 2026-12-28 — 仓库同步、跨平台基础准备

- **GitHub main 同步**：上一轮未成功推送的原生壳改动（状态火箭图标、出口 IP 探测重试、MCP 配对指令与确认门槛、首页截图与文档）已同步到远端 `main`；介绍视频不再放进 Git 历史（16 MB 二进制改为 CDN 直链 + `docs/video/README.md` 说明），避免 clone/push 被大文件拖慢。
- **Windows 内核命名准备**：`kernelBinaryNames` 支持按平台追加 `.exe` 后缀（Windows 解析 `mihomo-x64.exe` / `sing-box-x64.exe` 等），`coreBin` 在 Windows 下不再用 POSIX 可执行位判断用户目录自定义内核；macOS / Linux 命名保持 `<name>-<arch>` 不变。`tests/v090-singbox-kernel.test.cjs` 新增 4 条断言。
- **文档补齐**：新增 `docs/CROSS-PLATFORM.md` 记录 macOS 已交付、Windows/Linux 未交付、Android/HarmonyOS 未开始的真实状态与分阶段实施顺序；`docs/ARCHITECTURE.md` 顶部补充 v2.0.1「原生 SwiftUI 外壳 + Electron Studio 工具箱」双壳说明，不再把 Electron Studio 结构当成整个应用。
- **CI 门禁修复**：清理 `src/main/subscription.ts` 与 `src/worker/index.ts` 的 9 个 ESLint 错误（`prefer-const`、多余正则转义、未使用解构变量），`npm run lint` 与 `tsc -p tsconfig.node.json --noEmit` 恢复通过。
- **Release DMG 构建工作流**：新增 `.github/workflows/release-dmg.yml`，在 GitHub macOS runner 上拉取 LFS 内核、构建 universal DMG 并上传到指定 Release。
- **验证**：`tests/v090-singbox-kernel.test.cjs` PASS=37 FAIL=0；`tests/hardening.test.cjs` PASS=21 FAIL=0；`tests/subscription-formats.test.cjs` PASS=66 FAIL=0。

## 2026-12-28 — 首页/设置页排版、智能选优排除直连、视频与文档更新

- **首页与设置页排版**：首页主卡改为与菜单栏一致的状态火箭图标（未连接灰黑模板，已连接红色火箭 + 右下角绿点），下载/上传速率改为圆角等宽大数字与竖分隔线，出口 IP / TUN / 断网保护改为胶囊标签；「智能选优」「健康自愈」双卡等高对齐、按钮满宽贴底。设置页页头同样使用状态火箭，分组圆角、轻阴影与浅色图标底统一，TUN 网络栈在紧凑窗口保持单行不换行；宽屏侧栏顶部保留品牌 LOGO，主窗口内不再重复同一品牌图标。
- **主路由组定位修复**：`selectorGroupName` 之前只认类型为 `Selector` 的 `PROXY`，而「智能选速」开启时 `PROXY` 是 `url-test`，于是误选到订阅里随机的其他选择组（如「落地选择」），造成首页当前节点显示成 `DIRECT`、切换节点与自动选优落错组。现 `PROXY` 只要存在就始终作为主组（Selector / URLTest / Fallback / LoadBalance 均识别）。
- **智能选优排除直连**：`pickFastest` 改为只让真实代理节点参与延迟比较——内核分组测速接口会同时返回 `DIRECT` 等内置项，此前直连延迟最低时会被选中，导致「自动选最快」反而绕过代理；现在直连 / 拒绝 / 分组 / 内置策略一律不参与。
- **出口 IP 探测重试**：启动瞬间内核尚未就绪时首次探测可能失败，现在失败会清零探测时间戳让下一轮巡检尽快重试，不再空等 60 秒。
- **演示视频重制**：旁白改用干净温暖男声重新合成，去除旧版 TTS 高频底噪与场景切换白噪声扫频；混音响度 -16.3 LUFS、真峰值 -2.3 dBTP。分流场景新增「本机流量 → 规则分流 → 代理 / 直连」双色脉冲流向与渐细拖尾能量流，实时连接场景加入代理 / 直连双色粒子流；界面素材全部更新为当前版本已连接状态真实截图。
- **AI 配对与安全护栏**：设置页「复制配对指令」一次复制内置操作规范 `resources/bin/imrocket-skill.md`（安全红线、15 个工具用法、工作流）与本机 MCP 配置，粘贴给 Claude / Cursor / ChatGPT 即可完成配对；MCP 工具补齐 MCP 2025 只读 / 破坏性 / 幂等标注；`imrocket_disconnect` 与 `imrocket_set_mode` 增加端侧确认门槛，未带 `confirm: true` 时直接拒绝并返回 `requiresConfirmation`，不再允许智能体擅自断网或改全局路由。
- **文档**：README 更新 38 秒视频说明、启动自动规则分流与系统代理退出还原、菜单栏透明底红色火箭、首页与设置页描述，并补充高级工具箱「分流规则」「流量账本」已连接实拍截图。
- **测试**：`tests/v110-mcp.test.cjs` 38 项通过（新增 4 项：标注、未确认拒绝 / 不下发 `/off`、确认后执行）。

## 2026-12-27 — 订阅编辑补齐、统一自适应弹层与订阅解析健壮性

- **原生壳订阅编辑**：订阅卡片菜单与右键菜单新增「编辑订阅」，可修改名称与订阅链接；改链接后自动刷新节点，清空链接保留本地节点内容，保存失败在弹窗内直接展示原因并保留输入。
- **订阅导入修复**：原生壳导入失败不再误报“已下载但应用到内核失败”，改为展示 worker 返回的真实原因；弹窗内新增内联错误、忙碌进度与回车提交；链接自动去首尾空白并补齐缺失的 `https://`，拦截空格/换行与非法协议。
- **统一自适应弹层**：新增 `XModalHost`，节点详情、添加/编辑订阅、命令面板全部复用同一套规则——边栏展开时居中卡片、随窗口宽高收缩；边栏收起时底部面板、左右留白并避让悬浮底栏 84pt，不再逐个 `.sheet` 打补丁。
- **订阅解析硬化**：`mihomo` 出站类型白名单（未知协议如 Juicity / Brook 不再虚增节点数或拖垮配置），类型大小写与别名单一化（`VLESS`、`shadowsocks`、`socks`、`amneziawg` 等），Mieru `port-range` 冒号/空格归一为连字符；仅含不支持协议时明确列出协议名；`updateSubscriptionMetaCore` 补充完整 URL 主机名校验。
- **离线节点列表**：worker 新增 `list-nodes`（复用 `proxyMeta` 的过滤与重名编号规则）；原生壳未连接时也能在首页 / 节点页读取已导入订阅节点，导入后立即出现（真实数据副本实测 1256 个节点），点击节点会自动连接并切换；连接或切换失败时回滚选中态并提示原因。
- **节点详情交互打磨**：取消编辑会还原为已保存配置，不再残留未保存字段；未连接时禁用测速并提示先连接，「连接并使用」自动连接后再切换；复制节点名有“已复制”反馈；切换过程防重复点击。
- **本地订阅菜单去伪功能**：无链接的本地订阅不再显示空白链接行和无效的“复制订阅链接”菜单项。
- **测试**：新增 `tests/sub-meta.test.cjs`（18 项）；`tests/run-all.sh` 补入 `wireguard-awg`、`advanced-protocols`、`webdav`、`sub-meta`；`node-edit` 扩至 15 项；更新 `modal-ux` 校验统一弹层。
- **全量门禁**：`tests/run-all.sh` 全部通过（`SUITES_FAILED=0`，`ASSERT_TOTAL=1958`）；`typecheck`（node + web）与 `eslint src tests` 通过；Swift 原生单测随 `v150-native` 通过（68/0）。


## 2026-12-27 — ZeroTier / Mieru 长尾协议与 WebDAV 加密备份

- **ZeroTier 协议**：`type: zerotier` 订阅识别与归一（类型小写、Network ID 去空白并转小写、16 位十六进制校验），无 server/port 也能进入配置；节点详情/编辑（原生壳与 Electron）支持查看与修改 Network ID，sing-box 下明确跳过并说明原因。
- **Mieru 协议**：`type: mieru` 归一与校验（`transport` 仅 TCP/UDP 且自动转大写；`port` 与 `port-range` 互斥，带 port-range 时自动移除 port 避免 mihomo 拒绝整份配置），节点编辑支持用户名/密码/传输/端口范围；sing-box 下明确跳过并说明原因；随包 mihomo `-t` 实测生成的配置通过。
- **WebDAV 加密备份**：设置页新增「WebDAV 加密备份」，用户填写自己的 WebDAV 地址/用户名/应用密码与至少 6 位备份口令；本机加密后 PUT 上传 `imrocket-backup-latest.json`，GET 下载后复用现有解锁与确认恢复流程（恢复前仍自动快照）；支持 PROPFIND 连接测试、自动 MKCOL、401/403/404 可读错误、32 MB 上限；配置保存在 `webdav.json`（0600）。
- **测试**：新增 `tests/advanced-protocols.test.cjs`（6 项，含随包 mihomo 配置实测）、`tests/webdav.test.cjs`（9 项，本地 WebDAV 服务实测 Basic Auth/MKCOL/PUT/GET/超限/加解密）；`typecheck`、`lint`、`i18n-full` 通过。


## 2026-12-26 — 无账号能力补齐（WireGuard / AmneziaWG、TLS-IP 无 SNI 告警）

- **WireGuard / AmneziaWG 分享链接**：支持 `wireguard://`、`awg://`、`amneziawg://` 解析与导出，校验 32 字节密钥、IPv4/IPv6 地址、MTU、keepalive、预共享密钥；`amnezia-wg-option` 参数透传给 mihomo（`random-trailers` / `disable-cookies` 布尔转换）。mihomo 配置校验实测通过。
- **WireGuard YAML 归一**：订阅里单 peer `peers[]`、`address` 数组、snake_case 字段自动扁平化为 mihomo 顶层字段，避免节点被静默丢弃。
- **sing-box 兼容性提示**：AmneziaWG 节点在 sing-box 内核下跳过并返回明确 reason（切回 mihomo 即可用），不拖垮其余节点。
- **TLS 用 IP 且无 SNI 告警**：节点详情/编辑（原生壳与 Electron 工具箱）检测 `server` 为 IP、开启 TLS 且无 SNI 的节点，给出握手风险提示，并从节点名提取候选域名支持一键补全 SNI 后写回订阅热重载。
- **测试**：新增 `tests/wireguard-awg.test.cjs`（7 项）；`typecheck`、`lint`、`i18n-full`（7/0）、`source-invariants`（77/0）、`node-edit`（13/0）、`share-protocols`（36/0）、`subscription`（21/0，需 `NODE_PATH=node_modules`）、`tun-pipeline`（19/0）全部通过。


本项目的版本变更记录，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [2.0.1] - 2026-12-26（紧凑底栏滚动收缩修复 · 手册对照）

### 增补（2026-12-26 夜·第五轮）：mihomo MIPS TUN 网络栈

#### Added

- **TUN 网络栈可选**：mihomo 支持 `mixed` / `mips` / `gVisor` / `system` 四种栈。`src/main/store.ts`、`src/main/backup.ts`、`src/main/index.ts`、`src/main/subscription.ts`、`native/shell/Engine.swift` 均接入 `mips` 白名单；sing-box 内核配置仍安全回退 `mixed`。
- **原生设置页与工具箱设置页**：设置 →「TUN 网络栈」分段选择器（原生）/ 下拉选择器（Studio）；TUN 开启时调用热载切换，不中断现有连接；关闭时仅落盘。
- 文档同步：`README.md`、`docs/FEATURE-MATRIX.md`、`docs/USER-GUIDE.md`。

#### Verified

- `tests/tun-pipeline.test.cjs`：**19/0**（新增 mips 白名单、原生切换入口、设置页选择器断言）。
- 配置生成实测：`stack=mips` 输出 `tun.stack: mips`，`mixed/gvisor/system` 原样透传。
- `npm run typecheck`、`npm run lint`、`tests/i18n-full.test.cjs`（7/0）、`tests/source-invariants.test.cjs`（77/0）。
- 真机热切换：控制接口 `POST /tun enable=1&stack=mips` 返回 `ok:true`，`config.yaml` 落盘 `stack: mips`，内核 PID 保持 `51265`、TUN 保持 active，出口 IP `23.108.41.72`；经混合端口百度 200 / 0.15s、Google 200 / 2.49s。


### 增补（2026-12-26 晚·第四轮）：智能分流默认规则 · 规则去重修复

#### Added

- **智能分流默认规则**：`src/main/subscription.ts` 新增 `SMART_DIRECT_RULES` 与 `SMART_PROXY_RULES`，内置到 mihomo / sing-box 两个配置生成路径：
  - 直连：`GEOSITE,private/cn/geolocation-cn` + `apple/microsoft/tencent/alibaba/baidu/bilibili`；
  - 代理：`GEOSITE,category-ai-!cn/openai/github/google/youtube/netflix/twitter/facebook/instagram/telegram` + `geolocation-!cn` 兜底；
  - 位置：用户手写/场景规则可覆盖智能直连；智能代理位于订阅规则之后、`GEOIP,CN,DIRECT` 与 `MATCH` 之前，严格模式（`MATCH,DIRECT`）下海外站点仍走代理。
  - 所选分类均同时存在于随包 `geosite.dat` 与 `resources/geo/singbox/*.srs`，双内核可映射。

#### Fixed

- **规则重复 / MATCH 不唯一**：订阅自带 `MATCH` 或 `GEOIP,CN,DIRECT` 时，旧逻辑会再追加一次兜底，真机 `config.yaml` 实测出现两条 `MATCH,PROXY` 与两条 `GEOIP,CN,DIRECT`。现在先从订阅规则剥离 MATCH / GEOIP,CN 作为兜底候选，再统一追加，并整表 `Set` 去重，保证 MATCH 唯一且永远在末尾。
- 本地用户配置已备份并清理重复的 `GEOSITE,cn,DIRECT` / `GEOSITE,geolocation-!cn,PROXY` 自定义项，由内置智能分流统一接管；重载后真机 config 49 条规则、0 重复、`MATCH,PROXY` 唯一末条。

#### Verified

- `tests/routing-rules.test.cjs`：**14/0**（新增智能分流存在性/顺序/用户覆盖/严格模式/订阅 MATCH 去重 5 项）。
- `v090-singbox-kernel` 37/0、`parity-batch` 6/0、`source-invariants` 77/0。
- 真机：`/rebuild` 返回 `ok:true`，TUN 保持 active，出口 IP `151.244.215.53`；经混合端口访问 `www.baidu.com` 200（0.16s）、`www.google.com` 302（2.77s）。


### 增补（2026-12-26 晚·第三轮）：首页双卡等高 · 原生长稳采样 · 文档收口

#### Added

- **原生壳长稳采样**：新增 `SoakStore`（`native/shell/Support.swift`）与 60s 定时器（`native/shell/Engine.swift` `soakTick()`）。原生壳常驻即可采集进程 RSS、打开 fd 句柄、内核运行态与 crash.log 字节数，按 `src/main/soak.ts` 相同 schema 原子写入 `soak-stats.json`（0600，72h / 4320 条窗口），支持乱序排序、同时间戳去重、窗口裁剪与损坏文件自动恢复。至此 72h 真实样本不再依赖 Electron Studio 挂机。
- **首页「智能选优 / 健康自愈」双卡等高**：说明文字统一 `lineLimit(2)` + `minHeight: 32` 两行预留，卡片使用 `maxHeight: .infinity, alignment: .topLeading` 对齐，解决一行文案卡与两行文案卡一高一矮的问题。

#### Changed

- 文档收口：`README.md`、`docs/FEATURE-MATRIX.md` 将「外观配色」标记为已完成（固定跟随系统浅/深色，不提供自定义配色），「云同步」如实标记未实现；`docs/USER-GUIDE.md` 将 `imrocket://color` 标为已停用兼容项；`docs/SOAK-72H-STATUS.md` 更新原生壳采样接线状态与仍待 72h 积累的诚实说明。
- 全仓复查公开文档：README / CHANGELOG / LICENSE / docs / THIRD-PARTY-NOTICES 中无对比性口号与品牌字样；源码未发现 TODO/FIXME 标记。

#### Verified

- 新增 `tests/native-soak-cards.test.cjs`（9/0）：双卡对齐/两行预留/等宽高等静态断言 + 原生壳 SoakStore 与 60s 定时器接线断言 + 长稳文档状态断言。
- Swift 原生壳离线单测：**pass=83 fail=0**（新增 SoakStore 7 项）。
- 门禁：`node-edit` 13/0、`modal-ux` 11/0、`v171-xig-native` 32/0、`source-invariants` 77/0、`i18n-full` 7/0、`author` 7/0、`theme`、`urlscheme-full` 等通过。


### 增补（2026-12-26 晚·第二轮）：设置/底栏细节 · 作者与许可 · 原生单节点编辑

#### Added

- **原生壳单节点详情编辑**：原生「首页 / 节点」详情改为自适应宿主 `NodeDetailHost` + `NodeDetailSheet`：侧边栏展开时居中卡片、收起边栏时底部面板，宽度/高度随窗口变化；去掉右上角关闭叉号，只保留底部「关闭」按钮（Esc 取消/关闭，⌘W 关闭）。新增「编辑节点」表单，按节点协议动态展示并修改名称、服务器、端口、UUID、密码、用户名、加密方式、alterId、flow、传输方式、SNI、TLS、跳过证书校验、UDP；保存经 worker 新命令 `node-detail` / `node-update` 写回订阅、重建并热重载，改名同步 folders / 自定义组 / 代理链 / 策略组引用（复用 `src/main/node-edit.ts`，校验失败不落盘）。
- **作者信息**：原生设置页底部增加作者卡片（梦哥（iMENGiCHAO）、GitHub @iMENGiCHAO、zchaom@gmail.com，可点击跳转）与授权说明；Electron 许可页新增「作者与授权」区（作者、GitHub、联系邮箱、使用许可）。
- **许可证**：`LICENSE` 从 MIT 改为 `iMrocket Personal Use License 1.0`：个人学习、研究与非商业使用免费；任何商业用途需作者书面授权（zchaom@gmail.com）；分发须保留署名与第三方声明；mihomo / sing-box 等第三方组件仍按原许可证（含 GPL-3.0）分发。同步更新 `package.json`、README、`THIRD-PARTY-NOTICES.md`、许可页与应用内 i18n。
- **应用内更新 Release 清单**：`AppUpdater` 优先读取 `releases/latest/download/latest.json`（不经 GitHub API，避免匿名限流），再回退 Release API；下载与检查在内核运行时走本机混合端口代理；新增 `.github/workflows/release-manifest.yml` 在发布时自动生成/上传清单；已向 v2.0.1 Release 上传 `latest.json`。

#### Changed

- 主窗口设置页去掉顶部多余的「连接与代理」分组标题（`group("")` 且空标题不渲染）。
- 底栏收缩态只显示首页图标，不再显示「首页」文字（保留胶囊底色与左侧 20pt 位置）。
- 修复收起侧边栏时节点详情底部面板被悬浮底栏遮挡底部「关闭」按钮：紧凑形态卡片底部让出底栏高度（84pt）并同步扣除最大高度，同时左右留 12pt 间距。
- README 更新许可徽章/说明、单节点编辑与更新通道描述；`docs/FEATURE-MATRIX.md` 增加单节点编辑行。

#### Verified

- 新增 `tests/node-edit.test.cjs`（13/0）：真模块测试定位/重名编号/编辑落盘/引用同步/非法输入拒绝；UI 静态断言覆盖单关闭入口、编辑字段、宽窄形态自适应、设置标题、底栏图标、作者信息与许可。
- 隔离目录实测 worker：`node-detail` 返回真实节点；`node-update` 改名+改服务器/端口成功（`proxyCount=1772, configChanged=true`），策略组引用同步为「编辑验证节点」，非法端口 `99999` 被拒绝。
- 相关测试：`node-edit` 13/0、`i18n-full` 7/0、`source-invariants` 77/0、`modal-ux` 11/0、`v171-xig-native` 32/0、`author` 7/0、`node-refs` 10/0、Swift 原生单测 76/0；`npm run typecheck`、eslint 通过。

### Fixed

- **紧凑底栏上滑收缩 / 下滑展开在 macOS 上完全失效（实测复现）**：`handleScroll` 只在初始调用 1 次、滚动后永不更新；根因是 macOS SwiftUI ScrollView 滚动后 `onPreferenceChange` 不再触发（`.named` / `.global` 都无效）。改为 `ScrollOffsetSpy: NSViewRepresentable` 找 enclosing NSScrollView → 监听 clipView `NSView.boundsDidChangeNotification` → 用 `bounds.origin.y` 驱动 `handleScroll`。修复后离屏 harness 实测：向下滚动 collapsed=true（收缩首页胶囊），向上 collapsed=false（展开底栏），回到顶部自动展开。
- 去掉死掉的 `ScrollOffsetKey` PreferenceKey；`handleScroll` 改为正 offset 语义（向下滚动 offset 增大）。
- 新增 `docs/FEATURE-MATRIX.md`：以自有功能与验证证据为中心的功能矩阵（含已知边界与路线图）。

### 增补（2026-12-26）：流量账本 · 规则体检 2.0 · 写操作审计 · MCP 新工具

#### Added

- **流量账本 Flow Ledger**：内核 `/connections` 每秒对账，连接结束时按最终上下行落一条记录到 `flow-ledger/YYYY-MM-DD.jsonl`（按天分片、`id` 幂等、滚动保留 30 天可配 7/30/90、重启不丢）；记录 `id, host, ip, port, network, startAt, endAt, durationMs, up, down, rule, rulePayload, chains[], subId, nodeName, process, outbound`。数据页新增「流量账本」：汇总卡片 + 按域名 / 规则 / 订阅 / 节点 / 进程五维聚合与占比柱形图、点选下钻、时间范围（今天 / 7 天 / 30 天 / 全部）、搜索筛选、CSV（UTF-8 BOM，Excel 直接打开）/ JSON 导出、清空（二次确认）、启用开关。
- **规则体检 2.0（流量归因）**：`rule-audit` 接入账本，每条规则给出账本命中次数 / 流量 / 最近命中时间，叠加内核 `/rules` 的 `hitCount / missCount`；输出三类建议：`0 命中可删`、`顺序可疑`（前面不同策略的规则先截走流量）、`可合并`（相邻同策略 DOMAIN-SUFFIX 均 0 命中）。GEO / GEOSITE / RULE-SET / 逻辑规则 / MATCH 受保护不出删除建议。体检页「应用删除建议」只删自定义规则里精确匹配的条目，删前自动打配置快照并热载，结果卡片可一键回滚。
- **写操作审计日志**：`audit-log.jsonl`（0600）记录 `rule-audit-apply`、`snapshot-rollback` 等写操作（动作、时间、快照 id、被删条目）；体检页底部「写操作审计」展示最近 8 条。
- **本地 MCP Server 新增 3 个只读工具**（共 15 工具）：`imrocket_flow_query`（按时间段 / 域名 / 规则 / 节点 / 进程查询与聚合）、`imrocket_rule_attribution`（规则命中与三类建议）、`imrocket_audit_log`（写操作审计）；直接读本机账本 / 审计文件并只读请求控制器 `/rules`，不依赖 Electron 常驻。
- 新增测试：`tests/flow-ledger.test.cjs`（24 断言，已纳入 `tests/run-all.sh`）、`tests/e2e-flow-ledger.cjs`（隔离真机 E2E，58 断言）。

#### Changed

- 版本号保持 **2.0.1**（单一基线，不另起新版本号）；README 改为自有特色介绍（功能一览），移除与第三方客户端的对比类表述；`docs/USER-GUIDE.md` 新增 §24「流量账本与规则体检 2.0」与 §11 流量账本入口。
- MCP 工具清单 12 → 15，`tests/v110-mcp.test.cjs` 等断言同步。

#### Verified

- `tests/flow-ledger.test.cjs` 24/0；`source-invariants` 77/0；`i18n-full` 7/0。
- 隔离真机 E2E `tests/e2e-flow-ledger.cjs`（独立 userData + 动态端口，不碰线上代理）`PASS=58 FAIL=0`：真实经代理收发 262144 字节后，账本对账 `up 32934/32934 · down 262323/262323 · maxDiff=0.000%`；规则体检给出 delete（zero-a.example）/ merge（zero-b.example）/ order（DOMAIN flowtest.example）三类建议；应用删除仅移除选中的 zero-a，快照 `20261226-151429-4log`，回滚后自定义规则恢复 4 条；审计落盘 `rule-audit-apply` 与 `snapshot-rollback`；CSV 带 BOM、JSON 导出 `{exportedAt,count,records}`；MCP initialize 2.0.1、tools/list 15 个、三工具均返回真实数据；重启后账本仍在、`flowClear` 归零。
- 全量门禁 `bash tests/run-all.sh`：107 套件 106 通过，`ASSERT_TOTAL=1868`；唯一失败为 `r2-stress-leak` 的「压测后原生进程 RSS 增长有界（0.0 -> 0.0 MB）」——本机沙箱 `ps -o rss=` 对所有进程恒返回 0（环境限制），同套件 1500 次 `/status` 并发压测与 fd 断言均通过，与本轮改动无关。

### 增补（2026-12-26 晚）：原生壳应用内自更新 · 进程归因 · 多内核评估 · 长稳核查

#### Added

- **原生菜单栏壳应用内自更新**（`native/shell/AppUpdater.swift` + `Engine.swift` + `AppUI.swift`）：设置 →「应用更新」→ 检查更新，直连项目 GitHub Releases 最新版本；发现新版本后点「下载并安装 vX」即可在应用内完成下载（进度条）、SHA-256 摘要校验、`hdiutil` 挂载、`codesign --verify --deep --strict` 与包 ID（`com.imengichao.imrocket`）/版本号核对、旧版本备份到 `userData/rollback/previous.app`、原子替换 `/Applications/iMrocket.app`、退出后自动重启。替换前先做目标目录可写性预检；任何一步失败都不动当前版本并回滚。旧逻辑“发现新版本就打开 GitHub 下载页”已移除。控制器新增 `GET /app-update-status` 与 `POST /app-update`（`check` / `install`）。
- **流量账本「进程归因」区块**（`FlowLedgerView.vue`）：按进程下钻时实时汇总该进程的流量与连接数、主要规则、主要节点与归因链（进程 → 连接 → 规则 → 节点）。
- **`docs/MULTI-KERNEL-FEASIBILITY.md`**：多内核并行可行性评估（现状、方案 A 前端路由 + 双后端 / 方案 B 双入口 / 方案 C sing-box 前端、14–22 人日估算、结论：短期不做并行，先做协议能力检测与一键切换）。
- **`docs/SOAK-72H-STATUS.md`**：72h 长稳 / 混沌矩阵实测状态与补齐路径（诚实标注真实 72h 样本尚未积累）。

#### Changed（应用内更新可靠性 + 文档清理）

- **应用内更新检查增加 release 清单通道**：优先读取 `https://github.com/iMENGiCHAO/imRocket/releases/latest/download/latest.json`（发布资产，不经过 GitHub API，避免共享出口 IP 触发匿名限流），清单不可用时再回退 GitHub API；检查与下载在内核运行中优先走本机混合端口代理，失败回退直连（仅作用于更新请求的 `URLSessionConfiguration`，不改系统代理）。
- 新增 `.github/workflows/release-manifest.yml`：Release 发布 / 编辑或手动触发时自动生成并上传 `latest.json`（含 version / tag / dmgName / dmgURL / sha256 digest / size / notes），与 GitHub Release API 字段对齐。
- **公开文档去对比化**：删除内部对比 / 策略类文档；新增 `docs/FEATURE-MATRIX.md`（自有功能、已有实现、已知边界与路线图），README 增加「文档导航」与「应用内更新」说明；`ROUTING-RULES` / `PERFORMANCE` / `ARCHITECTURE` / `USER-GUIDE` / `THIRD-PARTY-NOTICES` 统一改为自有口径；源码注释与测试标题中的品牌对比措辞清理。GitHub 仓库 description 与 topics 同步更新。

#### Verified

- Swift 原生单测单独运行：**pass=72 fail=0**（含 AppUpdater 15 项离线单测：版本比较、按架构挑 DMG、sha256 摘要解析、文件摘要校验、挂载点解析、findApp、shellQuote、缺少 DMG 不改目标目录）；后续新增 latest.json 清单映射与更新走本机代理辅助单测 4 项（待纳入下一轮编译验证）。
- `tests/v150-native.test.cjs` 静态约束 53 项全过（含新增 5 条应用自更新约束与更新后的“设置页绑定真实回调”断言）；同套件内 Swift 子进程在本机外置卷上调度挂起被中止，单独运行同一测试二进制 72/0。
- `node tests/v042-chaos.test.cjs` PASS=10；`node tests/v095-soak-report.test.cjs` PASS=8；`node tests/flow-ledger.test.cjs` PASS=24；`node tests/i18n-full.test.cjs` PASS=7。
- GitHub 实际 latest release 核对：`iMENGiCHAO/imRocket` 最新 tag `v2.0.1`，资产 `iMrocket-2.0.1-universal.dmg`（346343583 B，digest `sha256:5c24b78e34ddf36a003b759118027b98cf5d3a609f9b46276c10b4c3da3ba1a8`）。

## [2.0.0] - 2026-12-25（新基线 · 原生连接页 + ⌘K 命令面板 + 紧凑底栏重做）

> **取代全部旧版本**：v2.0.0 为唯一起点基线。

### Added

- **原生主窗口「连接」页**：直读内核 `/connections`，显示每条连接的域名/IP、命中规则（rule + payload）、节点链、进程、网络类型与上下行字节；支持搜索、单条断开、全部断开，2 秒自动刷新。不用开工具箱。
- **⌘K 命令面板**（显示 → 打开命令面板）：模糊搜索「页面 / 节点 / 开关 / 模式」并一步执行（切页、切节点、开关连接、系统代理、TUN、规则/全局/直连模式）。
- 新增 `tests/e2e-quit-cleanup.cjs`、`tests/e2e-kernel-update.cjs`（均隔离真机，不碰线上代理）。

### Changed

- **紧凑窗口尺寸** 430×790 → 400×760（最小 360×560），无侧栏时保持手机比例；窗口 frame autosave 恢复的过宽尺寸自动收回 400。
- **紧凑悬浮底栏**：展开态也留 12pt 底部呼吸空间（以前只有收起态有）；滚动收缩阈值 7→4px 更及时；Tab 按钮宽 74→64 以容纳第 5 个「连接」Tab。
- 版本号统一升为 2.0.0（package.json / package-lock.json / MCP VERSION / 测试断言）。

### Fixed

- 去掉工具箱宽屏每页多余「返回」按钮（仅留侧栏底部唯一「主窗口」入口）。
- 修复「一键体检修复」读错字段而永远显示「体检通过」的假成功；状态栏「体检」加真实结果反馈。
- 修复「退出」死锁（`applicationShouldTerminate` 返回 `.terminateLater` 后模态嵌套 runloop 不消化 main dispatch queue）；超时走 `forceQuitCleanup` 先杀内核退 Studio。
- 原生 SwiftUI 设置页补「内核升级」入口；修内核下载代理路径无进度 / 管道无行缓冲 / v 前缀版本比较 / 坏代理 10 分钟才回退。
- 补回 `stopStaleCoreProcesses()` 与 `isTcpPortBusy` 端口等待；新增 `/quit` 控制路由与 `imrocket quit` CLI。

### Verified (v2.0.0)

- 已安装 `/Applications` 整包真机 E2E：`e2e-kernel-switch` 7/7、`e2e-kernel-update` 9/9、`e2e-quit-cleanup` 10/10。
- 全量门禁 `tests/run-all.sh`：1840 断言 0 失败。

> 旧版本的变更记录已随旧版本清理；当前唯一基线为 v2.0.1。
