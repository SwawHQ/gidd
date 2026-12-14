import { githubEnvironment, isGitHubCloud, matchesGitHubHost, selectGitHubAccount, verifyRecordedAccount } from '../../../shared/execution-env.mjs';
import { check, blockCheck, safeReason } from './result.mjs';

export async function inspectAccount(context) {
  const id = 'tool.gh.account..online';
  const target = await context.apiTarget();
  const { env } = await context.environment();
  if (!target && (await context.run('folder.git.remote')).status === 'ready')
    return { result: check(id, 'not_applicable', 'git_only_remote'), env };
  if (!target) return {
    result: blockCheck(check(id, 'ready'), 'folder.git.remote'), env,
  };
  if ((await context.run('tool.gh')).status !== 'ready') return { result: blockCheck(check(id, 'ready'), 'tool.gh'), env };
  const gh = context.bindings().bindings.gh.path;
  const cwd = context.targetExists ? context.target : undefined;
  const source = target.account ? 'contract' : 'gh_default';
  let selected;
  try {
    // A two-component Git path alone does not identify a GitHub Enterprise
    // server. Never send an ambient enterprise token to an unknown Git host.
    if (!context.taskTarget && !isGitHubCloud(target.hostname) && !context.githubHosts.has(target.hostname)
        && !matchesGitHubHost(target.hostname, env)) {
      const profile = await context.execute(gh, ['config', 'get', 'user', '--host', target.hostname],
        { env: githubEnvironment(target, env), cwd });
      if (!profile.ok && profile.reason !== 'command_failed') throw new Error(profile.reason);
      if (!profile.ok || !profile.text)
        return { result: check(id, 'not_applicable', 'github_account_not_configured'), env };
    }
    selected = await selectGitHubAccount({ gh, ...target }, { env, cwd, execute: context.execute });
    verifyRecordedAccount(selected.identity, context.taskTarget?.recorded);
    return { result: check(id, 'ready', undefined, { source, ...selected.identity.details }), env: selected.env };
  } catch (error) {
    const expected = error.identity?.details?.recorded ?? target.account ?? target.recorded;
    const inherited = selected?.inherited ?? error.identity?.inherited;
    return { result: check(id, error.identity?.status || 'failed', safeReason(error, 'identity_check_failed'),
      { source, hostname: target.hostname, ...error.identity?.details,
        ...(expected ? { expected } : {}), ...(inherited ? { inherited: true } : {}) }), env };
  }
}
