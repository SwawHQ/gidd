import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { atomicWrite } from '../../shared/managed-storage.mjs';
import { issueParts, isIssueTemplate } from '../../shared/local-tasks.mjs';
import { taskState, updateState } from '../../shared/task-directory.mjs';
import { documentHash, issueCopyStatus, issueText, normalizeIssueText, readLocalIssue } from '../../shared/issue-sync.mjs';
import { readIssue, patchIssue } from '../../shared/issues.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { inspectContractRepository } from '../../shared/task-contract.mjs';
import { remoteIdentity } from '../../shared/remote-binding.mjs';

const reviewHint = '请复核变更后的需求和验收清单，判断是否需要调整开发计划或补做自验。';

export async function inspectTaskIssue(directory, contract, record, options, { git, execute, signal }) {
  const saved = taskState(directory).issue_sync;
  const number = contract.github?.issue?.number ?? record?.issue;
  if (options.action === 'steps' && !number && !saved) return {};
  if (options.action === 'steps' && saved?.sha256 && saved.number === number)
    return { issue_sync: { status: 'cached', number, url: saved.url } };
  try {
    const issue_sync = await checkTaskIssue(directory, contract, { record, git, execute, signal, transfer: options.transfer, confirm: options.confirm,
      sync: options.action === 'steps' || options.sync });
    return options.transfer && issue_sync.status === 'confirmation_required'
      ? { status: issue_sync.status, issue_sync } : { issue_sync };
  } catch (error) {
    if (options.action !== 'steps' || error.message === 'issue_binding_mismatch') throw error;
    return { issue_sync: { status: 'unverified', number, code: error.message,
      hint: '请检查远端 Issue 和仓库账号后，重新运行此任务的 issue.check --sync。' } };
  }
}

export async function checkDeliveryIssue(directory, record, { localOnly, execute, signal }) {
  const saved = taskState(directory).issue_sync;
  const path = join(directory, 'issue.md');
  const local = readLocalIssue(path);
  const localHash = local === null ? null : documentHash(local);
  const check = 'gidd ' + basename(directory) + '.issue.check';
  let result;
  if (localOnly && saved?.sha256 && saved.number === record.issue) {
    if (localHash === saved.sha256) return;
    result = { status: 'local_changed', path, hint: check };
  } else {
    result = await checkTaskIssue(directory, record.contract, { record, execute, signal });
    if (result.status === 'equal') {
      if (!saved?.sha256 || saved.sha256 === localHash) return;
      result = { ...result, status: 'baseline_changed', hint: check + ' --sync' };
    }
  }
  throw Object.assign(new Error('delivery_issue_changed'), { details: result });
}

async function checkTaskIssue(directory, contract, { record, git, execute, signal, sync, transfer, confirm }) {
  const state = taskState(directory), saved = state.issue_sync;
  const number = contract.github?.issue?.number ?? state.issue;
  if ((saved && saved.number !== number) || (state.issue && state.issue !== number))
    throw new Error('issue_binding_mismatch');
  if (!number && transfer) throw new Error('issue_binding_required');
  if (!number) return { status: 'unbound' };
  const repository = contract.target.repository;
  const connection = await repositoryConnection(repository, { execute, signal, github: true,
    record: record ?? { target_branch: contract.target.branch, contract, github_account: contract.github?.account,
      delivery: { remote: remoteIdentity(await inspectContractRepository(contract, git)) } } });
  const url = connection.target.repository + '/issues/' + number;
  if (saved && saved.url.toLowerCase() !== url.toLowerCase()) throw new Error('issue_binding_mismatch');
  const issue = await readIssue(connection, number, { document: true });
  if (transfer) return transferIssue(directory, connection, issue, url, transfer, confirm);
  return checkIssueCopy(directory, issue, url, sync);
}

export function checkIssueCopy(directory, issue, url, sync, local = readLocalIssue(join(directory, 'issue.md'))) {
  const { number } = issue, saved = taskState(directory).issue_sync;
  if (saved && (saved.number !== number || saved.url.toLowerCase() !== url.toLowerCase()))
    throw new Error('issue_binding_mismatch');
  const remote = issueText(issue);
  const remoteHash = documentHash(remote);
  const path = join(directory, 'issue.md');
  const base = saved?.sha256;
  let status = issueCopyStatus(local, remoteHash, base);
  if (sync) {
    if (status === 'remote_changed' || status === 'equal') {
      const current = readLocalIssue(path);
      if (current !== local) return checkIssueCopy(directory, issue, url, false, current);
    }
    if (status === 'remote_changed') {
      atomicWrite(path, remote);
      status = 'synchronized';
    }
    const sha256 = ['equal', 'synchronized'].includes(status) ? remoteHash : base;
    if (!saved || saved.sha256 !== sha256) updateState(directory, { issue_sync: { number, url, sha256 } });
  }
  const prefix = 'gidd ' + basename(directory);
  const hint = status === 'synchronized' || (sync && status === 'equal' && base && base !== remoteHash) ? reviewHint
    : status === 'equal' ? undefined : '采用远端内容运行 ' + prefix + '.issue.pull；发布本地内容运行 ' + prefix + '.issue.push。';
  return { number, url, status, path, hint };
}

async function transferIssue(directory, connection, issue, url, transfer, confirm) {
  const { number } = issue;
  const local = readLocalIssue(join(directory, 'issue.md'));
  const result = checkIssueCopy(directory, issue, url, false, local);
  if (result.status === 'equal') return checkIssueCopy(directory, issue, url, true, local);
  const remote = issueText(issue);
  const pulling = transfer === 'pull';
  const document = !pulling && issueParts(local);
  if (!pulling && (!document || !document[1].trim() || !document[2].trim() || isIssueTemplate(local))) throw new Error('draft_issue_invalid');
  const version = (copy, upstream) => createHash('sha256')
    .update(JSON.stringify([directory, url, transfer, copy, upstream])).digest('hex');
  const preview = (copy, upstream) => ({ ...result, status: 'confirmation_required', local: copy, remote: upstream,
    next: 'gidd ' + basename(directory) + '.issue.' + transfer + ' --confirm ' + version(copy, upstream) });
  const token = version(local, remote);
  if ((confirm || result.status !== (pulling ? 'remote_changed' : 'local_changed')) && confirm !== token)
    return preview(local, remote);
  if (pulling) {
    const current = readLocalIssue(result.path);
    if (current !== local) return preview(current, remote);
    atomicWrite(result.path, remote);
  } else {
    await connection.verifyRemote();
    // GitHub does not document conditional PATCH for Issues. Recheck just before writing.
    const latest = await readIssue(connection, number, { document: true });
    const current = readLocalIssue(result.path);
    if (latest.title !== issue.title || latest.body !== issue.body || current !== local)
      return preview(current, issueText(latest));
    const patch = {};
    if (document[1] !== latest.title) patch.title = document[1];
    if (normalizeIssueText(document[2]) !== normalizeIssueText(latest.body)) patch.body = document[2];
    await patchIssue(connection, number, patch);
    const updated = await readIssue(connection, number, { document: true });
    if (('title' in patch && updated.title !== patch.title) || ('body' in patch && normalizeIssueText(updated.body) !== normalizeIssueText(patch.body)))
      throw new Error('issue_update_unconfirmed');
    if (checkIssueCopy(directory, updated, url, false).status !== 'equal') throw new Error('issue_copy_changed');
  }
  updateState(directory, { issue_sync: { number, url, sha256: documentHash(pulling ? remote : local) } });
  return { ...result, status: pulling ? 'pulled' : 'pushed', hint: reviewHint };
}
