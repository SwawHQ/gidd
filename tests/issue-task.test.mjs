import { fixtureContract } from './support/task-contract.mjs';
import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { test } from 'node:test';
import { repositoryCommandContext } from '../skills/gidd/scripts.js/shared/repository-command.mjs';
import { parseIssueTaskArguments, issueTaskCommand } from '../skills/gidd/scripts.js/commands/issue-task/index.mjs';
import { repositoryConnection } from '../skills/gidd/scripts.js/shared/repository-remote.mjs';
import { runCommand } from '../skills/gidd/scripts.js/shared/process.mjs';
import { doctor } from '../skills/gidd/scripts.js/commands/doctor/index.mjs';
import { readTasks, validTask } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { assert, existsSync, join, readFileSync, until, write } from './support/helpers.mjs';
import { installation, noPreparedResources } from './support/issue-task.mjs';

test('task commands reuse fresh storage paths and refresh supplied contexts', async (t) => {
  const s = installation(t);
  let context;
  try {
    await s.command('workspace', ['1']);
    const commonRead = args => args.slice(2).join(' ') === 'rev-parse --path-format=absolute --git-common-dir';
    s.control.calls.length = 0;
    assert.equal((await s.command('status', ['1'])).issue.number, 1);
    assert.equal(s.control.calls.filter(commonRead).length, 2, 'Only the reads before and after the storage lock are needed');
    context = await s.track(repositoryCommandContext(s.target, { execute: s.execute, signal: s.signal, cwd: s.target }));
    s.control.calls.length = 0;
    s.control.intercept = (exe, args) => commonRead(args) ? { ok: false, reason: 'command_failed', text: '' } : undefined;
    await assert.rejects(s.track(issueTaskCommand(s.target, { action: 'status', issue: '1' }, {
      execute: s.execute, signal: s.signal, cwd: s.target, context,
    })), /delivery_git_failed/);
    assert.equal(s.control.calls.filter(commonRead).length, 1);
  } finally { context?.lease.release(); await s.dispose(); }
});

test('account verification still rejects a concurrent delivery repository change', async (t) => {
  const s = installation(t);
  let changed = false;
  try {
    s.control.intercept = (exe, args) => {
      if (exe === process.execPath && args[0] === 'api' && args.includes('user')) {
        changed = true;
        s.native(['config', 'remote.origin.url', 'https://github.com/test/other.git']);
      }
    };
    await assert.rejects(s.track(repositoryConnection(s.target, {
      execute: s.execute, signal: s.signal, github: true, branch: 'main',
    })), /delivery_remote_changed/);
    assert.equal(changed, true);
  } finally { await s.dispose(); }
});

test('task fixture cancels active commands and waits before deleting their files', async () => {
  for (const origin of ['test', 'dispose']) {
    const parent = new AbortController(), s = installation({ signal: parent.signal });
    let started = false, settled = false;
    try {
      s.control.intercept = (exe, args, { signal }) => new Promise(resolve => {
        started = true;
        signal.addEventListener('abort', () => setTimeout(() => {
          assert.equal(existsSync(s.root), true, 'Pending commands still own their files');
          settled = true;
          resolve({ ok: false, reason: 'cancelled', text: '' });
        }, 25), { once: true });
      });
      const command = s.command('workspace', ['2']);
      const rejected = assert.rejects(command, { name: 'AbortError' });
      await until(() => started);
      if (origin === 'test') parent.abort();
      const closing = s.dispose();
      assert.equal(existsSync(s.root), true);
      await rejected;
      await closing;
      assert.equal(settled, true);
      assert.equal(existsSync(s.root), false);
      assert.throws(() => s.invoke('status', ['2']), { name: 'AbortError' });
    } finally { await s.dispose(); }
  }
});

