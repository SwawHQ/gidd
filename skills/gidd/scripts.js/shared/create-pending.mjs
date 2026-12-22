import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { issueDocument } from './local-tasks.mjs';
import { configuredIssueRepository, sameRemoteBinding } from './remote-binding.mjs';
import { atomicWrite, readJson, samePath } from './managed-storage.mjs';
import { sameIssue } from './issue-identity.mjs';
import { validTask } from './task-records.mjs';

export const createPendingPath = storage => join(storage.path, 'create-pending.json');
const maxRecordBytes = 8 * 1024 * 1024;
const fail = () => { throw new Error('issue_creation_record_invalid'); };
function validRecord(record) {
  try {
    const confirmed = ['created', 'ready'].includes(record?.phase);
    return record?.schema === 'gidd.create-pending/v1' &&
      Object.keys(record).every(key => ['schema', 'request', 'source', 'sha256', 'phase', 'task', 'flow_text', 'document'].includes(key)) &&
      typeof record.request === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(record.request) &&
      typeof record.source === 'string' && isAbsolute(record.source) && !/[\x00-\x1f\x7f]/.test(record.source) &&
      (record.document && typeof record.document.title === 'string' &&
        typeof record.document.body === 'string' && /^[a-f0-9]{64}$/.test(record.document.hash)) &&
      typeof record.flow_text === 'string' && createHash('sha256').update(record.flow_text).digest('hex') === record.sha256 &&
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
export function creationForTask(directory, pending = readCreatePending({ path: dirname(dirname(directory)) })) {
  if (pending && samePath(pending.source, join(directory, 'flow.toml'))) return pending;
}
// A confirmed POST reserves its Issue before registration writes state.json.
export function checkCreatedIssueOwner(storage, task) {
  const pending = readCreatePending(storage);
  if (pending?.phase === 'created' && sameIssue(pending.task, task) &&
      !creationForTask(join(storage.path, 'tasks', storage.registrationId), pending))
    throw Object.assign(new Error('issue_registered'), { details: { issue: task.issue, source: pending.source } });
}

// A manual number can recover this task's original POST. It cannot turn a
// publish-only request into an update or a development task.
export function checkPublicationBinding(flow, state, pending) {
  const only = flow.workspace === 'none';
  const interrupted = pending?.phase === 'creating' || pending?.phase === 'created';
  if (interrupted && only !== (pending.task.flow.workspace === 'none'))
    throw new Error('issue_binding_mismatch');
  if (!only || state.issue) return;
  if (interrupted && configuredIssueRepository(flow) !== configuredIssueRepository(pending.task.flow))
    throw new Error('issue_binding_mismatch');
  if (state.issue_sync || state.local_workspace) throw new Error('issue_binding_mismatch');
  const number = flow.github?.issue?.number;
  if (!number) return;
  if (!interrupted) throw new Error('issue_publication_number_invalid');
  if (pending.task.issue && pending.task.issue !== number) throw new Error('issue_binding_mismatch');
}
export function assertNoIssueBinding(directory, state) {
  if (state.issue || state.issue_sync || creationForTask(directory)) throw new Error('issue_binding_mismatch');
}
export function pendingIssueTask(directory, issue, sha256) {
  const pending = creationForTask(directory);
  if (!pending) return;
  // A lost response permits manual numbering. A confirmed response fixes the number.
  if (pending.phase === 'creating') return pending.task;
  if (pending.phase === 'created') {
    // Editing the flow cannot change the owner or destination of a completed POST.
    if (issue !== undefined && pending.task.issue !== issue) throw Object.assign(new Error('issue_binding_mismatch'), {
      details: { expected_issue: pending.task.issue, actual_issue: issue },
    });
    return pending.task;
  }
  // Before POST, editing either file starts a fresh request.
  if (pending.phase === 'planned' && !issue && pending.sha256 === sha256 &&
      pending.document.hash === issueDocument(directory).hash) return pending.task;
}
// An interrupted request binds the login and the repository together. Check
// the destination before trying credentials, including after manual numbering.
export function pendingIssueAccount(directory, { issue, remote, sha256 }) {
  const task = pendingIssueTask(directory, issue, sha256);
  if (!task) return;
  if (!sameRemoteBinding(task.delivery.remote, remote)) throw new Error('delivery_remote_changed');
  return task.github_account;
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
export const newCreatePending = (source, sha256, task, flowText, document) => ({
  schema: 'gidd.create-pending/v1', request: randomUUID(), source, sha256, phase: 'planned', task, flow_text: flowText, document,
});
