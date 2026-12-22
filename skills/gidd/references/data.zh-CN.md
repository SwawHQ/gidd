# 任务管理与本地数据

[English](data.md) · [安装与维护](install.zh-CN.md) · [命令与参数](gidd.help.zh-CN.md)

## 任务与任务流

任务流模板规定可复用的步骤及其顺序。每项任务的任务流保存在任务目录的 `flow.toml` 中，指定本次任务的交付目标、工作区和各步骤的授权方式。

运行 `gidd task.new` 获取本地任务编号和任务目录。以下示例用 `001` 作为任务编号。即使任务关联了 GitHub Issue #7，仍用 `gidd 001` 查询。目标仓库和关联工作树共用 `<目标仓库>.gidd/`。例如，`D:/repos/demo` 的任务 001 保存在 `D:/repos/demo.gidd/tasks/001/`。

1. 运行 `gidd task.flow.helper` 选择[内置任务流模板](flow/)。再运行 `gidd task.flow.recent <模板名>`，参考最近 3 份同类任务流的授权和检查约定。例如，`gidd task.flow.recent github-issue.pull.pr-create`。与用户确认本次任务的各步授权，按所选模板填写 `flow_path` 指向的任务流。登记前核对仓库、分支和适用的 Issue 编号。
2. 运行 `gidd 001.steps`。若返回 `configure_flow`，按提示修正任务流后重试。此命令只读本地信息。若实际检出的分支与登记分支不一致，先核对 `expected_branch` 和 `actual_branch`。接手任务时，结合 `gidd 001.note`、对话和 Git 现场核对进度。
3. 按任务流中的步骤顺序执行。每步先完成 `before` 检查。`ask` 要求用户授权本次操作，`auto` 允许在约定范围内执行。出错时另查该步的 `error_authorization`。命令返回的 `--confirm` 值不能代替用户授权。

运行 `gidd task.flow.recent` 可跨模板查看最近 3 份任务流。每条结果的 `template` 可用于筛选。`total` 统计符合查询条件的有效任务流，排除已设为 `exclude` 的任务。本地任务流按文件修改时间排序，归档任务流按归档时间排序。若 `flow.toml` 或 `state.json` 是符号链接或目录联接，GIDD 会跳过该任务，在 `reference_warnings` 中列出任务编号、路径和原因。

## 需求与 Issue 同步

在 `issue.md` 中用一级标题写需求标题，正文写需求和验收条件。按需求来源选择模板。

| 模板 | 操作 |
| --- | --- |
| `local-issue.*` | 在本地维护需求。是否推送代码由任务流的 `push` 步骤决定。 |
| `github-issue.publish.toml` | 仅新建 Issue。省略编号，确认内容后运行 `gidd 001.issue.push`。发布成功后重跑只返回原结果。清理后 Issue 仍开放。 |
| `github-issue.publish.<交付方式>.toml` | 发布本地需求后开发。新建时省略编号。更新已有 Issue 时，在 `[github]` 下填 `issue.number`。 |
| `github-issue.pull.*` | 填写已有编号。即使副本相同，也要先运行 `gidd 001.issue.pull`，再确认需求。此任务流不提供 `.issue.push`。 |

仅发布 Issue 时，`target.repository` 填保存任务的本地仓库路径，省略 `target.branch`。向社区项目发布时，在 `[github]` 下填 `repository = "owner/project"`。GIDD 会向 GitHub.com 上的指定仓库发布，无需克隆或 Fork 该项目。省略此字段时，GIDD 使用本地 Git 配置选出的推送仓库。发布前用 `gidd 001.doctor` 核对仓库和账号。

`gidd 001.issue.helper` 按当前任务流模板提供编写或核对提示。`recent` 从其他同模板任务中列出最近 3 份可参考的 `issue.md`，包含任务编号、来源、标题和路径。`source` 为 `local` 或 `active` 时按文件修改时间排序，为 `archive` 时按归档时间排序。三种来源合并排序。跳过初始模板、缺失或格式无效的文件以及设置了 `ref exclude` 的任务。用 `gidd 001.issue.helper local-issue.merge` 可改查其他模板的参考文件，编写提示仍按当前任务流生成。

