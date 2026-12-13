import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remoteAddress } from '../../../shared/config.mjs';
import { isGitHubCloud } from '../../../shared/execution-env.mjs';
import { remoteSelection, resolveGitRemote } from '../../../shared/remote-binding.mjs';
import { safeReason } from '../shared/result.mjs';

// A malformed GitHub remote must not bypass account and repository checks.
const isCloudHost = hostname => isGitHubCloud(hostname.toLowerCase().replace(/\.$/, ''));

function gitTransport(url) {
  if (!url || /[\x00-\x1f\x7f]/.test(url)) return;
  // A colon before the first slash distinguishes scp-style addresses from paths.
  if (isAbsolute(url) || !/^[^/\\]*:/.test(url)) return 'path';
  if (/[?#]/.test(url)) return;
  const scp = /^(?:[a-z0-9._-]+@)?([a-z0-9.-]+):(?!\/\/).+/i.exec(url);
  if (scp && !url.includes('::')) return isCloudHost(scp[1]) ? undefined : 'ssh';
  if (!/^(?:https?|ssh|git|file):\/\//i.test(url)) return;
  try {
    const parsed = new URL(url);
    if (parsed.password || (parsed.username && parsed.protocol !== 'ssh:')) return;
    if (parsed.protocol === 'file:') return isAbsolute(fileURLToPath(parsed)) ? 'file' : undefined;
    if (!parsed.hostname || isCloudHost(parsed.hostname) || parsed.pathname === '/') return;
    return parsed.protocol.slice(0, -1);
  } catch { return; }
}

export const id = 'folder.git.remote';
export async function run(context) {
  if (!(await context.worktree()).readable)
    return { id, status: 'not_checked', reason: 'repository_unavailable', blocked_by: 'folder.git.worktree' };
  try {
    const git = async (path, args) => {
      const result = await context.invoke(['-C', path, ...args]);
      if (!result.ok) throw new Error('remote_unavailable');
      return result.text;
    };
    const selection = await remoteSelection(git, context.configRoot);
    const { remotes, config, branch } = selection;
    if (!remotes.length && !config.has('remote.pushdefault') &&
        !(branch && ['remote', 'pushremote', 'merge'].some(key => config.has('branch.' + branch + '.' + key))))
      return { id, status: 'missing', reason: 'remote_not_configured' };
    const remote = await resolveGitRemote(git, context.configRoot, selection);
    for (const endpoint of [remote.fetch, remote.push]) {
      const address = remoteAddress(endpoint.url);
      if (address) endpoint.repository = address.identity;
      else {
        endpoint.transport = gitTransport(endpoint.url);
        if (!endpoint.transport) throw new Error('remote_address_unsupported');
      }
    }
    return { id, status: 'ready', details: remote };
  } catch (error) { return { id, status: 'invalid', reason: safeReason(error, 'remote_unavailable') }; }
}
