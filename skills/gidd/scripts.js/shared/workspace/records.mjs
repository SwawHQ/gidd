import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { remoteAddress } from '../config.mjs';
import { validLocalMerge } from '../local-delivery.mjs';
import { registryLocation, readRegistry, updateRegistry } from '../managed-storage.mjs';
import { isPrDelivery } from '../contract/steps.mjs';
import { validRemoteBinding } from '../remote-binding.mjs';
import { plainPath } from '../storage.mjs';
import { validTaskId } from '../task-directory.mjs';

export const worktreeSchema = 'gidd.worktree/v1';
export const idPattern = /^gidd-wt-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const fail = reason => { throw new Error(reason); };
export const validBranchArgument = value => typeof value === 'string' && value.length > 0 && !value.startsWith('-') && !/[\x00-\x20\x7f]/.test(value);

export function validDeliveryContext(value) {
  if (['local-issue.merge', 'local-issue.merge-push'].includes(value?.mode)) return Object.keys(value).length === 2 && typeof value.task === 'string' && validTaskId(value.task);
  return value && (isPrDelivery(value.mode) || ['github-issue.commit-push', 'github-issue.merge-push'].includes(value.mode)) &&
    Object.keys(value).every(field => ['mode', 'remote'].includes(field)) && validRemoteBinding(value.remote, value.mode);
}

function validCleanupRecord(value) {
  return value && typeof value.head === 'string' && oidPattern.test(value.head) && ['github-issue.merge-push', 'local-issue.merge', 'local-issue.merge-push', 'github-issue.pr-merge'].includes(value.mode) &&
    Object.keys(value).every(name => ['head', 'mode', 'pr', 'identity'].includes(name)) &&
    (value.mode !== 'github-issue.pr-merge' ? Object.keys(value).length === 2 :
      Number.isSafeInteger(value.pr) && value.pr > 0 &&
      typeof value.identity === 'string' && remoteAddress(value.identity)?.identity === value.identity);
}

export function readRecords(file, pool) {
  plainPath(file);
  if (!existsSync(file)) return [];
  const registry = readRegistry(file);
  return Object.keys(registry.worktrees).sort().map(id => readRecord(file, id, pool, registry));
}

export function validOwner({ issue, delivery }) {
  if (['local-issue.merge', 'local-issue.merge-push'].includes(delivery?.mode)) return issue === undefined && validTaskId(delivery.task);
  return Number.isSafeInteger(issue) && issue > 0;
}

function validRecord(record, name, previous = false) {
  if (!record || record.schema !== worktreeSchema || !idPattern.test(record.id) || name !== record.id ||
      Object.keys(record).some(field => !['schema', 'id', 'issue', 'ready_head', 'branch', 'target_branch', 'start_commit', 'cleanup', 'delivery', 'preparation', 'local_merge'].includes(field)) ||
      !validOwner(record) ||
      (!validDeliveryContext(record.delivery) || record.delivery.mode === 'github-issue.commit-push') ||
      (record.cleanup !== undefined && !validCleanupRecord(record.cleanup)) ||
      (record.local_merge !== undefined && (!['github-issue.merge-push', 'local-issue.merge', 'local-issue.merge-push'].includes(record.delivery.mode) || record.preparation || !validLocalMerge(record.local_merge))) ||
      (record.ready_head !== undefined && record.cleanup?.head !== record.ready_head) ||
      ['branch', 'target_branch', 'start_commit'].some(field => record[field] === undefined) ||
      (record.cleanup !== undefined && record.start_commit === undefined) ||
      ['branch', 'target_branch'].some(field => record[field] !== undefined && (!validBranchArgument(record[field]) || record[field].startsWith('refs/'))) ||
      ['ready_head', 'start_commit'].some(field => record[field] !== undefined && !oidPattern.test(record[field]))) return false;
  const preparation = record.preparation;
  if (preparation !== undefined && (previous || record.ready_head || record.cleanup || !preparation || record.branch === record.target_branch ||
      Object.keys(preparation).some(field => !['branch', 'target_branch', 'start_commit', 'previous'].includes(field)) ||
      ['branch', 'target_branch', 'start_commit'].some(field => preparation[field] !== record[field] || record[field] === undefined) ||
      (preparation.previous !== undefined && (!validRecord(preparation.previous, name, true) || !preparation.previous.ready_head)))) return false;
  return true;
}

export function readRecord(file, name, pool, registry = readRegistry(file)) {
  const record = registry.worktrees[name];
  if (!validRecord(record, name)) fail('worktree_record_invalid');
  const checkout = join(pool, record.id);
  plainPath(checkout);
  return { ...record, path: checkout };
}

export function saveRecord(file, record) {
  updateRegistry(file, record.id, record);
}

export function localMergeRecord(storage, id, workspace) {
  const matches = readRecords(registryLocation(storage), storage.path).filter(row => row.delivery.task === id);
  const record = matches[0];
  if (matches.length > 1 || (record && ((record.delivery.mode === 'local-issue.merge-push') !== Boolean(workspace.push) || record.branch !== workspace.work_branch ||
      record.target_branch !== workspace.branch)) || (workspace.id && workspace.id !== record?.id))
    throw new Error('task_workspace_changed');
  return record;
}
