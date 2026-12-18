import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { validTaskId, taskState, localWorkspaceOwner, changedLocalContract, checkTaskArchive } from '../../shared/task-directory.mjs';
import { issueDocument } from '../../shared/local-tasks.mjs';
import { usesIssuePull } from '../../shared/contract/steps.mjs';
import { requirePulledIssue } from './sync.mjs';
import { pendingReplacements } from '../../shared/task-replacements.mjs';
import { readTaskContract } from '../../shared/task-contract.mjs';
import { registeredTask } from '../../shared/task-records.mjs';
import { samePath } from '../../shared/managed-storage.mjs';
import { repositoryCommandContext } from '../../shared/repository-command.mjs';
import { checkPublicationBinding, creationForTask, readCreatePending, sameCreationRequest } from '../../shared/create-pending.mjs';
import { prepareLocalWorkspace } from '../workspace/prepare-local.mjs';
import { executeTaskOperation } from '../task.mjs';
import { publishNewIssue, resumeIssuePush, resumeIssueCreation } from './creation.mjs';
import { publishOnly } from './publication.mjs';

export async function executeIssueOperation(repository, options, { execute, signal, cwd = process.cwd() } = {}) {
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
  if (!publish && confirm && !(mode.startsWith('local-issue.') && contract.push_from)) throw new Error('invalid_arguments');
  if (repository && !samePath(repository, contract.target.repository)) throw new Error('repository_root_mismatch');
  repository = resolve(contract.target.repository);
  const request = { publish, localId, source, contract, contractText, sha256, mode, confirm };
  const commandContext = await repositoryCommandContext(repository, { execute, signal, cwd, required: false });
  const { storage, lease } = commandContext;
  const context = { repository, commandContext, execute, signal, cwd };
  try {
    checkTaskArchive(storage, localId);
    storage.registrationId = localId;
    if (!contract.steps.some(step => step.action === (publish ? 'issue_push' : 'workspace_prepare'))) throw new Error('delivery_not_applicable');
    const state = taskState(dirname(source));
    if (state.local_workspace && state.local_workspace.contract_sha256 !== sha256) throw changedLocalContract(dirname(source));
    if (!publish && !state.local_workspace && state.workspace !== 'target' && contract.workspace === 'target' && localWorkspaceOwner(storage, { except: localId })) throw new Error('delivery_context_exists');
    // Both operations run under this lease, including nested task operations.
    if (mode.startsWith('local-issue.'))
      return await prepareLocalWorkspace(context, request, state);
    return await handleGitHubIssue(context, request, state);
  } finally { lease.release(); }
}

async function handleGitHubIssue(context, request, state) {
  const { repository, commandContext, execute, signal, cwd } = context;
  const runtime = { execute, signal, cwd, context: commandContext };
  const { publish, source, localId, contract, contractText, sha256, mode, confirm } = request;
  const pending = readCreatePending(commandContext.storage);
  const own = creationForTask(dirname(source), pending);
  checkPublicationBinding(contract, state, own);
  if (contract.workspace === 'none') return publishOnly(context, request, state, pending, own);
  const number = contract.github?.issue?.number;
  let issue = number ?? state.issue;
  if (state.issue_sync && state.issue_sync.number !== issue) throw new Error('issue_binding_mismatch');
  if (state.issue && number && number !== state.issue) throw new Error('issue_registered');
  if (usesIssuePull(contract)) {
    const directory = dirname(source);
    // Only suggest a pull if the registered task would accept this contract.
    if (state.issue) registeredTask(directory, state, request);
    requirePulledIssue(directory);
  }
  if (publish && issue) {
    await resumeIssuePush(context, { issue, source, sha256 }, pending);
    return executeTaskOperation(repository, { action: 'issue.compare', taskId: localId, transfer: 'push', confirm }, runtime);
  }

  if (!issue && !publish && pending?.phase === 'created' && sameCreationRequest(pending, source, sha256))
    issue = pending.task.issue;
  let draft;
  if (!issue) {
    if (!publish || confirm) throw new Error('issue_binding_required');
    const { template, ...document } = issueDocument(dirname(source));
    if (template) throw new Error('draft_issue_invalid');
    draft = document;
  }
  if (mode === 'github-issue.commit-push' && !samePath(await commandContext.git(cwd, ['rev-parse', '--show-toplevel']), repository))
    throw new Error('task_entry_required');
  if (!issue) {
    const task = await publishNewIssue(context, request, draft, pending);
    return { schema: 'gidd.task-command/v1', status: 'ready', task: localId, issue: task.issue,
      issue_created: true, next: 'gidd ' + localId + '.workspace.prepare' };
  }

  await resumeIssueCreation(context, { issue, source, contract, contractText }, pending);
  const report = await executeTaskOperation(repository, { action: 'workspace', contract, contractText, mode, issue }, runtime);
  return { task: localId, ...report, issue_created: false };
}
