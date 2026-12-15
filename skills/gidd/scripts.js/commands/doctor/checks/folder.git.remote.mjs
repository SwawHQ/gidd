import { remoteAddress } from '../../../shared/config.mjs';
import { gitTransport } from '../../../shared/git-transport.mjs';
import { remoteSelection, resolveGitRemote } from '../../../shared/remote-binding.mjs';
import { safeReason } from '../shared/result.mjs';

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
