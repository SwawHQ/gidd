import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { atomicWrite, readJson } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';

export const taskId = n => String(n).padStart(3, '0');
export const validTaskId = id => /^[0-9]+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id) > 0 && taskId(Number(id)) === id;

export function activeTaskIds(storage) {
  const root = join(storage.path, 'tasks');
  plainPath(root);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && validTaskId(entry.name)).map(entry => entry.name)
    .sort((a, b) => Number(a) - Number(b));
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
    hint: '请用同目录 state.json 的 registered_contract_text 字符串原文恢复 contract.toml，再重试。',
  } });
}

export function updateState(directory, fields) {
  atomicWrite(join(directory, 'state.json'), JSON.stringify({ ...taskState(directory), ...fields }) + '\n');
}
