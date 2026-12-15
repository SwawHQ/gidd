import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createPendingPath, creationForTask } from './create-pending.mjs';
import { moveToTaskArchive } from './task-records.mjs';
import { atomicWrite } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { resolveLanguage } from './language.mjs';
import { issueTemplate } from './local-tasks.mjs';
import { pendingReplacements } from './task-replacements.mjs';
import { changedLocalContract, taskState, validTaskId } from './task-directory.mjs';

const allowed = new Set(['contract.toml', 'issue.md', 'notes.json', 'state.json', 'replacement.json']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function snapshot(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(directory, entry.name);
    plainPath(path);
    if (!entry.isFile() || !allowed.has(entry.name)) throw Object.assign(new Error('local_task_unexpected_file'),
      { details: { path, hint: resolveLanguage() === 'en'
        ? 'Review the extra file or directory and move it out of the task directory before retrying cleanup.'
        : '请先核对并移出额外文件或目录，再重试清理。' } });
    files.push([entry.name, hash(readFileSync(path))]);
  }
  return files;
}

export function cleanupLocalTask(storage, task, confirm, checkout, preview = false) {
  if (!validTaskId(task)) throw new Error('invalid_arguments');
  const english = resolveLanguage() === 'en';
  const original = join(storage.path, 'tasks', task), retired = original + '-local-removing';
  plainPath(original); plainPath(retired);
  const retry = existsSync(retired);
  if (retry && existsSync(original)) throw new Error('task_invalid');
  const directory = retry ? retired : original;
  const state = taskState(directory);
  // A failed archive move can leave the compact state in the retired directory.
  const archiveHash = state.local_workspace?.contract_sha256 ?? (retry ? state.contract_sha256 : undefined);
  if (Object.keys(state).some(key => !['reference', 'issue_sync', 'local_workspace'].includes(key) && !(state.local_workspace && key === 'registered_contract_text') && !(retry && key === 'contract_sha256')) ||
      pendingReplacements(storage).some(row => row.replaces === task))
    throw new Error('task_invalid');
  const own = creationForTask(original);
  if (own && own.phase !== 'planned') return { task, status: 'cleanup_blocked', phase: own.phase,
    ...(own.task.issue ? { issue: own.task.issue } : {}), directory,
    ...(own.task.contract.workspace === 'none' && { next: 'gidd ' + task + '.steps' }),
    hint: own.task.contract.workspace === 'none'
      ? (english ? 'Follow .steps to verify the original request and finish registration before cleanup.'
        : '仅发布任务尚未完成登记。请先按 .steps 的提示核对原请求并补登记，再清理。')
      : (english ? 'GitHub may have created the Issue. Check GitHub and recover the task registration before cleanup.'
        : '此任务的 Issue 创建请求可能已经生效。请先核对远端 Issue 并恢复任务登记，再清理。') };
  const files = snapshot(directory);
  if ((state.local_workspace || archiveHash !== undefined) &&
      (!archiveHash || !files.some(([name, digest]) => name === 'contract.toml' && digest === archiveHash)))
    throw changedLocalContract(directory);
  const pristine = !retry && !own && files.length === 2 &&
    files[0][0] === 'contract.toml' && files[0][1] === hash('') &&
    files[1][0] === 'issue.md' && files[1][1] === hash(issueTemplate());
  const command = 'gidd ' + task + '.cleanup';
  const token = hash(JSON.stringify([original, own?.request, files, checkout?.entries]));
  if ((!pristine || confirm) && confirm !== token) return { task, status: 'confirmation_required', directory,
    ...(checkout?.files.length && { workspace_changes: checkout.files }), files: files.map(([name]) => name), next: command + ' --confirm ' + token,
    hint: english
      ? (checkout?.files.length ? 'Review the uncommitted changes in workspace_changes. ' : '') +
        (archiveHash ? 'Review the task files. Run next to archive the contract, reference preference and notes and remove the local Issue copy.'
          : 'Review the task files. Run next to remove only these records. Repository files, commits, branches, remote Issues and PRs remain intact.')
      : (checkout?.files.length ? '主工作区有未提交修改，请核对 workspace_changes。' : '') +
        (archiveHash ? '请核对任务文件。执行 next 后归档合同、参考偏好和已有笔记，清除本地需求副本。'
          : '请核对本地任务文件。确认只删除这些登记文件后执行 next。仓库文件、提交、分支和远端 Issue、PR 均会保留。') };
  if (preview) return { status: 'confirmed' };
  try {
    if (!retry) renameSync(original, retired);
    if (JSON.stringify(snapshot(retired)) !== JSON.stringify(files))
      return { task, status: 'cleanup_interrupted', next: command,
        hint: english ? 'The files changed. Review them again.' : '文件已变化，请重新核对。' };
    if (own) unlinkSync(createPendingPath(storage));
    if (archiveHash) {
      for (const [name] of files) {
        if (!['contract.toml', 'notes.json', 'state.json'].includes(name)) unlinkSync(join(retired, name));
      }
      atomicWrite(join(retired, 'state.json'), JSON.stringify({ reference: state.reference ?? 'include', contract_sha256: archiveHash }) + '\n');
      moveToTaskArchive(storage, retired, task);
    } else {
      for (const [name] of files) unlinkSync(join(retired, name));
      rmdirSync(retired);
    }
  } catch (error) {
    if (!['EBUSY', 'EACCES', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
    return { task, status: 'cleanup_interrupted', code: error.code, next: command,
      hint: english ? 'Close any open files or check the directory contents, then retry.' : '请解除文件占用或核对目录内容，再重试。' };
  }
  return { task, status: 'ready', registration_removed: true };
}
