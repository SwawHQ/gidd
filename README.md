# GIDD

[GitHub](https://github.com/SwawHQ) · [中文](README.zh-CN.md)

A Git Issue-Driven Development (GIDD) skill for AI agents, designed to make agent development more structured, controllable, and traceable, while supporting parallel development and multi-agent collaboration.

Centered on Issues, it uses branches, dedicated workspaces, PRs, and related mechanisms to organize the full process from clarifying requirements through development, verification, review, and delivery.

## Key capabilities

- **Environment setup**: Automatically prepares Git, GitHub CLI, and Node.js/Bun.
- **Basic operations**: Supports everyday operations such as clone, push, Issue, PR, and Release.
- **Task flows**: Includes 12 built-in composed task flows covering scenarios such as clarifying requirements, claiming tasks, parallel development, PR merges, and open-source contributions.
- **Controlled automation**: Most steps provide automated commands, and you can individually authorize whether the agent runs each step automatically, including exception handling such as merge conflicts.

## What this naturally enables

- **Process traceability and post-hoc verification**: Records the development process and delivery results through Issues, PRs, and related artifacts.
- **Parallel development**: Isolates different tasks using working branches and dedicated workspaces (worktrees).
- **Multi-agent collaboration and peer review**: For example, one agent completes development and opens a PR while another handles code review.

## How to use

Try asking your AI agent to do any of the following:

> Use GIDD to clone repository X.<br>
> Work on features X and Y in parallel.<br>
> Open a GitHub issue for feature X, then start work on it.<br>
> Review this repository and file a GitHub issue.<br>
> Check the open GitHub issues, claim one, and start work on it.

GIDD guides the agent through these steps:

1. **Check the environment.** Run `gidd doctor --offline` to check the local setup. Confirm the Git commit identity with the user as needed. For GitHub tasks, check the account and permissions separately.
2. **Run directly or create a task.** When simply using the tools or handling Git/GitHub operations on its own, the agent runs them directly; otherwise, it runs `gidd task` to list existing tasks or `gidd task.new` to create a blank task (assuming the final task ID is `001`).
3. **Agree on delivery.** Run `gidd 001.steps`. If the **task flow and step permissions** are missing, GIDD guides you through setting up the flow and asks the user as needed. Each task flow can specify its own GitHub account, credential provider, branch names, and remote URL (falling back to your existing git and gh settings without altering global config).
4. **Confirm the requirements.** Run `gidd 001.steps` again. GIDD may prompt the agent to complete `issue.md` or pull requirements from an existing GitHub issue, asking the user when needed.
5. **Prepare the workspace.** Run `gidd 001.workspace.prepare`. Depending on the flow, it uses the primary workspace or creates a dedicated Git worktree on its own working branch.
6. **Develop and deliver.** May include implementing the changes, self-checking against acceptance criteria, `git add`/`commit`, local merging, pushing, opening or merging a PR, and task cleanup.

Task state, notes, and replacements (`--replace`) are built in throughout the workflow for safe recovery after interruptions and smooth handoffs across sessions or agents.


## Installation

Currently supports Windows x64 (PowerShell 5.1). macOS and Linux support is planned.

**Choose one** of the following methods.

1. Ask your agent to install GIDD for one project or repository.

```text
Install the GIDD skill from https://github.com/SwawHQ/gidd for this project or repository only.
```

2. Ask your agent to install GIDD in your user directory.

```text
Install the GIDD skill from https://github.com/SwawHQ/gidd in my user directory so it is available to all projects and repositories.
```

3. Install it manually with `gh`.

```powershell
gh skill install SwawHQ/gidd skills/gidd --scope project
```

4. Or use npm.

```powershell
npx skills add SwawHQ/gidd --skill gidd
```

Before first use, run `tools.ensure.cmd` from the installed skill directory to prepare the tools.

Git can track GIDD files installed in a project repository. Ignore or commit them as needed.


## Data directories

GIDD stores repository settings, task records, and Git worktrees in `<target-repository>.gidd/`. The agent needs write access to this directory.

`tools.ensure.cmd` first looks for existing git, gh, and bun/node on the system, downloads them if needed, and sets them up portably in `~/.agents/skills.tools/gidd/`.

## Built-in task flow templates

Run `gidd task.flow.helper` to see the [built-in task flow templates](skills/gidd/references/flow/) and `gidd task.flow.recent [name]` to see recent task flows.

```text
local-issue.commit.toml                #Keep requirements locally, commit to the target branch without pushing
local-issue.commit-push.toml           #Keep requirements locally, commit to the target branch and push
local-issue.merge.toml                 #Keep requirements locally, work in a separate workspace and merge locally without pushing
local-issue.merge-push.toml            #Keep requirements locally, work in a separate workspace, merge locally, then push

github-issue.publish.toml              #Create a GitHub issue, archive the local task, and keep the issue open
github-issue.publish.commit-push.toml  #Publish requirements to a GitHub issue, commit to the target branch and push
github-issue.publish.merge-push.toml   #Publish requirements to a GitHub issue, work in a separate workspace, merge locally, then push
github-issue.publish.pr-merge.toml     #Publish requirements to a GitHub issue, work in a separate workspace and merge via a PR

github-issue.pull.commit-push.toml     #Pull requirements from a GitHub issue, commit to the target branch and push
github-issue.pull.merge-push.toml      #Pull requirements from a GitHub issue, work in a separate workspace, merge locally, then push
github-issue.pull.pr-create.toml       #Pull requirements from an upstream issue and submit a PR for maintainer review
github-issue.pull.pr-merge.toml        #Pull requirements from a GitHub issue, work in a separate workspace and merge via a PR
```

## Built-in commands

```text
gidd> .agents/skills/gidd/gidd help en
GIDD (Windows x64 / PowerShell 5.1)  by Swaw (https://swaw.com)
  gidd help en                                              #Show English help
  gidd help zh                                              #Show Chinese help
  gidd lang.set [zh|en]                                     #Set the global language; omit to use the system language
  gidd doctor [--offline]                                   #Check local setup, remote access and the default gh account

  gidd task.new [--replace <old-task-id>]                   #Create a task or get the pending replacement directory
  gidd task.flow.helper                                     #List task flow templates and their uses
  gidd task.flow.recent [name]                              #Show up to three recent task flows, optionally by template
  gidd task [--issue <number> | --pr <number>]              #List active tasks or filter by registered Issue or PR
  gidd <task-id>.doctor [--offline]                         #Check the task flow, remote settings and GitHub account
  gidd <task-id>.note ["<text>"]                            #Show notes or append a note
  gidd <task-id>.ref [include|exclude]                      #Show or set eligibility as a reference
  gidd <task-id>                                            #Show local task and workspace state
  gidd <task-id>.steps                                      #Read local issue.md and list steps, permissions and commands
  gidd <task-id>.gh.auth                                    #Verify the task's GitHub account or sign in if needed
  gidd <task-id>.issue.helper [name]                        #Show writing guidance and recent issues by template
  gidd <task-id>.issue.check                                #Check local issue.md and saved sync information offline
  gidd <task-id>.issue.compare [--sync]                     #Compare with GitHub and use --sync for safe local updates
  gidd <task-id>.workspace.prepare                           #Prepare the workspace specified by the task flow
  gidd <task-id>.issue.pull                                 #Copy the linked Issue title and body to the task
  gidd <task-id>.issue.push                                 #Publish a new Issue or update the linked Issue
  gidd <task-id>.push                                       #Push the working branch or task target branch by delivery mode
  gidd <task-id>.pr-create [--ready <pr-number>]            #Create a draft PR or mark the specified PR ready for review
  gidd <task-id>.merge [--message <title>]                  #Merge using the method specified in the flow
  gidd <task-id>.target-sync                                #Sync the task target branch after the PR merges
  gidd <task-id>.close-issue [--reason <reason>]            #Verify delivery and close as completed (default) or not_planned
  gidd <task-id>.cleanup                                    #Clean up a local task or release a registered task’s workspace
  gidd <task-id>.discard                                    #Discard a pending replacement task
  gidd worktree [<path>]                                    #List other worktrees or show the task and Git state for a workspace
  gidd worktree.remove <path>                               #Remove a released workspace and its registration

  gidd git [args...]                                        #Run the prepared Git
  gidd gh [args...]                                         #Run the prepared GitHub CLI
  gidd bun [args...]                                        #Run the prepared Bun
  gidd node [args...]                                       #Run the prepared Node.js
  gidd git remote add for.swaw.gidd <url>                   #Add a dedicated GIDD remote

Commit identity for this repository (run in the repository directory):
  gidd git config --local user.name "<name>"                #Set this repository's commit author name
  gidd git config --local user.email "<email>"              #Set this repository's commit author email

```

```text
gidd> .agents/skills/gidd/tools.ensure.cmd help en
GIDD tool preparation (Windows x64)  by Swaw (https://swaw.com)
  tools.ensure.cmd help en                   #Show English help
  tools.ensure.cmd help zh                   #Show Chinese help
  tools.ensure.cmd                           #Prepare a JS runtime, Git and gh
  tools.ensure.cmd git [--check | --force]   #Prepare, check or reinstall Git
  tools.ensure.cmd gh [--check | --force]    #Prepare, check or reinstall gh
  tools.ensure.cmd node [--check | --force]  #Prepare, check or reinstall Node
  tools.ensure.cmd bun [--check | --force]   #Prepare, check or reinstall Bun

  --check makes no changes; --force reinstalls the selected portable tool.

```

## References

[Install and maintain](skills/gidd/references/install.md)<br>
[Commands and arguments](skills/gidd/references/gidd.help.en.md)<br>
[Tool setup](skills/gidd/references/tools.ensure.help.en.md)<br>
[Task management and local data](skills/gidd/references/data.md)<br>
[Uninstall GIDD](skills/gidd/references/install.md#uninstall-gidd)<br>
[NVIDIA Agora: Git as Shared Memory for Collective Autonomous Research](https://arxiv.org/abs/2609.18094)
