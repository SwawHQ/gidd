import { createHash } from 'node:crypto';
import { remoteSelection } from './remote-binding.mjs';
import { remoteAddress } from './config.mjs';
import { checkPushBranchOwner, checkReceivingBranch } from './task-registration.mjs';
import { readTasks } from './task-records.mjs';
import { resolveLanguage } from './language.mjs';

export async function resolveLocalPushRemote(git, repository, branch) {
  const { remotes, pushName } = await remoteSelection(git, repository, branch);
  if (!remotes.includes(pushName) || pushName.startsWith('-')) throw new Error('remote_name_unavailable');
  const url = await git(repository, ['remote', 'get-url', '--push', '--all', pushName]);
  if (!url || /[\r\n]/.test(url)) throw new Error('remote_multiple_push_urls');
  return { url, pushName, digest: createHash('sha256').update(url).digest('hex') };
}

export async function inspectLocalPushTarget(repository, contract, git, saved, id) {
  const branch = contract.target.branch;
  const { url, pushName, digest } = await resolveLocalPushRemote(git, repository, branch);
  // Git expands the remote name for push, but resolves the resulting URL again for reads.
  const verificationUrl = await git(repository, ['ls-remote', '--get-url', '--', url]);
  if (verificationUrl !== url) throw Object.assign(new Error('delivery_remote_changed'), {
    details: { remote: pushName, hint: resolveLanguage() === 'en'
      ? 'Git resolved the push URL to a different address. Check url.*.insteadOf so push and verification use the same URL.'
      : 'Git 再次解析推送地址时指向了其他地址。请检查 url.*.insteadOf 规则，确保推送与核验使用同一地址。' },
  });
  const destination = contract.git?.push_branch ?? branch;
  if (contract.git?.push_url !== undefined && contract.git.push_url !== url)
    throw Object.assign(new Error('delivery_remote_changed'), { details: { hint: resolveLanguage() === 'en'
      ? 'Check that the Git push URL matches git.push_url in the contract.'
      : '请检查 Git 推送地址，使其与合同 git.push_url 一致。' } });
  if (saved && (saved.digest !== digest || saved.branch !== destination))
    throw Object.assign(new Error('delivery_remote_changed'), { details: {
      hint: resolveLanguage() === 'en'
        ? 'Restore the registered push URL or run gidd ' + id + '.workspace.prepare to review the new URL.'
        : '请恢复已登记的推送地址，或运行 gidd ' + id + '.workspace.prepare 核对新地址。'
    } });
  const identity = remoteAddress(url)?.identity;
  return { url, record: { name: pushName, digest, branch: destination, repository: identity } };
}

async function localPushTarget(repository, contract, { git, storage }, saved, id) {
  const target = await inspectLocalPushTarget(repository, contract, git, saved, id);
  const { repository: identity, digest } = target.record;
  const mode = contract.workspace === 'worktree' ? 'local-issue.merge-push' : 'local-issue.commit-push';
  const delivery = { mode, remote: { push: { repository: identity } } };
  checkPushBranchOwner({ delivery, contract, target_branch: contract.target.branch }, identity ? readTasks(storage) : [], storage, digest);
  return target;
}

export async function prepareLocalPush(repository, contract, context, workspace, confirm) {
  const { url, record } = await localPushTarget(repository, contract, context);
  const saved = workspace?.push;
  const id = context.storage.registrationId;
  if (workspace && (!saved || saved.branch !== record.branch)) throw new Error('task_invalid');
  if (saved && saved.digest !== record.digest) {
    const token = createHash('sha256').update(JSON.stringify([repository, id, workspace, record])).digest('hex');
    if (confirm !== token) return { confirmation: {
      status: 'confirmation_required', remote: record.name, branch: record.branch,
      previous_digest: saved.digest, digest: record.digest,
      hint: resolveLanguage() === 'en'
        ? 'The push URL changed. Check the listed remote with git remote get-url --push. After confirmation, run next to update the registration. Push separately as specified in the contract.'
        : '推送地址已变化。请用 git remote get-url --push 核对所列远端。确认后执行 next 更新登记，随后按合同另行推送。',
      next: 'gidd ' + id + '.workspace.prepare --confirm ' + token,
    } };
  } else if (confirm) throw new Error('invalid_arguments');
  try {
    await checkReceivingBranch(record.branch, true, patterns =>
      context.git(repository, ['ls-remote', '--heads', '--', url, ...patterns]));
  } catch (error) {
    if (error.message === 'delivery_git_failed') error.details = {
      remote: record.name, hint: resolveLanguage() === 'en'
        ? 'GIDD cannot read the push remote. Check the URL and permissions, then retry workspace preparation.'
        : '无法读取推送远端。请检查地址和访问权限后重试工作区准备。'
    };
    throw error;
  }
  return { record };
}

export async function deliverLocalPush(repository, contract, context, workspace, head, push, id) {
  if (!workspace.push) throw new Error('delivery_context_required');
  const { git } = context;
  const { url, record } = await localPushTarget(repository, contract, context, workspace.push, id);
  const ref = 'refs/heads/' + record.branch;
  if (push) {
    await git(repository, ['push', '--no-mirror', '--no-follow-tags', '--recurse-submodules=no',
      '--no-force', '--', record.name, head + ':' + ref]);
    return { pushed_branch: record.branch, pushed_commit: head };
  }
  // Query the push URL even when the fetch endpoint is a different repository.
  const undelivered = () => Object.assign(new Error('delivery_remote_not_delivered'), {
    details: { branch: record.branch, commit: head, hint: resolveLanguage() === 'en'
      ? 'Check the remote receiving branch. Follow the contract authorization to run gidd ' + id + '.push, then retry cleanup.'
      : '请核对远端接收分支，按合同授权执行 gidd ' + id + '.push 后重试清理。' },
  });
  const remote = await git(repository, ['ls-remote', '--refs', '--', url, ref]);
  const [tip, name] = remote.split('\t');
  if (name !== ref || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tip)) throw undelivered();
  if (tip !== head) {
    await git(repository, ['fetch', '--no-tags', '--no-write-fetch-head', '--recurse-submodules=no', '--', url, ref]);
    if (await git(repository, ['merge-base', head, tip]) !== head) throw undelivered();
  }
  if (!workspace.work_branch && await git(repository, ['rev-parse', 'HEAD']) !== head) throw new Error('delivery_history_changed');
}
