---
name: imrocket-agent-factory
description: iMrocket 的自治迭代工作流。非平凡修复、性能优化、跨平台对齐、发布验收和同类错误治理时使用；把目标变成可验证的退出条件，复现先行、根因修复、真实产物验收、重复错误固化。
---

# iMrocket 自治迭代工作流

方法参考 cursor/plugins 的 pstack（https://github.com/cursor/plugins/tree/main/pstack；poteto-mode、tdd、correct、reflect、create-verification-skill），按 iMrocket 的 Mac 主版本与多平台约束落地。

## 非协商项

1. **先写退出条件**：开始前用一句话写清“什么可验证结果算完成”，例如全量测试 FAIL=0、TUN 开启后 `generate_204=204`、已安装应用版本与仓库一致。不要用“已经改完”当退出条件。
2. **先复现再修**：bug 必须先在真实界面或最小可执行路径复现；没有复现证据就不猜着改。用户报告的故障优先于顺手重构。
3. **一次一个可验证单元**：先做最小改动，跑对应检查，再进入下一项；不要把多项修改堆到最后一起测。没有推动退出条件的改动直接丢弃。
4. **修根因**：沿调用链定位第一个出错的位置；超时、重试、吞错只是线索。允许临时假设，但只有运行时证据支持的改动才能留下。
5. **验收真实产物**：编译通过不算验收。要跑真实命令、读取安装包/控制接口/内核输出，确认副作用。能脚本化的检查写进 `scripts/` 或 `tests/`，不要只靠一次手工观察。
6. **第二次重复才固化规则**：同类问题第二次出现，优先用架构、类型、测试或脚本门禁挡住；文档只写需要判断的规则。不要为一次性细节堆说明。
7. **公开仓库不对比**：README、Release notes、提交说明只写自有能力与实测结果，不出现同类产品对比口号。

## 标准循环

1. **计划**：记录当前基线（`git log -3`、版本、相关测试现状）、退出条件和验证命令。
2. **复现**：在受影响平台复现，保存原始输出。
3. **修复**：选最小根因修复；跨函数边界先想清数据形状和调用方。
4. **验证**：跑窄检查 → 跑相关测试 → 跑全量门禁；涉及 Mac 实机再跑 `scripts/verify-live-mac.sh`。
5. **沉淀**：只有重复出现的错误才新增检查或规则；规则变更与代码一起提交。

## 已固化的高频门禁（同类问题第二次出现后写进测试，不再靠口头提醒）

- **断网保护必须成对覆盖**：系统代理与 TUN 两条路径都要有“空节点拦截、死出口回退、失败回滚”；TUN 改动跑 `tests/tun-pipeline.test.cjs` + `tests/stable-audit.test.cjs`，不能只修 Electron 侧。
- **助手/外部进程身份校验**：原生特权助手绑定 `protocol + bin + home`，切换内核、更新内核或应用迁移后失配先重装/重启，不把新配置热载给旧内核。
- **订阅删减先草稿校验**：worker 删除/刷新订阅时先在草稿 settings 上剪掉悬空节点引用（pinnedNode/folders/groups/proxyChains），内核预校验通过后再落盘，失败回滚订阅不误删设置。
- **代理归属识别**：跳过本应用代理必须同时校验回环主机 + 端口；远端主机同端口也是外来冲突（`tests/sysproxy-state.test.cjs`）。
- **退出只清本机回环，不还原死端口**：`sysproxy-snapshot.json` 里任何 `127.0.0.1` / `localhost` / `::1` 历史快照（如其他工具遗留的 `10808`）在退出/崩溃/强杀守护脚本中一律关闭并清空地址端口，只精确还原非回环远端代理；原生与 Electron 双侧同时覆盖，回归见 `tests/sysproxy-state.test.cjs`、`tests/native-shell-tests.swift` 的 legacy 10808 用例。
- **外部测速端点必须真实网络复现并兜底**：Cloudflare `speed.cloudflare.com` 在部分出口会返回 403 人机校验（`Just a moment...`），不能只凭本地 mock 判定可用；测速引擎需在主端点被拦截/失败时自动切备用线路（CacheFly 静态文件下载 + httpbin 上传，最长 12 秒窗口），结果标记 `fallback: true`，控制路由与原生首页能显示「备用线路」；自定义 `baseUrl` / `IMROCKET_SPEEDTEST_BASE` 默认不访问外部备用，保护私有部署与隔离验收。回归覆盖 `tests/native-speedtest.test.cjs`（本地 mock 主端点 403 的延迟/下载两条切换路径 + worker 直连/代理/环境覆盖）与 `tests/v120-workstation.test.cjs`（原路径）。
- **纯逻辑先抽模块再测**：如 `src/main/node-shortlist.ts` 这类选优/筛选逻辑抽成无副作用模块，用 `tests/node-shortlist.test.cjs` 直接跑真实模块，不靠读源码字符串验收。

## 常用验证命令

- 类型检查：`npm run typecheck`
- 全量测试门禁：`bash tests/run-all.sh`
- 生产构建：`npm run build`
- Mac 实机只读验收：`bash scripts/verify-live-mac.sh`
- 原生壳改动：按 `.agents/skills/imrocket-iteration/SKILL.md` 重编、签名、覆盖安装后再实机验证。

## 任务分支

- **Bug**：复现两次 → 二分根因 → 失败测试或最小复现脚本先落盘 → 修复 → 原路径复验。
- **性能**：先量基线、写清指标与噪声范围；改完同法复测，不用“感觉更快”收尾。
- **功能**：先定数据形状与边界，再最小实现；至少补一条行为断言。
- **发布**：全量门禁绿、构建产物可安装、`scripts/verify-live-mac.sh` 通过、Release 资产与 `latest.json` 可访问后才算完成。
- **会话续作**：先读 `git status`、最近提交、未完成事项和已有证据，禁止凭记忆假定旧结论仍成立。

## 交付格式

- 先给结果，再给证据：命令输出、版本/哈希、接口返回或文件路径。
- 明确列出仍未验证或已放弃的部分，不把“未复现”写成“已修复”。
