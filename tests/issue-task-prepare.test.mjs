import { test } from 'node:test';
import { unlinkSync } from 'node:fs';
import { doctor } from '../skills/gidd/scripts.js/commands/doctor/index.mjs';
import { checkPushBranchOwner } from '../skills/gidd/scripts.js/shared/task-registration.mjs';
import { readTask, readTasks } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { assert, existsSync, join, readFileSync, write } from './support/helpers.mjs';
import { contributionTask, installation, noPreparedResources, taskCli } from './support/issue-task.mjs';

test('a PR base reserves its branch upstream and not on the fork', () => {
  const upstream = 'https://github.com/upstream/repo', fork = 'https://github.com/test/repo';
  const active = { issue: 7, workspace: 'active', target_branch: 'main',
    delivery: { mode: 'github-issue.pr-create', remote: { github: upstream, push: { repository: fork } } },
    contract: { workspace: 'worktree', push_from: 'work' } };
  const proposed = repository => ({ issue: 8, target_branch: 'release',
    delivery: { mode: 'github-issue.pr-merge', remote: { push: { repository } } },
    contract: { workspace: 'worktree', push_from: 'work', git: { push_branch: 'main' } } });
  checkPushBranchOwner(proposed(fork), [active]);
  assert.throws(() => checkPushBranchOwner(proposed(upstream), [active]), /delivery_push_branch_in_use/);
  assert.throws(() => checkPushBranchOwner(active, [{ ...proposed(upstream), workspace: 'other' }]), /delivery_push_branch_in_use/);
});

test('community preparation pins the selected upstream commit across retries without a local target', async t => {
  const s = installation(t);
  try {
    const draft = await contributionTask(s, { git: { fetch_branch: 'next', work_branch: 'fix-7', push_branch: 'review/fix-7' } });
    const { task, upstreamHead } = draft;
    s.native(['branch', '-m', 'develop']);
    const base = s.native(['commit-tree', 'HEAD^{tree}', '-p', upstreamHead, '-m', 'Before interruption']);
    s.native(['push', s.control.fetchBare, base + ':refs/heads/next']);
    write(join(s.target, 'tracked.txt'), 'local edits\n');
    s.control.calls.length = 0;
    const steps = await s.invoke('steps', [task]);
    assert.equal(steps.contribution.issue_url, 'https://github.com/upstream/repo/issues/7');
    assert.deepEqual(steps.contribution.fetch, { repository: 'https://github.com/upstream/repo', branch: 'next' });
    assert.deepEqual(steps.contribution.head, { repository: 'https://github.com/test/repo', branch: 'review/fix-7' });
    assert.deepEqual(steps.contribution.base, { repository: 'https://github.com/upstream/repo', branch: 'main' });
    assert.equal(steps.contribution.pr_path, join(draft.directory, 'pr.md'));
    assert.ok(s.control.calls.every(args => !args.some(arg => ['api', 'auth', 'push', 'fetch', 'ls-remote'].includes(arg))));
    await s.invoke('issue.pull', [task]);
    const original = readFileSync(draft.contract_path, 'utf8');
    write(draft.contract_path, original.replaceAll('upstream/repo', 'other/repo'));
    await assert.rejects(s.invoke('steps', [task]), /issue_binding_mismatch/);
    write(draft.contract_path, original);
    s.control.fetchFailure = true;
    await assert.rejects(s.invoke('workspace.prepare', [task]), /delivery_remote_failed/);
    s.control.fetchFailure = false;
    const moved = s.native(['commit-tree', 'HEAD^{tree}', '-p', base, '-m', 'New changes']);
    s.native(['push', s.control.fetchBare, moved + ':refs/heads/next']);
    const result = await s.invoke('workspace.prepare', [task]);
    assert.equal(result.workspace.start_commit, base);
    assert.equal(s.native(['rev-parse', 'HEAD'], result.workspace.path), base);
    assert.equal(s.native(['branch', '--show-current']), 'develop');
    assert.equal(s.native(['branch', '--list', 'main']), '');
    assert.equal(s.native(['for-each-ref', 'refs/gidd/delivery/']), '');
    assert.equal(readFileSync(join(s.target, 'tracked.txt'), 'utf8'), 'local edits\n');
    s.control.calls.length = 0;
    assert.equal((await s.invoke('workspace.prepare', [task])).workspace.path, result.workspace.path);
    assert.ok(s.control.calls.every(args => !args.some(arg => ['api', 'auth', 'push', 'fetch', 'ls-remote'].includes(arg))));
  } finally { await s.dispose(); }
});

