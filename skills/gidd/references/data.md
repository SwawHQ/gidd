# GIDD 本地数据目录 / Local data

GIDD 的本地数据目录固定为 `<目标仓库>.gidd/`。例如，目标仓库为 `D:/repos/demo/` 时，数据目录为 `D:/repos/demo.gidd/`。目标仓库和它的关联工作树共用这个数据目录。

GIDD stores local data at `<repository>.gidd/`. For example, a target repository at `D:/repos/demo/` uses `D:/repos/demo.gidd/` for its data. The target repository and its linked worktrees share this directory.

GIDD 用推送仓库的规范化地址和 Issue 编号识别一条 Issue。不同仓库的同号 Issue 可以同时登记。同一仓库的 SSH 和 HTTPS 地址指向同一条 Issue。运行 `gidd task --issue 7` 查看所有匹配任务，按 `issue_url` 核对已登记的 Issue，再用本地任务编号执行命令。若两个任务都需要专用工作树，请为其中一个指定不同的 `git.work_branch`，避免同时占用默认分支 `gidd-issue-7`。

GIDD identifies an Issue by the canonical push repository URL and the Issue number. Different repositories can have active tasks with the same Issue number. SSH and HTTPS URLs for the same repository identify the same Issue. Run `gidd task --issue 7` to list all matching tasks. Check `issue_url` for each registered Issue and use the local task ID in commands. If both tasks need dedicated worktrees, set a different `git.work_branch` for one of them to avoid a conflict on the default branch `gidd-issue-7`.

关联已有 Issue 后，`state.json` 的 `issue_sync` 保存已核实的编号和 URL。两端内容一致时，GIDD 还保存共同版本的 SHA-256。运行 `<任务编号>.issue.check` 可查询最新差异。加上 `--sync` 可安全更新本地副本。归档前清理中断时，运行 `gidd task` 查看重试命令。

For a linked Issue, `issue_sync` stores the verified number and URL. When both copies agree, GIDD also saves their common SHA-256. Run `<task-id>.issue.check` to compare the current copies. Add `--sync` to apply safe local updates. If cleanup stops before archival, run `gidd task` to see the retry command.

### 接替旧任务 / Replace a task

`task.new --replace` 适用于已登记 GitHub Issue 的任务。本地任务有剩余需求时，运行 `gidd task.new`，将剩余需求写入新任务。

Use `task.new --replace` for a task with a registered GitHub Issue. For a local task, run `gidd task.new` and copy the remaining requirements into the new task.

1. 若用户授权将 `015` 的剩余需求转入新任务，运行 `gidd task.new --replace 015`。假设分配的编号是 `016`，返回的 `issue_path` 指向 `tasks/016-replaces-015-pending/issue.md`。再次对 `015` 运行同一命令会返回同一个待接替目录。
2. 把需要接替的需求和验收项写入 `issue_path`。核对已保存的内容，然后执行 `015.cleanup` 返回的完整确认命令。若旧文件又有修改，在同一个待接替目录中补充需求，再使用新的确认命令。
3. 清理成功后，GIDD 将待接替目录改名为 `tasks/016/`。这时其他会话可以领取 `016`，按 `gidd 016.steps` 继续。

1. When the user authorizes a new task for the remaining requirements of `015`, run `gidd task.new --replace 015`. If the new ID is `016`, the returned `issue_path` points to `tasks/016-replaces-015-pending/issue.md`. Repeating the command for `015` returns the same pending directory.
2. Write the remaining requirements and acceptance criteria to `issue_path`. Review the saved file, then run the full confirmation command from `015.cleanup`. If the old file has changed, review the changes in the same pending task and use the new confirmation command.
3. After cleanup succeeds, GIDD renames the pending directory to `tasks/016/`. Other sessions can then pick up `016` and continue with `gidd 016.steps`.

### 数据目录结构 / Directory structure

数据目录按以下结构保存：

