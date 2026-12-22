import { boundExecutor, boundTools } from './bindings.mjs';
import { resolveRemoteBinding, remoteTarget, verifyRemoteBinding, sameRemoteBinding, pushToUrl } from './remote-binding.mjs';
import { noninteractiveEnvironment } from './noninteractive.mjs';
import { toolsRoot } from './storage.mjs';
import { remoteAddress } from './config.mjs';
import { verifyContributionRepositories } from './contribution.mjs';
import { githubEnvironment, isGitHubCloud, selectGitHubAccount, verifyRecordedAccount } from './execution-env.mjs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const helper = fileURLToPath(new URL('./task-git-credential.sh', import.meta.url));
const quote = value => "'" + value.replaceAll('\\', '/').replaceAll("'", "'\\''") + "'";

// Git HTTP accumulates extraHeader values in config order. A less specific
// URL match is skipped after a more specific one, and an empty value resets the list.
async function transportHeaders(git, url) {
  // The final marker gives --get-regexp a match even for an empty configuration.
  const text = await git(['-c', 'http.extraHeader=', 'config', '--null', '--get-regexp', '^http\\.(.*\\.)?extraheader$']);
  const entries = text.split('\0');
  const headers = [];
  const probeSection = 'gidd' + randomUUID();
  let previous = 'http';
  // Skip the final marker and the empty field after its NUL terminator.
  for (const entry of entries.slice(0, -2)) {
    const split = entry.indexOf('\n');
    if (split < 0) throw new Error('delivery_http_header_invalid');
    const scope = entry.slice(0, split - '.extraheader'.length);
    if (scope !== previous) {
      // Let Git compare URL patterns, including wildcards, paths and ports.
      const probe = key => probeSection + key.slice(4) + '.selected';
      const match = await git(['-c', probe(previous) + '=old', '-c', probe(scope) + '=new',
        'config', '--get-urlmatch', probeSection + '.selected', url]);
      if (match !== 'new') continue;
      previous = scope;
    }
    const value = entry.slice(split + 1);
    if (!value) headers.length = 0;
    else if (/[\r\n]/.test(value)) throw new Error('delivery_http_header_invalid');
    else if (!/^\s*authorization\s*[:;]/i.test(value)) headers.push(value);
  }
  return headers;
}

// Only the flow can name a credential. The recorded login guards retries
// when the caller changes gh's active account or supplies a different token.
export async function repositoryConnection(repository, { execute, signal, github = false, prefix = 'delivery', record, branch } = {}) {
  const useGh = record?.flow?.git?.credential_provider === 'gh';
  const bindings = boundTools(toolsRoot(), ['git']);
  const invoke = boundExecutor(bindings, execute);
  const env = noninteractiveEnvironment(bindings.git.path, process.env);
  const gitEnv = useGh ? githubEnvironment(remoteTarget(record.delivery.remote), env) : env;
  const inspect = async (path, args) => {
    const result = await invoke(bindings.git.path, ['-C', path, ...args],
      { env: gitEnv, signal, timeoutMs: 60000 });
    if (!result.ok) throw new Error(prefix + '_remote_failed');
    return result.text;
  };
  const remote = record ? await verifyRemoteBinding(inspect, repository, record) : await resolveRemoteBinding(inspect, repository, branch);
  const account = record?.flow?.github?.account;
  const target = remoteTarget(remote, account);
  let gh, selected;
  async function authorize() {
    if (gh) return;
    const executable = boundTools(toolsRoot(), ['gh']).gh.path;
    selected = await selectGitHubAccount({ gh: executable, ...target },
      { env, cwd: repository, signal, execute: invoke });
    verifyRecordedAccount(selected.identity, record?.github_account);
    target.account = selected.identity.details.actual;
    gh = executable;
  }
  if (github) await authorize();
  const call = async (tool, args, cwd = repository, input, pushUrl) => {
    if (tool === 'gh') await authorize();
    const commandEnv = tool === 'git' ? { ...gitEnv } : selected.env;
    const url = tool === 'git' && useGh && (pushUrl ? [pushUrl] : [remote.push.url, remote.fetch.url]).find(
      value => remoteAddress(value)?.protocol === 'https' && (pushUrl || args.includes(value)));
    if (url) {
      if (new URL(url).hostname !== target.hostname) throw new Error('credential_host_mismatch');
      await authorize();
      const key = 'credential.https://' + target.hostname + '.helper';
      const command = [helper, gh, target.hostname, account ?? target.account].map(quote).join(' ');
      // Git can send a configured Authorization header before consulting the credential helper.
      const headerKey = 'http.' + url + '.extraHeader';
      const headers = await transportHeaders(query => inspect(args[0] === '-C' ? args[1] : cwd, query), url);
      const headerArgs = ['-c', headerKey + '='];
      for (const [index, header] of headers.entries()) {
        const variable = 'GIDD_HTTP_HEADER_' + index;
        commandEnv[variable] = header;
        headerArgs.push('--config-env=' + headerKey + '=' + variable);
      }
      args = [...headerArgs, '-c', key + '=', '-c', key + '=!sh ' + command, ...args];
      // Only a caller-supplied token may pass through to this HTTPS transport.
      // The helper reads stored credentials directly from gh by verified login.
      if (selected.inherited) {
        const name = isGitHubCloud(target.hostname) ? 'GH_TOKEN' : 'GH_ENTERPRISE_TOKEN';
        commandEnv[name] = selected.env[name];
      }
    }
    const sshPush = pushUrl && remoteAddress(pushUrl)?.protocol === 'ssh';
    let writeDenied = false;
    const result = await invoke(bindings[tool].path, args, { cwd, env: commandEnv,
      signal, timeoutMs: 60000, input, onStderrLine: sshPush ? line => {
        if (/^ERROR: Permission to \S+ denied to \S+\.\s*$/i.test(line)) writeDenied = true;
      } : undefined });
    if (!result.ok && result.reason === 'command_failed' && writeDenied) throw new Error('push_ssh_write_denied');
    if (!result.ok) throw new Error(result.reason === 'command_failed' ? prefix + '_remote_failed' : result.reason);
    return result.text;
  };
  const git = (path, args) => call('git', ['-C', path, ...args]);
  const verifyRemote = async () => {
    const actual = record ? await verifyRemoteBinding(inspect, repository, record) : await resolveRemoteBinding(inspect, repository, branch);
    if (!sameRemoteBinding(actual, remote)) throw new Error('delivery_remote_changed');
    Object.assign(remote, actual);
    Object.assign(target, remoteTarget(actual, target.account));
  };
  if (github) await verifyRemote();
  async function verifyContribution() {
    if (!remote.github || !remote.push) return;
    await verifyRemote();
    await verifyContributionRepositories(remote, call, record.flow.git.credential_provider);
  }
  async function branchHead(branch, direction = 'push') {
    await verifyRemote();
    const ref = 'refs/heads/' + branch;
    const text = await git(repository, ['ls-remote', '--refs', remote[direction].url, ref]);
    if (!text) return null;
    const [head] = text.split('\t');
    if (text !== head + '\t' + ref || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head))
      throw new Error('delivery_remote_response_invalid');
    return head;
  }
  async function push(flags, refspec, { disableHooks = false } = {}) {
    await verifyRemote();
    const url = remote.push.url;
    const args = ['-C', repository, ...(disableHooks ? ['-c', 'core.hooksPath=NUL'] : []),
      ...pushToUrl(url, flags, refspec)];
    return call('git', args, repository, undefined, url);
  }
  return { target, remote, git, verifyRemote, verifyContribution, call, branchHead, push };
}
