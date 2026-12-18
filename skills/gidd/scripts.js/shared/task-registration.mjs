import { activeTaskIds, taskState } from './task-directory.mjs';
import { issueKey, sameIssue } from './issue-identity.mjs';
import { recordIssueCopy } from './issue-sync.mjs';
import { isPrDelivery, usesIssuePull } from './contract/steps.mjs';
import { dirname, join } from 'node:path';
import { existsSync, lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { plainPath } from './storage.mjs';
import { parseList } from './git-worktrees.mjs';
import { readRecords } from './workspace/records.mjs';
import { registryLocation, samePath } from './managed-storage.mjs';
import { isDeepStrictEqual } from 'node:util';
import { inspectContractRepository } from './task-contract.mjs';
import { apiRepository, remoteIdentity, sameRemoteBinding } from './remote-binding.mjs';
import { newTask, readTasks, readTask, saveTask, taskPath, issuePath, saveIssue } from './task-records.mjs';

export function checkRequestedContract(task, contract) {
  const requested = JSON.parse(JSON.stringify(contract));
  if (requested.github?.issue?.number === task.issue && !task.contract.github?.issue) {
    delete requested.github.issue;
    if (!task.contract.github && !Object.keys(requested.github).length) delete requested.github;
  }
  if (!isDeepStrictEqual(requested, task.contract)) throw new Error('issue_registered');
}

export function sameRegistration(task, planned) {
  return sameIssue(task, planned) && task.target_branch === planned.target_branch &&
    task.github_account === planned.github_account && isDeepStrictEqual(task.contract, planned.contract) &&
    sameRemoteBinding(task.delivery.remote, planned.delivery.remote);
}

export function completeTaskRegistration(storage, planned, text, contractText) {
  let task = planned;
  if (taskState(dirname(taskPath(storage, planned))).issue) {
    task = readTask(storage, planned);
    if (!sameRegistration(task, planned)) throw new Error('issue_registered');
  }
  const copy = issuePath(storage, task);
  plainPath(copy);
  if (existsSync(copy) && !lstatSync(copy).isFile()) throw new Error('issue_copy_invalid');
  if (task.registration?.complete && existsSync(copy)) return task;
  if (task.registration?.complete) task = { ...task, registration: { ...task.registration, complete: false } };
  if (!task.registration) task = { ...task, registration: { id: randomUUID(), complete: false } };
  saveTask(storage, task, contractText);
  if (!existsSync(copy)) {
    if (usesIssuePull(task.contract)) throw new Error('issue_pull_required');
    if (typeof text !== 'string') throw new Error('issue_copy_required');
    saveIssue(storage, task, text);
    recordIssueCopy(dirname(copy), task, text);
  }
  task = { ...task, registration: { ...task.registration, complete: true } };
  saveTask(storage, task);
  return task;
}

function workBranch(task) {
  if (task.contract.workspace === 'worktree')
    return task.contract.git?.work_branch ?? (task.issue ? 'gidd-issue-' + task.issue : undefined);
}

function receivingBranch(task) {
  if (!task.contract.push_from) return;
  if (task.contract.push_from === 'target') return task.contract.git?.push_branch ?? task.target_branch;
  return task.contract.git?.push_branch ?? workBranch(task);
}

function conflictingNames(a, b) {
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

function receivingBranchesConflict(branch, reserved, exclusive) {
  // A default PR branch becomes known only after the Issue is created.
  return branch && reserved && (exclusive || branch !== reserved) && conflictingNames(branch, reserved);
}

function receivingConflict(task, other) {
  const destination = task.delivery.remote.push.repository, otherDestination = other.delivery.remote.push.repository;
  const branch = receivingBranch(task), reserved = receivingBranch(other);
  const pr = isPrDelivery(task.delivery.mode), otherPr = isPrDelivery(other.delivery.mode);
  if (pr && otherPr) {
    // A PR base belongs to the upstream repository, which may differ from the push destination.
    if (apiRepository(task.delivery.remote) === otherDestination && task.target_branch === reserved) return reserved;
    if (apiRepository(other.delivery.remote) === destination && branch === other.target_branch) return branch;
  }
  if (destination === otherDestination && receivingBranchesConflict(branch, reserved, pr || otherPr)) return branch;
}

export function editedBranchWarning(task, id, owner, edited) {
  if (sameIssue(task, owner)) return;
  const proposal = { ...owner, contract: edited.contract, target_branch: edited.contract.target.branch,
    delivery: { ...owner.delivery, mode: edited.mode } };
  const branch = workBranch(task), proposed = workBranch(proposal);
  const local = branch && proposed && conflictingNames(branch.toLowerCase(), proposed.toLowerCase());
  const remote = receivingConflict(task, proposal);
  if (local || remote) return { code: 'edited_contract_branch_conflict', task: id, path: edited.path,
    ...(local ? { work_branch: proposed } : {}), ...(remote ? { push_branch: remote } : {}) };
}

// Called under the repository lease. A saved preparation reserves the branch through retries.
export function checkPushBranchOwner(task, tasks, storage, digest) {
  if (!task.contract.push_from) return;
  const branch = receivingBranch(task);
  if (storage && branch) {
    for (const id of activeTaskIds(storage)) {
      const push = taskState(join(storage.path, 'tasks', id)).local_workspace?.push;
      if (push && ((digest && push.digest === digest) ||
          (push.repository && push.repository === task.delivery.remote.push.repository)) &&
          receivingBranchesConflict(branch, push.branch, isPrDelivery(task.delivery.mode)))
        throw Object.assign(new Error('delivery_push_branch_in_use'), {
          details: { push_branch: branch, owner_task: id },
        });
    }
  }
  for (const other of tasks) {
    if (sameIssue(other, task) || !(other.workspace || other.preparation)) continue;
    const conflict = receivingConflict(task, other);
    if (conflict) throw Object.assign(new Error('delivery_push_branch_in_use'), {
      details: { push_branch: conflict, owner_issue: other.issue },
    });
  }
}

// Leave space in the Windows command line for the executable, URL and Git options.
function* branchPatternBatches(ref) {
  let batch = [], length = 0;
  let pattern = 'refs/heads';
  for (const part of [...ref.slice('refs/heads/'.length).split('/'), '*']) {
    pattern += '/' + part;
    if (batch.length && length + pattern.length + 1 > 16000) {
      yield batch;
      batch = [];
      length = 0;
    }
    batch.push(pattern);
    length += pattern.length + 1;
  }
  yield batch;
}

export function checkWorkBranchOwner(branch, tasks, task) {
  const name = branch.toLowerCase();
  const owner = tasks.find(other => {
    if (!(other.preparation || other.workspace) || sameIssue(other, task)) return false;
    const reserved = workBranch(other);
    return reserved && conflictingNames(reserved.toLowerCase(), name);
  });
  if (owner) throw Object.assign(new Error('worktree_branch_exists'), {
    details: { work_branch: branch, owner_issue: owner.issue,
      ...(task && apiRepository(task.delivery.remote) !== apiRepository(owner.delivery.remote)
        ? { owner_issue_url: issueKey(owner) } : {}) },
  });
}

export async function checkWorkspaceBranches(repository, task, tasks, git, connection, storage) {
  const branch = workBranch(task);
  if (branch) {
    const name = branch.toLowerCase();
    checkWorkBranchOwner(branch, tasks, task);
    // A local preparation reserves its branch before Git creates the ref or checkout.
    const records = readRecords(registryLocation(storage), storage.path);
    if (records.some(row => row.preparation && row.delivery.task && conflictingNames(row.branch.toLowerCase(), name)))
      throw new Error('worktree_branch_exists');
    // An unborn branch is listed by its worktree before refs/heads contains it.
    const worktrees = parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
    if (worktrees.some(row => row.branch && conflictingNames(row.branch.toLowerCase(), name)))
      throw new Error('worktree_branch_exists');
    const candidate = 'refs/heads/' + name;
    let occupied = false;
    await git(repository, ['for-each-ref', '--format=%(refname)', 'refs/heads/'], ref => {
      if (conflictingNames(ref.toLowerCase(), candidate)) occupied = true;
    });
    if (occupied) throw new Error('worktree_branch_exists');
  }
  const destination = receivingBranch(task);
  if (destination) {
    await connection.verifyRemote();
    await checkReceivingBranch(destination, !isPrDelivery(task.delivery.mode), patterns =>
      connection.git(repository, ['ls-remote', '--heads', connection.remote.push.url, ...patterns]));
  }
}

export async function checkReceivingBranch(destination, allowExisting, listBranches) {
  const ref = 'refs/heads/' + destination;
  for (const patterns of branchPatternBatches(ref)) {
    const result = await listBranches(patterns);
    for (const line of result ? result.split('\n') : []) {
      const match = /^(?:[a-f0-9]{40}|[a-f0-9]{64})\t(refs\/heads\/[^\x00-\x20\x7f]+)$/.exec(line);
      if (!match) throw new Error('delivery_remote_response_invalid');
      if (match[1] === ref && allowExisting) continue;
      if (conflictingNames(match[1], ref)) throw new Error('delivery_remote_branch_exists');
    }
  }
}

async function checkDevelopmentBase(repository, branch, git) {
  const rows = parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
  const base = rows.find(row => samePath(row.path, repository))?.branch;
  if (!base) throw new Error('delivery_target_branch_required');
  if (/^[-/.]|[\x00-\x20\x7f\\:]/.test(base) || base.startsWith('refs/')) throw new Error('delivery_context_invalid');
  await git(repository, ['check-ref-format', 'refs/heads/' + base]);
  await git(repository, ['rev-parse', '--verify', 'refs/heads/' + base + '^{commit}']);
  if (base !== branch) throw new Error('delivery_target_branch_mismatch');
}

// A contribution starts at an upstream commit. Only workflows that operate on
// the local target branch need it checked out in the main workspace.
export async function prepareTaskRegistration(repository, options, { storage, git }) {
  const tasks = readTasks(storage);
  const { contract, mode } = options;
  const remote = await inspectContractRepository(contract, git, mode);
  const branch = contract.target.branch;
  if (contract.workspace !== 'none' && mode !== 'github-issue.pr-create') await checkDevelopmentBase(repository, branch, git);
  const delivery = { mode, remote: remoteIdentity(remote) };
  const task = newTask(options.issue, delivery, branch);
  task.contract = JSON.parse(JSON.stringify(contract));
  checkPushBranchOwner(task, tasks, storage);
  return { task, tasks };
}
