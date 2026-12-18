import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { parse, stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { assert, fixture, join, repo, readFileSync, write, run, ok, nodeExecutable } from './support/helpers.mjs';
import { installation, taskCli } from './support/issue-task.mjs';
import { readTask, readTasks, taskPath } from '../skills/gidd/scripts.js/shared/task-records.mjs';

function writeFixtureTask(storage, issue, { contract, ...state }) {
  const text = stringify(contract);
  write(join(dirname(taskPath(storage, issue)), 'contract.toml'), text);
  state.contract_sha256 = createHash('sha256').update(text).digest('hex');
  write(taskPath(storage, issue), JSON.stringify(state));
}

for (const existing of [true, false]) test('contract registration and retry: ' + (existing ? 'existing' : 'new') + ' Issue', async t => {
  const s = installation(t);
  try {
    const file = join(s.root, 'request.toml');
    let source = readFileSync(join(repo, 'skills/gidd/references/contract/github-issue.publish.merge-push.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'));
    source = source.replace('[git]', '[git]\npush_branch = "delivery"');
    if (existing) source = source.replace('# issue.number = 123', 'issue.number = 2');
    write(file, source);
    write(join(s.root, 'issue.md'), '# Test issue\n\nAcceptance');
    s.control.fetchFailure = true;
    await assert.rejects(s.prepareContract(file), /delivery_remote_failed/);
    s.control.fetchFailure = false;
    const report = await s.prepareContract(file);
    const repeated = await s.prepareContract(file);
    assert.equal(repeated.workspace.path, report.workspace.path);
    assert.equal(report.issue_created, false);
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
    write(file, readFileSync(join(repo, 'skills/gidd/references/contract/github-issue.publish.pr-merge.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace('# issue.number = 123', 'issue.number = 7')
      .replace('[git]', '[git]\npush_branch = "review/task"')
      .replace('[git]', '[git]\nwork_branch = "task/example"'));
    const { workspace } = await s.prepareContract(file);
    const second = join(s.root, 'second.toml');
    write(second, readFileSync(file, 'utf8').replace('number = 7', 'number = 6').replace('task/example', 'task/second'));
    await assert.rejects(s.prepareContract(second), error => {
      assert.equal(error.message, 'delivery_push_branch_in_use');
      assert.deepEqual(error.details, { push_branch: 'review/task', owner_issue: 7 });
      return true;
    });
    const draft = join(s.root, 'new-issue.toml');
    const request = readFileSync(second, 'utf8').replace('issue.number = 6', '# issue.number = 6');
    write(join(s.root, 'issue.md'), '# New task\n\nAcceptance');
    for (const destination of ['review', 'review/task', 'review/task/sub']) {
      write(draft, request.replace('push_branch = "review/task"', 'push_branch = "' + destination + '"'));
      await assert.rejects(s.prepareContract(draft), /delivery_push_branch_in_use/);
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.equal((await s.prepareContract(file)).workspace.path, workspace.path);
    const head = s.change(workspace.path);
    assert.ok((await s.invoke('steps', ['7'])).steps.some(step => step.command === 'gidd ' + s.taskId(7) + '.pr-create'));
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
    const cli = taskCli(s.target);
    assert.equal(cli(s.taskId(7)).pr, created.pr);
    assert.deepEqual(cli('task', '--pr', '42').tasks.map(row => row.task), [s.taskId(7)]);
    assert.deepEqual(cli('task', '--pr', '7').tasks, []);
    s.control.pr.number = 43;
    await assert.rejects(s.invoke('merge', ['7']), { message: 'pr_binding_mismatch', details: { registered_pr: 42, found_pr: 43 } });
    await assert.rejects(s.invoke('pr-create', ['7']), /pr_binding_mismatch/);
    s.control.pr.number = 42;
    const repeated = await s.invoke('pr-create', ['7']);
    assert.equal(repeated.pr, created.pr);
    assert.equal(repeated.pr_created, false);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    await assert.rejects(s.invoke('merge', ['7']), {
      message: 'pr_draft', details: { pr: created.pr, pr_url: created.pr_url, issue: 7 },
    });
    await assert.rejects(s.invoke('pr-create', ['7', '--ready', '41']), /pr_changed/);
    assert.equal(s.control.pr.draft, true);
    s.control.account = 'another-account';
    await assert.rejects(s.invoke('pr-create', ['7', '--ready', '42']), /unexpected_account/);
    assert.equal(s.control.pr.draft, true);
    s.control.account = 'tester';
    for (let i = 0; i < 2; i++) assert.equal((await s.invoke('pr-create', ['7', '--ready', '42'])).pr, 42);
    assert.equal(s.control.calls.filter(args => args[0] === 'pr' && args[1] === 'ready').length, 1);
    // A manually created PR can reach merge before its number is registered.
    const statePath = taskPath({ path: s.target + '.gidd' }, 7);
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    delete state.pr;
    write(statePath, JSON.stringify(state));
    await s.invoke('merge', ['7']);
    assert.equal(cli(s.taskId(7)).pr, 42);
    await s.invoke('target-sync', ['7']);
    await s.invoke('close-issue', ['7']);
    await s.invoke('cleanup', ['7']);
    assert.equal(s.native(['branch', '--list', 'review/task'], s.bare), '');
    assert.equal(s.native(['branch', '--list', 'task/example']), '');
    assert.equal(s.control.issues.get(7).state, 'closed');
    assert.equal((await s.prepareContract(second)).workspace.branch, 'task/second');
  } finally { await s.dispose(); }
});

for (const length of [256, 257]) test('draft PR title for a commit subject of length ' + length, async t => {
  const s = installation(t);
  try {
    const { workspace } = await s.invoke('workspace', ['7', 'github-issue.pr-merge']);
    const subject = '界'.repeat(length);
    s.change(workspace.path, subject);
    await s.invoke('push', ['7']);
    await s.invoke('pr-create', ['7']);
    assert.equal(s.control.pr.title, length === 256 ? subject : 'Issue #7');
  } finally { await s.dispose(); }
});

test('PR cleanup protects another active PR target in the same remote repository', async t => {
  const s = installation(t);
  try {
    const first = s.contractFile('first', { number: 7 }, 'github-issue.pr-merge');
    write(first, readFileSync(first, 'utf8').replace('[git]', '[git]\npush_branch = "review/first"'));
    const { workspace } = await s.prepareContract(first);
    const head = s.change(workspace.path);
    await s.invoke('push', ['7']);
    await s.invoke('workspace', ['3', 'github-issue.pr-merge']);
    s.native(['switch', '-c', 'review/first', head]);
    const next = s.contractFile('next', { title: 'Stacked PR', body: 'Acceptance' }, 'github-issue.pr-merge');
    write(next, readFileSync(next, 'utf8').replace(/branch\s*=\s*"main"/, 'branch = "review/first"'));
    await assert.rejects(s.prepareContract(next), { message: 'delivery_push_branch_in_use',
      details: { push_branch: 'review/first', owner_issue: 7 } });
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    s.native(['switch', 'main']);
    const storage = { path: s.target + '.gidd' };
    const other = readTask(storage, 3);
    other.target_branch = other.contract.target.branch = 'review/first';
    writeFixtureTask(storage, 3, other);
    await assert.rejects(s.invoke('cleanup', ['7']), { message: 'delivery_push_branch_in_use',
      details: { push_branch: 'review/first', owner_issue: 3 } });
    assert.equal(s.native(['rev-parse', 'refs/heads/review/first'], s.bare), head);
  } finally { await s.dispose(); }
});

test('gh HTTPS fetch host mismatch stops Issue registration before POST', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('hosts', { title: 'Host check', body: 'Acceptance' }, 'github-issue.commit-push');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\ncredential_provider = "gh"'));
    s.native(['remote', 'set-url', '--push', 'origin', 'https://github.example.org/test/repo.git']);
    await assert.rejects(s.prepareContract(file), /credential_host_mismatch/);
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
  } finally { await s.dispose(); }
});

test('invalid local work branch is rejected before remote Issue creation', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('invalid-branch', { title: 'Example', body: 'Example' }, 'github-issue.pr-merge');
    const source = readFileSync(file, 'utf8');
    for (const branch of ['HEAD', 'feature/a|b', 'con', 'feature/Aux.txt', 'LPT1/topic', 'feature./topic',
      'a'.repeat(256) + '/topic', 'a'.repeat(251), '😀'.repeat(125) + 'a']) {
      write(file, source.replace('[git]', '[git]\nwork_branch = "' + branch + '"'));
      await assert.rejects(s.prepareContract(file), error => {
        assert.equal(error.message, 'task_contract_invalid');
        assert.equal(error.details.field, 'git.work_branch');
        return true;
      });
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
  } finally { await s.dispose(); }
});

async function prepareLocalPushFixture(s, branch) {
  const file = s.contractFile('local-push', { title: 'Local', body: 'Acceptance' }, 'local-issue.commit-push');
  const contract = parse(readFileSync(file, 'utf8'));
  contract.git.push_branch = branch;
  write(file, stringify(contract));
  const draft = await s.loadContract(file);
  write(draft.issue_path, '# Local\n\nAcceptance');
  await s.invoke('workspace.prepare', [draft.task]);
  return draft.task;
}

test('default PR branch is checked against local push after Issue creation', async t => {
  const s = installation(t);
  try {
    const owner = await prepareLocalPushFixture(s, 'gidd-issue-42');
    s.control.nextIssue = 42;
    const draft = await s.loadContract(s.contractFile('pr', { title: 'PR', body: 'Acceptance' }, 'github-issue.pr-merge'));
    write(draft.issue_path, '# PR\n\nAcceptance');
    assert.equal((await s.invoke('issue.push', [draft.task])).issue.number, 42);
    await assert.rejects(s.invoke('workspace.prepare', [draft.task]), {
      message: 'delivery_push_branch_in_use', details: { push_branch: 'gidd-issue-42', owner_task: owner },
    });
  } finally { await s.dispose(); }
});

for (const localFirst of [true, false]) test('local push and direct merge reject overlapping paths, local first: ' + localFirst, async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('merge', { number: 2 }, 'github-issue.merge-push');
    const contract = parse(readFileSync(file, 'utf8'));
    contract.git.push_branch = 'review/item';
    write(file, stringify(contract));
    if (localFirst) {
      await prepareLocalPushFixture(s, 'review');
      await assert.rejects(s.prepareContract(file), /delivery_push_branch_in_use/);
      contract.git.push_branch = 'review';
      write(file, stringify(contract));
      await s.prepareContract(file);
    } else {
      await s.prepareContract(file);
      await assert.rejects(prepareLocalPushFixture(s, 'review'), /delivery_push_branch_in_use/);
      await prepareLocalPushFixture(s, 'review/item');
    }
  } finally { await s.dispose(); }
});