test('a fork Issue and an upstream contribution with the same number have distinct owners', async t => {
  const s = installation(t);
  try {
    const original = await s.invoke('workspace', ['7']);
    const draft = await contributionTask(s, { git: { work_branch: 'another-7' } });
    await s.invoke('issue.pull', [draft.task]);
    const upstream = await s.invoke('workspace.prepare', [draft.task]);
    assert.equal(original.issue.url, 'https://github.com/test/repo/issues/7');
    assert.equal(upstream.issue.url, 'https://github.com/upstream/repo/issues/7');
    assert.notEqual(upstream.workspace.path, original.workspace.path);
    assert.equal((await s.invoke('steps', [draft.task])).issue_sync.url, upstream.issue.url);
    assert.equal((await s.invoke('status', ['001'])).issue.url, original.issue.url);
    assert.equal((await s.invoke('status', [draft.task])).issue.url, upstream.issue.url);
    assert.equal(taskCli(s.target)('task.new', '--replace', draft.task).details.code, 'delivery_not_applicable');
  } finally { await s.dispose(); }
});

test('workspace registration retains its plan after preparation fails and repeats offline', async (t) => {
  const s = installation(t);
  try {
    s.control.fetchFailure = true;
    await assert.rejects(s.invoke('workspace', ['1', 'github-issue.merge-push']), /delivery_remote_failed/);
    const registered = await s.invoke('status', ['1']);
    assert.equal(registered.workspace.state, 'needs_check');
    assert.equal(registered.issue.number, 1);
    assert.equal(registered.workspace.delivery_mode, 'github-issue.merge-push');
    assert.equal(registered.next, 'gidd 001.workspace.prepare');
    await noPreparedResources(s, s.initial);
    s.control.fetchFailure = false;
    s.select('github-issue.commit-push');
    const prepared = await s.invoke('workspace', ['1']);
    assert.equal(prepared.workspace.branch, 'gidd-issue-1');
    const state = readFileSync(join(s.target + '.gidd', 'tasks/001/state.json'), 'utf8');
    s.control.calls.length = 0;
    const repeated = await s.invoke('workspace', ['1']);
    assert.equal(repeated.workspace.path, prepared.workspace.path);
    assert.ok(s.control.calls.every(args => !args.some(arg => ['api', 'auth', 'push', 'fetch', 'ls-remote'].includes(arg))));
    assert.equal(readFileSync(join(s.target + '.gidd', 'tasks/001/state.json'), 'utf8'), state);
  } finally { await s.dispose(); }
});

test('Issue numbers are scoped to the push repository while work branches stay exclusive', async t => {
  const s = installation(t);
  try {
    const origin = 'https://github.com/test/repo', other = 'https://github.com/test/other';
    const secondIssue = { ...s.control.issues.get(7), node_id: 'OTHER_7', title: 'Other repository',
      html_url: other + '/issues/7' };
    s.control.intercept = (exe, args) => {
      if (exe === process.execPath && args.at(-1) === 'repos/test/other/issues/7') {
        assert.ok(args.includes('GET'));
        return { ok: true, text: JSON.stringify(secondIssue) };
      }
    };
    const draft = (name, url) => {
      const path = s.contractFile(name, { number: 7 }, 'github-issue.merge-push');
      write(path, readFileSync(path, 'utf8').replace('[git]', '[git]\npush_url = "' + url + '"'));
      return s.loadContract(path);
    };
    const prepare = task => s.invoke('workspace.prepare', [task.task]);
    const first = await draft('first', origin + '.git');
    const a = await prepare(first);
    const second = await draft('second', other + '.git');
    // Both contracts fetch from origin and initially request gidd-issue-7.
    await assert.rejects(prepare(second), error =>
      error.message === 'worktree_branch_exists' && error.details.owner_issue_url === origin + '/issues/7');
    write(second.contract_path, readFileSync(second.contract_path, 'utf8').replace('[git]', '[git]\nwork_branch = "other-7"'));
    const b = await prepare(second);
    assert.notEqual(a.workspace.path, b.workspace.path);
    const rows = taskCli(s.target)('task', '--issue', '7').tasks;
    assert.deepEqual(rows.map(row => [row.task, row.issue_url]), [[first.task, origin + '/issues/7'], [second.task, other + '/issues/7']]);
    const report = await s.track(doctor(s.target, { offline: true }));
    for (const id of ['folder.gidd', 'folder.gidd.remote'])
      assert.equal(report.checks.find(check => check.id === id).status, 'ready');
    assert.throws(() => readTask({ path: s.target + '.gidd' }, 7), /issue_ambiguous/);
    for (const [task, workspace, repository, issue] of [[first, a.workspace, origin, s.control.issues.get(7)],
      [second, b.workspace, other, secondIssue]]) {
      const status = await s.invoke('status', [task.task]);
      assert.equal(status.target.remote.fetch.repository, origin);
      assert.equal(status.target.remote.push.repository, repository);
      assert.equal(status.issue.url, issue.html_url);
      assert.equal(status.workspace.path, workspace.path);
      assert.ok(readFileSync(task.issue_path, 'utf8').includes(issue.title));
      assert.equal((await prepare(task)).workspace.path, workspace.path);
    }
    // SSH and HTTPS identify the same repository even with different branch names.
    const duplicate = await draft('duplicate', 'git@github.com:test/repo.git');
    write(duplicate.contract_path, readFileSync(duplicate.contract_path, 'utf8').replace('[git]', '[git]\nwork_branch = "duplicate-7"'));
    await assert.rejects(prepare(duplicate), { message: 'issue_registered' });
    assert.equal(readTasks({ path: s.target + '.gidd' }).length, 2);
  } finally { await s.dispose(); }
});

