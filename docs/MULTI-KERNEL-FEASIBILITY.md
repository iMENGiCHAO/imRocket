# 多内核并行：可行性评估与落地建议

> 状态：评估完成，未实施（P2）。
> 评估对象：iMrocket v2.0.1 现有双内核（mihomo / sing-box）单活切换架构。

## 一、现状（已实现的部分）

| 能力 | 现状 | 代码位置 |
| --- | --- | --- |
| 双内核支持 | mihomo（默认，YAML）与 sing-box（JSON）二选一，单实例单活 | `src/main/kernel.ts`、`src/main/config-build.ts` |
| 内核运行参数 | mihomo：`-d <home> -f <config>`；sing-box：`-D <home> -c <config.json> run` | `kernelRunArgs()` |
| 配置预校验 | mihomo `-t` / sing-box `check`，校验不过不落盘 | `writeConfigValidated()` |
| 独立升级 | 内核与 App 解耦，分别从 MetaCubeX/mihomo、SagerNet/sing-box 的 GitHub Release 下载并校验 SHA-256 | `src/main/core-updater.ts` |
| 控制面 | 两内核均通过 Clash API（mihomo `external-controller`，sing-box `experimental.clash_api`）走同一端口 | `config-build.ts` |
| 切换体验 | 设置里切换 kernel → 重新生成配置 → 校验 → 重启内核 | 设置页 |

结论：单活双内核已经稳定，用户能按订阅/协议类型手动选内核，但同一时刻只有一个内核在同一条入站端口上接管流量。

## 二、真正的“并行”长什么样

目标：同一台机器上两个内核同时运行，按流量类型/应用/域名自动分流到不同内核，用户无感。

### 方案 A：前端路由 + 双后端（推荐路径，工程上可行）

```
App / 系统流量
   │  TUN 或 mixed-port（由 mihomo 作为唯一入口）
   ▼
mihomo（入口 + 规则引擎 + 控制面）
   │  rules 命中 → 普通节点直出
   │  rules 命中「需 sing-box 的协议/能力」→ 转给 sing-box 的 socks5 出站
   ▼
sing-box（本地 127.0.0.1:20080 socks5 入站，独立 home 与配置）
   │
   ▼
远端节点
```

- 两个内核各用自己的 data home（`mihomo home` 与 `sing-box home`）、各自的配置文件与二进制。
- mihomo 里自动生成一条 `proxy` 出站指向 `127.0.0.1:20080`，规则用 `PROCESS-NAME` / `DOMAIN-SUFFIX` / `NETWORK` 等分流到该出站。
- 控制面：UI 需要同时读两个 Clash API（两个 controller 端口，如 9090 / 9091），把两边的 proxy 列表、延迟、流量合并展示。
- 需要处理：sing-box 节点列表与 mihomo 订阅是两套数据源，节点名冲突、规则集两套解析、latency 测速要分别调两个 controller、流量统计要相加（含 mihomo → sing-box 的二次转发，避免重复计费）。

### 方案 B：双入口各自监听（不推荐）

- 两个内核各自开 mixed-port（如 7890 / 7891），由用户或外部 PAC/SwitchyOmega 选端口。
- 只能算“同时运行”，不是“自动并行”；两套 TUN 无法同时接管系统流量（路由冲突），对非技术用户不可用。

### 方案 C：sing-box 作为前端（不推荐先行）

- sing-box 的 urltest/selector 与 Clash API 兼容层能管理 mihomo 出站（socks5/http），但规则表达式、规则集、策略组语义与 mihomo 差异大，现有「规则体检 2.0」「规则快照/回滚」「应用级规则」全部基于 mihomo 的规则模型与 Clash API。
- 迁移等于重做规则引擎与体检，与“在 2.0.1 基线上继续增强”的约束冲突，收益不足以抵消成本。

## 三、工作量与风险评估（方案 A）

| 项 | 估算 | 风险 |
| --- | --- | --- |
| 双内核进程管理（两份 home/端口/日志/健康检查/回收） | 3–4 人日 | 中：退出顺序与孤儿进程 |
| 配置生成：mihomo 侧注入 socks 出站 + 分流规则 | 2–3 人日 | 中：需处理端口占用、鉴权（sing-box 入站加 user/pass） |
| 控制面多实例（代理列表/延迟/流量合并） | 3–5 人日 | 高：现有 `control-server`、`engine`、`flow-ledger` 全部假设单 controller |
| 流量账本去重（避免二次转发重复计费） | 1–2 人日 | 中：依据连接 chains/进程判断 |
| TUN / 授权助手 / 防火墙 | 2–3 人日 | 高：需真机验证 |
| 回归测试与 E2E | 3–5 人日 | 中 |

合计约 14–22 人日，是本项目里除 TUN 之外改动面最大的一块，直接触碰 `config-build.ts`、`kernel.ts`、`control-server.ts`、`flow-ledger.ts`、`audit-log.ts` 与全部规则体检逻辑。

## 四、结论与建议

1. **短期不做多内核并行**：当前双内核单活已覆盖“协议兼容”需求，且更省内存、更少端口占用、控制面单一、规则体检结果可解释。
2. **先做的替代增强**（低成本、收益明确，已部分具备）：
   - 设置里加“协议能力检测”：订阅解析时标记哪些节点只能在 sing-box 下工作，一键切换内核并保留原有规则/场景设置；
   - 切换内核前后自动做一次配置预校验与回滚（已有 `writeConfigValidated` + `reloadAfterWorkerChange`）。
3. **若要做并行，按方案 A 立项**，并先补一个前置条件：把控制面抽象成 `KernelInstance` 接口（mihomo / sing-box 各实现一份），再谈同一时刻双实例。当前代码是单实例全局状态，直接并行会导致代理列表、测速、规则体检互相覆盖，不可取。