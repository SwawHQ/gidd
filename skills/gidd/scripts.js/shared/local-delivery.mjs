const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const fail = reason => { throw new Error(reason); };

export function validLocalMerge(value) {
  if (!value || !oid(value.head)) return false;
  if (value.commit !== undefined) return Object.keys(value).length === 2 && oid(value.commit);
  return Object.keys(value).length === 4 && oid(value.before) && oid(value.tree) &&
    typeof value.message === 'string' && !!value.message.trim() && !/[\x00-\x1f\x7f]/.test(value.message);
}

// Count the first-parent commits outside the base history without listing them.
// Both callers have already established that base is a strict ancestor of target.
async function firstParentCount(base, target, git) {
  const count = Number(await git(['rev-list', '--first-parent', '--count', base + '..' + target]));
  if (!Number.isSafeInteger(count) || count < 1) fail('delivery_merge_changed');
  return count;
}

export async function localMergeCommit(merge, target, git) {
  if (merge.commit) return merge.commit;
  if (target === merge.before) return null;
  if (await git(['merge-base', merge.before, target]) !== merge.before) fail('delivery_merge_changed');
  // Recover only the direct child with the planned parent and complete tree.
  const count = await firstParentCount(merge.before, target, git);
  const child = target + '~' + (count - 1);
  const result = await git(['show', '--no-patch', '--format=%H%n%P%n%T', child]);
  const [commit, parents, tree] = result.split('\n');
  if (!oid(commit) || parents !== merge.before || tree !== merge.tree) fail('delivery_merge_changed');
  return commit;
}

// A manual conflict resolution or an interrupted merge may leave no saved result.
// A fast-forward delivers the source itself. A merge delivers the commit on the
// target's first-parent chain, including any conflict resolutions.
export async function mergedTargetCommit(head, target, git) {
  if (head === target) return head;
  // On the first-parent chain, every commit after integration also contains head.
  // Find the oldest such commit even when head arrived through another branch.
  let included = 0, limit = await firstParentCount(head, target, git);
  while (included + 1 < limit) {
    const offset = Math.floor((included + limit) / 2);
    // The candidate cannot equal head in this range. Git omits head from the
    // independent tips exactly when it is an ancestor, regardless of clock skew.
    const tips = await git(['merge-base', '--independent', head, target + '~' + offset]);
    if (tips.split('\n').includes(head)) limit = offset;
    else included = offset;
  }
  const result = await git(['rev-list', '--first-parent', '--max-count=2', target + '~' + included]);
  const [commit, parent] = result.split('\n');
  if (!oid(commit)) fail('delivery_merge_changed');
  // The range excludes head itself when the target fast-forwarded to it.
  return parent === head ? head : commit;
}

export async function localDeliveryCommit(record, head, target, git) {
  const saved = record.local_merge;
  // An ordinary merge can include the source without completing the planned squash.
  const pending = saved && !saved.commit;
  if (pending && saved.head !== head) fail('delivery_merge_changed');
  if (!pending && await git(['merge-base', head, target]) === head) {
    if (record.delivery.mode !== 'local-issue.merge-push') return head;
    if (saved?.head === head && saved.commit && await git(['merge-base', saved.commit, target]) === saved.commit)
      return saved.commit;
    return mergedTargetCommit(head, target, git);
  }
  if (saved?.head !== head) fail('worktree_not_delivered');
  const commit = await localMergeCommit(saved, target, git);
  if (!commit || await git(['merge-base', commit, target]) !== commit) fail('worktree_not_delivered');
  return commit;
}
