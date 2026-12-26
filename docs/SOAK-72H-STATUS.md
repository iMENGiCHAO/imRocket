# 72 小时长稳 · 混沌矩阵 · 当前实测状态

> 更新时间：2026-12-26（v2.0.1 基线）
> 原则：只写跑过的结果，不把“模拟通过”写成“72 小时真跑通过”。

## 一、已有能力与接线

| 项 | 状态 | 位置 |
| --- | --- | --- |
| 长稳采样器 | 每 60s 一条样本（RSS / JS 堆 / 句柄 / 事件循环 P95 延迟 / 内核运行态 / 崩溃日志增量），72h 环形窗口上限 4320 条，原子写 `userData/soak-stats.json`（0600） | `src/main/soak.ts`、`src/main/index.ts` `startSoakMonitor()` |
| 摘要脚本 | `scripts/soak-report.cjs`，支持 `--file`、`--out`、`--require-hours=72`（未达标退出码 2） | `package.json` `soak:report` |
| 崩溃/泄漏判定 | 相邻样本崩溃字节增长计一次崩溃；RSS/句柄趋势判定 `leakSuspect` | `summarizeSoak()` |
| 加速混沌 | 72 小时 = 4320 条样本模拟、超窗裁剪、脏数据恢复、5000 轮追加句柄不增长 | `tests/v042-chaos.test.cjs` |

## 二、本轮实跑结果（2026-12-26）

- `node tests/v042-chaos.test.cjs`：**PASS=10 FAIL=0**（B 段 72 小时长稳模拟全过）
- `node tests/v095-soak-report.test.cjs`：**PASS=8 FAIL=0**（报告脚本 + 样本不足 72h 退出码 2）
- 已有混沌/韧性单测（run-all 更早一轮）：`v042-chaos` 通过；`hardening` 21/0；`r2-stress-leak` 的 1500 次并发压测与 fd 断言通过，仅 RSS 断言受本机沙箱 `ps -o rss=` 恒返回 0 限制无法判定（非产品缺陷）。

## 三、真实 72 小时窗口：尚未满足（不造假）

- `~/Library/Application Support/iMrocket/soak-stats.json` 当前 `samples: []`，即还没有真实连续运行样本。
- 原因：长稳采样器在 **Electron 主进程**（`src/main/index.ts`）里接线，而当前安装并常驻运行的是 **原生 Swift 壳**（`/Applications/iMrocket.app/Contents/MacOS/iMrocketNative`），原生壳未接入采样器，所以只要只用原生壳，`soak-stats.json` 就不会增长。
- 结论：72h 真实覆盖目前只有“模拟 + 报告脚本”级别证据；要拿到真实 72h 结论需要补下面二选一。

## 四、补齐路径（建议下一步，P1）

**方案 1（推荐，改动小）：把采样器接到原生壳**
- 在 `native/shell/Engine.swift` 加一个 60s 定时器：读自身进程 RSS（`task_info` / `proc_pid_rusage`）、句柄数（可选）、`coreRunning` 状态，按 `soak.ts` 同款 schema 追加到 `userData/soak-stats.json`（与 Studio 共用同一文件，写入前先读盘合并并按时间戳去重，原子替换）。
- 完成后原生壳常驻即可自动累积 72h 数据，`npm run soak:report -- --require-hours=72` 出结论。
- 需同步补一条 Swift 离线单测（样本追加/窗口裁剪/损坏恢复）与静态约束。

**方案 2：用 Electron 版挂机 72h**
- 仅在测试机跑 Studio 并保持运行 72h，结束后用 `scripts/soak-report.cjs` 出报告；不影响原生壳功能，但用户日常安装形态不产生样本。

**混沌矩阵现状**（已覆盖）：内核异常退出自动拉起、配置校验失败回滚、快照回滚、崩溃日志、单实例重复启动、控制串口 RST、代理开关与 TUN 失败恢复；对应测试为 `v042-chaos`、`v042-net-events`、`hardening`、`v174-selftest-fixes`、`flow-ledger` 回滚用例。未覆盖：真实网络切换（Wi-Fi ↔ 有线 ↔ 休眠唤醒）连续 72h、内核持续内存增长观察。

## 五、判定标准（72h 报告怎么读）

- `samples >= 4000`（≥ 66.7h，允许短时休眠缺口）且 `windowHours >= 72`
- `leakSuspect === false`（RSS 与句柄趋势均未持续上升）
- `crashIncidents === 0`（崩溃日志无增长）
- `coreUptimeRatio >= 99.5%`（内核运行态样本占比）
- 事件循环 P95 延迟峰值 < 150ms（不卡 UI）

达到以上标准后，才可以把“72h 长稳”标记为已验证。