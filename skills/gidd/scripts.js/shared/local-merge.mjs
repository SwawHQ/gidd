import { checkWorkBranchOwner } from './task-registration.mjs';
import { readTasks } from './task-records.mjs';
import { inspectWorkspace } from './workspace-state.mjs';
import { readRecords, worktreeCommand } from '../commands/worktree/index.mjs';
import { registryLocation } from './managed-storage.mjs';
import { updateState } from './task-directory.mjs';
import { parseList } from './git-worktrees.mjs';
import { sameRepositoryPath } from './repository-command.mjs';

export function localMergeRecord(storage, id, workspace) {
  const matches = readRecords(registryLocation(storage), storage.path).filter(row => row.delivery.task === id);
  const record = matches[0];
  if (matches.length > 1 || (record && (record.branch !== workspace.work_branch ||
      record.target_branch !== workspace.branch)) || (workspace.id && workspace.id !== record?.id))
    throw new Error('task_workspace_changed');
  return record;
}

export async function prepareLocalMerge(repository, context, runtime, directory, snapshot, saved) {
  const { storage, lease, git } = context;
  const { contract, contractText, sha256 } = snapshot;
  const task = storage.registrationId;
  const branch = contract.git?.work_branch ?? 'gidd-task-' + task;
  const base = contract.target.branch;
  if (branch.toLowerCase() === base.toLowerCase()) throw new Error('worktree_branch_exists');
  const workspace = { branch: base, work_branch: branch, contract_sha256: sha256 };
  const current = localMergeRecord(storage, task, saved ?? workspace);
  if (current?.cleanup) throw new Error('worktree_cleanup_pending');
  if (current && !current.preparation) {
    const rows = parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
    const row = rows.find(item => sameRepositoryPath(item.path, current.path));
    if (row?.branch !== branch) throw new Error('worktree_branch_mismatch');
    const reason = await inspectWorkspace(row, { git, common: storage.common, same: sameRepositoryPath });
    if (reason && reason !== 'worktree_dirty') throw new Error(reason);
    if (!saved?.id) updateState(directory, { local_workspace: { ...workspace, id: current.id } });
    return { status: 'ready', path: current.path, branch, target_branch: base, delivery: current.delivery, state: 'assigned' };
  }
  if (!current) checkWorkBranchOwner(branch, readTasks(storage));
  // Keep the contract bound while Git creates or resumes the checkout.
  if (!saved) updateState(directory, { registered_contract_text: contractText, local_workspace: workspace });
  const delivery = { mode: 'direct-merge.local', task };
  try {
    const result = await worktreeCommand(repository, { action: 'acquire', base, branch, delivery },
      { ...runtime, storageLease: lease });
    updateState(directory, { local_workspace: { ...workspace, id: result.id } });
    return { ...result, delivery };
  } catch (error) {
    if (!saved && !localMergeRecord(storage, task, workspace))
      updateState(directory, { local_workspace: undefined, registered_contract_text: undefined });
    throw error;
  }
}
