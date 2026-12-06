import { test } from 'node:test';
import { assert, join, repo, readFileSync, write, run, ok, nodeExecutable } from './support/helpers.mjs';
import { installation } from './support/issue-task.mjs';
import { readTask, readTasks, taskPath } from '../skills/gidd/scripts.js/shared/task-records.mjs';

for (const existing of [true, false]) test('contract registration and retry: ' + (existing ? 'existing' : 'new') + ' Issue', async t => {
  const s = installation(t);
  try {
    const file = join(s.root, 'request.toml');
    let source = readFileSync(join(repo, 'skills/gidd/references/contract/direct-merge.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'));
    source = source.replace('# push_branch  = "release"', 'push_branch = "delivery"');
    if (existing) source = source.replace(/\[issue\][\s\S]*?\[git\]/, '[issue]\nnumber = 2\n[git]');
    write(file, source);
    s.control.fetchFailure = true;
    await assert.rejects(s.invoke('issue', ['--file', file]), /delivery_remote_failed/);
    s.control.fetchFailure = false;
    const report = await s.invoke('issue', ['--file', file]);
    const repeated = await s.invoke('issue', ['--file', file]);
    assert.equal(repeated.workspace.path, report.workspace.path);
    assert.equal(report.issue_created, !existing);
    assert.equal(s.control.calls.filter(a => a.includes('POST')).length, existing ? 0 : 1);
    assert.equal(readTask({ path: s.target + '.gidd' }, report.issue.number).contract.target.branch, 'main');
    s.change(report.workspace.path);
    await s.invoke('merge', [String(report.issue.number)]);
    await s.invoke('push', [String(report.issue.number)]);
    assert.equal(s.native(['rev-parse', 'refs/heads/delivery'], s.bare), s.native(['rev-parse', 'main']));
    await s.invoke('cleanup', [String(report.issue.number)]);
  } finally { await s.dispose(); }
});

