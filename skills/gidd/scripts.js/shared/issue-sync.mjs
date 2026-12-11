import { createHash } from 'node:crypto';
import fs, { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicWrite } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { issueDocument, issueParts, isIssueTemplate } from './local-tasks.mjs';
import { replacementSourceChanged } from './task-replacements.mjs';
import { taskState, updateState } from './task-directory.mjs';
import { readIssue } from './issues.mjs';
import { repositoryConnection } from './repository-remote.mjs';
import { inspectContractRepository } from './task-contract.mjs';
import { remoteIdentity } from './remote-binding.mjs';

const normalize = text => text.replaceAll('\r\n', '\n').replace(/\n+$/, '');
const hash = text => createHash('sha256').update(normalize(text)).digest('hex');
function documentHash(text) {
  const parts = issueParts(text);
  return hash(parts ? '# ' + parts[1] + '\n\n' + parts[2] : text);
}

const reviewHint = '请复核变更后的需求和验收清单，判断是否需要调整开发计划或补做自验。';

export function recordPublishedIssue(directory, task, document) {
  recordIssueCopy(directory, task, '# ' + document.title + '\n\n' + document.body);
}

export function recordIssueCopy(directory, task, text) {
  const number = task.issue, url = task.delivery.remote.push.repository + '/issues/' + number;
  const sha256 = documentHash(text);
  updateState(directory, { issue_sync: { number, url, sha256 } });
}

export function cleanupIssueConfirmation(directory, task, confirm, replacement) {
  const path = join(directory, 'issue.md');
  plainPath(path);
  const bytes = existsSync(path) ? fs.readFileSync(path) : null;
  const saved = taskState(directory).issue_sync;
  const url = task.delivery.remote.push.repository + '/issues/' + task.issue;
  const id = basename(directory), create = 'gidd task.new --replace ' + id;
  const baseline = saved?.number === task.issue && saved.url.toLowerCase() === url.toLowerCase() && saved.sha256;
  const matches = bytes && baseline && baseline === documentHash(bytes.toString('utf8'));
  const reason = !bytes ? '旧任务的 issue.md 已缺失。' : !baseline ? '旧任务缺少可核对的 Issue 同步基准。'
    : matches ? '旧任务的 issue.md 与上次同步内容一致。' : '任务 ' + id + ' 的本地 issue.md 已偏离上次同步内容。';
  let handoff = null;
  if (!replacement) {
    if (!bytes || (!saved?.sha256 && isIssueTemplate(bytes))) return;
    if (matches) return;
  } else {
    replacement = { ...replacement, source_changed_since_creation: !bytes || replacementSourceChanged(replacement, bytes) };
    let filled, problem = 'issue.md 仍是初始模板';
    try {
      const document = issueDocument(replacement.directory);
      handoff = [replacement.task, document.hash];
      filled = !document.template;
    } catch (error) {
      if (!['draft_issue_invalid', 'issue_document_unreadable'].includes(error.message)) throw error;
      problem = error.message === 'draft_issue_invalid' ? 'issue.md 缺少有效标题或正文' : 'issue.md 无法读取';
    }
    if (!filled) return { status: 'replacement_incomplete', issue_path: path, issue_url: url, replacement,
      hint: reason + ' 已找到接替任务 ' + replacement.task + '，其 ' + problem + '，清理已暂停。请将仍需完成的需求和验收项写入 ' + replacement.issue_path + '，核对后执行 next。若要放弃接替，运行 ' + replacement.discard + '。',
      next: 'gidd ' + id + '.cleanup' };
  }
  const token = createHash('sha256').update(JSON.stringify([directory, task.registration?.id, url, bytes !== null, handoff]))
    .update(bytes ?? '').digest('hex');
  if (confirm === token) return;
  return { status: 'confirmation_required', issue_path: path, issue_url: url,
    ...(replacement ? { replacement } : {}),
    hint: replacement ? reason + ' 已找到接替任务 ' + replacement.task + '。' + (replacement.source_changed_since_creation ? '旧任务的 issue.md 自建立接替任务后已有变化。' : '') +
      '请核对 replacement.issue_path 已保存仍需完成的需求和验收项，再执行 next 清理旧任务，使待接替任务可领取。若要放弃接替，运行 ' + replacement.discard + '。'
      : reason + ' 清理会移除本地副本。请对照关联 Issue 和本地需求文件 issue.md。若要把本地差异中仍需完成的内容转为新任务，运行 ' + create + '，将相关需求和验收项写入返回的 issue_path，核对后执行 next。若确认可丢弃差异，可直接执行 next。',
    next: 'gidd ' + basename(directory) + '.cleanup --confirm ' + token };
}

