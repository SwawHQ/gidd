import { executeWorktreeOperation } from './worktree/index.mjs';
import { mergeLocal, mergePr } from './merge.mjs';
import { pushMergedTarget, pushPrSource, pushTarget } from './push.mjs';
import { deliveryOperations, stepsWithCommands } from '../shared/contract/steps.mjs';
import { checkCleanTarget, checkTargetOwner } from '../shared/workspace/target.mjs';
import { resolveLanguage } from '../shared/language.mjs';
import { deliverLocalPush } from '../shared/local-push.mjs';
import { cleanupLocalTask } from '../shared/local-task-cleanup.mjs';
import { issueDocument, newLocalTask, taskNotes } from '../shared/local-tasks.mjs';
import { activeTaskIds, localWorkspaceOwner, taskState, updateState } from '../shared/task-directory.mjs';
import { pendingReplacements, authorizeReplacement, recoverReplacements, discardReplacement, interruptedDiscards } from '../shared/task-replacements.mjs';
import { readTaskContract } from '../shared/task-contract.mjs';
import { existsSync, unlinkSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { repositoryConnection } from '../shared/repository-remote.mjs';
import { plainPath } from '../shared/storage.mjs';
import { localMergeRecord, readRecords } from '../shared/workspace/records.mjs';
import { prConnection } from '../shared/pull-requests.mjs';
import { closeIssue, readIssue } from '../shared/issues.mjs';
import { requireWorkingBranch } from '../shared/workspace-branch.mjs';
import { dirtyCheckoutVersion, inspectWorkspace, workspaceState } from '../shared/workspace-state.mjs';
import { registryLocation, updateRegistry, samePath as same } from '../shared/managed-storage.mjs';
import { localDeliveryCommit } from '../shared/local-delivery.mjs';
import { verifyRemoteBinding, sameRemoteBinding } from '../shared/remote-binding.mjs';
import { readTask, readTasks, registeredTask, pendingRemovals, finishRemoval, saveTask, removeTask, taskDirectory, taskReferences, prepareTaskStorage, saveIssue, issuePath } from '../shared/task-records.mjs';
import { repositoryCommandContext } from '../shared/repository-command.mjs';
import { prepareTaskRegistration, completeTaskRegistration, checkPushBranchOwner, checkWorkspaceBranches, checkRequestedContract, sameRegistration, editedBranchWarning } from '../shared/task-registration.mjs';
import { createPendingPath, readCreatePending, saveCreatePending } from '../shared/create-pending.mjs';
import { parseList } from '../shared/git-worktrees.mjs';
import { checkTaskIssue, compareIssueCopy, checkDeliveryIssue, cleanupIssueConfirmation } from '../shared/issue-sync.mjs';

const schema = 'gidd.task-command/v1';
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const branchName = value => typeof value === 'string' && !!value && !/^[-/.]|[\x00-\x20\x7f\\:]/.test(value) && !value.startsWith('refs/');
const fail = reason => { throw new Error(reason); };

function issueFormat(directory, english) {
  const path = join(directory, 'issue.md');
  try {
    const { title, template } = issueDocument(directory);
    const format = { path, valid: true, title };
    if (template)
      format.hint = english ? 'This is the initial template. Fill in the task title, requirements and acceptance criteria, then ask the user to confirm.' : '当前仍是初始模板。请填写任务标题、需求和验收清单，再请用户确认。';
    return format;
  } catch (error) {
    if (!['draft_issue_invalid', 'issue_document_unreadable', 'reparse_path'].includes(error.message)) throw error;
    const hint = error.message === 'draft_issue_invalid'
      ? english ? 'Use a level-one heading for the task title and add a body below it.' : '请用一级标题填写任务名称，并在标题下填写正文。'
      : english ? 'Check that the path points to a readable issue.md file.' : '请确认该路径下有可读取的普通 issue.md 文件。';
    return { path, valid: false, code: error.message, hint };
  }
}

function contractGuidance(error, repository, next, english) {
  const field = error.details?.field;
  const problem = error.details?.problem;
  if (english) {
    let instruction;
    if (problem === 'empty' || problem === 'missing')
      instruction = 'Run gidd task.new.helper to choose a reference contract. Fill in contract.toml with the target repository and target branch. Check the steps for the delivery mode and agree with the user on each authorization (ask or auto).';
    else if (problem === 'toml') instruction = 'Check the UTF-8 encoding and TOML syntax of contract.toml.';
    else if (problem === 'unreadable') instruction = 'Check that contract_path points to a readable regular file of at most 1 MiB.';
    else if (error.message === 'repository_root_mismatch' || field?.endsWith('target.repository')) instruction = 'Set target.repository to ' + repository + '.';
    else if (field?.endsWith('.error_authorization')) instruction = 'Check the template for this step. Set error_authorization to ask or auto if required.';
    else if (field?.endsWith('.authorization')) instruction = 'Set authorization to ask for confirmation or auto for work within the agreed scope.';
    else if (field === 'steps' || field?.endsWith('.action')) instruction = 'Check the step count, action names and order against the template.';
    else instruction = 'Check ' + (field ?? 'contract.toml') + ' against the template.';
    return instruction + ' Save the contract and run ' + next + '.';
  }
  if (problem === 'empty' || problem === 'missing')
    return '运行 gidd task.new.helper，按其提示选择与本次需求相近的合同。填写本任务的 contract.toml：设置目标仓库和任务目标分支，按交付模式核对步骤，与用户确定各步授权（ask 或 auto）。保存后运行 ' + next + '。';
  if (problem === 'toml') return '请检查 contract.toml 的 UTF-8 编码和 TOML 语法，修正后运行 ' + next + '。';
  if (problem === 'unreadable') return '请确认 contract_path 指向可读取的普通文件，大小不超过 1 MiB，再运行 ' + next + '。';
  if (error.message === 'repository_root_mismatch' || field?.endsWith('target.repository'))
    return '请将 target.repository 设为本任务的仓库路径 ' + repository + '，保存后运行 ' + next + '。';
  if (field?.endsWith('.error_authorization'))
    return '请对照所选模板检查此步骤是否需要错误处理授权；需要时填写 ask 或 auto，保存后运行 ' + next + '。';
  if (field?.endsWith('.authorization'))
    return '请填写该步骤的授权。ask 要求执行前询问用户，auto 允许在约定范围内执行。保存后运行 ' + next + '。';
  if (field === 'steps' || field?.endsWith('.action'))
    return '请对照所选交付模式的模板核对步骤数量、动作名称和顺序，保存后运行 ' + next + '。';
  return '请对照模板补全或修正字段 ' + field + '，保存后运行 ' + next + '。';
}

export async function executeTaskOperation(repository, options, { execute, signal, cwd = process.cwd(), context: suppliedContext } = {}) {
  const prepareCommand = 'gidd ' + (options.taskId ?? suppliedContext?.storage.registrationId) + '.workspace.prepare';
  let lease, task;
  try {
  const commandContext = suppliedContext ?? await repositoryCommandContext(repository, { execute, signal, cwd, required: !['workspace', 'list', 'new-helper', 'new'].includes(options.action) });
  const { bindings, invoke, env, git, ensureData } = commandContext;
  let storage = commandContext.storage;
  lease = commandContext.lease;
  const rows = async () => parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
  // Supplied contexts can span GitHub requests; refresh their repository path.
  const common = suppliedContext ? await git(repository, ['rev-parse', '--path-format=absolute', '--git-common-dir']) : storage.common;
  const localId = options.taskId;
  const recovered = storage.initialized && ['list', 'new', 'cleanup', 'discard'].includes(options.action) ? recoverReplacements(storage) : [];
  if (options.action === 'discard') return { schema, ...discardReplacement(storage, localId, options.confirm) };
  const resumed = options.action === 'cleanup' && recovered.find(row => row.replaces === localId);
  if (resumed) return { schema, status: 'ready', task: localId, replacement: resumed, next: 'gidd ' + resumed.task + '.steps' };
  if (options.action === 'cleanup' && localId && existsSync(join(storage.path, 'tasks', localId + '-local-removing')))
    return { schema, ...cleanupLocalTask(storage, localId, options.confirm) };
  if (options.action === 'cleanup' && localId && pendingRemovals(storage).includes(localId)) {
    finishRemoval(storage, localId);
    return { schema, task: localId, status: 'ready', registration_removed: true };
  }
  if (localId && !existsSync(join(storage.path, 'tasks', localId))) {
    const pending = pendingReplacements(storage).find(row => row.task === localId);
    if (pending) throw Object.assign(new Error('replacement_pending'), { details: pending });
  }
  async function issueCheck(directory, contract, record) {
    const saved = taskState(directory).issue_sync;
    const number = contract.github?.issue?.number ?? record?.issue;
    if (options.action === 'steps' && !number && !saved) return {};
    if (options.action === 'steps' && saved?.sha256 && saved.number === number)
      return { issue_sync: { status: 'cached', number, url: saved.url } };
    try {
      const issue_sync = await checkTaskIssue(directory, contract, { record, git, execute, signal, transfer: options.transfer, confirm: options.confirm,
        sync: options.action === 'steps' || options.sync });
      return options.transfer && issue_sync.status === 'confirmation_required'
        ? { status: issue_sync.status, issue_sync } : { issue_sync };
    } catch (error) {
      if (options.action !== 'steps' || error.message === 'issue_binding_mismatch') throw error;
      return { issue_sync: { status: 'unverified', number, code: error.message,
        hint: '请检查远端 Issue 和仓库账号后，重新运行此任务的 issue.check --sync。' } };
    }
  }
  const english = options.action === 'steps' && resolveLanguage() === 'en';
  const noteCommand = 'gidd ' + (localId ?? options.issue) + '.note';
  const noteHint = english ? 'Use ' + noteCommand + ' "<text>" to add a note or ' + noteCommand + ' to read notes.' : '可用 gidd ' + (localId ?? options.issue) + '.note "<text>" 追加笔记，用 gidd ' + (localId ?? options.issue) + '.note 查看。';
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
  const contractWarnings = [];
  let registrationIssueSync;
  const report = fields => ({ ...(localId ? { task: localId } : {}), schema, status: 'ready', target_repository: repository, issue: options.issue,
    ...(registrationIssueSync && { issue_sync: registrationIssueSync }),
    ...(contractWarnings.length ? { contract_warnings: contractWarnings } : {}),
    ...(options.action === 'status' && task?.pr ? { pr: task.pr } : {}), ...(noteCount ? { notes: { count: noteCount, hint: '运行 gidd ' + localId + '.note 查看笔记内容。' } } : {}), ...fields });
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
      const { contract, mode } = readTaskContract(join(directory, 'contract.toml'), localState.local_workspace);
      const workspace = localState.local_workspace;
      if (mode !== (workspace.push ? 'local-issue.merge-push' : 'local-issue.merge') ||
          !same(contract.target.repository, repository)) fail('task_invalid');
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
        const operation = deliveryOperations(contract);
        if (pushing) {
          if (operation.push !== 'merged-target') fail('delivery_not_applicable');
          checkTargetOwner(storage, record);
          const target = await refHead(record.target_branch);
          return report(await pushMergedTarget(deliveryContext(), { contract, workspace, record }, target, source, saveMerge));
        }
        if (operation.merge !== 'local') fail('delivery_not_applicable');
        const result = await mergeLocal(deliveryContext(), record, source, {
          method: contract.git?.merge_method ?? 'merge', message: options.message, saveMerge,
        });
        return report({ ...result, path: record.path, branch: record.branch, target_branch: record.target_branch, delivery: record.delivery });
      }
      if (record && !record.preparation && !record.ready_head) {
        const target = await refHead(record.target_branch);
        const delivered = await localDeliveryCommit(record, row.head, target, args => git(repository, args));
        if (workspace.push) {
          // Verify this merge, even if another task has since advanced the target.
          await deliverLocalPush(repository, contract, commandContext, workspace, delivered, false, localId);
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
        const { contract, mode } = readTaskContract(join(directory, 'contract.toml'), localState.local_workspace);
        if (mode === 'local-issue.commit-push') {
          const workspace = localState.local_workspace;
          if (push) {
            if (deliveryOperations(contract).push !== 'target') fail('delivery_not_applicable');
            return report(await pushTarget(deliveryContext(), { contract, workspace }, row.head));
          }
          await deliverLocalPush(repository, contract, commandContext, workspace, row.head, false, localId);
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
    if (!['steps', 'status', 'issue.check'].includes(options.action)) fail('delivery_context_required');
    const file = join(directory, 'contract.toml');
    let contract, mode;
    try {
      ({ contract, mode } = readTaskContract(file, localState?.local_workspace));
      if (!same(contract.target.repository, repository)) throw new Error('repository_root_mismatch');
    } catch (error) {
      if (options.action === 'issue.check') throw error;
      if (!['task_contract_invalid', 'task_contract_unreadable', 'repository_root_mismatch'].includes(error.message)) throw error;
      return report({ directory, contract_path: file, phase: 'configure_contract',
        ...(options.action === 'steps' ? { issue_format: issueFormat(directory, english) } : {}),
        hint: contractGuidance(error, repository, 'gidd ' + localId + '.steps', english) + ' ' + noteHint,
        helper: 'gidd task.new.helper', next: 'gidd ' + localId + '.steps',
        ...(error.details?.field ? { field: error.details.field } : {}) });
    }
    if (options.action === 'issue.check') {
      if (mode.startsWith('local-issue.')) fail('delivery_not_applicable');
      return report(await issueCheck(directory, contract));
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
      return report({ task: options.taskId, ...(record && { path: record.path, branch: record.branch, delivery: record.delivery }),
        ...(local ? {} : await issueCheck(directory, contract)), issue_format: issueFormat(directory, english),
        hint: noteHint, steps_prompt: contract.steps_prompt,
        steps: stepsWithCommands(contract, localId, { showDelivery: local, showCleanup: local }) });
    }
    if (dedicated) return report({ directory, contract, path: record?.path, branch: dedicated, target_branch: localState.local_workspace.branch, delivery: record?.delivery });
    return report({ directory, contract, ...(localState?.local_workspace && { workspace: repository, target_branch: localState.local_workspace.branch }) });
  }
  if (options.action === 'list') {
    const seen = new Set(), stateWarnings = [];
    const tasks = activeTaskIds(storage).flatMap(id => {
      const directory = join(storage.path, 'tasks', id);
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
      if (issue && seen.has(issue)) fail('task_invalid');
      if (issue) seen.add(issue);
      const linked = issue ?? state.issue_sync?.number;
      if (options.filter && (options.filter === 'issue' ? linked : pr) !== options.number) return [];
      const identity = { task: id, ...(linked ? { issue: linked } : {}), ...(pr ? { pr } : {}) };
      const path = join(directory, 'contract.toml');
      let record;
      try {
        if (issue) record = registeredTask(directory, state);
        else readTaskContract(path, state.local_workspace);
      } catch (error) {
        if (error.message === 'task_invalid' && error.details?.problem !== 'contract_hash_mismatch')
          return [{ ...identity, state: 'invalid_state', details: { code: error.message, path: join(directory, 'state.json') } }];
        if (!issue && error.details?.problem === 'empty') return [{ ...identity, state: 'local' }];
        if (!['task_contract_invalid', 'task_contract_unreadable', 'reparse_path'].includes(error.message) &&
            error.details?.problem !== 'contract_hash_mismatch') throw error;
        return [{ ...identity, state: 'invalid_contract', details: { code: error.message, ...error.details, path } }];
      }
      if (!issue) {
        const workspace = state.local_workspace;
        if (!workspace) return [{ ...identity, state: 'local' }];
        const mode = 'local-issue.' + (workspace.work_branch ? 'merge' : 'commit') + (workspace.push ? '-push' : '');
        return [{ ...identity, state: workspace.work_branch && !workspace.id ? 'preparing' : 'assigned',
          delivery_mode: mode, target_branch: workspace.branch, work_branch: workspace.work_branch }];
      }
      return [{ task: id, issue, ...(pr ? { pr } : {}), delivery_mode: record.delivery.mode, target_branch: record.target_branch,
        ...(state.cleanup_pending ? { state: 'cleanup_pending', next: 'gidd ' + id + '.cleanup' } : {}) }];
    });
    if (!options.filter) for (const id of pendingRemovals(storage))
      tasks.push({ task: id, state: 'cleanup_pending', next: 'gidd ' + id + '.cleanup' });
    const replacements = options.filter ? [] : pendingReplacements(storage);
    const discards = options.filter ? [] : interruptedDiscards(storage);
    return report({ tasks, ...(stateWarnings.length ? { state_warnings: stateWarnings } : {}), ...(replacements.length ? { pending_replacements: replacements } : {}),
      ...(discards.length ? { interrupted_discards: discards } : {}) });
  }
  if (options.action === 'new-helper') return report(taskReferences(storage));
  if (['steps', 'issue.check'].includes(options.action)) {
    const directory = localDirectory || taskDirectory(storage, options.issue);
    const task = registeredTask(directory, localState ?? taskState(directory));
    if (task.issue !== options.issue) fail('task_required');
    const checked = await issueCheck(directory, task.contract, task);
    if (options.action === 'issue.check') return report(checked);
    const steps = stepsWithCommands(task.contract, localId ?? task.issue,
      { showDelivery: task.workspace && !task.preparation, showCleanup: true });
    return report({ ...checked, issue_format: issueFormat(directory, english), hint: noteHint, steps_prompt: task.contract.steps_prompt, steps });
  }
  const matchRemote = record => verifyRemoteBinding(git, repository, record);
  const taskReport = task => report({ issue: task.issue, target_branch: task.target_branch, delivery: task.delivery, contract: task.contract, github_account: task.github_account });
  // A numbered workspace retry can read its own binding. A first registration
  // must still resolve Issue ownership across all active tasks.
  const workspaceDirectory = options.action === 'workspace' && storage.registrationId
    ? join(storage.path, 'tasks', storage.registrationId) : undefined;
  const workspaceStateRecord = workspaceDirectory && taskState(workspaceDirectory);
  const boundDirectory = localState?.issue ? localDirectory
    : workspaceStateRecord?.issue === options.issue && workspaceStateRecord ? workspaceDirectory : undefined;
  if (options.action === 'workspace' && !boundDirectory && !taskState(taskDirectory(storage, options.issue)).issue) {
    const registration = await prepareTaskRegistration(repository, options, commandContext);
    task = registration.task;
    await matchRemote(task);
    await ensureData();
    prepareTaskStorage(storage);
    try {
      const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
      task.github_account = connection.target.account;
      const checked = taskState(taskDirectory(storage, task.issue)).issue_sync;
      if (checked && checked.url.toLowerCase() !== (connection.target.repository + '/issues/' + task.issue).toLowerCase())
        fail('issue_binding_mismatch');
      const missingCopy = !existsSync(issuePath(storage, task.issue));
      const issue = await readIssue(connection, task.issue, { document: missingCopy || Boolean(storage.registrationId) });
      if (issue.state !== 'open') fail('issue_closed');
      if (task.delivery.mode === 'github-issue.commit-push' && registration.tasks.some(item => item.workspace === 'target'))
        fail('delivery_context_exists');
      await checkWorkspaceBranches(repository, task, registration.tasks, git, connection, storage);
      if (storage.registrationId) registrationIssueSync = compareIssueCopy(taskDirectory(storage, task.issue), issue,
        connection.target.repository + '/issues/' + task.issue, true);
      task = completeTaskRegistration(storage, task, '# ' + issue.title + '\n\n' + issue.body, options.contractText);
    } catch (error) {
      error.workspace = { issue: task.issue, target_repository: repository, target_branch: task.target_branch,
        delivery: task.delivery, contract: task.contract, github_account: task.github_account };
      throw error;
    }
  }
  await ensureData();
  task = boundDirectory ? registeredTask(boundDirectory, localState ?? workspaceStateRecord) : readTask(storage, options.issue);
  if (task.issue !== options.issue) fail('task_required');
  if (boundDirectory) storage = { ...storage, boundTask: { issue: task.issue, directory: boundDirectory } };
  if (options.contract) checkRequestedContract(task, options.contract);
  const cleanupDirectory = () => boundDirectory || taskDirectory(storage, task.issue);
  const replacement = options.action === 'cleanup' &&
    pendingReplacements(storage).find(row => row.replaces === basename(cleanupDirectory()));
  const cleanupCheck = () => cleanupIssueConfirmation(cleanupDirectory(), task, options.confirm, replacement);
  function retireTask(archive) {
    if (replacement) authorizeReplacement(storage, replacement.replaces);
    // A replacement relies on the old directory leaving the active set in
    // one rename, including when its workspace was never prepared.
    removeTask(storage, task.issue, { archive: archive || Boolean(replacement) });
    if (!replacement) return {};
    const promoted = recoverReplacements(storage).find(row => row.task === replacement.task);
    if (!promoted) fail('replacement_promotion_pending');
    return { replacement: promoted, next: 'gidd ' + promoted.task + '.steps' };
  }
  if (options.action === 'workspace' && task.registration?.complete === false) {
    let text;
    if (!existsSync(issuePath(storage, task.issue))) {
      const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
      const issue = await readIssue(connection, task.issue, { document: true });
      if (issue.state !== 'open') fail('issue_closed');
      text = '# ' + issue.title + '\n\n' + issue.body;
    }
    task = completeTaskRegistration(storage, task, text);
  }
  // Reconcile against the persisted Issue registration before allocating or retiring its workspace.
  if (options.action === 'workspace' || options.action === 'cleanup') {
    const journal = readCreatePending(storage);
    if (journal && same(journal.source, join(cleanupDirectory(), 'contract.toml'))) {
      if (journal.phase === 'planned') unlinkSync(createPendingPath(storage));
      if (journal.phase === 'creating') {
        if (!task.registration?.complete || task.contract.github?.issue?.number !== task.issue)
          fail('issue_creation_unconfirmed');
        const recovered = { ...journal.task, issue: task.issue };
        checkRequestedContract(recovered, task.contract);
        if (!sameRegistration(task, { ...recovered, contract: task.contract })) fail('issue_registered');
        saveCreatePending(storage, { ...journal, task: recovered, phase: 'ready' });
      }
    }
  }
  const dedicatedTasks = () => readRecords(registryLocation(storage), storage.path).filter(record =>
    record.issue === task.issue && (!record.ready_head || record.id === task.workspace));
  const pending = dedicatedTasks().filter(record => record.preparation);
  if (pending.length > 1) fail('issue_ambiguous');
  if (pending.length && (pending[0].target_branch !== task.target_branch || pending[0].delivery.mode !== task.delivery.mode ||
      !sameRemoteBinding(pending[0].delivery.remote, task.delivery.remote) || task.workspace && task.workspace !== pending[0].id))
    fail('task_workspace_changed');
  const completeCreation = (retiring = false) => {
    const pending = readCreatePending(storage);
    if (pending?.phase !== 'created' || pending.task.issue !== task.issue) return;
    const planned = pending.task;
    if ((retiring || task.workspace && task.registration?.complete) && !task.preparation &&
        sameRegistration(task, planned)) {
      pending.phase = 'ready'; saveCreatePending(storage, pending);
    }
  };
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
    delete task.preparation;
    saveTask(storage, task);
    if (options.action === 'workspace') completeCreation();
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
    const record = pending[0];
    if (await refHead(task.target_branch) !== record.start_commit) fail('delivery_target_changed');
    const created = await worktree({ action: 'acquire', issue: task.issue, branch: record.branch,
      base: record.target_branch, delivery: task.delivery, expected_start: record.start_commit, defer_commit: true });
    task.workspace = created.id;
    saveTask(storage, task);
    const committed = await worktree({ action: 'commit', path: created.path, issue: task.issue });
    await finishPreparation();
    return { ...committed, ...report({ delivery: task.delivery, contract: task.contract, github_account: task.github_account }) };
  }
  if (options.action === 'cleanup' && task.preparation && task.workspace && !pending.length) await finishPreparation();
  if (pending.length || task.preparation && options.action !== 'workspace') {
    if (options.action !== 'status') fail('worktree_preparation_pending');
    await matchRemote(task);
    return { ...taskReport(task), state: 'needs_check', reason: 'worktree_preparation_pending',
      next: prepareCommand };
  }
  // An Issue can be registered without ever allocating a workspace. Retire
  // that local plan even when the caller changed the remote in the meantime.
  if (options.action === 'cleanup' && !task.workspace && !dedicatedTasks().length) {
    const confirmation = cleanupCheck();
    if (confirmation) return report(confirmation);
    completeCreation(true);
    return { ...taskReport(task), registration_removed: true, ...retireTask(false) };
  }
  async function context() {
    const dedicated = dedicatedTasks();
    const direct = task.workspace === 'target' ? task : null;
    if (dedicated.length + (direct ? 1 : 0) > 1) fail('issue_ambiguous');
    const recorded = direct ?? dedicated[0];
    if (recorded && (recorded.issue !== task.issue || recorded.target_branch !== task.target_branch ||
        recorded.delivery.mode !== task.delivery.mode || !sameRemoteBinding(recorded.delivery.remote, task.delivery.remote) ||
        task.workspace && task.workspace !== (direct ? 'target' : recorded.id)))
      fail('task_workspace_changed');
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
    // Cleanup may have detached HEAD and removed the working branch before an
    // interruption. Only the persisted cleanup commit permits that checkout.
    if (!record.ready_head && !(record.cleanup && result.git?.detached && result.git.head === record.cleanup.head))
      requireWorkingBranch(record, result.git);
    return { ...record, pr: task.pr, contract: task.contract, github_account: task.github_account, published_head: task.published_head,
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
    if (options.action === 'workspace' && !starting && !task.workspace) {
      task.workspace = current.id;
      await finishPreparation();
    }
    if (options.action === 'workspace' && task.workspace && task.preparation) await finishPreparation();
    if (starting) {
      if (task.workspace || dedicatedTasks().length) fail('issue_registered');
      // Task registration owns the plan. Preparation only adds resources.
      const { delivery, target_branch: base } = task, mode = delivery.mode;
      const branch = mode === 'github-issue.commit-push' ? null : task.contract.git?.work_branch ?? `gidd-issue-${options.issue}`;
      const tasks = readTasks(storage, (id, owner, edited) => {
        const warning = editedBranchWarning(task, id, owner, edited);
        if (warning) contractWarnings.push(warning);
      });
      checkPushBranchOwner(task, tasks, storage);
      await refHead(base);
      // Reject occupied resources before any preparation-time target update.
      if (delivery.mode === 'github-issue.commit-push') {
        if (!same(await git(cwd, ['rev-parse', '--show-toplevel']), repository)) fail('task_entry_required');
        if (tasks.some(item => item.workspace === 'target')) fail('delivery_context_exists');
      } else {
        await git(repository, ['check-ref-format', 'refs/heads/' + branch]);
      }
      const issueConnection = await repositoryConnection(repository, { execute, signal, github: true,
        record: task });
      const missingCopy = !existsSync(issuePath(storage, task.issue));
      const issue = await readIssue(issueConnection, options.issue, { document: missingCopy });
      if (issue.state !== 'open') fail('issue_closed');
      if (missingCopy) saveIssue(storage, task.issue, '# ' + issue.title + '\n\n' + issue.body);
      await checkWorkspaceBranches(repository, task, tasks, git, issueConnection, storage);
      const entryHead = async () => {
        const row = (await rows()).find(row => same(row.path, repository));
        if (row?.branch !== base) fail('delivery_target_branch_mismatch');
        return refHead(base);
      };
      let start;
      if (!task.preparation) {
        const incoming = await issueConnection.branchHead(delivery.remote.fetch.branch, 'fetch');
        if (mode === 'github-issue.pr-merge' && !await issueConnection.branchHead(base)) fail('delivery_remote_target_missing');
        if (!incoming && mode === 'github-issue.pr-merge') fail('delivery_remote_target_missing');
        const previous = await entryHead();
        task.preparation = { start_commit: incoming ?? previous, previous_commit: previous,
          ...(incoming ? { reference: 'refs/gidd/delivery/' + randomUUID() } : {}) };
        saveTask(storage, task);
      }
      const planned = task.preparation;
      start = planned.start_commit;
      await fetchPreparation(issueConnection, planned);
      const actual = await entryHead();
      if (actual !== start) {
        if (actual !== planned.previous_commit) fail('delivery_target_changed');
        // Reject a rewind or divergence before any target mutation.
        if (await ancestor(start, actual)) { await finishPreparation(); fail('delivery_target_ahead'); }
        if (!await ancestor(actual, start)) { await finishPreparation(); fail('delivery_target_diverged'); }
        if (localWorkspaceOwner(storage, { branch: base })) {
          await finishPreparation();
          fail('delivery_context_exists');
        }
        await fastForwardTarget(issueConnection, base, actual, start);
      }
      if (await entryHead() !== start) fail('delivery_target_changed');
      if (delivery.mode === 'github-issue.commit-push') {
        // The entry checkout and target branch persist across tasks. Only the
        // prior delivery record blocks preparation; its validity is not implied.
        task.workspace = 'target';
        task.start_commit = start;
        await finishPreparation();
        const record = { issue: task.issue, delivery, target_branch: base, start_commit: start };
        const reason = await inspect((await rows()).find(row => same(row.path, repository)));
        return report({ ...record, schema, contract: task.contract, github_account: task.github_account, path: repository, branch: null, state: workspaceState({ reason }),
          ...(reason ? { reason } : {}) });
      }
      const created = await worktree({ action: 'acquire', issue: options.issue, branch, base, delivery, expected_start: start, defer_commit: true });
      task.workspace = created.id;
      saveTask(storage, task);
      const committed = await worktree({ action: 'commit', path: created.path, issue: task.issue });
      await finishPreparation();
      return { ...committed, ...report({ delivery, contract: task.contract, github_account: task.github_account }) };
    }
    const summary = { issue: current.issue, path: current.path, branch: current.branch, target_branch: current.target_branch,
      start_commit: current.start_commit, delivery: current.delivery, state: current.state,
      ...(current.reason ? { reason: current.reason, details: current.details } : {}) };
    // Resume reads the original context; it never claims an agent session.
    // The short invocation lock is unrelated to workspace availability.
    if (['workspace', 'status'].includes(options.action)) {
      if (options.action === 'workspace') completeCreation();
      return report({ ...summary, contract: task.contract, github_account: task.github_account, state: current.state, git: current.git,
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
      saveTask(storage, task);
    };
    const verifyIssue = (localOnly = false) => checkDeliveryIssue(localOnly ? cleanupDirectory() : taskDirectory(commandContext.storage, task.issue), task,
      { localOnly, execute, signal });
    if (options.action === 'pr-create') {
      if (current.delivery.mode !== 'github-issue.pr-merge') fail('delivery_not_applicable');
      checkPushBranchOwner(task, readTasks(storage), storage);
      const head = await refHead(current.branch);
      if (!await ancestor(current.start_commit, head)) fail('delivery_history_changed');
      if (task.published_head !== head) fail('pr_push_required');
      await verifyIssue();
      const connection = await prConnection(repository, execute, signal, current);
      const result = await connection.create(current, head, options.ready);
      registerPr(result.pr);
      return report({ ...summary, ...result });
    }
    if (options.action === 'merge') {
      const method = task.contract.git?.merge_method ?? 'merge';
      const { message } = options;
      if (method === 'rebase' && message) fail('invalid_arguments');
      const { merge } = deliveryOperations(task.contract);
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
      const { push } = deliveryOperations(task.contract);
      if (!push) fail('delivery_not_applicable');
      if (options.confirm && push !== 'pr-source') fail('delivery_push_confirmation_invalid');
      checkPushBranchOwner(task, readTasks(storage), storage);
      await verifyIssue();
      const head = await refHead(push === 'pr-source' ? current.branch : current.target_branch);
      if (!await ancestor(current.start_commit, head)) fail('delivery_history_changed');
      const plan = { contract: task.contract, record: current };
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
        await withRemoteTarget(connection, proof ? current.target_branch : task.contract.git?.push_branch ?? current.target_branch, async incoming => {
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
        const result = await closeIssue(connection, current.issue, { pr: proof, beforeWrite });
        return report({ ...summary, ...result });
      } catch (error) {
        const { reason: diagnosticReason, ...retryContext } = summary;
        error.workspace = { ...retryContext, ...error.workspace, ...error.issueClosure,
          retry: (localId ?? basename(taskDirectory(storage, current.issue))) + '.close-issue' };
        throw error;
      }
    }
    if (options.action === 'cleanup') {
      const confirmation = cleanupCheck();
      if (confirmation && current.delivery.mode !== 'github-issue.commit-push') return report(confirmation);
      if (current.delivery.mode === 'github-issue.pr-merge') checkPushBranchOwner(task, readTasks(storage), storage);
      if (current.delivery.mode !== 'github-issue.pr-merge') {
        const connection = await repositoryConnection(repository, { execute, signal, record: current });
        await withRemoteTarget(connection, task.contract.git?.push_branch ?? current.target_branch, async incoming => {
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
          const issue = cleanupIssueConfirmation(cleanupDirectory(), task, undefined, replacement);
          if (issue && issue.status !== 'confirmation_required') return report(issue);
          const { files, entries } = await dirtyCheckoutVersion(repository, git);
          const id = basename(cleanupDirectory());
          const token = createHash('sha256').update(JSON.stringify([repository, id, task.registration?.id, checkout.head, entries, issue?.next])).digest('hex');
          if (options.confirm !== token) return report({ ...issue, status: 'confirmation_required', files,
            hint: (issue ? issue.hint + ' ' : '') + '主工作区有未提交修改。请核对这些文件是否仍属本任务；确认结束任务后执行 next，文件及暂存内容会保留。',
            next: 'gidd ' + id + '.cleanup --confirm ' + token });
        } else {
          const latest = cleanupCheck();
          if (latest) return report(latest);
        }
        completeCreation(true);
        const handoff = retireTask(true);
        const { reason: previousReason, ...released } = summary;
        return report({ ...released, ...handoff, context_removed: true, state: workspaceState({ released: true, reason }),
          ...(reason ? { reason } : {}) });
      }
      const result = await worktree({ action: 'cleanup', taskId: basename(cleanupDirectory()), path: current.path, contract: task.contract, github_account: task.github_account,
        published_head: task.published_head, pr: task.pr });
      let handoff;
      if (result.status === 'ready') {
        const latest = cleanupCheck();
        if (latest) return report(latest);
        completeCreation(true); handoff = retireTask(true);
      }
      const { reason: previousReason, ...released } = summary;
      return { ...released, ...result, ...handoff, schema };
    }
    fail('invalid_arguments');
  } catch (error) {
    if (options.action === 'workspace' && task?.issue) error.workspace = {
      issue: task.issue, target_repository: repository, target_branch: task.target_branch,
      delivery: task.delivery, contract: task.contract, github_account: task.github_account,
      retry: prepareCommand, ...error.workspace,
    };
    throw error;
  } finally { if (!suppliedContext) lease?.release(); }
}
