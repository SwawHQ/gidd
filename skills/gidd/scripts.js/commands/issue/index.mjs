import { validTaskId } from '../../shared/task-directory.mjs';
import { withSignals } from '../../shared/signals.mjs';
import { executeIssueOperation } from '../../operations/issue/index.mjs';

export function parseIssueArguments(route, args) {
  const task = /^([0-9]+)\.(workspace\.prepare|issue\.push)$/i.exec(route);
  if (!task || !validTaskId(task[1])) throw new Error('invalid_arguments');
  if (args.length && !(args.length === 2 && args[0] === '--confirm' && /^[a-f0-9]{64}$/.test(args[1]))) throw new Error('invalid_arguments');
  const action = task[2] === 'issue.push' ? 'publish' : 'create';
  return { action, localId: task[1], ...(args.length && { confirm: args[1] }) };
}

export const issueCommand = executeIssueOperation;
export const runIssue = (repository, options) => withSignals(signal => issueCommand(repository, options, { signal }));
