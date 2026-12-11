import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { atomicWrite, readJson, samePath } from './managed-storage.mjs';
import { validTask } from './task-records.mjs';

export const createPendingPath = storage => join(storage.path, 'create-pending.json');
const maxRecordBytes = 8 * 1024 * 1024;
const fail = () => { throw new Error('issue_creation_record_invalid'); };
function validRecord(record) {
  try {
    const confirmed = ['created', 'ready'].includes(record?.phase);
    return record?.schema === 'gidd.create-pending/v1' &&
      Object.keys(record).every(key => ['schema', 'request', 'source', 'sha256', 'phase', 'task', 'contract_text', 'document'].includes(key)) &&
      typeof record.request === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(record.request) &&
      typeof record.source === 'string' && isAbsolute(record.source) && !/[\x00-\x1f\x7f]/.test(record.source) &&
      (record.document && typeof record.document.title === 'string' &&
        typeof record.document.body === 'string' && /^[a-f0-9]{64}$/.test(record.document.hash)) &&
      typeof record.contract_text === 'string' && createHash('sha256').update(record.contract_text).digest('hex') === record.sha256 &&
      typeof record.sha256 === 'string' && /^[a-f0-9]{64}$/.test(record.sha256) &&
      ['planned', 'creating', 'created', 'ready'].includes(record.phase) &&
      record.task && ['workspace', 'start_commit', 'registration', 'preparation'].every(key => record.task[key] === undefined) &&
      (confirmed ? Number.isSafeInteger(record.task.issue) && record.task.issue > 0 : record.task.issue === undefined) &&
      validTask({ ...record.task, issue: confirmed ? record.task.issue : 1 });
  } catch { return false; }
}
export function readCreatePending(storage) {
  const path = createPendingPath(storage);
  if (!existsSync(path)) return null;
  let record;
  try { record = readJson(path, maxRecordBytes); } catch { fail(); }
  if (!validRecord(record)) fail();
  return record;
}
export function saveCreatePending(storage, record) {
  if (!validRecord(record)) fail();
  const json = JSON.stringify(record) + '\n';
  // Before POST, reserve space for the confirmed Issue number and phase.
  const growth = record.task.issue === undefined
    ? Buffer.byteLength(',"issue":' + Number.MAX_SAFE_INTEGER) + 'created'.length - record.phase.length : 0;
  if (Buffer.byteLength(json) + growth > maxRecordBytes)
    throw new Error('issue_creation_record_too_large');
  atomicWrite(createPendingPath(storage), json);
}
export const sameCreationRequest = (record, source, sha256) =>
  samePath(record.source, source) && record.sha256 === sha256;
export const newCreatePending = (source, sha256, task, contractText, document) => ({
  schema: 'gidd.create-pending/v1', request: randomUUID(), source, sha256, phase: 'planned', task, contract_text: contractText, document,
});
