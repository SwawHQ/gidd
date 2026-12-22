import { test } from 'node:test';
import { newCreatePending, saveCreatePending } from '../skills/gidd/scripts.js/shared/create-pending.mjs';
import { doctor } from '../skills/gidd/scripts.js/commands/doctor/index.mjs';
import { executeTaskOperation } from '../skills/gidd/scripts.js/operations/task.mjs';
import { runCommand } from '../skills/gidd/scripts.js/shared/process.mjs';
import { saveTask } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { fixtureFlow } from './support/task-flow.mjs';
import { assert, fixture, initializeDataFixture, join, write, hash, findGit, run, ok, snapshot, toolsRoot, readFileSync, repo } from './support/helpers.mjs';

const accountId = 'tool.gh.account..online';
const flowId = 'folder.gidd.flow';
const accessId = 'folder.git.remote..online';
const endpoint = 'https://github.com/test/repo';

function setup(root, responses = {}) {
  const git = findGit(), gh = join(root, 'bin/gh.exe'), target = join(root, 'project');
  const gitRun = args => ok(run(git, ['-C', target, ...args]));
  ok(run(git, ['init', '-q', '-b', 'main', target]));
  gitRun(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'start']);
  initializeDataFixture(target);
  const path = target + '.gidd';
  write(join(toolsRoot(root), 'tool-bindings.json'), JSON.stringify({
    schema: 'gidd.tool-bindings/v1', platform: 'windows-x64',
    tools: { git: { path: git, source: 'path', version: gitRun(['--version']).stdout.match(/\d+\.\d+\.\d+/)[0] },
      gh: { path: gh, source: 'path', version: '2.98.0' } },
  }));
  const calls = [];
  const success = text => ({ ok: true, text });
  async function execute(exe, args, options) {
    if (exe === git) {
      if (args.includes('ls-remote')) assert.ok(args.includes('--get-url'), 'No network Git probes');
      return runCommand(exe, args, options);
    }
    assert.equal(exe, gh);
    calls.push(args);
    switch (args[0]) {
      case '--version': return success('gh version 2.98.0');
      case 'auth':
        assert.equal(args[1], 'token');
        assert.equal(options.env.GH_TOKEN, undefined);
        assert.equal(options.env.GH_ENTERPRISE_TOKEN, undefined);
        assert.equal(options.env.GH_CONFIG_DIR, join(root, 'caller'));
        return responses.auth ?? success(args.includes('--user') ? 'named-secret' : 'default-secret');
      case 'api': return responses.api ?? success(options.env.GH_TOKEN === 'named-secret' ? 'Named' : 'Default');
      case 'repo': return success(JSON.stringify({ url: endpoint }));
      default: assert.fail('Unexpected gh invocation');
    }
  }
  process.env.GH_CONFIG_DIR = join(root, 'caller');
  const diagnose = async (taskId, options) => {
    calls.length = 0;
    const before = snapshot(path);
    const result = await doctor(target, { taskId, execute, lang: 'en', ...options });
    assert.deepEqual(snapshot(path), before);
    assert.equal(result.task, taskId);
    assert.doesNotMatch(JSON.stringify(result), /-secret/);
    return result;
  };
  const put = (id, flow) => write(join(path, 'tasks', id, 'flow.toml'), flow ? stringify(flow) : '');
  const authorize = taskId => executeTaskOperation(target, { action: 'gh.auth', taskId }, { execute, cwd: target });
  return { target, path, calls, gitRun, diagnose, authorize, put };
}

test('task doctor checks only the selected flow and never asks gh about a local task', { timeout: 90000 }, async () => {
  const f = fixture();
  try {
    const { target, put, diagnose, calls, gitRun } = setup(f.root);
    put('001');
    const blank = await diagnose('001');
    assert.equal(blank.status, 'needs_attention');
    assert.equal(blank.checks[0].details.problem, 'empty');
    assert.equal((await diagnose('002')).checks[0].details.code, 'task_required');
    put('002', fixtureFlow(target, 'local-issue.commit'));
    const local = await diagnose('002');
    assert.equal(local.status, 'checks_passed', JSON.stringify(local));
    assert.equal(local.hint, 'No local errors found.');
    assert.deepEqual(local.checks.map(item => item.id), [flowId]);
    assert.deepEqual(calls, []);
    const publication = fixtureFlow(target, 'github-issue.publish');
    publication.github.repository = 'community/project';
    put('004', publication);
    const result = await diagnose('004', { offline: true });
    assert.equal(result.checks[0].details.repository, 'https://github.com/community/project', JSON.stringify(result));
    assert.equal(result.checks[0].details.target_branch, undefined);
    put('003', fixtureFlow(target, 'local-issue.merge-push'));
    assert.equal((await diagnose('003')).status, 'needs_attention');
    gitRun(['remote', 'add', 'origin', endpoint]);
    const push = await diagnose('003');
    assert.match(push.hint, /Push permission is not checked/);
    assert.equal(push.checks[0].details.push_branch, 'main', JSON.stringify(push));
    assert.deepEqual(calls, []);
  } finally { f.dispose(); }
});

