# Task management and local data

[简体中文](data.zh-CN.md) · [Installation and maintenance](install.md) · [Commands and arguments](gidd.help.en.md)

## Tasks and task flows

A task flow template defines a reusable sequence of steps. GIDD stores each task’s flow in the task directory as `flow.toml`. The flow specifies the delivery target, workspace and authorizations for each step.

Run `gidd task.new` to get a local task ID and directory. This guide uses `001`. Use `gidd 001` even if the task is linked to GitHub Issue #7. A repository and its worktrees share `<repository>.gidd/`. For example, task 001 for `D:/repos/demo` lives in `D:/repos/demo.gidd/tasks/001/`.

1. Run `gidd task.flow.helper` to choose a [built-in task flow template](flow/). Run `gidd task.flow.recent <name>` to review authorizations and checks in up to three recent matching flows. For example, use `gidd task.flow.recent github-issue.pull.pr-create`. Confirm each step’s authorization with the user for this task. Use the selected template to complete the flow at `flow_path`. Check the repository, branches and any applicable Issue number before registration.
2. Run `gidd 001.steps`. If the phase is `configure_flow`, follow the hints and retry. This command reads only local data. If the checked-out branch differs from the registered branch, check `expected_branch` and `actual_branch` before you continue. When taking over a task, review `gidd 001.note`, the conversation and the current Git status.
3. Follow the steps in the task flow in order. Run each step's `before` checks. For `ask`, get user approval for this operation. For `auto`, stay within the agreed scope. Check `error_authorization` separately on failure. A command's `--confirm` value cannot grant user approval.

Run `gidd task.flow.recent` without a name to see up to three flows across all templates. Use a result's `template` to filter the next query. The `total` counts valid matches and excludes tasks marked `exclude`. Results use the modification time for local flows and the archive time for archived flows. If `flow.toml` or `state.json` is a symbolic link or junction, GIDD skips that task and reports its ID, file path and reason in `reference_warnings`.

## Requirements and Issue sync

Use the first-level heading in `issue.md` for the title and the body for requirements and acceptance criteria. Choose the template by the source of the requirements.

| Template | Action |
| --- | --- |
| `local-issue.*` | Keep requirements local. A `push` step in the flow determines whether to push code. |
| `github-issue.publish.toml` | Create an Issue only. Omit the number, confirm the content and run `gidd 001.issue.push`. Repeating it after success returns the original result. Cleanup leaves the Issue open. |
| `github-issue.publish.<delivery>.toml` | Publish local requirements before development. Omit the number for a new Issue. To update an existing Issue, set `issue.number` under `[github]`. |
| `github-issue.pull.*` | Set the existing Issue number. Run `gidd 001.issue.pull` before confirming requirements even if the copies match. This task flow has no `.issue.push` step. |

For an Issue-only task, set `target.repository` to the local repository that stores the task and omit `target.branch`. To file an Issue in a community project, set `repository = "owner/project"` under `[github]`. GIDD publishes to that project on GitHub.com without a clone or fork of the project. If you omit this field, GIDD uses the push repository selected by the local Git configuration. Run `gidd 001.doctor` to check the repository and account before publication.

`gidd 001.issue.helper` gives writing or review guidance for the current flow template. `recent` lists the task ID, source, title and path of up to three other matching `issue.md` files. GIDD ranks all sources together by file modification time for `local` and `active` tasks and by archive time for `archive` tasks. It skips initial templates, missing or invalid documents and tasks marked `ref exclude`. Use `gidd 001.issue.helper local-issue.merge` to select a different template for the examples. The guidance still follows the current flow.

`gidd 001.issue.check` checks the file at `issue_path` offline. `format` reports the title, basic validity and whether the file still matches the initial template. With a saved baseline and a valid document, `issue_sync.local_changed` reports whether the local content has changed. Review the requirements and acceptance criteria at `issue_confirm` even when the format is valid. For `ask`, have the user confirm the content. For `auto`, check it against the agreed requirements and ask the user about any open questions.

For development tasks linked to a GitHub Issue, use `gidd 001.issue.compare` to compare the local copy with GitHub. Sync is manual. When authorized, run `gidd 001.issue.compare --sync` to apply nonconflicting remote changes or refresh the sync baseline. If the flow includes `issue_pull`, complete the initial pull before syncing. Save any edits you need before overwriting them. Recheck acceptance criteria when requirements change.

Different repositories can have active tasks with the same Issue number. Run `gidd task --issue 7` and check the Issue repository in each registered task's `issue_url`. SSH and HTTPS URLs for the same repository identify the same Issue.

For Issue-only tasks, `.steps` and `.issue.helper` show the destination and account source offline. With `gh_default`, gh selects the account. Run `.doctor` online to check the actual account and repository read access. This check does not verify permission to create Issues.

## Accounts and credentials

- Set `account` under `[github]` to select a login. Otherwise GIDD uses the host's default gh account. An environment token can take precedence. If the login differs from the registered account, check the terminal's tokens and gh login status.
- `gidd 001.doctor` checks the task account and repository access. Add `--offline` to skip network checks. If credentials are missing, run `gidd 001.gh.auth` and follow the sign-in prompts. This can change the active gh account for the host.
- Git uses its own credentials by default. For a GitHub task, set `credential_provider = "gh"` under `[git]` to use the task account for HTTPS. SSH still uses Git settings. For enterprise tokens, set `GH_HOST` to the host that issued the token.

## Branches and delivery