test('first registration failures retain the contract in the retry context and release the lock', async (t) => {
  const s = installation(t);
  try {
    const data = s.target + '.gidd';
    const draft = await s.loadContract(s.contractFile('first', { number: 1 }, 'github-issue.commit-push'));
    unlinkSync(join(data, 'storage.json'));
    await assert.rejects(s.invoke('workspace.prepare', [draft.task]), error => {
      assert.equal(error.message, 'data_needs_attention');
      assert.equal(error.workspace.issue, 1);
      assert.equal(error.workspace.contract.workspace, 'target');
      assert.equal(error.workspace.retry, 'gidd 001.workspace.prepare');
      return true;
    });
    assert.equal(existsSync(join(data, '.lock')), false);
    assert.equal(existsSync(join(data, 'tasks/001/state.json')), false);
    assert.ok(s.control.calls.every(args => !args.some(arg => ['auth', 'api', 'fetch', 'push'].includes(arg))));
  } finally { await s.dispose(); }
});

test('target update interruption resumes its saved commit even after the remote advances again', async (t) => {
  const s = installation(t);
  try {
    const incoming = s.advanceRemote();
    s.control.intercept = (exe, args) => {
      if (!args.includes('--ff-only')) return;
      s.native(args.slice(args.indexOf('-C') + 2));
      return { ok: false, reason: 'command_failed' };
    };
    await assert.rejects(s.command('workspace', ['2']), /delivery_remote_failed/);
    const saved = JSON.parse(readFileSync(join(s.target + '.gidd', 'tasks', s.taskId(2), 'state.json'), 'utf8'));
    assert.equal(saved.preparation.start_commit, incoming);
    assert.equal(s.native(['rev-parse', 'main']), incoming);
    s.control.intercept = null;
    s.advanceRemote();
    const resumed = await s.command('workspace', ['2']);
    assert.equal(resumed.workspace.start_commit, incoming);
    assert.equal(s.native(['rev-parse', 'main']), incoming);
    assert.equal(s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']), '');
    assert.equal(JSON.parse(readFileSync(join(s.target + '.gidd', 'tasks', s.taskId(2), 'state.json'), 'utf8')).preparation, undefined);
  } finally { await s.dispose(); }
});

test('failed allocation cleanup retains the Issue plan and permits preparation again', async (t) => {
  const s = installation(t);
  try {
    s.control.intercept = (exe, args) => args.includes('worktree') && args.includes('add')
      ? { ok: false, reason: 'command_failed' } : undefined;
    await assert.rejects(s.command('workspace', ['2']), /worktree_git_failed/);
    const state = join(s.target + '.gidd', 'tasks', s.taskId(2), 'state.json');
    const planned = (await s.command('status', ['2'])).contract;
    assert.equal((await s.command('status', ['2'])).workspace.state, 'needs_check');
    const aborted = await s.command('cleanup', ['2']);
    assert.equal(aborted.preparation_aborted, true);
    assert.equal(aborted.registration_removed, false);
    assert.ok(existsSync(state));
    assert.equal(s.native(['branch', '--list', 'gidd-issue-2']), '');
    s.control.intercept = null;
    const resumed = await s.command('workspace', ['2']);
    assert.equal(resumed.workspace.state, 'assigned');
    assert.deepEqual(resumed.contract, planned);
  } finally { await s.dispose(); }
});

test('symbolic recovery refs cannot delete the target branch during cleanup', async (t) => {
  const s = installation(t);
  try {
    s.advanceRemote(); s.control.fetchFailure = true;
    await assert.rejects(s.command('workspace', ['2']), /delivery_remote_failed/);
    const state = join(s.target + '.gidd', 'tasks', s.taskId(2), 'state.json'), saved = JSON.parse(readFileSync(state, 'utf8'));
    s.native(['update-ref', '-d', saved.preparation.reference]);
    s.native(['symbolic-ref', saved.preparation.reference, 'refs/heads/main']);
    await assert.rejects(s.command('cleanup', ['2']), /delivery_target_changed/);
    assert.equal(s.native(['rev-parse', 'main']), s.initial);
    assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), saved);
  } finally { await s.dispose(); }
});

