import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { atomicWrite } from '../../shared/managed-storage.mjs';
import { usesIssuePull } from '../../shared/contract/steps.mjs';
import { issueParts, isIssueTemplate } from '../../shared/local-tasks.mjs';
import { resolveLanguage } from '../../shared/language.mjs';
import { taskState, updateState } from '../../shared/task-directory.mjs';
import { documentHash, issueCopyStatus, issueText, normalizeIssueText, readLocalIssue, verifyIssueBinding } from '../../shared/issue-sync.mjs';
import { readIssue, patchIssue } from '../../shared/issues.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { taskDirectory } from '../../shared/task-records.mjs';
import { checkCreatedIssueOwner, checkPublicationBinding, creationForTask, pendingIssueAccount } from '../../shared/create-pending.mjs';
import { inspectContractRepository } from '../../shared/task-contract.mjs';
import { issueKey } from '../../shared/issue-identity.mjs';
import { remoteAddress } from '../../shared/config.mjs';
import { contributionRepository, remoteIdentity } from '../../shared/remote-binding.mjs';

const reviewHint = () => resolveLanguage() === 'en'
  ? 'Review the changed requirements and acceptance criteria. Decide whether to update the plan or repeat any checks.'
  : '请复核变更后的需求和验收清单，判断是否需要调整开发计划或补做自验。';

// A publish contract can also establish a common hash before registration.
// Only a successful issue_pull, including an equal copy, starts the pull workflow.
const hasPulledIssue = saved => saved?.pulled === true && !!saved.sha256;

function saveIssueSync(directory, number, url, sha256, pulled) {
  updateState(directory, { issue_sync: { number, url, sha256, ...(pulled && { pulled: true }) } });
}

// Read only saved binding information. Neither steps nor issue.check contacts GitHub.
export function localIssueState(directory, contract, record) {
  const state = taskState(directory);
  if (contract.workspace === 'none') {
    const pending = creationForTask(directory);
    checkPublicationBinding(contract, state, pending);
    if (['creating', 'created'].includes(pending?.phase))
      return { recovery: pending.phase === 'creating' && !contract.github?.issue ? 'number' : 'register' };
  }
  const saved = state.issue_sync;
  const number = contract.github?.issue?.number ?? record?.issue;
  const repository = contract.github?.repository
    ? contributionRepository(contract.git, contract.github.repository)
    : remoteAddress(contract.git?.push_url)?.identity;
  verifyIssueBinding(saved, number, record ? issueKey(record) : repository && repository + '/issues/' + number);
  if (!number) return {};
  const cached = usesIssuePull(contract) ? hasPulledIssue(saved) : saved?.sha256;
  if (!cached) return { issue_sync: { status: 'unverified', number } };
  return { issue_sync: { status: 'cached', number, url: saved.url }, baseline: saved.sha256 };
}

export async function compareTaskIssue(directory, contract, record, options, { git, execute, signal, storage }) {
  if (contract.workspace === 'none') throw new Error('delivery_not_applicable');
  if (!record) checkPublicationBinding(contract, taskState(directory), creationForTask(directory));
  const issue_sync = await checkTaskIssue(directory, contract, { record, git, execute, signal, storage,
    transfer: options.transfer, confirm: options.confirm, sync: options.sync });
  return options.transfer && issue_sync.status === 'confirmation_required'
    ? { status: issue_sync.status, issue_sync } : { issue_sync };
}

function pullRequired(directory) {
  throw Object.assign(new Error('issue_pull_required'), { details: { next: 'gidd ' + basename(directory) + '.issue.pull' } });
}

function issueBodyRequired(url) {
  throw Object.assign(new Error('issue_body_required'), { details: { url } });
}

export function requireIssueBody(issue, url) {
  if (!issue.body.trim()) issueBodyRequired(url);
}

