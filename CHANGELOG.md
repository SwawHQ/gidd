# Changelog

## v0.1.0 (unreleased)

GIDD runs on Windows x64 with Windows PowerShell 5.1.

- Define a local or GitHub Issue task in `contract.toml`. Review its ordered steps and authorizations with `gidd <task-id>.steps`.
- Publish an Issue, import an existing Issue, or work locally. Use the main workspace or a dedicated Git worktree.
- Deliver changes by local merge, direct push, or pull request. Check outgoing commits when tasks share a target branch.
- Use `gidd doctor --offline` to check local setup. Select English or Chinese command messages with `gidd lang.set en` or `gidd lang.set zh`. The built-in contract and Issue templates are in English.

### Installation notes

Project installations can leave untracked files that block merges. Review them before delivery. Ordinary commands run on Bun or Node.js. Tool forwarding requires Node.js. In PowerShell, pass Git revisions containing `^` directly to `git.exe` to avoid changes by `cmd.exe`.

See the [installation guide](skills/gidd/references/install.md) for setup and version checks.
