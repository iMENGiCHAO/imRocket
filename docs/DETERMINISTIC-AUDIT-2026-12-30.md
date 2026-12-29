# 2026-12-30 — 确定性工程审计（pstack 方法落地）

## 方法与边界

本轮按 poteto（pstack）的“七层确定性工程”做全栈检查：先定数据形状与唯一 owner，再把约束做进门禁，最后才靠文档和提示词；执行时使用 `prove-it-works`（看真实产物）、`laziness-protocol`（单一真相源、先删后加）、`fix-root-causes`（修模式不修实例）、`explain-the-number`（先有尺子再谈优化）、`build-the-lever`（可复跑测试）、`encode-lessons-in-structure`。

审计前基线：`npm run typecheck` 通过、`npm run lint` 通过、`source-invariants` 77/0、`p0-stability` 11/0。

## 已落地修复

### 1. 订阅存储跨进程丢更新与损坏清空

**根因**：`subscriptions.json` 在 Studio、常驻 worker、节点编辑与自动更新之间都是“读整表 → 网络/校验 await → 整表覆盖写”。网络期间别的入口新增或修改订阅会被旧快照覆盖；`loadSubs()` 遇到坏文件直接返回 `[]`，下一次保存还会用空数组冲掉 `.bak` 恢复机会。

**修复**：
- `src/main/subscription.ts` 成为唯一写入口：`updateSubs(mutator)` 在 `subscriptions.lock` 内读最新值、修改、原子写 + 备份；`replaceSubs` 只保留给备份恢复。
- 所有网络更新路径（`refreshSubscriptionCore`、`updateSubscriptionsCore`、主进程 `autoUpdatePass`）先完成下载/解析，再在锁内只合并目标订阅；节点编辑、排序、筛选、复制、删除、免费池写入全部迁到 `updateSubs` / `updateSettings`。
- 删除旧的 `saveSubContent`、worker 整文件回滚 `withSubsRollback` 与 worker 内重复原子写工具；worker 配置预校验失败时改为 `restoreSubRecords` 按订阅 id 恢复，未触及的并发改动不受影响。
- 主文件损坏时优先从 `.bak` 恢复并保留 `.corrupt-*` 现场；拿到修复锁后先重读主文件，若其它进程已写入有效数据则不用旧备份覆盖。

**落地原则**：`fix-root-causes`、`laziness-protocol`、`foundational-thinking`、`separate-before-serializing-shared-state`、`make-operations-idempotent`、`migrate-callers-then-delete-legacy-apis`。

**验证**：新增 `tests/subscription-lock.test.cjs`（11 断言）实测：刷新期间并发新增订阅不丢；刷新失败保留旧节点内容并落盘错误状态；批量刷新保留并发改名；坏主文件从 `.bak` 自动修复；无备份损坏安全返回空。该用例在旧实现上会丢 s2 / 丢改名 / 冲掉备份。

### 2. 设置文件旧快照覆盖（142 处 saveSettings 调用统一兜底）

**根因**：`saveSettings(s)` 虽有跨进程锁，但锁只包住“整对象写回”，没有包住调用方的 load→改→save；旧对象会覆盖其它进程或异步流程新写入的顶层字段。

**修复**：`loadSettings()` 记录非枚举 WeakMap 基线；`saveSettings()` 在锁内读取最新设置，只把相对基线发生变化的顶层字段合并进最新值，删除字段也只删自己删的那个键。失败回滚/重置/恢复改用显式 `replaceSettings()`，避免回滚被合并逻辑当成“无变化”。

**验证**：`tests/p0-stability.test.cjs` 增补用例：旧快照改 `theme` 不覆盖并发写入的 `pinnedNode`；旧快照删除自定义字段保留并发字段；原生壳应用失败仍整份回滚。

### 3. 智能选优从“瞬时延迟”升级为“延迟 + 历史健康度”

**根因**：后台自动选优只看本轮测速延迟，一个偶尔 50ms、经常超时的抖动节点可以反复抢占出口 IP；重启后也没有历史记忆。

**修复**：
- `Support.swift` 新增纯逻辑 `SmartNodeScorer`：EWMA 延迟 + 失败快速拉低成功率 + 连续成功恢复 + 36 小时半衰期时间衰减 + 最多 4000 节点裁剪；纯 `Codable` 可持久化。
- `Engine.swift` 真实探测（当前节点守护、候选测速、手动测速）写入 `node-quality.json`（0600、60 秒节流、退出落盘）；候选短名单与后台自动选优用质量分排序。
- 手动“自动选最快”仍按实测延迟（用户明确要最快）；后台自动模式必须质量分优于当前 22% 且连续两轮确认才切换，保留原有防跳 IP 滞回。
- 历史成功率低的节点不是永久拉黑：成功样本会恢复评分，久未观测的旧记录逐渐回到中性权重。

**落地原则**：`model-the-domain`、`explain-the-number`、`encode-lessons-in-structure`、`prove-it-works`。

**验证**：`tests/native-shell-tests.swift` 增加 6 条 `SmartNodeScorer` 行为断言（稳定节点胜抖动快节点、未知节点保持原延迟、连续成功恢复、时间衰减、容量裁剪、JSON 往返）；`v150-native` 68/0，完整原生壳 `swiftc -typecheck` 通过。

## 明确没有假装实现的能力

- **站点级成功率选优**：mihomo 的 `/connections` 只暴露当前连接，不提供“某节点访问某站点失败次数”的负面样本；在没有引擎侧连接失败埋点前，不把节点级健康度包装成站点级成功率。当前交付的是可验证的节点级 EWMA 质量模型。
- **跨平台安装包**：本仓库仍是 macOS 原生壳 + Electron Studio；Windows/Linux/Android/HarmonyOS 版本需要独立壳与内核打包，本轮未用空壳目录冒充“已完成”。

## 复跑门禁

```bash
npm run typecheck
npm run lint
node tests/subscription-lock.test.cjs
node tests/p0-stability.test.cjs
node tests/v150-native.test.cjs
```

完整原生壳类型检查：

```bash
swiftc -typecheck -swift-version 5 -target x86_64-apple-macos13.0 \
  native/shell/{Support,AppUpdater,ControlServer,Engine,AppUI,HotkeyManager,RemoteLink,main}.swift
```