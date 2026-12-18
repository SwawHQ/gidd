import { randomUUID } from 'node:crypto';
import { samePath } from '../../shared/managed-storage.mjs';
import { localWorkspaceOwner } from '../../shared/task-directory.mjs';
import { saveTask } from '../../shared/task-records.mjs';

const fail = reason => { throw new Error(reason); };

// A contribution never updates or resolves refs/heads/<base> in the local clone.
// Keep the exact upstream commit across retries even if the upstream branch advances.
async function prepareUpstreamBase({ storage, fetchPreparation }, task, connection) {
  if (!task.preparation) {
    const branch = task.delivery.remote.fetch.branch;
    const start = await connection.branchHead(branch, 'fetch');
    if (!start || (branch !== task.target_branch && !await connection.branchHead(task.target_branch, 'fetch')))
      fail('delivery_remote_target_missing');
    task.preparation = { start_commit: start, reference: 'refs/gidd/delivery/' + randomUUID() };
    saveTask(storage, task);
  }
  await fetchPreparation(connection, task.preparation);
  return task.preparation.start_commit;
}

async function prepareLocalBase(context, task, connection) {
  const { storage, repository, rows, refHead, ancestor, fetchPreparation, finishPreparation, fastForwardTarget } = context;
  const { delivery, target_branch: base } = task;
  const entryHead = async () => {
    const row = (await rows()).find(row => samePath(row.path, repository));
    if (row?.branch !== base) fail('delivery_target_branch_mismatch');
    return refHead(base);
  };
  if (!task.preparation) {
    const incoming = await connection.branchHead(delivery.remote.fetch.branch, 'fetch');
    const pr = delivery.mode === 'github-issue.pr-merge';
    if (pr && !await connection.branchHead(base)) fail('delivery_remote_target_missing');
    if (!incoming && (task.contract.git?.fetch_branch || pr)) fail('delivery_remote_target_missing');
    const previous = await entryHead();
    task.preparation = { start_commit: incoming ?? previous, previous_commit: previous,
      ...(incoming ? { reference: 'refs/gidd/delivery/' + randomUUID() } : {}) };
    saveTask(storage, task);
  }
  const planned = task.preparation;
  const start = planned.start_commit;
  await fetchPreparation(connection, planned);
  const actual = await entryHead();
  if (actual !== start) {
    if (actual !== planned.previous_commit) fail('delivery_target_changed');
    // Reject a rewind or divergence before any target mutation.
    if (await ancestor(start, actual)) { await finishPreparation(); fail('delivery_target_ahead'); }
    if (!await ancestor(actual, start)) { await finishPreparation(); fail('delivery_target_diverged'); }
    if (localWorkspaceOwner(storage, { branch: base })) {
      await finishPreparation();
      fail('delivery_context_exists');
    }
    await fastForwardTarget(connection, base, actual, start);
  }
  if (await entryHead() !== start) fail('delivery_target_changed');
  return start;
}

export function prepareGitHubBase(context, task, connection) {
  return task.delivery.mode === 'github-issue.pr-create'
    ? prepareUpstreamBase(context, task, connection)
    : prepareLocalBase(context, task, connection);
}
