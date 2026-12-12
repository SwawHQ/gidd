import { activeTaskIds, taskState, taskId, validTaskId, updateState } from './task-directory.mjs';
import { existsSync, lstatSync, mkdirSync, renameSync, readdirSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { atomicWrite, initializeStorage } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { validRemoteBinding } from './remote-binding.mjs';
import { stringify } from '../vendor/toml.mjs';
import { isDeepStrictEqual } from 'node:util';
import { parseContractSnapshot, readTaskContract, validateTaskContract } from './task-contract.mjs';

const fail = () => { throw new Error('task_invalid'); };
const number = value => /^[1-9][0-9]*$/.test(String(value)) && Number.isSafeInteger(Number(value));
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export function taskDirectory(storage, issue) {
  if (!number(issue)) fail();
  // A numbered command can reuse its validated registration under the storage lock.
  if (storage.boundTask?.issue === Number(issue)) {
    const path = storage.boundTask.directory;
    plainPath(path);
    if (taskState(path).issue !== Number(issue)) fail();
    return path;
  }
  const ids = activeTaskIds(storage).filter(id => taskState(join(storage.path, 'tasks', id)).issue === Number(issue));
  if (ids.length > 1) fail();
  const requested = storage.registrationIssue === Number(issue) && storage.registrationId;
  if (requested && ids.length && ids[0] !== requested) throw new Error('issue_registered');
  const path = join(storage.path, 'tasks', ids[0] || requested || taskId(issue));
  plainPath(path);
  return path;
}
export const taskPath = (storage, issue) => join(taskDirectory(storage, issue), 'state.json');
export const contractPath = (storage, issue) => join(taskDirectory(storage, issue), 'contract.toml');
export const issuePath = (storage, issue) => join(taskDirectory(storage, issue), 'issue.md');
export const saveIssue = (storage, issue, text) => atomicWrite(issuePath(storage, issue), text);
export function validTask(record) {
  try {
    if (validateTaskContract(record.contract) !== record.delivery?.mode || record.contract.target.branch !== record.target_branch ||
        record.contract.github?.issue?.number !== undefined && record.contract.github.issue.number !== record.issue) return false;
  } catch { return false; }
  return record?.schema === 'gidd.task/v1' &&
    Object.keys(record).every(key => ['schema', 'target_branch', 'delivery', 'issue', 'workspace', 'start_commit', 'contract', 'github_account', 'registration', 'preparation', 'published_head', 'pending_push', 'reference', 'pr'].includes(key)) &&
    (record.pr === undefined || record.delivery.mode === 'github-issue.pr-merge' && Number.isSafeInteger(record.pr) && record.pr > 0) &&
    (record.reference === undefined || ['include', 'exclude'].includes(record.reference)) &&
    (record.pending_push === undefined || record.delivery.mode === 'github-issue.pr-merge' && record.workspace && record.pending_push &&
      Object.keys(record.pending_push).length === 2 && oid(record.pending_push.head) && record.pending_push.head !== record.published_head &&
      record.pending_push.branch === (record.contract.git?.push_branch ?? record.contract.git?.work_branch ?? 'gidd-issue-' + record.issue)) &&
    (record.published_head === undefined || record.delivery.mode === 'github-issue.pr-merge' && record.workspace && oid(record.published_head)) &&
    (record.registration === undefined || record.registration && Object.keys(record.registration).length === 2 &&
      uuid(record.registration.id) && typeof record.registration.complete === 'boolean') &&
    (record.preparation === undefined || record.preparation &&
      Object.keys(record.preparation).every(key => ['start_commit', 'previous_commit', 'reference'].includes(key)) &&
      oid(record.preparation.start_commit) && oid(record.preparation.previous_commit) &&
      (record.preparation.reference === undefined || typeof record.preparation.reference === 'string' && record.preparation.reference.startsWith('refs/gidd/delivery/') &&
        uuid(record.preparation.reference.slice('refs/gidd/delivery/'.length)))) &&
    typeof record.github_account === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/i.test(record.github_account) &&
    typeof record.target_branch === 'string' && !!record.target_branch &&
    !/^[-/.]|[\x00-\x20\x7f\\:]/.test(record.target_branch) && !record.target_branch.startsWith('refs/') &&
    record.delivery && Object.keys(record.delivery).length === 2 &&
    ['github-issue.commit-push', 'github-issue.merge-push', 'github-issue.pr-merge'].includes(record.delivery.mode) && validRemoteBinding(record.delivery.remote) &&
    Number.isSafeInteger(record.issue) && record.issue > 0 &&
    (record.workspace === undefined ? record.start_commit === undefined :
      record.delivery.mode === 'github-issue.commit-push' ? record.workspace === 'target' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.start_commit) :
        typeof record.workspace === 'string' && /^gidd-wt-[a-f0-9-]{36}$/.test(record.workspace) && record.start_commit === undefined);
}
export function readTask(storage, issue) {
  const directory = taskDirectory(storage, issue);
  const state = taskState(directory);
  if (!state.issue || state.issue !== Number(issue)) throw new Error('task_required');
  return registeredTask(directory, state);
}

