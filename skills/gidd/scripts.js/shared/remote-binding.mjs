import { randomUUID } from 'node:crypto';
import { remoteAddress } from './config.mjs';

export const dedicatedRemote = 'for.swaw.gidd';
const fail = reason => { throw new Error(reason); };
const fields = (value, names) => value && typeof value === 'object' &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));

export async function gitConfiguration(git, path) {
  const values = new Map();
  for (const entry of (await git(path, ['config', '--null', '--list'])).split('\0')) {
    if (!entry) continue;
    const index = entry.indexOf('\n'), key = index < 0 ? entry : entry.slice(0, index);
    if (!values.has(key)) values.set(key, []);
    values.get(key).push(index < 0 ? '' : entry.slice(index + 1));
  }
  return values;
}

// Let Git expand insteadOf/pushInsteadOf. Never persist an address containing
// embedded credentials. A binding captures transport addresses as well as repo identity.
async function endpoint(git, path, name, push, remotes) {
  if (!remotes.includes(name)) fail('remote_name_unavailable');
  const urls = (await git(path, ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', name])).split('\n');
  if (push && urls.length !== 1) fail('remote_multiple_push_urls');
  return { name, url: urls[0] };
}

export async function remoteSelection(git, path, branch, options = {}) {
  const remotes = (await git(path, ['remote'])).split('\n').filter(Boolean);
  const config = await gitConfiguration(git, path);
  const last = key => config.get(key)?.at(-1);
  if (branch === undefined) branch = (await git(path, ['branch', '--show-current'])) || null;
  const dedicated = remotes.includes(dedicatedRemote);
  if (dedicated) {
    const urls = config.get(`remote.${dedicatedRemote}.url`) ?? [];
    const pushUrls = config.get(`remote.${dedicatedRemote}.pushurl`) ?? [];
    if ((!options.fetch_url && urls.length !== 1) ||
        (!options.push_url && (pushUrls.length > 1 || (!pushUrls.length && urls.length !== 1))))
      fail('remote_dedicated_urls_invalid');
  }
  const fetchName = dedicated ? dedicatedRemote : (branch && last(`branch.${branch}.remote`)) ||
    (remotes.length === 1 ? remotes[0] : 'origin');
  const pushName = dedicated ? dedicatedRemote : (branch && last(`branch.${branch}.pushremote`)) || last('remote.pushdefault') || fetchName;
  return { config, remotes, branch, dedicated, fetchName, pushName };
}

// Offline commands can only use destinations explicitly named in the flow.
export function configuredIssueRepository(flow) {
  if (flow.workspace === 'none')
    return flow.github?.repository ? 'https://github.com/' + flow.github.repository.toLowerCase() : undefined;
  return flow.github?.repository
    ? contributionRepository(flow.git, flow.github.repository)
    : remoteAddress(flow.git?.push_url)?.identity;
}

function contributionRepository(options, githubRepository) {
  const upstream = remoteAddress(options.fetch_url), push = remoteAddress(options.push_url);
  if (!upstream || !push || typeof githubRepository !== 'string' ||
      upstream.repository !== githubRepository.toLowerCase() || upstream.hostname !== push.hostname)
    fail('delivery_repository_mismatch');
  return upstream.identity;
}

export async function resolveRemoteBinding(git, path, targetBranch, options = {}, githubRepository) {
  // A contribution starts from the upstream ref, independent of local branch tracking.
  const upstream = githubRepository === undefined ? undefined : contributionRepository(options, githubRepository);
  if (upstream) options = { ...options, fetch_branch: options.fetch_branch ?? targetBranch };
  const selection = await remoteSelection(git, path, githubRepository === undefined ? targetBranch : null, options);
  const binding = await resolveGitRemote(git, path, selection, options);
  const checked = new Set();
  for (const endpoint of [binding.fetch, binding.push]) {
    const address = remoteAddress(endpoint.url);
    if (!address) fail('remote_address_unsupported');
    endpoint.repository = address.identity;
    // A resolved URL is used again for fetch and ls-remote, including push verification.
    // Ask Git about a second lookup only when an alias or rewrite can apply.
    if (checked.has(endpoint.url)) continue;
    checked.add(endpoint.url);
    if (selection.remotes.includes(endpoint.url) || [...selection.config.keys()].some(
      key => key.startsWith('url.') && key.endsWith('.insteadof'))) {
      if (await git(path, ['ls-remote', '--get-url', '--', endpoint.url]) !== endpoint.url)
        fail('delivery_remote_changed');
    }
  }
  if (upstream) binding.github = upstream;
  return binding;
}

// Transport URLs are private until validated. Git-only remotes need no GitHub identity.
export async function resolveGitRemote(git, path, selection, options = {}) {
  const { config, remotes, branch, dedicated, fetchName, pushName } = selection;
  const merges = branch ? config.get(`branch.${branch}.merge`) ?? [] : [];
  if (!options.fetch_branch && (merges.length > 1 || (merges.length && !merges[0].startsWith('refs/heads/'))))
    fail('remote_upstream_branch_unsupported');
  const fetch = options.fetch_url ? { url: options.fetch_url } : await endpoint(git, path, fetchName, false, remotes);
  const push = options.push_url ? { url: options.push_url } : await endpoint(git, path, pushName, true, remotes);
  return { selection: options.fetch_url || options.push_url ? 'flow' : dedicated ? 'dedicated' : 'branch',
    fetch: { ...fetch, branch: options.fetch_branch || merges[0]?.slice('refs/heads/'.length) || branch }, push };
}

// Passing a resolved URL directly to "git push" can apply pushInsteadOf again.
// A private remote with an explicit pushurl disables that rewrite for this command.
export function pushToUrl(url, flags, refspec) {
  const name = 'gidd-' + randomUUID();
  return ['-c', 'remote.' + name + '.url=' + url, '-c', 'remote.' + name + '.pushurl=' + url,
    'push', '--no-mirror', '--no-follow-tags', '--recurse-submodules=no', ...flags, '--', name, refspec];
}

// Persist repository identity, not a local alias or a transport choice.
export function remoteIdentity(value) {
  if (!value.push && value.github) return { github: value.github };
  return { fetch: { repository: value.fetch.repository, branch: value.fetch.branch },
    push: { repository: value.push.repository }, ...(value.github && { github: value.github }) };
}

export function validRemoteBinding(value, mode) {
  if (mode === 'github-issue.publish')
    return fields(value, ['github']) && typeof value.github === 'string' && remoteAddress(value.github)?.identity === value.github;
  const contribution = value?.github !== undefined;
  if (mode !== undefined && contribution !== (mode === 'github-issue.pr-create')) return false;
  if (!fields(value, contribution ? ['fetch', 'push', 'github'] : ['fetch', 'push'])) return false;
  for (const direction of ['fetch', 'push']) {
    const item = value[direction];
    if (!fields(item, direction === 'fetch' ? ['repository', 'branch'] : ['repository']) ||
        typeof item.repository !== 'string' || remoteAddress(item.repository)?.identity !== item.repository) return false;
  }
  if (contribution && (value.github !== value.fetch.repository ||
      new URL(value.github).hostname !== new URL(value.push.repository).hostname)) return false;
  return typeof value.fetch.branch === 'string' && !!value.fetch.branch &&
    !/^[-/.]|[\x00-\x20\x7f\\:]/.test(value.fetch.branch);
}

export function apiRepository(binding) {
  return binding?.github ?? binding?.push?.repository;
}

export function remoteTarget(binding, account) {
  const repository = apiRepository(binding), endpoint = binding.github ? binding.fetch : binding.push;
  return { hostname: new URL(repository).hostname,
    repository, address: endpoint?.url, remote: endpoint?.name, account };
}

function checkCredentialHost(binding, provider) {
  if (provider !== 'gh') return;
  const fetch = remoteAddress(binding.fetch.url);
  if (fetch.protocol === 'https' && fetch.hostname !== new URL(binding.push.repository).hostname)
    throw new Error('credential_host_mismatch');
}

export function sameRemoteBinding(left, right) {
  if (!left.push || !right.push) return !left.push && !right.push && !!left.github && left.github === right.github;
  return left.github === right.github && ['fetch', 'push'].every(direction =>
    ['repository', ...(direction === 'fetch' ? ['branch'] : [])]
      .every(field => left[direction][field] === right[direction][field]));
}

// Publication needs an API repository only. Never use a fetch URL or a PR fork as a substitute.
async function publicationRemote(git, path, flow) {
  const github = configuredIssueRepository(flow);
  if (github) return { github };
  const { pushName, remotes } = await remoteSelection(git, path);
  const { url } = await endpoint(git, path, pushName, true, remotes);
  const address = remoteAddress(url);
  if (!address) fail('remote_address_unsupported');
  return { github: address.identity };
}

// Registration and retries must use the same rules to select the API and Git destinations.
export async function resolveTaskRemote(git, path, branch, flow, expected) {
  const actual = flow?.workspace === 'none' ? await publicationRemote(git, path, flow)
    : await resolveRemoteBinding(git, path, branch, flow?.git, flow?.github?.repository);
  if (expected !== undefined && !sameRemoteBinding(actual, expected)) throw Object.assign(new Error('delivery_remote_changed'), {
    details: { expected, actual: remoteIdentity(actual) },
  });
  checkCredentialHost(actual, flow?.git?.credential_provider);
  return actual;
}

export async function verifyRemoteBinding(git, path, record) {
  if (!record.delivery?.remote) throw new Error('delivery_remote_changed');
  // Working-branch defaults do not select delivery destinations. All managed
  // network operations use this verified target-branch resolution explicitly.
  return resolveTaskRemote(git, path, record.target_branch, record.flow, record.delivery.remote);
}
