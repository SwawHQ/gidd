# GIDD 操作清单

以下路径相对 `skills/gidd/scripts.js/`。任务流模板和 Schema 在 [references/flow/](../skills/gidd/references/flow/)。

## 模块归属

- `commands/` 是 CLI 入口，解析参数、调用操作、返回命令结果。
- `operations/` 组织具体操作，决定执行哪些检查、何时写入、如何核验结果及恢复中断的操作。
- `shared/` 提供共用能力，包括任务流校验、工作树记录、分支占用检查、Git 和 GitHub 调用。

`shared/` 不能导入 `operations/` 或命令入口。`operations/` 不能导入命令入口。一个操作需要复用另一个操作时，直接调用函数，传入当前命令持有的仓库锁。取得锁的调用方负责释放锁。

## 根据任务流选择操作

[task-flow.mjs](../skills/gidd/scripts.js/shared/task-flow.mjs) 校验 `workspace`、`push_from` 和完整的步骤顺序。模板文件名不参与判断。登记后须核对任务流和登记记录，不能因用户改写任务流而改用另一种操作。

| 步骤 | 执行方式 |
|---|---|
| `issue_write`、`issue_confirm` | 执行者编写、核对本地需求文件并取得约定的确认 |
| `issue_pull` | `.issue.pull` 拉取 Issue 的任务流指定的 GitHub Issue，执行者再按 `issue_confirm` 核对内容 |
| `issue_push` | `.issue.push` 根据已有绑定和创建记录决定新建、更新或恢复原请求 |
| `workspace_prepare` | `.workspace.prepare` 根据 `workspace` 准备主工作区或专用工作区 |
| `development`、`internal_acceptance`、`add`、`commit` | 执行者开发、按验收项自检、暂存和提交 |
| `direct_merge`、`pr_merge`、`push` | `.merge`、`.push` 的具体操作见下表 |
| `pr_write`、`pr_confirm` | 执行者编写任务目录的 `pr.md`，与用户核对内容和源、目标分支 |
| `pr_ready` | `.pr-create --ready <PR编号>` 仅将本任务已登记的草稿标记为可审查 |
| `pr_create`、`target_sync`、`close_issue` | 分别使用 `.pr-create`、`.target-sync`、`.close-issue` |
| `cleanup` | `.cleanup` 根据实际占用和交付结果清理 |

查询任务、记录笔记、设置参考偏好、核对需求和放弃待接替任务等命令可以独立使用。无需为每个命令增加任务流步骤。

[steps.mjs](../skills/gidd/scripts.js/shared/flow/steps.mjs) 中的 `deliveryOperations` 根据已校验的任务流选择合并和推送操作。选定操作后，检查失败即停止。禁止改用其他操作重试。

| 任务流中的约定 | 操作 | 关键检查 |
|---|---|---|
| `direct_merge` | [mergeLocal](../skills/gidd/scripts.js/operations/merge.mjs) | 实际修改任务目标分支前核对占用。压缩合并中断后核对原提交和结果树 |
| `pr_merge` | [mergePr](../skills/gidd/scripts.js/operations/merge.mjs) | 工作分支最新提交须与已发布提交一致，核对 PR 归属和合并结果 |
| `push` 从 `target` 推送，主工作区直接提交 | [pushTarget](../skills/gidd/scripts.js/operations/push.mjs) | 核对推送地址及接收分支，禁止强制推送 |
| `direct_merge` 后从 `target` 推送 | [pushMergedTarget](../skills/gidd/scripts.js/operations/push.mjs) | 先核对工作分支最新提交的合并结果，再调用 `pushTarget` |
| `push` 从 `work` 推送 PR 源分支 | [pushPrSource](../skills/gidd/scripts.js/operations/push.mjs) | 核对远端旧提交，写入前记录 `pending_push`。中断后只能确认原请求中的提交 |

[`.steps` 提示](../skills/gidd/scripts.js/operations/steps.mjs) 只依据本地任务流、需求文件、登记记录和工作区信息生成。查询不访问 GitHub，也不更新同步基准。顶层 `hint` 说明当前可核实的情况。任务流为空或缺失时才给出 `next`，任务流有误时用 `helper` 提供参考。

`stepsWithCommands` 为 `issue_write` 提供 `.issue.helper`，为 `issue_confirm` 提供 `.issue.check`。两条命令均只读本地数据。`helper` 和 `check` 字段提供辅助命令，手工步骤仍需按任务流执行。执行者结合对话和实际工作核对进度，按 `before`、`authorization` 和 `error_authorization` 处理检查与授权。GIDD 不从文件格式或命令顺序推断步骤是否完成。

