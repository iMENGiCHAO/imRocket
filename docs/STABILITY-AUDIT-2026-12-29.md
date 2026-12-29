# 稳定性与能力审计跟进（2026-12-29）

> 对应版本：v2.0.1。本文只记录仓库内可复跑的实现、真机验证证据与明确的未完成边界，不把未验证项写成已通过。

## 一、P0 稳定性问题

| 项 | 状态 | 实现与实测证据 |
| --- | --- | --- |
| 智能选优过度活跃 | ✅ 已修复 | `native/shell/Engine.swift`：候选延迟需优于当前 22%（`<= cur * 0.78`）且连续两轮命中同一候选才切换；`autoMode` 仅热切 Selector 不重建配置；短名单 12 个；后台冷却 600s，待确认候选 60s 复测。真机 `native.log` 切换间隔由每 3–4 分钟拉长到约 10 分钟以上，并为候选等待确认日志。 |
| 守卫过度重启 / 重写系统代理 | ✅ 已修复 | `Engine.swift`：`/version` 失败需连续 3 次（进程消失 2 次）确认，重启退避 `min(1800, 120*2^streak)`，稳定运行 30 分钟清零；系统代理重写需连续 2 周期确认并指数退避。真机日志可见 `failStreak=1/3 ... -> observe`。 |
| 流量账本进程归因为空 | ✅ 已修复（含真机 E2E） | 新增 `src/worker/native-flow-sampler.ts`：原生壳常驻 worker 每秒轮询 `/connections` 结算账本，并用 `/usr/sbin/lsof` 按本地源端口补进程名；`streams.ts` 检测 `.sampler.lock` 与 worker 去重。真机产生一条 `host=speed.cloudflare.com, process=curl, nodeName=免费·US_374..., down=1500798` 的账本记录，`api.ipify.org` 记录进程为 `iMrocketN`。 |
| 空 rule 污染规则归因 + DNS 规则 | ✅ 已修复 | `src/main/rule-audit.ts`：空/缺失 `rule` 直接计未归因，不再按 host/port 猜测；`subscription.ts` 的 `DIRECT_SERVICE_RULES` 增加 `DST-PORT,53,DIRECT`，真机 `config.yaml` 已出现该行；旧账本空规则样本不再计入规则命中率。 |
| 免费池异常协议与真实测活 | ✅ 已修复 | `free-nodes.ts` 白名单过滤 `masque/wireguard/openvpn/zerotier` 并返回 `excludedCount`；无延迟上限时也强制测活、只保留 `delays>0` 节点；当前真机免费池 181 个节点构成为 http/vless/hysteria/hysteria2/ss/vmess/socks5，不含异常协议。 |

## 二、系统级信任与能力（P1）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| Developer ID 签名 + 公证 | ⚠️ 受账号条件阻塞 | 暂无付费 Apple 开发者证书，仍为 ad-hoc 签名；不伪造签名或绕过公证。 |
| Network Extension 原生数据面 | ⚠️ 受账号/entitlement 条件阻塞 | 仍采用管理员授权持久化助手 + mihomo TUN + pf 方案，保留已有 21 项 TUN 验收。 |
| TUN 级断网保护 | ✅ 已接线 | helperd 已具备 pf anchor `KILLSWITCH` 能力；本轮原生壳新增 `syncTunKillSwitch`：TUN 开启+断网保护开启时调用 `KILLSWITCH 1`，关闭 TUN/断开/退出时解除，并同步 `uiKillswitchActive` 徽标；Electron 主进程路径此前已接线。 |
| 72h 长稳 + 混沌矩阵 | 🚧 采样运行中，结论待时间积累 | 原生壳每 60 秒写 `soak-stats.json`；不把模拟样本当作 72h 实测；现有混沌覆盖见 `docs/SOAK-72H-STATUS.md`。 |
| 协议长尾 | ✅ 已补齐可支持部分 | SSH / Mieru 配置解析已有；本轮新增 `mieru://` 分享链接解析与回写（含 transport 与 port-range）；sing-box 白名单为 11 种已实现转换的协议；Juicity / Brook 当前随包内核无出站，保持明确提示并跳过。 |

## 三、差异化增强（P2）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 多内核并行 | 🚧 未实施 | 评估结论与工作量见 `docs/MULTI-KERNEL-FEASIBILITY.md`；当前保留双内核单活一键切换与协议能力检测，不在本轮未完成架构抽象时强行并联导致控制面覆盖。 |
| AI 智能体闭环 | ✅ 已增强 | MCP 19 工具 / 2 资源 / 5 提示词；`rule_attribution` 增加账本驱动的 `recommendations`（未归因域名/进程的候选规则，只读推荐不自动写入）；写操作保留审计日志与快照回滚。 |
| 端到端加密同步 | ✅ WebDAV + 本地加密备份 | WebDAV 强制 ≥6 位口令本机加密上传/下载；加密完整备份可导出到用户自选的 iCloud Drive / Git 工作目录等任意同步文件夹；CloudKit 仍需 Apple 账号，未做。 |
| 脚本生态与规则推荐 | 🟡 部分完成 | 规则体检的流量账本推荐已实现并在 InsightsView 展示；脚本引擎/模块/重写已有隔离与超时；第三方模块市场未建设。 |

## 四、文档与门禁

- README / FEATURE-MATRIX / USER-GUIDE 的 MCP 数量统一由 `tests/docs-consistency.test.cjs` 校验（19 工具 / 2 资源 / 5 提示词）。
- `tests/p0-stability.test.cjs` 覆盖 lsof 解析、在表连接补进程、空 rule 不误归因、免费池协议过滤、规则推荐、mieru URI、worker 采样与 TUN kill switch 接线。
- `tests/source-invariants.test.cjs` 全量通过（77 项），禁止裸 `catch {}` 静默吞异常与死导出。
