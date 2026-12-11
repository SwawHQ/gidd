import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { plainPath } from './storage.mjs';
import { worktreePaths } from './git-worktrees.mjs';

// State describes management and checkout health, independent of delivery mode.
// Ordinary edits are expected while a workspace remains assigned to its task.
export function workspaceState({ managed = true, released = false, reason } = {}) {
  if (!managed) return 'unmanaged';
  if (reason && !(reason === 'worktree_dirty' && !released)) return 'needs_check';
  return released ? 'available' : 'assigned';
}

async function visitRecords(git, path, args, visit) {
  const text = await git(path, args, undefined, visit);
  if (text) for (const row of text.split('\0')) if (row) visit(row);
}

export async function inspectWorkspace(row, { git, common, same, includeIgnored = false }) {
  if (!row || !existsSync(row.path)) return 'worktree_missing';
  try { plainPath(row.path); } catch { return 'worktree_reparse_path'; }
  if (row.bare || row.locked || row.prunable) return 'worktree_unavailable';
  const paths = await worktreePaths(git, row.path);
  if (!paths || !same(paths.root, row.path) || !same(paths.common, common)) return 'worktree_repository_mismatch';
  const gitDir = paths.gitDir;
  plainPath(gitDir);
  const operations = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START', 'index.lock', 'HEAD.lock'];
  if (operations.some(name => existsSync(join(gitDir, name)))) return 'worktree_operation_in_progress';
  // Index flags can hide edits from status. Never infer availability from them.
  let hidden = false, dirty = false;
  await visitRecords(git, row.path, ['ls-files', '-v', '-z'], entry => { if (/^[a-zS] /.test(entry)) hidden = true; });
  if (hidden) return 'worktree_index_flags';
  await visitRecords(git, row.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'], () => { dirty = true; });
  if (dirty) return 'worktree_dirty';
  // Reuse preserves ignored caches. Removal must check them separately.
  if (includeIgnored && await git(row.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])) return 'worktree_ignored_files';
  return null;
}

export async function dirtyCheckoutVersion(repository, git, includeHead = false) {
  const status = [];
  await visitRecords(git, repository, ['status', '--porcelain=v2', ...(includeHead ? ['--branch'] : []), '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none'], row => status.push(row));
  const files = [], entries = [];
  for (const row of status) {
    if (includeHead && row.startsWith('# ')) {
      if (row.startsWith('# branch.oid ')) entries.push([row]);
      continue;
    }
    // Porcelain v2 uses nine fields before the path for an unmerged entry.
    // Keep the full row in the snapshot, including all three index object IDs.
    const match = /^(?:1 (?:[^ ]+ ){7}|u (?:[^ ]+ ){9}|\? )([\s\S]+)$/.exec(row);
    if (!match) throw new Error('worktree_state_changed');
    const name = match[1], path = join(repository, name);
    files.push(name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    // A deleted tracked file may now be a directory. Git reports its visible
    // children separately, including their index versions when staged.
    if (stat?.isDirectory() && /^1 (?:D\S|\SD) N\.\.\. /.test(row)) {
      entries.push([row, null]);
      continue;
    }
    let content = null;
    if (stat?.isSymbolicLink()) content = readlinkSync(path);
    else if (stat?.isFile()) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      content = hash.digest('hex');
    } else if (stat?.isDirectory() && (/^[1u] \S+ S/.test(row) || row.startsWith('? ') && existsSync(join(path, '.git')))) {
      // An uninitialized submodule can be an empty directory. Do not let Git
      // walk up to the parent repository when reading the submodule HEAD.
      if (existsSync(join(path, '.git'))) {
        content = (await dirtyCheckoutVersion(path, git, true)).entries;
      }
    } else if (stat) throw new Error('worktree_dirty');
    entries.push([row, content]);
  }
  return { entries, files };
}