For development flows other than `github-issue.pull.pr-create.toml`, set `target.branch` to the branch checked out in the main workspace at registration. For a dedicated worktree, work in the path returned by `gidd 001.workspace.prepare`. If two tasks need `gidd-issue-7`, set a different `git.work_branch` for one of them.

GitHub development flows can set separate fetch and push URLs under `[git]`. Local tasks that push only need the push URL. Where the flow permits an omitted URL, GIDD checks `for.swaw.gidd` first, then the target branch and repository settings. The flow leaves Git remote settings unchanged. Keep credentials out of URLs.

```toml
[git]
fetch_url = "https://github.com/upstream/project.git"
fetch_branch = "main"
push_url = "git@github.com:team/project.git"
```

For a `pr-merge` flow, this example prepares the workspace from `main` in `upstream/project` and uses `team/project` for Issues, pushes and PRs.

**Review the commits before pushing.** With `push_from = "target"`, GIDD pushes the entire task target branch. It may include other tasks' commits even if you set a different `git.push_branch` or see no shared branch warning in `.steps`. PR workflows push the working branch.

If the flow includes `close_issue`, follow its authorization. If the requirements are met, use `gidd 001.close-issue` (default reason `completed`). If you decide against doing the work, use `gidd 001.close-issue --reason not_planned`. Both require delivery verification. Do not infer the reason from a lack of new commits. Mark duplicates on GitHub.

## Submit a PR for maintainer review

Use [github-issue.pull.pr-create.toml](flow/github-issue.pull.pr-create.toml) in a clone of the upstream project or its fork. Verify the local clone yourself. GIDD checks the two repositories specified by the flow and leaves `origin` unchanged. Prepare a fork first if needed.

1. Set `github.repository` to the upstream owner and repository, and `github.issue.number` to an existing Issue. Set `git.fetch_url` to the upstream URL. Set `git.push_url` to a fork in the same network or to the upstream repository if you can push there.
2. Set `target.branch` to the upstream PR base. Check the planned repositories and branches with `gidd 001.steps`. Use `gidd 001.doctor` for online checks.
3. Pull and confirm the Issue. Run `gidd 001.workspace.prepare`. The worktree starts at the upstream commit on `git.fetch_branch`, which defaults to `target.branch`. The local base branch can be absent. Preparation leaves the main workspace unchanged.
4. Develop, test and commit in the worktree. Review the changes, then run `gidd 001.push`. Write `pr.md` at the `contribution.pr_path` shown by `.steps`. Use `# <title>` on the first line and include a nonempty body.
5. Confirm the PR text and branches. Run `gidd 001.pr-create` to create a draft. If the response is lost, repeat that command to recover the PR number. Follow the separate `pr_ready` authorization before running `gidd 001.pr-create --ready <PR#>`.

Delivery ends when the PR is ready for review. Keep the workspace and working branch for follow-up commits. This task has no merge, target sync, Issue closure, replacement or cleanup after preparation.

## Recovery

| Situation | Action |
| --- | --- |
| `flow_hash_mismatch` | Restore `flow.toml` from the exact value of `registered_flow_text` in the adjacent `state.json`. Editing the flow does not change a registration. |
| `issue_creation_unconfirmed` | Check the original request on GitHub to avoid a duplicate. If found, set `github.issue.number` in the original flow. Retry `gidd 001.issue.push` for publication only or run `gidd 001.workspace.prepare` for development. |
| Workspace preparation interrupted | Resolve the error and retry `gidd 001.workspace.prepare`. Check task status before canceling. Cleanup can undo a recorded preparation and keep the task. Before preparation starts, cleanup can delete the task directory. |
| `delivery_push_unconfirmed` | Check remote activity or push logs. Run `gidd 001.push --confirm <full-commit-id>` only after verifying this task pushed that commit. Push newer commits separately. |
| `cleanup_pending` | Run `gidd task` for the retry command. Release file locks, fix permissions or move the reported extra files out of the task directory before retrying. |
| `task_archive_conflict` | Review and move `directory` outside `tasks/`. Leave `staged_directory` in place and retry cleanup. |

## Replacement and cleanup

For remaining work on a registered GitHub Issue, get user approval and run `gidd task.new --replace 001`. Write the remaining requirements and acceptance criteria to the returned `issue_path`. If the new ID is `002`, run `gidd 002.steps` after cleanup of 001 succeeds. To cancel the replacement, run `gidd 002.discard`. For a local task, use `gidd task.new`.

If `gidd 001.cleanup` requests confirmation, review the files and changes, then run the full command in `next`. If the contents change, review them again and use the new confirmation value.

After delivery, cleanup moves the flow, the current local `issue.md`, a reduced registration record and any notes into `archive/`. The `archive_directory` field gives the full path to the archived task. Archiving does not update the GitHub Issue. `gidd 001.ref exclude` excludes the task from future references and keeps the archive. When creating a task, GIDD attempts to delete archives older than 100 days. Save files you need to keep longer elsewhere.

If you abandon a development task before workspace preparation, cleanup deletes its local files. If a replacement is pending, cleanup archives the original task first. A publish-only task can also be archived after publication.

For a dedicated worktree, cleanup verifies delivery, deletes the local working branch and releases the directory for reuse. For `pr-merge` tasks, it also deletes the remote PR source branch (`git.push_branch` or the working branch name). To remove a released directory, check its path with `gidd worktree` and run `gidd worktree.remove <path>`. Before deleting the entire data directory, read its [README.md](worktree-directory.md).