export function registeredTask(directory, state, snapshot = readTaskContract(join(directory, 'contract.toml'))) {
  const { contract_sha256, registered_contract_text, issue_sync, cleanup_pending, ...record } = state;
  if (snapshot.sha256 !== contract_sha256) throw Object.assign(new Error('task_invalid'),
    { details: { problem: 'contract_hash_mismatch' } });
  if (Object.hasOwn(record, 'contract')) fail();
  record.contract = JSON.parse(JSON.stringify(snapshot.contract));
  if (!validTask(record)) fail();
  return record;
}
export function readTasks(storage, onEditedContract) {
  plainPath(storage.path);
  const seen = new Set();
  return activeTaskIds(storage).flatMap(id => {
    const directory = join(storage.path, 'tasks', id), state = taskState(directory);
    if (!state.issue) return [];
    if (seen.has(state.issue)) fail();
    seen.add(state.issue);
    const path = join(directory, 'contract.toml');
    // Cross-task resource checks use the contract that established the claim.
    // Without a saved copy, only a file matching the registered hash is usable.
    if (state.registered_contract_text === undefined) return [registeredTask(directory, state)];
    if (typeof state.registered_contract_text !== 'string') fail();
    const saved = parseContractSnapshot(Buffer.from(state.registered_contract_text), path);
    const record = registeredTask(directory, state, saved);
    if (onEditedContract) {
      let edited;
      try { edited = readTaskContract(path); }
      catch (error) {
        if (!['task_contract_invalid', 'task_contract_unreadable', 'reparse_path'].includes(error.message)) throw error;
      }
      if (edited && edited.sha256 !== saved.sha256) onEditedContract(id, record, edited);
    }
    return [record];
  });
}
export function saveTask(storage, record, contractText) {
  if (!validTask(record)) fail();
  initializeStorage(storage);
  const { contract, ...state } = record;
  const path = contractPath(storage, record.issue);
  if (!existsSync(path)) {
    if (existsSync(taskPath(storage, record.issue))) fail();
    atomicWrite(path, contractText ?? stringify(contract));
  }
  const saved = readTaskContract(path);
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(saved.contract)), contract)) fail();
  const previous = taskState(dirname(path));
  if (previous.contract_sha256 !== undefined && previous.contract_sha256 !== saved.sha256)
    throw Object.assign(new Error('task_invalid'), { details: { problem: 'contract_hash_mismatch' } });
  if (previous.issue_sync) state.issue_sync = previous.issue_sync;
  if (previous.reference !== undefined) state.reference ??= previous.reference;
  state.contract_sha256 = saved.sha256;
  state.registered_contract_text = saved.text;
  atomicWrite(taskPath(storage, record.issue), JSON.stringify(state) + '\n');
}
export function newTask(issue, delivery, target_branch) {
  return { schema: 'gidd.task/v1', issue, target_branch, delivery };
}
export function prepareTaskStorage(storage) {
  initializeStorage(storage);
  const probe = join(storage.path, '.' + randomUUID() + '.tmp');
  writeFileSync(probe, '', { flag: 'wx' });
  unlinkSync(probe);
  return pruneArchives(storage);
}