`gidd 001.issue.check` 离线检查 `issue_path` 指向的本地文件。`format` 报告标题、基本格式和是否仍为初始模板。有同步基准时，`issue_sync.local_changed` 表示有效的本地内容是否已变更。格式有效仍需在 `issue_confirm` 步骤核对需求和验收条件。`ask` 时，请用户确认内容。`auto` 时，按已约定的需求核对，遇到未明确的事项再向用户澄清。

仅在开发任务关联 GitHub Issue 后，用 `gidd 001.issue.compare` 比较本地副本与 GitHub Issue。按任务流运行 `gidd 001.issue.compare --sync` 可同步无冲突的远端修改或更新同步基准。若任务流包含 `issue_pull`，同步前须先完成首次拉取。覆盖前保存需要的修改。需求变化后重新核对验收条件。

不同仓库的同号 Issue 可以同时登记。用 `gidd task --issue 7` 查看匹配任务，按已登记任务的 `issue_url` 核对 Issue 所属仓库。同一仓库的 SSH 和 HTTPS 地址指向同一条 Issue。

## 账号与凭据

仅发布任务的 `.steps` 和 `.issue.helper` 离线显示发布仓库和账号来源。`gh_default` 表示由 gh 选择账号。运行 `.doctor` 联网核对实际账号和仓库读取权限。此检查不验证创建 Issue 的权限。

- 在 `[github]` 下用 `account` 指定登录名。省略时使用该主机的 gh 默认账号，环境令牌可能优先。登记后若账号不符，核对当前终端的令牌和 gh 登录状态。
- `gidd 001.doctor` 核对任务账号和仓库访问权限。加 `--offline` 跳过联网检查。缺少凭据时，运行 `gidd 001.gh.auth` 按提示登录。登录可能改变 gh 的活动账号。
- Git 默认使用自身凭据。GitHub 任务可在 `[git]` 下设 `credential_provider = "gh"`，让本任务的 HTTPS 操作使用任务账号。SSH 仍用 Git 配置。使用企业令牌时，将 `GH_HOST` 设为签发令牌的主机名。

## 分支与交付

除 `github-issue.pull.pr-create.toml` 外，开发任务流的 `target.branch` 是登记时主工作区检出的任务目标分支。若使用专用工作树，在 `gidd 001.workspace.prepare` 返回的路径开发。若两个任务都要用 `gidd-issue-7`，为其中一个指定不同的 `git.work_branch`。

GitHub 开发任务可在 `[git]` 中分别指定拉取和推送地址。本地推送任务只需推送地址。若任务流允许省略某个地址，GIDD 先查 `for.swaw.gidd`，再查目标分支和仓库的 Git 配置。任务流不会改写 Git 远端配置。地址中不要包含凭据。

```toml
[git]
fetch_url = "https://github.com/upstream/project.git"
fetch_branch = "main"
push_url = "git@github.com:team/project.git"
```

对于 `pr-merge` 任务流，此例从 `upstream/project` 的 `main` 准备工作区，在 `team/project` 处理 Issue、推送和 PR。

**推送前核对提交范围。** `push_from = "target"` 推送整个任务目标分支。即使另设 `git.push_branch` 或 `.steps` 未提示共享分支，也可能带上其他任务的提交。PR 流程推送工作分支。

任务流包含 `close_issue` 时，按该步骤的授权选择关闭原因。需求已满足时用 `gidd 001.close-issue`，默认原因是 `completed`。决定不做时用 `gidd 001.close-issue --reason not_planned`。两者都需通过交付核验。不能仅凭没有新提交来判断关闭原因。重复 Issue 请在 GitHub 上标记。

## 向上游提交 PR 供维护者审查

使用 [github-issue.pull.pr-create.toml](flow/github-issue.pull.pr-create.toml) 前，请确认本地克隆属于上游项目或其 Fork。GIDD 核对任务流指定的两个远端仓库，保留 `origin` 配置。若需要 Fork，请先自行准备。

