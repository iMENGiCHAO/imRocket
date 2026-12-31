# 版本管理约定（iMrocket）

原则：**代码、操作规范、验收证据都进 Git；聊天记录不是版本库。**

## 当前稳定版冻结（2026-12-31 起）

- 当前唯一稳定基线为 **v2.0.12**，代码基线提交 `cb5bab2`（随后仅允许文档/发布整理提交）。
- **冻结规则**：未经用户明确书面指令，不再执行 `npm run version:bump`，不升级版本号，不新建其他版本标签，不擅自把 `main` 切到新版本；任何修改先基于当前 `v2.0.12` 稳定版验证，不能把过期旧文档里的“自动升级小版本”规则重新引入。
- 用户明确要求升级版本时，才按下列 SemVer 流程执行；否则版本号与发布标签保持不变，旧版本文档/包不再回流。
- 本文后续小节是用户批准升级时才启用的流程，不代表当前默认动作。

## 版本号规则（仅在用户批准升级时）
- **patch（2.0.x）**：最小修复、稳定性/性能优化、文案与 UI 细节。
- **minor（2.x.0）**：新增用户可见能力或新的对外接口；向后兼容既有配置。
- **major（x.0.0）**：配置格式、内核管理或本地接口不兼容变更，需要迁移说明。

## 当前版本与版本源
- 唯一版本源：`package.json` 的 `version`（当前 `2.0.12`，冻结）。
- 同步位置：`package-lock.json` 顶层版本、`native/shell/AppUI.swift` / `Engine.swift` 兜底版本、`resources/bin/imrocket-mcp.cjs`、README、`docs/FEATURE-MATRIX.md`、`docs/USER-GUIDE.md`、`docs/ARCHITECTURE.md`、`docs/CROSS-PLATFORM.md`、本文件、`.agents/skills/imrocket-iteration/SKILL.md`、`tests/hardening.test.cjs`、发布工作流默认 tag。
- `scripts/bump-version.mjs` 保留为历史工具，冻结期间禁止执行。

## 一次发版的标准动作（仅用户批准后）
1. 记录基线：`git status`、`git log -3`，确认当前版本与用户批准的新版本号。
2. 留退路：打 checkpoint tag 或切工作分支。
3. 先测量再修改：性能/交互问题要有前后真实数据。
4. 小步提交：一个提交只做一件事，写清原因与验证方式。
5. 真实验收：类型检查、构建、相关测试、实机安装与关键状态复查。
6. 升级版本并提交：`npm run version:bump patch` → 跑门禁 → `git commit` → `git tag vX.Y.Z && git push origin main --tags`。
7. 发布 Release：`gh release create vX.Y.Z --title "iMrocket vX.Y.Z" --notes-file <英文发布说明>`。
8. 自动构建：发布 Release 后 `.github/workflows/release-dmg.yml` 构建 universal DMG 并生成 `latest.json`。
9. 内核更新：客户端后台检查 mihomo / sing-box 上游版本，由用户确认后更新。

## 客户端更新提示行为
- 启动约 25 秒后检查一次应用版本与内核版本，之后每 6 小时一次。
- 当前冻结期没有新版本，客户端不会提示应用更新；内核独立更新提示仍按原逻辑保留。

## 回滚
```bash
git revert <commit>
git restore <file>
```
应用内更新失败时：原生壳保留 `rollback/previous.app` 与 `meta.json`，可回退旧版本；内核升级失败自动把指针写回旧内核并重启恢复。

## 规范也做版本管理
项目级操作规范放在 `.agents/skills/`，每个 Skill 写明触发条件、执行流程、约束、验收标准和实际案例。修改规范时先看 diff，再单独提交，效果变差可回滚。