function emptyBodyHint(directory, pullOnly) {
  const command = 'gidd ' + basename(directory) + (pullOnly ? '.issue.pull' : '.issue.push');
  if (resolveLanguage() === 'en') return pullOnly
    ? 'The GitHub Issue body is empty. Add the requirements and acceptance criteria on GitHub, then follow the issue_pull authorization to run ' + command + '.'
    : 'The GitHub Issue body is empty. Complete and review issue.md, then follow the issue_push authorization to run ' + command + '.';
  return pullOnly
    ? 'GitHub Issue 正文为空。请先在 GitHub 补充需求和验收清单，再按 issue_pull 的授权约定运行 ' + command + '。'
    : 'GitHub Issue 正文为空。请补全并核对 issue.md 中的需求和验收清单，再按 issue_push 的授权约定运行 ' + command + '。';
}

// Preparation verifies the copy selected by the executor. Only an explicit sync can replace it.
export function requirePulledIssue(directory, issue, url) {
  const saved = taskState(directory).issue_sync;
  if (!hasPulledIssue(saved)) pullRequired(directory);
  if (issue) {
    verifyIssueBinding(saved, issue.number, url);
    requireIssueBody(issue, url);
  }
  const path = join(directory, 'issue.md'), local = readLocalIssue(path);
  if (local === null || documentHash(local) !== saved.sha256 ||
      (issue && documentHash(issueText(issue)) !== saved.sha256)) pullRequired(directory);
  if (!issueParts(local)?.[2].trim()) issueBodyRequired(saved.url);
  if (issue) return { number: issue.number, url, status: 'equal', path };
}

