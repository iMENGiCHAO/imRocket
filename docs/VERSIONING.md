# 版本管理约定（iMrocket）

原则：**代码、操作规范、验收证据都进 Git；聊天记录不是版本库。**
同时：**每个面向用户的修复/改进批次都要形成一个可安装的小版本 Release，客户端通过自动巡检看到新版本提示，而不是长期停在同一版本反复手工覆盖安装。**

## 版本号规则（SemVer）
- **patch（2.0.x）**：bug 修复、稳定性/性能优化、文案与 UI 细节、交互收敛等不改变既有数据结构与设置的改进。
- **minor（2.x.0）**：新增用户可见能力或新的对外接口（例如新的更新巡检通道、新的内核支持）；向后兼容既有配置。
- **major（x.0.0）**：配置格式、内核管理或本地接口出现不兼容变更，需要迁移说明。
- 预发布使用 `x.y.z-beta.N`；客户端比较版本时预发布低于同号正式版。

## 当前版本与版本源
- 唯一版本源：`package.json` 的 `version`。
- 同步位置（由脚本一次更新，避免各处漂移）：`package-lock.json` 顶层版本、`native/shell/AppUI.swift` / `Engine.swift` 兜底版本、`resources/bin/imrocket-mcp.cjs`、`README.md` 徽章与三平台下载文件名、`docs/FEATURE-MATRIX.md`、`docs/USER-GUIDE.md`、`docs/ARCHITECTURE.md`、`docs/CROSS-PLATFORM.md`、本文件与 `.agents/skills/imrocket-iteration/SKILL.md`、`tests/hardening.test.cjs` 版本断言、发布工作流默认 tag。
- 升级命令：`npm run version:bump patch`（或 `minor` / `major` / 明确版本号 `2.0.4`）。

## 一次发版的标准动作
1. 记录基线：`git status`、`git log -3`，确认当前版本（`2.0.11`）。
2. 留退路：`git tag -a checkpoint-YYYYMMDD-<topic> -m "..."`，必要时切工作分支（`fix/2.0.11-*` / `feat/2.0.11-*`）。
3. 先测量再修改：性能/交互问题要有修改前后的真实数据。
4. 小步提交：一个提交只做一件事，写清原因与验证方式。
5. 真实验收：类型检查、构建、相关测试、实机安装与关键状态复查。
6. 升级版本并提交：`npm run version:bump patch` → 跑门禁 → `git commit` → `git tag vX.Y.Z && git push origin main --tags`。
7. 发布 Release：`gh release create vX.Y.Z --title "iMrocket vX.Y.Z" --notes-file <英文发布说明>`（标题与正文使用英文，保持 Releases 页面国际化）。
8. 自动构建：发布 Release 后 `.github/workflows/release-dmg.yml` 自动构建 universal DMG 并上传，同时生成并上传 `latest.json`；资产齐全后客户端下一次后台巡检（启动后约 25 秒，之后每 6 小时）会提示应用更新。
9. 内核更新：客户端后台调用 worker `core-check-update` 检查 mihomo / sing-box 上游最新版，发现新版在设置页与主窗口提示；用户点更新后才下载安装。

## 客户端更新提示行为
- 启动约 25 秒后静默检查一次应用版本与内核版本，之后每 6 小时一次；手动“检查更新/更新内核”仍保留。
- 应用有新版本：主窗口内容区顶部出现提示条、设置 tab 出现红点、Dock 角标显示 1；设置页显示“下载并安装”。
- 内核有新版本：主窗口提示条与设置页显示“发现新内核版本”，用户确认后更新；更新前先做轻量版本检查，已是最新不再下载安装包。
- 忽略提示只对当前“版本组合”生效；发布更新版本后提示会重新出现。

## 回滚
```bash
# 回到某个 checkpoint 查看或恢复
git checkout checkpoint-20261228-before-perf
# 在 main 上撤销某次提交（保留历史）
git revert <commit>
# 放弃未提交改动（谨慎）
git restore <file>
```
应用内更新失败时：原生壳保留 `rollback/previous.app` 与 `meta.json`，可回退旧版本；内核升级失败自动把指针写回旧内核并重启恢复。

## 规范也做版本管理
项目级操作规范放在 `.agents/skills/`，每个 Skill 写明触发条件、执行流程、约束、验收标准和实际案例。修改规范时先看 diff，再单独提交，效果变差可回滚。