`push_from` 选择本地推送来源。`git.push_branch` 选择远端接收分支。例如，工作分支合入 `main` 后将 `main` 推送至远端的 `release` 分支，任务流使用 `push_from = "target"` 和 `git.push_branch = "release"`。

## GitHub 账号与 Git 凭据

GitHub 任务每次按任务流的 `github.account` 选择账号（`source = "flow"`）。省略时使用 gh 默认账号（`source = "gh_default"`）。登记时将核验过的登录名写入 `state.json` 的 `github_account`。后续操作只用该字段核对身份，账号不一致时停止。

`.steps` 只显示任务流约定和已登记的账号信息。`gidd doctor` 检查 gh 默认账号。`gidd <任务编号>.doctor` 检查任务流和远端约定。对 GitHub 任务流，联网时还要核验任务账号并通过 GitHub API 读取仓库信息。诊断不发起登录。

`gidd <任务编号>.gh.auth` 独立于任务流步骤。它沿用 gh 的配置，优先在线核验已有凭据。缺少凭据时才引导用户在浏览器中登录，随后核验刚登录的账号。登录名与任务流或登记记录不符时停止。登录可能改变该主机的 gh 活动账号。环境令牌冲突时不自动切换账号。

`git.credential_provider` 默认为 `native`。仅 GitHub 任务流选用 `gh` 时，Git HTTPS 操作才在当前进程中临时使用任务账号。保留仓库和全局 Git 配置。SSH 沿用 Git 配置。

除 `github-issue.pr-create` 外，GitHub 任务按 `target.branch` 的远端配置解析 API 仓库，使用推送地址对应的仓库。省略 `push_from` 时仍要核验 GitHub 账号和仓库，但不检查远端接收分支的占用。只有需要开发工作区的任务才校验起始提交。

[GitHub 账号测试](../tests/gh.test.mjs)使用内置任务流模板 `github-issue.publish.toml`，验证主工作区已被其他任务占用时的登记准备、步骤提示、账号核验和诊断。

## GitHub Issue 的创建、关联和同步

[操作入口](../skills/gidd/scripts.js/operations/issue/index.mjs) 读取任务流，取得仓库锁。它把同一把锁传给后续操作，等操作结束后释放。四种 `local-issue.*` 模式直接进入 [本地工作区准备](../skills/gidd/scripts.js/operations/workspace/prepare-local.mjs)。

仅发布 Issue 的任务流 `github-issue.publish.toml` 使用 `workspace = "none"`。[publication.mjs](../skills/gidd/scripts.js/operations/issue/publication.mjs) 处理新建、补登记和返回原发布结果。该任务流不允许更新 Issue。发布后可直接归档。

`commit-push`、`merge-push` 和 `pr-merge` 三种 GitHub 交付方式各有一份 `github-issue.publish.<交付方式>.toml` 和一份 `github-issue.pull.<交付方式>.toml`。两份模板共用 `schema/github-issue.<交付方式>.json`，登记时使用同一个 `delivery.mode`。例如两个 `pr-merge` 模板都登记为 `github-issue.pr-merge`。

[社区 PR 模板](../skills/gidd/references/flow/github-issue.pull.pr-create.toml) 只支持拉取已有 Issue。登记模式为 `github-issue.pr-create`。

- `github.repository` 与 `git.fetch_url` 指向同一上游仓库。Issue 和 PR 都属于该仓库。`git.push_url` 指向上游或同一 Fork 网络中的已有仓库。工作分支直接推送到该地址。
- [准备工作区](../skills/gidd/scripts.js/operations/workspace/prepare-github.mjs) 时，`target.branch` 只指定上游 PR 目标分支。用 `git.fetch_branch` 或默认的 `target.branch` 取得起始提交。重试沿用 `preparation.start_commit`。无需检出或更新本地同名分支。
- [PR 操作](../skills/gidd/scripts.js/shared/pull-requests.mjs) 核对仓库、分支、提交、作者和 `pr.md`。创建响应丢失时，重试 `.pr-create` 登记原 PR 编号。单独执行 `pr_ready` 后保留工作区，供审查期间继续提交。

同步方向由任务流中的步骤顺序决定。发布流程使用 `issue_write → issue_confirm → issue_push`，包括指定已有编号的更新和创建恢复。拉取流程使用 `issue_pull → issue_confirm`，必须填写 `github.issue.number`，禁止 `.issue.push`。首次拉取必须执行 `.issue.pull`。

拉取 Issue 的任务流下，`.issue.pull` 成功后写入 `issue_sync.pulled = true`，包括本地和远端内容已相同的情况。后续 `.issue.compare --sync` 保留该标记。发布 Issue 的任务流生成的同步基准只记录内容和绑定，切换到拉取 Issue 的任务流时仍须显式拉取。

