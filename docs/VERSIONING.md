# 版本管理约定（iMrocket）

原则：**代码、操作规范、验收证据都进 Git；聊天记录不是版本库。**

## 分支与标签
- `main`：始终可构建、可安装；只接受通过验收的合并。
- `fix/2.0.1-*` / `feat/2.0.1-*`：短期工作分支，完成后合回 `main`。
- `checkpoint-YYYYMMDD-*`：高风险改动前的已知可用快照，随时可回滚。

## 一次改动的标准动作
1. 记录基线：`git status`、`git log -3`，确认版本基线（当前 `2.0.1`）。
2. 留退路：`git tag -a checkpoint-YYYYMMDD-<topic> -m "..."`，再切工作分支。
3. 先测量再修改：性能/交互问题要有修改前后的真实数据。
4. 小步提交：一个提交只做一件事，写清原因与验证方式。
5. 真实验收：类型检查、构建、测试、实机安装与关键状态复查。
6. 合回并推送：验收通过后合并到 `main`，记录远端 SHA。

## 回滚
```bash
# 回到某个 checkpoint 查看或恢复
git checkout checkpoint-20261228-before-perf
# 在 main 上撤销某次提交（保留历史）
git revert <commit>
# 放弃未提交改动（谨慎）
git restore <file>
```

## 规范也做版本管理
项目级操作规范放在 `.agents/skills/`，每个 Skill 写明触发条件、执行流程、约束、验收标准和实际案例。修改规范时先看 diff，再单独提交，效果变差可回滚。
