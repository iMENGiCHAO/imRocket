# imRocket · 梦火箭

> 面向 macOS 的 Shadowrocket 风格桌面代理客户端 —— Electron + Vue 3 + TypeScript + mihomo 内核。
>
> 视觉层为液态拟物（Liquid Neumorphism）：软胶卡片、橙色高光、内凹控件与按压回弹；信息层级仍按 Shadowrocket 的使用习惯组织。
>
> 界面与交互对标 iOS 版 Shadowrocket，代理转发、分流、DNS、TUN、规则集等核心能力由内置 mihomo 承载；本仓库负责桌面端 GUI、配置生成、生命周期编排与安全护栏。

![CI](https://github.com/iMENGiCHAO/imRocket/actions/workflows/ci.yml/badge.svg)

<p align="center">
  <img src="docs/images/home-light.png" width="320" alt="梦火箭首页（浅色）" />
  &nbsp;&nbsp;
  <img src="docs/images/home-dark.png" width="320" alt="梦火箭首页（深色）" />
</p>
<p align="center"><sub>首页：连接状态、全局路由、连通性测试、订阅节点与按延迟排序（左：浅色 / 右：深色）</sub></p>

> 本项目与 Shadowrocket 无隶属关系，仅为独立实现的桌面客户端；界面文案与交互借鉴其使用习惯。
>
> 仓库内所有截图均来自隔离测试实例与本地假数据（节点地址为 `127.0.0.1` 演示端口，不含任何真实订阅、节点或凭证）。

---

## 目录

- [项目亮点](#项目亮点)
- [界面预览](#界面预览)
- [下载与安装](#下载与安装)
- [快速开始](#快速开始)
- [功能总览](#功能总览)
- [系统代理与 TUN 安全策略](#系统代理与-tun-安全策略)
- [架构与目录](#架构与目录)
- [开发与构建](#开发与构建)
- [测试与门禁](#测试与门禁)
- [详细文档](#详细文档)
- [安全声明](#安全声明)
- [已知边界](#已知边界)
- [致谢与许可](#致谢与许可)

---

## 项目亮点

- **启动即接管、退出即还原**：默认 `系统代理 = 自动配置`、`关闭窗口直接退出`。内核就绪后自动把 macOS 系统代理设为 `127.0.0.1:7897`；关闭应用时停止内核与相关子进程，并按归一化基线还原系统代理，不把代理设置留给下一个应用。
- **把「测速、排序、筛选」做成一套完整流程**：支持 CONNECT / TCP / ICMP 三种延迟测试方式，单节点、分组、全部节点均可测速；测速后支持按延迟自动排序、按名称/默认排序，以及全部 / 可用 / 快 / 超时 / 来源筛选，大量节点不用翻半天。
- **状态联动而非孤岛**：首页、状态栏/托盘、节点页、策略组、数据页共享同一套运行状态、当前节点、延迟结果与流量数据；托盘可直接看速率、选节点、切路由、改系统代理、开关 TUN。
- **每个节点都能编辑**：节点名称、服务器、端口、UUID / 密码 / 用户名、加密方式、alterId、SNI、TLS、跳过证书校验、UDP 等字段按协议类型展示；支持复制分享链接、二维码、复制节点、代理链与删除。
- **分流规则页面为「站点多了也不乱」重做**：快速添加站点分流（支持粘贴域名/完整 URL，自动提取主域名，内置 NVIDIA 免费模型直连等常用预设）、搜索/按策略筛选、规则按类型与目标可视化展示、规则集与策略替换独立入口。
- **安全护栏**：TUN 开启前检测系统网络是否已被其他代理/TUN 接管；TUN 与系统代理互斥，开启 TUN 会先还原系统代理，关闭后按自动模式恢复；父子进程与 launchd 作业退出清理；配置文件原子写盘与自动备份；MITM 私钥 `0600` 权限。
- **完整的高级能力**：策略组与时延优选、场景自动切换、规则集、MITM、URL/Header/Body 重写与 Map Local、Hosts、JS 脚本引擎（http-request / http-response / rule / dns / cron / event）、模块、DNS 设置与日志、实时流量曲线、连接记录、内核日志、URL Scheme、自动更新。

---

## 界面预览

### 首页与节点

| 首页（浅色） | 首页（深色） | 节点列表 |
|---|---|---|
| <img src="docs/images/home-light.png" width="260" alt="首页浅色" /> | <img src="docs/images/home-dark.png" width="260" alt="首页深色" /> | <img src="docs/images/nodes.png" width="260" alt="节点列表" /> |
| 已连接状态、当前节点、全局路由与连通性测试入口 | 跟随系统深浅色，布局与交互保持一致 | 按延迟排序、单节点测速 / 编辑、显示类型与端口 |

### 分流规则

| 站点分流与快捷添加 | 自定义规则管理 | 策略组 |
|---|---|---|
| <img src="docs/images/rules.png" width="260" alt="分流规则" /> | <img src="docs/images/rules-custom.png" width="260" alt="自定义规则" /> | <img src="docs/images/groups.png" width="260" alt="策略组" /> |
| 支持域名或完整 URL 一键分流，内置常用站点与 NVIDIA 免费模型直连预设 | 按代理/直连/拒绝筛选，规则类型与策略清晰分列 | 分组测速、自动选优、成员展开与手动切换出站 |

### 配置、订阅、设置与路由

| 配置 | 订阅管理 | 设置 |
|---|---|---|
| <img src="docs/images/config.png" width="240" alt="配置页" /> | <img src="docs/images/subs.png" width="240" alt="订阅管理" /> | <img src="docs/images/settings.png" width="240" alt="设置页" /> |
| 多配置文件切换、导入/新建、预览与编译应用 | 本地/远程订阅管理、一键更新与二维码导入 | 更新、延迟测试、系统代理、TUN、端口与通知设置 |

### 数据与高级工具

| 流量统计（浅色） | 流量统计（深色） | 高级工具与重写 |
|---|---|---|
| <img src="docs/images/data-light.png" width="260" alt="数据页浅色" /> | <img src="docs/images/data-dark.png" width="260" alt="数据页深色" /> | <img src="docs/images/rewrite.png" width="260" alt="URL 重写" /> |
| 实时上传/下载曲线、累计流量、内存与连接数 | 深色模式下曲线与卡片对比清晰 | MITM、URL/头部/正文重写、Hosts、脚本、模块入口 |

| 全局路由 |
|---|
| <img src="docs/images/route.png" width="260" alt="全局路由" /> |
| 配置 / 代理 / 直连 / 场景四种模式，可启用回退与智能选速 |

更多页面（场景、重写、Hosts、脚本、模块、DNS、MITM、连接、日志等）可在应用内「数据 → 高级工具」与各页入口进入。

---

## 下载与安装

**v0.2.0** 发布页：[iMENGiCHAO/imRocket Releases · v0.2.0](https://github.com/iMENGiCHAO/imRocket/releases/tag/v0.2.0)

| 项目 | 说明 |
|---|---|
| 安装包 | [`imRocket-0.2.0-universal.dmg`](https://github.com/iMENGiCHAO/imRocket/releases/download/v0.2.0/imRocket-0.2.0-universal.dmg)（284 MB，Intel 与 Apple Silicon 共用一个包） |
| 版本 | **v0.2.0**（发布硬化版本） |
| 架构 | macOS **universal**（x86_64 + arm64 双架构，Electron 45 / Chromium 142） |
| 系统要求 | macOS **13.0+**（Electron 45 的最低系统版本） |
| 内核 | mihomo **v1.19.35**，按 CPU 架构分别加载 `mihomo-x64` / `mihomo-arm64` |
| 签名 | 发布包为 **ad-hoc 签名**（没有 Developer ID、未公证），首次打开按下方步骤放行即可 |

**首次打开（未签名应用）**

1. 打开 DMG，把「梦火箭」拖入「应用程序」；
2. 首次启动若被 Gatekeeper 拦截，进入「系统设置 → 隐私与安全性」点击「仍要打开」，或在终端执行：

```bash
xattr -d com.apple.quarantine /Applications/梦火箭.app
```

3. 需要 TUN 模式时，应用会调用系统授权窗口请求管理员密码；只在确认开启 TUN 时弹窗，取消授权会回滚 TUN 标志并恢复原内核，不会反复弹窗。

**从源码构建** 见[开发与构建](#开发与构建)。

---

## 快速开始

1. **添加订阅或节点**：首页右上角「+」或「扫码导入」；也可以从「设置 → 订阅」粘贴订阅链接、单节点链接、Clash/mihomo YAML 或 base64 节点列表。支持协议包括 vmess / vless / ss / ssr / trojan / hysteria / hysteria2 / tuic / anytls / snell / socks5 / http(s)。
2. **选择节点并连接**：展开订阅分组，点击节点即切换；首页开关控制连接。也可以在托盘菜单的「节点」子菜单直接切换。
3. **测速与排序**：点击首页工具区的测速图标或「全部节点测速」，也可进入「节点」页对全部/分组/单节点测速；长按「测速」可临时切换 CONNECT / TCP / ICMP。测速后可按延迟、名称或默认顺序排序，并按可用/快/超时/来源筛选。
4. **配置分流**：进入「配置 → 分流规则」，用「快速添加站点分流」粘贴域名/链接并选择走代理、直连或拒绝；也可以新增自定义规则、维护规则集、设置策略替换。NVIDIA 免费模型相关域名已在常用预设中默认直连。
5. **系统代理**：默认随应用启动自动接管，退出时还原；可在托盘「系统代理」子菜单选择「自动配置系统代理 / 清除系统代理 / 不改变系统代理」。
6. **开启 TUN（可选）**：进入「设置 → TUN 模式」开启，需管理员授权；开启前会自动检测其他代理/TUN 占用并拒绝叠加接管，同时先还原系统代理。
7. **关闭应用**：窗口关闭即退出并清理内核/辅助进程与系统网络改动；如需留在后台，请保持窗口打开，或从托盘选择「退出梦火箭」。

更完整的操作步骤、菜单说明和排错请见 [docs/USER-GUIDE.md](docs/USER-GUIDE.md)。

---

## 功能总览

| 模块 | 能力 |
|---|---|
| 连接与路由 | 配置 / 代理 / 直连 / 场景四种全局路由；启用回退；智能选速（url-test 自动选延迟最低节点）；一键连通性测试；混合端口与控制器端口可配置 |
| 订阅与节点 | 订阅链接 / 节点链接 / Clash YAML / base64 / SSD 导入；二维码图片扫码；更新全部订阅、通过代理更新、不通过代理更新；覆盖同名订阅、自动重命名；节点搜索、延迟排序、筛选、文件夹分类、显示更多、分享全部/导出 |
| 节点编辑与操作 | 单节点编辑（名称、服务器、端口、协议凭据、TLS/SNI、UDP 等）；测速（CONNECT/TCP/ICMP）；连接；复制链接；二维码；复制节点；代理通过（代理链）；删除 |
| 策略组 | 内置 AUTO / PROXY 与自定义分组；Selector / URLTest / Fallback / LoadBalance 类型；分组测速、自动选优、按 Ping 排序；展开组成员手动切换 |
| 分流规则 | 快速添加站点分流（域名/URL 自动归一化）；常用站点预设（Google、Telegram、GitHub、OpenAI、X、Netflix、NVIDIA 免费模型、小红书、微信）；20+ 原生规则类型；自定义规则搜索/策略筛选/导入导出；规则集（mihomo rule-providers）；策略替换；规则命中测试与配置预览 |
| 场景 | 按 Wi-Fi / 蜂窝 / 默认网络自动切换路由模式、策略组、配置与场景规则；每 10 秒检测网络变化；手动重新识别 |
| DNS | fake-ip / redir-host 等 DNS 模式、上游 DNS、fallback、fake-ip 网段；DNS 查询记录开关与解析日志 |
| MITM 与重写 | CA 根证书生成/导出/安装信任；解密主机名列表；解密记录；URL 重写（302/正则/reject）、请求/响应头重写、响应体重写、Map Local |
| Hosts 与脚本 | Hosts 自定义域名解析（支持 `*.domain` 通配）热重载；JS 脚本引擎，类型含 http-request / http-response / rule / dns / cron / event，可修改请求/响应、合成响应或拒绝 |
| 模块 | 将 MITM、规则、重写、脚本、证书打包成模块启用/禁用 |
| 数据与日志 | 实时上传/下载曲线、累计流量、内存与活动连接数；连接列表；内核日志（自动清理可选）；DNS 日志；系统通知 |
| 系统集成 | 托盘菜单（连接、节点切换、一键添加节点、更新订阅三种方式、全局路由、系统代理三种模式、TUN、实时速率、显示主窗口、退出）；`shadowrocket://` / `sub://` / `imrocket://` URL Scheme；开机自启；应用与内核更新检查；系统代理自动接管与退出还原 |
| 安全与可靠性 | TUN 占用护栏、TUN/系统代理互斥、父进程退出清理、launchd 作业清理、内核健康守护、原子写盘与备份、MITM 私钥权限 0600、错误提示与危险操作确认；CSP、sandbox、导航/开窗/权限/下载拦截；全局异常兜底与崩溃日志 |

> 支持的节点协议取决于内置 mihomo 内核；UI 侧解析覆盖 vmess / vless / ss / ssr / trojan / hysteria / hysteria2 / hy2 / tuic / anytls / snell / socks5(h) / http(s)。

---

## 系统代理与 TUN 安全策略

**默认行为（无需手动设置）**

- `sysProxyMode = auto`：内核就绪后自动配置 macOS 系统代理为 `127.0.0.1:<混合端口>`（默认 `7897`）；如果系统网络已被其他代理/TUN 接管，会跳过自动接管并记录日志/通知，避免抢占。
- `closeToTray = false`：关闭主窗口即隐藏并退出应用，同时清理内核（普通与提权）、流量/MITM/看门狗、launchd 作业，并把系统代理还原到启动前的归一化基线（所有网络服务 `Enabled: No`、`Server` 置空、`Port` 置 0）。
- **TUN 与系统代理互斥**：开启 TUN 前先还原系统代理；热关闭 TUN 后自动切回系统代理，保持不断网。
- **TUN 占用护栏**：开启 TUN 前检查系统路由、DNS 与系统代理设置；检测到其他代理软件接管时拒绝开启并给出原因，避免两套虚拟网卡/透明代理叠加报错。
- **单次授权**：首次开启 TUN 请求一次管理员密码；已提权内核运行期间切换 TUN 走热更新，不再重启内核、不重复弹窗；授权取消会回滚并恢复原内核。

托盘「系统代理」提供三种模式：

| 模式 | 行为 |
|---|---|
| 自动配置系统代理 | 启动后接管系统代理；退出时还原 |
| 清除系统代理 | 主动清空当前系统代理设置，并保持不接管 |
| 不改变系统代理 | 完全不读写系统代理，适合与其他代理工具共存/手动管理 |

---

## 架构与目录

```
src/
├── main/                 Electron 主进程（TypeScript）
│   ├── index.ts          生命周期、IPC、窗口、托盘、启动/退出编排
│   ├── store.ts          设置/订阅/配置存储与默认值
│   ├── subscription.ts   订阅与节点解析、config.yaml 生成
│   ├── core.ts           内置 mihomo 进程管理、启动、端口与配置校验
│   ├── core-updater.ts   内核独立升级
│   ├── sysproxy.ts       macOS 系统代理设置、基线还原、占用检测
│   ├── tun-guard.ts      TUN 占用检测与安全护栏
│   ├── net-scenes.ts     网络环境识别与场景自动切换
│   ├── health-guard.ts   内核健康守护
│   ├── streams.ts        流量统计、连接、日志流
│   ├── mitm.ts / rewrite.ts / hosts.ts / script.ts / module.ts
│   ├── ruletypes.ts / rule-test.ts / rules-io.ts / node-refs.ts
│   ├── url-scheme.ts     shadowrocket:// / sub:// / imrocket:// 解析与回调
│   ├── security.ts       导航/开窗/webview/权限/下载拦截
│   ├── crash.ts          全局异常兜底、崩溃日志与渲染进程恢复
│   ├── tray.ts / tray-icon.ts / autostart.ts / updater.ts
│   └── atomic-file.ts / userdata.ts / settings-migrate.ts
├── preload/index.ts      contextBridge 暴露的类型安全 IPC API
└── renderer/src/         Vue 3 界面
    ├── App.vue           根容器、页面切换、全局事件、Toast、底部 Tab
    ├── state.ts          共享响应式状态、测速、流量历史、提示
    ├── views/            18 个页面（首页/配置/数据/设置 + 14 个子页）
    └── style.css         主题变量与 iOS/Shadowrocket 风格样式

resources/
├── bin/mihomo-x64        Intel 内核（mihomo v1.19.35）
├── bin/mihomo-arm64      Apple Silicon 内核
├── licenses/             GPL-3.0 全文，随包分发
└── geo/                  ASN.mmdb / country.mmdb / geosite.dat（必须随包）

tests/                    Node 自测套件 + run-all.sh 统一门禁
scripts/check-no-secrets.sh  提交前泄密门禁
docs/                     界面截图与项目文档
```

**数据流简述**

- 渲染层通过 `preload` 暴露的 `window.api` 调用主进程 IPC；
- 主进程把设置、订阅、分组、规则、场景等编译为 `config.yaml`，校验后交给 mihomo 加载或热重载；
- mihomo 控制器 API（默认 `127.0.0.1:9090`）提供代理列表、延迟测试、连接与日志，主进程统一转发给 UI；
- 运行时数据存放在 `~/Library/Application Support/梦火箭/`（订阅、配置、证书、日志等），不写入安装目录。

更完整的主进程模块说明、生命周期时序与配置生成规则见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## 开发与构建

**环境要求**

- macOS 13.0+
- Node.js 20+（CI 使用 Node 20；本机也可用更新的 LTS）
- **Git LFS**（`brew install git-lfs && git lfs install`）：`resources/bin/*`（两份内核，约 118 MB）与 `resources/geo/*`（约 21 MB）由 Git LFS 托管，克隆前装好即可自动还原
- 仓库已内置 `resources/bin/mihomo-x64`、`mihomo-arm64` 与 `resources/geo/`，无需首次启动再下载；如果克隆后这些文件只有一百多字节（`version https://git-lfs.github.com/spec/v1` 开头的指针文本），执行 `git lfs pull` 还原真实文件
- 打包 universal 包时 electron-builder 会下载 x64 / arm64 两份 Electron；国内网络可设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`

```bash
npm install
npm run dev        # 开发模式（electron-vite）
npm run build      # 仅构建 out/
npm run typecheck  # 主进程 TypeScript 类型检查
npm run dist       # 构建并打包 universal DMG（输出到 dist/）
npm run dist:dir   # 只产出 .app，便于本地快速验证
```

**签名与公证**

`npm run dist` 会依次执行 `scripts/after-pack.cjs`（校验双架构内核与 geo 数据、ad-hoc 签名）和 `scripts/after-sign.cjs`：

- 钥匙串里有 **Developer ID Application** 证书：使用该证书签名；
- 同时配置 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`：自动提交 Apple 公证并用 `xcrun stapler` 装订；
- 没有证书：自动退回 ad-hoc 签名，安装包能在本机运行，但不能直接对外分发。

> `resources/geo/`（`ASN.mmdb` / `country.mmdb` / `geosite.dat`）已随仓库入库；缺失时 mihomo 启动会尝试联网下载地理库导致超时，请保持这三个文件完整。

---

## 测试与门禁

```bash
bash tests/run-all.sh              # 全量自测门禁（46 套件 / 796 断言）
git add -A
bash scripts/check-no-secrets.sh   # 泄密门禁（扫描暂存区）
```

- `tests/run-all.sh` 逐个执行 `tests/*.test.cjs`，真实退出码判定，不经管道吞错误；当前基线为 **46 套件、796 断言全部通过**。
- 覆盖订阅/协议解析、配置生成、规则与规则集、UI 解析逻辑、系统代理状态与基线还原、TUN 占用护栏与提权清理、场景切换、MITM、重写、Hosts、脚本、模块、退出残留、生命周期与打包资源等。
- GitHub Actions（`.github/workflows/ci.yml`）在 `macos-latest` 上执行 `npm ci`、泄密门禁与全量测试门禁。

---

## 详细文档

- [用户指南（docs/USER-GUIDE.md）](docs/USER-GUIDE.md)：每个页面的操作说明、托盘与 URL Scheme、系统代理/TUN、订阅更新、规则与脚本示例、常见问题排查。
- [架构说明（docs/ARCHITECTURE.md）](docs/ARCHITECTURE.md)：进程与模块划分、配置生成、生命周期与退出清理、系统代理基线还原、TUN 授权流程、存储与安全设计、测试覆盖。
- [变更日志（CHANGELOG.md）](CHANGELOG.md)：各版本新增、变更、修复与已知限制。

---

## 安全声明

**本仓库不包含任何真实订阅链接、节点地址、凭据或用户数据。**

- 截图使用隔离测试实例 + 本地假数据；节点地址均为 `127.0.0.1` 演示端口，域名均为 `example.com` 等示例域名；
- 运行时数据（订阅、节点、配置、日志、MITM 证书）全部保存在 macOS 应用数据目录，不进入版本库；
- `.gitignore` 排除 `config.yaml`、`subscriptions.json`、`settings.json`、`activity.jsonl`、`.config/` 等运行时文件；
- `scripts/check-no-secrets.sh` 在提交前扫描暂存区，拦截节点凭据形态、用户数据文件、密钥 Token、已知订阅域名与带凭据订阅链接；
- MITM 私钥写入时设置 `0600` 权限；MITM 默认关闭，仅对明确配置的主机名解密。

---

## 已知边界

- 当前仅内置 **mihomo** 内核；`xray` / `sing-box` 多内核切换与独立 GeoFiles 管理界面尚未实现。Geo 数据以 `resources/geo/` 随包提供，内核支持独立检查与升级。
- 安装包为 macOS **universal**（x64 + arm64），最低 macOS **13.0**；更老的系统需使用 v0.1.x 或自行降级 Electron 构建。
- 仓库产出的安装包为 **ad-hoc 签名**，可在本机运行，但不能通过 Gatekeeper 的公证校验；正式对外分发必须配置 Developer ID 证书与公证凭据（`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`），构建脚本会自动签名、公证并装订。
- URL Scheme 实现了 Shadowrocket 手册中的连接/断开/切换/连通性测试/选节点/添加订阅或节点/更新订阅/安装配置/安装模块/切换路由/配色及 `autoclose`、`x-success`、`x-error`、`x-cancel`；未实现手册未定义的 script/rewrite/mitm/dns/log/activity 动作。
- 规则类型与拒绝策略受 mihomo 能力限制：`USER-AGENT`、`URL-REGEX`、`PROTOCOL` 及 `REJECT-IMG` 等策略通过 MITM 层等效实现（需开启 MITM），无法实现或格式非法的规则会在保存前明确拒绝。

---

## 致谢与许可

- [mihomo](https://github.com/MetaCubeX/mihomo) — 代理内核
- [Vue 3](https://vuejs.org) / [Electron](https://www.electronjs.org) / [electron-vite](https://electron-vite.org) / [electron-builder](https://www.electron.build)

MIT License，详见 [LICENSE](LICENSE)。