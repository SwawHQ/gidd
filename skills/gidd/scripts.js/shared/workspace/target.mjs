import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { worktreePaths } from '../git-worktrees.mjs';
import { samePath } from '../managed-storage.mjs';
import { plainPath } from '../storage.mjs';
import { localWorkspaceOwner } from '../task-directory.mjs';
import { readTasks } from '../task-records.mjs';

const fail = reason => { throw new Error(reason); };

export function checkTargetOwner(storage, current) {
  if (localWorkspaceOwner(storage, { branch: current.target_branch }) ||
      (current.delivery.task && readTasks(storage).some(other => other.target_branch === current.target_branch &&
        (other.workspace === 'target' || other.preparation && other.delivery.mode === 'github-issue.commit-push'))))
    fail('delivery_context_exists');
}

export async function checkCleanTarget({ git, common }, row, stagedTree) {
  plainPath(row.path);
  if (row.bare || row.locked || row.prunable) fail('delivery_target_unavailable');
  const paths = await worktreePaths(git, row.path);
  if (!paths || !samePath(paths.root, row.path) || !samePath(paths.common, common)) fail('delivery_target_unavailable');
  const directory = paths.gitDir;
  plainPath(directory);
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START', 'index.lock', 'HEAD.lock']
    .some(name => existsSync(join(directory, name)))) fail('delivery_target_busy');
  if ((await git(row.path, ['ls-files', '-v', '-z'])).split('\0').some(line => /^[a-zS] /.test(line))) fail('delivery_target_index_flags');
  if (await git(row.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'])) {
    if (!stagedTree || await git(row.path, ['ls-files', '--unmerged', '-z']) ||
        await git(row.path, ['diff', '--name-only', '-z', '--ignore-submodules=none']) ||
        await git(row.path, ['ls-files', '--others', '--exclude-standard', '-z']) ||
        await git(row.path, ['write-tree']) !== stagedTree) fail('delivery_target_dirty');
  }
}