test('task doctor checks the flow identity, honors offline and disabled probes, and detects a changed gh default', { timeout: 90000 }, async () => {
  const f = fixture();
  try {
    const { target, path, put, diagnose, calls, gitRun } = setup(f.root);
    gitRun(['remote', 'add', 'origin', endpoint]);
    const mode = 'github-issue.commit-push', named = fixtureFlow(target, mode);
    named.github.account = 'Named';
    put('001', named);
    const offline = await diagnose('001', { offline: true });
    assert.equal(offline.status, 'local_ready', JSON.stringify(offline));
    assert.equal(offline.checks[0].details.account, 'Named');
    assert.equal(offline.checks[0].details.credential_provider, 'native');
    assert.equal(offline.checks[0].details.fetch_protocol, 'https');
    assert.equal(offline.checks[0].details.push_protocol, 'https');
    assert.doesNotMatch(JSON.stringify(offline), /\.gh\.auth/);
    assert.deepEqual(calls, []);
    process.env.GH_TOKEN = 'caller-secret';
    const online = await diagnose('001');
    assert.deepEqual(online.checks.map(item => item.id), [flowId, accountId, accessId]);
    assert.equal(online.status, 'checks_passed', JSON.stringify(online));
    assert.equal(online.checks[1].details.source, 'flow');
    assert.equal(online.checks[1].details.actual, 'Named');
    assert.equal(calls.filter(args => args[0] === 'repo').length, 1);
    const catalogPath = join(f.root, 'doctor.toml');
    const catalog = readFileSync(join(repo, 'skills/gidd/references/doctor.toml'), 'utf8').replaceAll('\r\n', '\n');
    for (const id of [flowId, 'tool.gh', accountId, 'folder.git.remote']) {
      const section = '[checks."' + id + '"]\n';
      write(catalogPath, catalog.replace(section + 'enabled = true', section + 'enabled = false'));
      const disabled = await diagnose('001', { catalogPath });
      assert.equal(disabled.status, 'checks_incomplete', id);
      assert.doesNotMatch(JSON.stringify(disabled), /\.gh\.auth/);
      assert.deepEqual(calls, []);
    }
    const flow = fixtureFlow(target, mode);
    put('002', flow);
    const defaultResult = await diagnose('002');
    assert.equal(defaultResult.checks[1].details.source, 'gh_default');
    assert.equal(defaultResult.checks[1].details.actual, 'Default');
    assert.ok(!calls.some(args => args[0] === 'auth'));
    const remote = { fetch: { repository: endpoint, branch: 'main' }, push: { repository: endpoint } };
    saveTask({ path, initialized: true }, { schema: 'gidd.task/v1', target_branch: 'main', issue: 2,
      github_account: 'Original', flow, delivery: { mode, remote } });
    const mismatch = await diagnose('002');
    assert.equal(mismatch.checks[1].details.code, 'unexpected_account', JSON.stringify(mismatch));
    assert.equal(mismatch.checks[1].details.recorded, 'Original');
    assert.equal(mismatch.checks[1].details.expected, 'Original');
    assert.equal(mismatch.checks[1].details.actual, 'Default');
    assert.equal(mismatch.checks[1].details.inherited, true);
    assert.match(mismatch.checks[1].hint, /Original.*github\.com.*environment token.*Default.*gidd 002\.doctor/);
    assert.doesNotMatch(mismatch.checks[1].hint, /auth switch|auth login|\.gh\.auth/);
    assert.equal(mismatch.checks[1].commands, undefined);
    assert.equal(mismatch.checks[2].blocked_by, accountId);
    assert.ok(!calls.some(args => args[0] === 'repo'));
    put('002', named);
    assert.equal((await diagnose('002')).checks[0].details.problem, 'flow_hash_mismatch');
    assert.deepEqual(calls, []);
  } finally { f.dispose(); }
});

