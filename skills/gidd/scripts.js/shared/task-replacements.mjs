import fs, { openSync, readSync, closeSync, existsSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { validTaskId, taskState, publicationStage } from './task-directory.mjs';
import { join } from 'node:path';
import { atomicWrite, readJson } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { resolveLanguage } from './language.mjs';

function replacementPaths(directory, task, replaces) {
  return { task, replaces, directory, contract_path: join(directory, 'contract.toml'), issue_path: join(directory, 'issue.md') };
}

export function pendingReplacements(storage) {
  const root = join(storage.path, 'tasks');
  plainPath(root);
  if (!existsSync(root)) return [];
  const pending = [], sources = new Set(), ids = new Set();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = /^([0-9]+)-replaces-([0-9]+)-pending$/.exec(entry.name);
    if (!match) continue;
    const [, task, replaces] = match, directory = join(root, entry.name);
    plainPath(directory);
    if (!entry.isDirectory() || !validTaskId(task) || !validTaskId(replaces) || task === replaces ||
        sources.has(replaces) || ids.has(task) || existsSync(join(root, task))) throw new Error('replacement_directory_invalid');
    sources.add(replaces);
    ids.add(task);
    pending.push({ ...replacementPaths(directory, task, replaces), state: 'replacement_pending',
      discard: 'gidd ' + task + '.discard', hint: resolveLanguage() === 'en'
        ? 'Complete the file at issue_path, then run gidd ' + replaces + '.cleanup. To cancel the handoff, run gidd ' + task + '.discard.'
        : '继续接替请填写 issue_path，然后运行 gidd ' + replaces + '.cleanup。放弃接替请运行 gidd ' + task + '.discard。' });
  }
  return pending.sort((a, b) => Number(a.task) - Number(b.task));
}

function replacementMetadata(pending) {
  const path = join(pending.directory, 'replacement.json');
  const metadata = readJson(path);
  if (metadata?.replaces !== pending.replaces || !/^[a-f0-9]{64}$/.test(metadata.source_sha256) ||
      (metadata.cleanup_authorized !== undefined && metadata.cleanup_authorized !== true))
    throw new Error('replacement_record_invalid');
  return metadata;
}

export function interruptedDiscards(storage) {
  const root = join(storage.path, 'tasks');
  plainPath(root);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const match = /^([0-9]+)-replaces-([0-9]+)-discarding$/.exec(entry.name);
    if (!match) return [];
    const [, task, replaces] = match, directory = join(root, entry.name);
    plainPath(directory);
    if (!entry.isDirectory() || !validTaskId(task) || !validTaskId(replaces) || task === replaces)
      throw new Error('replacement_directory_invalid');
    return [{ task, replaces, directory, state: 'discard_interrupted', next: 'gidd ' + task + '.discard' }];
  }).sort((a, b) => Number(a.task) - Number(b.task));
}

