import { dirname } from 'node:path';
import { prepareLocalMerge } from './prepare-local-merge.mjs';
import { prepareLocalPush } from '../../shared/local-push.mjs';
import { updateState } from '../../shared/task-directory.mjs';
import { issueDocument } from '../../shared/local-tasks.mjs';
import { inspectWorkspace } from '../../shared/workspace-state.mjs';
import { parseList } from '../../shared/git-worktrees.mjs';
import { inspectContractRepository } from '../../shared/task-contract.mjs';
import { samePath } from '../../shared/managed-storage.mjs';
import { readTasks } from '../../shared/task-records.mjs';
import { readCreatePending } from '../../shared/create-pending.mjs';

export async function prepareLocalWorkspace({ repository, commandContext: context, execute, signal, cwd }, options, state) {
  const { source, localId, contract, contractText, sha256, mode, confirm } = options;
  const { storage } = context;
  const directory = dirname(source);
  const pending = readCreatePending(storage);
  if (state.issue || state.issue_sync || (pending && samePath(pending.source, source)))
    throw new Error('issue_binding_mismatch');
  if (issueDocument(directory).template) throw new Error('draft_issue_invalid');
  if (!samePath(await context.git(cwd, ['rev-parse', '--show-toplevel']), repository)) throw new Error('task_entry_required');
  await inspectContractRepository(contract, context.git, mode);
  let push;
  if (contract.push_from) {
    const target = await prepareLocalPush(repository, contract, context, state.local_workspace, confirm);
    if (target.confirmation) return { schema: 'gidd.task-command/v1', task: localId, ...target.confirmation };
    push = target.record;
  }
  if (contract.workspace === 'worktree') {
    const result = await prepareLocalMerge(repository, context, { execute, signal }, directory,
      { contract, contractText, sha256, mode, push, confirm }, state.local_workspace);
    return { ...result, schema: 'gidd.task-command/v1', task: localId };
  }
  if (!state.local_workspace && readTasks(storage).some(row => row.workspace === 'target' || row.preparation && row.delivery.mode === 'github-issue.commit-push')) throw new Error('delivery_context_exists');
  const checkout = parseList(await context.git(repository, ['worktree', 'list', '--porcelain', '-z']))
    .find(row => samePath(row.path, repository));
  const reason = await inspectWorkspace(checkout, { git: context.git, common: storage.common, same: samePath });
  if (reason && reason !== 'worktree_dirty') throw new Error(reason);
  await context.git(repository, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!state.local_workspace || confirm) updateState(directory, {
    registered_contract_text: contractText,
    local_workspace: { branch: contract.target.branch, contract_sha256: sha256, push },
  });
  return { schema: 'gidd.task-command/v1', status: 'ready', task: localId, workspace: repository, target_branch: contract.target.branch };
}
