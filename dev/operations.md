# GIDD 操作清单

以下路径相对 `skills/gidd/scripts.js/`。任务流模板与 Schema 见 [references/flow/](../skills/gidd/references/flow/)，用户侧规则见 [data.zh-CN.md](../skills/gidd/references/data.zh-CN.md)。

## 模块分层与锁规则

- `commands/`：CLI 入口，负责解析参数、调用操作并返回结果。
- `operations/`：业务操作，负责前置检查、写入、结果核验与中断恢复。
- `shared/`：共用能力，包括任务流校验、工作树记录、分支占用检查、Git 与 GitHub 调用。

依赖单向约束：`shared/` 不能导入 `operations/` 或 `commands/`；`operations/` 不能导入 `commands/`。操作之间复用时直接调用函数并传入当前仓库锁，由取得锁的调用方负责释放。

## 操作与源码映射

[task-flow.mjs](../skills/gidd/scripts.js/shared/task-flow.mjs) 按 `workspace`、`push_from` 与完整步骤序列识别任务流模式（不依据模板文件名）。[steps.mjs](../skills/gidd/scripts.js/shared/flow/steps.mjs) 的 `deliveryOperations` 据此选定交付操作；选定后检查失败即停止，禁止改用其他操作重试。

| 场景 / 步骤 | 对应模块 |
| --- | --- |
| 本地任务工作区准备（`local-issue.*`） | [workspace/prepare-local.mjs](../skills/gidd/scripts.js/operations/workspace/prepare-local.mjs) |
| GitHub 任务工作区准备（含 `pr-create`） | [workspace/prepare-github.mjs](../skills/gidd/scripts.js/operations/workspace/prepare-github.mjs) |
| Issue 操作总入口与加锁 | [issue/index.mjs](../skills/gidd/scripts.js/operations/issue/index.mjs) |
| 仅发布 Issue（`github-issue.publish.toml`） | [issue/publication.mjs](../skills/gidd/scripts.js/operations/issue/publication.mjs) |
| 首次创建 Issue / 登记已有 Issue | [issue/creation.mjs](../skills/gidd/scripts.js/operations/issue/creation.mjs)、[issue/registration.mjs](../skills/gidd/scripts.js/operations/issue/registration.mjs) |
| Issue 比较、拉取、更新与编写提示 | [issue/sync.mjs](../skills/gidd/scripts.js/operations/issue/sync.mjs)、[issue/helper.mjs](../skills/gidd/scripts.js/operations/issue/helper.mjs) |
| 步骤提示与本地需求格式检查（`.steps` / `.issue.check`） | [operations/steps.mjs](../skills/gidd/scripts.js/operations/steps.mjs) |
| 本地合并与 PR 合并（`direct_merge` / `pr_merge`） | [operations/merge.mjs](../skills/gidd/scripts.js/operations/merge.mjs) |
| 推送目标分支或 PR 源分支（`push`） | [operations/push.mjs](../skills/gidd/scripts.js/operations/push.mjs) |
| PR 草稿创建、标记可审与恢复 | [shared/pull-requests.mjs](../skills/gidd/scripts.js/shared/pull-requests.mjs) |
| 工作树释放与任务归档 | [worktree/cleanup.mjs](../skills/gidd/scripts.js/operations/worktree/cleanup.mjs)、[shared/task-records.mjs](../skills/gidd/scripts.js/shared/task-records.mjs) |

## 跨模块红线

1. **只读提示不猜进度**：`.steps` 与 `.issue.check` 仅读本地数据、不访问 GitHub，也不从文件格式或命令历史推断步骤已完成；任务流为空或缺失时才输出 `next`，有误时输出 `helper`。
2. **登记后锁定约定**：登记后须以 `state.json` 记录的任务流哈希和 `github_account` 为准，修改 `flow.toml` 不能改用其他操作或切换账号；独立查询/笔记/参考/放弃命令不计入任务流步骤。
3. **凭据不改写全局配置**：仅 GitHub 任务流显式设 `git.credential_provider = "gh"` 时，在当前进程内为 HTTPS 临时使用任务账号；`gh.auth` 独立于步骤，环境令牌冲突时不自动切账号。
4. **创建请求防重发**：`<repo>.gidd/create-pending.json` 按 `planned → creating → created → ready` 流转。处于 `creating` 时禁止直接重发请求，须核对远端并在原任务流补填 `github.issue.number` 后恢复；处于 `created` 时用原请求内容恢复同步基准并保留本地后续编辑。
5. **发布/拉取模式共用交付名**：`commit-push`、`merge-push`、`pr-merge` 的 `publish` 与 `pull` 模板共用同一个 Schema 和 `delivery.mode`（如 `github-issue.pr-merge`），同步方向仅由步骤序列区分。

## 新增任务流模板

1. 明确需求来源、工作区、交付终点和清理保留项；优先复用已有步骤，确需新行为时再增操作。
2. 更新模板和 Schema；若新方案与既有方案共享相同工作区、推送来源和步骤顺序，须先增加明确区分条件。
3. 核对登记、步骤提示、执行、交付核验与清理使用一致约定，区分用户填写与创建恢复确认的 Issue 编号。
4. 在 [task-flow.test.mjs](../tests/task-flow.test.mjs) 补充预期操作，并用临时仓库验证正常交付、拒绝越界操作、中断重试与清理。

仅发布任务的中断恢复与验收场景见 [仅发布 GitHub Issue](issue-publish.md)。
