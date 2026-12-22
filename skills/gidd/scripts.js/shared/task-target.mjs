import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { plainPath } from './storage.mjs';
import { samePath } from './managed-storage.mjs';
import { validTaskId, taskState, checkTaskArchive } from './task-directory.mjs';
import { readTaskFlow, inspectFlowRepository } from './task-flow.mjs';
import { registeredTask } from './task-records.mjs';
import { verifyIssueBinding } from './issue-sync.mjs';
import { issueUrl } from './issue-identity.mjs';
import { assertNoIssueBinding, checkPublicationBinding, creationForTask, pendingIssueAccount, pendingIssueTask } from './create-pending.mjs';
import { apiRepository, remoteTarget, resolveTaskRemote, verifyRemoteBinding } from './remote-binding.mjs';

// Use the same request snapshot as authentication, including an unchanged pre-POST plan.
export async function publicationPreview(directory, { flow, record, sha256 }, git) {
  if (flow.workspace !== 'none') return;
  let saved = record;
  if (!saved) {
    try { saved = pendingIssueTask(directory, flow.github?.issue?.number, sha256); }
    catch (error) {
      // An incomplete edit must not prevent the user from getting writing guidance.
      if (!['draft_issue_invalid', 'issue_document_unreadable', 'reparse_path'].includes(error.message)) throw error;
    }
  }
  if (saved) return { repository: apiRepository(saved.delivery.remote), repository_source: 'record',
    recorded_account: saved.github_account };
  try {
    const remote = await resolveTaskRemote(git, flow.target.repository, undefined, flow);
    return { repository: apiRepository(remote), repository_source: flow.github?.repository ? 'flow' : 'git_push' };
  } catch (error) {
    // Keep the writing tools usable before a remote is configured.
    if (!['remote_name_unavailable', 'remote_multiple_push_urls', 'remote_dedicated_urls_invalid',
      'remote_address_unsupported'].includes(error.message)) throw error;
    return { repository_source: 'git_push', repository_error: error.message };
  }
}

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