test('PR verification and cleanup use the receiving branch', async t => {
  const s = installation(t);
  try {
    const file = join(s.root, 'pr.toml');
    write(file, readFileSync(join(repo, 'skills/gidd/references/contract/pr-merge.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace(/\[issue\][\s\S]*?\[git\]/, '[issue]\nnumber = 7\n[git]')
      .replace('# push_branch  = "review/task"', 'push_branch = "review/task"')
      .replace('# work_branch  = "task/example"', 'work_branch = "task/example"'));
    const { workspace } = await s.invoke('issue', ['--file', file]);
    const second = join(s.root, 'second.toml');
    write(second, readFileSync(file, 'utf8').replace('number = 7', 'number = 6').replace('task/example', 'task/second'));
    await assert.rejects(s.invoke('issue', ['--file', second]), error => {
      assert.equal(error.message, 'delivery_push_branch_in_use');
      assert.deepEqual(error.details, { push_branch: 'review/task', owner_issue: 7 });
      return true;
    });
    const draft = join(s.root, 'new-issue.toml');
    const request = readFileSync(second, 'utf8').replace('number = 6', 'title = "New task"\nbody = "Acceptance"');
    for (const destination of ['review', 'review/task', 'review/task/sub']) {
      write(draft, request.replace('push_branch = "review/task"', 'push_branch = "' + destination + '"'));
      await assert.rejects(s.invoke('issue', ['--file', draft]), /delivery_push_branch_in_use/);
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.equal((await s.invoke('issue', ['--file', file])).workspace.path, workspace.path);
    const head = s.change(workspace.path);
    assert.ok((await s.invoke('commands', ['7'])).commands.includes('gidd 7.pr-create'));
    await assert.rejects(s.invoke('pr-create', ['7']), /pr_push_required/);
    await s.invoke('push', ['7']);
    const created = await s.invoke('pr-create', ['7']);
    assert.equal(created.pr_created, true);
    assert.equal(created.pr_url, 'https://github.com/test/repo/pull/42');
    assert.equal(s.control.pr.head.sha, head);
    assert.equal(s.control.pr.head.ref, 'review/task');
    assert.equal(s.control.pr.base.ref, 'main');
    assert.equal(s.control.pr.title, s.native(['show', '-s', '--format=%s', head]));
    assert.equal(s.control.pr.body, 'Refs #7');
    const repeated = await s.invoke('pr-create', ['7']);
    assert.equal(repeated.pr, created.pr);
    assert.equal(repeated.pr_created, false);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    await assert.rejects(s.invoke('merge', ['7']), {
      message: 'pr_draft', details: { pr: created.pr, pr_url: created.pr_url, issue: 7 },
    });
    await assert.rejects(s.invoke('pr-create', ['7', '--ready', '41']), /pr_changed/);
    assert.equal(s.control.pr.draft, true);
    s.control.intercept = (_, args) => {
      if (args[0] === 'config') return { ok: true, text: 'another-account' };
      if (args[0] === 'auth') assert.ok(args.includes('tester'));
    };
    for (let i = 0; i < 2; i++) assert.equal((await s.invoke('pr-create', ['7', '--ready', '42'])).pr, 42);
    assert.equal(s.control.calls.filter(args => args[0] === 'pr' && args[1] === 'ready').length, 1);
    s.control.intercept = null;
    await s.invoke('merge', ['7']);
    await s.invoke('target-sync', ['7']);
    await s.invoke('close-issue', ['7']);
    await s.invoke('cleanup', ['7']);
    assert.equal(s.native(['branch', '--list', 'review/task'], s.bare), '');
    assert.equal(s.native(['branch', '--list', 'task/example']), '');
    assert.equal(s.control.issues.get(7).state, 'closed');
    assert.equal((await s.invoke('issue', ['--file', second])).workspace.branch, 'task/second');
  } finally { await s.dispose(); }
});

test('draft PR uses the Issue number for an oversized commit subject', async t => {
  const s = installation(t);
  try {
    const { workspace } = await s.invoke('workspace', ['7', 'pr-merge']);
    for (const length of [256, 257]) {
      const subject = '界'.repeat(length);
      s.change(workspace.path, subject);
      await s.invoke('push', ['7']);
      s.control.pr = null;
      await s.invoke('pr-create', ['7']);
      assert.equal(s.control.pr.title, length === 256 ? subject : 'Issue #7');
    }
  } finally { await s.dispose(); }
});

test('PR cleanup protects another active PR target in the same remote repository', async t => {
  const s = installation(t);
  try {
    const first = s.contractFile('first', { number: 7 }, 'pr-merge');
    write(first, readFileSync(first, 'utf8').replace('[git]', '[git]\npush_branch = "review/first"'));
    const { workspace } = await s.invoke('issue', ['--file', first]);
    const head = s.change(workspace.path);
    await s.invoke('push', ['7']);
    await s.invoke('workspace', ['3', 'pr-merge']);
    s.native(['switch', '-c', 'review/first', head]);
    const next = s.contractFile('next', { title: 'Stacked PR', body: 'Acceptance' }, 'pr-merge');
    write(next, readFileSync(next, 'utf8').replace(/branch\s*=\s*"main"/, 'branch = "review/first"'));
    await assert.rejects(s.invoke('issue', ['--file', next]), { message: 'delivery_push_branch_in_use',
      details: { push_branch: 'review/first', owner_issue: 7 } });
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    s.native(['switch', 'main']);
    const storage = { path: s.target + '.gidd' };
    const other = readTask(storage, 3);
    other.target_branch = other.contract.target.branch = 'review/first';
    write(taskPath(storage, 3), JSON.stringify(other));
    await assert.rejects(s.invoke('cleanup', ['7']), { message: 'delivery_push_branch_in_use',
      details: { push_branch: 'review/first', owner_issue: 3 } });
    assert.equal(s.native(['rev-parse', 'refs/heads/review/first'], s.bare), head);
  } finally { await s.dispose(); }
});

test('gh HTTPS fetch host mismatch stops Issue registration before POST', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('hosts', { title: 'Host check', body: 'Acceptance' }, 'direct-commit');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\ncredential_provider = "gh"'));
    s.native(['remote', 'set-url', '--push', 'origin', 'https://github.example.org/test/repo.git']);
    await assert.rejects(s.invoke('issue', ['--file', file]), /credential_host_mismatch/);
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
  } finally { await s.dispose(); }
});

test('invalid local work branch is rejected before remote Issue creation', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('invalid-branch', { title: 'Example', body: 'Example' }, 'pr-merge');
    const source = readFileSync(file, 'utf8');
    for (const branch of ['HEAD', 'feature/a|b', 'con', 'feature/Aux.txt', 'LPT1/topic', 'feature./topic',
      'a'.repeat(256) + '/topic', 'a'.repeat(251), '😀'.repeat(125) + 'a']) {
      write(file, source.replace('[git]', '[git]\nwork_branch = "' + branch + '"'));
      await assert.rejects(s.invoke('issue', ['--file', file]), error => {
        assert.equal(error.message, 'task_contract_invalid');
        assert.equal(error.details.field, 'git.work_branch');
        return true;
      });
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
  } finally { await s.dispose(); }
});