const retentionMs = 100 * 24 * 60 * 60 * 1000;

function archives(storage, warnings) {
  const root = join(storage.path, 'archive');
  let entries;
  try {
    plainPath(root);
    entries = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
    warnings.push({ path: root, code: 'archive_unreadable', reason: error.code,
      hint: '无法列出归档目录，已跳过归档。请检查该目录的读取权限。' });
    return [];
  }
  return entries.flatMap(entry => {
    const match = /^([0-9]+)-([0-9]{13})-([0-9a-f-]{36})$/.exec(entry.name);
    if (!match || !validTaskId(match[1]) || !entry.isDirectory()) return [];
    const path = join(root, entry.name, 'contract.toml');
    return [{ task: match[1], time: Number(match[2]), path, source: 'archive' }];
  });
}

function pruneArchives(storage) {
  const cutoff = Date.now() - retentionMs;
  const warnings = [];
  function remove(path, operation) {
    try { operation(path); return true; }
    catch (error) {
      if (!error.code) throw error;
      warnings.push({ path, code: 'archive_cleanup_failed', reason: error.code,
        hint: '归档清理未完成。请检查此路径的文件类型、占用情况和删除权限。下次新建任务时会重试。' });
      return false;
    }
  }
  for (const { time, path } of archives(storage, warnings)) {
    if (time >= cutoff) continue;
    const directory = dirname(path);
    let files;
    try { plainPath(path); files = readdirSync(directory); }
    catch (error) {
      if (!error.code) throw error;
      warnings.push({ path: error.path ?? directory, code: 'archive_cleanup_failed', reason: error.code,
        hint: '已保留此归档。请检查目录的读取权限。下次新建任务时会重试。' });
      continue;
    }
    if (files.length === 0) { remove(directory, rmdirSync); continue; }
    if (!files.includes('contract.toml') || files.some(name => !['contract.toml', 'state.json', 'notes.json'].includes(name))) continue;
    let snapshot;
    try { snapshot = readTaskContract(path); }
    catch (error) {
      if (!['task_contract_invalid', 'task_contract_unreadable'].includes(error.message)) throw error;
      warnings.push({ path, code: error.message });
      continue;
    }
    // A stopped cleanup can leave its state file beside the archived contract.
    if (files.includes('state.json')) {
      const statePath = join(directory, 'state.json');
      let state;
      try { state = taskState(directory); }
      catch (error) {
        if (error.message !== 'data_record_invalid') throw error;
      }
      if (state?.contract_sha256 !== snapshot.sha256) {
        warnings.push({ path: statePath, code: state?.contract_sha256 ? 'contract_hash_mismatch' : 'data_record_invalid',
          hint: '已保留此归档。请核对同目录的 contract.toml，从可信备份恢复匹配的 state.json。下次新建任务时会重新检查。' });
        continue;
      }
    }
    // Keep the contract until last so a partial cleanup can be retried.
    if (files.includes('notes.json') && !remove(join(directory, 'notes.json'), unlinkSync)) continue;
    if (files.includes('state.json') && !remove(join(directory, 'state.json'), unlinkSync)) continue;
    if (remove(path, unlinkSync)) remove(directory, rmdirSync);
  }
  return warnings;
}