远端正文为空时，两类任务流都保留本地副本和同步基准。`.issue.compare` 只提示处理方式。`.issue.pull`、`.issue.compare --sync` 和准备工作区时从 GitHub 写入本地副本的操作会返回 `issue_body_required`。发布 Issue 的任务流仍可按原有差异确认规则执行 `.issue.push`，用有效的本地需求恢复远端正文。

首次准备工作区和恢复未完成的准备时，GIDD 核对本地副本、远端 Issue 和同步基准。若需求有变，返回 `issue_pull_required`，保留 `preparation` 供重试。工作树已分配时，`.cleanup` 可以释放准备时的临时 Git 引用。若清理失败，拉取任务仍保留 `preparation`，恢复时须重新核对 Issue。工作区准备完成后，重复运行 `.workspace.prepare` 只核对本地信息。

| 入口和条件 | 操作 |
|---|---|
| `.issue.push`，未关联 Issue | [creation.mjs](../skills/gidd/scripts.js/operations/issue/creation.mjs) 先核对创建记录，再决定是否提交创建请求。创建成功后登记 Issue 编号和本次提交的需求内容 |
| `.workspace.prepare`，任务流指定了已有 Issue | [registration.mjs](../skills/gidd/scripts.js/operations/issue/registration.mjs) 核对仓库、Issue 和分支占用，完成登记。工作区准备失败后可沿用原登记重试 |
| `.issue.helper` | [helper.mjs](../skills/gidd/scripts.js/operations/issue/helper.mjs) 按任务流步骤匹配模板，沿用任务流参考偏好。合并当前任务目录和归档目录中的候选文件，再按修改时间或归档时间取最近 3 份。可选模板名只改变筛选范围 |
| `.issue.check` | [steps.mjs](../skills/gidd/scripts.js/operations/steps.mjs) 与 `.steps` 共用本地需求检查和提示。仅 `.issue.check` 输出格式信息 |
| `.issue.compare`、`.issue.pull`、已关联 Issue 的 `.issue.push` | [sync.mjs](../skills/gidd/scripts.js/operations/issue/sync.mjs) 比较本地文件、远端内容和上次同步基准。检查默认只读，`--sync` 只执行安全的同步。推送只写入有变化的字段，回读核对后才更新基准 |

创建请求保存在 `<repo>.gidd/create-pending.json`。处于 `planned` 时尚未发出请求。处于 `creating` 时无法确定 GitHub 是否已创建 Issue，禁止直接重发。若已在 GitHub 找到原 Issue，在原任务流中填写 `github.issue.number`，运行 `.workspace.prepare` 核对并恢复登记。

处于 `created` 时已有 GitHub 返回的编号。重试时用原请求的内容恢复同步基准，保留用户后来修改的 `issue.md`。完成登记后将创建记录设为 `ready`。

## 清理和恢复

1. 先识别未准备、准备中和清理中断的登记。远端创建结果不明时，先核对原请求。
2. 主工作区保留用户文件和暂存内容。专用工作区须核对实际工作分支、工作区状态和交付结果。
3. `local-issue.merge-push` 核对远端接收分支是否包含本次合并结果。`github-issue.merge-push` 还要求远端包含当前任务目标分支的最新提交。
4. `pr-merge` 任务在 PR 已合并且本地任务目标分支包含合并结果后，才可清理对应工作分支。删除远端源分支时须再次核对提交。
5. [工作树清理](../skills/gidd/scripts.js/operations/worktree/cleanup.mjs) 在分离工作树前保存 `cleanup`。工作树释放后，若活动任务仍引用该工作树，禁止复用。
6. 清理已交付任务或有接替任务的旧任务时，保留当时的本地 `issue.md`。归档沿用 [task-records.mjs](../skills/gidd/scripts.js/shared/task-records.mjs) 的文件清单。过期清理先删除需求和笔记，再删除登记记录，最后删除任务流，以便中断后重试。

## 新增任务流模板

1. 列出需求来源、工作区、交付终点和清理时须保留的资源。选择已有步骤。只有需要新的行为时才增加操作。
2. 更新模板和 Schema。若两种方案有相同的工作区、推送来源和步骤顺序，先为任务流校验增加明确的区分条件。
3. 核对登记、步骤提示、执行、交付核验和清理是否使用一致的约定。区分用户填写的 Issue 编号与创建请求恢复时确认的编号。
4. 在 [任务流测试](../tests/task-flow.test.mjs) 中登记预期操作。用临时仓库验证正常交付、拒绝错误操作、中断重试和清理。

仅发布任务的中断恢复与验收场景见[仅发布 GitHub Issue](issue-publish.md)。