test('task doctor suggests interactive login only for missing credentials on the task host', { timeout: 90000 }, async () => {
  const f = fixture();
  try {
    const failed = { ok: false, reason: 'command_failed', text: 'private-secret' };
    const responses = { auth: failed };
    const { target, put, diagnose, calls, gitRun } = setup(f.root, responses);
    gitRun(['remote', 'add', 'origin', 'https://github.example.test/test/repo']);
    gitRun(['remote', 'set-url', '--push', 'origin', 'git@github.example.test:test/repo.git']);
    const flow = fixtureFlow(target);
    flow.git.credential_provider = 'gh';
    put('001', flow);
    flow.github.account = 'Named';
    put('002', flow);
    for (const [id, lang, pattern] of [
      ['001', 'zh', /gh 默认账号/], ['001', 'en', /default gh account/],
      ['002', 'zh', /账号 Named/], ['002', 'en', /for Named/],
    ]) {
      const result = await diagnose(id, { lang });
      const [local, account, remote] = result.checks;
      assert.equal(local.details.credential_provider, 'gh');
      assert.equal(local.details.fetch_protocol, 'https');
      assert.equal(local.details.push_protocol, 'ssh');
      assert.match(result.hint, /Push permission is not checked|未检查推送权限/);
      assert.equal(account.details.code, 'account_token_unavailable');
      assert.equal(account.details.hostname, 'github.example.test');
      assert.equal(account.details.expected, id === '002' ? 'Named' : undefined);
      assert.match(account.hint, pattern);
      assert.match(account.hint, /github\.example\.test/);
      assert.ok(account.hint.includes('gidd ' + id + '.gh.auth'));
      assert.ok(account.hint.includes('gidd ' + id + '.doctor'));
      assert.deepEqual(account.commands, [{ executable: join(repo, 'skills/gidd/gidd.cmd'), args: [id + '.gh.auth'] }]);
      assert.equal(remote.blocked_by, accountId);
      assert.deepEqual(calls, [['--version'], ['auth', 'token', '--hostname', 'github.example.test',
        ...(id === '002' ? ['--user', 'Named'] : [])]]);
    }
    delete responses.auth;
    responses.api = { ok: true, text: 'Other' };
    const wrong = (await diagnose('002', { lang: 'zh' })).checks[1];
    assert.equal(wrong.details.code, 'unexpected_account');
    assert.match(wrong.hint, /github\.example\.test.*Named.*Other.*github\.account.*gidd 002\.doctor/);
    assert.doesNotMatch(wrong.hint, /auth switch|auth login|\.gh\.auth/);
    assert.equal(wrong.commands, undefined);
    responses.api = failed;
    const network = (await diagnose('002')).checks[1];
    assert.equal(network.details.code, 'command_failed');
    assert.match(network.hint, /connectivity/);
    assert.doesNotMatch(network.hint, /auth login|\.gh\.auth/);
    assert.equal(network.commands, undefined);
  } finally { f.dispose(); }
});

function setupPending(root, responses) {
  const context = setup(root, responses);
  const { target, path, put, gitRun } = context;
  const mode = 'github-issue.commit-push', flow = fixtureFlow(target, mode);
  const remote = { fetch: { repository: endpoint, branch: 'main' }, push: { repository: endpoint } };
  gitRun(['remote', 'add', 'origin', endpoint]);
  put('001', flow);
  const source = join(path, 'tasks/001/flow.toml'), file = join(path, 'tasks/001/issue.md');
  const draft = '# Example\n\nBody';
  write(file, draft);
  const pending = newCreatePending(source, hash(source),
    { schema: 'gidd.task/v1', target_branch: 'main', github_account: 'Original', flow, delivery: { mode, remote } },
    readFileSync(source, 'utf8'), { title: 'Example', body: 'Body', hash: hash(file) });
  return { ...context, pending, file, draft };
}