```text
<目标仓库>.gidd/
├─ archive/               #已清理任务的合同快照
├─ create-pending.json    #当前 Issue 创建请求及恢复记录
├─ storage.json           #目录归属和可复用工作树的资源记录
├─ tasks/<任务编号>/
│  ├─ contract.toml       #任务合同，新建时为空
│  ├─ state.json          #合同校验值、运行状态和工作区关联
│  └─ issue.md            #本地需求文件，保存标题、需求和验收项
├─ README.md
└─ gidd-wt-<UUID>/        #专用工作树
```

运行 `gidd task.new` 时，即取得正式本地编号（例如 001，超过 999 后使用 1000）。contract.toml 初始为空，issue.md 从内置 Markdown 模板复制。运行 001.steps 查看合同填写指引，填好后再用同一命令查看约定步骤。issue.md 的一级标题用作 Issue 标题，其余内容用作正文。运行任务的 .steps 命令时会检查其格式。执行者按合同向用户确认内容。

`<任务编号>.note` 显示笔记，带文本参数时追加笔记。使用 `<任务编号>.ref` 查看或设置参考偏好。关联 Issue 后，继续使用原本地编号查询和执行任务。排除参考会在登记和归档后继续生效。

`.steps` 只读取本地信息。先看顶层 `hint`。合同为空或缺失时，`next` 给出可直接运行的 `gidd task.new.helper`。合同有误时，`helper` 提供可选参考。按提示修正并保存合同后，再运行 `.steps`。

执行者负责落实每一步的 `before` 和授权约定。遇到 `ask`，先取得用户对本次操作的授权。遇到 `auto`，可在约定范围内执行。命令能运行不代表用户已经授权。

若 `push_from = "target"`，推送的是整个任务目标分支。多个任务共用该分支时，`.steps` 会提示其他已登记的任务编号。即使推送到不同的接收分支，也可能带上其他任务的提交。推送前请核对待推送的提交。

由用户或 Agent 按 `close_issue` 的授权约定选择关闭原因。需求已满足时，运行 `gidd 001.close-issue`，默认原因是 `completed`。决定不做时，运行 `gidd 001.close-issue --reason not_planned`。即使没有新提交，GIDD 也不会自动改变关闭原因。重复的 Issue 请在 GitHub 上标记。

两种原因都需要通过原有的交付核验。`not_planned` 不会添加可能自动关闭 Issue 的 PR 关联。成功后，`state_reason` 显示 GitHub 确认的原因。若 Issue 已关闭且原因不符，GIDD 停止，保留原原因。

若返回 `phase = "configure_contract"`，表示合同仍需填写或修正。查询成功只表示 GIDD 已返回检查结果。

合同就绪后，按 `steps` 中的顺序、检查和授权约定执行。各步的 `command` 只供该步使用。`issue_format.valid` 只表示文件格式是否有效。若 `issue_format.template` 为 `true`，`issue.md` 仍与初始模板相同。只改标题也会使该字段变为 `false`。结合对话和实际工作核对进度。`notes.hint` 说明如何查看和追加笔记。

`issue_sync.status` 为 `unverified` 表示当前流程还缺少同步基准或首次拉取记录，`cached` 表示已有可用的本地基准。两者都没有核对 GitHub 的当前内容。开发任务中，若格式有效的 `issue.md` 与同步基准不同，`hint` 会提示运行 `gidd <任务编号>.issue.check` 核对差异。

`.issue.check` 返回 `equal` 表示两端内容一致。若同步基准已过期，请按 `issue_sync.hint` 和合同授权运行 `.issue.check --sync` 更新基准。拉取合同尚未完成首次拉取时，仍须先执行 `.issue.pull`。

运行 `gidd task.new.helper` 查看近期合同和模板目录。选定[模板](contract/)后，用它填写任务目录中的 `contract.toml`，核对仓库、任务目标分支和各步授权。参考旧合同时，先核对本次任务是否要关联同一个 Issue。

