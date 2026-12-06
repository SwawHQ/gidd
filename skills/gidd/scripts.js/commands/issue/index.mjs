import { resolve } from 'node:path';
import { readTaskContract } from '../../shared/task-contract.mjs';
import { sameRepositoryPath } from '../../shared/repository-command.mjs';
import { createIssue } from '../../shared/issues.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { repositoryCommandContext } from '../../shared/repository-command.mjs';
import { completeTaskRegistration, prepareTaskRegistration, checkPushBranchOwner, checkWorkspaceBranches, checkRequestedContract, sameRegistration } from '../../shared/task-registration.mjs';
import { verifyRemoteBinding } from '../../shared/remote-binding.mjs';
import { readTask, readTasks, prepareTaskStorage } from '../../shared/task-records.mjs';
import { createPendingPath, newCreatePending, readCreatePending, sameCreationRequest, saveCreatePending } from '../../shared/create-pending.mjs';
import { executeTaskOperation } from '../../shared/task-operations.mjs';
import { withSignals } from '../../shared/signals.mjs';

export function parseIssueArguments(route, args) {
  if (route !== 'issue') throw new Error('invalid_arguments');
  if (args.length !== 2 || args[0] !== '--file' || !args[1]?.trim() || args[1].startsWith('-')) throw new Error('invalid_arguments');
  return { action: 'create', file: args[1] };
}

export async function issueCommand(repository, options, { execute, signal, cwd = process.cwd() } = {}) {
  if (options.action !== 'create') throw new Error('invalid_arguments');
  const { contract, mode, path: source, sha256 } = readTaskContract(resolve(cwd, options.file));
  if (repository && !sameRepositoryPath(repository, contract.target.repository)) throw new Error('repository_root_mismatch');
  repository = resolve(contract.target.repository);
  options = { contract, mode, issue: contract.issue.number };
  const context = await repositoryCommandContext(repository, { execute, signal, cwd, required: false });
  const { storage, lease } = context;
  let task;
  try {
    if (mode === 'direct-commit' && !sameRepositoryPath(await context.git(cwd, ['rev-parse', '--show-toplevel']), repository))
      throw new Error('task_entry_required');
    let pending = readCreatePending(storage), tasks;
    if (options.issue) {
      if (pending?.phase === 'created' && pending.task.issue === options.issue) {
        const planned = pending.task;
        checkRequestedContract(planned, contract);
        await verifyRemoteBinding(context.git, repository, planned);
        const original = planned.contract.issue;
        completeTaskRegistration(storage, planned, '# ' + original.title + '\n\n' + original.body);
      }
      const report = await executeTaskOperation(repository, { ...options, action: 'workspace' }, { execute, signal, cwd, context });
      return { ...report, issue_created: false };
    }
    const draft = contract.issue;
    if (pending && !sameCreationRequest(pending, source, sha256)) {
      if (pending.phase === 'created') {
        let saved;
        try { saved = readTask(storage, pending.task.issue); }
        catch (error) { if (error.message !== 'task_required') throw error; }
        const planned = pending.task;
        if (saved?.registration?.complete && saved.workspace && !saved.preparation &&
            sameRegistration(saved, planned)) {
          pending.phase = 'ready'; saveCreatePending(storage, pending);
        }
      }
      if (pending.phase !== 'ready') throw Object.assign(new Error('issue_creation_pending'), {
        details: { path: createPendingPath(storage), source: pending.source, request: pending.request, issue: pending.task.issue },
      });
      pending = null;
    }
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
        checkPushBranchOwner(task, tasks);
      }
      const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
      task.github_account = connection.target.account;
      await checkWorkspaceBranches(repository, task, tasks, context.git, connection);
      if (!pending) {
        pending = newCreatePending(source, sha256, task);
        saveCreatePending(storage, pending);
      }
      const issue = await createIssue(connection, draft.title, draft.body, { beforeWrite: () => {
        pending.phase = 'creating'; saveCreatePending(storage, pending);
      } });
      task.issue = issue.number;
      pending.phase = 'created'; saveCreatePending(storage, pending);
      // A changed remote must not replace a task with the same Issue number.
      if (tasks?.some(item => item.issue === task.issue)) throw new Error('issue_registered');
    }
    task = completeTaskRegistration(storage, task, '# ' + draft.title + '\n\n' + draft.body);
    const report = await executeTaskOperation(repository, { action: 'workspace', issue: task.issue },
      { execute, signal, cwd, context });
    if (report.status === 'ready') { pending.phase = 'ready'; saveCreatePending(storage, pending); }
    return { ...report, issue_created: true };
  } catch (error) {
    if (task) error.workspace = { ...error.workspace,
      issue: task.issue, target_repository: repository, target_branch: task.target_branch,
      delivery: task.delivery, github_account: task.github_account,
      ...(task.issue ? { issue_created: true,
        ...(error.message === 'issue_registered' ? {} : { retry: 'issue --file ' + JSON.stringify(source) }) } : {}) };
    throw error;
  } finally { lease.release(); }
}

export const runIssue = (repository, options) => withSignals(signal => issueCommand(repository, options, { signal }));
