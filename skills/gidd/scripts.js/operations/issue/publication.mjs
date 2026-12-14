import { dirname, join } from 'node:path';
import { saveCreatePending } from '../../shared/create-pending.mjs';
import { documentHash, readLocalIssue, verifyIssueBinding } from '../../shared/issue-sync.mjs';
import { readIssue } from '../../shared/issues.mjs';
import { resolveLanguage } from '../../shared/language.mjs';
import { issueDocument } from '../../shared/local-tasks.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { taskState } from '../../shared/task-directory.mjs';
import { registeredTask, taskDirectory } from '../../shared/task-records.mjs';
import { checkRequestedContract } from '../../shared/task-registration.mjs';
import { publishNewIssue, registerCreatedIssue, verifyPublication } from './creation.mjs';

// A manual number is evidence to check, never permission to edit that Issue.
async function recoverPublication({ repository, commandContext, execute, signal }, request, pending) {
  const { storage } = commandContext;
  const issue = pending.task.issue ?? request.contract.github?.issue?.number;
  if (!issue) throw Object.assign(new Error('issue_creation_unconfirmed'), {
    workspace: { delivery: pending.task.delivery },
    details: { source: pending.source, request: pending.request },
  });
  const planned = { ...pending.task, issue };
  checkRequestedContract(planned, request.contract);
  storage.registrationIssue = issue;
  taskDirectory(storage, issue);
  const connection = await repositoryConnection(repository, { execute, signal, github: true, record: planned });
  const unknown = pending.phase === 'creating';
  const remote = await readIssue(connection, issue, { document: true, author: unknown });
  verifyPublication(pending, remote);
  await connection.verifyRemote();
  if (unknown) {
    pending.task = planned;
    pending.phase = 'created';
    saveCreatePending(storage, pending);
  }
  return registerCreatedIssue(storage, pending,
    { ...planned, contract: JSON.parse(JSON.stringify(request.contract)) }, request.contractText);
}

export async function publishOnly(context, request, state, pending, own) {
  const { localId, source, confirm } = request;
  if (confirm) throw new Error('invalid_arguments');
  const directory = dirname(source);
  let task = state.issue && registeredTask(directory, state, request);
  let created = false;
  if (own?.phase === 'creating' || own?.phase === 'created') {
    task = await recoverPublication(context, request, own);
  } else if (!task) {
    if (own?.phase === 'ready') throw new Error('issue_binding_mismatch');
    const { template, ...draft } = issueDocument(directory);
    if (template) throw new Error('draft_issue_invalid');
    task = await publishNewIssue(context, request, draft, pending);
    created = true;
  }
  // Another task can replace the ready journal. Replay from the registration
  // without contacting GitHub or advancing the original publication baseline.
  const saved = taskState(directory).issue_sync;
  if (!task.registration?.complete || !saved?.sha256) throw new Error('issue_publication_incomplete');
  verifyIssueBinding(saved, task.issue, task.delivery.remote.push.repository + '/issues/' + task.issue);
  const local = readLocalIssue(join(directory, 'issue.md'));
  const changed = local === null || documentHash(local) !== saved.sha256;
  return { schema: 'gidd.task-command/v1', status: 'ready', task: localId, issue: task.issue,
    delivery: task.delivery, issue_created: created, next: 'gidd ' + localId + '.cleanup',
    ...(changed && { issue_sync: { status: 'local_changed' }, hint: resolveLanguage() === 'en'
      ? 'The local issue.md differs from the published copy. Review the differences before cleanup. The GitHub Issue was not updated.'
      : '本地 issue.md 与发布时的内容不同。清理前请核对差异。GitHub Issue 未更新。' }) };
}