export async function checkDeliveryIssue(directory, record, { localOnly, execute, signal }) {
  const saved = taskState(directory).issue_sync;
  const path = join(directory, 'issue.md');
  const local = readLocalIssue(path);
  const localHash = local === null ? null : documentHash(local);
  const check = 'gidd ' + basename(directory) + '.issue.compare';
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

async function checkTaskIssue(directory, contract, { record, git, execute, signal, storage, sync, transfer, confirm }) {
  const state = taskState(directory), saved = state.issue_sync;
  const number = contract.github?.issue?.number ?? state.issue;
  verifyIssueBinding(saved, number);
  if (state.issue && state.issue !== number) throw new Error('issue_binding_mismatch');
  if (!number && transfer) throw new Error('issue_binding_required');
  if (!number) return { status: 'unbound' };
  const pullOnly = usesIssuePull(contract);
  if (pullOnly && transfer === 'push') throw new Error('delivery_not_applicable');
  if (pullOnly && sync && !hasPulledIssue(saved)) pullRequired(directory);
  const repository = contract.target.repository;
  if (!record) {
    const remote = remoteIdentity(await inspectContractRepository(contract, git));
    const account = pendingIssueAccount(directory, { issue: number, remote });
    record = { issue: number, target_branch: contract.target.branch, contract, github_account: account, delivery: { remote } };
  }
  if (transfer === 'push') {
    checkCreatedIssueOwner(storage, record);
    taskDirectory(storage, record);
  }
  const url = issueKey(record);
  verifyIssueBinding(saved, number, url);
  const connection = await repositoryConnection(repository, { execute, signal, github: true, record });
  const issue = await readIssue(connection, number, { document: true });
  if (transfer === 'pull') requireIssueBody(issue, url);
  if (!transfer && !sync && !issue.body.trim())
    return { ...checkIssueCopy(directory, issue, url), hint: emptyBodyHint(directory, pullOnly) };
  const result = transfer ? await transferIssue(directory, connection, issue, url, transfer, confirm, pullOnly)
    : checkIssueCopy(directory, issue, url, { sync, pullOnly });
  if (pullOnly && ['local_changed', 'remote_changed', 'conflict'].includes(result.status))
    result.hint = resolveLanguage() === 'en'
      ? 'Save any local changes you need. Follow the issue_pull authorization before running gidd ' + basename(directory) + '.issue.pull.'
      : '请先保存需要保留的本地修改，按 issue_pull 步骤的授权约定运行 gidd ' + basename(directory) + '.issue.pull。';
  return result;
}

// Equal copies can still require an explicit first pull or a baseline refresh.
function equalCopyHint(prefix, saved, remoteHash, pullOnly) {
  const firstPull = pullOnly && !hasPulledIssue(saved);
  if (!firstPull && (!saved?.sha256 || saved.sha256 === remoteHash)) return;
  const command = prefix + (firstPull ? '.issue.pull' : '.issue.compare --sync');
  if (resolveLanguage() === 'en') {
    const reason = firstPull ? 'The copies match, but the initial pull is still required. '
      : 'The copies match, but the sync baseline is out of date. ';
    return reason + 'Follow the checks and authorization for ' + (pullOnly ? 'issue_pull' : 'this task') + ' before running ' + command + '.';
  }
  const reason = firstPull ? '两端内容一致，但尚未完成首次拉取。' : '两端内容一致，但同步基准已过期。';
  return reason + '请按' + (pullOnly ? ' issue_pull 步骤' : '任务合同') + '的检查和授权约定运行 ' + command + '。';
}

export function checkIssueCopy(directory, issue, url, { sync, pullOnly = false, local = readLocalIssue(join(directory, 'issue.md')) } = {}) {
  const { number } = issue, saved = taskState(directory).issue_sync;
  verifyIssueBinding(saved, number, url);
  if (sync) requireIssueBody(issue, url);
  const remote = issueText(issue);
  const remoteHash = documentHash(remote);
  const path = join(directory, 'issue.md');
  const base = saved?.sha256;
  let status = issueCopyStatus(local, remoteHash, base);
  if (sync) {
    if (status === 'remote_changed' || status === 'equal') {
      const current = readLocalIssue(path);
      if (current !== local) return checkIssueCopy(directory, issue, url, { local: current, pullOnly });
    }
    if (status === 'remote_changed') {
      atomicWrite(path, remote);
      status = 'synchronized';
    }
    if (status === 'equal' || status === 'synchronized') {
      if (base !== remoteHash || hasPulledIssue(saved) !== pullOnly)
        saveIssueSync(directory, number, url, remoteHash, pullOnly);
    } else if (!saved) updateState(directory, { issue_sync: { number, url } });
  }
  const prefix = 'gidd ' + basename(directory);
  let hint;
  if (status === 'synchronized' || (sync && status === 'equal' && base && base !== remoteHash)) hint = reviewHint();
  else if (status !== 'equal') hint = resolveLanguage() === 'en'
    ? 'Run ' + prefix + '.issue.pull to use the remote copy or ' + prefix + '.issue.push to publish the local copy.'
    : '采用远端内容运行 ' + prefix + '.issue.pull；发布本地内容运行 ' + prefix + '.issue.push。';
  else if (!sync) hint = equalCopyHint(prefix, saved, remoteHash, pullOnly);
  return { number, url, status, path, hint };
}

async function transferIssue(directory, connection, issue, url, transfer, confirm, pullOnly) {
  const { number } = issue;
  const local = readLocalIssue(join(directory, 'issue.md'));
  const result = checkIssueCopy(directory, issue, url, { local });
  if (result.status === 'equal') return checkIssueCopy(directory, issue, url, { sync: true, pullOnly, local });
  const remote = issueText(issue);
  const pulling = transfer === 'pull';
  const document = !pulling && issueParts(local);
  if (!pulling && (!document || !document[1].trim() || !document[2].trim() || isIssueTemplate(local))) throw new Error('draft_issue_invalid');
  const version = (copy, upstream) => createHash('sha256')
    .update(JSON.stringify([directory, url, transfer, copy, upstream])).digest('hex');
  const preview = (copy, upstream) => ({ ...result, status: 'confirmation_required', local: copy, remote: upstream,
    hint: resolveLanguage() === 'en'
      ? 'Compare local and remote. Run next only after confirming that you can replace ' + (pulling ? 'issue.md.' : 'the GitHub Issue.')
      : '请核对 local 和 remote，确认可以覆盖' + (pulling ? '本地 issue.md' : ' GitHub Issue') + ' 后再执行 next。',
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
    if (checkIssueCopy(directory, updated, url).status !== 'equal') throw new Error('issue_copy_changed');
  }
  saveIssueSync(directory, number, url, documentHash(pulling ? remote : local), pullOnly);
  return { ...result, status: pulling ? 'pulled' : 'pushed', hint: reviewHint() };
}
