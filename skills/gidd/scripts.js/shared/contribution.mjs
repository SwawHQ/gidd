import { remoteAddress } from './config.mjs';

// The GitHub API follows redirects. Check the returned name before using a
// repository. For nested forks, source identifies the root of the network.
async function repositoryInfo(call, identity) {
  const { hostname, repository } = remoteAddress(identity);
  let text, info;
  try { text = await call('gh', ['api', '--hostname', hostname, '--method', 'GET', 'repos/' + repository]); }
  catch (error) {
    if (!['command_failed', 'delivery_remote_failed', 'worktree_remote_failed'].includes(error.message)) throw error;
    throw Object.assign(new Error('delivery_repository_unavailable'), { details: { repository: identity } });
  }
  try { info = JSON.parse(text); } catch { throw new Error('delivery_remote_response_invalid'); }
  if (typeof info?.full_name !== 'string' || typeof info.fork !== 'boolean')
    throw new Error('delivery_remote_response_invalid');
  if (info.full_name.toLowerCase() !== repository) throw new Error('delivery_repository_mismatch');
  const root = info.fork ? info.source?.full_name : info.full_name;
  if (typeof root !== 'string' || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(root))
    throw new Error('delivery_remote_response_invalid');
  return { info, root: root.toLowerCase() };
}

export async function verifyContributionRepositories(remote, call, provider) {
  const upstream = await repositoryInfo(call, remote.github);
  const destination = remote.push.repository === remote.github ? upstream : await repositoryInfo(call, remote.push.repository);
  if (destination.root !== upstream.root) throw new Error('delivery_fork_network_mismatch');
  // Native Git and SSH can authenticate as a different user from gh.
  const useGh = provider === 'gh' && remoteAddress(remote.push.url).protocol === 'https';
  const { info } = destination;
  if (info.archived || info.disabled || (useGh && info.permissions?.push === false))
    throw new Error('delivery_push_permission_denied');
}
