# imRocket · 梦火箭

> **Shadowrocket 风格桌面代理客户端** —— Electron + Vue 3 + [mihomo](https://github.com/MetaCubeX/mihomo) 内核。
> 界面与交互对标 iOS 版 Shadowrocket，全部核心能力由 mihomo 内核承载，本仓库只提供桌面端 GUI 与编排层。

![imRocket 首页（浅色）](docs/images/home-spec-fixed-light.png)

## 📥 下载

**v0.1.0**（首个基线版本）——

[⬇️ imRocket-0.1.0.dmg（x64 · 127MB）](https://github.com/iMENGiCHAO/imRocket/releases/download/v0.1.0/imRocket-0.1.0.dmg)

| | |
|---|---|
| 版本 | **v0.1.0**（基线，后续以此版本迭代升级 / 拓展） |
| 下载文件名 | `imRocket-0.1.0.dmg`（GitHub 资产名会丢弃非 ASCII 字符，故用英文；下载后重命名为 `梦火箭-0.1.0.dmg` 即可） |
| 架构 | macOS **x64**（Intel），兼容老机型 |
| 签名 | ⚠️ **未签名**，首次打开需在「系统设置 → 隐私与安全性」放行，或 `xattr -d com.apple.quarantine /Applications/梦火箭.app` |
| 内核 | mihomo **compatible**（GOAMD64=v1），内置于 `resources/bin/mihomo` |

> ⚠️ 本项目与 Shadowrocket 无隶属关系，仅为界面与交互体验的独立实现。

> **v0.1.0 定稿修复**：操作提示可见性、实时流量曲线与累计统计自动重连、旧品牌用户数据自动迁移、切页滚动记忆、日志断词与无障碍标签，以及删除/重置等危险操作二次确认。

## 📸 界面

| 分流规则 | 规则集 | 策略替换 |
|---|---|---|
| ![分流规则](docs/images/rules-all-light.png) | ![规则集](docs/images/rulesets-tab-light.png) | ![策略替换](docs/images/replace-panel-light.png) |

| 首页（深色） | 自定义规则 |
|---|---|
| ![首页深色](docs/images/home-spec-fixed-dark.png) | ![自定义规则](docs/images/custom-form-dark-fixed.png) |

## ✨ 功能

| 模块 | 说明 |
|---|---|
| 连接管理 | 全局路由（配置 / 代理 / 直连 / 场景）、连接开关、节点选择 |
| 节点与订阅 | 订阅导入 / 更新、节点分组与整理、批量编辑、分享链接、二维码扫码 |
| 策略组 | 分组参数、测速与 Ping 排序、节点过滤 |
| 分流规则 | 自定义规则、规则集、命中策略替换、规则预览 |
| 场景 | 按网络环境自动切换策略组与配置文件 |
| 代理共享 | LAN 共享、内核与端口探测 |
| 数据与日志 | 实时流量曲线 / 累计流量 / 内存与连接数、连接记录、内核日志、DNS 日志 |
| MITM | 证书安装与 HTTPS 解密 |
| TUN | 虚拟网卡接管（含授权流程） |
| URL Scheme | `shadowrocket://` 外部唤起与动作分发（兼容 `sub://`） |
| 自动更新 | 版本检查与更新 |

## 🛠 环境要求

- macOS 10.15+（本仓库构建目标为 **darwin x64 / GOAMD64=v1**，兼容 Intel 老机型）
- Node.js 20+

## 💻 开发

```bash
npm install
npm run dev        # 开发模式
npm run build      # 仅构建
npm run dist       # 构建并打出 DMG
```

> ⚠️ `resources/geo/`（`ASN.mmdb` / `country.mmdb` / `geosite.dat`）**已随仓库入库**，缺了会导致 mihomo 启动时去 GitHub 下载地理库而超时失败。若你手工清理过它们，请从仓库恢复后再打包。

## 🧪 测试

```bash
bash tests/run-all.sh        # 全量门禁（41 套件 / 701 断言）
bash scripts/check-no-secrets.sh   # 泄密门禁（需先 git add，只扫暂存区）
```

CI 会在每次 push / PR 自动跑这两道门禁。

## 🔐 安全声明

**本仓库不包含任何订阅链接、节点地址、凭证或用户数据。**

- 运行时数据（订阅、节点、配置、日志）全部存放在 macOS 应用数据目录（`~/Library/Application Support/` 下），不进入版本库
- `.gitignore` 已排除 `config.yaml` / `subscriptions.json` / `settings.json` / `activity.jsonl` / `.config/` 等运行时文件
- `scripts/check-no-secrets.sh` 在每次提交前扫描暂存区，拦截节点 URI、UUID、密钥类赋值等
- 内部协作文档与过程截图不入库

## 🙏 致谢

- [mihomo](https://github.com/MetaCubeX/mihomo) — 代理内核
- [Vue 3](https://vuejs.org) / [Electron](https://electronjs.org) / [electron-vite](https://electron-vite.org)

## 📄 License

MIT