for (const firstMode of ['direct-commit', 'pr-merge']) test('PR excludes direct delivery: ' + firstMode + ' first', async t => {
  const s = installation(t);
  try {
    const otherMode = firstMode === 'pr-merge' ? 'direct-merge' : 'pr-merge';
    for (const [index, mode] of [firstMode, otherMode].entries()) {
      const file = s.contractFile(mode, { number: index + 1 }, mode);
      write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\npush_branch = "review/shared"'));
      if (!index) await s.invoke('issue', ['--file', file]);
      else await assert.rejects(s.invoke('issue', ['--file', file]), { message: 'delivery_push_branch_in_use',
        details: { push_branch: 'review/shared', owner_issue: 1 } });
    }
  } finally { await s.dispose(); }
});

test('large local branch lists preserve conflict checks and permit workspace creation', async t => {
  const s = installation(t);
  try {
    // Packed refs keep this temporary fixture small on Windows.
    const refs = Array.from({ length: 6000 }, (_, i) =>
      s.initial + ' refs/heads/archive/' + String(i).padStart(4, '0') + '-' + 'a'.repeat(170));
    refs.push(s.initial + ' refs/heads/Équipe/topic');
    write(join(s.target, '.git', 'packed-refs'), refs.join('\n') + '\n');
    const file = s.contractFile('branches', { title: 'New', body: 'Acceptance' }, 'pr-merge');
    const source = readFileSync(file, 'utf8');
    for (const name of ['équipe', 'équipe/Topic', 'équipe/TOPIC/sub']) {
      write(file, source.replace('[git]', '[git]\nwork_branch = "' + name + '"'));
      await assert.rejects(s.invoke('issue', ['--file', file]), /worktree_branch_exists/);
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    write(file, source.replace('[git]', '[git]\nwork_branch = "équipe/sibling"'));
    assert.equal((await s.invoke('issue', ['--file', file])).workspace.branch, 'équipe/sibling');
  } finally { await s.dispose(); }
});

test('occupied explicit branches reject new Issue before POST and permit a corrected request', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('occupied', { title: 'New', body: 'Acceptance' }, 'pr-merge');
    const source = readFileSync(file, 'utf8');
    s.native(['branch', 'occupied']);
    s.native(['branch', 'feature/a']);
    const orphan = join(s.root, 'orphan');
    s.native(['worktree', 'add', '--detach', orphan]);
    s.native(['switch', '--orphan', 'draft/topic'], orphan);
    s.native(['push', s.bare, 'main:refs/heads/review/occupied']);
    for (const [field, name, reason] of [['work_branch', 'occupied', 'worktree_branch_exists'],
      ['work_branch', 'occupied/login', 'worktree_branch_exists'],
      ['work_branch', 'feature', 'worktree_branch_exists'],
      ['work_branch', 'draft/topic', 'worktree_branch_exists'],
      ['work_branch', 'DRAFT', 'worktree_branch_exists'],
      ['work_branch', 'draft/topic/sub', 'worktree_branch_exists'],
      ['push_branch', 'review/occupied', 'delivery_remote_branch_exists'],
      ['push_branch', 'review', 'delivery_remote_branch_exists'],
      ['push_branch', 'review/occupied/sub', 'delivery_remote_branch_exists']]) {
      write(file, source.replace('[git]', '[git]\n' + field + ' = "' + name + '"'));
      await assert.rejects(s.invoke('issue', ['--file', file]), { message: reason });
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
    write(file, source.replace('[git]', '[git]\nwork_branch = "feature/b"\npush_branch = "review/sibling"'));
    assert.equal((await s.invoke('issue', ['--file', file])).workspace.branch, 'feature/b');
  } finally { await s.dispose(); }
});

