# 第三方组件与许可声明

iMrocket 本体以 `iMrocket Personal Use License 1.0` 发布（个人学习、研究与非商业使用免费；商业用途需作者书面授权），见仓库根目录 `LICENSE`。
安装包内含以下第三方组件，分发时必须一并保留本声明与对应许可证原文；第三方组件仍按各自许可证（如 GPL-3.0）授权。

## 运行时组件

| 组件 | 版本 | 许可证 | 说明 |
|---|---|---|---|
| mihomo | v1.19.35 | GPL-3.0 | 默认代理内核，以独立可执行文件形式随包分发，未修改源码（`resources/bin/mihomo-x64` / `mihomo-arm64`） |
| sing-box | 1.14.10 | GPL-3.0（含附加条款） | 可选第二内核（v1.1.0 起支持 TUN、DNS fake-ip/DoH/fallback、GEOSITE/GEOIP/RULE-SET 与更多协议，设置页「代理内核」切换），以官方 release 独立可执行文件形式随包分发，未修改源码（`resources/bin/sing-box-x64` / `sing-box-arm64`） |
| Electron / Chromium | 45.8.2 | MIT / BSD 等 | 桌面运行时；Chromium 第三方许可全文随 Electron 包提供 |
| Vue | 3.5.x | MIT | 渲染层框架 |
| js-yaml | 4.1.x | MIT | YAML 配置解析 |
| node-forge | 1.3.x | BSD-3-Clause | MITM 证书签发 |
| jsQR | 1.4.x | Apache-2.0 | 二维码图片识别 |
| qrcode-generator | 2.0.x | MIT | 节点二维码生成 |
| ws | 8.x | MIT | 本地 WebSocket |
| Wintun | 0.14.1 | WireGuard 预编译二进制许可 | Windows TUN 虚拟网卡驱动（`resources/bin/wintun-x64.dll`，随 Windows 包置于 `resources/bin/wintun.dll`，仅经 mihomo / sing-box 调用；许可原文见 `licenses/wintun-LICENSE.txt`） |

## 数据文件

| 数据 | 来源 | 许可证 / 要求 |
|---|---|---|
| `geosite.dat`、`country.mmdb` | [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat) | GPL-3.0 |
| `ASN.mmdb` | MaxMind GeoLite2 ASN（经 meta-rules-dat 转换） | CC BY-SA 4.0；本产品包含由 MaxMind 创建的 GeoLite2 数据，来源 <https://www.maxmind.com> |

## GPL-3.0 源码获取

mihomo 以 GPL-3.0 分发。对应源码可从以下地址获取：

- <https://github.com/MetaCubeX/mihomo/tree/v1.19.35>
- 许可证全文见安装包内 `licenses/GPL-3.0.txt`

sing-box 以 GPL-3.0 分发（许可证含附加条款：未经事先同意不得使用本应用名称或暗示关联）。对应源码可从以下地址获取：

- <https://github.com/SagerNet/sing-box/tree/v1.14.10>（官方 release：`sing-box-1.14.10-darwin-amd64.tar.gz` / `sing-box-1.14.10-darwin-arm64.tar.gz`）
- 许可证原文见安装包内 `licenses/sing-box-LICENSE.txt`（Copyright (C) 2022 by nekohasekai），GPL-3.0 全文见 `licenses/GPL-3.0.txt`

如果你再分发本应用（包括修改后的版本），需要同时满足 GPL-3.0 的源码提供义务，并保留上述署名与许可声明。

## 备注

- 本应用为独立实现，不包含任何第三方客户端的代码或素材；历史 deep link 前缀仅用于兼容既有链接格式。
- 应用不上报遥测数据，崩溃日志仅保存在本机 `~/Library/Application Support/iMrocket/logs/`。