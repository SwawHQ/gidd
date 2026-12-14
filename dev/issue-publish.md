# 仅发布 GitHub Issue

本方案供下一轮开发讨论。当前十份合同模板保持不变。

## 交付约定

需求提出者使用 `github-issue.publish.toml` 新建一条 GitHub Issue。GIDD 核对发布结果，返回编号和链接。发布者归档本地任务，保留开放的 Issue。开发者另建任务，选用 `github-issue.pull.*` 合同，填写该 Issue 的编号并拉取需求。

例如，任务 `003` 发布 Issue `#101`。归档 `003` 后，同一仓库副本中的任务 `004` 可以关联 `#101`。两个任务的合同和授权各自独立。无需使用 `task.new --replace`。其他仓库副本仍需由协作者自行协调领取。

## 合同与命令

建议使用 `workspace = "none"`，省略 `push_from`。保留 `target.repository` 和 `target.branch`，按现有仓库约定解析 GitHub 远端。任务不占用主工作区、工作分支或远端接收分支。允许指定 `github.account`。首版只新建 Issue，不接受更新已有 Issue 的请求。

| 固定步骤 | 执行约定 |
| --- | --- |
| `issue_write` | 编写本地 `issue.md`，列出需求与验收项。 |
| `issue_confirm` | 按约定确认将要发布的标题和正文。 |
| `issue_push` | 运行 `.issue.push`。核对仓库、账号和原请求。发布成功后返回 Issue 编号、URL 和 `.cleanup` 提示。 |
| `cleanup` | 核对本地需求与发布时的副本。保留未确认的本地差异。归档成功后释放本地登记。 |

各步沿用 `authorization` 和 `before`。`.steps` 保持只读。拒绝准备工作区、推送代码、创建或合并 PR、关闭 Issue 等合同外操作。发布成功后再次执行 `.issue.push` 只返回原发布结果。若本地内容已变化，提示差异，禁止自动更新远端。

## 中断与恢复

复用 [创建请求记录](../skills/gidd/scripts.js/shared/create-pending.mjs)，不增加开发进度字段。

- `planned` 表示请求尚未发出。重试前核对合同、仓库、账号和待发布内容。
- `creating` 表示结果不明。暂停发布与清理。由用户核对 GitHub 后提供原 Issue 编号。建议仅在原任务恢复时允许补填 `github.issue.number`，再运行 `.issue.push`。核对原请求、仓库、作者、编号和发布内容，只补登记。证据不足时保留记录，禁止重发。
- `created` 表示已取得编号。重试时按原请求补齐本地登记和同步基准，保留此后编辑的 `issue.md`。
- `ready` 表示登记完成。清理中断后重试 `.cleanup`，不得再次创建或关闭 Issue。

## 实现与验收

1. 在 [合同校验](../skills/gidd/scripts.js/shared/task-contract.mjs) 中按工作区和完整步骤识别模式。无 `push_from` 时仍需解析 GitHub 仓库。检查缺步、乱序、普通新建时填写已有编号及不适用的 Git 字段。
2. 在 [任务登记](../skills/gidd/scripts.js/shared/task-registration.mjs) 中分开处理 GitHub 身份核对与开发分支占用。用已有任务占用主工作区的临时仓库验证发布不会修改工作区、索引、分支或提交。
3. 在 [Issue 入口](../skills/gidd/scripts.js/operations/issue/index.mjs) 中区分首次发布、恢复和已发布重试。模拟请求发出后响应丢失、已取得编号但登记失败、远端或账号改变。核实同一发布请求只创建一条 Issue，且不会进入更新路径。
4. 在 [清理入口](../skills/gidd/scripts.js/operations/task.mjs) 中区分已交付的发布任务与撤销的未准备任务。归档保留合同、参考偏好、笔记及 Issue 编号和 URL。验证差异确认、清理重试和后续任务领取，确认远端 Issue 始终开放。
