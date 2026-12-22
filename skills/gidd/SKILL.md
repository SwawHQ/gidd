---
name: gidd
description: "Sets up Git, GitHub CLI (gh), and Node.js or Bun automatically. Handles everyday tasks like cloning repositories, pushing changes, and managing Issues, PRs, and Releases. Combines these operations into 12 built-in task flows, including 1) clarifying requirements and acceptance criteria before filing a GitHub Issue, 2) creating a local Issue or picking up a GitHub Issue and delivering changes that meet its acceptance criteria, 3) developing in parallel on separate branches in dedicated worktrees, then merging as agreed, 4) merging through a PR on GitHub, and 5) opening a PR from a fork of an open-source project. Commands automate most steps. Users can authorize agents to run each step automatically and separately authorize error handling (such as resolving merge conflicts). GIDD also supports traceable work through Issues and PR merges, parallel tasks, and collaboration between agents. For example, one agent can open a PR and leave the review to another."
license: MIT
metadata:
  repository: https://github.com/SwawHQ/gidd
---

The skill installation directory should contain the `tools.ensure.cmd` and `gidd.cmd` entry points.

## Available tools

> Can be used directly for everyday Git/GitHub operations.

```text
tools.ensure.cmd help  #Tool setup
#Example:
tools.ensure.cmd gh [--check | --force]  #Prepare, check or reinstall gh

gidd help  #Main command entry point
#Examples:
gidd gh auth login   #Sign in to GitHub
gidd node [args...]  #Run the prepared Node.js
```

## Task flow templates

Run `gidd task.flow.helper`, or see [references/flow/](references/flow/).

## Using task flow mode

> You can use the prepared tools and perform everyday Git/GitHub operations without creating a task.

Check the environment: run `gidd doctor --offline` in the target repository and fix any issues following the hints.

List existing tasks: `gidd task`

Create a blank task: `gidd task.new` to get a task ID and task directory.

Run `gidd <task-id>.steps` to view the steps and permissions. Follow the steps in order. GIDD may prompt you to configure the task flow or complete `issue.md`.

Show full task status: `gidd <task-id>`

## Key notes

Repository-scoped resources—settings, task records, and Git worktrees—are stored in `<target-repository>.gidd/`.

Task records cannot automatically track every detail of progress. Users or agents can run `gidd <task-id>.note ["<text>"]` to view or append notes, or check progress from memory, workspace state, and conversation context.

Shared tools (`git`, `gh`, `bun`/`node`) and global settings are stored in `~/.agents/skills.tools/gidd/`.

## References

- [Installation and maintenance](references/install.md) covers installation, updates and removal.
- [Task management](references/data.md) covers task flows, delivery, recovery and cleanup.
- [Commands and arguments](references/gidd.help.en.md)
- [Tool setup](references/tools.ensure.help.en.md)
