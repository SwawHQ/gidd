# 任务合同

合同模板位于 `gidd/references/contract/`。每个任务的任务合同位于 `<目标仓库>.gidd/tasks/<任务编号>/contract.toml`，由 `gidd <任务编号>.workspace.prepare` 读取。格式标识为 `gidd.task-contract/v1`，以 `workspace`、`push_from` 和有序 `steps` 数组定义交付，另含 `[target]` 及可选的 `[git]`、`[github]`。已有 Issue 通过 github.issue.number 关联。字段说明与结构约束见 `schema/contract.json`；模板文件名不参与执行判断。

`steps` 每项必填 `action` 和 `authorization`，数组顺序决定执行顺序。`direct_merge`、`push`、`pr_merge`、`target_sync` 必须另填 `error_authorization`，其他动作不得填写。可选的 `description` 说明该步骤，`before` 保存执行者须先完成的检查。授权值为 `auto` 或 `ask`；正常执行与错误处理分别授权，PR 创建或更新与合并也分别授权。

`[git]` 保存凭据、来源、推送和合并约定，`[github]` 保存 API 账号。远端优先取 `for.swaw.gidd`，否则沿用任务目标分支的 Git 配置。`workspace = "worktree"` 使用专用工作分支，优先采用 `git.work_branch`，省略时命名为 `gidd-issue-<Issue编号>`；合并方式由 `git.merge_method` 指定。

`push_from` 以 `target` 或 `work` 选择本地被推送分支。远端接收分支优先采用 `git.push_branch`，省略时与本地被推送分支同名。PR 的远端目标分支必须与任务目标分支同名，且不能作为 PR 流程的推送接收分支。PR 源分支、交付核验和远端分支清理使用已登记的实际远端分支。

登记时保存合同约定与实际资源，修改原合同不自动改变已登记任务。中断重跑继续原请求；远端创建结果不明时先核对，避免重复创建 Issue。