export function taskReferences(storage) {
  plainPath(storage.path);
  const local = activeTaskIds(storage).flatMap(task => {
    const directory = join(storage.path, 'tasks', task), path = join(directory, 'contract.toml');
    if (!existsSync(path)) return [];
    return [{ task, path, source: 'local', time: lstatSync(path).mtimeMs }];
  });
  const warnings = [];
  const candidates = [...local, ...archives(storage, warnings).filter(item => existsSync(item.path))]
    .sort((a, b) => b.time - a.time);
  const contract_template_directory = resolve(fileURLToPath(new URL('../../references/contract/', import.meta.url)));
  const recent = [];
  for (const candidate of candidates) {
    const { task, path } = candidate;
    let { source } = candidate;
    try {
      plainPath(path);
      const record = taskState(dirname(path));
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
      if (source === 'local' && record.issue) source = 'active';
      if (record.reference === 'exclude') continue;
      if (source === 'active') registeredTask(dirname(path), record);
      else {
        const snapshot = readTaskContract(path);
        if (source === 'archive' && snapshot.sha256 !== record.contract_sha256) continue;
          if (record.local_workspace && snapshot.sha256 !== record.local_workspace.contract_sha256) continue;
      }
    } catch (error) {
      if (error.message === 'data_record_invalid' || ['EACCES', 'EPERM'].includes(error.code)) continue;
      if (['task_contract_invalid', 'task_contract_unreadable', 'task_invalid'].includes(error.message)) continue;
      throw error;
    }
    recent.push({ task, source, path });
    if (recent.length === 3) break;
  }
  const hint = recent.length
    ? '优先读取 recent 中与本次需求相近的任务合同（path）。'
    : '请在 contract_template_directory 中查看内置模板，选择适合本次任务的合同。';
  return { recent, contract_template_directory, hint, ...(warnings.length && { archive_warnings: warnings }) };
}

export function pendingRemovals(storage) {
  const root = join(storage.path, 'tasks');
  plainPath(root);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name.endsWith('-removing'))
    .map(entry => entry.name.replace(/(?:-local)?-removing$/, '')).filter(validTaskId);
}

export function finishRemoval(storage, id) {
  if (!validTaskId(id)) fail();
  const active = join(storage.path, 'tasks', id), directory = active + '-removing';
  plainPath(active); plainPath(directory);
  if (existsSync(active)) fail();
  const files = readdirSync(directory);
  for (const name of files) {
    const path = join(directory, name);
    plainPath(path);
    if (!['state.json', 'contract.toml'].includes(name) || !lstatSync(path).isFile()) fail();
  }
  for (const name of files) unlinkSync(join(directory, name));
  rmdirSync(directory);
}

export function moveToTaskArchive(storage, directory, id) {
  const root = join(storage.path, 'archive');
  plainPath(root);
  mkdirSync(root, { recursive: true });
  const destination = join(root, id + '-' + Date.now() + '-' + randomUUID());
  renameSync(directory, destination);
  return destination;
}

export function removeTask(storage, issue, { archive = false } = {}) {
  const directory = taskDirectory(storage, issue);
  readTask(storage, issue);
  // Audit this numeric directory before any recursive removal. Reparse points
  // cannot redirect cleanup outside the repository's data directory.
  const inspect = path => {
    plainPath(path);
    if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) inspect(join(path, name));
  };
  inspect(directory);
  updateState(directory, { cleanup_pending: true });
  // Keep state until other files are gone, so locked files leave a retryable task.
  for (const name of readdirSync(directory)) if (name !== 'state.json' && name !== 'contract.toml' && !(archive && name === 'notes.json'))
    rmSync(join(directory, name), { recursive: true });
  if (archive) {
    const destination = moveToTaskArchive(storage, directory, basename(directory));
    const { reference, contract_sha256 } = taskState(destination);
    atomicWrite(join(destination, 'state.json'), JSON.stringify({ reference, contract_sha256 }) + '\n');
    return;
  }
  const destination = directory + '-removing';
  plainPath(destination);
  if (existsSync(destination)) fail();
  renameSync(directory, destination);
  finishRemoval(storage, basename(directory));
}
