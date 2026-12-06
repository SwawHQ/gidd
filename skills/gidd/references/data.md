# GIDD 本地数据目录 / Local data

GIDD 的本地数据目录固定为 `<目标仓库>.gidd/`。例如，目标仓库为 `D:/repos/demo/` 时，数据目录为 `D:/repos/demo.gidd/`。目标仓库和它的关联工作树共用这个数据目录。

GIDD stores local data at `<repository>.gidd/`. For example, a target repository at `D:/repos/demo/` uses `D:/repos/demo.gidd/` for its data. The target repository and its linked worktrees share this directory.

数据目录按以下结构保存：

```text
<目标仓库>.gidd/
├─ gh/                    #仓库专用的 gh 配置
├─ create-pending.json    #当前 Issue 创建请求及恢复记录
├─ storage.json           #目录归属和可复用工作树的资源记录
├─ <Issue编号>/
│  ├─ state.json          #任务约定及工作区关联
│  └─ issue.md            #Issue 标题和正文的本地副本
├─ README.md
└─ gidd-wt-<UUID>/        #专用工作树
```

使用 `gidd issue --file <合同路径>` 新建或关联 Issue，登记任务并准备工作区。

Use `gidd issue --file <contract.toml>` to create or register an Issue and prepare its workspace.

任务记录的 contract 保存合同快照，delivery 保存交付模式和实际远端仓库。

The task record stores the contract snapshot in contract and the resolved delivery mode and remote binding in delivery.

`state.json` 的 `registration` 保存登记 ID 和完成状态，供中断后补写 Issue 副本。`preparation` 在执行 fetch 或快进更新目标分支前，保存已确定的起始提交点、更新前的提交点，以及获取来源使用的临时 Git 引用。重试沿用已保存的提交点，先核对记录与 Git，再继续准备。

The `registration` field in `state.json` saves the registration ID and completion state so interrupted writes of the Issue copy can resume. Before fetch or a target branch fast-forward, `preparation` saves the selected starting commit, the previous commit and any temporary Git reference used to fetch the source. A retry retains the saved commit and checks the records against Git before continuing.

本地合并成功后，工作树资源记录的 `local_merge` 只保存参与合并的工作提交 `head` 和目标分支的结果提交 `commit`。后续交付检查确认工作提交未变，且结果提交仍在目标分支历史中；普通 merge 也可直接用提交历史核验。复用工作树时移除这份记录。

After a local merge succeeds, the worktree resource record's `local_merge` field stores only the source commit (`head`) and the result commit on the target branch (`commit`). Delivery checks confirm that the source has not changed and that the target history contains the result. A normal merge can also be verified from commit history. Worktree reuse removes this record.

squash 修改目标工作区前，先保存 `head`、合并前目标提交 `before`、预期结果 `tree` 和提交标题 `message`。中断后按这些信息核对 Git；确认结果后，将临时记录替换为两个提交 hash。

Before squash changes the target checkout, it stores `head`, the previous target commit (`before`), the expected result tree (`tree`) and the commit title (`message`). A retry checks Git against this plan. Once confirmed, the two commit hashes replace the plan.

专用工作树在操作 Git 前，将准备意图保存到 `storage.json` 中对应 UUID 的 `preparation` 字段，同时保存 Issue 编号、工作分支、目标分支和起始提交点。复用工作树时也保存原释放记录。再次执行 `gidd issue --file <合同路径>` 时，按 Issue 编号找到同一工作区，核对 Git 现场并补做未完成操作。记录与实际状态不一致时停止，不扫描系统临时目录，也不自动恢复其他任务。

Before Git changes, dedicated worktree preparation saves its intent in the corresponding UUID record's `preparation` field in `storage.json`, with the Issue number, working branch, target branch and starting commit. Reuse also saves the previous release record. Repeating `gidd issue --file <contract.toml>` finds the same workspace by Issue number, checks its actual Git state and completes unfinished operations. Inconsistent state stops preparation. Commands do not scan system temporary directories or resume other tasks automatically.

创建 Issue 前，`create-pending.json` 保存请求 ID、合同绝对路径、内容校验值和合同快照。阶段依次为 `planned`、`creating`、`created`、`ready`。收到 Issue 编号后，先保存编号，再登记任务；完成后保留最近一次请求。合同路径和内容相同的请求重试时，沿用已确认的编号，不再次创建 Issue。未完成的创建请求会阻止其他创建请求覆盖它。

Before creating an Issue, `create-pending.json` saves the request ID, absolute contract path, content hash and contract snapshot. Its phases are `planned`, `creating`, `created` and `ready`. After receiving an Issue number, the command saves that number before task registration; completion retains the latest request. A request with the same contract path and contents uses the confirmed number without creating another Issue. An unfinished creation request prevents another request from replacing its record.

已有编号时，优先用 `gidd issue --file <合同路径>` 继续。准备成功后，匹配的已确认创建记录标记为 `ready`，可以开始下一次创建。创建结果不明时先核对交付仓库；记录不能证明远端没有创建 Issue，命令不会自动重复提交创建请求。只有确认远端结果后，才可人工移除这份创建记录。