test('cleanup resolves Task housekeeping after allocation was committed', async (t) => {
  const s = installation(t);
  try {
    let checks = 0;
    s.control.intercept = (exe, args) => {
      if (args.includes('symbolic-ref') && args.at(-1).startsWith('refs/gidd/delivery/') && ++checks === 2)
        return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(s.command('workspace', ['2']), /process_timeout/);
    const state = join(s.target + '.gidd', 'tasks', s.taskId(2), 'state.json'), task = JSON.parse(readFileSync(state, 'utf8'));
    assert.ok(task.workspace && task.preparation);
    const registry = JSON.parse(readFileSync(join(s.target + '.gidd', 'storage.json'), 'utf8'));
    assert.equal(registry.worktrees[task.workspace].preparation, undefined);
    s.control.intercept = null;
    const cleared = await s.command('cleanup', ['2']);
    assert.equal(cleared.workspace.state, 'available');
    assert.equal(existsSync(state), false);
    assert.equal(s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']), '');
  } finally { await s.dispose(); }
});

test('PR preparation checks remote branches; parallel workspaces never share a guessed current task', async (t) => {
  const s = installation(t);
  try {
    s.native(['branch', 'absent']);
    s.native(['checkout', 'absent']);
    const path = s.contractFile('existing-4', { number: 4 });
    const mainContract = readFileSync(path, 'utf8');
    write(path, mainContract.replace('branch = "main"', 'branch = "absent"'));
    await assert.rejects(s.command('workspace', ['4']), /delivery_remote_target_missing/);
    s.native(['checkout', 'main']);
    // Preparation failure retains the plan; changing checkout cannot retarget it.
    const pending = readTasks({ path: s.target + '.gidd' }).find(task => task.issue === 4);
    assert.equal(pending.target_branch, 'absent');
    await s.invoke('cleanup', ['4']);
    write(path, mainContract);
    s.native(['push', s.bare, 'main:refs/heads/gidd-issue-6']);
    await assert.rejects(s.command('workspace', ['6']), /delivery_remote_branch_exists/);
    const a = await s.command('workspace', ['4']);
    const b = await s.command('workspace', ['5']);
    assert.notEqual(a.workspace.path, b.workspace.path);
    s.change(a.workspace.path, 'one'); s.change(b.workspace.path, 'two');
    assert.equal((await s.command('push', ['4'], a.workspace.path)).pushed_branch, 'gidd-issue-4');
    assert.equal(s.native(['branch', '--list', 'gidd-issue-5'], s.bare), '');
    assert.equal((await s.command('push', ['5'])).pushed_branch, 'gidd-issue-5');
    assert.equal(s.native(['rev-parse', 'main'], s.bare), s.initial);
    await assert.rejects(s.command('push', ['999']), /task_required/);
  } finally { await s.dispose(); }
});

for (const [issue, mode] of [[1, 'github-issue.commit-push'], [2, 'github-issue.merge-push'], [7, 'github-issue.pr-merge']]) {
  test(`${mode} preparation fast-forwards only the target and records its updated starting point`, async (t) => {
    const s = installation(t);
    try {
      const incoming = s.advanceRemote();
      s.native(['branch', 'keep-branch']); s.native(['tag', 'keep-tag']);
      s.native(['tag', 'remote-tag', incoming], s.bare);
      s.native(['update-ref', 'refs/remotes/origin/main', s.initial]);
      s.native(['update-ref', 'refs/remotes/origin/stale', s.initial]);
      s.native(['config', 'fetch.prune', 'true']); s.native(['config', 'fetch.pruneTags', 'true']);
      s.native(['config', 'branch.main.mergeOptions', '--squash --autostash --overwrite-ignore']);
      s.control.calls.length = 0;
      const prepared = await s.command('workspace', [String(issue)]);
      assert.equal(prepared.workspace.delivery_mode, mode);
      assert.equal(prepared.workspace.start_commit, incoming);
      assert.equal(s.native(['rev-parse', 'HEAD'], prepared.workspace.path), incoming);
      assert.equal(s.native(['rev-parse', 'main']), incoming);
      assert.equal(readFileSync(join(s.target, 'tracked.txt'), 'utf8'), 'remote update\n');
      assert.equal(s.native(['rev-parse', 'keep-branch']), s.initial);
      assert.equal(s.native(['tag', '--list']), 'keep-tag');
      assert.equal(s.native(['rev-parse', 'refs/remotes/origin/main']), s.initial);
      assert.equal(s.native(['rev-parse', 'refs/remotes/origin/stale']), s.initial);
      assert.equal(s.native(['rev-parse', 'main'], s.bare), incoming);
      assert.equal(s.control.calls.some(args => args.includes('push')), false);
      assert.equal(s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']), '');
    } finally { await s.dispose(); }
  });

  for (const state of ['ahead', 'diverged']) test(`${mode} preparation stops when the local target is ${state}`, async (t) => {
    const s = installation(t);
    try {
      const incoming = state === 'diverged' ? s.advanceRemote() : s.initial;
      const local = s.change(s.target, 'unpublished work');
      await assert.rejects(s.command('workspace', [String(issue)]), new RegExp('delivery_target_' + state));
      await noPreparedResources(s, local);
      assert.equal(s.native(['rev-parse', 'main'], s.bare), incoming);
      assert.equal(readFileSync(join(s.target, 'tracked.txt'), 'utf8'), 'unpublished work\n');
      assert.equal(s.control.calls.some(args => args.includes('push')), false);
    } finally { await s.dispose(); }
  });

  test(`${mode} preparation handles an absent remote target without publishing it`, async (t) => {
    const s = installation(t);
    try {
      s.native(['update-ref', '-d', 'refs/heads/main'], s.bare);
      if (mode === 'github-issue.pr-merge') {
        await assert.rejects(s.command('workspace', [String(issue)]), /delivery_remote_target_missing/);
        await noPreparedResources(s, s.initial);
      } else {
        const prepared = await s.command('workspace', [String(issue)]);
        assert.equal(prepared.workspace.start_commit, s.initial);
      }
      assert.equal(s.native(['for-each-ref', '--format=%(refname)'], s.bare), '');
      assert.equal(s.control.calls.some(args => args.includes('fetch') || args.includes('push')), false);
    } finally { await s.dispose(); }
  });

  test(`${mode} resume leaves an outdated target and the original starting point unchanged offline`, async (t) => {
    const s = installation(t);
    try {
      const prepared = await s.command('workspace', [String(issue)]);
      s.advanceRemote();
      const recordPath = mode === 'github-issue.commit-push'
        ? join(s.target + '.gidd', 'tasks', String(issue).padStart(3, '0'), 'state.json')
        : join(s.target + '.gidd', 'storage.json');
      const record = readFileSync(recordPath, 'utf8');
      s.control.intercept = (exe, args) => {
        assert.notEqual(exe, process.execPath);
        assert.ok(!args.some(arg => ['ls-remote', 'fetch', 'push'].includes(arg)));
      };
      const resumed = await s.command('status', [String(issue)]);
      assert.equal(resumed.workspace.start_commit, s.initial);
      assert.equal(resumed.workspace.head, s.initial);
      assert.equal(s.native(['rev-parse', 'main']), s.initial);
      assert.equal(readFileSync(recordPath, 'utf8'), record);
    } finally { await s.dispose(); }
  });
}

test('preparation preserves target edits, hidden index changes and unfinished Git operations', async (t) => {
  const s = installation(t);
  try {
    s.advanceRemote();
    write(join(s.target, 'tracked.txt'), 'keep me\n');
    await assert.rejects(s.command('workspace', ['2']), /delivery_target_dirty/);
    assert.equal(readFileSync(join(s.target, 'tracked.txt'), 'utf8'), 'keep me\n');
    for (const flag of ['assume-unchanged', 'skip-worktree']) {
      s.native(['update-index', '--' + flag, 'tracked.txt']);
      await assert.rejects(s.command('workspace', ['2']), /delivery_target_index_flags/);
      s.native(['update-index', '--no-' + flag, 'tracked.txt']);
    }
    s.native(['restore', 'tracked.txt']);
    write(join(s.target, 'keep.tmp'), 'user file');
    await assert.rejects(s.command('workspace', ['2']), /delivery_target_dirty/);
    assert.equal(readFileSync(join(s.target, 'keep.tmp'), 'utf8'), 'user file');
    unlinkSync(join(s.target, 'keep.tmp'));
    for (const marker of ['MERGE_HEAD', 'index.lock']) {
      write(join(s.target, '.git', marker), s.initial + '\n');
      await assert.rejects(s.command('workspace', ['2']), /delivery_target_busy/);
      assert.equal(readFileSync(join(s.target, '.git', marker), 'utf8'), s.initial + '\n');
      unlinkSync(join(s.target, '.git', marker));
    }
    await noPreparedResources(s, s.initial);
    assert.equal(s.native(['stash', 'list']), '');
    // No checkout update is needed when tips match, so existing edits survive.
    await s.command('cleanup', ['2']);
    s.native(['update-ref', 'refs/heads/main', s.initial], s.bare);
    write(join(s.target, 'tracked.txt'), 'keep me\n');
    await s.command('workspace', ['2']);
    assert.equal(readFileSync(join(s.target, 'tracked.txt'), 'utf8'), 'keep me\n');
  } finally { await s.dispose(); }
});

test('preparation rejects fetch failures and concurrent target changes before allocating resources', async (t) => {
  for (const state of ['fetch-failure', 'branch-switch', 'allocation-race']) {
    const s = installation(t);
    try {
      const incoming = s.advanceRemote();
      let retained = s.initial;
      if (state === 'fetch-failure') s.control.fetchFailure = true;
      else s.control.intercept = (exe, args) => {
        if (state === 'branch-switch' && args.includes('fetch')) {
          s.control.intercept = null; s.native(['checkout', '-b', 'changed']);
        } else if (state === 'allocation-race' && args.includes('core.hooksPath=NUL') &&
            args.includes('rev-parse') && args.at(-1) === 'refs/heads/main^{commit}') {
          s.control.intercept = null; retained = s.change(s.target, 'concurrent update');
        }
      };
      await assert.rejects(s.command('workspace', ['2']), new RegExp(state === 'fetch-failure'
        ? 'delivery_remote_failed' : state === 'branch-switch' ? 'delivery_target_branch_mismatch' : 'delivery_target_changed'));
      await noPreparedResources(s, retained);
      assert.equal(s.native(['rev-parse', 'main'], s.bare), incoming);
    } finally { await s.dispose(); }
  }
});

test('preparation rejects occupied resources and closed Issues before advancing the target', async (t) => {
  const s = installation(t);
  try {
    s.advanceRemote();
    s.native(['branch', 'gidd-issue-2']);
    await assert.rejects(s.command('workspace', ['2']), /worktree_branch_exists/);
    s.native(['push', s.bare, 'main:refs/heads/gidd-issue-7']);
    await assert.rejects(s.command('workspace', ['7']), /delivery_remote_branch_exists/);
    s.control.issues.get(1).state = 'closed';
    await assert.rejects(s.command('workspace', ['1']), /issue_closed/);
    assert.equal(s.native(['rev-parse', 'main']), s.initial);
    s.control.issues.get(1).state = 'open';
    await s.command('workspace', ['1']);
    const target = s.native(['rev-parse', 'main']);
    s.advanceRemote(); s.control.calls.length = 0;
    assert.equal((await s.command('workspace', ['1'])).issue.number, 1);
    await assert.rejects(s.command('workspace', ['10']), /delivery_context_exists/);
    assert.equal(s.native(['rev-parse', 'main']), target);
    assert.equal(s.control.calls.some(args => args.includes('fetch') || args.includes('ls-remote')), false);
  } finally { await s.dispose(); }
});

for (const issue of [1, 2]) test(`Issue ${issue} preparation rejects a missing explicit fetch branch`, async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('missing-source', { number: issue });
    write(file, readFileSync(file, 'utf8').replace('[git]', '[git]\nfetch_branch = "missing-source"'));
    await assert.rejects(s.prepareContract(file), /delivery_remote_target_missing/);
    await noPreparedResources(s, s.initial);
  } finally { await s.dispose(); }
});