- `local-issue.*` 只在本地 `issue.md` 中维护需求。是否推送代码取决于模板中的 `push` 步骤。
- `github-issue.publish.toml` 只新建 Issue。省略 `github.issue.number`，按约定确认标题和正文后运行 `gidd <任务编号>.issue.push`。若 GitHub 返回的 Issue 已关闭或内容与原请求不符，GIDD 保留编号并暂停登记。核对后重试同一命令，只读取原 Issue。发布成功后返回编号和链接。再次执行只返回原发布结果，并提示本地差异。运行 `.cleanup` 归档任务，保留开放的 Issue。
- `github-issue.publish.<交付方式>.toml` 按 `issue_write → issue_confirm → issue_push` 发布本地需求后继续开发。新建 Issue 时保留编号示例的注释。更新已有 Issue 时，在 `[github]` 下填写 `issue.number`。
- `github-issue.pull.*` 按 `issue_pull → issue_confirm` 拉取并核对已有需求。在 `[github]` 下取消 `issue.number` 一行的注释，填入实际编号。首次拉取用 `gidd <任务编号>.issue.pull`。后续可用 `.issue.check --sync` 安全更新副本。两条命令都按 `issue_pull` 的约定执行。该流程不提供 `.issue.push`。

执行 `issue_pull` 前先完成 `before` 检查。`ask` 要求执行者取得用户本次授权，`auto` 允许按约定直接执行。覆盖本地修改仍须核对差异并确认。需求有变时，重新核对需求和验收清单，再运行 `.workspace.prepare`。

请在登记前选择发布或拉取。若在登记前改为拉取，即使两端内容相同，也须先运行 `.issue.pull`。若修改已登记的合同后收到 `contract_hash_mismatch`，请用 `state.json` 中的 `registered_contract_text` 原文恢复 `contract.toml`，再重试。

GitHub Issue 正文为空时，GIDD 不会用空正文覆盖 `issue.md` 或更新同步基准。开发任务可运行 `.issue.check` 查看处理提示。使用发布并开发的合同时，可核对本地需求和验收清单，按 `issue_push` 的授权约定运行 `.issue.push` 补回正文。使用拉取合同时，请先在 GitHub 补全正文，再按 `issue_pull` 的授权约定运行 `.issue.pull`。

拉取合同首次拉取成功后，`state.json` 记录 `issue_sync.pulled = true`。工作区准备中断后，重试时会重新核对远端需求。准备完成后，再次运行 `.workspace.prepare` 可离线查看工作区。

`.steps` reads local data only. Read the top-level `hint` first. For an empty or missing contract, `next` gives the command you can run immediately, `gidd task.new.helper`. For an invalid contract, `helper` offers an optional reference. Correct and save the contract before running `.steps` again.

The operator must complete each step's `before` checks and follow its authorization. For `ask`, get user approval for this operation. For `auto`, proceed within the agreed scope. A command can run without proof of approval.

With `push_from = "target"`, Git pushes the entire target branch. When tasks share that branch, `.steps` lists the other registered tasks. Even a push to a separate destination branch can include their commits. Review outgoing commits before pushing.

The user or agent selects the reason under the `close_issue` authorization. If the requirements are met, run `gidd 001.close-issue`. The default reason is `completed`. If you decide against the work, run `gidd 001.close-issue --reason not_planned`. GIDD does not change the reason based on the number of new commits. Mark duplicate Issues on GitHub.

Both reasons require the same delivery checks. With `not_planned`, GIDD skips the PR association that could automatically close the Issue. On success, `state_reason` shows the reason confirmed by GitHub. If the Issue is already closed with a different reason, GIDD stops and keeps that reason.

If the result includes `phase = "configure_contract"`, the contract still needs input or corrections. A successful query means only that GIDD returned the check results.

Once the contract is ready, follow the order, checks and authorizations in `steps`. Use each `command` only at its step. The `issue_format.valid` field checks file format only. If `issue_format.template` is `true`, `issue.md` still matches the initial template. Changing only the title sets this field to `false`. Check the conversation and the work already done to determine progress. See `notes.hint` to read or add notes.

The `issue_sync.status` value is `unverified` if the workflow lacks a baseline or a required initial pull. It is `cached` when a local baseline is available for this workflow. Neither value verifies the current GitHub Issue. For development tasks, if a valid `issue.md` differs from the baseline, `hint` suggests running `gidd <task-id>.issue.check` to compare the copies.

When `.issue.check` returns `equal`, both copies match. If the baseline is out of date, follow `issue_sync.hint` and the contract authorization to run `.issue.check --sync` and refresh it. A pull contract still requires an initial `.issue.pull`.

