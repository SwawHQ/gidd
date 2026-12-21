---
name: gidd
description: 自带 Git、GitHub CLI 与 Node.js/Bun 准备。可处理 clone、push、Issue、PR、Release 等日常操作，以及需要组合这些操作来完成的 12 种任务流，例如：1-先厘清需求和验收条件，建立明确的 GitHub Issue 的；2-建立本地 Issue 或领取 GitHub Issue，按其内容进行开发和验收交付的；3-要求使用分支和专用工作区，并行开发后，走明确合并流程的；4-要求走线上 PR 合并流程的；5-基于 Fork，为开源项目创建 PR 的……多数步骤已提供自动化操作命令；每个步骤（包括 merge 冲突等错误处理）是否自动执行，用户均可单独授权；除了具体的 Git/GitHub 任务，当用户要求规范/留痕/可审计（记录 Issue、使用 PR 合并可满足），或要求与别的 Agent 交叉协作、能互相评审时（例如只提 PR 让别的 Agent 审查），本技能一样适用（甚至更有价值）。
license: MIT
metadata:
  repository: https://github.com/SwawHQ/gidd
---

技能安装目录应存在`tools.ensure.cmd`、`gidd.cmd`命令入口。

## 可用的命令工具

> 可用于 Git/GitHub 日常操作

```
tools.ensure.cmd help  #工具准备
#例如：
tools.ensure.cmd gh   [--check | --force]  #准备、检查或重新安装 gh

gidd help  #提供的功能总入口
#例如：
gidd gh auth login  #登录 GitHub 账号
gidd node [参数...]  #运行已准备的 Node.js
```

## 可用的任务流模板

运行 `gidd task.flow.helper`，或参考 [references/flow/](../../skills/gidd/references/flow/)。

## 任务流模式使用方法

> 命令工具借用、Git/GitHub 日常的分步操作，可以无需建立任务

检查环境：在目标仓库中调用`gidd doctor --offline`，如有问题，按提示修缮。

查询已有任务：`gidd task`

新建空白任务：`gidd task.new`，取得任务编号与任务目录。

查看任务涉及的步骤/授权约定并有序推进：`gidd <任务编号>.steps`，例如会提示完善任务流、`issue.md`。

任务完整信息：`gidd <任务编号>`



## 特性

配置、任务登记、worktree 等仓库关联资源会保存在`<目标仓库>.gidd/`

任务登记难以自动追踪完整状态，用户或 Agent 可使用`gidd <任务编号>.note ["<text>"]`查看/记录笔记，或自己按记忆、工作区现状、对话上下文……查明

git、gh、bun/node、全局配置等关联资源会保存在`~/.agents/skills.tools/gidd/`

## 其他参考

- [安装与维护](../../skills/gidd/references/install.zh-CN.md)：安装、更新与卸载。
- [任务管理](../../skills/gidd/references/data.zh-CN.md)：任务流、交付、恢复与清理。
- [命令与参数](../../skills/gidd/references/gidd.help.zh-CN.md)
- [工具准备](../../skills/gidd/references/tools.ensure.help.zh-CN.md)
