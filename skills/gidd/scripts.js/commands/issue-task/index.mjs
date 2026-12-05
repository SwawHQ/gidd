import { issueNumber } from '../../shared/issues.mjs';
import { withSignals } from '../../shared/signals.mjs';
import { executeTaskOperation } from '../../shared/task-operations.mjs';

const fail = reason => { throw new Error(reason); };

export function parseIssueTaskArguments(route, args) {
  if (route === 'task' && !args.length) return { action: 'list' };
  const taskRoute = /^([1-9][0-9]*)(?:\.(commands|push|merge|target-sync|close-issue|cleanup))?$/.exec(route);
  if (!taskRoute || !issueNumber(taskRoute[1])) fail('invalid_arguments');
  const action = taskRoute[2] ?? 'status', result = { action, issue: Number(taskRoute[1]) }, rest = [...args];
  while (rest.length) {
    const flag = rest.shift();
    if (action === 'merge' && ['--merge', '--squash', '--rebase'].includes(flag) && !result.method) result.method = flag.slice(2);
    else if (action === 'merge' && flag === '--message' && result.message === undefined &&
      typeof rest[0] === 'string' && rest[0].trim() && !/[\x00-\x1f\x7f]/.test(rest[0])) result.message = rest.shift();
    else fail('invalid_arguments');
  }
  if (result.method === 'rebase' && result.message) fail('invalid_arguments');
  return result;
}

export const issueTaskCommand = executeTaskOperation;

export const runIssueTask = (repository, options) => withSignals(signal => issueTaskCommand(repository, options, { signal }));