for (const firstMode of ['github-issue.commit-push', 'github-issue.pr-merge']) test('PR excludes direct delivery: ' + firstMode + ' first', async t => {
  const s = installation(t);
  try {
    const otherMode = firstMode === 'github-issue.pr-merge' ? 'github-issue.merge-push' : 'github-issue.pr-merge';
    for (const [index, mode] of [firstMode, otherMode].entries()) {
      const file = s.contractFile(mode, { number: index + 1 }, mode);
      write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\npush_branch = "review/shared"'));
      if (!index) await s.prepareContract(file);
      else await assert.rejects(s.prepareContract(file), { message: 'delivery_push_branch_in_use',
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
    const file = s.contractFile('branches', { number: 7 }, 'github-issue.pr-merge');
    const source = readFileSync(file, 'utf8');
    for (const name of ['équipe', 'équipe/Topic', 'équipe/TOPIC/sub']) {
      write(file, source.replace('[git]', '[git]\nwork_branch = "' + name + '"'));
      await assert.rejects(s.prepareContract(file), /worktree_branch_exists/);
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    write(file, source.replace('[git]', '[git]\nwork_branch = "équipe/sibling"'));
    assert.equal((await s.prepareContract(file)).workspace.branch, 'équipe/sibling');
  } finally { await s.dispose(); }
});

test('workspace preparation rejects occupied explicit branches and permits a corrected request', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('occupied', { number: 7 }, 'github-issue.pr-merge');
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
      await assert.rejects(s.prepareContract(file), { message: reason });
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
    write(file, source.replace('[git]', '[git]\nwork_branch = "feature/b"\npush_branch = "review/sibling"'));
    assert.equal((await s.prepareContract(file)).workspace.branch, 'feature/b');
  } finally { await s.dispose(); }
});

for (const mode of ['github-issue.commit-push', 'github-issue.merge-push']) test(mode + ' rejects remote parent and child refs before registration', async t => {
  const s = installation(t);
  try {
    const existing = 'release/发布\u3000候选\u3000';
    s.native(['push', s.bare, 'main:refs/heads/' + existing]);
    {
      const file = s.contractFile('direct', { number: 2 }, mode);
      const source = readFileSync(file, 'utf8');
      for (const branch of ['main/release', 'release', existing + '/topic']) {
        write(file, source.replace('[git]', '[git]\npush_branch = "' + branch + '"'));
        await assert.rejects(s.prepareContract(file), { message: 'delivery_remote_branch_exists' });
        assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
      }
    }
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    const file = s.contractFile('direct', { number: 2 }, mode);
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\npush_branch = "' + existing + '"'));
    assert.equal((await s.prepareContract(file)).issue.number, 2);
  } finally { await s.dispose(); }
});

test('deep receiving branch names fit the Windows command line during registration', async t => {
  const s = installation(t);
  try {
    const branch = Array(150).fill('ab').join('/');
    const file = s.contractFile('deep', { number: 2 }, 'github-issue.merge-push');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\npush_branch = "' + branch + '"'));
    assert.equal((await s.prepareContract(file)).issue.number, 2);
    const queries = s.control.calls.filter(args => args.includes('ls-remote') && args.includes('--heads'));
    assert.ok(queries.some(args => args.includes('refs/heads/' + branch + '/*')));
    assert.ok(queries.every(args => args.join(' ').length < 32767));
  } finally { await s.dispose(); }
});

test('an existing Issue can retry with a corrected local work branch', async t => {
  const s = installation(t);
  try {
    s.native(['branch', 'feature']);
    const file = s.contractFile('existing', { number: 2 }, 'github-issue.merge-push');
    const source = readFileSync(file, 'utf8');
    for (const name of ['feature', 'feature/login']) {
      write(file, source.replace('[git]', '[git]\nwork_branch = "' + name + '"'));
      await assert.rejects(s.prepareContract(file), /worktree_branch_exists/);
      assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
    }
    write(file, source.replace('[git]', '[git]\nwork_branch = "login"'));
    assert.equal((await s.prepareContract(file)).workspace.branch, 'login');
  } finally { await s.dispose(); }
});

test('interrupted local preparation blocks Issue branch conflicts before target fast-forward', async t => {
  const s = installation(t);
  try {
    const before = s.native(['rev-parse', 'main']);
    s.advanceRemote();
    const local = taskCli(s.target)('task.new');
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.merge.toml'), 'utf8'));
    contract.target.repository = s.target;
    contract.git.work_branch = 'feature/login';
    write(local.contract_path, stringify(contract));
    write(local.issue_path, '# Local task\n\nReserve a branch.');
    s.control.intercept = (_, args) => {
      if (args.includes('worktree') && args.includes('add')) throw new Error('interrupted_checkout');
    };
    await assert.rejects(s.invoke('workspace.prepare', [local.task]), /interrupted_checkout/);
    s.control.intercept = undefined;
    assert.equal(s.native(['branch', '--list', 'feature/login']), '');
    for (const branch of ['feature/login', 'FEATURE', 'Feature/Login/sub']) {
      const file = s.contractFile('conflict', { number: 2 }, 'github-issue.merge-push');
      write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\nwork_branch = "' + branch + '"'));
      await assert.rejects(s.prepareContract(file), /worktree_branch_exists/);
      assert.equal(s.native(['rev-parse', 'main']), before);
      assert.ok(!readTasks({ path: s.target + '.gidd' }).some(task => task.preparation));
    }
    const resumed = await s.invoke('workspace.prepare', [local.task]);
    assert.equal(resumed.workspace.branch, 'feature/login');
  } finally { await s.dispose(); }
});

test('an interrupted preparation reserves its local branch until the owner resumes', async t => {
  const s = installation(t);
  try {
    const request = (name, issue, branch) => {
      const file = s.contractFile(name, issue, 'github-issue.merge-push');
      write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\nwork_branch = "' + branch + '"'));
      return s.prepareContract(file);
    };
    s.control.fetchFailure = true;
    await assert.rejects(request('owner', { number: 2 }, 'feature/login'), /delivery_remote_failed/);
    s.control.fetchFailure = false;
    const storage = { path: s.target + '.gidd' };
    assert.ok(readTask(storage, 2).preparation);
    assert.equal(s.native(['branch', '--list', 'feature/login']), '');
    const cli = taskCli(s.target);
    const local = cli('task.new');
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.merge.toml'), 'utf8'));
    contract.target.repository = s.target;
    contract.git.work_branch = 'FEATURE/Login/sub';
    write(local.contract_path, stringify(contract));
    write(local.issue_path, '# Local task\n\nCheck reserved branch.');
    assert.equal(cli(local.task + '.workspace.prepare').details.code, 'worktree_branch_exists');
    const ownerPath = join(storage.path, 'tasks/001/contract.toml');
    const ownerContract = readFileSync(ownerPath, 'utf8');
    write(ownerPath, ownerContract.replace('feature/login', 'feature/logout'));
    assert.throws(() => readTask(storage, 2), /task_invalid/);
    for (const branch of ['feature/login', 'FEATURE', 'Feature/Login/sub']) {
      await assert.rejects(request('another', { number: 4 }, branch),
        { message: 'worktree_branch_exists', details: { work_branch: branch, owner_issue: 2 } });
    }
    await assert.rejects(request('existing', { number: 3 }, 'FEATURE/LOGIN'), /worktree_branch_exists/);
    assert.deepEqual(readTasks(storage).map(task => task.issue), [2]);
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
    const proposed = await request('existing', { number: 3 }, 'feature/logout');
    assert.equal(proposed.workspace.branch, 'feature/logout');
    assert.deepEqual(proposed.contract_warnings, [{ code: 'edited_contract_branch_conflict', task: '001', path: ownerPath, work_branch: 'feature/logout' }]);
    write(ownerPath, 'invalid = [');
    const independent = await request('another', { number: 4 }, 'feature/independent');
    assert.equal(independent.workspace.branch, 'feature/independent');
    assert.equal(independent.contract_warnings, undefined);
    write(ownerPath, ownerContract);
    assert.equal((await request('owner', { number: 2 }, 'feature/login')).workspace.branch, 'feature/login');
  } finally { await s.dispose(); }
});

test('active direct deliveries may share a branch; an overlapping PR cannot push or delete it', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target);
    assert.equal(cli('lang.set', 'en').code, 0);
    await s.invoke('workspace', ['1', 'github-issue.commit-push']);
    assert.doesNotMatch(cli(s.taskId(1) + '.steps').hint, /Other tasks share/);
    const child = s.contractFile('direct-child', { number: 2 }, 'github-issue.merge-push');
    write(child, readFileSync(child, 'utf8').replace('[git]', '[git]\npush_branch = "main/child"'));
    const draft = await s.loadContract(child);
    assert.match(cli(draft.task + '.steps').hint, /Other tasks share the target branch main/);
    await assert.rejects(s.prepareContract(child), { message: 'delivery_push_branch_in_use' });
    await s.invoke('workspace', ['2', 'github-issue.merge-push']);
    const hint = cli(s.taskId(1) + '.steps').hint;
    assert.match(hint, /Other tasks share the target branch main.*may include their changes/);
    assert.ok(hint.includes('(' + s.taskId(2) + ')'));
    assert.equal(cli('lang.set', 'zh').code, 0);
    assert.match(cli(s.taskId(2) + '.steps').hint, /推送可能包含其他任务的提交/);
    await s.invoke('workspace', ['7', 'github-issue.pr-merge']);
    assert.doesNotMatch(cli(s.taskId(7) + '.steps').hint, /推送可能包含其他任务的提交/);
    const storage = { path: s.target + '.gidd' };
    const direct = readTask(storage, 2);
    // Reproduce an overlapping active pair accepted before the ownership check.
    direct.contract.git.push_branch = 'gidd-issue-7';
    writeFixtureTask(storage, 2, direct);
    for (const action of ['push', 'cleanup']) {
      await assert.rejects(s.invoke(action, ['7']), { message: 'delivery_push_branch_in_use',
        details: { push_branch: 'gidd-issue-7', owner_issue: 2 } });
    }
  } finally { await s.dispose(); }
});