export async function checkDeliveryIssue(directory, record, { localOnly, execute, signal }) {
  const saved = taskState(directory).issue_sync;
  const path = join(directory, 'issue.md');
  plainPath(path);
  const localHash = existsSync(path) ? documentHash(fs.readFileSync(path, 'utf8')) : null;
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

export async function checkTaskIssue(directory, contract, { record, git, execute, signal, sync, transfer, confirm }) {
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
  if (transfer) {
    const local = readLocalIssue(join(directory, 'issue.md'));
    const result = compareIssueCopy(directory, issue, url, false, local);
    if (result.status === 'equal') return compareIssueCopy(directory, issue, url, true, local);
    const remote = '# ' + issue.title + '\n\n' + issue.body;
    const pulling = transfer === 'pull';
    const document = !pulling && issueParts(local);
    if (!pulling && (!document || !document[1].trim() || !document[2].trim() || isIssueTemplate(local))) throw new Error('draft_issue_invalid');
    const version = (copy, upstream) => hash(JSON.stringify([directory, url, transfer, copy, upstream]));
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
        return preview(current, '# ' + latest.title + '\n\n' + latest.body);
      const patch = {};
      if (document[1] !== latest.title) patch.title = document[1];
      if (normalize(document[2]) !== normalize(latest.body)) patch.body = document[2];
      const endpoint = 'repos/' + new URL(connection.target.repository).pathname.slice(1) + '/issues/' + number;
      await connection.call('gh', ['api', '--hostname', connection.target.hostname, '--method', 'PATCH', '--input', '-', endpoint],
        undefined, JSON.stringify(patch));
      const updated = await readIssue(connection, number, { document: true });
      if (('title' in patch && updated.title !== patch.title) || ('body' in patch && normalize(updated.body) !== normalize(patch.body))) throw new Error('issue_update_unconfirmed');
      if (compareIssueCopy(directory, updated, url, false).status !== 'equal') throw new Error('issue_copy_changed');
    }
    updateState(directory, { issue_sync: { number, url, sha256: documentHash(pulling ? remote : local) } });
    return { ...result, status: pulling ? 'pulled' : 'pushed', hint: reviewHint };
  }
  return compareIssueCopy(directory, issue, url, sync);
}

function readLocalIssue(path) {
  plainPath(path);
  return existsSync(path) ? fs.readFileSync(path, 'utf8') : null;
}

export function compareIssueCopy(directory, issue, url, sync, local = readLocalIssue(join(directory, 'issue.md'))) {
  const { number } = issue, saved = taskState(directory).issue_sync;
  if (saved && (saved.number !== number || saved.url.toLowerCase() !== url.toLowerCase()))
    throw new Error('issue_binding_mismatch');
  const remote = '# ' + issue.title + '\n\n' + issue.body;
  const remoteHash = documentHash(remote);
  const path = join(directory, 'issue.md');
  const localHash = local === null ? undefined : documentHash(local);
  const base = saved?.sha256;
  let status;
  if (localHash === remoteHash) status = 'equal';
  else if (base ? localHash === base : local === null || isIssueTemplate(local))
    status = 'remote_changed';
  else status = base === remoteHash ? 'local_changed' : 'conflict';
  if (sync) {
    if (status === 'remote_changed' || status === 'equal') {
      const current = readLocalIssue(path);
      if (current !== local) return compareIssueCopy(directory, issue, url, false, current);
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
