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
- 节点页跨全部订阅扁平汇总当前有实测延迟（10 分钟内缓存或同样新鲜的内核 history 且延迟 > 0）的节点并按延迟升序；后台抽测使用 24 个候选、16 并发、2.5 秒超时、90 秒节流，避免常态测速风暴；订阅页「全部测速 / 单组测速」使用独立并发队列（默认 32 并发、4 秒单节点超时）与主线程节流进度上报，不阻塞引擎队列和 30 秒出口守卫。

## 4. 复跑方式

- 实机只读验收：`bash scripts/verify-live-mac.sh`（运行 `/Applications/iMrocket.app` 并已连接；TUN 不强制开启，脚本核对 TUN enabled/active 一致、系统代理仅指向本应用本地端口，并通过本地代理单次请求验证 `generate_204`）。
- 回归测试：`npm run typecheck:node`、`node tests/group-params.test.cjs`、`node tests/parity-batch.test.cjs`、`node tests/node-pin.test.cjs`、`node tests/health-guard.test.cjs`、`node tests/tun-guard.test.cjs`、`node tests/proxy-guard.test.cjs`、`node tests/lifecycle-guard.test.cjs`。

## 5. 核心纯逻辑热路径基准（2027-01-01）

新增可复跑脚本 `node scripts/bench-core-hotpaths.cjs [--root <仓库根>] [--runs 3] [--json]`，直接加载 `src/main` 的纯逻辑模块并用临时目录模拟 `userData`，不启动 Electron、不触碰系统代理。机器负载较高（采样时 load average 约 91，宿主外部进程占用大量 CPU），因此以下为同一宿主上相邻两次运行的真实输出，保留为趋势证据，不当作空载常数。

**旧基线（HEAD `a7838e0`）**
```
parse1000=37.19ms  buildConfig1000=85.77ms  buildConfig5000=774.54ms
buildSingbox1000=36.84ms  buildSingbox5000=282.37ms
chains5000: buildConfig=636.69ms  buildSingbox=3237.99ms
rebuildAll1000=174.42ms  rebuildAllSingbox1000=119.34ms
shortlist20k=56.09ms/call  shortlistSpeed20k=47.28ms/call  smallDup=["a","a","b"]
```

**当前（本轮修复后）**
```
parse1000=35.66ms  buildConfig1000=88.49ms  buildConfig5000=401.5ms
buildSingbox1000=35.3ms  buildSingbox5000=266.39ms
chains5000: buildConfig=291.15ms  buildSingbox=315.49ms
rebuildAll1000=181.61ms  rebuildAllSingbox1000=125.56ms
shortlist20k=38.02ms/call  shortlistSpeed20k=40.5ms/call  smallDup=["a","b"]
```

结论：
- **sing-box 链式配置（5000 节点，所有节点指向列表末尾的目标）**：`3237.99ms → 315.49ms`，约 **10.3×**；原因是旧实现对每个节点用 `proxies.some((x) => x.name === via)` 线性查表，目标在列表末尾时退化为 O(n²)，现改为两阶段映射 + `Set`/Map O(1) 查表，复杂度降为 O(n)，节点数越大差距按 n²/n 放大。同时修复了目标为 sing-box 不支持协议时仍写入悬空 `detour` 的反例。
- **智能选优短名单（20,000 节点）**：`56.09ms/call → 38.02ms/call`（约 1.5×，宿主噪声下趋势；排序前预计算速度标注，避免重复正则）；小输入重名 `["a","a","b"]` 原先原样返回重复项，现返回 `["a","b"]`。
- **mihomo 配置生成**：非链式场景的耗时在极高宿主负载噪声内无稳定变化；代理链场景增加了 O(n) 的悬空/环校验（正确性修复），未观察到额外数量级开销。
- 说明：以上只证明这些纯逻辑热路径的局部变化，不等同于“全应用速度提高 100 倍”；桌面端整体启动/内核/TUN 延迟的实测见本文第 1–3 节与 `scripts/verify-live-mac.sh`。
