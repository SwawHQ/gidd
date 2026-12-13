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
    ...reasonRule(catalog.reasons, reason), ...specific,
  };
  const root = context.configRoot || context.target;
  const values = { id, reason, blocked_by: item.blocked_by, repository: root,
    config_key: id.startsWith('config.') ? id.slice(7) : '', configured: item.details?.configured ?? '<name>' };
  item.hint = render(guidance['hint.' + lang], values);
  const commands = [];
  for (const name of guidance.commands || []) {
    const template = catalog.commands.get(name);
    if (!root && template.args.some(arg => arg.includes('{repository}'))) continue;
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
  const hints = [catalog.report[message + '.' + lang]];
  if (checks.some(item => item.severity === 'warning')) hints.push(catalog.report['warning.' + lang]);
  if (offline) hints.push(catalog.report['offline.' + lang]);
  hints.push(catalog.report['push.' + lang]);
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
