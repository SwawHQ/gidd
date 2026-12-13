import { executeWorktreeOperation } from '../../operations/worktree/index.mjs';
import { withSignals } from '../../shared/signals.mjs';

const fail = reason => { throw new Error(reason); };

export function parseWorktreeArguments(route, args) {
  if (route === 'worktree' && !args.length) return { action: 'list' };
  const action = route === 'worktree' ? 'show' : 'remove';
  if (route !== 'worktree' && route !== 'worktree.remove') fail('invalid_arguments');
  if (args.length === 1 && typeof args[0] === 'string' && args[0] && !/[\x00-\x1f\x7f]/.test(args[0]) && !args[0].startsWith('-'))
    return { action, path: args[0] };
  fail('invalid_arguments');
}

export const runWorktree = (repository, options) => withSignals(signal => executeWorktreeOperation(repository, options, { signal }));