test('task records require delivery and reject the retired field', () => {
  const contract = fixtureContract('D:/repo');
  const task = { schema: 'gidd.task/v1', issue: 7, target_branch: 'main', contract, github_account: 'Fixture',
    delivery: { mode: 'github-issue.commit-push', remote: { fetch: { repository: 'https://github.com/test/repo', branch: 'main' },
      push: { repository: 'https://github.com/test/repo' } } } };
  assert.equal(validTask(task), true);
  const { contract: savedContract, ...withoutContract } = task;
  assert.equal(validTask({ ...withoutContract, flow: savedContract }), false);
  assert.equal(validTask({ ...task, flow: savedContract }), false);
  assert.equal(validTask({ ...withoutContract, spec: savedContract }), false);
  assert.equal(validTask({ ...task, spec: savedContract }), false);
  const { delivery, ...fields } = task;
  assert.equal(validTask({ ...fields, workflow: delivery }), false);
  assert.equal(validTask({ ...task, workflow: delivery }), false);
});

test('a named task uses the caller gh configuration and ignores environment tokens in a linked worktree', async (t) => {
  const s = installation(t);
  try {
    process.env.GH_CONFIG_DIR = join(s.root, 'caller gh');
    process.env.GITHUB_TOKEN = 'ignored-token';
    const file = join(s.root, 'named', 'contract.toml');
    const contract = fixtureContract(s.target, 'github-issue.merge-push', { number: 8 });
    contract.github.account = 'Tester';
    write(file, stringify(contract));
    const prepared = await s.prepareContract(file);
    const state = join(s.target + '.gidd', 'tasks', s.taskId(8), 'state.json'), before = readFileSync(state, 'utf8');
    assert.equal(prepared.github_account, 'tester');
    assert.doesNotMatch(before, /fixture-token|ignored-token/);
    s.native(['remote', 'add', 'other', 'https://github.example.test/other/repo']);
    s.native(['config', 'branch.gidd-issue-8.pushRemote', 'other']);
    const configBefore = readFileSync(join(s.target, '.git/config'), 'utf8');
    s.control.calls.length = 0;
    await s.invoke('issue.compare', ['8'], prepared.workspace.path);
    assert.deepEqual(s.control.calls.filter(args => args[0] === 'auth'),
      [['auth', 'token', '--hostname', 'github.com', '--user', 'Tester']]);
    assert.equal(existsSync(join(s.target + '.gidd', 'gh')), false);
    assert.equal(readFileSync(state, 'utf8'), before);
    assert.equal(readFileSync(join(s.target, '.git/config'), 'utf8'), configBefore);
  } finally { await s.dispose(); }
});

test('gh HTTPS transports reuse only the verified caller token for the selected host', async t => {
  const s = installation(t);
  try {
    process.env.GITHUB_TOKEN = 'caller-cloud';
    process.env.GITHUB_ENTERPRISE_TOKEN = 'caller-enterprise';
    process.env.GH_HOST = 'github.example.test';
    for (const [host, name, token] of [['github.com', 'GH_TOKEN', 'caller-cloud'],
      ['github.example.test', 'GH_ENTERPRISE_TOKEN', 'caller-enterprise']]) {
      const repository = 'https://' + host + '/test/repo';
      s.native(['remote', 'set-url', 'origin', repository + '.git']);
      const record = { contract: { git: { credential_provider: 'gh' } }, github_account: 'Tester',
        target_branch: 'main', delivery: { remote: { fetch: { repository, branch: 'main' }, push: { repository } } } };
      let verified = false, filled = false;
      s.control.intercept = async (exe, args, { env }) => {
        const tokenKeys = Object.keys(env).filter(key => /^(GH|GITHUB)(_ENTERPRISE)?_TOKEN$/i.test(key));
        if (exe !== process.execPath && !args.includes('ls-remote')) {
          assert.deepEqual(tokenKeys, []);
          return;
        }
        assert.deepEqual(tokenKeys, [name]);
        assert.equal(env[name], token);
        assert.ok(!args.join(' ').includes(token));
        if (exe === process.execPath) {
          assert.ok(args[0] === 'api' && args.includes('user'));
          verified = true;
          return { ok: true, text: s.control.account ?? 'tester' };
        }
        assert.ok(verified);
        const result = await runCommand(s.git, [...args.slice(0, args.indexOf('-C')), 'credential', 'fill'],
          { cwd: s.root, env, input: 'protocol=https\nhost=' + host + '\n\n', signal: s.signal });
        assert.equal(result.ok, true);
        assert.match(result.text, /username=tester/);
        assert.ok(result.text.includes('password=' + token));
        filled = true;
        return { ok: true, text: '' };
      };
      const connect = () => repositoryConnection(s.target, { record, execute: s.execute, signal: s.signal });
      if (name === 'GH_ENTERPRISE_TOKEN') {
        process.env.GH_HOST = 'gh.company.test';
        await assert.rejects((await connect()).branchHead('main'), /enterprise_token_host_mismatch/);
        assert.equal(verified, false);
        assert.equal(filled, false);
        process.env.GH_HOST = host;
      }
      assert.equal(await (await connect()).branchHead('main'), null);
      assert.ok(filled);
      filled = false;
      s.control.account = 'another';
      await assert.rejects((await connect()).branchHead('main'), /unexpected_account/);
      assert.equal(filled, false);
      s.control.account = undefined;
    }
  } finally { await s.dispose(); }
});

