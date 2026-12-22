import { test } from 'node:test';
import { configuredIssueRepository, resolveRemoteBinding, resolveTaskRemote, verifyRemoteBinding, remoteIdentity, validRemoteBinding, sameRemoteBinding, remoteTarget } from '../skills/gidd/scripts.js/shared/remote-binding.mjs';
import { issueKey } from '../skills/gidd/scripts.js/shared/issue-identity.mjs';
import { verifyContributionRepositories } from '../skills/gidd/scripts.js/shared/contribution.mjs';
import { doctor } from '../skills/gidd/scripts.js/commands/doctor/index.mjs';
import { contributionTask, installation } from './support/issue-task.mjs';
import { runCommand } from '../skills/gidd/scripts.js/shared/process.mjs';
import { repositoryConnection } from '../skills/gidd/scripts.js/shared/repository-remote.mjs';
import { assert, bindFixture, fixture, findGit, join, ok, run, readFileSync } from './support/helpers.mjs';

function setup() {
  const f = fixture(), exe = findGit();
  const env = { ...process.env, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' };
  const native = args => ok(run(exe, ['-C', f.root, ...args], { env })).stdout.trim();
  native(['init', '-b', 'main']);
  native(['remote', 'add', 'origin', 'https://github.com/upstream/repo.git']);
  const git = async (path, args) => {
    const result = await runCommand(exe, ['-C', path, ...args], { env });
    assert.equal(result.ok, true, JSON.stringify({ args, result })); return result.text;
  };
  const resolve = () => resolveRemoteBinding(git, f.root, 'main');
  return { ...f, exe, env, native, git, resolve };
}

test('Git connections avoid an immediate duplicate read and refresh transports before use', async () => {
  const s = setup(), calls = [];
  try {
    bindFixture(s.root, { git: findGit() });
    const execute = (exe, args, options) => {
      calls.push(args);
      return runCommand(exe, args, { ...options, env: { ...options.env, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' } });
    };
    const connection = await repositoryConnection(s.root, { execute, branch: 'main' });
    const reads = () => calls.filter(args => args.includes('config') && args.includes('--null')).length;
    assert.equal(reads(), 1);
    s.native(['config', 'remote.origin.pushurl', 'git@github.com:upstream/repo.git']);
    await connection.verifyRemote();
    assert.equal(reads(), 2);
    assert.equal(connection.remote.push.url, 'git@github.com:upstream/repo.git');
    s.native(['config', 'remote.origin.pushurl', 'https://github.com/other/repo.git']);
    await assert.rejects(connection.verifyRemote(), /delivery_remote_changed/);
    assert.equal(reads(), 3);
  } finally { s.dispose(); }
});

test('remote selection follows target branch precedence and Git URL rewriting', async () => {
  const s = setup();
  try {
    s.native(['remote', 'add', 'fork', 'https://github.com/me/repo.git']);
    s.native(['config', 'branch.main.remote', 'origin']);
    s.native(['config', 'branch.main.merge', 'refs/heads/trunk']);
    s.native(['config', 'remote.pushDefault', 'fork']);
    let binding = await s.resolve();
    assert.equal(binding.fetch.name, 'origin'); assert.equal(binding.fetch.branch, 'trunk');
    assert.equal(binding.push.name, 'fork');
    s.native(['config', 'branch.main.pushRemote', 'origin']);
    assert.equal((await s.resolve()).push.name, 'origin');
    s.native(['config', 'url.git@github.com:.pushInsteadOf', 'https://github.com/']);
    assert.equal((await s.resolve()).push.url, 'git@github.com:upstream/repo.git');
    s.native(['config', 'remote.origin.pushurl', 'https://github.com/explicit/repo.git']);
    assert.equal((await s.resolve()).push.url, 'https://github.com/explicit/repo.git');
  } finally { s.dispose(); }
});

test('dedicated remote isolates multi-push defaults and invalid dedicated settings never fall back', async () => {
  const s = setup();
  try {
    s.native(['config', '--add', 'remote.origin.pushurl', 'https://github.com/a/repo']);
    s.native(['config', '--add', 'remote.origin.pushurl', 'https://github.com/b/repo']);
    await assert.rejects(s.resolve(), /remote_multiple_push_urls/);
    s.native(['remote', 'add', 'for.swaw.gidd', 'https://github.com/upstream/repo.git']);
    s.native(['config', 'remote.for.swaw.gidd.pushurl', 'git@github.com:me/repo.git']);
    const selected = await s.resolve();
    assert.equal(selected.selection, 'dedicated');
    assert.equal(selected.fetch.repository, 'https://github.com/upstream/repo');
    assert.equal(selected.push.repository, 'https://github.com/me/repo');
    s.native(['config', '--add', 'remote.for.swaw.gidd.url', 'https://github.com/extra/repo']);
    await assert.rejects(s.resolve(), /remote_dedicated_urls_invalid/);
    s.native(['config', '--unset-all', 'remote.for.swaw.gidd.url']);
    await assert.rejects(s.resolve(), /remote_dedicated_urls_invalid/);
  } finally { s.dispose(); }
});

test('flow endpoints override Git independently and the saved flow also works without a remote', async () => {
  const s = setup();
  try {
    s.native(['remote', 'add', 'for.swaw.gidd', 'https://github.com/a/repo.git']);
    s.native(['config', 'remote.for.swaw.gidd.pushurl', 'https://github.com/b/repo.git']);
    const fetch_url = 'https://github.com/source/repo.git', push_url = 'git@github.com:team/repo.git';
    const resolve = options => resolveRemoteBinding(s.git, s.root, 'main', options);
    assert.equal((await resolve({ fetch_url })).push.repository, 'https://github.com/b/repo');
    assert.equal((await resolve({ push_url })).fetch.repository, 'https://github.com/a/repo');
    s.native(['config', '--add', 'remote.for.swaw.gidd.pushurl', 'https://github.com/c/repo.git']);
    const git = { fetch_url, push_url, fetch_branch: 'trunk' };
    const binding = await resolve(git);
    assert.equal(binding.fetch.branch, 'trunk');
    assert.equal(binding.push.repository, 'https://github.com/team/repo');
    const record = { target_branch: 'main', flow: { git }, delivery: { remote: remoteIdentity(binding) } };
    s.native(['remote', 'remove', 'for.swaw.gidd']);
    s.native(['remote', 'remove', 'origin']);
    assert.deepEqual(await verifyRemoteBinding(s.git, s.root, record), binding);
    s.native(['config', 'url.https://github.com/wrong/.insteadOf', 'git@github.com:team/']);
    await assert.rejects(verifyRemoteBinding(s.git, s.root, record), /delivery_remote_changed/);
    assert.equal(s.native(['remote']), '');
  } finally { s.dispose(); }
});

test('chained insteadOf rules cannot silently change the repository after resolution', async () => {
  const s = setup();
  try {
    s.native(['remote', 'set-url', 'origin', 'alias:repo']);
    s.native(['config', 'url.https://github.com/team/.insteadOf', 'alias:']);
    assert.equal((await s.resolve()).fetch.repository, 'https://github.com/team/repo');
    s.native(['config', 'url.https://github.com/wrong/.insteadOf', 'https://github.com/team/']);
    await assert.rejects(s.resolve(), /delivery_remote_changed/);
  } finally { s.dispose(); }
});

test('contributions bind the upstream Issue independently of the push repository and local tracking', async () => {
  const s = setup();
  try {
    s.native(['config', 'branch.main.merge', 'refs/tags/ignore']);
    const mode = 'github-issue.pr-create', repository = 'Team/Project';
    const git = { fetch_url: 'git@github.com:team/project.git', push_url: 'https://github.com/me/fork.git' };
    const resolve = (options, name = repository) => resolveRemoteBinding(s.git, s.root, 'main', options, name);
    const binding = await resolve(git), remote = remoteIdentity(binding);
    assert.equal(remote.fetch.branch, 'main');
    assert.equal(remote.github, 'https://github.com/team/project');
    assert.equal(remoteTarget(binding).address, git.fetch_url);
    assert.equal(validRemoteBinding(remote, mode), true);
    assert.equal(validRemoteBinding(remote, 'github-issue.pr-merge'), false);
    assert.equal(validRemoteBinding({ ...remote, github: remote.push.repository }), false);
    const record = { target_branch: 'main', issue: 7, flow: { git, github: { repository } }, delivery: { mode, remote } };
    assert.equal(issueKey(record), remote.github + '/issues/7');
    assert.equal(configuredIssueRepository(record.flow), remote.github);
    assert.equal(configuredIssueRepository({ git }), remote.push.repository);
    assert.equal(configuredIssueRepository({ workspace: 'none' }), undefined);
    assert.deepEqual(await resolveTaskRemote(s.git, s.root, 'main', record.flow), binding);
    await assert.rejects(verifyRemoteBinding(s.git, s.root, { ...record, delivery: { mode } }), /delivery_remote_changed/);
    assert.deepEqual(await verifyRemoteBinding(s.git, s.root, record), binding);
    const legacy = await resolveRemoteBinding(s.git, s.root, 'main', { ...git, fetch_branch: 'main' });
    assert.equal(remoteTarget(legacy).address, git.push_url);
    assert.equal(sameRemoteBinding(remote, legacy), false);
    assert.equal(validRemoteBinding(remoteIdentity(legacy), mode), false);
    await assert.rejects(resolve(git, 'me/fork'), /delivery_repository_mismatch/);
    await assert.rejects(resolve({ ...git, push_url: 'git@enterprise.test:me/fork' }), /delivery_repository_mismatch/);
    await assert.rejects(resolve({ fetch_url: git.fetch_url }), /delivery_repository_mismatch/);
    await assert.rejects(resolve({ push_url: git.push_url }), /delivery_repository_mismatch/);
  } finally { s.dispose(); }
});

test('contribution checks compare fork roots, reject redirects and respect the Git credential provider', async () => {
  const upstream = 'https://github.com/team/project', push = 'https://github.com/me/fork';
  const remote = { github: upstream, push: { repository: push, url: push } };
  const calls = [], root = { full_name: 'Source/Project' };
  const base = { full_name: 'Team/Project', fork: true, source: root };
  const fork = { full_name: 'me/fork', fork: true, source: root, permissions: { push: false } };
  const call = async (tool, args) => {
    assert.equal(tool, 'gh');
    assert.deepEqual(args.slice(0, -1), ['api', '--hostname', 'github.com', '--method', 'GET']);
    calls.push(args.at(-1));
    return JSON.stringify(args.at(-1) === 'repos/team/project' ? base : fork);
  };
  await verifyContributionRepositories(remote, call, 'native');
  assert.deepEqual(calls, ['repos/team/project', 'repos/me/fork']);
  await assert.rejects(verifyContributionRepositories(remote, call, 'gh'), /delivery_push_permission_denied/);
  remote.push.url = 'git@github.com:me/fork.git';
  await verifyContributionRepositories(remote, call, 'gh');
  fork.source = { full_name: 'unrelated/project' };
  await assert.rejects(verifyContributionRepositories(remote, call), /delivery_fork_network_mismatch/);
  delete fork.source;
  await assert.rejects(verifyContributionRepositories(remote, call), /delivery_remote_response_invalid/);
  fork.full_name = 'renamed/fork';
  await assert.rejects(verifyContributionRepositories(remote, call), /delivery_repository_mismatch/);
  calls.length = 0;
  await verifyContributionRepositories({ github: upstream, push: { repository: upstream, url: upstream } }, call);
  assert.deepEqual(calls, ['repos/team/project']);
  const missing = async () => { throw new Error('worktree_remote_failed'); };
  await assert.rejects(verifyContributionRepositories(remote, missing), {
    message: 'delivery_repository_unavailable', details: { repository: upstream },
  });
});

test('contribution doctor checks only the selected repositories, upstream Issue and upstream branches', async t => {
  const s = installation(t);
  try {
    const draft = await contributionTask(s, { git: { fetch_branch: 'release/next' } });
    s.native(['branch', '-m', 'local-only']);
    const { calls, repositories, fetchBare, issues } = s.control;
    const diagnose = (offline = false) => doctor(s.target, { taskId: draft.task, execute: s.execute, offline });
    calls.length = 0;
    const local = await diagnose(true);
    assert.equal(local.status, 'local_ready', JSON.stringify(local));
    assert.equal(local.checks[0].details.repository, 'https://github.com/upstream/repo');
    assert.equal(local.checks[0].details.push_repository, 'https://github.com/test/repo');
    assert.ok(calls.every(args => !['auth', 'api', 'repo'].includes(args[0]) && !args.includes('ls-remote')));
    const missing = await diagnose();
    assert.equal(missing.status, 'needs_attention', JSON.stringify(missing));
    assert.equal(missing.checks.at(-1).details.request, 'repos/upstream/repo/branches/release%2Fnext');
    s.native(['update-ref', 'refs/heads/release/next', s.initial], fetchBare);
    calls.length = 0;
    const online = await diagnose();
    assert.equal(online.status, 'checks_passed', JSON.stringify(online));
    assert.equal(online.checks.at(-1).details.target_head, draft.upstreamHead);
    assert.equal(online.checks.at(-1).details.fetch_head, s.initial);
    assert.deepEqual(calls.filter(args => args[0] === 'api' && args[5] !== 'user').map(args => args.at(-1)),
      ['repos/upstream/repo', 'repos/test/repo', 'repos/upstream/repo/issues/7',
        'repos/upstream/repo/branches/main', 'repos/upstream/repo/branches/release%2Fnext']);
    issues.get(7).html_url = 'https://github.com/test/repo/issues/7';
    assert.equal((await diagnose()).checks.at(-1).details.code, 'issue_response_invalid');
    repositories.get('test/repo').source.full_name = 'someone/other';
    assert.equal((await diagnose()).checks.at(-1).details.code, 'delivery_fork_network_mismatch');
  } finally { await s.dispose(); }
});

test('records pin repositories and fetch branch while aliases, transport and working defaults may change', async () => {
  const s = setup();
  try {
    const remote = remoteIdentity(await s.resolve()), record = { target_branch: 'main', branch: 'gidd-issue-1', delivery: { remote } };
    assert.equal(validRemoteBinding(remote), true);
    assert.equal(validRemoteBinding(await s.resolve()), false);
    await verifyRemoteBinding(s.git, s.root, record);
    s.native(['config', 'branch.main.remote', 'origin']); // equivalent explicit default
    await verifyRemoteBinding(s.git, s.root, record);
    s.native(['remote', 'add', 'other', 'https://github.com/other/repo']);
    s.native(['config', 'branch.gidd-issue-1.pushRemote', 'other']);
    await verifyRemoteBinding(s.git, s.root, record);
    s.native(['config', '--unset', 'branch.gidd-issue-1.pushRemote']);
    s.native(['config', 'remote.origin.pushurl', 'git@github.com:upstream/repo.git']);
    assert.equal((await verifyRemoteBinding(s.git, s.root, record)).push.url, 'git@github.com:upstream/repo.git');
    s.native(['remote', 'rename', 'origin', 'renamed']);
    await verifyRemoteBinding(s.git, s.root, record);
    s.native(['remote', 'add', 'for.swaw.gidd', 'https://github.com/upstream/repo.git']);
    await verifyRemoteBinding(s.git, s.root, record);
    s.native(['config', 'branch.main.merge', 'refs/heads/other']);
    await assert.rejects(verifyRemoteBinding(s.git, s.root, record), /delivery_remote_changed/);
    s.native(['config', '--unset', 'branch.main.merge']);
    s.native(['config', 'remote.for.swaw.gidd.pushurl', 'https://github.com/other/repo']);
    await assert.rejects(verifyRemoteBinding(s.git, s.root, record), /delivery_remote_changed/);
  } finally { s.dispose(); }
});
