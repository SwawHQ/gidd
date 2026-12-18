import { createHash } from 'node:crypto';
import fs, { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { plainPath } from './storage.mjs';
import { resolveLanguage } from './language.mjs';
import { issueKey } from './issue-identity.mjs';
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
  const number = task.issue, url = issueKey(task);
  const sha256 = documentHash(text);
  updateState(directory, { issue_sync: { number, url, sha256 } });
}

function cleanupReason(id, bytes, baseline, matches, english) {
  if (!bytes) return english ? 'The original issue.md is missing.' : '旧任务的 issue.md 已缺失。';
  if (!baseline) return english ? 'The original task has no verified Issue sync baseline.' : '旧任务缺少可核对的 Issue 同步基准。';
  if (matches) return english ? 'The original issue.md matches the last sync.' : '旧任务的 issue.md 与上次同步内容一致。';
  return english ? 'The local issue.md for task ' + id + ' differs from the last sync.' : '任务 ' + id + ' 的本地 issue.md 已偏离上次同步内容。';
}

export function cleanupIssueConfirmation(directory, task, confirm, { archive, replacement }, source = directory) {
  // Recheck the isolated files without changing the reviewed path or confirmation token.
  const path = join(directory, 'issue.md');
  const copy = join(source, 'issue.md');
  plainPath(copy);
  const bytes = existsSync(copy) ? fs.readFileSync(copy) : null;
  const saved = taskState(source).issue_sync;
  const url = issueKey(task);
  const id = basename(directory), create = 'gidd task.new --replace ' + id;
  const baseline = saved?.number === task.issue && saved.url.toLowerCase() === url.toLowerCase() && saved.sha256;
  const matches = bytes && baseline && baseline === documentHash(bytes.toString('utf8'));
  if (!replacement && (!bytes || (!saved?.sha256 && isIssueTemplate(bytes)) || matches)) return;
  const english = resolveLanguage() === 'en';
  const reason = cleanupReason(id, bytes, baseline, matches, english);
  let handoff = null;
  if (replacement) {
    replacement = { ...replacement, source_changed_since_creation: !bytes || replacementSourceChanged(replacement, bytes) };
    let filled, problem = english ? 'issue.md still contains the initial template' : 'issue.md 仍是初始模板';
    try {
      const document = issueDocument(replacement.directory);
      handoff = [replacement.task, document.hash];
      filled = !document.template;
    } catch (error) {
      if (!['draft_issue_invalid', 'issue_document_unreadable'].includes(error.message)) throw error;
      problem = error.message === 'draft_issue_invalid'
        ? (english ? 'issue.md needs a valid title and body' : 'issue.md 缺少有效标题或正文')
        : (english ? 'GIDD cannot read issue.md' : 'issue.md 无法读取');
    }
    if (!filled) return { status: 'replacement_incomplete', issue_path: path, issue_url: url, replacement,
      hint: english
        ? reason + ' Cleanup stopped. In replacement task ' + replacement.task + ', ' + problem +
          '. Write the remaining requirements and acceptance criteria to ' + replacement.issue_path +
          '. Review them, then run next. To cancel the handoff, run ' + replacement.discard + '.'
        : reason + ' 已找到接替任务 ' + replacement.task + '，其 ' + problem + '，清理已暂停。请将仍需完成的需求和验收项写入 ' + replacement.issue_path + '，核对后执行 next。若要放弃接替，运行 ' + replacement.discard + '。',
      next: 'gidd ' + id + '.cleanup' };
  }
  const token = createHash('sha256').update(JSON.stringify([directory, task.registration?.id, url, archive, bytes !== null, handoff]))
    .update(bytes ?? '').digest('hex');
  if (confirm === token) return;
  const disposition = !bytes ? '' : archive
    ? (english ? 'Cleanup archives the local issue.md without updating GitHub. ' : '清理会归档本地 issue.md，不会更新 GitHub Issue。')
    : (english ? 'Cleanup removes the local copy. ' : '清理会移除本地副本。');
  const hint = replacement
    ? english
      ? 'Replacement task ' + replacement.task + ' is pending. ' +
        (replacement.source_changed_since_creation ? 'The original issue.md changed after the replacement was created. ' : '') +
        'Check that replacement.issue_path contains all remaining requirements and acceptance criteria. Run next to clean up the original task and release the replacement for use. To cancel the handoff, run ' + replacement.discard + '.'
      : '已找到接替任务 ' + replacement.task + '。' + (replacement.source_changed_since_creation ? '旧任务的 issue.md 自建立接替任务后已有变化。' : '') +
        '请核对 replacement.issue_path 已保存仍需完成的需求和验收项，再执行 next 清理旧任务，使待接替任务可领取。若要放弃接替，运行 ' + replacement.discard + '。'
    : task.delivery?.mode === 'github-issue.pr-create'
      ? english
        ? 'Save any changes you need outside the task directory before running next.'
        : '请先将要保留的修改保存到任务目录外，再执行 next。'
    : english
      ? 'Compare issue.md with the linked Issue. To continue unfinished work, run ' + create +
        ', write the requirements and acceptance criteria to the returned issue_path, then review them before running next. If no follow-up is needed, run next directly.'
      : '请对照关联 Issue 和本地需求文件 issue.md。若仍有需求需要接替，运行 ' + create + '，将相关需求和验收项写入返回的 issue_path，核对后执行 next。若无需接替，可直接执行 next。';
  return { status: 'confirmation_required', issue_path: path, issue_url: url,
    ...(replacement ? { replacement } : {}),
    hint: reason + ' ' + disposition + hint,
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
