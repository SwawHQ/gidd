# 任务管理与本地数据

[English](data.md) · [安装与维护](install.zh-CN.md) · [命令与参数](gidd.help.zh-CN.md)

## 任务与合同

运行 `gidd task.new` 获取本地任务编号和任务目录。以下示例用 `001` 作为任务编号。即使任务关联了 GitHub Issue #7，仍用 `gidd 001` 查询。目标仓库和关联工作树共用 `<目标仓库>.gidd/`。例如，`D:/repos/demo` 的任务 001 保存在 `D:/repos/demo.gidd/tasks/001/`。

1. 运行 `gidd task.new.helper` 查看近期合同和[内置模板](contract/)。把选定的模板复制到任务目录的 `contract.toml`，核对仓库、分支、Issue 编号和授权。登记前确定这些约定。
2. 运行 `gidd 001.steps`。若返回 `configure_contract`，按提示修正合同后重试。此命令只读本地信息。接手任务时，结合 `gidd 001.note`、对话和 Git 现场核对进度。
3. 按合同顺序执行。每步先完成 `before` 检查。`ask` 要求用户授权本次操作，`auto` 允许在约定范围内执行。出错时另查该步的 `error_authorization`。命令返回的 `--confirm` 值不能代替用户授权。

## 需求与 Issue 同步

在 `issue.md` 中用一级标题写需求标题，正文写需求和验收条件。按需求来源选择模板。

| 模板 | 操作 |
| --- | --- |
| `local-issue.*` | 在本地维护需求。是否推送代码由合同的 `push` 步骤决定。 |
| `github-issue.publish.toml` | 仅新建 Issue。省略编号，确认内容后运行 `gidd 001.issue.push`。发布成功后重跑只返回原结果。清理后 Issue 仍开放。 |
| `github-issue.publish.<交付方式>.toml` | 发布本地需求后开发。新建时省略编号。更新已有 Issue 时，在 `[github]` 下填 `issue.number`。 |
| `github-issue.pull.*` | 填写已有编号。即使副本相同，也要先运行 `gidd 001.issue.pull`，再确认需求。此流程不提供 `.issue.push`。 |

开发任务的本地副本不会自动同步。用 `gidd 001.issue.check` 比较两端。按合同运行 `gidd 001.issue.check --sync` 可同步无冲突的远端修改或更新同步基准。拉取合同仍需先执行首次拉取。覆盖前保存需要的修改。需求变化后重新核对验收条件。

不同仓库的同号 Issue 可以同时登记。用 `gidd task --issue 7` 查看匹配任务，按已登记任务的 `issue_url` 核对推送仓库。同一仓库的 SSH 和 HTTPS 地址指向同一条 Issue。

## 账号与凭据

- 在 `[github]` 下用 `account` 指定登录名。省略时使用该主机的 gh 默认账号，环境令牌可能优先。登记后若账号不符，核对当前终端的令牌和 gh 登录状态。
- `gidd 001.doctor` 核对任务账号和仓库访问权限。加 `--offline` 跳过联网检查。缺少凭据时，运行 `gidd 001.gh.auth` 按提示登录。登录可能改变 gh 的活动账号。
- Git 默认使用自身凭据。GitHub 任务可在 `[git]` 下设 `credential_provider = "gh"`，让本任务的 HTTPS 操作使用任务账号。SSH 仍用 Git 配置。使用企业令牌时，将 `GH_HOST` 设为签发令牌的主机名。

## 分支与交付

`target.branch` 是登记时主工作区检出的任务目标分支。若使用专用工作树，在 `gidd 001.workspace.prepare` 返回的路径开发。若两个任务都要用 `gidd-issue-7`，为其中一个指定不同的 `git.work_branch`。

GitHub 开发任务可在 `[git]` 中分别指定拉取和推送地址。本地推送任务只需推送地址。若省略某个地址，GIDD 先查 `for.swaw.gidd`，再查目标分支和仓库的 Git 配置。合同不会改写 Git 远端配置。地址中不要包含凭据。

```toml
[git]
fetch_url = "https://github.com/upstream/project.git"
fetch_branch = "main"
push_url = "git@github.com:team/project.git"
```

此例从 `upstream/project` 的 `main` 准备工作区，在 `team/project` 处理 Issue、推送和 PR。

**推送前核对提交范围。** `push_from = "target"` 推送整个任务目标分支。即使另设 `git.push_branch` 或 `.steps` 未提示共享分支，也可能带上其他任务的提交。PR 流程推送工作分支。

按 `close_issue` 的授权选择关闭原因。需求已满足时用 `gidd 001.close-issue`，默认原因是 `completed`。决定不做时用 `gidd 001.close-issue --reason not_planned`。两者都需通过交付核验。不能仅凭没有新提交来判断关闭原因。重复 Issue 请在 GitHub 上标记。

## 中断恢复

| 情况 | 操作 |
| --- | --- |
| `contract_hash_mismatch` | 用同目录 `state.json` 中 `registered_contract_text` 的原文恢复 `contract.toml`。编辑合同不会改变已登记的约定。 |
| `issue_creation_unconfirmed` | 先在 GitHub 核实原请求，避免重复创建。找到后在原合同补填 `github.issue.number`。仅发布任务重试 `gidd 001.issue.push`，开发任务运行 `gidd 001.workspace.prepare`。 |
| 工作区准备中断 | 排除错误后重试 `gidd 001.workspace.prepare`。若需撤销，先核对任务状态。已有准备记录时，清理可撤销未完成的准备并保留任务。尚未开始准备时，清理可能删除任务目录。 |
| `delivery_push_unconfirmed` | 核对远端活动或推送日志。仅在确认本任务已推送该提交后，运行 `gidd 001.push --confirm <完整提交号>`。后续提交仍需另行推送。 |
| `cleanup_pending` | 运行 `gidd task` 查看重试命令。解除文件占用、修复权限或移出提示的额外文件后，再次清理。 |
| `task_archive_conflict` | 核对并将 `directory` 移到 `tasks/` 之外。保留 `staged_directory` 原位，重试清理。 |

## 接替与清理

已登记 GitHub Issue 的任务还有剩余需求时，经用户同意可运行 `gidd task.new --replace 001`。把剩余需求和验收项写入返回的 `issue_path`。假设新编号为 `002`，清理 001 成功后再运行 `gidd 002.steps`。若放弃接替，运行 `gidd 002.discard`。本地任务直接用 `gidd task.new` 新建。

运行 `gidd 001.cleanup` 前保存要保留的 `issue.md`。若要求确认，核对文件和差异后执行 `next` 返回的完整命令。内容有变时，重新核对并使用新的确认值。交付后归档保留合同和已有笔记，清除本地需求副本。新建任务时，GIDD 会尝试清除超过 100 天的归档。

对于专用工作树，GIDD 在清理时核验交付结果，删除本地工作分支，释放目录供复用。PR 任务还会删除远端 PR 源分支（`git.push_branch` 或同名工作分支）。若需移除已释放的目录，用 `gidd worktree` 核对路径，再运行 `gidd worktree.remove <路径>`。删除整个数据目录前，先读其中的 [README.md](worktree-directory.md)。
