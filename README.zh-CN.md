# GIDD

[GitHub](https://github.com/SwawHQ) · [English](README.md)

一个面向 AI Agent 的 Git Issue-Driven Development (GIDD) 技能，旨在让 Agent 的开发过程更加规范、可控、可追溯，并支持并行开发与多 Agent 协作。

它以 Issue 为核心，通过分支、专用工作区、PR 等机制，组织从需求澄清到开发、验证、审查、交付的完整流程。

## 主要能力

- **环境配置**：能自动准备 Git、GitHub CLI、Node.js/Bun。
- **基础操作**：支持 clone、push、Issue、PR、Release 等日常操作。
- **任务流**：内置 12 种组合任务流，覆盖需求澄清、任务认领、并行开发、PR 合并、开源项目贡献等场景。
- **可控自动化**：大多数步骤均提供自动化命令，可针对每个步骤独立授权 Agent 自动执行，包括合并冲突等异常处理。

## 由此自然实现

- **流程追溯与事后核验**：通过 Issue、PR 等记录开发过程和交付结果。
- **并行开发**：通过工作分支和专用工作区（worktree）隔离不同任务。
- **多 Agent 协作与互相评审**：例如由一个 Agent 完成开发并提交 PR，另一个 Agent 负责代码审查。


## 如何使用

与 AI Agent 对话，例如：

> 用 GIDD 克隆 XXX 仓库<br>
> 请并行处理 XXX 开发需求<br>
> 对 XXX 需求，建立 GitHub Issue，然后着手推进<br>
> 检查当前仓库，提交 GitHub Issue<br>
> 检查未处理的 GitHub Issue，领取一个，着手推进

GIDD 会引导 Agent：

1. **检查环境** 运行 `gidd doctor --offline` 检查本地环境，按需与用户确认 Git 提交署名。涉及 GitHub 时，另行核对账号和权限
2. **直接执行或新建任务** 只是使用工具或可自行处理的 Git/GitHub 操作会直接执行，否则用 `gidd task` 查询已有任务，或用 `gidd task.new` 新建空白任务（假设最终使用的任务编号为 `001`）
3. **约定交付方式** 运行 `gidd 001.steps`，若**任务流与步骤授权**尚未配置，会引导你配置任务流并按需征询用户；任务流中可按任务配置 GitHub 账号、凭据方式、分支名、remote url 等（未配置则沿用 git、gh 自身机制，不改写全局配置）
4. **确认需求** 运行 `gidd 001.steps` 可能提醒完善任务的 `issue.md`，或从已有 GitHub Issue 拉取需求……必要时征询人类用户
5. **建立工作区** 运行 `gidd 001.workspace.prepare` 会按任务流配置，使用主工作区，或建立专用工作区并使用专用工作分支
6. **开发和交付** 可包含开发、自验、git add/commit、本地合并、推送、创建或合并 PR、任务清理

全过程内置任务状态、笔记与接替机制（`--replace`），中断可安全恢复，换会话或换 Agent 也能顺畅交接。


## 安装

当前支持 Windows x64（PowerShell 5.1），macOS 与 Linux 支持正在规划中。

下面方式**任选一种**。

1. 与 Agent 对话，安装到单个项目/仓库：
```text
请从 https://github.com/SwawHQ/gidd 安装 GIDD 技能到当前项目/仓库（仅供当前项目/仓库使用）
```

2. 安装到用户目录：
```text
请从 https://github.com/SwawHQ/gidd 安装 GIDD 技能到用户目录（所有项目/仓库可见）
```

3. 使用 gh 手动安装：
```powershell
gh skill install SwawHQ/gidd skills/gidd --scope project
```

4. 或 npm：

```powershell
npx skills add SwawHQ/gidd --skill gidd
```

首次使用前，运行技能安装目录中的 `tools.ensure.cmd` 准备工具。

安装到项目/仓库时，可能被 Git 跟踪，请按需处理忽略或提交。



## 数据目录

配置、任务登记、worktree 等仓库关联资源会保存在`<目标仓库>.gidd/`，因此 Agent 也需要可修改此目录。

`tools.ensure.cmd`会优先发现系统已有的 git、gh、bun/node，必要时下载，并做便携化设置到`~/.agents/skills.tools/gidd/`

## 已提供的任务流模板

运行 `gidd task.flow.helper` 可查看[内置任务流模板](skills/gidd/references/flow/)及用途，运行 `gidd task.flow.recent [模板名]` 可查看近期任务流。

```text
local-issue.commit.toml                #本地管理需求，在任务目标分支提交，不推送
local-issue.commit-push.toml           #本地管理需求，在任务目标分支提交并推送
local-issue.merge.toml                 #本地管理需求，在专用工作区开发，本地合并，不推送
local-issue.merge-push.toml            #本地管理需求，在专用工作区开发，本地合并后推送

github-issue.publish.toml              #新建 GitHub Issue，归档本地任务，保留开放的 Issue
github-issue.publish.commit-push.toml  #发布需求到 GitHub Issue，在任务目标分支提交并推送
github-issue.publish.merge-push.toml   #发布需求到 GitHub Issue，在专用工作区开发，本地合并后推送
github-issue.publish.pr-merge.toml     #发布需求到 GitHub Issue，在专用工作区开发，通过 PR 合并

github-issue.pull.commit-push.toml     #从 GitHub Issue 拉取需求，在任务目标分支提交并推送
github-issue.pull.merge-push.toml      #从 GitHub Issue 拉取需求，在专用工作区开发，本地合并后推送
github-issue.pull.pr-create.toml       #从上游 GitHub Issue 拉取需求，提交 PR 供维护者审查
github-issue.pull.pr-merge.toml        #从 GitHub Issue 拉取需求，在专用工作区开发，通过 PR 合并
```

## 已提供的内置命令

```text
gidd> .agents/skills/gidd/gidd help zh
GIDD（Windows x64 / PowerShell 5.1）  by Swaw (https://swaw.com)
  gidd help en                                  #Show English help
  gidd help zh                                  #显示中文帮助
  gidd lang.set [zh|en]                         #设置全局语言，无参数时恢复系统语言
  gidd doctor [--offline]                       #检查本地环境、远端访问和 gh 默认账号

  gidd task.new [--replace <旧任务编号>]        #新建任务，或取得旧任务的待接替目录
  gidd task.flow.helper                         #查看任务流模板及用途
  gidd task.flow.recent [模板名]                #查看最近 3 份任务流，可按模板筛选
  gidd task [--issue <编号> | --pr <编号>]      #列出当前任务，可按已登记的 Issue 或 PR 编号筛选
  gidd <任务编号>.doctor [--offline]            #检查任务流、远端约定和 GitHub 账号
  gidd <任务编号>.note ["<text>"]               #查看笔记或追加一条笔记
  gidd <任务编号>.ref [include|exclude]         #查看或设置是否供新任务参考
  gidd <任务编号>                               #查看任务和工作区的本地状态
  gidd <任务编号>.steps                         #只读检查本地 issue.md，列出任务流步骤、授权和命令
  gidd <任务编号>.gh.auth                       #按任务流核验 GitHub 账号，缺少凭据时登录
  gidd <任务编号>.issue.helper [模板名]         #查看需求编写提示，可按模板筛选参考文件
  gidd <任务编号>.issue.check                   #离线检查本地 issue.md 和同步记录
  gidd <任务编号>.issue.compare [--sync]        #与 GitHub Issue 比较，用 --sync 安全更新本地副本
  gidd <任务编号>.workspace.prepare             #按任务流准备工作区
  gidd <任务编号>.issue.pull                    #将关联 Issue 的标题和正文拉到本地
  gidd <任务编号>.issue.push                    #首次发布 Issue，或更新已关联 Issue
  gidd <任务编号>.push                          #按交付模式推送工作分支或任务目标分支
  gidd <任务编号>.pr-create [--ready <PR编号>]  #创建草稿 PR，或将指定 PR 标记为可审查
  gidd <任务编号>.merge [--message <标题>]      #按任务流指定的方式合并
  gidd <任务编号>.target-sync                   #PR 合并后，同步任务目标分支
  gidd <任务编号>.close-issue [--reason <值>]   #核验交付后关闭 Issue，默认 completed，可选 not_planned
  gidd <任务编号>.cleanup                       #清理本地任务；已登记任务按交付情况清理工作区
  gidd <任务编号>.discard                       #放弃待接替任务
  gidd worktree [<目录>]                        #列出其他工作树，或查看指定工作区的任务和 Git 状态
  gidd worktree.remove <目录>                   #移除已释放的工作区及其登记信息

  gidd git [参数...]                            #运行已准备的 Git
  gidd gh [参数...]                             #运行已准备的 GitHub CLI
  gidd bun [参数...]                            #运行已准备的 Bun
  gidd node [参数...]                           #运行已准备的 Node.js
  gidd git remote add for.swaw.gidd <url>       #为 GIDD 添加专用远端

当前仓库的提交署名（在仓库目录执行）：
  gidd git config --local user.name "<姓名>"    #设置本仓库的提交姓名
  gidd git config --local user.email "<邮箱>"   #设置本仓库的提交邮箱
```

```text
gidd> .agents/skills/gidd/tools.ensure.cmd help zh
GIDD 工具准备（Windows x64）  by Swaw (https://swaw.com)

  tools.ensure.cmd help zh                  #显示中文帮助
  tools.ensure.cmd help en                  #Show English help
  tools.ensure.cmd                          #准备 JS 运行时、Git 和 gh
  tools.ensure.cmd git  [--check | --force] #准备、检查或重新安装 Git
  tools.ensure.cmd gh   [--check | --force] #准备、检查或重新安装 gh
  tools.ensure.cmd node [--check | --force] #准备、检查或重新安装 Node
  tools.ensure.cmd bun  [--check | --force] #准备、检查或重新安装 Bun

  --check 只检查；--force 重新安装指定工具的便携版。
```

## 参考

[安装与维护](skills/gidd/references/install.zh-CN.md)<br>
[命令与参数](skills/gidd/references/gidd.help.zh-CN.md)<br>
[工具准备](skills/gidd/references/tools.ensure.help.zh-CN.md)<br>
[任务管理与本地数据](skills/gidd/references/data.zh-CN.md)<br>
[卸载 GIDD](skills/gidd/references/install.zh-CN.md#卸载-gidd)<br>
[NVIDIA Agora：Git 作为集体自主研究的共享内存](https://arxiv.org/abs/2609.18094)