function discardEntries(directory) {
  const entries = [], buffer = Buffer.allocUnsafe(64 * 1024);
  function inspect(relative) {
    const parent = join(directory, relative);
    plainPath(parent);
    for (const entry of readdirSync(parent, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const name = join(relative, entry.name), path = join(parent, entry.name);
      plainPath(path);
      if (entry.isDirectory()) {
        inspect(name);
        entries.push([name, 'directory']);
      } else if (entry.isFile()) {
        const hash = createHash('sha256'), fd = openSync(path, 'r');
        try {
          let size;
          while ((size = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size));
        } finally { closeSync(fd); }
        entries.push([name, hash.digest('hex')]);
      } else throw new Error('replacement_directory_invalid');
    }
  }
  inspect('');
  return entries;
}

export function discardReplacement(storage, task, confirm) {
  if (!validTaskId(task)) throw new Error('invalid_arguments');
  const root = join(storage.path, 'tasks');
  plainPath(root);
  const pending = pendingReplacements(storage).find(item => item.task === task);
  const retired = interruptedDiscards(storage).filter(item => item.task === task);
  if (retired.length > 1 || (retired.length && pending)) throw new Error('replacement_directory_invalid');
  if (!pending && !retired.length) throw new Error('discard_requires_pending_replacement');
  const replaces = pending?.replaces ?? retired[0].replaces;
  const original = join(root, task + '-replaces-' + replaces + '-pending');
  const destination = join(root, task + '-replaces-' + replaces + '-discarding');
  const directory = pending ? original : destination;
  const discard = 'gidd ' + task + '.discard';
  const english = resolveLanguage() === 'en';
  let entries;
  try { entries = discardEntries(directory); } catch (error) {
    if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    return { task, replaces, directory, status: 'discard_interrupted', code: error.code,
      hint: english ? 'Close any open files or correct the access permissions, then run next.' : '请解除文件占用或修复访问权限，再执行 next。', next: discard };
  }
  const tokenFor = entries => createHash('sha256').update(JSON.stringify([original, entries])).digest('hex');
  const result = { task, replaces, directory };
  const confirmation = (directory, entries) => ({ ...result, directory, status: 'confirmation_required', files: entries.map(([name]) => name),
    hint: english
      ? (directory === original ? 'Run next only if you want to discard the replacement and delete all files in its directory.'
        : 'The replacement is no longer pending. Review the remaining files, then run next to finish deleting them.')
      : (directory === original ? '确认放弃接替并移除该待接替目录中的全部内容后，执行 next。' : '接替任务已退出待接替列表。核对剩余文件后，执行 next 完成删除。'),
    next: discard + ' --confirm ' + tokenFor(entries) });
  if (confirm !== tokenFor(entries)) return confirmation(directory, entries);
  let moved = !pending;
  try {
    if (pending) {
      fs.renameSync(original, destination);
      moved = true;
      // An editor may have saved a file after the first scan. Use the same
      // verification as an interrupted discard, now at the retired path.
      entries = discardEntries(destination);
      if (confirm !== tokenFor(entries)) return confirmation(destination, entries);
    }
    for (const [name, type] of entries) {
      const path = join(destination, name);
      plainPath(path);
      if (type === 'directory') rmdirSync(path);
      else unlinkSync(path);
    }
    rmdirSync(destination);
  } catch (error) {
    return { task, replaces, directory: moved ? destination : original, status: 'discard_interrupted',
      code: error.code ?? error.message, hint: english
        ? 'Close any open files or restore access to the directory, then run next to retry.'
        : '处理文件占用或目录访问问题后，执行 next 重试。', next: discard };
  }
  return { ...result, status: 'ready', discarded: true, next: 'gidd ' + replaces + '.cleanup' };
}

export function replacementSourceChanged(pending, bytes) {
  return createHash('sha256').update(bytes).digest('hex') !== replacementMetadata(pending).source_sha256;
}

export function authorizeReplacement(storage, replaces) {
  const pending = pendingReplacements(storage).find(item => item.replaces === replaces);
  if (!pending) return;
  const metadata = replacementMetadata(pending);
  atomicWrite(join(pending.directory, 'replacement.json'), JSON.stringify({ ...metadata, cleanup_authorized: true }) + '\n');
  return pending;
}

// Called under the storage lock. A missing source on its own never promotes a pending replacement task.
export function recoverReplacements(storage) {
  const root = join(storage.path, 'tasks'), promoted = [];
  for (const pending of pendingReplacements(storage)) {
    const source = join(root, pending.replaces);
    plainPath(source);
    if (existsSync(source) || existsSync(publicationStage(storage, pending.replaces)) ||
        !replacementMetadata(pending).cleanup_authorized) continue;
    const directory = join(root, pending.task);
    plainPath(directory);
    fs.renameSync(pending.directory, directory);
    promoted.push({ ...replacementPaths(directory, pending.task, pending.replaces), state: 'local' });
  }
  return promoted;
}

export function prepareReplacement(root, replaces, ids, pending) {
  if (!validTaskId(replaces)) throw new Error('invalid_arguments');
  const source = join(root, replaces);
  if (!ids.includes(replaces)) throw new Error('task_required');
  const state = taskState(source);
  if (!state.issue) throw new Error('delivery_context_required');
  // A replacement depends on cleanup of the original task.
  if (state.delivery?.mode === 'github-issue.pr-create') throw new Error('delivery_not_applicable');
  const existing = pending.find(item => item.replaces === replaces);
  if (existing) return { existing: pendingResult(existing) };
  const issue = join(source, 'issue.md');
  plainPath(issue);
  if (!existsSync(issue)) throw new Error('issue_document_unreadable');
  return { metadata: { replaces, source_sha256: createHash('sha256').update(readFileSync(issue)).digest('hex') } };
}

export function newReplacementResult(directory, id, replaces) {
  return pendingResult({ ...replacementPaths(directory, id, replaces), state: 'replacement_pending' });
}

function pendingResult(pending) {
  const hint = resolveLanguage() === 'en'
    ? 'Write the remaining requirements and acceptance criteria to issue_path. Review them, then follow the old task’s cleanup instructions.'
    : '请把仍需完成的需求和验收项写入 issue_path，核对后按旧任务的清理提示完成交接。';
  return { ...pending, hint,
    next: 'gidd ' + pending.replaces + '.cleanup' };
}
