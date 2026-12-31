# 72 小时长稳 · 混沌矩阵 · 当前状态

> 更新时间：2026-12-31（v2.0.12 稳定版冻结基线）
> 原则：只写真实跑过的结果，不把“模拟通过”写成“72 小时真跑通过”。

## 一、当前能力与接线

| 项 | 状态 | 位置 |
| --- | --- | --- |
| 长稳采样器（原生壳） | ✅ 已接入 | `native/shell/Support.swift` `SoakStore`、`native/shell/Engine.swift` `soakTick()`；每 60s 一条样本，写 `~/Library/Application Support/iMrocket/soak-stats.json`，72h / 4320 条窗口，原子写 0600，损坏自动恢复 |
| 长稳采样器（Studio） | ✅ 已接入 | `src/main/soak.ts`、`src/main/index.ts` `startSoakMonitor()`；与原生壳共用同一 schema |
| 摘要脚本 | ✅ 可用 | `npm run soak:report -- --require-hours=72`；未满 72h 退出码 2 |

## 二、当前结论（不造假）

- 采样器已接入原生常驻壳，但本次稳定版验收只做了 10 秒空闲采样与 TUN 开关回归，**尚未跑满连续 72 小时**，不能宣称 72h 通过。
- 短时资源实测见 [PERFORMANCE.md](PERFORMANCE.md)：空闲 10 秒原生壳约 2.6% 单核、RSS 约 118 MB，内核约 1.0% 单核、RSS 约 96 MB。
- 混沌/回归套件保持通过：`node tests/v042-chaos.test.cjs`、`node tests/v095-soak-report.test.cjs` 等；本次稳定版回归另见 [TUN-ACCEPTANCE.md](TUN-ACCEPTANCE.md)。

## 三、后续

- 保持 `/Applications/iMrocket.app` 常驻运行；满 72h 后运行 `npm run soak:report -- --require-hours=72`，把真实摘要写入本文件并更新 [FEATURE-MATRIX.md](FEATURE-MATRIX.md)。
- 若出现 `leakSuspect` 或崩溃日志增长，按样本首尾趋势定位；未获得真实 72h 报告前保持本状态为“待积累”。
