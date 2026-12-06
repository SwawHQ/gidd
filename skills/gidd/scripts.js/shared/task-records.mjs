import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { atomicWrite, initializeStorage, readJson } from './managed-storage.mjs';
import { plainPath } from './storage.mjs';
import { validRemoteBinding } from './remote-binding.mjs';
import { validateTaskContract } from './task-contract.mjs';

const fail = () => { throw new Error('task_invalid'); };
const number = value => /^[1-9][0-9]*$/.test(String(value)) && Number.isSafeInteger(Number(value));
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export function taskDirectory(storage, issue) {
  if (!number(issue)) fail();
  const path = join(storage.path, String(issue));
  if (dirname(resolve(path)) !== resolve(storage.path)) fail();
  plainPath(path);
  return path;
}
export const taskPath = (storage, issue) => join(taskDirectory(storage, issue), 'state.json');
export const issuePath = (storage, issue) => join(taskDirectory(storage, issue), 'issue.md');
export const saveIssue = (storage, issue, text) => atomicWrite(issuePath(storage, issue), text);
export function validTask(record) {
  try {
    if (validateTaskContract(record.contract) !== record.delivery?.mode || record.contract.target.branch !== record.target_branch ||
        record.contract.issue.number !== undefined && record.contract.issue.number !== record.issue) return false;
  } catch { return false; }
  return record?.schema === 'gidd.task/v1' &&
    Object.keys(record).every(key => ['schema', 'target_branch', 'delivery', 'issue', 'workspace', 'start_commit', 'contract', 'github_account', 'registration', 'preparation', 'published_head', 'pending_push'].includes(key)) &&
    (record.pending_push === undefined || record.delivery.mode === 'pr-merge' && record.workspace && record.pending_push &&
      Object.keys(record.pending_push).length === 2 && oid(record.pending_push.head) && record.pending_push.head !== record.published_head &&
      record.pending_push.branch === (record.contract.git?.push_branch ?? record.contract.git?.work_branch ?? 'gidd-issue-' + record.issue)) &&
    (record.published_head === undefined || record.delivery.mode === 'pr-merge' && record.workspace && oid(record.published_head)) &&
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
    ['direct-commit', 'direct-merge', 'pr-merge'].includes(record.delivery.mode) && validRemoteBinding(record.delivery.remote) &&
    Number.isSafeInteger(record.issue) && record.issue > 0 &&
    (record.workspace === undefined ? record.start_commit === undefined :
      record.delivery.mode === 'direct-commit' ? record.workspace === 'target' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.start_commit) :
        typeof record.workspace === 'string' && /^gidd-wt-[a-f0-9-]{36}$/.test(record.workspace) && record.start_commit === undefined);
}
export function readTask(storage, issue) {
  const path = taskPath(storage, issue);
  plainPath(path);
  if (!existsSync(path)) throw new Error('task_required');
  if (!lstatSync(path).isFile() || lstatSync(path).size > 8 * 1024 * 1024) fail();
  const record = readJson(path, 8 * 1024 * 1024);
  if (!validTask(record) || record.issue !== Number(issue)) fail();
  return record;
}
export function readTasks(storage) {
  plainPath(storage.path);
  return (existsSync(storage.path) ? readdirSync(storage.path).sort() : [])
    .filter(name => number(name) && existsSync(taskPath(storage, name))).map(name => readTask(storage, name));
}
export function saveTask(storage, record) {
  if (!validTask(record)) fail();
  initializeStorage(storage);
  atomicWrite(taskPath(storage, record.issue), JSON.stringify(record) + '\n');
}
export function newTask(issue, delivery, target_branch) {
  return { schema: 'gidd.task/v1', issue, target_branch, delivery };
}
export function prepareTaskStorage(storage) {
  initializeStorage(storage);
  const probe = join(storage.path, '.' + randomUUID() + '.tmp');
  writeFileSync(probe, '', { flag: 'wx' });
  unlinkSync(probe);
}
export function removeTask(storage, issue) {
  const directory = taskDirectory(storage, issue);
  readTask(storage, issue);
  // Audit this numeric directory before any recursive removal. Reparse points
  // cannot redirect cleanup outside the repository's data directory.
  const inspect = path => {
    plainPath(path);
    if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) inspect(join(path, name));
  };
  inspect(directory);
  // Keep state until other files are gone, so locked files leave a retryable task.
  for (const name of readdirSync(directory)) if (name !== 'state.json')
    rmSync(join(directory, name), { recursive: true });
  unlinkSync(taskPath(storage, issue));
  rmdirSync(directory);
}
