import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicWrite, readJson } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { resolveLanguage } from './language.mjs';

export const taskId = n => String(n).padStart(3, '0');
export const validTaskId = id => /^[0-9]+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id) > 0 && taskId(Number(id)) === id;

function taskIds(root) {
  plainPath(root);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && validTaskId(entry.name)).map(entry => entry.name)
    .sort((a, b) => Number(a) - Number(b));
}

export const activeTaskIds = storage => taskIds(join(storage.path, 'tasks'));
export const publicationStage = (storage, id = '') => join(storage.path, 'tasks', '.archiving', id);
export const pendingPublicationIds = storage => taskIds(publicationStage(storage));

// An editor can recreate the active path after cleanup isolates a publication.
// Neither directory may be used as a new task or overwritten during recovery.
export function taskArchiveConflict(storage, id) {
  const staged_directory = publicationStage(storage, id);
  const directory = join(storage.path, 'tasks', id);
  if (existsSync(staged_directory) && existsSync(directory))
    return { code: 'task_archive_conflict', directory, staged_directory };
}

export function checkTaskArchive(storage, id) {
  const details = taskArchiveConflict(storage, id);
  if (details) throw Object.assign(new Error(details.code), { details });
}

export function taskState(directory) {
  const file = join(directory, 'state.json');
  try {
    plainPath(file);
    const state = existsSync(file) ? readJson(file, 8 * 1024 * 1024) : {};
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('data_record_invalid');
    return state;
  } catch (error) {
    error.details = { ...error.details, task: basename(directory), path: file };
    throw error;
  }
}

export function localWorkspaceOwner(storage, { except, branch } = {}) {
  return activeTaskIds(storage).find(id => {
    if (id === except) return false;
    const workspace = taskState(join(storage.path, 'tasks', id)).local_workspace;
    return workspace && !workspace.work_branch && (branch === undefined || workspace.branch === branch);
  });
}

export function changedLocalContract(directory) {
  return Object.assign(new Error('task_invalid'), { details: {
    problem: 'contract_hash_mismatch', path: join(directory, 'contract.toml'),
    hint: resolveLanguage() === 'en'
      ? 'Restore contract.toml from the exact value of registered_contract_text in the adjacent state.json, then retry.'
      : '请用同目录 state.json 的 registered_contract_text 字符串原文恢复 contract.toml，再重试。',
  } });
}

export function updateState(directory, fields) {
  atomicWrite(join(directory, 'state.json'), JSON.stringify({ ...taskState(directory), ...fields }) + '\n');
}
