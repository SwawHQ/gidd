import { localDeliveryCommit } from '../shared/local-delivery.mjs';
import { deliverLocalPush } from '../shared/local-push.mjs';
import { repositoryConnection } from '../shared/repository-remote.mjs';
import { prConnection } from '../shared/pull-requests.mjs';
import { saveTask } from '../shared/task-records.mjs';

const fail = reason => { throw new Error(reason); };

// A local Issue uses the native Git remote saved during workspace preparation.
// A GitHub Issue uses the account and remote binding of the registered task.
export async function pushTarget(context, { contract, record, workspace }, head) {
  const { repository, commandContext, localId, execute, signal } = context;
  if (workspace) return deliverLocalPush(repository, contract, commandContext, workspace, head, true, localId);
  const destination = contract.git?.push_branch ?? record.target_branch;
  const connection = await repositoryConnection(repository, { execute, signal, record });
  await connection.push(['--no-force'], head + ':refs/heads/' + destination);
  return { pushed_branch: destination, pushed_commit: head };
}

export async function pushMergedTarget(context, plan, head, source, saveMerge) {
  const { git, repository } = context;
  const { record } = plan;
  const commit = await localDeliveryCommit(record, source, head, args => git(repository, args));
  const saved = record.local_merge;
  // An indirect merge may only be identifiable by the target tip at verification time.
  // Keep this local result stable even if the target advances before cleanup.
  const changed = saved?.head !== source || saved.commit !== commit;
  if (changed && (plan.workspace || saved && !saved.commit)) saveMerge({ head: source, commit });
  return pushTarget(context, plan, head);
}

export async function pushPrSource(context, task, current, head, confirm) {
  const { repository, storage, execute, signal, ancestor } = context;
  const destination = task.contract.git?.push_branch ?? current.branch;
  const contribution = task.delivery.mode === 'github-issue.pr-create';
  const followup = contribution && task.pr && !confirm;
  const connection = followup
    ? await prConnection(repository, execute, signal, current)
    : await repositoryConnection(repository, { execute, signal, record: current, github: contribution });
  if (contribution) {
    await connection.verifyContribution();
    if (!await connection.branchHead(task.target_branch, 'fetch')) fail('delivery_remote_target_missing');
  }
  const ref = 'refs/heads/' + destination;
  const previous = task.published_head;
  const remote = await connection.branchHead(destination);
  const pending = task.pending_push;
  if (confirm) {
    if (!pending || pending.branch !== destination || pending.head !== confirm || remote !== pending.head)
      fail('delivery_push_confirmation_invalid');
    task.published_head = pending.head;
    delete task.pending_push;
    saveTask(storage, task);
    return { pushed_branch: destination, pushed_commit: confirm };
  }
  if (pending && remote === pending.head)
    throw Object.assign(new Error('delivery_push_unconfirmed'), { details: { branch: destination, commit: pending.head,
      previous_commit: previous ?? null } });
  if (remote !== (previous ?? null)) fail('delivery_push_branch_changed');
  if (previous && !await ancestor(previous, head)) fail('delivery_history_changed');
  if (previous !== head) {
    // A maintainer can retarget or close the PR without moving its source branch.
    if (followup) await connection.verifyFollowup(current, previous);
    task.pending_push = { branch: destination, head };
    saveTask(storage, task);
    const result = await connection.push(['--porcelain', '--force-with-lease=' + ref + ':' + (previous ?? '')], head + ':' + ref);
    // Git reports an identical competing push as up to date even with a lease.
    const flag = previous ? ' ' : '*';
    const status = result.split(/\r?\n/).find(line => line.slice(1).startsWith('\t' + head + ':' + ref + '\t'));
    if (status?.[0] === '=') {
      delete task.pending_push;
      saveTask(storage, task);
      fail('delivery_push_branch_changed');
    }
    if (status?.[0] !== flag) fail('delivery_remote_response_invalid');
    task.published_head = head;
    delete task.pending_push;
    saveTask(storage, task);
  } else if (pending) {
    delete task.pending_push;
    saveTask(storage, task);
  }
  return { pushed_branch: destination, pushed_commit: head };
}
