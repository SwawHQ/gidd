import { existsSync } from 'node:fs';
import { checkIssueCopy, requireIssueBody, requirePulledIssue } from './sync.mjs';
import { usesIssuePull } from '../../shared/contract/steps.mjs';
import { issueText } from '../../shared/issue-sync.mjs';
import { readIssue } from '../../shared/issues.mjs';
import { verifyRemoteBinding } from '../../shared/remote-binding.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { taskState } from '../../shared/task-directory.mjs';
import { issuePath, prepareTaskStorage, saveIssue, taskDirectory } from '../../shared/task-records.mjs';
import { checkWorkspaceBranches, completeTaskRegistration } from '../../shared/task-registration.mjs';

async function readWorkspaceIssue(connection, number, document) {
  const issue = await readIssue(connection, number, { document });
  if (issue.state !== 'open') throw new Error('issue_closed');
  if (document) requireIssueBody(issue, connection.target.repository + '/issues/' + number);
  return issue;
}

export async function registerExistingIssue({ repository, commandContext, execute, signal }, { task, tasks }, contractText) {
  const { storage, git, ensureData } = commandContext;
  await verifyRemoteBinding(git, repository, task);
  await ensureData();
  prepareTaskStorage(storage);
  const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
  task.github_account = connection.target.account;
  const directory = taskDirectory(storage, task.issue);
  const checked = taskState(directory).issue_sync;
  const pull = usesIssuePull(task.contract);
  const url = connection.target.repository + '/issues/' + task.issue;
  if (checked && checked.url?.toLowerCase() !== url.toLowerCase()) throw new Error('issue_binding_mismatch');
  const missingCopy = !existsSync(issuePath(storage, task.issue));
  const issue = await readWorkspaceIssue(connection, task.issue, pull || missingCopy || Boolean(storage.registrationId));
  if (task.delivery.mode === 'github-issue.commit-push' && tasks.some(item => item.workspace === 'target'))
    throw new Error('delivery_context_exists');
  await checkWorkspaceBranches(repository, task, tasks, git, connection, storage);
  const issueSync = pull ? requirePulledIssue(directory, issue, url)
    : storage.registrationId ? checkIssueCopy(directory, issue, url, { sync: true }) : undefined;
  completeTaskRegistration(storage, task, issueText(issue), contractText);
  return issueSync;
}

export async function resumeIssueRegistration({ repository, storage, execute, signal }, task) {
  let text;
  if (!existsSync(issuePath(storage, task.issue))) {
    if (usesIssuePull(task.contract)) throw new Error('issue_pull_required');
    const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
    const issue = await readWorkspaceIssue(connection, task.issue, true);
    text = issueText(issue);
  }
  return completeTaskRegistration(storage, task, text);
}

export async function workspaceIssueConnection({ repository, storage, execute, signal }, task) {
  const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
  const pull = usesIssuePull(task.contract);
  const missingCopy = !existsSync(issuePath(storage, task.issue));
  const issue = await readWorkspaceIssue(connection, task.issue, pull || missingCopy);
  if (pull) requirePulledIssue(taskDirectory(storage, task.issue), issue, connection.target.repository + '/issues/' + task.issue);
  else if (missingCopy) saveIssue(storage, task.issue, issueText(issue));
  return connection;
}