test('doctor and offline resume reject changed bindings while explicit equivalent defaults remain valid', async (t) => {
  const s = installation(t);
  try {
    await s.command('workspace', ['1']);
    s.native(['config', 'branch.main.remote', 'origin']);
    await s.command('status', ['1']);
    let report = await s.track(doctor(s.target, { offline: true }));
    assert.equal(report.checks.find(row => row.id === 'folder.gidd.remote').status, 'ready');
    s.native(['remote', 'add', 'for.swaw.gidd', 'https://github.com/test/elsewhere.git']);
    await assert.rejects(s.command('status', ['1']), /delivery_remote_changed/);
    report = await s.track(doctor(s.target, { offline: true }));
    const changed = report.checks.find(row => row.id === 'folder.gidd.remote');
    assert.equal(changed.status, 'invalid');
    assert.equal(changed.details.issues[0].issue, 1);
  } finally { await s.dispose(); }
});

test('registered Issues detect remote changes before use and unprepared cleanup remains local', async (t) => {
  const s = installation(t);
  try {
    s.select('github-issue.commit-push');
    await s.register('1');
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/other.git']);
    s.control.calls.length = 0;
    await assert.rejects(s.invoke('status', ['1']), /delivery_remote_changed/);
    await assert.rejects(s.invoke('workspace', ['1']), /delivery_remote_changed/);
    assert.ok(s.control.calls.every(args => !args.includes('api') && !args.includes('auth')));
    const result = await s.track(doctor(s.target, { offline: true }));
    assert.equal(result.checks.find(check => check.id === 'folder.gidd.remote').status, 'invalid');
    await noPreparedResources(s, s.initial);
    s.control.calls.length = 0;
    assert.equal((await s.invoke('cleanup', ['1'])).registration_removed, true);
    assert.equal(readTasks({ path: s.target + '.gidd' }).length, 0);
    assert.ok(s.control.calls.every(args => !args.some(arg => ['api', 'auth', 'push', 'fetch', 'ls-remote'].includes(arg))));
    assert.equal(s.control.issues.get(1).state, 'open');
  } finally { await s.dispose(); }
});

test('changing the delivery repository cannot replace a local Issue with the same number', async (t) => {
  const s = installation(t);
  try {
    s.select('github-issue.commit-push');
    const first = await s.register('1');
    const path = join(s.target + '.gidd', 'tasks/001/state.json');
    const original = readFileSync(path, 'utf8');
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/another.git']);
    s.control.issues.get(1).html_url = 'https://github.com/test/another/issues/1';
    await assert.rejects(s.invoke('status', ['1']), /delivery_remote_changed/);
    await assert.rejects(s.invoke('workspace', ['1']), /delivery_remote_changed/);
    assert.equal(readFileSync(path, 'utf8'), original);
    assert.equal(first.issue.url, 'https://github.com/test/repo/issues/1');
    await s.invoke('cleanup', ['1']);
    assert.equal((await s.create('1')).issue.url, 'https://github.com/test/another/issues/1');
  } finally { await s.dispose(); }
});

