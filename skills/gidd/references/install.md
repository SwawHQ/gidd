# Install and maintain GIDD

[简体中文](install.zh-CN.md) · [Task management](data.md)

## Install for a project or user

On Windows x64, open PowerShell in the target repository root. Choose one of these project installations for Codex.

Use the [GitHub CLI](https://cli.github.com/manual/gh_skill_install) with `gh skill` support.

```powershell
gh skill install SwawHQ/gidd skills/gidd --agent codex --scope project
gh skill list --agent codex --scope project --json skillName,path,sourceURL,version,pinned
```

Or use the [skills CLI](https://github.com/vercel-labs/skills/blob/main/docs/commands.md) with Node.js and npm.

```powershell
npx skills add SwawHQ/gidd --skill gidd -a codex
npx skills list
```

For all repositories, change `--scope project` to `--scope user` or add `--global` to `npx skills add`. Use the reported installation path below.

For project installs, check `git status --short`. Even `?? .agents/` alone can block a merge with `delivery_target_dirty`. Commit shared files according to project policy. For a personal install, use user scope or exclude only the installed paths locally, such as `/.agents/skills/gidd/` and a new `/skills-lock.json`.

## Prepare tools

Run once from the target repository. Adjust `$skill` if necessary.

```powershell
$skill = '.\.agents\skills\gidd'
& "$skill\tools.ensure.cmd"
& "$skill\gidd.cmd" doctor --offline
```

Setup reuses Git, gh and a runtime when available. GIDD runs on Bun or Node.js and prefers Bun if both are ready. If only Bun is ready and you need `gidd node`, first run `& "$skill\tools.ensure.cmd" node`.

For routine checks, run `& "$skill\gidd.cmd" doctor --offline` directly. Repeat setup if tools move or go missing, or if you see `runtime_unavailable`. See [tool options](tools.ensure.help.en.md).

In the guides, `gidd` stands for `& "$skill\gidd.cmd"`. Use `gidd lang.set en` or `gidd lang.set zh` for command output. Run `gidd lang.set` without an argument to follow the system language.

Local-only tasks need no GitHub account. For a GitHub task, fill in the contract and run `& "$skill\gidd.cmd" 001.gh.auth` with the actual task ID. This verifies the account online. Signing in can change the active gh account on that host.

## Check the version

By default, gh uses the latest GitHub Release or, if none exists, the default branch tip. To select a tag or full commit SHA, append it to the path, for example `skills/gidd@v0.1.0`. To skip future updates by default, use `skills/gidd --pin v0.1.0` instead. Check the source, version and pin with `gh skill list`.

In the GIDD source repository, replace `HEAD` with the desired tag or SHA. Compare the commit with `github-ref` in the installed `SKILL.md` when you installed by full SHA. Compare the tree with `github-tree-sha`. Multiple commits can share that tree. This metadata cannot detect local edits.

```powershell
git rev-parse 'HEAD^{commit}'
git rev-parse 'HEAD:skills/gidd'
```

## Forward arguments on Windows

When forwarding through `gidd.cmd`, `cmd.exe` can strip `^` or split a command at `&` or `|`, even inside PowerShell single quotes. Pass Git expressions directly to Git when possible. To forward fixed arguments, use `--%` and double quotes. PowerShell variables after `--%` do not expand. For API queries, use `GET` and a separate `-f` for each field.

```powershell
& ".\.agents\skills\gidd\gidd.cmd" --% git rev-parse "HEAD^" "HEAD^{tree}"
& "$skill\gidd.cmd" gh api repos/SwawHQ/gidd/issues --method GET -f state=open -f per_page=50
```

## Update GIDD

Updates can replace the entire skill directory. Keep custom templates elsewhere. Use the original installer. These examples check and update a project installation.

[GitHub CLI](https://cli.github.com/manual/gh_skill_update) skips pinned versions by default. Add `--unpin` to both commands only to remove the pin.

```powershell
gh skill update gidd --dir .agents/skills --dry-run
gh skill update gidd --dir .agents/skills
```

For the skills CLI, run the following commands.

```powershell
npx skills check
npx skills update gidd --project
```

Verify the new version and run `gidd.cmd doctor --offline` in the target repository.

## Uninstall GIDD

1. Review active tasks and dedicated worktrees. Save local changes outside the installation directory.
2. Verify the scope. Use the original installer, for example `npx skills remove gidd`. If there is no uninstall command, remove only the verified skill directory.
3. Keep `<target-repository>.gidd/` and `~/.agents/skills.tools/gidd/`. The latter holds shared tools and language settings. Back it up before removing it, and remove it only when no repository needs it.
