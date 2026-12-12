import { prepareLocalMerge } from '../../shared/local-merge.mjs';
import { prepareLocalPush } from '../../shared/local-push.mjs';
import { validTaskId, taskState, updateState, localWorkspaceOwner, changedLocalContract } from '../../shared/task-directory.mjs';
import { issueDocument } from '../../shared/local-tasks.mjs';
import { pendingReplacements } from '../../shared/task-replacements.mjs';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { inspectWorkspace } from '../../shared/workspace-state.mjs';
import { parseList } from '../../shared/git-worktrees.mjs';
import { inspectContractRepository, readTaskContract } from '../../shared/task-contract.mjs';
import { sameRepositoryPath } from '../../shared/repository-command.mjs';
import { createIssue } from '../../shared/issues.mjs';
import { recordPublishedIssue } from '../../shared/issue-sync.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { repositoryCommandContext } from '../../shared/repository-command.mjs';
import { completeTaskRegistration, prepareTaskRegistration, checkPushBranchOwner, checkRequestedContract, sameRegistration } from '../../shared/task-registration.mjs';
import { verifyRemoteBinding } from '../../shared/remote-binding.mjs';
import { readTask, readTasks, taskDirectory, prepareTaskStorage } from '../../shared/task-records.mjs';
import { createPendingPath, newCreatePending, readCreatePending, sameCreationRequest, saveCreatePending } from '../../shared/create-pending.mjs';
import { executeTaskOperation } from '../../shared/task-operations.mjs';
import { withSignals } from '../../shared/signals.mjs';

export function parseIssueArguments(route, args) {
  const task = /^([0-9]+)\.(workspace\.prepare|issue\.push)$/i.exec(route);
  if (!task || !validTaskId(task[1])) throw new Error('invalid_arguments');
  if (args.length && !(args.length === 2 && args[0] === '--confirm' && /^[a-f0-9]{64}$/.test(args[1]))) throw new Error('invalid_arguments');
  const action = task[2] === 'issue.push' ? 'publish' : 'create';
  return { action, localId: task[1], ...(args.length && { confirm: args[1] }) };
}