test('released worktree evidence does not become the workspace of a newly registered Issue', async (t) => {
  const s = installation(t);
  try {
    const first = await s.command('workspace', ['2']);
    await s.command('cleanup', ['2']);
    s.select('github-issue.merge-push');
    await s.create('2');
    assert.equal((await s.invoke('status', ['2'])).workspace.state, 'assigned');
    const second = await s.invoke('status', ['2']);
    assert.equal(second.workspace.path, first.workspace.path);
  } finally { await s.dispose(); }
});

test('Issue task routes accept numbered commands and reject other command domains', () => {
  assert.throws(() => parseIssueTaskArguments('007.workspace', []), /invalid_arguments/);
  assert.deepEqual(parseIssueTaskArguments('007', []), { action: 'status', taskId: '007', args: [] });
  assert.equal(parseIssueTaskArguments('1000.steps', []).taskId, '1000');
  for (const flag of ['--merge', '--squash', '--rebase'])
    assert.throws(() => parseIssueTaskArguments('007.merge', [flag]), /invalid_arguments/);
  assert.throws(() => parseIssueTaskArguments('007.merge', ['--restart']), /invalid_arguments/);
  assert.throws(() => parseIssueTaskArguments('007.merge', ['--restart', '--restart']), /invalid_arguments/);
  assert.deepEqual(parseIssueTaskArguments('007.close-issue', []), { action: 'close-issue', taskId: '007', args: [] });
  for (const reason of ['completed', 'not_planned'])
    assert.equal(parseIssueTaskArguments('007.close-issue', ['--reason', reason]).closeReason, reason);
  for (const args of [['--reason'], ['not_planned'], ['--reason', ''], ['--reason', 'duplicate'],
    ['--reason', 'not_planned', '--reason', 'completed'], ['--reason', 'completed', 'extra']])
    assert.throws(() => parseIssueTaskArguments('007.close-issue', args), /invalid_arguments/);
  assert.throws(() => parseIssueTaskArguments('007.cleanup', ['--reason', 'not_planned']), /invalid_arguments/);
  for (const action of ['workspace', 'push', 'merge', 'target-sync', 'close-issue', 'cleanup', 'policy.set'])
    for (const number of ['000', '0001', '7', 'L1', '0', '-1', '01', '9007199254740992', 'main', 'D:/repo'])
      assert.throws(() => parseIssueTaskArguments(number + '.' + action, []), /invalid_arguments/);
  for (const [route, args] of [
    ['issue', ['--file', 'draft']], ['gh.auth', []], ['task', ['unexpected']],
    ['007.policy', ['--lang', '']], ['007.policy', ['--lang', '--lang']], ['007.policy', ['--lang']],
    ['007.workspace', ['--resume']], ['007.workspace', ['--file', 'draft']],
    ['007.workspace', ['--policy', '00/00', '--policy', '01/00']], ['007.workspace', ['--policy', '--bad']],
    ['007', ['--policy']], ['007', ['--policy', '--bad']], ['007.push', ['8']], ['007.policy.set', []], ['007.policy.set', ['00/00', '01/00']],
    ['007.merge', ['--squash', '--rebase']], ['007.merge', ['--rebase', '--message', 'title']],
    ['007.unknown', []], ['workflow.gh.auth', []], ['workflow.issue', ['7']], ['workflow.workspace', ['7']],
  ]) assert.throws(() => parseIssueTaskArguments(route, args), /invalid_arguments/);
});

