import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { locateStorage } from '../../../shared/managed-storage.mjs';
import { plainPath } from '../../../shared/storage.mjs';
import { validTaskId } from '../../../shared/task-directory.mjs';
import { inspectFlowRepository } from '../../../shared/task-flow.mjs';
import { readTaskTarget, taskGitHubTarget } from '../../../shared/task-target.mjs';
import { remoteAddress } from '../../../shared/config.mjs';
import { inspectLocalPushTarget } from '../../../shared/local-push.mjs';
import { check, blockCheck, safeReason } from '../shared/result.mjs';

export const id = 'folder.gidd.flow';
export const taskOnly = true;

export async function run(context) {
  const task = context.taskId;
  if (!validTaskId(task)) return check(id, 'invalid', 'invalid_arguments');
  const blocked = by => blockCheck(check(id, 'ready'), by);
  if (context.skipped('folder.gidd')) return blocked('folder.gidd');
  if ((await context.run('tool.git')).status !== 'ready') return blocked('tool.git');
  if (!(await context.worktree()).readable) return blocked('folder.git.worktree');
  const git = async (path, args) => {
    const result = await context.invoke(['-C', path, ...args]);
    if (!result.ok) throw new Error('delivery_git_failed');
    return result.text;
  };
  const details = {};
  try {
    const storage = await locateStorage(context.configRoot, git);
    plainPath(storage.lock);
    if (existsSync(storage.lock)) return check(id, 'invalid', 'data_locked');
    details.flow_path = join(storage.path, 'tasks', task, 'flow.toml');
    const selected = readTaskTarget(storage, task);
    const { mode, flow, state } = selected;
    details.mode = mode;
    details.target_branch = flow.target.branch;
    const local = mode.startsWith('local-issue.');
    const explicitPublication = flow.workspace === 'none' && flow.github?.repository;
    if (!explicitPublication && (!local || flow.push_from) && context.skipped('folder.git.remote')) return blocked('folder.git.remote');
    if (local) {
      await inspectFlowRepository(flow, git, mode);
      if (flow.push_from) {
        const { record: push } = await inspectLocalPushTarget(storage.main, flow, git, state.local_workspace?.push, task);
        details.push_branch = push.branch;
      }
    } else {
      const { remote, target } = await taskGitHubTarget(selected, git);
      if (flow.push_from) {
        details.credential_provider = flow.git?.credential_provider ?? 'native';
        details.fetch_protocol = remoteAddress(remote.fetch.url).protocol;
        details.push_protocol = remoteAddress(remote.push.url).protocol;
      }
      details.repository = target.repository;
      if (mode === 'github-issue.pr-create') {
        details.issue = flow.github.issue.number;
        details.fetch_branch = remote.fetch.branch;
        details.push_repository = remote.push.repository;
        details.push_branch = flow.git.push_branch ?? flow.git.work_branch ?? 'gidd-issue-' + details.issue;
        context.contribution = { remote, details, published: state.published_head };
      }
      details.account_source = target.account ? 'flow' : 'gh_default';
      if (target.account) details.account = target.account;
      if (target.recorded) details.recorded_account = target.recorded;
      context.taskTarget = target;
    }
    return check(id, 'ready', undefined, details);
  } catch (error) {
    if (error.message === 'task_required') return check(id, 'missing', 'task_required');
    const { field, problem, expected_issue, actual_issue, directory, staged_directory } = error.details ?? {};
    return check(id, 'invalid', safeReason(error, 'task_invalid'),
      { ...details, field, problem, expected_issue, actual_issue, directory, staged_directory });
  }
}
