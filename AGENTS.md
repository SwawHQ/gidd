1. 文档和对话回复，请尽量使用 ASD-STE100 风格；所用术语尽量统一莫随意更换；说明过程中应尽量提及具体“事物”（包括逻辑机制、文件/目录、高频术语等）模过于概括-必要时举例说明
2. 核心资源 Skill gidd 在 `skills/gidd/`；涉及本项目开发或 Git/GitHub 操作时，先读取并遵守 `skills/gidd/SKILL.md`，其中相对路径以技能目录为基准。
3. help 是面向用户而不是开发者，能用代码防范或在代码中注释的（例如 xxx 命令参数不能为空，必须满足...），就不要放到 help 文档里，保持 help 输出简洁是重要的产品体验
4. help 文档，尽量考虑用户打印时，每条命令 + 说明是能只占据一行、且排版对齐、美观：
   ```text
   <command> <arguments>  #<description>
   <command> <arguments>  #<description>
   ```
5. 开发和测试等使用系统临时目录，完成后清理，不要写仓库的 `.git`

6. 项目尚未发布，不要保留旧命令、配置或数据格式的兼容及自动迁移等逻辑；必要时一次性手动整理本机数据。
7. README.md、README.zh-CN.md 和 skills\gidd\SKILL.md 原则上由用户自己维护，可以因为变动替换其中的名称、命令，但尽量保持段落、语句结构。其他需要调整时，报告给用户。

## 任务合同约定

合同模板位于 `skills/gidd/references/contract/`。每个任务的任务合同位于 `<目标仓库>.gidd/tasks/<任务编号>/contract.toml`，由 `gidd <任务编号>.steps`、`gidd <任务编号>.workspace.prepare` 等命令读取。格式标识为 `gidd.task-contract/v1`，以 `workspace`（`none`、`target` 或 `worktree`）、可选 `push_from` 和有序 `steps` 数组定义交付，另含 `[target]` 及可选的 `[git]`、`[github]`。已有 Issue 通过 `github.issue.number` 关联。字段说明与结构约束见 `skills/gidd/references/contract/schema/contract.json`；模板文件名不参与执行判断。

`steps` 每项必填 `action` 和 `authorization`，数组顺序决定执行顺序。`direct_merge`、`push`、`pr_merge`、`target_sync` 必须另填 `error_authorization`，其他动作不得填写。可选的 `description` 说明该步骤，`before` 保存执行者须先完成的检查。授权值为 `auto` 或 `ask`；正常执行与错误处理分别授权，PR 创建或更新与合并也分别授权。

`[git]` 保存凭据、来源、推送和合并约定，`[github]` 保存 API 账号。远端优先取 `for.swaw.gidd`，否则沿用任务目标分支的 Git 配置。`workspace = "worktree"` 使用专用工作分支，优先采用 `git.work_branch`，省略时本地任务命名为 `gidd-task-<任务编号>`，关联 GitHub Issue 的任务命名为 `gidd-issue-<Issue编号>`；合并方式由 `git.merge_method` 指定。

`push_from` 以 `target` 或 `work` 选择本地被推送分支。远端接收分支优先采用 `git.push_branch`，省略时与本地被推送分支同名。PR 的远端目标分支必须与任务目标分支同名，且不能作为 PR 流程的推送接收分支。PR 源分支、交付核验和远端分支清理使用已登记的实际远端分支。

登记时保存合同约定与实际资源，修改原合同不自动改变已登记任务。中断重跑继续原请求；远端创建结果不明时先核对，避免重复创建 Issue。

## 维护 `gidd.cmd doctor` 与命令模块

`doctor` 的输出明确规范化，每项诊断都有明确 ID，并按前缀分类：

1. `tool.` 开头的 ID：工具类的实际状态
2. `folder.`：（仓库）本地目录的各种实际状态
3. `config.toml`：`config.toml` 文件本身的实际状态
4. `config.`：`config.toml` 中具体字段的实际状态

ID 后有 `..online`，表示会联网检查的实际状态（默认不要求联网）。

`skills/gidd/references/doctor.toml` 通过上述 ID 声明开关和诊断提示；模块映射保留在 `doctor` 的注册表。诊断文本使用成对的 `.en` / `.zh-CN` 字段，占位符保持一致；命令参数、检查 ID、状态和错误代码不翻译。禁用或未声明的检查不得由依赖间接执行；新增检查时同时维护模块注册和 TOML 声明。

在 `skills/gidd/scripts.js/` 中，`commands/tool/` 将 `gidd git`、`gidd gh`、`gidd bun` 和 `gidd node` 的参数转发给对应工具；`commands/issue/` 处理 `gidd <任务编号>.workspace.prepare` 和 `gidd <任务编号>.issue.push`；`commands/issue-task/` 处理 `gidd <任务编号>` 及其子命令，包括 `.steps` 和交付命令。各模块维护自己的参数解析和执行入口，入口文件只分流命令。共用的仓库检查和任务登记检查放在 `shared/`，不通过另一个命令入口调用。
