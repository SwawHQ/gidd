import { executeWorktreeOperation } from './worktree/index.mjs';
import { mergeLocal, mergePr } from './merge.mjs';
import { authorizeTaskGitHub } from './gh-auth.mjs';
import { pushMergedTarget, pushPrSource, pushTarget } from './push.mjs';
import { prepareGitHubBase } from './workspace/prepare-github.mjs';
import { deliveryOperations, isPrDelivery, usesIssuePull } from '../shared/flow/steps.mjs';
import { publicationPreview, readTaskTarget } from '../shared/task-target.mjs';
import { issueHelper } from './issue/helper.mjs';
import { configureFlow, taskSteps, checkLocalIssue, credentialSummary } from './steps.mjs';
import { checkCleanTarget, checkTargetOwner } from '../shared/workspace/target.mjs';
import { resolveLanguage } from '../shared/language.mjs';
import { deliverLocalPush } from '../shared/local-push.mjs';
import { cleanupLocalTask } from '../shared/local-task-cleanup.mjs';
import { newLocalTask, taskNotes } from '../shared/local-tasks.mjs';
import { activeTaskIds, pendingPublicationIds, publicationStage, taskArchiveConflict, checkTaskArchive,
  localWorkspaceOwner, taskState, updateState } from '../shared/task-directory.mjs';
import { pendingReplacements, authorizeReplacement, recoverReplacements, discardReplacement, interruptedDiscards } from '../shared/task-replacements.mjs';
import { readTaskFlow } from '../shared/task-flow.mjs';
import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { repositoryConnection } from '../shared/repository-remote.mjs';
import { plainPath } from '../shared/storage.mjs';
import { localMergeRecord, readRecord, readRecords } from '../shared/workspace/records.mjs';
import { prConnection } from '../shared/pull-requests.mjs';
import { closeIssue, closeIssueRetry } from '../shared/issues.mjs';
import { requireWorkingBranch } from '../shared/workspace-branch.mjs';
import { dirtyCheckoutVersion, inspectWorkspace, workspaceState } from '../shared/workspace-state.mjs';
import { registryLocation, updateRegistry, samePath as same } from '../shared/managed-storage.mjs';
import { localDeliveryCommit } from '../shared/local-delivery.mjs';
import { verifyRemoteBinding, sameRemoteBinding } from '../shared/remote-binding.mjs';
import { readTask, readTasks, registeredTask, pendingRemovals, finishRemoval, recoverPublicationArchive, saveTask,
  checkCleanupFiles, removeTask, taskDirectory, prepareTaskStorage } from '../shared/task-records.mjs';
import { repositoryCommandContext } from '../shared/repository-command.mjs';
import { prepareTaskRegistration, checkPushBranchOwner, checkWorkspaceBranches, checkRequestedFlow, editedBranchWarning } from '../shared/task-registration.mjs';
import { parseList } from '../shared/git-worktrees.mjs';
import { cleanupIssueConfirmation } from '../shared/issue-sync.mjs';
import { issueKey, sameIssue } from '../shared/issue-identity.mjs';
import { localIssueState, compareTaskIssue, checkDeliveryIssue } from './issue/sync.mjs';
import { registerExistingIssue, resumeIssueRegistration, workspaceIssueConnection } from './issue/registration.mjs';
import { reconcileIssueCreation, completeIssueCreation } from './issue/creation.mjs';
import { flowHelper, recentFlows } from './flow-helper.mjs';
import { creationForTask } from '../shared/create-pending.mjs';

const schema = 'gidd.task-command/v1';
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const branchName = value => typeof value === 'string' && !!value && !/^[-/.]|[\x00-\x20\x7f\\:]/.test(value) && !value.startsWith('refs/');
const fail = reason => { throw new Error(reason); };

function requireTaskWorktree(task, record) {
  if (!sameIssue(record, task) || record.target_branch !== task.target_branch ||
      record.delivery.mode !== task.delivery.mode || !sameRemoteBinding(record.delivery.remote, task.delivery.remote) ||
      task.workspace && task.workspace !== record.id) fail('task_workspace_changed');
}

// Cleanup can detach HEAD before it removes the working branch.
function checkTaskBranch(record, checkout) {
  if (record.ready_head || record.cleanup && checkout?.detached && checkout.head === record.cleanup.head) return;
  requireWorkingBranch(record, checkout);
}

// Steps only need this task's local registration and checkout, even when GitHub is offline.
async function showDeliverySteps(task, { repository, storage, rows }) {
  if (!task.workspace || task.preparation) return false;
  const direct = task.workspace === 'target';
  const record = direct ? { ...task, path: repository, branch: null }
    : readRecord(registryLocation(storage), task.workspace, storage.path);
  if (!direct) requireTaskWorktree(task, record);
  if (record.preparation || record.ready_head) return false;
  const checkout = (await rows()).find(row => same(row.path, record.path));
  if (!checkout || checkout.prunable || !existsSync(record.path))
    throw Object.assign(new Error('worktree_missing'), { details: { path: record.path } });
  checkTaskBranch(record, checkout);
  return !record.cleanup;
}