for (const mode of ['direct-commit', 'direct-merge']) test(mode + ' rejects remote parent and child refs before registration', async t => {
  const s = installation(t);
  try {
    const existing = 'release/发布\u3000候选\u3000';
    s.native(['push', s.bare, 'main:refs/heads/' + existing]);
    for (const issue of [{ title: 'New', body: 'Acceptance' }, { number: 2 }]) {
      const file = s.contractFile('direct', issue, mode);
      const source = readFileSync(file, 'utf8');
      for (const branch of ['main/release', 'release', existing + '/topic']) {
        write(file, source.replace('[git]', '[git]\npush_branch = "' + branch + '"'));
        await assert.rejects(s.invoke('issue', ['--file', file]), { message: 'delivery_remote_branch_exists' });
        assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
      }
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    const file = s.contractFile('direct', { number: 2 }, mode);
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\npush_branch = "' + existing + '"'));
    assert.equal((await s.invoke('issue', ['--file', file])).issue.number, 2);
  } finally { await s.dispose(); }
});

test('deep receiving branch names fit the Windows command line during registration', async t => {
  const s = installation(t);
  try {
    const branch = Array(150).fill('ab').join('/');
    const file = s.contractFile('deep', { number: 2 }, 'direct-merge');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\npush_branch = "' + branch + '"'));
    assert.equal((await s.invoke('issue', ['--file', file])).issue.number, 2);
    const queries = s.control.calls.filter(args => args.includes('ls-remote') && args.includes('--heads'));
    assert.ok(queries.some(args => args.includes('refs/heads/' + branch + '/*')));
    assert.ok(queries.every(args => args.join(' ').length < 32767));
  } finally { await s.dispose(); }
});

test('an existing Issue can retry with a corrected local work branch', async t => {
  const s = installation(t);
  try {
    s.native(['branch', 'feature']);
    const file = s.contractFile('existing', { number: 2 }, 'direct-merge');
    const source = readFileSync(file, 'utf8');
    for (const name of ['feature', 'feature/login']) {
      write(file, source.replace('[git]', '[git]\nwork_branch = "' + name + '"'));
      await assert.rejects(s.invoke('issue', ['--file', file]), /worktree_branch_exists/);
      assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
    }
    write(file, source.replace('[git]', '[git]\nwork_branch = "login"'));
    assert.equal((await s.invoke('issue', ['--file', file])).workspace.branch, 'login');
  } finally { await s.dispose(); }
});

test('an interrupted preparation reserves its local branch until the owner resumes', async t => {
  const s = installation(t);
  try {
    const request = (name, issue, branch) => {
      const file = s.contractFile(name, issue, 'direct-merge');
      write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\nwork_branch = "' + branch + '"'));
      return s.invoke('issue', ['--file', file]);
    };
    s.control.fetchFailure = true;
    await assert.rejects(request('owner', { number: 2 }, 'feature/login'), /delivery_remote_failed/);
    s.control.fetchFailure = false;
    const storage = { path: s.target + '.gidd' };
    assert.ok(readTask(storage, 2).preparation);
    assert.equal(s.native(['branch', '--list', 'feature/login']), '');
    for (const branch of ['feature/login', 'FEATURE', 'Feature/Login/sub']) {
      await assert.rejects(request('new', { title: 'New', body: 'Acceptance' }, branch),
        { message: 'worktree_branch_exists', details: { work_branch: branch, owner_issue: 2 } });
    }
    await assert.rejects(request('existing', { number: 3 }, 'FEATURE/LOGIN'), /worktree_branch_exists/);
    assert.deepEqual(readTasks(storage).map(task => task.issue), [2]);
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.equal((await request('existing', { number: 3 }, 'feature/logout')).workspace.branch, 'feature/logout');
    assert.equal((await request('owner', { number: 2 }, 'feature/login')).workspace.branch, 'feature/login');
  } finally { await s.dispose(); }
});

test('active direct deliveries may share a branch; an overlapping PR cannot push or delete it', async t => {
  const s = installation(t);
  try {
    await s.invoke('workspace', ['1', 'direct-commit']);
    const child = s.contractFile('direct-child', { number: 2 }, 'direct-merge');
    write(child, readFileSync(child, 'utf8').replace('[git]', '[git]\npush_branch = "main/child"'));
    await assert.rejects(s.invoke('issue', ['--file', child]), { message: 'delivery_push_branch_in_use' });
    await s.invoke('workspace', ['2', 'direct-merge']);
    await s.invoke('workspace', ['7', 'pr-merge']);
    const storage = { path: s.target + '.gidd' };
    const direct = readTask(storage, 2);
    // Reproduce an overlapping active pair accepted before the ownership check.
    direct.contract.git.push_branch = 'gidd-issue-7';
    write(taskPath(storage, 2), JSON.stringify(direct));
    for (const action of ['push', 'cleanup']) {
      await assert.rejects(s.invoke(action, ['7']), { message: 'delivery_push_branch_in_use',
        details: { push_branch: 'gidd-issue-7', owner_issue: 2 } });
    }
  } finally { await s.dispose(); }
});

test('SSH push with gh provider works without gh; implicit rebase rejects a merge title', async t => {
  const s = installation(t);
  try {
    s.control.mergeMethod = 'rebase';
    const file = s.contractFile('ssh', { number: 7 }, 'pr-merge');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\ncredential_provider = "gh"'));
    await s.invoke('issue', ['--file', file]);
    s.native(['remote', 'set-url', '--push', 'origin', 'git@github.com:test/repo.git']);
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    delete bindings.tools.gh;
    write(s.binding, JSON.stringify(bindings));
    assert.equal((await s.invoke('push', ['7'])).pushed_branch, 'gidd-issue-7');
    await assert.rejects(s.invoke('merge', ['7', '--message', 'Example']), { message: 'invalid_arguments' });
  } finally { await s.dispose(); }
});

test('task HTTPS helper retrieves the recorded account without exporting its token to Git', async t => {
  const s = installation(t);
  try {
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    s.control.gh = nodeExecutable();
    bindings.tools.gh.path = s.control.gh;
    write(s.binding, JSON.stringify(bindings));
    const file = s.contractFile('credentials', { number: 7 }, 'pr-merge');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\ncredential_provider = "gh"'));
    const url = 'https://github.com/test/repo.git';
    s.native(['config', 'http.extraHeader', 'Authorization: fixture-global']);
    s.native(['config', '--add', 'http.extraHeader', 'X-Removed: before-reset']);
    s.native(['config', '--add', 'http.extraHeader', '']);
    s.native(['config', '--add', 'http.extraHeader', 'X-Tenant: global']);
    s.native(['config', 'http.https://other.example/.extraHeader', 'X-Other: unrelated']);
    s.native(['config', 'http.' + url + '.extraHeader', 'Authorization: fixture-repository']);
    s.native(['config', '--add', 'http.' + url + '.extraHeader', 'X-Route: project']);
    await s.invoke('issue', ['--file', file]);
    let checked = false;
    s.control.intercept = async (exe, args, options) => {
      if (exe !== s.git || !args.includes('push')) return;
      for (const name of Object.keys(options.env)) assert.doesNotMatch(name, /^(GH|GITHUB)(_ENTERPRISE)?_TOKEN$/i);
      assert.ok(!args.join(' ').includes('fixture-token'));
      // The bound Node binary executes this script when Git's helper calls gh auth.
      write(join(s.root, 'auth'), `if (process.argv.slice(2).join(' ') !== 'token --hostname github.com --user tester') process.exit(1);
        if (process.env.GH_CONFIG_DIR !== ${JSON.stringify(join(s.target + '.gidd', 'gh'))}) process.exit(2);
        process.stdout.write('fixture-token');`);
      const config = args.slice(0, args.indexOf('-C'));
      assert.deepEqual(config.filter(arg => arg.startsWith('--config-env=')).map(arg => options.env[arg.split('=').at(-1)]),
        ['X-Tenant: global', 'X-Route: project']);
      assert.equal(ok(run(s.git, [...config, 'config', '--get-urlmatch', 'http.extraHeader', url],
        { cwd: s.target, env: options.env })).stdout.trim(), 'X-Route: project');
      const filled = ok(run(s.git, [...config, 'credential', 'fill'], {
        env: options.env, cwd: s.root, input: 'protocol=https\nhost=github.com\n\n',
      }));
      assert.match(filled.stdout, /username=tester/);
      assert.match(filled.stdout, /password=fixture-token/);
      checked = true;
    };
    await s.invoke('push', ['7']);
    assert.ok(checked);
  } finally { await s.dispose(); }
});

test('direct commit keeps the main checkout and reads the saved contract', async t => {
  const s = installation(t);
  try {
    const path = join(s.root, 'direct.toml');
    const source = readFileSync(join(repo, 'skills/gidd/references/contract/direct-commit.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace(/\[issue\][\s\S]*?\[git\]/, '[issue]\nnumber = 1\n[git]');
    write(path, source);
    const report = await s.invoke('issue', ['--file', path]);
    assert.equal(report.workspace.path, s.target);
    await assert.rejects(s.invoke('pr-create', ['1']), /delivery_not_applicable/);
    write(path, source.replace('authorization = "ask"', 'authorization = "auto"'));
    await assert.rejects(s.invoke('issue', ['--file', path]), /issue_registered/);
    assert.equal((await s.invoke('status', ['1'])).contract.steps[0].authorization, 'ask');
  } finally { await s.dispose(); }
});

test('task and numbered commands query local records through the CLI', async t => {
  const s = installation(t);
  try {
    const { pathToFileURL } = await import('node:url');
    const { run } = await import('./support/helpers.mjs');
    const entry = pathToFileURL(join(repo, 'skills/gidd/scripts.js/gidd.mjs')).href;
    const cli = (...args) => {
      const script = 'import {main} from ' + JSON.stringify(entry) + '; process.exitCode=await main(process.argv.slice(1));';
      const result = run(process.execPath, ['--input-type=module', '-e', script, ...args], { cwd: s.target });
      return { code: result.status, ...JSON.parse(result.stdout) };
    };
    assert.deepEqual(cli('task').tasks, []);
    assert.equal(cli('task', 'extra').code, 2);
    assert.equal(cli('7.commands').code, 2);
    const file = join(s.root, 'task.toml');
    const source = readFileSync(join(repo, 'skills/gidd/references/contract/direct-commit.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace(/\[issue\][\s\S]*?\[git\]/, '[issue]\nnumber = 1\n[git]');
    write(file, source);
    await s.invoke('issue', ['--file', file]);
    assert.deepEqual(cli('task').tasks, [{ issue: 1, delivery_mode: 'direct-commit', target_branch: 'main' }]);
    assert.deepEqual(cli('1.commands').commands, ['gidd 1', 'gidd 1.commands', 'gidd 1.push', 'gidd 1.close-issue', 'gidd 1.cleanup']);
    await s.invoke('cleanup', ['1']);
    assert.deepEqual(cli('task').tasks, []);
  } finally { await s.dispose(); }
});