test('a changed default login blocks remote actions without selecting credentials by recorded login', async (t) => {
  const s = installation(t);
  try {
    const registered = await s.command('workspace', ['8', 'github-issue.merge-push']);
    assert.equal(registered.github_account, 'tester');
    const state = join(s.target + '.gidd', 'tasks', s.taskId(8), 'state.json'), original = readFileSync(state, 'utf8');
    s.control.account = 'another';
    const second = await s.create('3', 'github-issue.pr-merge');
    assert.equal(second.github_account, 'another');
    assert.equal(readFileSync(state, 'utf8'), original);
    assert.equal((await s.invoke('status', ['8'])).github_account, 'tester');
    s.control.calls.length = 0;
    const plan = await s.invoke('steps', ['8']);
    assert.deepEqual(plan.github, { source: 'gh_default', recorded_account: 'tester', hint: plan.github.hint });
    assert.deepEqual(plan.git, { credential_provider: 'native' });
    assert.ok(!s.control.calls.some(args => ['auth', 'api'].includes(args[0])));
    const prepared = await s.command('workspace', ['8']);
    assert.equal(prepared.workspace.delivery_mode, 'github-issue.merge-push');
    assert.ok(s.control.calls.every(args => args[0] !== 'auth'));
    await assert.rejects(s.command('close-issue', ['8']), /unexpected_account/);
    assert.deepEqual(s.control.calls.filter(args => args[0] === 'auth'), [['auth', 'token', '--hostname', 'github.com']]);
    assert.ok(s.control.calls.every(args => args[0] !== 'api' || args.includes('user')));
    assert.equal(JSON.parse(readFileSync(state)).github_account, 'tester');
    s.control.account = 'TESTER';
    assert.equal((await s.invoke('issue.compare', ['8'])).issue_sync.status, 'equal');
    await s.command('cleanup', ['8']);
  } finally { await s.dispose(); }
});

test('resume and local merge remain offline while publication requires current Issue access', async (t) => {
  const s = installation(t);
  try {
    const a = await s.command('workspace', ['8']);
    const head = s.change(a.workspace.path);
    const issue = s.control.issues.get(8), originalBody = issue.body;
    issue.body = 'Change the target and delivery mode';
    write(s.config, 'invalid TOML');
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    const originalBindings = JSON.stringify(bindings);
    delete bindings.tools.gh; write(s.binding, JSON.stringify(bindings));
    s.control.intercept = (exe, args) => {
      assert.notEqual(exe, process.execPath, 'Existing tasks must not invoke gh for local actions');
      assert.ok(!args.some(arg => ['ls-remote', 'fetch', 'push'].includes(arg)), 'Resume and local merge must stay offline');
    };
    s.control.calls.length = 0;
    const resumed = await s.command('status', ['8']);
    assert.equal(resumed.workspace.delivery_mode, 'github-issue.merge-push'); assert.equal(resumed.target.branch, 'main');
    assert.equal(resumed.workspace.branch, 'gidd-issue-8');
    assert.equal((await s.command('merge', ['8'])).target.head, head);
    assert.ok(s.control.calls.every(args => args[0] !== 'api' && args[0] !== 'auth'));
    s.control.intercept = null;
    await assert.rejects(s.command('push', ['8']), /tool_binding_missing:gh/);
    write(s.binding, originalBindings);
    write(s.config, s.configuration);
    await assert.rejects(s.command('push', ['8']), /delivery_issue_changed/);
    issue.body = originalBody;
    await s.command('push', ['8']);
    await s.command('cleanup', ['8']);
    assert.equal((await s.show(a.workspace.path)).worktree.state, 'available');
  } finally { await s.dispose(); }
});

test('new workspaces reject closed Issues, detached targets and duplicate bindings', async (t) => {
  const s = installation(t);
  try {
    assert.throws(() => parseIssueTaskArguments('1', ['--policy']), /invalid_arguments/);
    await assert.rejects(s.invoke('status', ['1']), /task_required/);
    s.native(['checkout', '--detach']);
    await assert.rejects(s.command('workspace', ['1']), /task_contract_invalid/);
    s.native(['checkout', 'main']);
    s.native(['branch', 'gidd-issue-2']);
    await assert.rejects(s.command('workspace', ['2']), /worktree_branch_exists/);
    s.control.issues.get(1).state = 'closed';
    await assert.rejects(s.command('workspace', ['1']), /issue_closed/);
    s.control.issues.get(1).state = 'open';
    await s.command('workspace', ['1']);
    s.control.issues.get(1).state = 'closed';
    assert.equal((await s.command('workspace', ['1'])).issue.number, 1);
    assert.equal((await s.command('status', ['1'])).issue.number, 1);
  } finally { await s.dispose(); }
});