test('SSH delivery verifies the Issue before push and implicit rebase rejects a merge title', async t => {
  const s = installation(t);
  try {
    s.control.mergeMethod = 'rebase';
    const file = s.contractFile('ssh', { number: 7 }, 'github-issue.pr-merge');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\ncredential_provider = "gh"'));
    await s.prepareContract(file);
    s.native(['remote', 'set-url', '--push', 'origin', 'git@github.com:test/repo.git']);
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    const original = JSON.stringify(bindings);
    delete bindings.tools.gh;
    write(s.binding, JSON.stringify(bindings));
    await assert.rejects(s.invoke('push', ['7']), { message: 'tool_binding_missing:gh' });
    write(s.binding, original);
    assert.equal((await s.invoke('push', ['7'])).pushed_branch, 'gidd-issue-7');
    await assert.rejects(s.invoke('merge', ['7', '--message', 'Example']), { message: 'invalid_arguments' });
  } finally { await s.dispose(); }
});

test('task HTTPS helper retrieves the verified gh login without exporting a stored token to Git', async t => {
  const s = installation(t);
  try {
    process.env.GH_CONFIG_DIR = join(s.root, 'caller gh');
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    s.control.gh = nodeExecutable();
    bindings.tools.gh.path = s.control.gh;
    write(s.binding, JSON.stringify(bindings));
    const file = s.contractFile('credentials', { number: 7 }, 'github-issue.pr-merge');
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\ncredential_provider = "gh"'));
    const url = 'https://github.com/test/repo.git';
    s.native(['config', 'http.extraHeader', 'Authorization: fixture-global']);
    s.native(['config', '--add', 'http.extraHeader', 'X-Removed: before-reset']);
    s.native(['config', '--add', 'http.extraHeader', '']);
    s.native(['config', '--add', 'http.extraHeader', 'X-Tenant: global']);
    s.native(['config', 'http.https://other.example/.extraHeader', 'X-Other: unrelated']);
    s.native(['config', 'http.' + url + '.extraHeader', 'Authorization: fixture-repository']);
    s.native(['config', '--add', 'http.' + url + '.extraHeader', 'X-Route: project']);
    await s.prepareContract(file);
    let checked = false;
    s.control.intercept = async (exe, args, options) => {
      if (exe !== s.git || !args.includes('push')) return;
      for (const name of Object.keys(options.env)) assert.doesNotMatch(name, /^(GH|GITHUB)(_ENTERPRISE)?_TOKEN$/i);
      assert.ok(!args.join(' ').includes('fixture-token'));
      // The bound Node binary executes this script when Git's helper calls gh auth.
      write(join(s.root, 'auth'), `if (process.argv.slice(2).join(' ') !== 'token --hostname github.com --user tester') process.exit(1);
        if (process.env.GH_CONFIG_DIR !== ${JSON.stringify(process.env.GH_CONFIG_DIR)}) process.exit(2);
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
    const source = readFileSync(join(repo, 'skills/gidd/references/contract/github-issue.publish.commit-push.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace('# issue.number = 123', 'issue.number = 1');
    write(path, source);
    const report = await s.prepareContract(path);
    assert.equal(report.workspace.path, s.target);
    await assert.rejects(s.invoke('pr-create', ['1']), /delivery_not_applicable/);
    write(path, source.replace('authorization = "ask"', 'authorization = "auto"'));
    await assert.rejects(s.prepareContract(path), /task_invalid/);
    write(s.draftFor(path).contract_path, source);
    assert.equal((await s.invoke('status', ['1'])).contract.steps[0].authorization, 'ask');
  } finally { await s.dispose(); }
});

test('task and numbered commands query local records through the CLI', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target);
    assert.equal(cli('lang.set', 'zh').code, 0);
    assert.deepEqual(cli('task').tasks, []);
    assert.equal(cli('task', 'extra').code, 2);
    assert.equal(cli('7.steps').code, 2);
    const helper = cli('task.contract.helper');
    assert.equal(helper.recent, undefined);
    const empty = cli('task.contract.recent', 'github-issue.publish.commit-push');
    assert.deepEqual(empty.recent, []);
    assert.equal(empty.hint, '如不希望后续任务参考本任务合同，运行 gidd <任务编号>.ref exclude。');
    const all = cli('task.contract.recent');
    assert.equal(all.total, 0);
    assert.deepEqual(all.recent, []);
    assert.match(all.hint, /共 0 份.*最近 3 份.*gidd task\.contract\.recent <模板名>.*ref exclude/);
    assert.equal(cli('task.contract.recent', 'a', 'b').code, 2);
    assert.equal(cli('task.contract.recent', '../contract/github-issue.publish').code, 2);
    assert.equal(helper.contract_template_directory, join(repo, 'skills/gidd/references/contract'));
    assert.ok(helper.templates.every(item => /[\u3400-\u9fff]/.test(item.description)));
    assert.ok(helper.templates.some(item => item.name === 'github-issue.pull.pr-create'));
    assert.ok(helper.templates.some(item => item.name === 'github-issue.publish'));
    const template = join(helper.contract_template_directory, 'github-issue.publish.commit-push.toml');
    const original = readFileSync(template, 'utf8');
    const custom = original.replace(/(action = "commit",\s+authorization = "ask")/, '$1, before = "Review the staged diff"');
    const file = join(s.root, 'task.toml');
    const source = custom
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace('# issue.number = 123', 'issue.number = 1');
    write(file, source);
    await s.prepareContract(file);
    assert.deepEqual(cli('task').tasks, [{ task: '001', issue: 1, issue_url: 'https://github.com/test/repo/issues/1', delivery_mode: 'github-issue.commit-push', target_branch: 'main' }]);
    assert.equal(cli('001.steps').steps_prompt, cli('001').contract.steps_prompt);
    assert.match(cli('001.steps').steps_prompt, /ask/);
    const steps = cli('001.steps').steps;
    assert.equal(steps.find(step => step.action === 'commit').description, 'Commit the changes');
    assert.equal(steps.find(step => step.action === 'commit').before, 'Review the staged diff');
    assert.deepEqual(steps.map(({ command, helper, check, ...step }) => step), cli('001').contract.steps);
    assert.deepEqual(steps.map(step => step.command), [undefined, undefined, 'gidd 001.issue.push', 'gidd 001.workspace.prepare', undefined, undefined, undefined, undefined,
      'gidd 001.push', 'gidd 001.close-issue', 'gidd 001.cleanup']);
    assert.equal(cli('001.commands').code, 2);
    assert.equal(JSON.parse(readFileSync(join(s.target + '.gidd', 'tasks/001/state.json'), 'utf8')).contract, undefined);
    const active = cli('task.contract.recent', 'github-issue.publish.commit-push').recent[0];
    assert.equal(active.source, 'active');
    assert.deepEqual(cli('task.contract.recent', 'github-issue.pull.commit-push').recent, []);
    assert.deepEqual(cli('task.contract.recent', 'github-issue.publish.toml').recent, []);
    assert.equal(readFileSync(active.path, 'utf8'), source);
    write(active.path, source + '\n# changed after registration');
    assert.equal(cli('001.steps').code, 2);
    write(active.path, source);
    await s.invoke('cleanup', ['1']);
    assert.deepEqual(cli('task').tasks, []);
    const [archive] = cli('task.contract.recent', 'github-issue.publish.commit-push').recent;
    assert.equal(archive.source, 'archive');
    assert.equal(archive.mode, undefined);
    assert.deepEqual(Object.keys(archive).sort(), ['path', 'source', 'task']);
    const snapshot = readFileSync(archive.path, 'utf8');
    assert.equal(snapshot, source);
    assert.ok(archive.path.endsWith('contract.toml'));
    const expired = join(dirname(dirname(archive.path)), '002-' + (Date.now() - 101 * 86400000) +
      '-01234567-89ab-4def-8012-3456789abcde', 'contract.toml');
    write(expired, snapshot);
    assert.deepEqual(cli('task.contract.recent', 'github-issue.publish.commit-push').recent.map(row => row.path), [archive.path]);
    const archivedState = readFileSync(join(dirname(archive.path), 'state.json'));
    // Simulate a crash before the full registration state was compacted.
    const largeContract = snapshot + '\n#' + '"'.repeat(600000);
    write(expired, largeContract);
    const fullState = JSON.stringify({ ...JSON.parse(archivedState), registered_contract_text: largeContract,
      contract_sha256: createHash('sha256').update(largeContract).digest('hex') });
    assert.ok(Buffer.byteLength(fullState) > 1024 * 1024);
    write(join(dirname(expired), 'state.json'), fullState);
    const two = cli('task.contract.recent', 'github-issue.publish.commit-push');
    assert.equal(two.recent.length, 2);
    assert.equal(two.contract_template_directory, helper.contract_template_directory);
    for (const age of [102, 103]) {
      const directory = join(dirname(dirname(archive.path)), age + '-' + (Date.now() - age * 86400000) +
        '-01234567-89ab-4def-8012-3456789abcde');
      write(join(directory, 'contract.toml'), snapshot);
      write(join(directory, 'state.json'), archivedState);
    }
    const three = cli('task.contract.recent', 'github-issue.publish.commit-push');
    assert.equal(three.total, 4);
    assert.equal(cli('task.contract.recent').total, 4);
    assert.deepEqual(three.recent.map(item => item.task), ['001', '002', '102']);
    const edited = snapshot.replace(/(authorization\s*=\s*)"ask"/, '$1"auto"');
    assert.notEqual(edited, snapshot);
    write(archive.path, edited);
    assert.deepEqual(cli('task.contract.recent', 'github-issue.publish.commit-push').recent.map(row => row.task), ['002', '102', '103']);
    write(archive.path, snapshot);
    assert.equal(three.contract_template_directory, helper.contract_template_directory);
    assert.ok(three.recent.every(item => !Object.hasOwn(item, 'contract_template')));
    assert.ok(existsSync(expired));
    const damaged = expired.replace('002-', '001-');
    write(damaged, 'steps = [');
    const brokenContract = expired.replace('002-', '004-');
    const brokenState = join(dirname(brokenContract), 'state.json');
    const archivedNotes = join(dirname(brokenContract), 'notes.json');
    write(brokenContract, snapshot);
    write(brokenState, '{');
    write(archivedNotes, '[]');
    const retryContract = expired.replace('002-', '005-');
    const retryNotes = join(dirname(retryContract), 'notes.json');
    write(retryContract, snapshot);
    fs.mkdirSync(retryNotes); // unlink must fail on all platforms.
    const draft = cli('task.new');
    assert.equal(draft.code, 0);
    assert.equal(draft.archive_warnings.length, 3);
    assert.equal(draft.archive_warnings.find(w => w.path === retryNotes)?.code, 'archive_cleanup_failed');
    assert.ok(existsSync(retryContract));
    fs.rmdirSync(retryNotes);
    assert.deepEqual(draft.archive_warnings.find(w => w.path === damaged), { path: damaged, code: 'task_contract_unreadable' });
    const warning = draft.archive_warnings.find(w => w.path === brokenState);
    assert.equal(warning.code, 'data_record_invalid');
    assert.match(warning.hint, /恢复.*state\.json/);
    assert.equal(readFileSync(brokenState, 'utf8'), '{');
    assert.equal(readFileSync(brokenContract, 'utf8'), snapshot);
    assert.equal(readFileSync(archivedNotes, 'utf8'), '[]');
    assert.deepEqual(cli('task.contract.recent', 'github-issue.publish.commit-push').recent.map(row => row.path), [archive.path]);
    assert.equal(readFileSync(damaged, 'utf8'), 'steps = [');
    assert.equal(existsSync(dirname(expired)), false);
    assert.ok(existsSync(archive.path));
    assert.equal(draft.task, '002');
    assert.equal(draft.hint, undefined);
    assert.doesNotMatch(cli('002.steps').hint, /\.ref/);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), readFileSync(join(helper.contract_template_directory, 'issue.md'), 'utf8'));
    assert.equal(cli('002.workspace.prepare', 'extra').code, 2);
    write(brokenState, JSON.stringify({ contract_sha256: createHash('sha256').update(snapshot).digest('hex') }));
    assert.equal(cli('task.new').task, '003');
    assert.equal(existsSync(dirname(brokenContract)), false);
    assert.equal(existsSync(dirname(retryContract)), false);
    assert.equal(cli('task').tasks.at(-1).task, '003');
    assert.equal(readFileSync(draft.contract_path, 'utf8'), '');
    assert.equal(Object.hasOwn(helper, 'hint'), false);
    const blank = cli('002.steps');
    assert.equal(blank.phase, 'configure_contract');
    assert.equal(blank.issue_format, undefined);
    assert.match(blank.hint, /gidd task\.contract\.helper.*gidd task\.contract\.recent <模板名>.*本次任务.*ask 或 auto.*contract_path.*保存后再次运行 gidd 002\.steps/);
    assert.equal(blank.next, 'gidd task.contract.helper');
    assert.equal(blank.helper, undefined);
    write(draft.contract_path, 'invalid toml');
    const broken = cli('002.steps');
    assert.equal(broken.helper, 'gidd task.contract.helper');
    assert.equal(broken.next, undefined);
    assert.match(broken.hint, /TOML 语法.*gidd 002\.steps/);
    write(draft.contract_path, custom.replace('authorization = "ask"', 'authorization = "invalid"'));
    const invalid = cli('002.steps');
    assert.match(invalid.field, /authorization$/);
    assert.match(invalid.hint, /询问用户/);
    write(draft.contract_path, custom.replace(/steps = \[\r?\n[\s\S]*?\r?\n\]/, 'steps = []'));
    assert.equal(cli('002.steps').field, 'steps');
    write(draft.contract_path, custom.replace('D:/path/to/repository', s.target.replaceAll('\\','/')));
    assert.ok(cli('task.contract.recent', 'github-issue.publish.commit-push').recent.some(item => item.task === '002'));
    const initial = cli('002.steps');
    assert.equal(initial.hint, 'issue.md 仍是初始模板，应优先完善。');
    assert.doesNotMatch(initial.hint, /\.note/);
    assert.match(initial.notes.hint, /gidd 002\.note/);
    assert.equal(initial.helper, undefined);
    assert.equal(initial.next, undefined);
    write(draft.issue_path, '# Missing body');
    const badIssue = cli('002.steps');
    assert.equal(cli('002.issue.check').format.code, 'draft_issue_invalid');
    assert.match(badIssue.hint, /issue_write.*一级标题.*正文/);
    assert.equal(cli('002.issue.push').details.code, 'draft_issue_invalid');
    write(draft.issue_path, '# Changed title\n\nAcceptance criteria');
    const filled = cli('002.steps');
    const checked = cli('002.issue.check');
    assert.equal(checked.issue_path, draft.issue_path);
    assert.deepEqual(checked.format, { valid: true, template: false, title: 'Changed title' });
    assert.match(filled.hint, /issue_confirm/);
    assert.equal(filled.next, undefined);
    assert.equal(cli('002').contract.github.issue, undefined);
    assert.ok(cli('002.steps').steps.some(step => step.command === 'gidd 002.workspace.prepare'));
    write(draft.issue_path, '# Changed title\n\nUpdated criteria');
    assert.ok(cli('002.steps').steps.every(step => !Object.hasOwn(step, 'status')));
    assert.equal(cli('002.note', 'Special case').notes[0].text, 'Special case');
    assert.ok(cli('task.contract.recent', 'github-issue.publish.commit-push').recent.some(item => item.task === '002'));
    assert.equal(cli('002.ref', 'exclude').code, 0);
    assert.ok(!cli('task.contract.recent', 'github-issue.publish.commit-push').recent.some(item => item.task === '002'));
    assert.equal(cli('002.state', 'step', 'unknown', 'done').code, 2);
    const existing = readFileSync(draft.contract_path, 'utf8').replace('# issue.number = 123', 'issue.number = 2');
    write(draft.contract_path, existing);
    await s.invoke('workspace.prepare', ['002']);
    assert.deepEqual(cli('002').notes, { count: 1, hint: '运行 gidd 002.note 查看笔记内容。' });
    assert.equal(cli('002.ref').reference, 'exclude');
    assert.equal(cli('002.note').notes[0].text, 'Special case');
    assert.equal(cli('002').issue.number, 2);
    assert.equal(cli('002.steps').task, '002');
    assert.ok(cli('002.steps').steps.some(step => step.command === 'gidd 002.push'));
    const retire = await s.invoke('cleanup', ['2']);
    assert.equal(retire.status, 'confirmation_required');
    await s.invoke('cleanup', ['2', '--confirm', retire.next.split(' ').at(-1)]);
    assert.ok(!cli('task.contract.recent', 'github-issue.publish.commit-push').recent.some(item => item.task === '002'));
    const next = cli('task.new');
    write(next.contract_path, custom.replace('D:/path/to/repository', s.target.replaceAll('\\','/')));
    write(next.issue_path, '# From Markdown\n\n    code block  \n');
    s.control.nextIssue = 1001;
    assert.equal(cli(next.task + '.workspace.prepare').details.code, 'issue_binding_required');
    const created = await s.invoke('issue.push', [next.task]);
    assert.equal(s.control.issues.get(1001).body, '    code block  \n');
    assert.equal((await s.invoke('issue.compare', [next.task])).issue_sync.status, 'equal');
    const posts = s.control.calls.filter(args => args.includes('POST')).length;
    await s.invoke('issue.push', [next.task]);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, posts);
    assert.equal(cli(next.task).workspace.state, 'not_prepared');
    await s.invoke('workspace.prepare', [next.task]);
    assert.equal(cli(next.task).issue.number, 1001);
    assert.equal(cli(next.task).notes, undefined);
    assert.deepEqual(cli('task', '--issue', '1001').tasks.map(row => row.task), [next.task]);
    assert.deepEqual(cli('task', '--issue', '999').tasks, []);
    assert.equal(cli('1001.steps').code, 2);
    assert.equal(existsSync(join(s.target + '.gidd', 'tasks', '1001')), false);
    assert.equal(created.issue_created, true);
    assert.equal(readFileSync(join(s.target + '.gidd', 'tasks', next.task, 'issue.md'), 'utf8'), '# From Markdown\n\n    code block  \n');
    write(next.issue_path, '# From Markdown\n\nUpdated acceptance');
    assert.equal((await s.invoke('issue.push', [next.task])).issue_sync.status, 'pushed');
    assert.equal(s.control.issues.get(1001).body, 'Updated acceptance');
  } finally { await s.dispose(); }
});
