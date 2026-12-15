---
name: gidd
description: Includes automatic git, gh, and bun/node setup. Provides a complete toolkit and workflow for issue-driven work (local or GitHub), safe parallel worktrees, multi-agent/cross-session handoffs, and everyday tasks like clone, push, Issue, PR, and Release.
license: MIT
metadata:
  repository: https://github.com/SwawHQ/gidd
---

The skill installation directory should contain the `tools.ensure.cmd` and `gidd.cmd` entry points.

## Available tools

```text
tools.ensure help  #Tool setup
#Example:
tools.ensure.cmd gh [--check | --force]  #Prepare, check or reinstall gh

gidd help  #Main command entry point
#Examples:
gidd gh auth login   #Sign in to GitHub
gidd node [args...]  #Run the prepared Node.js
```

## Development workflow

Check the environment: run `gidd doctor --offline` in the target repository and fix any issues following the hints.

List existing tasks: `gidd task`

Create a blank task: `gidd task.new` to get a task ID and task directory.

View task steps and permissions and proceed in order: `gidd <task-id>.steps`

Show full task status: `gidd <task-id>`

## Key notes

Repository-scoped resources—settings, task records, and Git worktrees—are stored in `<target-repository>.gidd/`.

Task records cannot automatically track every detail of progress. Users or agents can run `gidd <task-id>.note ["<text>"]` to view or append notes, or check progress from memory, workspace state, and conversation context.

Shared tools (`git`, `gh`, `bun`/`node`) and global settings are stored in `~/.agents/skills.tools/gidd/`.

## References

- [Install and update (Chinese)](references/install.md): installation paths, tool setup, and version verification.
- [GIDD glossary (Chinese)](references/glossary.md): terminology for tasks, contracts, workspaces, and delivery.
- [Commands and arguments](references/gidd.help.en.md): task, delivery, and tool commands.
- [Tool setup arguments](references/tools.ensure.help.en.md): preparing, checking, and repairing tools.
- [Local data directories](references/data.md): task records, worktrees, recovery, and cleanup.
- [Uninstall and cleanup (Chinese)](references/disable.md): removing the skill, shared tools, and local data.
