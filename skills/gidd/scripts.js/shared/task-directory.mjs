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

export function updateState(directory, fields) {
  atomicWrite(join(directory, 'state.json'), JSON.stringify({ ...taskState(directory), ...fields }) + '\n');
}
