# GIDD-Managed Tools

by [Swaw](https://swaw.com) · [GIDD on GitHub](https://github.com/SwawHQ/gidd)

GIDD creates this directory to share tools and resources across all GIDD installations.
The `.cache/` directory may be cleaned up when no GIDD Skill instance is running.
Other resources may be cleaned up when you are certain that no code repository is using GIDD Skill.
To repair, run `tools.ensure.cmd` from the GIDD Skill installation directory.
Run `tools.ensure.cmd --help` for more usage information.

- `bun/`, `node/`, `gh/`, `git/`: Downloaded tools and related information.
- `bun.link.cmd`, `node.link.cmd`, `git.link.cmd`, `gh.link.cmd`: Independent tool launchers.
- `tool-bindings.json`: Git/gh bindings for GIDD commands.
- `config.toml`: Optional user language preference, shared by all repositories.
- `.cache/`: Data related to downloads, locking, recovery, etc.
- `.runtime-path-*`: Links to external tools. Only delete the links themselves; do not delete the target files they point to.
