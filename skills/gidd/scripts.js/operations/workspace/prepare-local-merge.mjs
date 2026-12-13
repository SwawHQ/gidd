import { checkWorkBranchOwner } from '../../shared/task-registration.mjs';
import { readTasks } from '../../shared/task-records.mjs';
import { inspectWorkspace } from '../../shared/workspace-state.mjs';
import { localMergeRecord } from '../../shared/workspace/records.mjs';
import { samePath } from '../../shared/managed-storage.mjs';
import { updateState } from '../../shared/task-directory.mjs';
import { parseList } from '../../shared/git-worktrees.mjs';
import { executeWorktreeOperation } from '../worktree/index.mjs';

export async function prepareLocalMerge(repository, context, runtime, directory, snapshot, saved) {
  const { storage, lease, git } = context;
  const { contract, contractText, sha256, mode, push, confirm } = snapshot;
  const task = storage.registrationId;
  const branch = contract.git?.work_branch ?? 'gidd-task-' + task;
  const base = contract.target.branch;
  if (branch.toLowerCase() === base.toLowerCase()) throw new Error('worktree_branch_exists');
  const workspace = { branch: base, work_branch: branch, contract_sha256: sha256, push };
  const current = localMergeRecord(storage, task, saved ?? workspace);
  if (current?.cleanup) throw new Error('worktree_cleanup_pending');
  if (current && !current.preparation) {
    const rows = parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
    const row = rows.find(item => samePath(item.path, current.path));
    if (row?.branch !== branch) throw new Error('worktree_branch_mismatch');
    const reason = await inspectWorkspace(row, { git, common: storage.common, same: samePath });
    if (reason && reason !== 'worktree_dirty') throw new Error(reason);
    if (!saved?.id || confirm) updateState(directory, { local_workspace: { ...workspace, id: current.id } });
    return { status: 'ready', path: current.path, branch, target_branch: base, delivery: current.delivery, state: 'assigned' };
  }
  if (!current) checkWorkBranchOwner(branch, readTasks(storage));
  // Keep the contract bound while Git creates or resumes the checkout.
  if (!saved) updateState(directory, { registered_contract_text: contractText, local_workspace: workspace });
  const delivery = { mode, task };
  try {
    const result = await executeWorktreeOperation(repository, { action: 'acquire', base, branch, delivery },
      { ...runtime, storageLease: lease });
    updateState(directory, { local_workspace: { ...workspace, id: result.id } });
    return { ...result, delivery };
  } catch (error) {
    if (!saved && !localMergeRecord(storage, task, workspace))
      updateState(directory, { local_workspace: undefined, registered_contract_text: undefined });
    throw error;
  }
}
