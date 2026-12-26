# 72 小时长稳 · 混沌矩阵 · 当前实测状态

> 更新时间：2026-12-26 晚（v2.0.1 基线）
> 原则：只写跑过的结果，不把“模拟通过”写成“72 小时真跑通过”。

## 一、已有能力与接线

| 项 | 状态 | 位置 |
| --- | --- | --- |
| 长稳采样器（Studio） | 每 60s 一条样本（RSS / JS 堆 / 句柄 / 事件循环 P95 延迟 / 内核运行态 / 崩溃日志增量），72h 环形窗口上限 4320 条，原子写 `userData/soak-stats.json`（0600） | `src/main/soak.ts`、`src/main/index.ts` `startSoakMonitor()` |
| 长稳采样器（原生壳） | 每 60s 一条样本（原生进程 RSS / 打开 fd 句柄 / 内核运行态 / crash.log 字节），与 Studio 共用 `soak-stats.json` 同 schema、同 72h/4320 条窗口、原子写 0600，损坏自动恢复；随原生壳常驻即可自动积累 | `native/shell/Support.swift` `SoakStore`、`native/shell/Engine.swift` `soakTick()` |
| 摘要脚本 | `scripts/soak-report.cjs`，支持 `--file`、`--out`、`--require-hours=72`（未达标退出码 2） | `package.json` `soak:report` |
| 崩溃/泄漏判定 | 相邻样本崩溃字节增长计一次崩溃；RSS/句柄趋势判定 `leakSuspect` | `summarizeSoak()` |
| 加速混沌 | 72 小时 = 4320 条样本模拟、超窗裁剪、脏数据恢复、5000 轮追加句柄不增长 | `tests/v042-chaos.test.cjs` |

## 二、本轮实跑结果（2026-12-26）

- 原生壳 Swift 离线单测：**pass=83 fail=0**（新增 SoakStore 7 项：首条落盘、schema、真实 RSS/fd、窗口裁剪、时间排序、损坏恢复）
- `node tests/v042-chaos.test.cjs`：**PASS=10 FAIL=0**（B 段 72 小时长稳模拟全过）
- `node tests/v095-soak-report.test.cjs`：**PASS=8 FAIL=0**（报告脚本 + 样本不足 72h 退出码 2）
- 已有混沌/韧性单测（run-all 更早一轮）：`v042-chaos` 通过；`hardening` 21/0；`r2-stress-leak` 的 1500 次并发压测与 fd 断言通过，仅 RSS 断言受本机沙箱 `ps -o rss=` 恒返回 0 限制无法判定（非产品缺陷）。

## 三、真实 72 小时窗口：采样已接入原生壳，结论仍待时间积累（不造假）

- **已补齐接线**：原生 Swift 壳启动后每 60s 采样一次（首次约 5s 后），写入 `~/Library/Application Support/iMrocket/soak-stats.json`，与 Studio 共用同一 schema；样本追加、乱序排序、72h/4320 条窗口裁剪、同时间戳去重、损坏文件自动恢复均由 `SoakStore` 处理，并有 Swift 离线单测覆盖。
- **当前仍不能宣称 72h 通过**：真实连续运行样本需要原生壳持续常驻 72 小时才能积累（之前 `samples: []` 是因为原生壳未接线，现已解决）。本次更新安装后从 0 开始积累，达到 72h 后运行 `npm run soak:report -- --require-hours=72` 即可出真实结论。
- 结论：目前仍只有“原生采样已生效 + 模拟/混沌测试通过”的证据，**不把尚未跑满的 72h 写成已通过**。

## 四、后续步骤（已从“待接线”变为“待积累”）

- 保持 `/Applications/iMrocket.app` 常驻运行（允许休眠缺口，按摘要脚本的 66.7h 门槛判定）。
- 满 72h 后执行：`cd /Volumes/Time Machine/DSH-IM/imRocket && npm run soak:report -- --require-hours=72`，把真实摘要写入本文件并更新功能矩阵状态。
- 若出现 `leakSuspect` / 崩溃日志增长，按报告首尾趋势与采样时间定位。

**混沌矩阵现状**（已覆盖）：内核异常退出自动拉起、配置校验失败回滚、快照回滚、崩溃日志、单实例重复启动、控制串口 RST、代理开关与 TUN 失败恢复；对应测试为 `v042-chaos`、`v042-net-events`、`hardening`、`v174-selftest-fixes`、`flow-ledger` 回滚用例。未覆盖：真实网络切换（Wi-Fi ↔ 有线 ↔ 休眠唤醒）连续 72h、内核持续内存增长观察。

## 五、判定标准（72h 报告怎么读）

- `samples >= 4000`（≥ 66.7h，允许短时休眠缺口）且 `windowHours >= 72`
- `leakSuspect === false`（RSS 与句柄趋势均未持续上升）
- `crashIncidents === 0`（崩溃日志无增长）
- `coreUptimeRatio >= 99.5%`（内核运行态样本占比）
- 事件循环 P95 延迟峰值 < 150ms（不卡 UI）

达到以上标准后，才可以把“72h 长稳”标记为已验证。