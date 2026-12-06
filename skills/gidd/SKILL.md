---
name: gidd
description: 基于 Git Worktree、GitHub Issue 为要求可审计（过程留痕）、外包式（先立验收契约再开发）、多任务安全并行、流水线式协作的开发，提供任务登记、工作区管理/交付等工具，自带 git、gh（GitHub CLI）、bun/node 准备；适用于 Git/GitHub 操作-如 clone、Issue、PR、Release 或提及 gidd 时。
license: MIT
---

## 准备

技能安装目录应存在 `gidd.cmd` 命令入口。首次使用时，先运行同目录的 `tools.ensure.cmd` 准备工具，再执行 `gidd doctor --offline` 检查本地环境。

## 术语

任务目标分支（`target.branch`）：登记任务时，目标仓库主工作区检出的分支。

## 新建任务

按需要的交付模式，选择任务合同模板：

- 在主工作区的任务目标分支上直接开发、提交：`references/contract/direct-commit.toml`
- 从任务目标分支建立专用工作分支和 worktree（支持并发开发），开发后在本地合并回任务目标分支：`references/contract/direct-merge.toml`
- 从任务目标分支建立专用工作分支和 worktree，开发后推送工作分支，通过 PR 合并到与任务目标分支同名的远端分支：`references/contract/pr-merge.toml`


填写、新建带注释的任务合同 TOML（不要直接改合同模板，在别处建立）。


`gidd issue --file <合同路径>`  #新建或关联 Issue，登记任务并返回编号和工作区路径

`gidd <任务编号>.commands`  #查询可用的命令

按已登记任务合同中的 `steps` 和各步骤的授权约定执行。



## 任务继续

`gidd task`  #列出当前目标仓库已登记、尚未清理的任务及其编号
`gidd <任务编号>`  #打印任务详情

## 特性

gh 账号，则需在仓库中执行一次`gidd gh.auth`请求单独指定授权

gh 配置、任务登记、worktree 等仓库关联资源会保存在`<目标仓库>.gidd/`

git、gh（GitHub CLI）、bun/node、全局配置等关联资源会保存在`~/.agents/skills.tools/gidd/`

## 详细帮助

`path/to/gidd/gidd help`

`path/to/gidd/tools.ensure help`

- [命令与参数](references/gidd.help.zh-CN.md)：任务、交付和工具命令。
- [工具准备参数](references/tools.ensure.help.zh-CN.md)：准备、检查和修复工具。
- [本地数据目录](references/data.md)：任务记录、工作树、恢复与清理。
- [卸载与清理](references/disable.md)：技能、共享工具和本地数据的移除说明。
