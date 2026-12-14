# GIDD 术语

文档、命令提示和任务对话采用下列用词。命令、字段和文件名保留原文。

## 任务与合同

**任务编号**：GIDD 在本仓库分配的本地编号。运行 `gidd task.new` 后，即使任务合同仍为空白，返回的编号也已正式可用。

**Issue 编号、PR 编号**：GitHub 仓库中的编号。交流时写明对象，例如“任务 015 关联 Issue #42，通过 PR #57 交付”。

**任务目录**：保存任务合同、本地需求文件和任务笔记的目录。普通任务的目录是 `<目标仓库>.gidd/tasks/<任务编号>/`。

**合同模板**：编写任务合同时可采用的底稿。`gidd task.new.helper` 给出内置模板目录，也列出可供参考的近期任务合同。

四份 `local-issue.*` 模板在本地维护需求。`github-issue.publish.toml` 只新建 GitHub Issue。其余三种 GitHub 交付模式各有两份开发模板，文件名中的 `publish` 和 `pull` 指明需求的同步方向。

- `publish` 从本地 `issue.md` 新建或更新 GitHub Issue。新建时省略编号。
- `pull` 从已有 GitHub Issue 拉取需求到 `issue.md`。必须填写 `github.issue.number`。

例如，`github-issue.publish.pr-merge.toml` 和 `github-issue.pull.pr-merge.toml` 都使用 `github-issue.pr-merge` 交付模式。两者都要推送工作分支。

**任务合同**：本次任务目录中的 `contract.toml`。它约定任务目标分支、交付方式、步骤和授权。从近期任务借用合同内容时，应与用户核对哪些约定适用于本次任务。

**交付模式**：模式名中，点号前表示如何管理需求，点号后表示如何交付代码。

**`local-issue`**：需求和验收项保存在本地 `issue.md`，无需关联 GitHub Issue。是否推送代码取决于合同中的 `push` 步骤。

`local-issue.commit` 在主工作区的任务目标分支提交，不推送。以后推送同一分支时，可能一并推送这些提交。

`local-issue.commit-push` 在主工作区的任务目标分支提交后推送，使用 Git 原生凭据。默认推送到远端同名分支，可用 `git.push_branch` 指定接收分支。

`local-issue.merge` 在专用工作区开发，使用 `gidd <任务编号>.merge` 将工作分支合入本地任务目标分支，不推送。默认工作分支为 `gidd-task-<任务编号>`，可用 `git.work_branch` 指定。默认使用普通合并，`git.merge_method = "squash"` 选择压缩合并。清理前须交付工作分支的最新提交。

`local-issue.merge-push` 按 `local-issue.merge` 的方式在本地合并，再运行 `gidd <任务编号>.push` 推送任务目标分支。默认推送到远端同名分支，可用 `git.push_branch` 指定接收分支。清理前检查远端接收分支是否包含本次合并结果。

**`github-issue`**：需求关联 GitHub Issue。

`github-issue.publish` 从本地需求文件新建 GitHub Issue。发布后可归档任务，保留开放的 Issue。该模式不占用开发工作区，也不推送代码。

`github-issue.commit-push` 在主工作区的任务目标分支提交后推送。

`github-issue.merge-push` 在专用工作区开发，在本地合入任务目标分支后推送任务目标分支。

`github-issue.pr-merge` 在专用工作区开发，推送工作分支，通过 PR 合并。

**本地需求文件**：任务目录中的 `issue.md`，用于填写需求和验收项。尚未关联 GitHub Issue 时也可编写。

**关联 Issue**：已与本地任务绑定的 GitHub Issue。开发任务可用 `gidd <任务编号>.issue.check` 比对本地需求文件和关联 Issue。

## 工作区与分支

**主工作区**：目标仓库原有的工作区。

**专用工作区**：为任务准备的独立 Git 工作树。使用专用工作区时，在这里修改项目代码，在任务目录中维护需求和合同。

**任务目标分支**：任务合同中 `target.branch` 指定的本地分支。填写登记时主工作区检出的分支，后续交付沿用登记值。谈及该字段时推荐使用全称“任务目标分支”。描述 GitHub PR 要合入的分支时，使用“PR 目标分支”。

**工作分支**：在专用工作区开发时使用的本地分支。

## 授权与验收

**步骤授权**：`authorization` 约定执行者如何取得该步的授权。`ask` 要求执行者在执行前暂停，取得用户对本次执行的确认。`auto` 允许执行者在前置条件满足后按约定执行。

**执行前检查**：`before` 指定执行者在该步开始前须完成的检查。例如，提交前先向用户展示暂存差异。若提交步骤的授权为 `ask`，展示后还须等待用户确认。

**命令确认值**：命令要求核对具体内容时给出的值。例如，核对清理提示后，执行提示中带 `--confirm` 的完整命令。

**需求确认**：在 `issue_confirm` 步骤，请用户确认本地需求文件中的需求和验收项。

**开发者自验**：在 `internal_acceptance` 步骤，由开发者按已确认的验收项逐项检查实现。

## 接替与清理

**待接替任务**：已取得编号、等待接替旧任务的任务。例如，`016-replaces-015-pending/` 表示 016 等待接替 015。完成交接并清理 015 后，其他会话才可领取 016。

**清理**：运行 `gidd <任务编号>.cleanup`，按任务情况处理任务记录和工作区。

**归档**：将任务目录移入 `archive/`。描述清理结果时，只有实际移入该目录才称为“已归档”。

**放弃**：运行 `gidd <任务编号>.discard` 撤销待接替任务。上例中，放弃接替用 `gidd 016.discard`，清理旧任务用 `gidd 015.cleanup`。