With a known number, use `gidd issue --file <contract.toml>` to continue. Successful preparation marks the matching confirmed creation record `ready`, so a new creation request can start. An unknown creation result requires checking the delivery repository first. The record cannot prove that no remote Issue was created; the command does not automatically repeat the creation request. Remove this creation record manually only after confirming the remote result.



PR 推送前，任务保存接收分支和待推送提交，上次确认的提交保留在 `published_head`。中断后重试 `gidd <任务编号>.push`。若报告 `delivery_push_unconfirmed`，请用托管平台的活动记录或推送日志核实分支更新来源。只有确认本任务完成了该次推送，才执行 `gidd <任务编号>.push --confirm <完整提交号>`。该命令只确认所列提交。若工作区已有新提交，请再执行一次普通推送。

Before a PR push, the task records the receiving branch and intended commit. It keeps the last confirmed commit in `published_head`. After an interruption, retry `gidd <issue-number>.push`. If it reports `delivery_push_unconfirmed`, verify the source of the branch update in the hosting service activity or push logs. Once you confirm that this task made the update, run `gidd <issue-number>.push --confirm <full-commit-id>`. This confirms only that commit. Run the normal push again to publish later commits.

任务账号记录只包含登录名。`gh/` 保存仓库的 gh 配置，由 `gh.auth` 创建，任务清理时保留。凭据由 gh 管理，不写入任务记录。

Task account records contain only login names. `gh.auth` creates `gh/` for repository-specific gh configuration; task cleanup retains it. gh manages credentials, which are not written to task records.

登录后可执行 `gidd gh.auth.git`，让本仓库 Git 的 HTTPS 操作使用该仓库的 gh 授权。它替换所选推送远端主机的仓库级凭据助手，关联工作树共用主仓库的账号配置。全局 Git 配置和提交署名保持原值；SSH 远端仍使用 SSH 授权。

After login, run `gidd gh.auth.git` to use this repository's gh credentials for Git HTTPS operations. It replaces the repository-level credential helpers for the selected push remote's host. Linked worktrees share the main repository's account configuration. Global Git configuration and commit identity retain their values. SSH remotes continue to use SSH authentication.

创建或登记 Issue 时，命令将标题和正文副本保存为 `<Issue编号>/issue.md`。重复准备会保留已有副本；本地副本与 GitHub Issue 不会自动同步。通过 `--file` 提供的草稿由调用者管理，创建命令不会修改或删除它。

Creating or registering an Issue saves its title and body to `<Issue编号>/issue.md`. Repeated preparation retains the existing copy. The local copy and GitHub Issue do not synchronize automatically. The caller manages the draft supplied with `--file`; the creation command does not modify or delete it.

尚未保存准备意图且未分配工作区时，`<Issue编号>.cleanup` 撤销未准备的任务登记，删除 Issue 编号目录。若匹配的创建记录已确认该 Issue，则将它标记为 `ready`，可以开始下一次创建。GitHub 上的 Issue 保留。

Before a preparation intent or workspace allocation exists, `<Issue编号>.cleanup` removes the unprepared task registration and its numbered directory. If the matching creation record confirms that Issue, cleanup marks it `ready` so a new creation request can start. The GitHub Issue remains.

已保存准备意图后中断时，`<Issue编号>.cleanup` 可以撤销未完成的工作区准备，保留任务和 Issue 副本。新建工作树仅在没有用户文件或修改时移除；复用工作树恢复原释放状态。资源不安全时停止。修复后，再次执行 `gidd issue --file <合同路径>` 继续准备。

After an interruption with a saved preparation intent, `<Issue编号>.cleanup` can undo unfinished workspace preparation and retain the task and Issue copy. It removes a new worktree only when no user files or changes are present, or restores a reused worktree to its previous released state. Unsafe resources stop cleanup. After repairs, repeat `gidd issue --file <contract.toml>` to resume preparation.

交付完成后，`<Issue编号>.cleanup` 成功时删除整个 Issue 编号目录，包括文本副本和其中的临时文件。专用工作树及其释放记录保留，供后续检查、移除或复用。cleanup 不删除远端 Issue；编号目录之外的草稿由调用者清理。

After delivery, successful `<Issue编号>.cleanup` deletes the entire Issue directory, including its text copy and temporary files. Dedicated worktrees and their release records remain available for inspection, removal or reuse. Cleanup retains the remote Issue; the caller removes drafts outside the numbered directory.

登录账号或登记任务时，GIDD 按需创建数据目录和说明文件。已有配置和记录会保留。

GIDD creates the data directory and its notice when authorizing an account or registering a task. It retains existing configuration and records.

仓库改名、搬移或数据损坏时，根据诊断报告人工检查目录和 Git 关联。修复后，重新运行 `gidd doctor`。需要移除本地数据时，先阅读数据目录内的 `README.md`，按其中的安全移除步骤处理。

After a repository rename, move or data damage, inspect the directories and Git links identified in the diagnostic report. After repairs, run `gidd doctor` again. Before removing local data, read the `README.md` in the data directory and follow its removal procedure.
