import { skillPath } from '../../shared/paths.mjs';
import { reasonRule, render } from './catalog.mjs';
import { diagnosticReport } from '../../shared/diagnostics.mjs';

// Blocker relationships and severity are execution semantics, not editable text.
const blockers = {
  target_unavailable: 'folder.git.worktree', git_unavailable: 'tool.git', gh_unavailable: 'tool.gh',
  repository_unavailable: 'folder.git.worktree', configuration_unavailable: 'config.toml',
};
const selectionReasons = ['disabled', 'not_declared'];
const skippedReasons = [...selectionReasons, 'offline'];

// Keep the diagnostic code stable while tailoring the recovery steps to the task.
function taskAccountRule(item, context, declaration) {
  if (!context.taskTarget || item.id !== 'tool.gh.account..online') return;
  const { reason, details } = item;
  if (reason === 'account_token_unavailable')
    return declaration.reasons.get(details.expected ? 'task_account_unavailable' : 'task_default_unavailable');
  if (reason === 'unexpected_account') {
    if (details.source === 'flow') return declaration.reasons.get('task_flow_mismatch');
    return declaration.reasons.get(details.inherited ? 'task_environment_mismatch' : 'task_default_mismatch');
  }
}

function describeCheck(item, context) {
  const { id, status, reason } = item, { catalog, lang } = context;
  const declaration = catalog.checks.get(id);
  item.severity = status === 'ready' || status === 'not_applicable' || skippedReasons.includes(reason) ? 'info' :
    id === 'tool.forwarding_runtime' ||
    ['remote_not_configured', 'unborn_branch', 'ssh_probe_unsupported', 'online_incomplete'].includes(reason) ? 'warning' : 'error';
  if (status === 'ready') return;
  let schedulerReason = skippedReasons.includes(reason) ? reason : null;
  if (!schedulerReason && status === 'not_checked' && (item.blocked_by || blockers[reason])) {
    item.severity = 'info'; item.blocked_by ||= blockers[reason]; schedulerReason = 'dependency_unavailable';
  }
  const specific = reasonRule(declaration?.reasons || new Map(), reason);
  // Skipped checks use scheduler guidance, never inherit normal repair commands.
  const guidance = schedulerReason ? { ...catalog.reasons.get(schedulerReason), ...specific } : {
    ...catalog.defaults, ...declaration,
    ...reasonRule(catalog.reasons, reason), ...specific, ...taskAccountRule(item, context, declaration),
  };
  const root = context.configRoot || context.target;
  const values = { id, reason, blocked_by: item.blocked_by, repository: root,
    config_key: id.startsWith('config.') ? id.slice(7) : '', configured: item.details?.configured ?? '<name>' };
  if (id === 'tool.gh.account..online' && context.taskTarget)
    Object.assign(values, { task: context.taskId, hostname: context.taskTarget.hostname,
      expected: item.details?.expected, actual: item.details?.actual });
  item.hint = render(guidance['hint.' + lang], values);
  const commands = [];
  for (const name of guidance.commands || []) {
    const template = catalog.commands.get(name);
    if (template.args.some(arg => [...arg.matchAll(/\{([a-z_]+)\}/g)].some(([, key]) => values[key] == null))) continue;
    const executable = template.executable === 'link' ? skillPath('gidd.cmd') :
      template.executable === 'ensure' ? skillPath('tools.ensure.cmd') : context.bindings().bindings.git?.path;
    if (!executable) continue;
    // Substitution only fills individual arguments. No shell interpolation or execution.
    commands.push({ executable, args: template.args.map(arg => render(arg, values)),
      ...(template.required_inputs?.length ? { required_inputs: template.required_inputs.map(arg => render(arg, values)) } : {}),
      ...(template.requires_configuration_review ? { requires_configuration_review: true } : {}) });
  }
  if (commands.length) item.commands = commands;
}

export function report(context, results) {
  const { offline, target, catalog, lang } = context;
  // Presentation never mutates the observations used by other checks.
  const checks = structuredClone(results);
  for (const item of checks) describeCheck(item, context);
  const hasErrors = checks.some(item => item.severity === 'error');
  const selectionIncomplete = checks.some(item => selectionReasons.includes(item.reason));
  const localIncomplete = checks.some(item => !item.id.endsWith('..online') && item.status === 'not_checked');
  const onlineIncomplete = checks.some(item => item.id.endsWith('..online') && !['ready', 'not_applicable'].includes(item.status));
  const incomplete = selectionIncomplete || localIncomplete || (!offline && onlineIncomplete);
  const status = hasErrors ? 'needs_attention' : incomplete ? 'checks_incomplete' : offline ? 'local_ready' : 'checks_passed';
  const message = status === 'checks_incomplete' && !selectionIncomplete && !localIncomplete ? 'online_incomplete' : status;
  const localTask = context.taskId !== undefined && !context.taskTarget;
  const summary = localTask && message === 'checks_passed' ? 'local_ready' : message;
  const hints = [catalog.report[summary + '.' + lang]];
  if (checks.some(item => item.severity === 'warning')) hints.push(catalog.report['warning.' + lang]);
  if (offline) hints.push(catalog.report['offline.' + lang]);
  if (context.taskId === undefined || checks.some(item => item.details?.push_branch || item.details?.push_protocol))
    hints.push(catalog.report['push.' + lang]);
  if (checks.some(item => item.details?.mode === 'github-issue.publish'))
    hints.push(catalog.report['publish.' + lang]);
  return { schema: 'gidd.doctor/v1', mode: offline ? 'offline' : 'online', status,
    hint: hints.join(' '), folder: target, checks: checks.map(item => {
      // Only normalized repository URLs are safe to include in a public report.
      if (item.id === 'folder.git.remote' && item.status === 'ready') {
        for (const endpoint of [item.details.fetch, item.details.push])
          if (endpoint.transport) delete endpoint.url;
      }
      // Remote probes are observations too; retain their status and blockers.
      const details = item.details && { ...item.details };
      for (const key of ['git_fetch_read', 'git_push_read', 'gh_remote_read'])
        if (details?.[key]) details[key] = diagnosticReport(details[key]);
      return diagnosticReport({ ...item, ...(details ? { details } : {}) });
    }) };
}
