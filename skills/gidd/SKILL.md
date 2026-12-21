---
name: gidd
description: "Sets up Git, GitHub CLI (gh), and Node.js/Bun automatically. Handles everyday operations (clone, push, Issue, PR, Release) as well as 12 task flows completed by combining them, such as: 1-clarifying requirements and acceptance criteria to file a GitHub Issue; 2-creating a local Issue or claiming a GitHub Issue to develop and deliver against its criteria; 3-using branches and dedicated worktrees for parallel development with an explicit merge workflow; 4-merging through an online PR workflow; 5-opening a PR for an open-source project from a fork... Most steps provide automated commands; users can separately authorize automatic execution for each step, including error handling (such as merge conflicts). Beyond direct Git/GitHub tasks, this skill also applies (and is even more valuable) when users need structured, traceable, auditable workflows (via Issues and PR merges) or cross-agent collaboration and peer review (such as opening a PR for another agent to review)."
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

> Borrowing the prepared CLI tools or running everyday step-by-step Git/GitHub operations does not require creating a task.

Check the environment: run `gidd doctor --offline` in the target repository and fix any issues following the hints.

List existing tasks: `gidd task`

Create a blank task: `gidd task.new` to get a task ID and task directory.

View task steps and permissions and proceed in order: `gidd <task-id>.steps` (for example, it prompts to configure the task flow or complete `issue.md`).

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