Run `gidd task.new.helper` to find recent contracts and the template directory. Use the selected [template](contract/) to fill in the task's `contract.toml`. Check the repository, target branch and step authorizations. If you reuse a contract, verify that the Issue number applies to this task.

- `local-issue.*` keeps requirements in the local `issue.md`. A `push` step determines whether to push code.
- `github-issue.publish.toml` only creates an Issue. Omit `github.issue.number`. Confirm the title and body as agreed, then run `gidd <task-id>.issue.push`. If the returned Issue is closed or its content differs from the request, GIDD saves the number and pauses registration. After checking the Issue, retry the same command. GIDD reads the original Issue without creating another one. Successful publication returns the number and URL. Repeating the command then returns the original result and flags local changes. Run `.cleanup` to archive the task and leave the Issue open.
- `github-issue.publish.<delivery>.toml` publishes local requirements with `issue_write → issue_confirm → issue_push` before development. Leave the example number commented out to create an Issue. To update an existing Issue, set `issue.number` under `[github]`.
- `github-issue.pull.*` uses `issue_pull → issue_confirm` to retrieve and review existing requirements. Uncomment `issue.number` under `[github]` and enter the actual Issue number. Use `gidd <task-id>.issue.pull` for the initial pull. Later, `.issue.check --sync` can apply safe local updates. Both commands follow the `issue_pull` authorization. This sequence does not allow `.issue.push`.

Complete any `before` check before `issue_pull`. With `ask`, get user approval for this invocation. With `auto`, proceed within the agreed scope. Overwriting local edits still requires confirmation. Review changed requirements and acceptance criteria before `.workspace.prepare`.

Choose whether to publish or pull before registration. If you switch to a pull contract before registration, run `.issue.pull` even if the copies match. If you get `contract_hash_mismatch` after editing a registered contract, restore `contract.toml` from the exact text in `state.json` under `registered_contract_text` and retry.

GIDD does not overwrite `issue.md` or update the sync baseline with an empty GitHub Issue body. For development tasks, run `.issue.check` for guidance. For a contract that publishes before development, review the local requirements and acceptance criteria, then follow the `issue_push` authorization to restore the body with `.issue.push`. For a pull contract, complete the body on GitHub first, then follow the `issue_pull` authorization to run `.issue.pull`.

For a pull contract, the first successful pull records `issue_sync.pulled = true` in `state.json`. Resuming interrupted preparation checks the remote Issue again. Once preparation is complete, you can run `.workspace.prepare` offline to inspect the workspace.

`contract.toml` 保存任务合同。登记时，`state.json` 的 `registered_contract_text` 保存合同原文，`contract_sha256` 保存校验值，`delivery` 保存实际交付模式和远端仓库。其他任务依据已登记的约定和实际 Git 资源检查占用。准备工作区时，如果另一个任务编辑后的合同提出相冲突的分支，返回 `contract_warnings`。该编辑不会改变已登记的占用。

`state.json` stores the registered contract text, checksum, delivery mode and remote binding. Other tasks check the registered reservations and actual Git resources. Workspace preparation reports a proposed branch conflict in `contract_warnings` if another task's edited contract requests an overlapping branch. Editing the contract leaves existing reservations in effect.

`state.json` 的 `registration` 保存登记 ID 和完成状态，供中断后补写 Issue 副本。`preparation` 在执行 fetch 或快进更新任务目标分支前，保存已确定的起始提交点、更新前的提交点，以及获取来源使用的临时 Git 引用。重试沿用已保存的提交点，先核对记录与 Git，再继续准备。

The `registration` field in `state.json` saves the registration ID and completion state so interrupted writes of the Issue copy can resume. Before fetch or a target branch fast-forward, `preparation` saves the selected starting commit, the previous commit and any temporary Git reference used to fetch the source. A retry retains the saved commit and checks the records against Git before continuing.

本地合并成功后，工作树资源记录的 `local_merge` 只保存参与合并的工作提交 `head` 和任务目标分支的结果提交 `commit`。后续交付检查确认工作提交未变，且结果提交仍在任务目标分支历史中；普通 merge 也可直接用提交历史核验。复用工作树时移除这份记录。

