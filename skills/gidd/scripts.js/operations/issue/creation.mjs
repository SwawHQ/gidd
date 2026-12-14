import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createPendingPath, newCreatePending, readCreatePending, sameCreationRequest, saveCreatePending } from '../../shared/create-pending.mjs';
import { issueText, normalizeIssueText, recordIssueCopy } from '../../shared/issue-sync.mjs';
import { createIssue } from '../../shared/issues.mjs';
import { samePath } from '../../shared/managed-storage.mjs';
import { verifyRemoteBinding } from '../../shared/remote-binding.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { prepareTaskStorage, readTask, readTasks, taskDirectory } from '../../shared/task-records.mjs';
import { completeTaskRegistration, prepareTaskRegistration, checkPushBranchOwner, checkRequestedContract, sameRegistration } from '../../shared/task-registration.mjs';

export function verifyPublication(pending, remote) {
  const { task, document } = pending;
  const unknown = pending.phase === 'creating';
  if (remote.state !== 'open' || remote.title !== document.title || typeof remote.body !== 'string' ||
      normalizeIssueText(remote.body) !== normalizeIssueText(document.body) ||
      (unknown && (typeof remote.author !== 'string' || remote.author.toLowerCase() !== task.github_account.toLowerCase())))
    throw Object.assign(new Error('issue_publication_mismatch'), {
      details: { issue: remote.number, url: task.delivery.remote.push.repository + '/issues/' + remote.number },
    });
}

// A confirmed POST and its retries must all register the original Issue text.
export function registerCreatedIssue(storage, pending, planned = pending.task, contractText = pending.contract_text) {
  const text = issueText(pending.document);
  const task = completeTaskRegistration(storage, planned, text, contractText);
  recordIssueCopy(taskDirectory(storage, task.issue), task, text);
  pending.phase = 'ready';
  saveCreatePending(storage, pending);
  return task;
}

// A confirmed POST reserves the Issue even before state.json has been written.
function ownsCreatedIssue(pending, issue, source) {
  if (pending?.phase !== 'created' || pending.task.issue !== issue) return false;
  if (!samePath(pending.source, source)) throw Object.assign(new Error('issue_registered'), {
    details: { issue, source: pending.source },
  });
  return true;
}

export async function resumeIssuePush({ repository, commandContext }, { issue, source, sha256 }, pending) {
  const { storage, git } = commandContext;
  // Apply the workspace registration ownership check before any remote write or recovery.
  storage.registrationIssue = issue;
  taskDirectory(storage, issue);
  if (ownsCreatedIssue(pending, issue, source) && pending.sha256 === sha256) {
    await verifyRemoteBinding(git, repository, pending.task);
    registerCreatedIssue(storage, pending);
  }
}

export async function resumeIssueCreation({ repository, commandContext }, { issue, source, contract, contractText }, pending) {
  const { storage, git } = commandContext;
  storage.registrationIssue = issue;
  // The user can identify a successful POST after its response was lost
  // by setting the Issue number in this same task's contract.
  const recovering = pending?.phase === 'creating' && samePath(pending.source, source);
  if (recovering) {
    checkRequestedContract({ ...pending.task, issue }, contract);
    await verifyRemoteBinding(git, repository, pending.task);
  }
  if (ownsCreatedIssue(pending, issue, source)) {
    const planned = pending.task;
    checkRequestedContract(planned, contract);
    await verifyRemoteBinding(git, repository, planned);
    const resumed = { ...planned, contract: JSON.parse(JSON.stringify(contract)) };
    registerCreatedIssue(storage, pending, resumed, contractText);
  }
}

function creationRequest(storage, pending, source, sha256, draft) {
  // No POST can have started in planned. Revalidate a revised contract or document
  // through the normal creation path before replacing the journal on disk.
  if (pending?.phase === 'planned' && samePath(pending.source, source) &&
      (pending.sha256 !== sha256 || pending.document.hash !== draft.hash))
    pending = null;
  if (pending && (!sameCreationRequest(pending, source, sha256) || pending.document.hash !== draft.hash)) {
    if (pending.phase === 'created') {
      let saved;
      try { saved = readTask(storage, pending.task.issue); }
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
  const { localId, source, sha256, contractText } = options;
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
        pending = newCreatePending(source, sha256, task, contractText, draft);
        saveCreatePending(storage, pending);
      }
      const only = options.contract.workspace === 'none';
      const issue = await createIssue(connection, draft.title, draft.body, { document: only, beforeWrite: () => {
        pending.phase = 'creating'; saveCreatePending(storage, pending);
      } });
      task.issue = issue.number;
      pending.phase = 'created'; saveCreatePending(storage, pending);
      // A changed remote must not replace a task with the same Issue number.
      if (tasks?.some(item => item.issue === task.issue)) throw new Error('issue_registered');
      // Keep the number even when the server returned different content. Retry by GET only.
      if (only) verifyPublication(pending, issue);
    }
    storage.registrationIssue = task.issue;
    return registerCreatedIssue(storage, pending);
  } catch (error) {
    if (task) error.workspace = { ...error.workspace,
      issue: task.issue, target_repository: repository, target_branch: task.target_branch,
      delivery: task.delivery, github_account: task.github_account,
      ...(task.issue ? { issue_created: true,
        ...(error.message === 'issue_registered' ? {} : { retry: 'gidd ' + localId +
          (options.contract.workspace === 'none' ? '.issue.push' : '.workspace.prepare') }) } : {}) };
    throw error;
  }
}

// A lost POST response requires an explicit Issue number in this task's contract.
// Only finish recovery after validating the persisted registration.
export function reconcileIssueCreation(storage, task, boundDirectory) {
  const journal = readCreatePending(storage);
  if (!journal || !samePath(journal.source, join(boundDirectory ?? taskDirectory(storage, task.issue), 'contract.toml'))) return;
  if (journal.phase === 'planned') unlinkSync(createPendingPath(storage));
  if (journal.phase !== 'creating') return;
  if (!task.registration?.complete || task.contract.github?.issue?.number !== task.issue)
    throw new Error('issue_creation_unconfirmed');
  const recovered = { ...journal.task, issue: task.issue };
  checkRequestedContract(recovered, task.contract);
  if (!sameRegistration(task, { ...recovered, contract: task.contract })) throw new Error('issue_registered');
  saveCreatePending(storage, { ...journal, task: recovered, phase: 'ready' });
}

function markCreationReady(storage, task, pending, retiring = false) {
  if (pending?.phase !== 'created' || pending.task.issue !== task.issue) return;
  const planned = pending.task;
  if ((retiring || task.workspace && task.registration?.complete) && !task.preparation &&
      sameRegistration(task, planned)) {
    pending.phase = 'ready'; saveCreatePending(storage, pending);
  }
}

export function completeIssueCreation(storage, task, retiring = false) {
  markCreationReady(storage, task, readCreatePending(storage), retiring);
}
