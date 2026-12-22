import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createPendingPath, newCreatePending, readCreatePending, sameCreationRequest, saveCreatePending } from '../../shared/create-pending.mjs';
import { issueKey, sameIssue } from '../../shared/issue-identity.mjs';
import { issueText, normalizeIssueText, recordIssueCopy } from '../../shared/issue-sync.mjs';
import { createIssue } from '../../shared/issues.mjs';
import { samePath } from '../../shared/managed-storage.mjs';
import { verifyRemoteBinding } from '../../shared/remote-binding.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { prepareTaskStorage, readTask, readTasks, taskDirectory } from '../../shared/task-records.mjs';
import { completeTaskRegistration, prepareTaskRegistration, checkPushBranchOwner, checkRequestedFlow, sameRegistration } from '../../shared/task-registration.mjs';

export function verifyPublication(pending, remote) {
  const { task, document } = pending;
  const unknown = pending.phase === 'creating';
  if (remote.state !== 'open' || remote.title !== document.title || typeof remote.body !== 'string' ||
      normalizeIssueText(remote.body) !== normalizeIssueText(document.body) ||
      (unknown && (typeof remote.author !== 'string' || remote.author.toLowerCase() !== task.github_account.toLowerCase())))
    throw Object.assign(new Error('issue_publication_mismatch'), {
      details: { issue: remote.number, url: issueKey({ delivery: task.delivery, issue: remote.number }) },
    });
}

// A confirmed POST and its retries must all register the original Issue text.
export function registerCreatedIssue(storage, pending, planned = pending.task, flowText = pending.flow_text) {
  const text = issueText(pending.document);
  const task = completeTaskRegistration(storage, planned, text, flowText);
  recordIssueCopy(taskDirectory(storage, task), task, text);
  pending.phase = 'ready';
  saveCreatePending(storage, pending);
  return task;
}

export async function resumeIssuePush({ repository, commandContext }, { issue, source, sha256 }, pending) {
  const { storage, git } = commandContext;
  if (pending?.phase === 'created' && pending.task.issue === issue && sameCreationRequest(pending, source, sha256)) {
    await verifyRemoteBinding(git, repository, pending.task);
    registerCreatedIssue(storage, pending);
  }
}

export async function resumeIssueCreation({ repository, commandContext }, { issue, source, flow, flowText }, pending) {
  const { storage, git } = commandContext;
  // The user can identify a successful POST after its response was lost
  // by setting the Issue number in this same task's flow.
  const recovering = pending?.phase === 'creating' && samePath(pending.source, source);
  if (recovering) {
    checkRequestedFlow({ ...pending.task, issue }, flow);
    await verifyRemoteBinding(git, repository, pending.task);
  }
  if (pending?.phase === 'created' && pending.task.issue === issue && samePath(pending.source, source)) {
    const planned = pending.task;
    checkRequestedFlow(planned, flow);
    await verifyRemoteBinding(git, repository, planned);
    const resumed = { ...planned, flow: JSON.parse(JSON.stringify(flow)) };
    registerCreatedIssue(storage, pending, resumed, flowText);
  }
}

function creationRequest(storage, pending, source, sha256, draft) {
  // No POST can have started in planned. Revalidate a revised flow or document
  // through the normal creation path before replacing the journal on disk.
  if (pending?.phase === 'planned' && samePath(pending.source, source) &&
      (pending.sha256 !== sha256 || pending.document.hash !== draft.hash))
    pending = null;
  if (pending && (!sameCreationRequest(pending, source, sha256) || pending.document.hash !== draft.hash)) {
    if (pending.phase === 'created') {
      let saved;
      try { saved = readTask({ path: storage.path }, pending.task); }
      catch (error) { if (error.message !== 'task_required') throw error; }
      if (saved) markCreationReady(storage, saved, pending);
    }
    if (pending.phase !== 'ready') throw Object.assign(new Error('issue_creation_pending'), {
      details: { path: createPendingPath(storage), source: pending.source, request: pending.request, issue: pending.task.issue },
    });
    return null;
  }
  return pending;
}

export async function publishNewIssue({ repository, commandContext: context, execute, signal }, options, draft, pending) {
  const { storage } = context;
  const { localId, source, sha256, flowText } = options;
  pending = creationRequest(storage, pending, source, sha256, draft);
  let task, tasks;
  try {
    if (pending) {
      task = pending.task;
      if (pending.phase === 'creating') throw Object.assign(new Error('issue_creation_unconfirmed'), {
        details: { path: createPendingPath(storage), source: pending.source, request: pending.request },
      });
    } else ({ task, tasks } = await prepareTaskRegistration(repository, options, context));
    await verifyRemoteBinding(context.git, repository, task);
    await context.ensureData();
    prepareTaskStorage(storage);
    if (!pending || pending.phase === 'planned') {
      if (pending) {
        tasks = readTasks(storage);
        checkPushBranchOwner(task, tasks, storage);
      }
      const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
      task.github_account ??= connection.target.account;
      if (!pending) {
        pending = newCreatePending(source, sha256, task, flowText, draft);
        saveCreatePending(storage, pending);
      }
      const only = options.flow.workspace === 'none';
      const issue = await createIssue(connection, draft.title, draft.body, { document: only, beforeWrite: () => {
        pending.phase = 'creating'; saveCreatePending(storage, pending);
      } });
      task.issue = issue.number;
      pending.phase = 'created'; saveCreatePending(storage, pending);
      if (tasks?.some(item => sameIssue(item, task))) throw new Error('issue_registered');
      // Keep the number even when the server returned different content. Retry by GET only.
      if (only) verifyPublication(pending, issue);
    }
    return registerCreatedIssue(storage, pending);
  } catch (error) {
    if (task) error.workspace = { ...error.workspace,
      issue: task.issue, target_repository: repository, target_branch: task.target_branch,
      delivery: task.delivery, github_account: task.github_account,
      ...(task.issue ? { issue_created: true,
        ...(error.message === 'issue_registered' ? {} : { retry: 'gidd ' + localId +
          (options.flow.workspace === 'none' ? '.issue.push' : '.workspace.prepare') }) } : {}) };
    throw error;
  }
}

// A lost POST response requires an explicit Issue number in this task's flow.
// Only finish recovery after validating the persisted registration.
export function reconcileIssueCreation(storage, task, boundDirectory) {
  const journal = readCreatePending(storage);
  if (!journal || !samePath(journal.source, join(boundDirectory ?? taskDirectory(storage, task), 'flow.toml'))) return;
  if (journal.phase === 'planned') unlinkSync(createPendingPath(storage));
  if (journal.phase !== 'creating') return;
  if (!task.registration?.complete || task.flow.github?.issue?.number !== task.issue)
    throw new Error('issue_creation_unconfirmed');
  const recovered = { ...journal.task, issue: task.issue };
  checkRequestedFlow(recovered, task.flow);
  if (!sameRegistration(task, { ...recovered, flow: task.flow })) throw new Error('issue_registered');
  saveCreatePending(storage, { ...journal, task: recovered, phase: 'ready' });
}

function markCreationReady(storage, task, pending, retiring = false) {
  if (pending?.phase !== 'created' || !sameIssue(pending.task, task)) return;
  const planned = pending.task;
  if ((retiring || task.workspace && task.registration?.complete) && !task.preparation &&
      sameRegistration(task, planned)) {
    pending.phase = 'ready'; saveCreatePending(storage, pending);
  }
}

export function completeIssueCreation(storage, task, retiring = false) {
  markCreationReady(storage, task, readCreatePending(storage), retiring);
}