After a local merge succeeds, the worktree resource record's `local_merge` field stores only the source commit (`head`) and the result commit on the target branch (`commit`). Delivery checks confirm that the source has not changed and that the target history contains the result. A normal merge can also be verified from commit history. Worktree reuse removes this record.

squash 修改目标工作区前，先保存 `head`、合并前目标提交 `before`、预期结果 `tree` 和提交标题 `message`。中断后按这些信息核对 Git；确认结果后，将临时记录替换为两个提交 hash。

Before squash changes the target checkout, it stores `head`, the previous target commit (`before`), the expected result tree (`tree`) and the commit title (`message`). A retry checks Git against this plan. Once confirmed, the two commit hashes replace the plan.

`local-issue.merge` 和 `local-issue.merge-push` 使用本地任务编号关联专用工作树。`state.json` 的 `local_workspace` 保存工作分支和工作树 ID。清理时，GIDD 核对本地合并结果，释放工作树并归档任务。`local-issue.merge-push` 还会将推送地址摘要和接收分支保存到 `local_workspace.push`，清理前核验远端合并结果。

`local-issue.merge` and `local-issue.merge-push` associate the dedicated worktree with the local task ID. The task records the work branch and worktree ID in `local_workspace` in `state.json`. Cleanup checks the local merge, releases the worktree and archives the task. `local-issue.merge-push` also records the push URL digest and destination branch in `local_workspace.push` and verifies remote delivery before cleanup.

关联 Issue 的专用工作树在操作 Git 前，将准备意图保存到 `storage.json` 中对应 UUID 的 `preparation` 字段，同时保存推送仓库、Issue 编号、工作分支、任务目标分支和起始提交点。复用工作树时也保存原释放记录。再次执行 `gidd <任务编号>.workspace.prepare` 时，按推送仓库和 Issue 编号找到同一工作区，核对 Git 现场并补做未完成操作。记录与实际状态不一致时停止，不扫描系统临时目录，也不自动恢复其他任务。

For tasks linked to an Issue, dedicated worktree preparation saves its intent in the corresponding UUID record's `preparation` field in `storage.json`, with the push repository, Issue number, working branch, target branch and starting commit. Reuse also saves the previous release record. Repeating `gidd <task-id>.workspace.prepare` finds the same workspace by push repository and Issue number, checks its actual Git state and completes unfinished operations. Inconsistent state stops preparation. Commands do not scan system temporary directories or resume other tasks automatically.

创建 Issue 前，`create-pending.json` 保存请求 ID、合同绝对路径、内容校验值和合同快照。阶段依次为 `planned`、`creating`、`created`、`ready`。收到 Issue 编号后，先保存编号，再登记任务；完成后保留最近一次请求。合同路径和内容相同的请求重试时，沿用已确认的编号，不再次创建 Issue。未完成的创建请求会阻止其他创建请求覆盖它。

Before creating an Issue, `create-pending.json` saves the request ID, absolute contract path, content hash and contract snapshot. Its phases are `planned`, `creating`, `created` and `ready`. After receiving an Issue number, the command saves that number before task registration; completion retains the latest request. A request with the same contract path and contents uses the confirmed number without creating another Issue. An unfinished creation request prevents another request from replacing its record.

若创建结果不明，请先在 GitHub 核对原请求。找到原 Issue 后，在原任务合同补填 `github.issue.number`。仅发布任务运行 `gidd <任务编号>.issue.push`，核对仓库、账号、编号、作者、开放状态、标题和正文后补登记。开发任务运行 `gidd <任务编号>.workspace.prepare`。若命令已取得编号，直接重试对应命令即可。只有确认远端结果后，才可人工移除创建记录。

If the result is unknown, check the original request on GitHub first. If you find the Issue, set `github.issue.number` in the original contract. For publish-only tasks, run `gidd <task-id>.issue.push`. It verifies the repository, account, number, author, open state, title and body before completing registration. For development tasks, run `gidd <task-id>.workspace.prepare`. If GIDD already recorded the number, retry the applicable command directly. Remove the creation record manually only after confirming the remote result.



