# v2.0.12 稳定版性能实测

> 实测日期：2026-12-31；应用：`/Applications/iMrocket.app`（v2.0.12，原生壳 + mihomo 1.19.36）；机器：MacBook Pro（x86_64，4 逻辑核，macOS 15.8.1）。本文只记录本轮能复跑的真实采样，不沿用旧版本 Electron 时期的报告。

## 1. 空闲资源占用（10 秒采样）

采样方法：空闲状态（未开 TUN、未在界面触发测速）记录进程 CPU time 增量与 RSS：

```bash
P=$(pgrep -x iMrocketNative | head -1)
C=$(pgrep -f 'mihomo-x64' | head -1)
ps -o cputime=,rss= -p $P,$C
sleep 10
ps -o cputime=,rss= -p $P,$C
```

| 进程 | CPU time 增量 / 10s | 折算单核占用 | RSS |
| --- | ---: | ---: | ---: |
| 原生壳 `iMrocketNative` | 0.26 s | 约 2.6% | 120,792 KB（约 118 MB） |
| 内核 `mihomo` | 0.10 s | 约 1.0% | 98,200 KB（约 96 MB） |

说明：采样时宿主系统负载异常高（load average 约 200，WindowServer / 浏览器等外部进程占用大量 CPU），本应用进程仍保持低占用；未做 72 小时长稳结论，长稳状态见 [SOAK-72H-STATUS.md](SOAK-72H-STATUS.md)。

## 2. TUN 开关耗时与稳定性

| 操作 | 内层计时 | 外部墙钟 | 结果 |
| --- | ---: | ---: | --- |
| 开启 TUN（mixed） | 18.75 s | 约 21 s | `ok=true`，`tunActive=true`，单次代理请求 `204` |
| 关闭 TUN（mixed） | 9.77 s | 约 13 s | `ok=true`，恢复直连内核并重新应用 TUN 前系统代理 |

开启耗时主要来自 root 权限内核加载配置与 Geo 数据库；高负载宿主下比空载慢。关闭 TUN 后已验证 `tun: pre-tun system proxy re-applied ok=true`，不会出现关闭 TUN 后断网。

## 3. 配置与订阅构建

- 剔除当前内核无法稳定使用的实验性 `MASQUE_` / `AmneziaWG-` 节点引用并迭代裁剪空策略组后，实测配置 `proxyCount=1353`，`config.yaml` 中 MASQUE/AmneziaWG 引用为 0。
- 首页「服务器」区按所有分组汇总节点、按实时/缓存延迟升序取前 **6** 条；后台测速使用 24 个候选、16 并发、1.2 秒超时、90 秒节流，避免常态测速风暴。

## 4. 复跑方式

- 实机只读验收：`bash scripts/verify-live-mac.sh`（运行 `/Applications/iMrocket.app` 并已连接；TUN 不强制开启，脚本核对 TUN enabled/active 一致、系统代理仅指向本应用本地端口，并通过本地代理单次请求验证 `generate_204`）。
- 回归测试：`npm run typecheck:node`、`node tests/group-params.test.cjs`、`node tests/parity-batch.test.cjs`、`node tests/node-pin.test.cjs`、`node tests/health-guard.test.cjs`、`node tests/tun-guard.test.cjs`、`node tests/proxy-guard.test.cjs`、`node tests/lifecycle-guard.test.cjs`。
