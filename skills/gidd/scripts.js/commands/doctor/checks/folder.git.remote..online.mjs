import { checkGitHubRepository } from '../../../shared/github.mjs';
import { remoteAddress } from '../../../shared/config.mjs';
import { isGitHubCloud, matchesGitHubHost, withoutEnvironment } from '../../../shared/execution-env.mjs';
import { check, blockCheck } from '../shared/result.mjs';

export const id = 'folder.git.remote..online';
export const online = true;
export async function run(context) {
  const remote = context.taskTarget ? null : await context.run('folder.git.remote');
  if (remote && remote.status !== 'ready') return blockCheck(check(id, 'ready'), remote.id);
  const accountId = 'tool.gh.account..online';
  const account = await context.run(accountId);
  if (context.taskTarget && account.status !== 'ready') return blockCheck(check(id, 'ready'), accountId);
  const { env } = await context.account();
  const { env: gitEnv } = await context.environment();
  const probes = {};
  if (account.status === 'not_applicable') probes.gh_remote_read = { status: account.status, reason: account.reason };
  else if (account.status !== 'ready') probes.gh_remote_read = { status: 'not_checked', reason: 'dependency_unavailable', blocked_by: accountId };
  else probes.gh_remote_read = await checkGitHubRepository({ gh: context.bindings().bindings.gh.path, ...await context.apiTarget() },
    (exe, args) => context.execute(exe, args, { cwd: context.target, env, timeoutMs: 15000 }));
  // For a task, only probe the repository with the selected API identity.
  for (const direction of remote ? ['fetch', 'push'] : []) {
    const endpoint = remote.details[direction], key = `git_${direction}_read`;
    const address = remoteAddress(endpoint.url);
    const transport = endpoint.transport ?? address?.protocol;
    if (!['path', 'file', 'https'].includes(transport))
      probes[key] = { status: 'not_checked', reason: transport === 'ssh' ? 'ssh_probe_unsupported' : 'transport_probe_unsupported' };
    else {
      // Git can invoke gh as a credential helper. Fetch and push may use different hosts.
      const probeEnv = address?.protocol === 'https' && !isGitHubCloud(address.hostname) && matchesGitHubHost(address.hostname, gitEnv)
        ? gitEnv : withoutEnvironment(gitEnv, ['GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']);
      // get-url already expanded insteadOf. Do not probe a second destination.
      const read = (...args) => context.invoke(['-C', context.configRoot, 'ls-remote', ...args], 15000, probeEnv);
      const resolved = await read('--get-url', '--', endpoint.url);
      if (!resolved.ok || resolved.text !== endpoint.url) {
        probes[key] = { status: 'failed', reason: resolved.ok ? 'delivery_remote_changed' : resolved.reason };
        continue;
      }
      const result = await read('--', endpoint.url, 'HEAD');
      probes[key] = { status: result.ok ? 'ready' : 'failed', ...(!result.ok ? { reason: result.reason } : {}) };
    }
  }
  const results = Object.values(probes), failed = results.some(item => ['failed', 'mismatch'].includes(item.status));
  const complete = results.every(item => ['ready', 'not_applicable'].includes(item.status));
  return check(id, failed ? 'failed' : complete ? 'ready' : 'not_checked',
    failed ? 'online_probe_failed' : 'online_incomplete', probes);
}