PR 推送前，任务保存接收分支和待推送提交，上次确认的提交保留在 `published_head`。中断后重试 `gidd <任务编号>.push`。若报告 `delivery_push_unconfirmed`，请用托管平台的活动记录或推送日志核实分支更新来源。只有确认本任务完成了该次推送，才执行 `gidd <任务编号>.push --confirm <完整提交号>`。该命令只确认所列提交。若工作区已有新提交，请再执行一次普通推送。

Before a PR push, the task records the receiving branch and intended commit. It keeps the last confirmed commit in `published_head`. After an interruption, retry `gidd <task-id>.push`. If it reports `delivery_push_unconfirmed`, verify the source of the branch update in the hosting service activity or push logs. Once you confirm that this task made the update, run `gidd <task-id>.push --confirm <full-commit-id>`. This confirms only that commit. Run the normal push again to publish later commits.

### 任务远端 / Task remotes

开发任务可在合同的 `[git]` 表中分别指定拉取和推送地址。省略某个地址时，GIDD 优先使用 `for.swaw.gidd` 的对应地址，其次采用目标分支及仓库的 Git 配置。两个方向互不替代。本地推送任务只需推送地址。仅发布 Issue 的模板沿用 Git 远端。

Development tasks can set the fetch and push URLs independently in `[git]`. For each omitted URL, GIDD uses the corresponding URL of `for.swaw.gidd` if present, then the target branch and repository settings. A local push task only needs a push destination. Publish-only tasks use Git remotes.

```toml
[git]
fetch_url = "https://github.com/upstream/project.git"
fetch_branch = "main"
push_url = "git@github.com:team/project.git"
```

此例从 `upstream/project` 的 `main` 准备工作区，在 `team/project` 上处理 Issue、推送、PR 和交付核验。使用最终地址，不要写入凭据。省略 `fetch_branch` 时，使用任务目标分支的上游分支，未设置上游时使用任务目标分支。GIDD 不修改 Git 配置。登记后按已保存的合同核对仓库和来源分支。若 Git 再次改写已选地址，先检查 `url.*.insteadOf`。

This example prepares the workspace from `main` in `upstream/project`. GIDD uses `team/project` for Issues, pushes, PRs and delivery checks. Supply final URLs without credentials. If you omit `fetch_branch`, GIDD uses the target branch's upstream branch, or the target branch itself when it has no upstream. GIDD leaves Git settings unchanged. After registration, GIDD checks the repositories and source branch against the saved contract. If Git rewrites a selected URL again, check `url.*.insteadOf`.

### GitHub 账号与 Git 凭据 / GitHub accounts and Git credentials

要为任务 `001` 指定 GitHub 账号，请在 `<目标仓库>.gidd/tasks/001/contract.toml` 的 `[github]` 下填写 `account = "octocat"`，将 `octocat` 换成实际登录名。

GIDD 沿用 gh 的配置目录，包括当前环境的 `GH_CONFIG_DIR` 设置。指定 `github.account` 时，GIDD 在内部调用 `gh auth token` 读取已保存的凭据，用 `--hostname` 指定主机，用 `--user` 指定合同账号。省略 `github.account` 时，GIDD 使用该主机的 gh 默认账号，优先使用环境为该主机提供的令牌。

登记时，`state.json` 的 `github_account` 只保存核验过的登录名。后续访问 GitHub 时，GIDD 按同一规则选择账号，再核对登记的登录名。账号不一致时停止。任务记录不保存凭据。

- `gidd 001.steps` 显示的账号信息只来自本地合同和登记记录，不联网核验。
- `gidd 001.doctor` 检查合同和远端约定。对 GitHub 合同，它还会联网核验账号并检查能否读取仓库信息，不会发起登录。加上 `--offline` 可跳过联网检查。
- `gidd 001.gh.auth` 先用已有凭据在线核验账号。核验通过后无需登录。缺少凭据时，按 gh 提示在浏览器中登录。GIDD 会核验刚登录的账号。若与合同或登记的登录名不符，命令报错。登录可能改变该主机的 gh 活动账号。

