import { localMergeCommit, mergedTargetCommit } from '../shared/local-delivery.mjs';
import { samePath } from '../shared/managed-storage.mjs';
import { prConnection } from '../shared/pull-requests.mjs';
import { repositoryConnection } from '../shared/repository-remote.mjs';
import { checkTargetOwner, checkCleanTarget } from '../shared/workspace/target.mjs';

const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const fail = reason => { throw new Error(reason); };

export async function mergePr({ repository, execute, signal }, task, current, source, { method, message }) {
  if (task.published_head !== source) fail('pr_push_required');
  const connection = await prConnection(repository, execute, signal, { ...current, github_account: task.github_account });
  const result = await connection.merge(current, source, { method, message });
  return { merged: true, pr: result.number, merge_commit: result.merge, already_merged: result.already_merged };
}

export async function mergeLocal(context, current, source, { method, message, saveMerge }) {
  const { repository, git, rows, refHead, ancestor, storage, execute, signal } = context;
  const defaultMessage = current.delivery.task ? 'chore: merge task ' + current.delivery.task : 'chore: merge issue #' + current.issue;
  const previous = await refHead(current.target_branch);
  if (!await ancestor(current.start_commit, previous)) fail('delivery_history_changed');
  let planned = current.local_merge;
  const checkouts = (await rows()).filter(row => row.branch === current.target_branch);
  if (checkouts.length > 1) fail('delivery_target_ambiguous');
  if (await ancestor(source, previous) && (!planned || planned.commit)) {
    // A retry after later target commits must keep the original delivery proof.
    if (planned?.head !== source || !await ancestor(planned.commit, previous)) {
      const commit = current.delivery.mode === 'local-issue.merge-push'
        ? await mergedTargetCommit(source, previous, args => git(repository, args)) : previous;
      saveMerge({ head: source, commit });
    }
    return { merged: true, target_head: previous, already_merged: true };
  }
  if (planned && !planned.commit && (planned.head !== source ||
      method && method !== 'squash' || message !== undefined && message !== planned.message))
    fail('delivery_merge_changed');
  if (planned?.head === source) {
    const commit = await localMergeCommit(planned, previous, args => git(repository, args));
    if (commit && await ancestor(commit, previous)) {
      saveMerge({ head: source, commit });
      return { merged: true, target_head: previous, merge_commit: commit, already_merged: true };
    }
  }
  checkTargetOwner(storage, current);
  if (current.delivery.task && (!checkouts.length || !samePath(checkouts[0].path, repository)))
    fail('delivery_target_checkout_required');
  if (method === 'squash' || planned && !planned.commit) {
    if (!checkouts.length) fail('delivery_target_checkout_required');
    const checkout = checkouts[0];
    const connection = current.delivery.task ? { git } : await repositoryConnection(repository, { execute, signal, record: current });
    await checkCleanTarget(context, checkout, planned && !planned.commit ? planned.tree : undefined);
    if (checkout.head !== previous || await refHead(current.branch) !== source) fail('delivery_target_changed');
    try {
      if (!planned || planned.commit) {
        const tree = await connection.git(checkout.path, ['merge-tree', '--write-tree', '--no-messages', previous, source]);
        if (!oid(tree)) fail('delivery_merge_unconfirmed');
        planned = { head: source, before: previous, tree, message: message ?? defaultMessage };
        saveMerge(planned);
      }
      const before = (await rows()).find(row => samePath(row.path, checkout.path));
      if (before?.branch !== current.target_branch || before.head !== previous || previous !== planned.before ||
          await refHead(current.target_branch) !== previous || await refHead(current.branch) !== source) fail('delivery_target_changed');
      if (await git(checkout.path, ['write-tree']) !== planned.tree) {
        await checkCleanTarget(context, checkout);
        // Use the same ort plan as merge-tree, independent of branch merge options.
        await connection.git(checkout.path, ['-c', 'submodule.recurse=false',
          '-c', 'branch.' + current.target_branch + '.mergeOptions=', 'merge', '--squash', '--ff', '-s', 'ort',
          '--no-edit', '--no-autostash', '--no-overwrite-ignore', source]);
      }
      await checkCleanTarget(context, checkout, planned.tree);
      const staged = (await rows()).find(row => samePath(row.path, checkout.path));
      if (staged?.branch !== current.target_branch || staged.head !== previous ||
          await git(checkout.path, ['write-tree']) !== planned.tree || await refHead(current.target_branch) !== previous ||
          await refHead(current.branch) !== source) fail('delivery_target_changed');
      await connection.git(checkout.path, ['-c', 'submodule.recurse=false', 'commit', '--allow-empty', '-m', planned.message]);
    } catch (error) {
      if (['delivery_remote_failed', 'delivery_git_failed'].includes(error.message)) fail('delivery_merge_failed');
      throw error;
    }
    const merged = await refHead(current.target_branch);
    const commit = await localMergeCommit(planned, merged, args => git(repository, args));
    if (!commit || commit !== merged || await refHead(current.branch) !== source) fail('delivery_merge_unconfirmed');
    saveMerge({ head: source, commit });
    return { merged: true, target_head: merged, merge_commit: commit, already_merged: false };
  }
  if (!checkouts.length) {
    if (!await ancestor(previous, source)) fail('delivery_target_checkout_required');
    if ((await rows()).some(row => row.branch === current.target_branch)) fail('delivery_target_changed');
    await git(repository, ['update-ref', '--no-deref', 'refs/heads/' + current.target_branch, source, previous]);
  } else {
    const checkout = checkouts[0];
    const connection = current.delivery.task ? { git } : await repositoryConnection(repository, { execute, signal, record: current });
    await checkCleanTarget(context, checkout);
    const before = (await rows()).find(row => samePath(row.path, checkout.path));
    if (before?.branch !== current.target_branch || before.head !== previous || await refHead(current.branch) !== source)
      fail('delivery_target_changed');
    try {
      await connection.git(checkout.path, ['-c', 'submodule.recurse=false', 'merge', '--ff', '--no-squash',
        '--no-edit', '--no-autostash', '--no-overwrite-ignore', '-m', message ?? defaultMessage, source]);
    } catch (error) {
      // Preserve conflicts for the direct_merge_error stage; never abort or reset them automatically.
      if (['delivery_remote_failed', 'delivery_git_failed'].includes(error.message)) fail('delivery_merge_failed');
      throw error;
    }
  }
  const merged = await refHead(current.target_branch);
  if (!await ancestor(source, merged)) fail('delivery_merge_unconfirmed');
  saveMerge({ head: source, commit: merged });
  return { merged: true, target_head: merged, already_merged: false };
}
