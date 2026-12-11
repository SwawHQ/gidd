import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createPendingPath, readCreatePending } from './create-pending.mjs';
import { samePath } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { issueTemplate } from './local-tasks.mjs';
import { pendingReplacements } from './task-replacements.mjs';
import { taskState, validTaskId } from './task-directory.mjs';

const allowed = new Set(['contract.toml', 'issue.md', 'notes.json', 'state.json', 'replacement.json']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function snapshot(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(directory, entry.name);
    plainPath(path);
    if (!entry.isFile() || !allowed.has(entry.name)) throw Object.assign(new Error('local_task_unexpected_file'),
      { details: { path, hint: '请先核对并移出额外文件，再重试清理。' } });
    files.push([entry.name, hash(readFileSync(path))]);
  }
  return files;
}

export function cleanupLocalTask(storage, task, confirm) {
  if (!validTaskId(task)) throw new Error('invalid_arguments');
  const original = join(storage.path, 'tasks', task), retired = original + '-local-removing';
  plainPath(original); plainPath(retired);
  const retry = existsSync(retired);
  if (retry && existsSync(original)) throw new Error('task_invalid');
  const directory = retry ? retired : original;
  const state = taskState(directory);
  if (Object.keys(state).some(key => !['reference', 'issue_sync'].includes(key)) ||
      pendingReplacements(storage).some(row => row.replaces === task))
    throw new Error('task_invalid');
  const journal = readCreatePending(storage);
  const own = journal && samePath(journal.source, join(original, 'contract.toml')) ? journal : null;
  if (own && own.phase !== 'planned') return { task, status: 'cleanup_blocked', phase: own.phase,
    ...(own.task.issue ? { issue: own.task.issue } : {}), directory,
    hint: '此任务的 Issue 创建请求可能已经生效。请先核对远端 Issue 并恢复任务登记，再清理。' };
  const files = snapshot(directory);
  const pristine = !retry && !own && files.length === 2 &&
    files[0][0] === 'contract.toml' && files[0][1] === hash('') &&
    files[1][0] === 'issue.md' && files[1][1] === hash(issueTemplate());
  const command = 'gidd ' + task + '.cleanup';
  const token = hash(JSON.stringify([original, own?.request, files]));
  if ((!pristine || confirm) && confirm !== token) return { task, status: 'confirmation_required', directory,
    files: files.map(([name]) => name), next: command + ' --confirm ' + token,
    hint: '请核对本地任务文件。确认只删除这些登记文件后执行 next；仓库文件、提交、分支和远端 Issue、PR 均会保留。' };
  try {
    if (!retry) renameSync(original, retired);
    if (JSON.stringify(snapshot(retired)) !== JSON.stringify(files))
      return { task, status: 'cleanup_interrupted', next: command, hint: '文件已变化，请重新核对。' };
    if (own) unlinkSync(createPendingPath(storage));
    for (const [name] of files) unlinkSync(join(retired, name));
    rmdirSync(retired);
  } catch (error) {
    if (!['EBUSY', 'EACCES', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
    return { task, status: 'cleanup_interrupted', code: error.code, next: command, hint: '请解除文件占用或核对目录内容，再重试。' };
  }
  return { task, status: 'ready', registration_removed: true };
}