使用 `GH_ENTERPRISE_TOKEN` 或 `GITHUB_ENTERPRISE_TOKEN` 时，请在当前终端将 `GH_HOST` 设为签发令牌的 GitHub Enterprise Server 主机名。若 `GH_HOST` 未设置或与远端主机不符，GIDD 会在发送令牌前停止。此检查不影响合同指定账号的已保存凭据。

若环境令牌与任务账号冲突，GIDD 不会自动切换账号。请核对当前终端为该主机设置的令牌，再重试。

运行 `gidd doctor` 可联网检查 gh 默认账号。账号检查的 `details.source` 用 `gh_default` 表示 gh 默认账号，用 `contract` 表示合同指定的账号。`gidd gh` 直接转发参数给 gh。运行 `gidd gh auth status` 查看登录状态，运行 `gidd gh auth login` 登录。

Git 默认沿用自身的凭据配置（`git.credential_provider = "native"`）。仅当 GitHub 合同指定 `git.credential_provider = "gh"` 时，GIDD 才为该任务的 Git HTTPS 操作临时使用任务账号。此设置不改写仓库或全局 Git 凭据配置。SSH 始终沿用 Git 配置。

To specify a GitHub account for task `001`, set `account = "octocat"` under `[github]` in `<repository>.gidd/tasks/001/contract.toml`. Replace `octocat` with your login name.

GIDD uses the gh configuration directory and respects the caller's `GH_CONFIG_DIR` setting. If the contract specifies `github.account`, GIDD calls `gh auth token` internally to read saved credentials. It passes the host with `--hostname` and the contract account with `--user`. Otherwise it uses the default gh account for the host. An environment token for that host takes priority in this case.

At registration, GIDD saves only the verified login name in `github_account` in `state.json`. Each subsequent GitHub operation selects the account by the same rule and stops if the login differs from the registered name. Task records contain no credentials.

- `gidd 001.steps` shows account information from the local contract and registration record only. It does not verify the account online.
- `gidd 001.doctor` checks the contract and remote settings. For GitHub contracts, it also verifies the account online and checks access to repository information. It never starts a sign-in. Add `--offline` to skip online checks.
- `gidd 001.gh.auth` first verifies the account online with existing credentials. If verification succeeds, you do not need to sign in. If credentials are missing, follow the gh prompts to sign in through your browser. GIDD checks the account you just signed in with. The command fails if the login differs from the contract or registration record. Signing in can change the active gh account for that host.

When using `GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN`, set `GH_HOST` in the current shell to the GitHub Enterprise Server hostname that issued the token. If `GH_HOST` is missing or differs from the remote host, GIDD stops before sending the token. This check does not affect saved credentials for an account named in the contract.

If an environment token conflicts with the task account, GIDD does not switch accounts automatically. Check the token set for that host in the current shell before you retry.

Run `gidd doctor` to check the default gh account online. The account check reports `details.source` as `gh_default` for the default gh account or `contract` for a named account. `gidd gh` passes arguments directly to gh. Run `gidd gh auth status` to check your sign-in status or `gidd gh auth login` to sign in.

By default, Git uses its own credentials (`git.credential_provider = "native"`). Only a GitHub contract with `git.credential_provider = "gh"` uses the task account temporarily for Git HTTPS operations. This setting leaves the repository and global Git credential settings unchanged. SSH always uses the Git configuration.

### 任务清理与恢复 / Task cleanup and recovery

创建或登记 Issue 时，命令将标题和正文副本保存为 `tasks/<任务编号>/issue.md`。重复准备会保留已有副本；本地副本与 GitHub Issue 不会自动同步。本地任务目录中的 issue.md 保存已确认的发布内容。

Creating or registering an Issue saves its title and body to `tasks/<task-id>/issue.md`. Repeated preparation retains the existing copy. The local copy and GitHub Issue do not synchronize automatically. The local task directory retains the confirmed issue.md.

仅发布任务交付后，`.cleanup` 归档合同、参考偏好和已有笔记。归档的 `state.json` 还保留 `issue` 编号和 `issue_url`。若本地需求已变化，先核对差异，再使用命令给出的 `--confirm` 参数清理。归档成功后，可另建开发任务，选用 `github-issue.pull.*` 模板领取同一条 Issue。

