---
name: gidd
description: "Includes Git, GitHub CLI, and Node.js/Bun setup. Handles everyday operations such as clone, push, Issue, PR, and Release, and 12 task flows completed by combining them, e.g.: 1) clarifying requirements and acceptance criteria to create a clear GitHub Issue; 2) creating a local Issue or claiming a GitHub Issue to develop, verify, and deliver against it; 3) enforcing a branch and dedicated workspace for parallel development, followed by an explicit merge process; 4) enforcing an online PR merge workflow; 5) creating a PR for an open-source project from a fork, and more. Most steps provide automated commands; users can separately authorize whether each step (including error handling such as merge conflicts) runs automatically. Beyond assisting with specific Git/GitHub tasks, process traceability/post-hoc verification (e.g., creating Issues, merging via PRs), parallel tasks, cross-agent collaboration/peer review (e.g., only opening a PR for another agent to review), and more can also be achieved directly."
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

> Simply using the CLI tools, or handling Git/GitHub operations on your own, does not require creating a task.

Check the environment: run `gidd doctor --offline` in the target repository and fix any issues following the hints.

List existing tasks: `gidd task`

Create a blank task: `gidd task.new` to get a task ID and task directory.

View the task's steps and authorization rules and proceed in order: `gidd <task-id>.steps` (for example, it prompts to complete the task flow or `issue.md`).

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
