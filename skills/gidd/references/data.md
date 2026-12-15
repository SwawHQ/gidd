# Task management and local data

[简体中文](data.zh-CN.md) · [Installation and maintenance](install.md) · [Commands and arguments](gidd.help.en.md)

## Tasks and contracts

Run `gidd task.new` to get a local task ID and directory. This guide uses `001`. Use `gidd 001` even if the task is linked to GitHub Issue #7. A repository and its worktrees share `<repository>.gidd/`. For example, task 001 for `D:/repos/demo` lives in `D:/repos/demo.gidd/tasks/001/`.

1. Run `gidd task.new.helper` to find recent contracts and [built-in templates](contract/). Copy the selected template into the task's `contract.toml`. Check the repository, branches, Issue number and permissions before registration.
2. Run `gidd 001.steps`. If the phase is `configure_contract`, follow the hints and retry. This command reads only local data. When taking over a task, review `gidd 001.note`, the conversation and the current Git status.
3. Follow the contract in order. Run each step's `before` checks. For `ask`, get user approval for this operation. For `auto`, stay within the agreed scope. Check `error_authorization` separately on failure. A command's `--confirm` value cannot grant user approval.

## Requirements and Issue sync

Use the first-level heading in `issue.md` for the title and the body for requirements and acceptance criteria. Choose the template by the source of the requirements.

| Template | Action |
| --- | --- |
| `local-issue.*` | Keep requirements local. A `push` step in the contract determines whether to push code. |
| `github-issue.publish.toml` | Create an Issue only. Omit the number, confirm the content and run `gidd 001.issue.push`. Repeating it after success returns the original result. Cleanup leaves the Issue open. |
| `github-issue.publish.<delivery>.toml` | Publish local requirements before development. Omit the number for a new Issue. To update an existing Issue, set `issue.number` under `[github]`. |
| `github-issue.pull.*` | Set the existing Issue number. Run `gidd 001.issue.pull` before confirming requirements even if the copies match. This workflow has no `.issue.push` step. |

For development tasks, use `gidd 001.issue.check` to compare both copies. Sync is manual. When authorized, run `gidd 001.issue.check --sync` to apply nonconflicting remote changes or refresh the sync baseline. Pull contracts still require the initial pull. Save any edits you need before overwriting them. Recheck acceptance criteria when requirements change.

Different repositories can have active tasks with the same Issue number. Run `gidd task --issue 7` and check the push repository in each registered task's `issue_url`. SSH and HTTPS URLs for the same repository identify the same Issue.

## Accounts and credentials

- Set `account` under `[github]` to select a login. Otherwise GIDD uses the host's default gh account. An environment token can take precedence. If the login differs from the registered account, check the terminal's tokens and gh login status.
- `gidd 001.doctor` checks the task account and repository access. Add `--offline` to skip network checks. If credentials are missing, run `gidd 001.gh.auth` and follow the sign-in prompts. This can change the active gh account for the host.
- Git uses its own credentials by default. For a GitHub task, set `credential_provider = "gh"` under `[git]` to use the task account for HTTPS. SSH still uses Git settings. For enterprise tokens, set `GH_HOST` to the host that issued the token.

## Branches and delivery

Set `target.branch` to the branch checked out in the main workspace at registration. For a dedicated worktree, work in the path returned by `gidd 001.workspace.prepare`. If two tasks need `gidd-issue-7`, set a different `git.work_branch` for one of them.

GitHub development contracts can set separate fetch and push URLs under `[git]`. Local tasks that push only need the push URL. For each omitted URL, GIDD checks `for.swaw.gidd` first, then the target branch and repository settings. The contract leaves Git remote settings unchanged. Keep credentials out of URLs.

```toml
[git]
fetch_url = "https://github.com/upstream/project.git"
fetch_branch = "main"
push_url = "git@github.com:team/project.git"
```

This example prepares the workspace from `main` in `upstream/project` and uses `team/project` for Issues, pushes and PRs.

**Review the commits before pushing.** With `push_from = "target"`, GIDD pushes the entire task target branch. It may include other tasks' commits even if you set a different `git.push_branch` or see no shared branch warning in `.steps`. PR workflows push the working branch.

Follow the `close_issue` authorization. If the requirements are met, use `gidd 001.close-issue` (default reason `completed`). If you decide against doing the work, use `gidd 001.close-issue --reason not_planned`. Both require delivery verification. Do not infer the reason from a lack of new commits. Mark duplicates on GitHub.

## Recovery

| Situation | Action |
| --- | --- |
| `contract_hash_mismatch` | Restore `contract.toml` from the exact value of `registered_contract_text` in the adjacent `state.json`. Editing the contract does not change a registration. |
| `issue_creation_unconfirmed` | Check the original request on GitHub to avoid a duplicate. If found, set `github.issue.number` in the original contract. Retry `gidd 001.issue.push` for publication only or run `gidd 001.workspace.prepare` for development. |
| Workspace preparation interrupted | Resolve the error and retry `gidd 001.workspace.prepare`. Check task status before canceling. Cleanup can undo a recorded preparation and keep the task. Before preparation starts, cleanup can delete the task directory. |
| `delivery_push_unconfirmed` | Check remote activity or push logs. Run `gidd 001.push --confirm <full-commit-id>` only after verifying this task pushed that commit. Push newer commits separately. |
| `cleanup_pending` | Run `gidd task` for the retry command. Release file locks, fix permissions or move the reported extra files out of the task directory before retrying. |
| `task_archive_conflict` | Review and move `directory` outside `tasks/`. Leave `staged_directory` in place and retry cleanup. |

## Replacement and cleanup

For remaining work on a registered GitHub Issue, get user approval and run `gidd task.new --replace 001`. Write the remaining requirements and acceptance criteria to the returned `issue_path`. If the new ID is `002`, run `gidd 002.steps` after cleanup of 001 succeeds. To cancel the replacement, run `gidd 002.discard`. For a local task, use `gidd task.new`.

Save any copy of `issue.md` you need before running `gidd 001.cleanup`. If confirmation is required, review the files and changes, then run the full command in `next`. If the contents change, review them again and use the new confirmation value. After delivery, GIDD archives the contract and notes and removes the local Issue copy. When creating a task, GIDD attempts to delete archives older than 100 days.

For a dedicated worktree, cleanup verifies delivery, deletes the local working branch and releases the directory for reuse. For PRs, it also deletes the remote PR source branch (`git.push_branch` or the working branch name). To remove a released directory, check its path with `gidd worktree` and run `gidd worktree.remove <path>`. Before deleting the entire data directory, read its [README.md](worktree-directory.md).
