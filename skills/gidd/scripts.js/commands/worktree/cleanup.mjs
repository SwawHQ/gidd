import { remoteAddress } from '../../shared/config.mjs';
import { prConnection } from '../../shared/pull-requests.mjs';
import { branchDetails } from '../../shared/workspace-branch.mjs';
import { localDeliveryCommit } from '../../shared/local-delivery.mjs';

const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const fail = reason => { throw new Error(reason); };
export function validCleanupRecord(value) {
  return value && oid(value.head) && ['github-issue.merge-push', 'local-issue.merge', 'github-issue.pr-merge'].includes(value.mode) &&
    Object.keys(value).every(name => ['head', 'mode', 'pr', 'identity'].includes(name)) &&
    (value.mode !== 'github-issue.pr-merge' ? Object.keys(value).length === 2 :
      Number.isSafeInteger(value.pr) && value.pr > 0 &&
      typeof value.identity === 'string' && remoteAddress(value.identity)?.identity === value.identity);
}

export async function cleanupWorktree({ repository, record, git, rows, inspect, key, report, save, execute, signal, account, contract, publishedHead, pr, taskId }) {
  const mode = record.delivery.mode;
  if (!record.branch || !record.target_branch || !record.start_commit || record.branch === record.target_branch) fail('worktree_delivery_metadata_missing');
  if (record.cleanup && record.cleanup.mode !== mode) fail('worktree_cleanup_mode_mismatch');
  const branchRef = 'refs/heads/' + record.branch, targetRef = 'refs/heads/' + record.target_branch;
  for (const ref of [branchRef, targetRef]) await git(repository, ['check-ref-format', ref]);
  const localHead = async () => {
    // for-each-ref also matches descendants, so filter the complete ref name.
    const refs = await git(repository, ['for-each-ref', '--format=%(refname) %(objectname) %(symref)', branchRef]);
    const line = refs.split('\n').find(value => value.startsWith(branchRef + ' '));
    if (!line) return null;
    const [head, symbolic] = line.slice(branchRef.length + 1).split(' ');
    if (symbolic) fail('worktree_branch_changed');
    return head;
  };
  const original = (await rows()).find(item => key(item.path) === key(record.path));
  const reason = await inspect(original);
  if (reason) fail(reason);
  if (record.ready_head && original.branch)
    throw Object.assign(new Error('worktree_state_changed'), {
      details: { path: record.path, ...branchDetails(null, original.branch) },
    });
  if (original.branch !== record.branch && !(record.cleanup && original.detached && original.head === record.cleanup.head))
    throw Object.assign(new Error('worktree_branch_mismatch'), {
      details: { path: record.path, ...branchDetails(record.branch, original.branch) },
    });
  const head = record.cleanup?.head ?? original.head;
  if (!oid(head) || original.head !== head || (original.branch !== record.branch &&
      !(record.cleanup && original.detached))) fail('worktree_branch_mismatch');
  const branchHead = await localHead();
  if (branchHead !== head && !(record.cleanup && branchHead === null)) fail('worktree_branch_changed');
  if ((await rows()).some(row => row.branch === record.branch && key(row.path) !== key(record.path))) fail('worktree_branch_checked_out_elsewhere');
  const ancestor = async (from, to) => {
    const base = await git(repository, ['merge-base', from, to]);
    if (base !== from) fail('worktree_not_delivered');
  };
  await ancestor(record.start_commit, head);
  const target = await git(repository, ['rev-parse', '--verify', targetRef + '^{commit}']);
  let connection, proof, remoteHead;
  if (mode !== 'github-issue.pr-merge') {
    const commit = await localDeliveryCommit(record, head, target, args => git(repository, args));
    if (record.local_merge && !record.local_merge.commit) record.local_merge = { head, commit };
  } else {
    connection = await prConnection(repository, execute, signal, { ...record, github_account: account, contract });
    if (record.cleanup && record.cleanup.identity !== connection.target.repository) fail('worktree_cleanup_remote_changed');
    proof = await connection.proof({ ...record, contract, pr, published_head: publishedHead }, head, record.cleanup?.pr);
    await ancestor(proof.merge, target); // includes squash/rebase result in local target
    remoteHead = (await connection.remoteHead(contract?.git?.push_branch ?? record.branch)).head;
    if (remoteHead !== null && remoteHead !== head) fail('worktree_remote_branch_changed');
  }
  // Persist only resource cleanup evidence. On interruption retain the source
  // commit, chosen PR and mode; the same command can resume after ref deletion.
  record.cleanup = { head, mode, ...(proof ? { pr: proof.number,
    identity: connection.target.repository } : {}) };
  delete record.ready_head;
  save();
  const progress = { detached: !!original.detached, local_branch_deleted: branchHead === null, remote_branch_deleted: null };
  try {
    const before = (await rows()).find(item => key(item.path) === key(record.path));
    if (!before || before.head !== head || (before.branch !== record.branch && !before.detached)) fail('worktree_state_changed');
    const changed = await inspect(before);
    if (changed) fail(changed);
    if (!before.detached) await git(record.path, ['checkout', '--detach', '--no-overwrite-ignore', '--no-recurse-submodules', head, '--']);
    progress.detached = true;
    if (connection) {
      if (remoteHead !== null) await connection.removeRemote(contract?.git?.push_branch ?? record.branch, remoteHead);
      progress.remote_branch_deleted = true;
    }
    const current = await rows(), detached = current.find(item => key(item.path) === key(record.path));
    if (!detached?.detached || detached.head !== head || current.some(row => row.branch === record.branch)) fail('worktree_state_changed');
    const after = await inspect(detached);
    if (after) fail(after);
    const tip = await localHead();
    if (tip !== null) {
      if (tip !== head) fail('worktree_branch_changed');
      // branch -d checks upstream/HEAD instead of the recorded target, and -D
      // lacks an expected-old-OID argument. Delete only our verified ref value.
      await git(repository, ['update-ref', '--no-deref', '-d', branchRef, head]);
    }
    progress.local_branch_deleted = true;
    const config = await git(repository, ['config', '--local', '--list', '--name-only']);
    if (config.split('\n').some(name => name.startsWith('branch.' + record.branch + '.')))
      await git(repository, ['config', '--local', '--remove-section', 'branch.' + record.branch]);
    record.ready_head = head;
    save(); // publish only after all selected cleanup operations succeed
    return report({ id: record.id, path: record.path, branch: record.branch, head, state: 'available',
      ...(proof ? { pr: proof.number } : {}), ...progress });
  } catch (error) {
    return { ...report({ id: record.id, path: record.path, branch: record.branch, state: 'needs_check', ...progress }),
      status: 'error', reason: /^[a-z][a-z0-9_]*$/.test(error.message) ? error.message : 'operation_failed',
      retry: `${taskId}.cleanup` };
  }
}
