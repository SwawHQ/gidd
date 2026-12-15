---
name: gidd
description: 自带 git、gh、bun/node 准备。为 Issue 驱动（本地或 GitHub 的）、安全并行（worktree）、多 Agent/跨会话接力协作，以及 clone、push、Issue、PR、Release 等日常操作，提供整套工具与工作流环境。
license: MIT
---

技能安装目录应存在`tools.ensure.cmd`、`gidd.cmd`命令入口。

## 可用的命令工具
```
tools.ensure help  #工具准备
#例如：
tools.ensure.cmd gh   [--check | --force]  #准备、检查或重新安装 gh

gidd help  #提供的功能总入口
#例如：
gidd gh auth login  #登录 GitHub 账号
gidd node [参数...]  #运行已准备的 Node.js
```

## 可用的开发模式

检查环境：在目标仓库中调用`gidd doctor --offline`，如有问题，按提示修缮。

查询已有任务：`gidd task`

新建空白任务：`gidd task.new`，取得任务编号与任务目录。

查看任务涉及的步骤/授权约定并有序推进：`gidd <任务编号>.steps`

任务完整信息：`gidd <任务编号>`


## 特性

配置、任务登记、worktree 等仓库关联资源会保存在`<目标仓库>.gidd/`

任务登记难以自动追踪完整状态，用户或 Agent 可使用`gidd <任务编号>.note ["<text>"]`查看/记录笔记，或自己按记忆、工作区现状、对话上下文……查明

git、gh、bun/node、全局配置等关联资源会保存在`~/.agents/skills.tools/gidd/`

## 其他参考

- [安装与更新](../../skills/gidd/references/install.md)：安装位置、工具准备和版本核对。
- [GIDD 术语](../../skills/gidd/references/glossary.md)：任务、合同、工作区和交付用词。
- [命令与参数](../../skills/gidd/references/gidd.help.zh-CN.md)：任务、交付和工具命令。
- [工具准备参数](../../skills/gidd/references/tools.ensure.help.zh-CN.md)：准备、检查和修复工具。
- [本地数据目录](../../skills/gidd/references/data.md)：任务记录、工作树、恢复与清理。
- [卸载与清理](../../skills/gidd/references/disable.md)：技能、共享工具和本地数据的移除说明。
