import { existsSync } from 'node:fs';
import { checkIssueCopy } from './sync.mjs';
import { issueText } from '../../shared/issue-sync.mjs';
import { readIssue } from '../../shared/issues.mjs';
import { verifyRemoteBinding } from '../../shared/remote-binding.mjs';
import { repositoryConnection } from '../../shared/repository-remote.mjs';
import { taskState } from '../../shared/task-directory.mjs';
import { issuePath, prepareTaskStorage, taskDirectory } from '../../shared/task-records.mjs';
import { checkWorkspaceBranches, completeTaskRegistration } from '../../shared/task-registration.mjs';

export async function registerExistingIssue({ repository, commandContext, execute, signal }, { task, tasks }, contractText) {
  const { storage, git, ensureData } = commandContext;
  await verifyRemoteBinding(git, repository, task);
  await ensureData();
  prepareTaskStorage(storage);
  const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
  task.github_account = connection.target.account;
  const checked = taskState(taskDirectory(storage, task.issue)).issue_sync;
  const url = connection.target.repository + '/issues/' + task.issue;
  if (checked && checked.url.toLowerCase() !== url.toLowerCase()) throw new Error('issue_binding_mismatch');
  const missingCopy = !existsSync(issuePath(storage, task.issue));
  const issue = await readIssue(connection, task.issue, { document: missingCopy || Boolean(storage.registrationId) });
  if (issue.state !== 'open') throw new Error('issue_closed');
  if (task.delivery.mode === 'github-issue.commit-push' && tasks.some(item => item.workspace === 'target'))
    throw new Error('delivery_context_exists');
  await checkWorkspaceBranches(repository, task, tasks, git, connection, storage);
  const issueSync = storage.registrationId
    ? checkIssueCopy(taskDirectory(storage, task.issue), issue, url, true) : undefined;
  completeTaskRegistration(storage, task, issueText(issue), contractText);
  return issueSync;
}

export async function resumeIssueRegistration({ repository, storage, execute, signal }, task) {
  let text;
  if (!existsSync(issuePath(storage, task.issue))) {
    const connection = await repositoryConnection(repository, { execute, signal, github: true, record: task });
    const issue = await readIssue(connection, task.issue, { document: true });
    if (issue.state !== 'open') throw new Error('issue_closed');
    text = issueText(issue);
  }
  return completeTaskRegistration(storage, task, text);
}
