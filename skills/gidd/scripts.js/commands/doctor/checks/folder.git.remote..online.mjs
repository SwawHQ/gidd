import { checkGitHubRepository } from '../../../shared/github.mjs';
import { verifyContributionRepositories } from '../../../shared/contribution.mjs';
import { readIssue } from '../../../shared/issues.mjs';
import { remoteAddress } from '../../../shared/config.mjs';
import { isGitHubCloud, matchesGitHubHost, withoutEnvironment } from '../../../shared/execution-env.mjs';
import { check, blockCheck, safeReason } from '../shared/result.mjs';

export const id = 'folder.git.remote..online';
export const online = true;

// Use only the account just checked by doctor, even for SSH Git URLs.
async function checkContribution(context, env) {
  const { remote, details, published } = context.contribution;
  const target = context.taskTarget;
  let request;
  const call = async (_, args) => {
    request = args.at(-1);
    const result = await context.execute(context.bindings().bindings.gh.path, args, { cwd: context.target, env, timeoutMs: 15000 });
    if (!result.ok) throw new Error(result.reason);
    return result.text;
  };
  const branchHead = async (repository, branch) => {
    const endpoint = 'repos' + new URL(repository).pathname + '/branches/' + encodeURIComponent(branch);
    const text = await call('gh', ['api', '--hostname', target.hostname, '--method', 'GET', endpoint]);
    let response;
    try { response = JSON.parse(text); } catch { throw new Error('delivery_remote_response_invalid'); }
    if (response?.name !== branch || typeof response.commit?.sha !== 'string' ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(response.commit.sha))
      throw new Error('delivery_remote_response_invalid');
    return response.commit.sha;
  };
  try {
    await verifyContributionRepositories(remote, call, details.credential_provider);
    const issue = await readIssue({ target, call }, details.issue);
    const heads = { target_head: await branchHead(target.repository, details.target_branch) };
    if (details.fetch_branch !== details.target_branch)
      heads.fetch_head = await branchHead(target.repository, details.fetch_branch);
    // The source branch is created by the first push.
    if (published) {
      heads.push_head = await branchHead(details.push_repository, details.push_branch);
      if (heads.push_head !== published) throw new Error('delivery_push_branch_changed');
    }
    return check(id, 'ready', undefined, { gh_remote_read: { status: 'ready' }, issue_state: issue.state, ...heads });
  } catch (error) {
    return check(id, 'failed', safeReason(error, 'online_probe_failed'), { request });
  }
}

export async function run(context) {
  const remote = context.taskTarget ? null : await context.run('folder.git.remote');
  if (remote && remote.status !== 'ready') return blockCheck(check(id, 'ready'), remote.id);
  const accountId = 'tool.gh.account..online';
  const account = await context.run(accountId);
  if (context.taskTarget && account.status !== 'ready') return blockCheck(check(id, 'ready'), accountId);
  const { env } = await context.account();
  if (context.contribution) return checkContribution(context, env);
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
