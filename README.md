基于 Git Worktree、GitHub Issue 为要求可审计（过程留痕）、外包式（先立验收契约再开发）、多任务安全并行、流水线式协作的开发，提供任务登记、工作区管理与交付等工具。

## GIDD 会要求 Agent 遵守以下流程规范

① 新建任务后，按任务合同在 `issue.md` 中编写需求和验收项，或从已有的 GitHub Issue 拉取。核对内容后，按合同继续执行

② 目标变更或进展更新，也必须先在 Issue 上做登记或追评

③ 让你指定或为你推荐交付模式

运行 `gidd task.new.helper` 查看近期合同和[内置合同模板](skills/gidd/references/contract/)。先按需求来源选择模板，再按交付方式选择文件。例如，同样通过 PR 合并，从本地发布需求选 `github-issue.publish.pr-merge.toml`，领取已有 Issue 选 `github-issue.pull.pr-merge.toml` 并填写 Issue 编号。需求只保存在本地时选 `local-issue.*`。

单 Agent 交付模式：
```
直接提交
新建工作分支和 worktree 开发后本地合并
新建工作分支和 worktree 开发后走 PR 合并
```

多 Agent（正在完善中）协作交付模式：
```
需求提出者：只提出问题或需求，建立 issue，以及收到 Issue 评论时，决定是否修订 issue
任务猎人：扫描领取 issue ，执行开发或修复后创建 PR
审查验收者：扫描领取已处理的 issue，执行审查：验收 PR 后关闭 issue，或追评后退回重修
```

④ 让你指定或为你推荐步骤授权

Agent 接受在下面任何一个或多个环节前暂停，等你授意后，再继续（交付模式若不包含的则自然不适用）：
```
编写本地需求或拉取已有 GitHub Issue
确认需求和验收清单
发布或更新 GitHub Issue
准备工作区
开始开发
开发者按 Issue 验收清单逐项自验
git add
git commit
git merge
merge 报错
git push
push 报错
pr merge
pr merge 报错
pr merge 后同步任务目标分支
同步任务目标分支出错
关闭 issue
执行清理（为下一轮任务准备）
```


## 特性

① 自带 git、gh（GitHub CLI）、bun/node 准备：先执行 `tools.ensure.cmd`，会优先沿用系统已存在的，缺少时下载/设置便携版；放置于：~/.agents/skills.tools/gidd/

② 也可用于 Git/GitHub 操作，如 clone、Issue、PR、Release 等。

③ 对 Issue 任务的领取情况、任务专用工作分支的 worktree 会放置于 <目标仓库>.gidd/ 中（没有时会新建）。

④ 会沿用 git 命令原生的配置，只是若存在 for.swaw.gidd 的 git remote 时候优先使用。

⑤ gh 授权账号需按仓库指定：当一个仓库目录启用 GIDD 时，Agent 会提示让你做一次账号登录与授权。



## 安装

使用 [skills CLI](https://github.com/vercel-labs/skills#readme)：

```text
npx skills add swawhq/gidd --skill gidd
```

或使用支持技能安装的 [GitHub CLI](https://cli.github.com/manual/gh_skill_install)：

```text
gh skill install swawhq/gidd skills/gidd
```

## 详细帮助

- [命令与参数](skills/gidd/references/gidd.help.zh-CN.md)：任务、交付和工具命令。
- [工具准备参数](skills/gidd/references/tools.ensure.help.zh-CN.md)：准备、检查和修复工具。
- [本地数据目录](skills/gidd/references/data.md)：任务记录、工作树、恢复与清理。
- [卸载与清理](skills/gidd/references/disable.md)：技能、共享工具和本地数据的移除说明。

## 扩展阅读

[NVIDIA Agora：Git 作为集体自主研究的共享内存](https://arxiv.org/abs/2609.18094)
