# 安装与更新 GIDD

## 选择安装位置

先准备支持 `gh skill` 的 GitHub CLI，或能运行 `npx` 的 Node.js 和 npm。在目标仓库根目录选择一种方式。以下示例为 Codex 安装仓库级技能。

使用 [GitHub CLI](https://cli.github.com/manual/gh_skill_install) 时，先安装，再核对目录、来源和版本。

```powershell
gh skill install SwawHQ/gidd skills/gidd --agent codex --scope project
gh skill list --agent codex --scope project --json skillName,path,sourceURL,version,pinned
```

使用 [skills CLI](https://github.com/vercel-labs/skills/blob/main/docs/commands.md) 时，查看安装结果及项目的 `skills-lock.json`。

```powershell
npx skills add SwawHQ/gidd --skill gidd -a codex
npx skills list
```

项目级安装可能在目标工作区留下未跟踪的文件。运行 `git status --short` 核对安装结果。若只显示 `?? .agents/`，本地合并也可能返回 `delivery_target_dirty`。团队共用的技能和锁文件可按项目约定提交。个人使用时，可改为用户级安装，或在本机的 Git 排除文件中只排除本次安装的路径，例如 `/.agents/skills/gidd/` 和新生成的 `/skills-lock.json`。

需要跨仓库使用时，可将 GitHub CLI 的 `--scope project` 改为 `--scope user`，或给 skills CLI 的安装命令加 `--global`。根据工具列出的实际安装位置调整以下路径。运行 GIDD 时，当前工作目录应位于目标仓库。

## 核对源码版本

GIDD 的发布内容取自对应 Git 提交的 `skills/gidd/` 目录。不指定版本安装时，若仓库已发布 GitHub Release，GitHub CLI 默认安装最新 Release；未发布 Release 时使用默认分支最新提交。要安装指定版本，在上述 GitHub CLI 命令中将 `skills/gidd` 换成 `skills/gidd@<版本标签或完整提交 SHA>`（例如 `skills/gidd@v0.1.0`）。要固定版本，让后续更新默认跳过该技能，请保留原路径 `skills/gidd` 并加上 `--pin <版本标签或完整提交 SHA>`（例如 `--pin v0.1.0`）。安装后用 `gh skill list` 核对 `sourceURL`、`version` 和 `pinned`，详见 [GitHub CLI 安装说明](https://cli.github.com/manual/gh_skill_install)。

在 GIDD 源码仓库根目录运行以下命令，分别取得当前提交的 SHA 和技能目录的 Git 树 SHA。核对其他版本时，将两处 `HEAD` 换成对应的版本标签（如 `v0.1.0`）或提交 SHA。

```powershell
git rev-parse 'HEAD^{commit}'
git rev-parse 'HEAD:skills/gidd'
```

在 PowerShell 中直接调用 Git，并保留单引号。`^{commit}` 可取得附注标签指向的提交。通过 `gidd.cmd` 转发时，`cmd.exe` 可能先移除 `^`，例如把 `HEAD^` 变成 `HEAD`。只需第一父提交时可写 `HEAD~1`。含特殊字符的参数建议直接传给 `git.exe`。

如需通过 GIDD 传递固定的版本表达式，在 PowerShell 中用 `--%` 保留后面的双引号。仅给 `HEAD^` 加 PowerShell 单引号仍可能丢失 `^`。请勿在 `--%` 后使用 PowerShell 变量。

```powershell
& ".\.agents\skills\gidd\gidd.cmd" --% git rev-parse "HEAD^" "HEAD^{tree}"
```

若用完整提交 SHA 从 GitHub 安装，将第一条命令的结果与已安装的 `SKILL.md` 文件头中的 `github-ref` 比较。将第二条命令的结果与 `github-tree-sha` 比较。多个提交可以包含相同的技能目录，因此不能仅凭树 SHA 确定唯一的提交。安装记录也无法证明本地文件未经修改。

## 准备工具

安装技能只部署文件。首次使用、共享工具被移动或诊断提示工具缺失时，在 PowerShell 中运行以下命令。日常可直接运行 `gidd.cmd doctor`。若入口报告 `runtime_unavailable`，按提示运行 `tools.ensure.cmd`。

```powershell
$skill = '.\.agents\skills\gidd'
& "$skill\tools.ensure.cmd"
& "$skill\gidd.cmd" doctor --offline
```

工具准备会优先复用可用的运行时、Git 和 gh。普通任务和工具转发都只需 Bun 或 Node.js 其中一个运行时。两者均已准备时，`gidd.cmd` 优先使用 Bun。启动器直接运行所选运行时。安装工具和报告缺少运行时的错误仍使用 Windows PowerShell。

转发命令需要对应的工具。例如，只准备了 Bun、Git 和 gh 时，可运行 `gidd git`、`gidd gh` 和 `gidd bun`。若还需要运行 `gidd node`，再用 `& "$skill\tools.ensure.cmd" node` 准备 Node.js。

纯本地开发无需 GitHub 账号。填好 GitHub 任务合同后，用任务编号代替 `001`，运行 `& "$skill\gidd.cmd" 001.gh.auth`。GIDD 会在线核验合同的 `github.account`，省略时核验该主机的 gh 默认账号。缺少凭据时，按 gh 提示在浏览器中登录。登录可能改变该主机的 gh 活动账号。

直接使用 gh 时，运行 `& "$skill\gidd.cmd" gh auth status` 查看登录状态，运行 `& "$skill\gidd.cmd" gh auth login` 登录。详见 [GitHub 账号与 Git 凭据](data.md#github-账号与-git-凭据--github-accounts-and-git-credentials)。

通过 `gidd.cmd` 转发 `gh api` 时，`cmd.exe` 可能将 URL 中的 `&` 当作命令分隔符。即使在 PowerShell 中给 URL 加单引号，也可能发生这种情况。查询 `repos/SwawHQ/gidd/issues?state=open&per_page=50` 时，显式指定 `GET`，用单独的 `-f` 传入每个查询参数。

```powershell
& "$skill\gidd.cmd" gh api repos/SwawHQ/gidd/issues --method GET -f state=open -f per_page=50
```

## 保留自定义内容

更新可能替换整个技能安装目录。将需要保留的修改另存到目录外。例如，将 `references/contract/local-issue.commit.toml` 复制到目标仓库的 `docs/gidd/team.toml`，再编辑副本。新建任务后，将副本内容写入该任务的 `contract.toml`，核对仓库路径、任务目标分支和授权约定。

团队可提交共享模板、约定的仓库级技能文件或安装锁文件。个人模板和本机路径留在本地。共享工具及 GIDD 用户配置位于 `~/.agents/skills.tools/gidd/`，任务和工作区登记位于 `<目标仓库>.gidd/`。这些目录不随技能发布或提交。

## 更新与核对

使用原安装工具。先检查来源和待更新版本，再更新。以下命令仅更新仓库级的 GIDD。

```powershell
# GitHub CLI
gh skill update gidd --dir .agents/skills --dry-run
gh skill update gidd --dir .agents/skills

# skills CLI
npx skills check
npx skills update gidd --project
```

更新后重新查看安装记录，在目标仓库运行 `gidd.cmd doctor --offline`。更新失败时，保留目录外的配置和任务，先核对安装路径、来源和工具提示，再用同一工具重试。

GitHub CLI 默认跳过固定版本。确认要解除固定时，给检查和更新命令加 `--unpin`。用 `--from-local` 试装的副本可能缺少 GitHub 来源信息。遇到跳过提示时，请核对来源和实际版本。详见 [GitHub CLI 更新说明](https://cli.github.com/manual/gh_skill_update)。

停用或卸载时，先阅读[卸载与清理](disable.md)。
