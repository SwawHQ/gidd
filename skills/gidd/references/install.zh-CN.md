# 安装与维护 GIDD

[English](install.md) · [任务管理](data.zh-CN.md)

## 选择安装位置

在 Windows x64 上，进入目标仓库根目录并打开 PowerShell，任选一组命令。以下示例都为当前项目的 Codex 安装 GIDD。

使用支持 `gh skill` 的 [GitHub CLI](https://cli.github.com/manual/gh_skill_install) 安装。

```powershell
gh skill install SwawHQ/gidd skills/gidd --agent codex --scope project
gh skill list --agent codex --scope project --json skillName,path,sourceURL,version,pinned
```

也可使用 [skills CLI](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)。请先安装 Node.js 和 npm。

```powershell
npx skills add SwawHQ/gidd --skill gidd -a codex
npx skills list
```

供所有仓库使用时，将 `--scope project` 改为 `--scope user`，或给 `npx skills add` 加上 `--global`。后续命令请使用实际安装路径。

项目级安装后，运行 `git status --short`。即使只显示 `?? .agents/`，本地合并也可能因 `delivery_target_dirty` 停止。团队共享的文件可按项目约定提交。个人使用时，可改为用户级安装，或在本机只排除本次安装的路径，如 `/.agents/skills/gidd/` 和新生成的 `/skills-lock.json`。

## 准备工具

首次使用时，在目标仓库运行以下命令。按实际安装路径调整 `$skill`。

```powershell
$skill = '.\.agents\skills\gidd'
& "$skill\tools.ensure.cmd"
& "$skill\gidd.cmd" doctor --offline
```

GIDD 优先复用已有的 Git、gh 和运行时。运行时只需 Bun 或 Node.js，两者都已准备时优先使用 Bun。只准备了 Bun 时，若要用 `gidd node`，先运行 `& "$skill\tools.ensure.cmd" node`。

日常可直接运行 `& "$skill\gidd.cmd" doctor --offline`。工具被移动、缺失或入口报告 `runtime_unavailable` 时，再运行 `tools.ensure.cmd`。详见[工具准备参数](tools.ensure.help.zh-CN.md)。

指南中的 `gidd` 代表 `& "$skill\gidd.cmd"`。用 `gidd lang.set en` 或 `gidd lang.set zh` 设置命令输出语言。运行 `gidd lang.set` 可恢复跟随系统语言。

纯本地任务无需 GitHub 账号。处理 GitHub 任务时，先填写任务流，再用实际任务编号代替 `001`，运行 `& "$skill\gidd.cmd" 001.gh.auth` 在线核对账号。登录可能改变该主机的 gh 活动账号。

## 核对版本

gh 默认安装最新 GitHub Release。尚未发布时，使用默认分支最新提交。要指定标签或完整提交 SHA，可在路径后追加版本，如 `skills/gidd@v0.1.0`。要让后续更新默认跳过该版本，改用 `skills/gidd --pin v0.1.0`。用 `gh skill list` 核对来源、版本和固定状态。

在 GIDD 源码仓库中，将 `HEAD` 换成待核对的标签或提交 SHA。若按完整提交 SHA 安装，将第一条命令的结果与已安装的 `SKILL.md` 中的 `github-ref` 比较。将第二条命令的结果与 `github-tree-sha` 比较。多个提交可以共用同一棵目录树。安装记录无法识别本地修改。

```powershell
git rev-parse 'HEAD^{commit}'
git rev-parse 'HEAD:skills/gidd'
```

## 在 Windows 中转发参数

通过 `gidd.cmd` 转发时，`cmd.exe` 可能移除 `^`，或在 `&`、`|` 处拆分命令。即使在 PowerShell 中使用单引号也可能发生。版本表达式尽量直接传给 Git。转发固定参数时，可用 `--%` 保留双引号。`--%` 后的 PowerShell 变量不会展开。API 查询可指定 `GET`，用单独的 `-f` 传入每个参数。

```powershell
& ".\.agents\skills\gidd\gidd.cmd" --% git rev-parse "HEAD^" "HEAD^{tree}"
& "$skill\gidd.cmd" gh api repos/SwawHQ/gidd/issues --method GET -f state=open -f per_page=50
```

## 更新 GIDD

更新可能替换整个技能目录。请将自定义模板保存在目录外。用原安装工具检查并更新。以下示例用于项目级安装。

[GitHub CLI](https://cli.github.com/manual/gh_skill_update) 默认跳过固定版本。确认要解除固定时，才给两条命令都加上 `--unpin`。

```powershell
gh skill update gidd --dir .agents/skills --dry-run
gh skill update gidd --dir .agents/skills
```

使用 skills CLI 时，运行以下命令。

```powershell
npx skills check
npx skills update gidd --project
```

核对新版本后，在目标仓库运行 `gidd.cmd doctor --offline`。

## 卸载 GIDD

1. 核对进行中的任务和专用工作树。将需要保留的本地修改另存到技能目录外。
2. 核对卸载范围。用原安装工具卸载，例如运行 `npx skills remove gidd`。若没有卸载命令，只移除已核实的技能目录。
3. 保留 `<目标仓库>.gidd/` 和 `~/.agents/skills.tools/gidd/`。后者保存共享工具和语言设置。所有仓库都不再使用时，才可在备份后清除共享工具目录。