1. `github.repository` 填上游仓库的所有者和仓库名，`github.issue.number` 填已有 Issue 编号。`git.fetch_url` 填上游地址。`git.push_url` 填同一 Fork 网络中已有仓库的地址。有推送权限时也可填上游地址。
2. `target.branch` 填上游 PR 的目标分支。用 `gidd 001.steps` 核对仓库和分支，用 `gidd 001.doctor` 联网检查。
3. 拉取并确认 Issue 后，运行 `gidd 001.workspace.prepare`。专用工作区从上游 `git.fetch_branch` 的提交开始。省略该字段时使用 `target.branch`。本地可以没有同名分支，主工作区保持原样。
4. 在专用工作区开发、验收和提交。核对差异后运行 `gidd 001.push`。在 `.steps` 返回的 `contribution.pr_path` 处编写 `pr.md`，首行写 `# 标题`，正文不能为空。
5. 确认 PR 内容和分支后，运行 `gidd 001.pr-create` 创建草稿。若响应丢失，重试此命令以恢复 PR 编号。按 `pr_ready` 的单独授权运行 `gidd 001.pr-create --ready <PR编号>`。

PR 可供审查即完成交付。保留专用工作区和工作分支，以便按审查意见继续提交。工作区准备完成后，此任务不提供合并、同步目标分支、关闭 Issue、接替或清理操作。

## 中断恢复

| 情况 | 操作 |
| --- | --- |
| `flow_hash_mismatch` | 用同目录 `state.json` 中 `registered_flow_text` 的原文恢复 `flow.toml`。编辑任务流不会改变已登记的约定。 |
| `issue_creation_unconfirmed` | 先在 GitHub 核实原请求，避免重复创建。找到后在原任务流中补填 `github.issue.number`。仅发布任务重试 `gidd 001.issue.push`，开发任务运行 `gidd 001.workspace.prepare`。 |
| 工作区准备中断 | 排除错误后重试 `gidd 001.workspace.prepare`。若需撤销，先核对任务状态。已有准备记录时，清理可撤销未完成的准备并保留任务。尚未开始准备时，清理可能删除任务目录。 |
| `delivery_push_unconfirmed` | 核对远端活动或推送日志。仅在确认本任务已推送该提交后，运行 `gidd 001.push --confirm <完整提交号>`。后续提交仍需另行推送。 |
| `cleanup_pending` | 运行 `gidd task` 查看重试命令。解除文件占用、修复权限或移出提示的额外文件后，再次清理。 |
| `task_archive_conflict` | 核对并将 `directory` 移到 `tasks/` 之外。保留 `staged_directory` 原位，重试清理。 |

## 接替与清理

已登记 GitHub Issue 的任务还有剩余需求时，经用户同意可运行 `gidd task.new --replace 001`。把剩余需求和验收项写入返回的 `issue_path`。假设新编号为 `002`，清理 001 成功后再运行 `gidd 002.steps`。若放弃接替，运行 `gidd 002.discard`。本地任务直接用 `gidd task.new` 新建。

运行 `gidd 001.cleanup` 时，若要求确认，先核对文件和差异，再执行 `next` 返回的完整命令。内容有变时，重新核对并使用新的确认值。

交付后清理任务时，GIDD 将任务流、当时的本地 `issue.md`、精简的登记记录和已有笔记移入 `archive/`。`archive_directory` 返回本次任务归档目录的完整路径。归档不会更新 GitHub Issue。`gidd 001.ref exclude` 只排除后续参考，仍会保留归档。新建任务时，GIDD 会尝试清除超过 100 天的归档。需要长期保留的文件请另行保存。

放弃未准备工作区的开发任务时，清理会删除本地任务文件。若有接替任务，清理会先归档旧任务。仅发布 Issue 的任务在发布后也可归档。

对于专用工作树，GIDD 在清理时核验交付结果，删除本地工作分支，释放目录供复用。`pr-merge` 任务还会删除远端 PR 源分支（`git.push_branch` 或同名工作分支）。若需移除已释放的目录，用 `gidd worktree` 核对路径，再运行 `gidd worktree.remove <路径>`。删除整个数据目录前，先读其中的 [README.md](worktree-directory.md)。