After publication, `.cleanup` archives the publish-only contract, reference preference and any notes. The archived `state.json` also retains the Issue number in `issue` and its URL in `issue_url`. If the local copy changed, review the differences before using the supplied `--confirm` argument. After archival, another task can claim the Issue with a `github-issue.pull.*` template.

若归档中断，`gidd task` 会标出 `cleanup_pending`。该任务仍占用原 Issue。解除文件占用或修复目录权限后，运行该任务的 `.cleanup` 重试。其他任务可以继续。若收到 `archive_unexpected_file`，请核对并移出提示路径中的文件，再重试。

If archival stops, `gidd task` shows `cleanup_pending`. The task retains its Issue. Release any file locks or restore directory permissions, then retry that task’s `.cleanup`. Other tasks can continue. For `archive_unexpected_file`, inspect the reported file and move it outside the task directory before retrying.

若编辑器在归档中断后重建了原任务目录，GIDD 会报告 `task_archive_conflict` 并保留两个目录。核对 `directory` 中的文件，将该目录移到 `tasks` 之外。保留 `staged_directory` 原位，再重试该任务的 `.cleanup`。

If an editor recreates the original task directory during interrupted archival, GIDD reports `task_archive_conflict` and keeps both directories. Review the files in `directory` and move that folder outside `tasks`. Leave `staged_directory` in place and retry the task’s `.cleanup`.

开发任务尚未保存准备意图且未分配工作区时，`<任务编号>.cleanup` 撤销未准备的任务登记，删除该任务目录。若匹配的创建记录已确认该 Issue，则将它标记为 `ready`，可以开始下一次创建。GitHub 上的 Issue 保留。

For development tasks without a preparation intent or workspace allocation, `<task-id>.cleanup` removes the unprepared task registration and its numbered directory. If the matching creation record confirms that Issue, cleanup marks it `ready` so a new creation request can start. The GitHub Issue remains.

已保存准备意图后中断时，`<任务编号>.cleanup` 可以撤销未完成的工作区准备，保留任务和 Issue 副本。新建工作树仅在没有用户文件或修改时移除；复用工作树恢复原释放状态。资源不安全时停止。修复后，再次执行 `gidd <任务编号>.workspace.prepare` 继续准备。

After an interruption with a saved preparation intent, `<任务编号>.cleanup` can undo unfinished workspace preparation and retain the task and Issue copy. It removes a new worktree only when no user files or changes are present, or restores a reused worktree to its previous released state. Unsafe resources stop cleanup. After repairs, repeat `gidd <task-id>.workspace.prepare` to resume preparation.

交付完成后，`<任务编号>.cleanup` 清除 Issue 文本副本，将编号目录移入 `archive`，保留 `contract.toml`、精简的 `state.json` 和已有的 `notes.json`。若任务目录中有额外文件或子目录，命令将停止并报告路径。请先核对并移出这些内容。新建任务时清理归档超过 100 天的合同。专用工作树及其释放记录保留，供后续检查、移除或复用。清理保留远端 Issue，编号目录之外的草稿由调用者清理。

After delivery, `<task-id>.cleanup` removes the Issue copy and moves the task directory to `archive`. It keeps `contract.toml`, a reduced `state.json` and any `notes.json`. If the task directory contains extra files or subdirectories, cleanup stops and reports the path. Review and move those items before retrying. Task registration prunes snapshots archived more than 100 days ago. Dedicated worktrees and their release records remain available for inspection, removal or reuse. Cleanup retains the remote Issue. The caller removes drafts outside the numbered directory.

新建或登记任务时，GIDD 按需创建数据目录和说明文件。已有配置和记录会保留。

GIDD creates the data directory and its notice as needed when creating or registering a task. It retains existing configuration and records.

仓库改名、搬移或数据损坏时，根据诊断报告人工检查目录和 Git 关联。修复后，重新运行 `gidd doctor`。需要移除本地数据时，先阅读数据目录内的 `README.md`，按其中的安全移除步骤处理。

After a repository rename, move or data damage, inspect the directories and Git links identified in the diagnostic report. After repairs, run `gidd doctor` again. Before removing local data, read the `README.md` in the data directory and follow its removal procedure.