export async function issueCommand(repository, options, { execute, signal, cwd = process.cwd() } = {}) {
  const publish = options.action === 'publish', confirm = options.confirm;
  if (!publish && options.action !== 'create') throw new Error('invalid_arguments');
  const localId = options.localId;
  if (!validTaskId(localId)) throw new Error('invalid_arguments');
  const file = resolve(repository + '.gidd', 'tasks', localId, 'contract.toml');
  if (!existsSync(file)) {
    const pending = pendingReplacements({ path: repository + '.gidd' }).find(row => row.task === localId);
    if (pending) throw Object.assign(new Error('replacement_pending'), { details: pending });
  }
  const { contract, mode, path: source, text: contractText, sha256 } = readTaskContract(file, taskState(dirname(file)).local_workspace);
  if (!publish && confirm && mode !== 'local-issue.commit-push') throw new Error('invalid_arguments');
  if (repository && !sameRepositoryPath(repository, contract.target.repository)) throw new Error('repository_root_mismatch');
  repository = resolve(contract.target.repository);
  options = { contract, contractText, mode, issue: contract.github?.issue?.number };
  const context = await repositoryCommandContext(repository, { execute, signal, cwd, required: false });
  const { storage, lease } = context;
  let task;
  try {
    let document;
    storage.registrationId = localId;
    if (!contract.steps.some(step => step.action === (publish ? 'issue_push' : 'workspace_prepare'))) throw new Error('delivery_not_applicable');
    const state = taskState(dirname(source));
    if (state.local_workspace && state.local_workspace.contract_sha256 !== sha256) throw changedLocalContract(dirname(source));
    if (!publish && !state.local_workspace && state.workspace !== 'target' && contract.workspace === 'target' && localWorkspaceOwner(storage, { except: localId })) throw new Error('delivery_context_exists');
    if (mode.startsWith('local-issue.')) {
      const pending = readCreatePending(storage);
      if (state.issue || state.issue_sync || (pending && sameRepositoryPath(pending.source, source)))
        throw new Error('issue_binding_mismatch');
      if (issueDocument(dirname(source)).template) throw new Error('draft_issue_invalid');
      if (!sameRepositoryPath(await context.git(cwd, ['rev-parse', '--show-toplevel']), repository)) throw new Error('task_entry_required');
      await inspectContractRepository(contract, context.git, mode);
      if (mode === 'local-issue.merge') {
        const result = await prepareLocalMerge(repository, context, { execute, signal }, dirname(source),
          { contract, contractText, sha256 }, state.local_workspace);
        return { ...result, schema: 'gidd.task-command/v1', task: localId };
      }
      let push;
      if (mode === 'local-issue.commit-push') {
        const target = await prepareLocalPush(repository, contract, context, state.local_workspace, confirm);
        if (target.confirmation) return { schema: 'gidd.task-command/v1', task: localId, ...target.confirmation };
        push = target.record;
      }
      if (!state.local_workspace && readTasks(storage).some(row => row.workspace === 'target' || row.preparation && row.delivery.mode === 'github-issue.commit-push')) throw new Error('delivery_context_exists');
      const checkout = parseList(await context.git(repository, ['worktree', 'list', '--porcelain', '-z']))
        .find(row => sameRepositoryPath(row.path, repository));
      const reason = await inspectWorkspace(checkout, { git: context.git, common: storage.common, same: sameRepositoryPath });
      if (reason && reason !== 'worktree_dirty') throw new Error(reason);
      await context.git(repository, ['rev-parse', '--verify', 'HEAD^{commit}']);
      if (!state.local_workspace || confirm) updateState(dirname(source), { registered_contract_text: contractText, local_workspace: { branch: contract.target.branch, contract_sha256: sha256, push } });
      return { schema: 'gidd.task-command/v1', status: 'ready', task: localId, workspace: repository, target_branch: contract.target.branch };
    }
    const bound = state.issue;
    if (state.issue_sync && state.issue_sync.number !== (options.issue ?? bound)) throw new Error('issue_binding_mismatch');
    if (bound && options.issue && options.issue !== bound) throw new Error('issue_registered');
    options.issue ??= bound;
    if (publish && options.issue) {
      // Apply the workspace registration ownership check before any remote write or recovery.
      storage.registrationIssue = options.issue;
      taskDirectory(storage, options.issue);
      const pending = readCreatePending(storage);
      if (pending?.phase === 'created' && pending.task.issue === options.issue && sameCreationRequest(pending, source, sha256)) {
        await verifyRemoteBinding(context.git, repository, pending.task);
        const original = pending.document;
        completeTaskRegistration(storage, pending.task, '# ' + original.title + '\n\n' + original.body, pending.contract_text);
        recordPublishedIssue(dirname(source), pending.task, original);
        pending.phase = 'ready'; saveCreatePending(storage, pending);
      }
      return await executeTaskOperation(repository, { action: 'issue.check', taskId: localId, transfer: 'push', confirm }, { execute, signal, cwd, context });
    }
    let pending = readCreatePending(storage), tasks;
    if (!options.issue && !publish && pending?.phase === 'created' && sameCreationRequest(pending, source, sha256))
      options.issue = pending.task.issue;
    if (!options.issue) {
      if (!publish || confirm) throw new Error('issue_binding_required');
      const { template, ...draft } = issueDocument(dirname(source));
      if (template) throw new Error('draft_issue_invalid');
      document = draft;
    }
    if (mode === 'github-issue.commit-push' && !sameRepositoryPath(await context.git(cwd, ['rev-parse', '--show-toplevel']), repository))
      throw new Error('task_entry_required');
    if (options.issue) {
      storage.registrationIssue = options.issue;
      // The user can identify a successful POST after its response was lost
      // by setting the Issue number in this same task's contract.
      const recovering = pending?.phase === 'creating' && sameRepositoryPath(pending.source, source);
      if (recovering) {
        checkRequestedContract({ ...pending.task, issue: options.issue }, contract);
        await verifyRemoteBinding(context.git, repository, pending.task);
      }
      if (pending?.phase === 'created' && pending.task.issue === options.issue) {
        if (!sameRepositoryPath(pending.source, source)) throw new Error('issue_registered');
        const planned = pending.task;
        checkRequestedContract(planned, contract);
        await verifyRemoteBinding(context.git, repository, planned);
        const original = pending.document;
        const resumed = { ...planned, contract: JSON.parse(JSON.stringify(contract)) };
        completeTaskRegistration(storage, resumed, '# ' + original.title + '\n\n' + original.body, contractText);
        recordPublishedIssue(dirname(source), planned, original);
        pending.phase = 'ready'; saveCreatePending(storage, pending);
      }
      const report = await executeTaskOperation(repository, { ...options, action: 'workspace' }, { execute, signal, cwd, context });
      return { task: localId, ...report, issue_created: false };
    }
    const draft = document;
    // No POST can have started in planned. Revalidate a revised contract or document
    // through the normal creation path before replacing the journal on disk.
    if (pending?.phase === 'planned' && sameRepositoryPath(pending.source, source) &&
        (pending.sha256 !== sha256 || pending.document.hash !== draft.hash))
      pending = null;
    if (pending && (!sameCreationRequest(pending, source, sha256) || pending.document.hash !== draft.hash)) {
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
        checkPushBranchOwner(task, tasks, storage);
      }
      const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
      task.github_account = connection.target.account;
      if (!pending) {
        pending = newCreatePending(source, sha256, task, contractText, draft);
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
    storage.registrationIssue = task.issue;
    task = completeTaskRegistration(storage, task, '# ' + draft.title + '\n\n' + draft.body, pending.contract_text);
    recordPublishedIssue(dirname(source), task, draft);
    pending.phase = 'ready'; saveCreatePending(storage, pending);
    return { schema: 'gidd.task-command/v1', status: 'ready', task: localId, issue: task.issue,
      issue_created: true, next: 'gidd ' + localId + '.workspace.prepare' };
  } catch (error) {
    if (task) error.workspace = { ...error.workspace,
      issue: task.issue, target_repository: repository, target_branch: task.target_branch,
      delivery: task.delivery, github_account: task.github_account,
      ...(task.issue ? { issue_created: true,
        ...(error.message === 'issue_registered' ? {} : { retry: 'gidd ' + localId + '.workspace.prepare' }) } : {}) };
    throw error;
  } finally { lease.release(); }
}

export const runIssue = (repository, options) => withSignals(signal => issueCommand(repository, options, { signal }));
