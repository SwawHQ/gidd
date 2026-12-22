import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { plainPath } from './storage.mjs';
import { samePath } from './managed-storage.mjs';
import { validTaskId, taskState, checkTaskArchive } from './task-directory.mjs';
import { readTaskFlow, inspectFlowRepository } from './task-flow.mjs';
import { registeredTask } from './task-records.mjs';
import { verifyIssueBinding } from './issue-sync.mjs';
import { issueUrl } from './issue-identity.mjs';
import { assertNoIssueBinding, checkPublicationBinding, creationForTask, pendingIssueAccount } from './create-pending.mjs';
import { apiRepository, remoteTarget, verifyRemoteBinding } from './remote-binding.mjs';

// Read the selected task only. Neither a diagnostic nor a login registers it.
export function readTaskTarget(storage, id) {
  if (!validTaskId(id)) throw new Error('invalid_arguments');
  checkTaskArchive(storage, id);
  const root = join(storage.path, 'tasks'), directory = join(root, id);
  plainPath(root);
  plainPath(directory);
  if (!existsSync(directory)) throw new Error('task_required');
  const state = taskState(directory);
  const flowPath = join(directory, 'flow.toml');
  const snapshot = readTaskFlow(flowPath, state.local_workspace);
  const { mode, flow } = snapshot;
  if (!samePath(flow.target.repository, storage.main)) throw new Error('repository_root_mismatch');
  if (mode.startsWith('local-issue.')) assertNoIssueBinding(directory, state);
  else {
    if (!state.issue) checkPublicationBinding(flow, state, creationForTask(directory));
    verifyIssueBinding(state.issue_sync, flow.github?.issue?.number ?? state.issue);
  }
  const record = state.issue ? registeredTask(directory, state, snapshot) : undefined;
  return { directory, state, mode, flow, sha256: snapshot.sha256, record };
}

export async function taskGitHubTarget(task, git) {
  const { mode, flow, directory, sha256, record } = task;
  if (mode.startsWith('local-issue.')) throw new Error('delivery_not_applicable');
  const remote = record ? await verifyRemoteBinding(git, flow.target.repository, record)
    : await inspectFlowRepository(flow, git, mode);
  const issue = flow.github?.issue?.number ?? record?.issue;
  verifyIssueBinding(task.state.issue_sync, issue, issueUrl(apiRepository(remote), issue));
  const recorded = record ? record.github_account
    : pendingIssueAccount(directory, { issue, remote, sha256 });
  return { remote, target: { ...remoteTarget(remote, flow.github?.account), recorded } };
}
