import { createHash } from 'node:crypto';
import fs, { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { plainPath } from './storage.mjs';
import { issueDocument, issueParts, isIssueTemplate } from './local-tasks.mjs';
import { replacementSourceChanged } from './task-replacements.mjs';
import { taskState, updateState } from './task-directory.mjs';

export const normalizeIssueText = text => text.replaceAll('\r\n', '\n').replace(/\n+$/, '');
const hash = text => createHash('sha256').update(normalizeIssueText(text)).digest('hex');
export function documentHash(text) {
  const parts = issueParts(text);
  return hash(parts ? '# ' + parts[1] + '\n\n' + parts[2] : text);
}

export const issueText = ({ title, body }) => '# ' + title + '\n\n' + body;

// A synced copy binds the task before workspace registration. Callers that
// have resolved the remote must also verify the repository before using gh.
export function verifyIssueBinding(saved, number, url) {
  if (saved && (saved.number !== number || typeof saved.url !== 'string' || (url && saved.url.toLowerCase() !== url.toLowerCase())))
    throw new Error('issue_binding_mismatch');
}

export function recordIssueCopy(directory, task, text) {
  const number = task.issue, url = task.delivery.remote.push.repository + '/issues/' + number;
  const sha256 = documentHash(text);
  updateState(directory, { issue_sync: { number, url, sha256 } });
}

export function cleanupIssueConfirmation(directory, task, confirm, replacement, source = directory) {
  // Recheck the isolated files without changing the reviewed path or confirmation token.
  const path = join(directory, 'issue.md');
  const copy = join(source, 'issue.md');
  plainPath(copy);
  const bytes = existsSync(copy) ? fs.readFileSync(copy) : null;
  const saved = taskState(source).issue_sync;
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

export function readLocalIssue(path) {
  plainPath(path);
  return existsSync(path) ? fs.readFileSync(path, 'utf8') : null;
}

export function issueCopyStatus(local, remoteHash, base) {
  const localHash = local === null ? undefined : documentHash(local);
  if (localHash === remoteHash) return 'equal';
  if (base ? localHash === base : local === null || isIssueTemplate(local)) return 'remote_changed';
  return base === remoteHash ? 'local_changed' : 'conflict';
}