test('task doctor and gh.auth verify a pending Issue without a number in the flow', { timeout: 90000 }, async () => {
  const f = fixture();
  try {
    const { path, diagnose, authorize, calls, gitRun, pending, file, draft } = setupPending(f.root);
    for (const [phase, revised] of [['planned', false], ['created', false], ['created', true]]) {
      pending.phase = phase;
      if (phase === 'created') pending.task.issue = 11;
      // A comment changes the snapshot but cannot undo a confirmed POST.
      if (revised) write(pending.source, pending.flow_text + '\n# revised\n');
      saveCreatePending({ path }, pending);
      const mismatch = await diagnose('001');
      assert.equal(mismatch.checks[1].details.code, 'unexpected_account', phase);
      assert.equal(mismatch.checks[1].details.recorded, 'Original');
      await assert.rejects(authorize('001'), /unexpected_account/);
      gitRun(['remote', 'set-url', 'origin', endpoint + '-changed']);
      assert.equal((await diagnose('001')).checks[0].details.code, 'delivery_remote_changed', phase);
      await assert.rejects(authorize('001'), /delivery_remote_changed/);
      assert.deepEqual(calls, []);
      if (phase === 'planned') {
        write(file, draft + ' revised');
        assert.equal((await authorize('001')).github.account, 'Default');
        write(file, draft);
        write(pending.source, pending.flow_text + '\n# revised\n');
        assert.equal((await authorize('001')).github.account, 'Default');
        write(pending.source, pending.flow_text);
      }
      gitRun(['remote', 'set-url', 'origin', endpoint]);
    }
    gitRun(['switch', '-c', 'other']);
    assert.equal((await diagnose('001')).checks[0].details.field, 'target.branch');
    await assert.rejects(authorize('001'), /task_flow_invalid/);
    assert.deepEqual(calls, []);
  } finally { f.dispose(); }
});

test('task doctor rejects a local flow only for the task with an interrupted Issue request', { timeout: 90000 }, async () => {
  const f = fixture();
  try {
    const { target, path, put, diagnose, authorize, calls, pending } = setupPending(f.root);
    pending.phase = 'creating';
    saveCreatePending({ path }, pending);
    const local = fixtureFlow(target, 'local-issue.commit');
    put('001', local);
    put('002', local);
    for (const offline of [true, false]) {
      const report = await diagnose('001', { offline });
      assert.equal(report.status, 'needs_attention');
      assert.equal(report.checks[0].details.code, 'issue_binding_mismatch');
      assert.match(report.checks[0].hint, /create-pending\.json/);
      assert.deepEqual(calls, []);
    }
    await assert.rejects(authorize('001'), /issue_binding_mismatch/);
    assert.deepEqual(calls, []);
    assert.equal((await diagnose('002')).status, 'checks_passed');
    assert.deepEqual(calls, []);
  } finally { f.dispose(); }
});

test('task doctor checks the login recorded before an interrupted Issue request and respects the data lock', { timeout: 90000 }, async () => {
  const f = fixture();
  try {
    const responses = {};
    const { path, diagnose, calls, pending } = setupPending(f.root, responses);
    pending.phase = 'creating';
    saveCreatePending({ path }, pending);
    const mismatch = await diagnose('001');
    assert.equal(mismatch.checks[1].details.code, 'unexpected_account');
    assert.equal(mismatch.checks[1].details.recorded, 'Original');
    assert.match(mismatch.checks[1].hint, /Original.*github\.com.*Default.*other tasks.*auth switch --hostname github\.com --user Original/);
    assert.doesNotMatch(mismatch.checks[1].hint, /auth login|\.gh\.auth/);
    assert.equal(mismatch.checks[1].commands, undefined);
    assert.ok(!calls.some(args => args[0] === 'repo'));
    responses.auth = { ok: false, reason: 'command_failed', text: 'private-secret' };
    const missing = (await diagnose('001')).checks[1];
    assert.equal(missing.details.expected, 'Original');
    assert.match(missing.hint, /Original.*github\.com.*gidd 001\.gh\.auth.*gidd 001\.doctor/);
    assert.deepEqual(missing.commands[0].args, ['001.gh.auth']);
    assert.deepEqual(calls.at(-1), ['auth', 'token', '--hostname', 'github.com']);
    write(join(path, '.lock/owner.json'), '{}');
    const locked = await diagnose('001');
    assert.equal(locked.checks[0].details.code, 'data_locked');
    assert.deepEqual(calls, []);
  } finally { f.dispose(); }
});
