export const isPrDelivery = mode => mode === 'github-issue.pr-merge' || mode === 'github-issue.pr-create';

// The schema already fixes the ordered actions and the source of each push.
// Use the validated flow, including the saved snapshot on retries.
export function deliveryOperations(flow) {
  const actions = new Set(flow.steps.map(step => step.action));
  const merge = actions.has('direct_merge') ? 'local' : actions.has('pr_merge') ? 'pr' : undefined;
  let push;
  if (actions.has('push')) {
    if (flow.push_from === 'work' && actions.has('pr_create')) push = 'pr-source';
    else if (flow.push_from === 'target') push = merge === 'local' ? 'merged-target' : 'target';
    else throw new Error('delivery_not_applicable');
  }
  return { merge, push };
}

// The validated sequence selects the direction, even when a creation retry has a number.
export const usesIssuePull = flow => flow.steps[0].action === 'issue_pull';

// Suppress delivery commands until the GitHub task has a prepared workspace.
// The displayed commands are hints. Execution still checks the live resources.
export function stepsWithCommands(flow, taskId, { showDelivery, showCleanup, prNumber }) {
  const names = {
    issue_pull: 'issue.pull', issue_push: 'issue.push', workspace_prepare: 'workspace.prepare',
    ...(showCleanup && { cleanup: 'cleanup' }),
    ...(showDelivery && {
      direct_merge: 'merge', pr_merge: 'merge', push: 'push', pr_create: 'pr-create',
      pr_ready: 'pr-create --ready ' + (prNumber ?? '<PR#>'),
      target_sync: 'target-sync', close_issue: 'close-issue',
    }),
  };
  return flow.steps.map(step => {
    if (step.action === 'issue_write') return { ...step, helper: 'gidd ' + taskId + '.issue.helper' };
    if (step.action === 'issue_confirm') return { ...step, check: 'gidd ' + taskId + '.issue.check' };
    const name = names[step.action];
    return name ? { ...step, command: 'gidd ' + taskId + '.' + name } : step;
  });
}