export async function executeTaskOperation(repository, options, { execute, signal, cwd = process.cwd(), context: suppliedContext } = {}) {
  const prepareCommand = 'gidd ' + (options.taskId ?? suppliedContext?.storage.registrationId) + '.workspace.prepare';
  let lease, task;
  try {
  const commandContext = suppliedContext ?? await repositoryCommandContext(repository, { execute, signal, cwd,
    readOnly: ['steps', 'issue.check', 'issue.helper', 'gh.auth', 'flow-helper', 'flow-recent'].includes(options.action),
    required: !['workspace', 'list', 'flow-helper', 'flow-recent', 'new'].includes(options.action) });
  const { bindings, invoke, env, git, ensureData } = commandContext;
  let storage = commandContext.storage;
  lease = commandContext.lease;
  const rows = async () => parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
  // Supplied contexts can span GitHub requests; refresh their repository path.
  const common = suppliedContext ? await git(repository, ['rev-parse', '--path-format=absolute', '--git-common-dir']) : storage.common;
  const localId = options.taskId;
  if (localId || options.replaces) checkTaskArchive(storage, localId ?? options.replaces);
  const archiveDirectory = options.action === 'cleanup' && localId && recoverPublicationArchive(storage, localId);
  const recovered = storage.initialized && ['list', 'new', 'cleanup', 'discard'].includes(options.action) ? recoverReplacements(storage) : [];
  if (options.action === 'discard') return { schema, ...discardReplacement(storage, localId, options.confirm) };
  const resumed = options.action === 'cleanup' && recovered.find(row => row.replaces === localId);
  if (resumed || archiveDirectory) return { schema, task: localId, status: 'ready',
    ...(archiveDirectory && { registration_removed: true, archive_directory: archiveDirectory }),
    ...(resumed && { replacement: resumed, next: 'gidd ' + resumed.task + '.steps' }) };
  if (options.action === 'cleanup' && localId && existsSync(join(storage.path, 'tasks', localId + '-local-removing')))
    return { schema, ...cleanupLocalTask(storage, localId, options.confirm) };
  if (options.action === 'cleanup' && localId && pendingRemovals(storage).includes(localId)) {
    finishRemoval(storage, localId);
    return { schema, task: localId, status: 'ready', registration_removed: true };
  }
  if (localId && !existsSync(join(storage.path, 'tasks', localId))) {
    const staged = publicationStage(storage, localId);
    if (options.action === 'status' && existsSync(staged))
      return { schema, task: localId, status: 'ready', state: 'cleanup_pending', issue: taskState(staged).issue,
        next: 'gidd ' + localId + '.cleanup' };
    const pending = pendingReplacements(storage).find(row => row.task === localId);
    if (pending) throw Object.assign(new Error('replacement_pending'), { details: pending });
  }
  if (options.action === 'gh.auth') {
    const github = await authorizeTaskGitHub(localId, commandContext, { signal });
    return { schema, status: 'ready', task: localId, github };
  }
  const compareIssue = (directory, flow, record) =>
    compareTaskIssue(directory, flow, record, options, { git, execute, signal, storage });
  const localDirectory = localId && join(storage.path, 'tasks', localId);
  let localState;
  if (localDirectory) {
    try { localState = taskState(localDirectory); }
    catch (error) {
      if (error.message === 'data_record_invalid') error.details = { task: localId, path: join(localDirectory, 'state.json') };
      throw error;
    }
    const binding = localState.issue;
    if (binding) {
      options = { ...options, taskId: undefined, issue: binding };
    }
  }
  const noteCount = localId && options.action === 'status' ? taskNotes(join(storage.path, 'tasks', localId)).length : 0;
  const flowWarnings = [];
  let registrationIssueSync, registrationConnection;
  const report = fields => ({ ...(localId ? { task: localId } : {}), schema, status: 'ready', target_repository: repository, issue: options.issue,
    ...(registrationIssueSync && { issue_sync: registrationIssueSync }),
    ...(flowWarnings.length ? { flow_warnings: flowWarnings } : {}),
    ...(options.action === 'status' && task?.pr ? { pr: task.pr } : {}),
    ...(noteCount ? { notes: { count: noteCount, hint: resolveLanguage() === 'en'
      ? 'Run gidd ' + localId + '.note to read the notes.'
      : '运行 gidd ' + localId + '.note 查看笔记内容。' } } : {}), ...fields });
  if (options.action === 'issue.check' || options.action === 'issue.helper') {
    const selected = readTaskTarget(storage, localId);
    const { directory, flow, record, mode } = selected;
    if (options.action === 'issue.helper') {
      const publication = await publicationPreview(directory, selected, git);
      return report({ ...issueHelper(storage, directory, flow, options.template),
        ...(publication && credentialSummary(flow, { mode, publication }, localId)) });
    }
    return report(checkLocalIssue(directory, flow, localIssueState(directory, flow, record), !!record));
  }
  if (options.action === 'new') {
    await ensureData();
    const warnings = prepareTaskStorage(storage);
    return report({ ...newLocalTask(storage, options.replaces), ...(warnings.length && { archive_warnings: warnings }) });
  }
  const worktree = action => executeWorktreeOperation(repository, action, { execute, signal, storageLease: lease });
  const inspect = row => inspectWorkspace(row, { git, common, same });
  const checkReference = async reference => {
    const result = await invoke(bindings.git.path, ['-C', repository, 'symbolic-ref', '--quiet', reference], { env, signal });
    if (result.ok) fail('delivery_target_changed');
    if (result.reason !== 'command_failed') fail(result.reason);
  };
  const refHead = async branch => {
    if (!branchName(branch)) fail('delivery_context_invalid');
    await git(repository, ['check-ref-format', 'refs/heads/' + branch]);
    await checkReference('refs/heads/' + branch);
    return git(repository, ['rev-parse', '--verify', 'refs/heads/' + branch + '^{commit}']);
  };
  const ancestor = async (from, to) => (await invoke(bindings.git.path,
    ['-C', repository, 'merge-base', '--is-ancestor', from, to], { env, signal })).ok;
  // A GitHub task can bind storage to its task directory after the initial lookup.
  const deliveryContext = () => ({ repository, git, common, rows, refHead, ancestor, storage, execute, signal, commandContext, localId });
  if (options.taskId || ['ref', 'note'].includes(options.action)) {
    const directory = localDirectory || taskDirectory(storage, options.issue);
    plainPath(directory);
    if (!existsSync(directory)) fail('task_required');
    const dedicated = localState?.local_workspace?.work_branch;
    const record = dedicated && localMergeRecord(storage, localId, localState.local_workspace);
    if (dedicated && ['merge', 'push', 'cleanup'].includes(options.action)) {
      const { flow, mode } = readTaskFlow(join(directory, 'flow.toml'), localState.local_workspace);
      const workspace = localState.local_workspace;
      if (mode !== (workspace.push ? 'local-issue.merge-push' : 'local-issue.merge') ||
          !same(flow.target.repository, repository)) fail('task_invalid');
      const pushing = options.action === 'push';
      if (pushing && !workspace.push) fail('delivery_not_applicable');
      if (pushing && options.confirm) fail('delivery_push_confirmation_invalid');
      const row = record && (await rows()).find(item => same(item.path, record.path));
      if (record && !record.preparation && !record.ready_head) {
        const reason = await inspect(row);
        if (reason) fail(reason);
        if (!record.cleanup && row.branch !== record.branch) fail('worktree_branch_mismatch');
      }
      if (options.action === 'merge' || pushing) {
        if (!record || record.preparation) fail('worktree_preparation_pending');
        if (record.cleanup) fail('worktree_cleanup_pending');
        const source = await refHead(record.branch);
        if (source !== row.head || !await ancestor(record.start_commit, source)) fail('delivery_history_changed');
        const saveMerge = local_merge => updateRegistry(registryLocation(storage), record.id, { ...record, local_merge });
        const operation = deliveryOperations(flow);
        if (pushing) {
          if (operation.push !== 'merged-target') fail('delivery_not_applicable');
          checkTargetOwner(storage, record);
          const target = await refHead(record.target_branch);
          return report(await pushMergedTarget(deliveryContext(), { flow, workspace, record }, target, source, saveMerge));
        }
        if (operation.merge !== 'local') fail('delivery_not_applicable');
        const result = await mergeLocal(deliveryContext(), record, source, {
          method: flow.git?.merge_method ?? 'merge', message: options.message, saveMerge,
        });
        return report({ ...result, path: record.path, branch: record.branch, target_branch: record.target_branch, delivery: record.delivery });
      }
      if (record && !record.preparation && !record.ready_head) {
        const target = await refHead(record.target_branch);
        const delivered = await localDeliveryCommit(record, row.head, target, args => git(repository, args));
        if (workspace.push) {
          // Verify this merge, even if another task has since advanced the target.
          await deliverLocalPush(repository, flow, commandContext, workspace, delivered, false, localId);
          if (await refHead(record.target_branch) !== target) fail('delivery_history_changed');
        }
      }
      const version = { entries: [record?.id, row?.head], files: [] };
      const preview = cleanupLocalTask(storage, localId, options.confirm, version, true);
      if (preview.status !== 'confirmed') return { schema, ...preview };
      if (record && !record.ready_head) {
        const result = await worktree({ action: record.preparation ? 'abort' : 'cleanup', path: record.path,
          taskId: localId, expected_head: row?.head });
        if (result.status !== 'ready') return { ...result, schema, task: localId };
      }
      return { schema, ...cleanupLocalTask(storage, localId, options.confirm, version) };
    }
    if (options.action === 'cleanup' || options.action === 'push' && localState?.local_workspace) {
      let checkout;
      if (localState?.local_workspace) {
        const row = (await rows()).find(row => same(row.path, repository));
        if (row?.branch !== localState.local_workspace.branch) fail('delivery_target_branch_mismatch');
        const reason = await inspectWorkspace(row, { git, common, same });
        if (reason && reason !== 'worktree_dirty') fail(reason);
        const push = options.action === 'push';
        if (push && options.confirm) fail('delivery_push_confirmation_invalid');
        const { flow, mode } = readTaskFlow(join(directory, 'flow.toml'), localState.local_workspace);
        if (mode === 'local-issue.commit-push') {
          const workspace = localState.local_workspace;
          if (push) {
            if (deliveryOperations(flow).push !== 'target') fail('delivery_not_applicable');
            return report(await pushTarget(deliveryContext(), { flow, workspace }, row.head));
          }
          await deliverLocalPush(repository, flow, commandContext, workspace, row.head, false, localId);
        } else if (push) fail('delivery_not_applicable');
        checkout = await dirtyCheckoutVersion(repository, git, true);
      }
      return { schema, ...cleanupLocalTask(storage, localId, options.confirm, checkout) };
    }
    if (['ref', 'note'].includes(options.action)) {
      if (localState?.issue) registeredTask(directory, localState);
      else if (!localDirectory) readTask(storage, options.issue);
      const [value] = options.args;
      if (options.action === 'note') return report({ notes: taskNotes(directory, value) });
      if (value !== undefined) updateState(directory, { reference: value });
      return report({ reference: value ?? taskState(directory).reference ?? 'include' });
    }
    if (!['steps', 'status', 'issue.compare'].includes(options.action)) fail('delivery_context_required');
    const file = join(directory, 'flow.toml');
    let flow, mode, sha256;
    try {
      ({ flow, mode, sha256 } = readTaskFlow(file, localState?.local_workspace));
      if (!same(flow.target.repository, repository)) throw new Error('repository_root_mismatch');
    } catch (error) {
      if (options.action === 'issue.compare') throw error;
      if (!['task_flow_invalid', 'task_flow_unreadable', 'repository_root_mismatch'].includes(error.message)) throw error;
      return report(configureFlow(directory, repository, error));
    }
    if (options.action === 'issue.compare') {
      if (mode.startsWith('local-issue.')) fail('delivery_not_applicable');
      return report(await compareIssue(directory, flow));
    }
    if (dedicated) {
      if (!record || record.preparation || !localState.local_workspace.id) fail('worktree_preparation_pending');
      if (record.cleanup) fail('task_cleanup_pending');
      const checkout = (await rows()).find(row => same(row.path, record.path));
      const reason = await inspect(checkout);
      if (reason && reason !== 'worktree_dirty')
        throw Object.assign(new Error(reason), { details: { path: record.path } });
      requireWorkingBranch(record, checkout);
    } else if (localState?.local_workspace) {
      const checkout = (await rows()).find(row => same(row.path, repository));
      if (checkout?.branch !== localState.local_workspace.branch)
        throw Object.assign(new Error('delivery_target_branch_mismatch'), { details: {
          expected_branch: localState.local_workspace.branch, actual_branch: checkout?.branch ?? null,
        } });
    }
    if (options.action === 'steps') {
      const local = mode.startsWith('local-issue.');
      const checked = local ? {} : localIssueState(directory, flow);
      return report({ ...(record && { path: record.path, branch: record.branch, delivery: record.delivery }),
        ...taskSteps(directory, flow, checked, { storage, mode, showDelivery: local, showCleanup: local,
          publication: await publicationPreview(directory, { flow, sha256 }, git) }) });
    }
    if (dedicated) return report({ directory, flow, path: record?.path, branch: dedicated, target_branch: localState.local_workspace.branch, delivery: record?.delivery });
    return report({ directory, flow, ...(localState?.local_workspace && { workspace: repository, target_branch: localState.local_workspace.branch }) });
  }
  if (options.action === 'list') {
    const seen = new Set(), stateWarnings = [];
    const archiving = new Set(pendingPublicationIds(storage));
    const ids = activeTaskIds(storage);
    // An editor may recreate the old path while the task is isolated.
    const listed = archiving.size ? [...new Set([...ids, ...archiving])].sort((a, b) => Number(a) - Number(b)) : ids;
    const tasks = listed.flatMap(id => {
      const directory = archiving.has(id) ? publicationStage(storage, id) : join(storage.path, 'tasks', id);
      let state;
      try {
        state = taskState(directory);
        if (!state || typeof state !== 'object' || Array.isArray(state)) fail('data_record_invalid');
      } catch (error) {
        if (!['data_record_invalid', 'reparse_path'].includes(error.message) && !error.code) throw error;
        const invalid = { task: id, state: 'invalid_state', details: {
          code: error.code ?? error.message, path: join(directory, 'state.json'),
        } };
        if (!options.filter) return [invalid];
        stateWarnings.push(invalid);
        return [];
      }
      const { issue, pr } = state;
      const url = issueKey(state);
      if (url && seen.has(url)) fail('task_invalid');
      if (url) seen.add(url);
      const linked = issue ?? state.issue_sync?.number;
      if (options.filter && (options.filter === 'issue' ? linked : pr) !== options.number) return [];
      const identity = { task: id, ...(linked ? { issue: linked } : {}), ...(pr ? { pr } : {}) };
      if (archiving.has(id)) {
        const conflict = taskArchiveConflict(storage, id);
        return [{ ...identity, issue_url: url, delivery_mode: 'github-issue.publish', state: 'cleanup_pending',
          ...(conflict ? { details: conflict } : { next: 'gidd ' + id + '.cleanup' }) }];
      }
      const path = join(directory, 'flow.toml');
      let record;
      try {
        if (issue) record = registeredTask(directory, state);
        else readTaskFlow(path, state.local_workspace);
      } catch (error) {
        if (error.message === 'task_invalid' && error.details?.problem !== 'flow_hash_mismatch')
          return [{ ...identity, state: 'invalid_state', details: { code: error.message, path: join(directory, 'state.json') } }];
        if (!issue && error.details?.problem === 'empty') return [{ ...identity, state: 'local' }];
        if (!['task_flow_invalid', 'task_flow_unreadable', 'reparse_path'].includes(error.message) &&
            error.details?.problem !== 'flow_hash_mismatch') throw error;
        return [{ ...identity, state: 'invalid_flow', details: { code: error.message, ...error.details, path } }];
      }
      if (!issue) {
        const workspace = state.local_workspace;
        if (!workspace) return [{ ...identity, state: 'local' }];
        const mode = 'local-issue.' + (workspace.work_branch ? 'merge' : 'commit') + (workspace.push ? '-push' : '');
        return [{ ...identity, state: workspace.work_branch && !workspace.id ? 'preparing' : 'assigned',
          delivery_mode: mode, target_branch: workspace.branch, work_branch: workspace.work_branch }];
      }
      return [{ task: id, issue, issue_url: url, ...(pr ? { pr } : {}), delivery_mode: record.delivery.mode, target_branch: record.target_branch,
        ...(state.cleanup_pending ? { state: 'cleanup_pending', next: 'gidd ' + id + '.cleanup' } : {}) }];
    });
    if (!options.filter) for (const id of pendingRemovals(storage))
      tasks.push({ task: id, state: 'cleanup_pending', next: 'gidd ' + id + '.cleanup' });
    const replacements = options.filter ? [] : pendingReplacements(storage);
    const discards = options.filter ? [] : interruptedDiscards(storage);
    return report({ tasks, ...(stateWarnings.length ? { state_warnings: stateWarnings } : {}), ...(replacements.length ? { pending_replacements: replacements } : {}),
      ...(discards.length ? { interrupted_discards: discards } : {}) });
  }
  if (options.action === 'flow-helper') return report(flowHelper());
  if (options.action === 'flow-recent') return report(recentFlows(storage, options.template));
  if (['steps', 'issue.compare'].includes(options.action)) {
    const directory = localDirectory || taskDirectory(storage, options.issue);
    const task = registeredTask(directory, localState ?? taskState(directory));
    if (task.issue !== options.issue) fail('task_required');
    if (options.action === 'issue.compare') return report(await compareIssue(directory, task.flow, task));
    const checked = localIssueState(directory, task.flow, task);
    const showDelivery = await showDeliverySteps(task, { repository, storage, rows });
    return report(taskSteps(directory, task.flow, checked,
      { storage, mode: task.delivery.mode, recordedAccount: task.github_account, prNumber: task.pr,
        publication: await publicationPreview(directory, { flow: task.flow, record: task }, git),
        showDelivery, showCleanup: true }));
  }
  const matchRemote = record => verifyRemoteBinding(git, repository, record);
  const taskReport = task => report({ issue: task.issue, target_branch: task.target_branch, delivery: task.delivery, flow: task.flow, github_account: task.github_account });
  // A numbered workspace retry can read its own binding. A first registration
  // must still resolve Issue ownership across all active tasks.
  const workspaceDirectory = options.action === 'workspace' && storage.registrationId
    ? join(storage.path, 'tasks', storage.registrationId) : undefined;
  const workspaceStateRecord = workspaceDirectory && taskState(workspaceDirectory);
  const boundDirectory = localState?.issue ? localDirectory
    : workspaceStateRecord?.issue === options.issue && workspaceStateRecord ? workspaceDirectory : undefined;
  if (options.action === 'workspace' && !boundDirectory) {
    const registration = await prepareTaskRegistration(repository, options, commandContext);
    task = registration.task;
    ({ issueSync: registrationIssueSync, connection: registrationConnection } =
      await registerExistingIssue(deliveryContext(), registration, options.flowText));
  }
  await ensureData();
  task = boundDirectory ? registeredTask(boundDirectory, localState ?? workspaceStateRecord) : readTask(storage, task ?? options.issue);
  if (task.issue !== options.issue) fail('task_required');
  if (boundDirectory) storage = { ...storage, boundTask: { issue: task.issue, directory: boundDirectory } };
  if (options.flow) checkRequestedFlow(task, options.flow);
  const cleanupDirectory = () => boundDirectory || taskDirectory(storage, task);
  const replacement = options.action === 'cleanup' &&
    pendingReplacements(storage).find(row => row.replaces === basename(cleanupDirectory()));
  const cleanupCheck = source => cleanupIssueConfirmation(cleanupDirectory(), task, options.confirm, { archive: true, replacement }, source);
  function retireTask(archive = true) {
    if (replacement) authorizeReplacement(storage, replacement.replaces);
    const result = removeTask(storage, task, { archive, cleanupCheck }) ?? {};
    if (result.status || !replacement) return result;
    const promoted = recoverReplacements(storage).find(row => row.task === replacement.task);
    if (!promoted) fail('replacement_promotion_pending');
    return { ...result, replacement: promoted, next: 'gidd ' + promoted.task + '.steps' };
  }
  if (task.delivery.mode === 'github-issue.publish') {
    if (!['status', 'cleanup'].includes(options.action)) fail('delivery_not_applicable');
    const directory = cleanupDirectory();
    const complete = task.registration?.complete && taskState(directory).issue_sync?.sha256 &&
      creationForTask(directory)?.phase !== 'created';
    if (options.action === 'status') return { ...taskReport(task),
      next: 'gidd ' + basename(directory) + (complete ? '.cleanup' : '.issue.push') };
    if (!complete) fail('issue_publication_incomplete');
    const confirmation = cleanupCheck();
    if (confirmation) return report(confirmation);
    const result = retireTask();
    if (result.status) return report(result);
    return { schema, task: basename(directory), status: 'ready', registration_removed: true, ...result };
  }
  const contribution = task.delivery.mode === 'github-issue.pr-create';
  // This flow ends at review. Keep the worktree and remote branch for revisions.
  if (contribution && !['workspace', 'status', 'push', 'pr-create'].includes(options.action) &&
      !(options.action === 'cleanup' && (!task.workspace || task.preparation))) fail('delivery_not_applicable');
  if (options.action === 'workspace' && task.registration?.complete === false)
    task = await resumeIssueRegistration(deliveryContext(), task);
  if (options.action === 'workspace' || options.action === 'cleanup')
    reconcileIssueCreation(storage, task, boundDirectory);
  const dedicatedTasks = () => readRecords(registryLocation(storage), storage.path).filter(record =>
    sameIssue(record, task) && (!record.ready_head || record.id === task.workspace));
  const pending = dedicatedTasks().filter(record => record.preparation);
  if (pending.length > 1) fail('issue_ambiguous');
  if (pending.length) requireTaskWorktree(task, pending[0]);
  const finishPreparation = async () => {
    const preparation = task.preparation;
    if (preparation?.reference) {
      await checkReference(preparation.reference);
      const result = await invoke(bindings.git.path, ['-C', repository, 'rev-parse', '--verify', preparation.reference], { env, signal });
      if (result.ok) {
        if (result.text !== preparation.start_commit) fail('delivery_target_changed');
        await git(repository, ['update-ref', '--no-deref', '-d', preparation.reference, preparation.start_commit]);
      } else if (result.reason !== 'command_failed') fail(result.reason);
    }
    // Cleanup can release the temporary ref without completing issue_pull preparation.
    // Keep the on-disk marker until retirement, so a failed cleanup still requires a recheck.
    const retiringPull = options.action === 'cleanup' && task.workspace && usesIssuePull(task.flow);
    delete task.preparation;
    if (!retiringPull) saveTask(storage, task);
    if (options.action === 'workspace') completeIssueCreation(storage, task);
  };
  if (options.action === 'cleanup' && (pending.length || task.preparation && !task.workspace)) {
    if (pending.length && task.workspace) {
      if (task.workspace !== pending[0].id) fail('task_workspace_changed');
      delete task.workspace;
      saveTask(storage, task);
    }
    const aborted = pending.length ? await worktree({ action: 'abort', path: pending[0].path }) : {};
    await finishPreparation();
    return { ...taskReport(task), ...aborted, preparation_aborted: true, registration_removed: false,
      next: prepareCommand };
  }
  if (pending.length && options.action === 'workspace') {
    await matchRemote(task);
    if (usesIssuePull(task.flow)) await workspaceIssueConnection(deliveryContext(), task);
    const record = pending[0];
    if (contribution ? task.preparation?.start_commit !== record.start_commit
      : await refHead(task.target_branch) !== record.start_commit) fail('delivery_target_changed');
    const created = await worktree({ action: 'acquire', issue: task.issue, branch: record.branch,
      base: record.target_branch, delivery: task.delivery, expected_start: record.start_commit, defer_commit: true });
    task.workspace = created.id;
    saveTask(storage, task);
    const committed = await worktree({ action: 'commit', path: created.path, issue: task.issue, delivery: task.delivery });
    await finishPreparation();
    return { ...committed, ...report({ delivery: task.delivery, flow: task.flow, github_account: task.github_account }) };
  }
  if (options.action === 'cleanup' && task.preparation && task.workspace && !pending.length) {
    if (contribution) fail('delivery_not_applicable');
    await finishPreparation();
  }
  if (pending.length || task.preparation && options.action !== 'workspace') {
    if (options.action !== 'status') fail('worktree_preparation_pending');
    await matchRemote(task);
    return { ...taskReport(task), state: 'needs_check', reason: 'worktree_preparation_pending',
      next: prepareCommand };
  }
  // An Issue can be registered without ever allocating a workspace. Retire
  // that local plan even when the caller changed the remote in the meantime.
  if (options.action === 'cleanup' && !task.workspace && !dedicatedTasks().length) {
    // A handoff archives the original task even if its workspace was never prepared.
    const archive = Boolean(replacement);
    const confirmation = cleanupIssueConfirmation(cleanupDirectory(), task, options.confirm, { archive, replacement });
    if (confirmation) return report(confirmation);
    checkCleanupFiles(cleanupDirectory());
    completeIssueCreation(storage, task, true);
    return { ...taskReport(task), registration_removed: true, ...retireTask(archive) };
  }
  async function context() {
    const dedicated = dedicatedTasks();
    const direct = task.workspace === 'target' ? task : null;
    if (dedicated.length + (direct ? 1 : 0) > 1) fail('issue_ambiguous');
    if (dedicated.length) requireTaskWorktree(task, dedicated[0]);
    if (direct) {
      const row = (await rows()).find(row => same(row.path, repository));
      const record = { ...direct, path: repository, branch: null };
      requireWorkingBranch(record, row);
      const reason = await inspect(row);
      return { ...record, state: workspaceState({ reason }), git: row, ...(reason ? { reason } : {}) };
    }
    if (!dedicated.length) fail('delivery_context_required');
    const result = await worktree({ action: 'show', path: dedicated[0].path });
    if (!result.record.delivery || result.record.delivery.mode === 'github-issue.commit-push') fail('delivery_context_required');
    const record = result.record;
    if (!record.branch || !record.target_branch || !oid(record.start_commit)) fail('delivery_context_invalid');
    if (options.action !== 'cleanup' && record.ready_head) fail('workspace_released');
    if (record.cleanup && !['cleanup', 'workspace', 'status'].includes(options.action)) fail('task_cleanup_pending');
    checkTaskBranch(record, result.git);
    return { ...record, pr: task.pr, flow: task.flow, github_account: task.github_account, published_head: task.published_head,
      state: result.worktree.state, git: result.git, reason: result.worktree.reason, details: result.worktree.details };
  }
  // Fetch a single branch into a private temporary ref, never rewrite a local
  // branch or rely on FETCH_HEAD. Delete only the ref value we actually fetched.
  async function withRemoteTarget(connection, branch, action, direction = 'push') {
    await connection.verifyRemote();
    const temporary = 'refs/gidd/delivery/' + randomUUID();
    let head;
    try {
      await connection.git(repository, ['fetch', '--no-prune', '--no-prune-tags', '--refmap=',
        '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance',
        connection.remote[direction].url, 'refs/heads/' + branch + ':' + temporary]);
      head = await git(repository, ['rev-parse', '--verify', temporary + '^{commit}']);
      return await action(head);
    } finally {
      // Fetch can write the ref before a later hook/transport failure. Inspect
      // only our unique ref, then use its exact value when removing it.
      if (!head) {
        const result = await invoke(bindings.git.path, ['-C', repository, 'rev-parse', '--verify', temporary],
          { env, signal, timeoutMs: 60000 });
        if (result.ok && oid(result.text)) head = result.text;
      }
      if (head) {
        await checkReference(temporary);
        await git(repository, ['update-ref', '--no-deref', '-d', temporary, head]);
      }
    }
  }
  async function fetchPreparation(connection, planned) {
    if (!planned.reference) return;
    await checkReference(planned.reference);
    const existing = await invoke(bindings.git.path, ['-C', repository, 'rev-parse', '--verify', planned.reference], { env, signal });
    if (existing.ok) {
      if (existing.text !== planned.start_commit) fail('delivery_target_changed');
      return;
    }
    if (existing.reason !== 'command_failed') fail(existing.reason);
    await connection.verifyRemote();
    await connection.git(repository, ['fetch', '--no-prune', '--no-prune-tags', '--refmap=',
      '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance',
      connection.remote.fetch.url, planned.start_commit + ':' + planned.reference]);
    if (await git(repository, ['rev-parse', '--verify', planned.reference]) !== planned.start_commit) fail('delivery_target_changed');
  }
  async function fastForwardTarget(connection, branch, previous, incoming) {
    if (await refHead(branch) !== previous) fail('delivery_target_changed');
    const checkouts = (await rows()).filter(row => row.branch === branch);
    if (checkouts.length > 1) fail('delivery_target_ambiguous');
    if (checkouts.length) {
      const checkout = checkouts[0];
      await checkCleanTarget({ git, common }, checkout);
      const before = (await rows()).find(row => same(row.path, checkout.path));
      if (before?.branch !== branch || before.head !== previous) fail('delivery_target_changed');
      await connection.git(checkout.path, ['-c', 'submodule.recurse=false', 'merge', '--ff-only', '--no-squash', '--no-edit',
        '--no-autostash', '--no-overwrite-ignore', incoming]);
      const after = (await rows()).find(row => same(row.path, checkout.path));
      if (after?.branch !== branch || after.head !== incoming) fail('delivery_target_changed');
    } else {
      if ((await rows()).some(row => row.branch === branch)) fail('delivery_target_changed');
      await git(repository, ['update-ref', '--no-deref', 'refs/heads/' + branch, incoming, previous]);
    }
    if (await refHead(branch) !== incoming) fail('delivery_target_changed');
  }
    const starting = options.action === 'workspace' && !task.workspace && !dedicatedTasks().length;
    await matchRemote(task);
    if (options.action === 'status' && !task.workspace && !dedicatedTasks().length)
      return { ...taskReport(task), state: 'not_prepared', next: prepareCommand };
    const current = starting ? null : await context();
    // Recheck the Issue when finishing an interrupted allocation.
    // A fully prepared workspace remains available offline.
    if (options.action === 'workspace' && !starting && (!task.workspace || task.preparation)) {
      if (usesIssuePull(task.flow)) await workspaceIssueConnection(deliveryContext(), task);
      task.workspace ??= current.id;
      await finishPreparation();
    }
    if (starting) {
      if (task.workspace || dedicatedTasks().length) fail('issue_registered');
      // Task registration owns the plan. Preparation only adds resources.
      const { delivery, target_branch: base } = task, mode = delivery.mode;
      const branch = mode === 'github-issue.commit-push' ? null : task.flow.git?.work_branch ?? `gidd-issue-${options.issue}`;
      const tasks = readTasks(storage, (id, owner, edited) => {
        const warning = editedBranchWarning(task, id, owner, edited);
        if (warning) flowWarnings.push(warning);
      });
      checkPushBranchOwner(task, tasks, storage);
      if (!contribution) await refHead(base);
      // Reject occupied resources before any preparation-time target update.
      if (delivery.mode === 'github-issue.commit-push') {
        if (!same(await git(cwd, ['rev-parse', '--show-toplevel']), repository)) fail('task_entry_required');
        if (tasks.some(item => item.workspace === 'target')) fail('delivery_context_exists');
      } else {
        await git(repository, ['check-ref-format', 'refs/heads/' + branch]);
      }
      // A first contribution has just checked the Issue, fork network and branch claims under this lock.
      const verified = contribution && registrationConnection;
      const issueConnection = verified || await workspaceIssueConnection(deliveryContext(), task);
      if (!verified) await checkWorkspaceBranches(repository, task, tasks, git, issueConnection, storage);
      const start = await prepareGitHubBase({ ...deliveryContext(), fetchPreparation, finishPreparation, fastForwardTarget },
        task, issueConnection);
      if (delivery.mode === 'github-issue.commit-push') {
        // The entry checkout and target branch persist across tasks. Only the
        // prior delivery record blocks preparation; its validity is not implied.
        task.workspace = 'target';
        task.start_commit = start;
        await finishPreparation();
        const record = { issue: task.issue, delivery, target_branch: base, start_commit: start };
        const reason = await inspect((await rows()).find(row => same(row.path, repository)));
        return report({ ...record, schema, flow: task.flow, github_account: task.github_account, path: repository, branch: null, state: workspaceState({ reason }),
          ...(reason ? { reason } : {}) });
      }
      const created = await worktree({ action: 'acquire', issue: options.issue, branch, base, delivery, expected_start: start, defer_commit: true });
      task.workspace = created.id;
      saveTask(storage, task);
      const committed = await worktree({ action: 'commit', path: created.path, issue: task.issue, delivery: task.delivery });
      await finishPreparation();
      return { ...committed, ...report({ delivery, flow: task.flow, github_account: task.github_account }) };
    }
    const summary = { issue: current.issue, path: current.path, branch: current.branch, target_branch: current.target_branch,
      start_commit: current.start_commit, delivery: current.delivery, state: current.state,
      ...(current.reason ? { reason: current.reason, details: current.details } : {}) };
    // Resume reads the original context; it never claims an agent session.
    // The short invocation lock is unrelated to workspace availability.
    if (['workspace', 'status'].includes(options.action)) {
      if (options.action === 'workspace') completeIssueCreation(storage, task);
      return report({ ...summary, flow: task.flow, github_account: task.github_account, state: current.state, git: current.git,
        ...(current.reason ? { reason: current.reason } : {}) });
    }
    const saveMerge = merge => {
      const record = dedicatedTasks().find(record => record.id === current.id);
      record.local_merge = merge;
      updateRegistry(registryLocation(storage), record.id, record);
      current.local_merge = merge;
    };
    const registerPr = number => {
      if (task.pr === number) return;
      task.pr = number;
      delete task.pending_pr;
      saveTask(storage, task);
    };
    const verifyIssue = (localOnly = false) => checkDeliveryIssue(localOnly ? cleanupDirectory() : taskDirectory(commandContext.storage, task), task,
      { localOnly, execute, signal });
    if (options.action === 'pr-create') {
      if (!isPrDelivery(current.delivery.mode)) fail('delivery_not_applicable');
      checkPushBranchOwner(task, readTasks(storage), storage);
      const head = await refHead(current.branch);
      if (!await ancestor(current.start_commit, head)) fail('delivery_history_changed');
      if (task.published_head !== head) fail('pr_push_required');
      await verifyIssue();
      const connection = await prConnection(repository, execute, signal, current);
      const beforeCreate = contribution ? () => {
        task.pending_pr = true;
        saveTask(storage, task);
      } : undefined;
      const result = await connection.create(current, head, options.ready, taskDirectory(storage, task),
        { pending: task.pending_pr, beforeCreate });
      registerPr(result.pr);
      return report({ ...summary, ...result });
    }
    if (options.action === 'merge') {
      const method = task.flow.git?.merge_method ?? 'merge';
      const { message } = options;
      if (method === 'rebase' && message) fail('invalid_arguments');
      const { merge } = deliveryOperations(task.flow);
      if (!merge || (merge === 'local' && method === 'rebase')) fail('delivery_not_applicable');
      await verifyIssue(merge === 'local');
      if (current.reason) fail(current.reason);
      const source = await refHead(current.branch);
      if (!await ancestor(current.start_commit, source)) fail('delivery_history_changed');
      const result = merge === 'pr'
        ? await mergePr(deliveryContext(), task, current, source, { method, message })
        : await mergeLocal(deliveryContext(), current, source, { method, message, saveMerge });
      if (merge === 'pr') registerPr(result.pr);
      return report({ ...summary, state: 'assigned', ...result });
    }
    if (options.action === 'push') {
      const { push } = deliveryOperations(task.flow);
      if (!push) fail('delivery_not_applicable');
      if (options.confirm && push !== 'pr-source') fail('delivery_push_confirmation_invalid');
      checkPushBranchOwner(task, readTasks(storage), storage);
      await verifyIssue();
      const head = await refHead(push === 'pr-source' ? current.branch : current.target_branch);
      if (!await ancestor(current.start_commit, head)) fail('delivery_history_changed');
      const plan = { flow: task.flow, record: current };
      let result;
      if (push === 'pr-source') result = await pushPrSource(deliveryContext(), task, current, head, options.confirm);
      else if (push === 'merged-target') result = await pushMergedTarget(deliveryContext(), plan, head, await refHead(current.branch), saveMerge);
      else result = await pushTarget(deliveryContext(), plan, head);
      return report({ ...summary, ...result });
    }
    if (options.action === 'target-sync') {
      if (current.delivery.mode !== 'github-issue.pr-merge') fail('delivery_not_applicable');
      const source = await refHead(current.branch);
      if (!await ancestor(current.start_commit, source)) fail('delivery_history_changed');
      const connection = await prConnection(repository, execute, signal, { ...current, github_account: task.github_account });
      const proof = await connection.proof(current, source);
      return await withRemoteTarget(connection, current.target_branch, async incoming => {
        if (!await ancestor(proof.merge, incoming)) fail('delivery_remote_not_delivered');
        const previous = await refHead(current.target_branch);
        if (await ancestor(incoming, previous)) return report({ ...summary, target_head: previous, updated: false, pr: proof.number });
        if (!await ancestor(previous, incoming)) fail('delivery_target_not_fast_forward');
        if (localWorkspaceOwner(storage, { branch: current.target_branch })) fail('delivery_context_exists');
        await fastForwardTarget(connection, current.target_branch, previous, incoming);
        return report({ ...summary, target_head: incoming, updated: true, pr: proof.number });
      });
    }
    if (options.action === 'close-issue') {
      await verifyIssue();
      try {
        // Direct commit keeps the caller's files; normal edits do not block
        // verification and closure of already published commits.
        if (current.reason && !(current.delivery.mode === 'github-issue.commit-push' && current.reason === 'worktree_dirty')) fail(current.reason);
        const target = await refHead(current.target_branch);
        const source = current.branch ? await refHead(current.branch) : null;
        if (!await ancestor(current.start_commit, source ?? target) || !await ancestor(current.start_commit, target))
          fail('delivery_history_changed');
        const connection = current.delivery.mode === 'github-issue.pr-merge'
          ? await prConnection(repository, execute, signal, { ...current, github_account: task.github_account })
          : await repositoryConnection(repository, { execute, signal, github: true, record: current });
        const proof = current.delivery.mode === 'github-issue.pr-merge' ? await connection.proof(current, source) : null;
        if (source && !proof) {
          const commit = await localDeliveryCommit(current, source, target, args => git(repository, args));
          if (current.local_merge && !current.local_merge.commit) saveMerge({ head: source, commit });
        }
        await withRemoteTarget(connection, proof ? current.target_branch : task.flow.git?.push_branch ?? current.target_branch, async incoming => {
          if (!proof) {
            if (!await ancestor(target, incoming)) fail('delivery_target_not_pushed');
          } else {
            if (!await ancestor(proof.merge, incoming)) fail('delivery_remote_not_delivered');
            if (!await ancestor(proof.merge, target) || !await ancestor(incoming, target)) fail('delivery_target_not_synced');
          }
        });
        const beforeWrite = async () => {
          await matchRemote(current);
          await context();
          if (await refHead(current.target_branch) !== target || (source && await refHead(current.branch) !== source))
            fail('delivery_target_changed');
          await verifyIssue();
        };
        const result = await closeIssue(connection, current.issue, { pr: proof, reason: options.closeReason, beforeWrite });
        return report({ ...summary, ...result });
      } catch (error) {
        const { reason: diagnosticReason, ...retryContext } = summary;
        error.workspace = { ...retryContext, ...error.workspace, ...error.issueClosure,
          retry: closeIssueRetry(localId ?? basename(taskDirectory(storage, current)), options.closeReason) };
        throw error;
      }
    }
    if (options.action === 'cleanup') {
      const confirmation = cleanupCheck();
      if (confirmation && current.delivery.mode !== 'github-issue.commit-push') return report(confirmation);
      if (current.delivery.mode === 'github-issue.pr-merge') checkPushBranchOwner(task, readTasks(storage), storage);
      if (current.delivery.mode !== 'github-issue.pr-merge') {
        const connection = await repositoryConnection(repository, { execute, signal, record: current });
        await withRemoteTarget(connection, task.flow.git?.push_branch ?? current.target_branch, async incoming => {
          const delivered = await refHead(current.target_branch);
          if (!await ancestor(delivered, incoming)) fail('delivery_target_not_pushed');
        });
      }
      if (current.delivery.mode === 'github-issue.commit-push') {
        const checkout = (await rows()).find(row => same(row.path, repository));
        requireWorkingBranch(current, checkout);
        const reason = await inspect(checkout);
        if (reason && reason !== 'worktree_dirty') fail(reason);
        if (reason) {
          const issue = cleanupIssueConfirmation(cleanupDirectory(), task, undefined, { archive: true, replacement });
          if (issue && issue.status !== 'confirmation_required') return report(issue);
          const { files, entries } = await dirtyCheckoutVersion(repository, git);
          const id = basename(cleanupDirectory());
          const token = createHash('sha256').update(JSON.stringify([repository, id, task.registration?.id, checkout.head, entries, issue?.next])).digest('hex');
          if (options.confirm !== token) return report({ ...issue, status: 'confirmation_required', files,
            hint: (issue ? issue.hint + ' ' : '') + (resolveLanguage() === 'en'
              ? 'The main worktree has uncommitted changes. Check whether these files belong to this task. To finish the task, run next. GIDD keeps your files and staged changes.'
              : '主工作区有未提交修改。请核对这些文件是否仍属本任务；确认结束任务后执行 next，文件及暂存内容会保留。'),
            next: 'gidd ' + id + '.cleanup --confirm ' + token });
        } else {
          const latest = cleanupCheck();
          if (latest) return report(latest);
        }
        checkCleanupFiles(cleanupDirectory());
        completeIssueCreation(storage, task, true);
        const handoff = retireTask();
        const { reason: previousReason, ...released } = summary;
        return report({ ...released, ...handoff, context_removed: true, state: workspaceState({ released: true, reason }),
          ...(reason ? { reason } : {}) });
      }
      checkCleanupFiles(cleanupDirectory());
      const result = await worktree({ action: 'cleanup', taskId: basename(cleanupDirectory()), path: current.path, flow: task.flow, github_account: task.github_account,
        published_head: task.published_head, pr: task.pr });
      let handoff;
      if (result.status === 'ready') {
        const latest = cleanupCheck();
        if (latest) return report(latest);
        completeIssueCreation(storage, task, true); handoff = retireTask();
      }
      const { reason: previousReason, ...released } = summary;
      return { ...released, ...result, ...handoff, schema };
    }
    fail('invalid_arguments');
  } catch (error) {
    if (options.action === 'workspace' && task?.issue) error.workspace = {
      issue: task.issue, target_repository: repository, target_branch: task.target_branch,
      delivery: task.delivery, flow: task.flow, github_account: task.github_account,
      retry: prepareCommand, ...error.workspace,
    };
    throw error;
  } finally { if (!suppliedContext) lease?.release(); }
}
