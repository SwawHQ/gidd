import { validTaskId } from '../../shared/task-directory.mjs';
import { issueNumber, validCloseReason } from '../../shared/issues.mjs';
import { withSignals } from '../../shared/signals.mjs';
import { executeTaskOperation } from '../../operations/task.mjs';

const fail = reason => { throw new Error(reason); };

export function parseIssueTaskArguments(route, args) {
  if (route === 'task' && !args.length) return { action: 'list' };
  if (route === 'task' && args.length === 2 && ['--issue', '--pr'].includes(args[0]) && issueNumber(args[1]))
    return { action: 'list', filter: args[0].slice(2), number: Number(args[1]) };
  if (route === 'task.flow.helper' && !args.length) return { action: 'flow-helper' };
  if (route === 'task.flow.recent' && (!args.length || args.length === 1 && args[0]))
    return { action: 'flow-recent', template: args[0] };
  if (route === 'task.new' && !args.length) return { action: 'new' };
  if (route === 'task.new' && args.length === 2 && args[0] === '--replace' && validTaskId(args[1]))
    return { action: 'new', replaces: args[1] };
  const id = route.split('.')[0];
  if (!validTaskId(id)) fail('invalid_arguments');
  if (route === id + '.gh.auth' && !args.length) return { action: 'gh.auth', taskId: id };
  if (route === id + '.issue.check' && !args.length) return { action: 'issue.check', taskId: id };
  if (route === id + '.issue.helper' && (!args.length || args.length === 1 && args[0]))
    return { action: 'issue.helper', taskId: id, template: args[0] };
  if (route === id + '.issue.pull') {
    if (args.length && !(args.length === 2 && args[0] === '--confirm' && /^[a-f0-9]{64}$/.test(args[1]))) fail('invalid_arguments');
    return { action: 'issue.compare', transfer: route.split('.')[2], taskId: id, confirm: args[1] };
  }
  if (route === id + '.issue.compare') {
    if (args.length && !(args.length === 1 && args[0] === '--sync')) fail('invalid_arguments');
    return { action: 'issue.compare', taskId: id, sync: args.length === 1 };
  }
  const manual = /^([0-9]+)\.(note|ref)$/.exec(route);
  if (manual) {
    if (args.length > 1 || args.length && (manual[2] === 'note' ? !args[0].trim() : !['include', 'exclude'].includes(args[0]))) fail('invalid_arguments');
    return { action: manual[2], taskId: id, args };
  }
  const taskRoute = /^([0-9]+)(?:\.(steps|push|pr-create|merge|target-sync|close-issue|cleanup|discard))?$/.exec(route);
  if (!taskRoute) fail('invalid_arguments');
  const action = taskRoute[2] ?? 'status', result = { action, taskId: id, args }, rest = [...args];
  while (rest.length) {
    const flag = rest.shift();
    if (action === 'pr-create' && flag === '--ready' && !result.ready && issueNumber(rest[0])) {
      result.ready = Number(rest.shift());
      continue;
    }
    if (['cleanup', 'discard'].includes(action) && flag === '--confirm' && !result.confirm && /^[0-9a-f]{64}$/.test(rest[0])) result.confirm = rest.shift();
    else if (action === 'push' && flag === '--confirm' && !result.confirm && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(rest[0])) result.confirm = rest.shift();
    else if (action === 'close-issue' && flag === '--reason' && !result.closeReason && validCloseReason(rest[0]))
      result.closeReason = rest.shift();
    else if (action === 'merge' && flag === '--message' && result.message === undefined &&
      typeof rest[0] === 'string' && rest[0].trim() && !/[\x00-\x1f\x7f]/.test(rest[0])) result.message = rest.shift();
    else fail('invalid_arguments');
  }
  return result;
}

export const issueTaskCommand = executeTaskOperation;

export const runIssueTask = (repository, options) => withSignals(async signal => {
  const result = await issueTaskCommand(repository, options, { signal });
  if (options.action !== 'cleanup' || result.status !== 'ready' ||
      result.registration_removed === false || result.state === 'needs_check') return result;
  return { schema: result.schema, task: options.taskId, status: result.status,
    ...(result.archive_directory && { archive_directory: result.archive_directory }),
    ...(result.replacement ? { replacement: result.replacement, next: result.next } : {}) };
});
