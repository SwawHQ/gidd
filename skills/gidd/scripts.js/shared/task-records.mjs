import { activeTaskIds, pendingPublicationIds, publicationStage, taskState, taskId, validTaskId, updateState } from './task-directory.mjs';
import { existsSync, lstatSync, mkdirSync, renameSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { atomicWrite, initializeStorage } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { resolveLanguage } from './language.mjs';
import { isPrDelivery } from './contract/steps.mjs';
import { validRemoteBinding } from './remote-binding.mjs';
import { issueKey } from './issue-identity.mjs';
import { stringify } from '../vendor/toml.mjs';
import { isDeepStrictEqual } from 'node:util';
import { parseContractSnapshot, readTaskContract, validateTaskContract } from './task-contract.mjs';

const fail = () => { throw new Error('task_invalid'); };
const number = value => /^[1-9][0-9]*$/.test(String(value)) && Number.isSafeInteger(Number(value));
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export function taskDirectory(storage, selector) {
  const issue = selector?.issue ?? selector;
  if (!number(issue)) fail();
  const key = issueKey(selector);
  if (typeof selector === 'object' && !key) fail();
  const matches = state => {
    if (state.issue !== Number(issue)) return false;
    if (!key) return true;
    const saved = issueKey(state);
    if (!saved) fail();
    return saved === key;
  };
  // A numbered command can reuse its validated registration under the storage lock.
  if (storage.boundTask?.issue === Number(issue)) {
    const path = storage.boundTask.directory;
    plainPath(path);
    if (!matches(taskState(path))) fail();
    return path;
  }
  const ids = activeTaskIds(storage).filter(id => matches(taskState(join(storage.path, 'tasks', id))));
  if (ids.length > 1) throw new Error(key ? 'task_invalid' : 'issue_ambiguous');
  // A publication still owns its Issue until the archive rename succeeds.
  if (!ids.length) for (const id of pendingPublicationIds(storage)) {
    if (matches(taskState(publicationStage(storage, id))))
      throw Object.assign(new Error('issue_registered'), { details: { task: id, next: 'gidd ' + id + '.cleanup' } });
  }
  const requested = storage.registrationId;
  if (requested && ids.length && ids[0] !== requested) throw new Error('issue_registered');
  const path = join(storage.path, 'tasks', ids[0] || requested || taskId(issue));
  plainPath(path);
  if (!ids.length && taskState(path).issue) throw new Error(requested ? 'issue_registered' : 'task_required');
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
  const pr = isPrDelivery(record.delivery.mode);
  const contribution = record.delivery.mode === 'github-issue.pr-create';
  return record?.schema === 'gidd.task/v1' &&
    Object.keys(record).every(key => ['schema', 'target_branch', 'delivery', 'issue', 'workspace', 'start_commit', 'contract', 'github_account', 'registration', 'preparation', 'published_head', 'pending_push', 'pending_pr', 'reference', 'pr'].includes(key)) &&
    (record.pr === undefined || pr && Number.isSafeInteger(record.pr) && record.pr > 0) &&
    (record.pending_pr === undefined || contribution && record.pending_pr === true &&
      record.workspace && record.published_head && record.pr === undefined) &&
    (record.reference === undefined || ['include', 'exclude'].includes(record.reference)) &&
    (record.pending_push === undefined || pr && record.workspace && record.pending_push &&
      Object.keys(record.pending_push).length === 2 && oid(record.pending_push.head) && record.pending_push.head !== record.published_head &&
      record.pending_push.branch === (record.contract.git?.push_branch ?? record.contract.git?.work_branch ?? 'gidd-issue-' + record.issue)) &&
    (record.published_head === undefined || pr && record.workspace && oid(record.published_head)) &&
    (record.registration === undefined || record.registration && Object.keys(record.registration).length === 2 &&
      uuid(record.registration.id) && typeof record.registration.complete === 'boolean') &&
    (record.preparation === undefined || record.preparation &&
      Object.keys(record.preparation).every(key => ['start_commit', 'previous_commit', 'reference'].includes(key)) &&
      oid(record.preparation.start_commit) && (contribution
        ? record.preparation.previous_commit === undefined && !!record.preparation.reference
        : oid(record.preparation.previous_commit)) &&
      (record.preparation.reference === undefined || typeof record.preparation.reference === 'string' && record.preparation.reference.startsWith('refs/gidd/delivery/') &&
        uuid(record.preparation.reference.slice('refs/gidd/delivery/'.length)))) &&
    typeof record.github_account === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/i.test(record.github_account) &&
    typeof record.target_branch === 'string' && !!record.target_branch &&
    !/^[-/.]|[\x00-\x20\x7f\\:]/.test(record.target_branch) && !record.target_branch.startsWith('refs/') &&
    record.delivery && Object.keys(record.delivery).length === 2 &&
    (pr || ['github-issue.publish', 'github-issue.commit-push', 'github-issue.merge-push'].includes(record.delivery.mode)) &&
    validRemoteBinding(record.delivery.remote, record.delivery.mode) &&
    (record.delivery.mode !== 'github-issue.publish' || record.workspace === undefined && record.preparation === undefined) &&
    Number.isSafeInteger(record.issue) && record.issue > 0 &&
    (record.workspace === undefined ? record.start_commit === undefined :
      record.delivery.mode === 'github-issue.commit-push' ? record.workspace === 'target' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.start_commit) :
        typeof record.workspace === 'string' && /^gidd-wt-[a-f0-9-]{36}$/.test(record.workspace) && record.start_commit === undefined);
}
export function readTask(storage, selector) {
  const directory = taskDirectory(storage, selector);
  const state = taskState(directory);
  if (!state.issue || state.issue !== Number(selector?.issue ?? selector)) throw new Error('task_required');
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
    const key = issueKey(state);
    if (seen.has(key)) fail();
    seen.add(key);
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
  const path = contractPath(storage, record);
  if (!existsSync(path)) {
    if (existsSync(taskPath(storage, record))) fail();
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
  atomicWrite(taskPath(storage, record), JSON.stringify(state) + '\n');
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
export const archiveFiles = ['contract.toml', 'state.json', 'notes.json', 'issue.md'];
export const taskFiles = [...archiveFiles, 'replacement.json'];

function archives(storage, warnings) {
  const root = join(storage.path, 'archive');
  let entries;
  try {
    plainPath(root);
    entries = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    if (error.message !== 'reparse_path' && !['EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) throw error;
    warnings.push({ path: root, code: 'archive_unreadable', reason: error.code ?? error.message,
      hint: resolveLanguage() === 'en'
        ? 'GIDD skipped the archive directory. Check that the path is a readable directory without symbolic links or junctions.'
        : '已跳过归档目录。请检查目录是否可读，路径中是否有符号链接或目录联接。' });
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
  function keep(path, reason) {
    warnings.push({ path, code: 'archive_cleanup_failed', reason,
      hint: resolveLanguage() === 'en'
        ? 'GIDD kept this archive. Check the file type and read permissions at this path. GIDD will retry when you create a task.'
        : '已保留此归档。请检查此路径的文件类型和读取权限。下次新建任务时会重试。' });
  }
  function remove(path, operation) {
    try { operation(path); return true; }
    catch (error) {
      if (!error.code) throw error;
      warnings.push({ path, code: 'archive_cleanup_failed', reason: error.code,
        hint: resolveLanguage() === 'en'
          ? 'Archive cleanup stopped. Check the file type, locks and delete permissions at this path. GIDD will retry when you create a task.'
          : '归档清理未完成。请检查此路径的文件类型、占用情况和删除权限。下次新建任务时会重试。' });
      return false;
    }
  }
  for (const { time, path } of archives(storage, warnings)) {
    if (time >= cutoff) continue;
    const directory = dirname(path);
    let entries;
    try {
      plainPath(path);
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (error.message !== 'reparse_path' && !error.code) throw error;
      keep(error.path ?? path, error.code ?? error.message);
      continue;
    }
    const files = entries.map(entry => entry.name);
    if (files.length === 0) { remove(directory, rmdirSync); continue; }
    if (!files.includes('contract.toml') || files.some(name => !archiveFiles.includes(name))) continue;
    const unexpected = entries.find(entry => !entry.isFile());
    if (unexpected) {
      keep(join(directory, unexpected.name), unexpected.isSymbolicLink() ? 'reparse_path' : 'not_regular_file');
      continue;
    }
    let snapshot;
    try { snapshot = readTaskContract(path); }
    catch (error) {
      if (!['task_contract_invalid', 'task_contract_unreadable'].includes(error.message)) throw error;
      warnings.push({ path, code: error.message });
      continue;
    }
    // issue.md is removed before state.json. A missing state with a remaining
    // document is not a valid partial cleanup.
    if (files.includes('state.json') || files.includes('issue.md')) {
      const statePath = join(directory, 'state.json');
      let state;
      try { state = taskState(directory); }
      catch (error) {
        if (error.message === 'reparse_path' || ['EACCES', 'EPERM'].includes(error.code)) {
          keep(statePath, error.code ?? error.message);
          continue;
        }
        if (error.message !== 'data_record_invalid') throw error;
      }
      if (state?.contract_sha256 !== snapshot.sha256) {
        warnings.push({ path: statePath, code: state?.contract_sha256 ? 'contract_hash_mismatch' : 'data_record_invalid',
          hint: resolveLanguage() === 'en'
            ? 'GIDD kept this archive. Check contract.toml in the same directory and restore the matching state.json from a trusted backup. GIDD will check again when you create a task.'
            : '已保留此归档。请核对同目录的 contract.toml，从可信备份恢复匹配的 state.json。下次新建任务时会重新检查。' });
        continue;
      }
    }
    // Keep the contract until last so a partial cleanup can be retried.
    if (files.includes('issue.md') && !remove(join(directory, 'issue.md'), unlinkSync)) continue;
    if (files.includes('notes.json') && !remove(join(directory, 'notes.json'), unlinkSync)) continue;
    if (files.includes('state.json') && !remove(join(directory, 'state.json'), unlinkSync)) continue;
    if (remove(path, unlinkSync)) remove(directory, rmdirSync);
  }
  return warnings;
}

// The same reference preference and registration checks apply to both files.
export function referenceContract(path, source = 'local') {
  try {
    plainPath(path);
    const directory = dirname(path);
    const record = taskState(directory);
    if (record.reference === 'exclude') return;
    const snapshot = readTaskContract(path);
    if (source === 'local' && record.issue) {
      registeredTask(directory, record, snapshot);
      source = 'active';
    }
    if (source === 'archive' && snapshot.sha256 !== record.contract_sha256) return;
    if (record.local_workspace && snapshot.sha256 !== record.local_workspace.contract_sha256) return;
    return { source, contract: snapshot.contract };
  } catch (error) {
    if (['EACCES', 'EPERM'].includes(error.code)) return;
    if (['data_record_invalid', 'task_contract_invalid', 'task_contract_unreadable', 'task_invalid'].includes(error.message)) return;
    throw error;
  }
}

export function referenceCandidates(storage, warnings) {
  plainPath(storage.path);
  const local = activeTaskIds(storage).map(task => ({
    task, path: join(storage.path, 'tasks', task, 'contract.toml'), source: 'local',
  }));
  return [...local, ...archives(storage, warnings)];
}

export function taskReferences(storage, identify, filter) {
  const warnings = [], referenceWarnings = [], matches = [];
  for (const candidate of referenceCandidates(storage, warnings)) {
    const { task, path } = candidate;
    let reference, time;
    try {
      time = candidate.time ?? lstatSync(path).mtimeMs;
      reference = referenceContract(path, candidate.source);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      if (error.message !== 'reparse_path' && !['EACCES', 'EPERM'].includes(error.code)) throw error;
      referenceWarnings.push({ task, path: error.details?.path ?? path, code: error.code ?? error.message });
      continue;
    }
    if (!reference) continue;
    const { source, contract } = reference;
    const template = identify(contract);
    if (!template || filter && template !== filter) continue;
    matches.push({ time, task, source, path, ...(!filter && { template }) });
  }
  const recent = matches.sort((a, b) => b.time - a.time).slice(0, 3).map(({ time, ...item }) => item);
  return { recent, total: matches.length, ...(warnings.length && { archive_warnings: warnings }),
    ...(referenceWarnings.length && { reference_warnings: referenceWarnings }) };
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

function archiveRoot(storage) {
  const root = join(storage.path, 'archive');
  plainPath(root);
  mkdirSync(root, { recursive: true });
  return root;
}

export function moveToTaskArchive(storage, directory, id) {
  const root = archiveRoot(storage);
  const destination = join(root, id + '-' + Date.now() + '-' + randomUUID());
  renameSync(directory, destination);
  return destination;
}

// Inspect every entry before removing any file. Never descend into a user directory.
export function checkCleanupFiles(directory, { publication = false, compacted = false, display = directory } = {}) {
  plainPath(directory);
  const files = readdirSync(directory);
  for (const name of files) {
    const file = join(directory, name);
    plainPath(file);
    if (lstatSync(file).isFile()) {
      if ((compacted ? archiveFiles : taskFiles).includes(name)) continue;
      if (publication && !compacted && name === 'state.json.archive') continue;
      // atomicWrite appends a UUID to the destination name.
      const temporary = /^(.+)\.([a-f0-9-]{36})\.tmp$/.exec(name);
      if (temporary && uuid(temporary[2]) && (publication
        ? ['state.json', 'state.json.archive'].includes(temporary[1])
        : taskFiles.includes(temporary[1]))) continue;
    }
    throw Object.assign(new Error('archive_unexpected_file'), { details: { path: join(display, name) } });
  }
  return files;
}

function checkPublicationFiles(staged, active) {
  const files = checkCleanupFiles(staged, { publication: true, compacted: !active, display: active });
  for (const name of files) if (name.endsWith('.tmp')) unlinkSync(join(staged, name));
}

// Only the original task's cleanup may restore or finish its interrupted archive.
export function recoverPublicationArchive(storage, id) {
  if (!validTaskId(id)) fail();
  const staged = publicationStage(storage, id), active = join(storage.path, 'tasks', id);
  if (!existsSync(staged)) return;
  plainPath(staged);
  plainPath(active);
  if (existsSync(active)) fail();
  const state = taskState(staged);
  if (state.cleanup_pending === true && state.delivery?.mode === 'github-issue.publish') {
    renameSync(staged, active);
    return;
  }
  const snapshot = readTaskContract(join(staged, 'contract.toml'));
  if (snapshot.mode !== 'github-issue.publish' || snapshot.sha256 !== state.contract_sha256 ||
      !Number.isSafeInteger(state.issue) || state.issue < 1 || typeof state.issue_url !== 'string' ||
      !state.issue_url.endsWith('/issues/' + state.issue)) fail();
  checkPublicationFiles(staged);
  moveToTaskArchive(storage, staged, id);
  return true;
}

function archivePublication(storage, directory, task, cleanupCheck) {
  const id = basename(directory), root = publicationStage(storage), staged = publicationStage(storage, id);
  archiveRoot(storage);
  plainPath(root);
  mkdirSync(root, { recursive: true });
  if (existsSync(staged)) fail();
  let compacted = false;
  renameSync(directory, staged);
  try {
    const state = taskState(staged);
    registeredTask(staged, state);
    checkPublicationFiles(staged, directory);
    const { reference, contract_sha256 } = state;
    const summary = { reference, contract_sha256, issue: task.issue, issue_url: issueKey(task) };
    // Keep the full registration usable until the last atomic replacement of state.json.
    const prepared = join(staged, 'state.json.archive');
    atomicWrite(prepared, JSON.stringify(summary) + '\n');
    const changed = cleanupCheck(staged);
    if (changed) {
      unlinkSync(prepared);
      return changed;
    }
    const replacement = join(staged, 'replacement.json');
    if (existsSync(replacement)) unlinkSync(replacement);
    renameSync(prepared, join(staged, 'state.json'));
    compacted = true;
  } finally {
    if (!compacted && !existsSync(directory)) renameSync(staged, directory);
  }
  moveToTaskArchive(storage, staged, id);
}

export function removeTask(storage, issue, { archive = false, cleanupCheck } = {}) {
  const directory = taskDirectory(storage, issue);
  const task = readTask(storage, issue);
  // Repeat the preflight after workspace operations. Only unlink the checked names.
  const publication = task.delivery.mode === 'github-issue.publish';
  const files = checkCleanupFiles(directory, { publication });
  updateState(directory, { cleanup_pending: true });
  if (publication) return archivePublication(storage, directory, task, cleanupCheck);
  // Keep state until other files are gone, so locked files leave a retryable task.
  const keep = archive ? archiveFiles : ['state.json', 'contract.toml'];
  for (const name of files) if (!keep.includes(name)) unlinkSync(join(directory, name));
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
