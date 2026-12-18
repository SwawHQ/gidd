import { test } from 'node:test';
import { doctor } from '../skills/gidd/scripts.js/commands/doctor/index.mjs';
import { assert, existsSync, join, readFileSync, write } from './support/helpers.mjs';
import { contributionTask, installation } from './support/issue-task.mjs';

const title = 'Handle missing input';
const body = 'Refs #7\n\nVerified with the upstream tests.';
const text = '# ' + title + '\n\n' + body;
const writes = calls => calls.filter(args => args[0] === 'pr' || args.some(arg => ['PATCH', 'PUT', 'POST', 'DELETE'].includes(arg)));

async function prepare(s, draft) {
  const { task, upstreamHead } = draft;
  const pulled = await s.invoke('issue.pull', [task]);
  assert.equal(pulled.issue_sync.status, 'pulled');
  assert.equal(pulled.issue_sync.url, s.control.issues.get(7).html_url);
  assert.match(readFileSync(draft.issue_path, 'utf8'), /Requirements and acceptance/);
  const { workspace, issue } = await s.invoke('workspace.prepare', [task]);
  assert.equal(issue.url, pulled.issue_sync.url);
  assert.equal(workspace.start_commit, upstreamHead);
  assert.equal(s.native(['rev-parse', 'HEAD'], workspace.path), upstreamHead);
  assert.equal((await s.invoke('workspace.prepare', [task])).workspace.path, workspace.path);
  return workspace;
}

test('contribution steps verify the checked out work branch offline and allow edits', async t => {
  const s = installation(t);
  try {
    const draft = await contributionTask(s, { git: { work_branch: 'work/7', push_branch: 'review/7' } });
    const { path } = await prepare(s, draft);
    const steps = () => s.invoke('steps', [draft.task]);
    const state = join(draft.directory, 'state.json');
    const before = readFileSync(state, 'utf8');
    s.control.calls.length = 0;
    s.native(['switch', '-c', 'other-work'], path);
    await assert.rejects(steps(), { message: 'workspace_branch_changed',
      details: { path, expected_branch: 'work/7', actual_branch: 'other-work' } });
    s.native(['switch', '--detach'], path);
    await assert.rejects(steps(), { message: 'workspace_branch_changed',
      details: { path, expected_branch: 'work/7', actual_branch: null } });
    s.native(['switch', 'work/7'], path);
    write(join(path, 'in-progress.txt'), 'local edits');
    const result = await steps();
    assert.equal(result.contribution.work_branch, 'work/7');
    assert.ok(result.steps.some(step => step.command === 'gidd ' + draft.task + '.push'));
    assert.equal(readFileSync(state, 'utf8'), before);
    assert.ok(s.control.calls.every(args => !args.some(arg => ['api', 'auth', 'push', 'fetch', 'ls-remote'].includes(arg))));
  } finally { await s.dispose(); }
});

test('a fork contribution starts at upstream without a local main and retains the workspace for review', async t => {
  const s = installation(t);
  try {
    s.native(['branch', '-m', 'personal']);
    const remotes = s.native(['remote', '-v']);
    const draft = await contributionTask(s, { git: { work_branch: 'work/7', push_branch: 'review/fix-7' } });
    const { task, pr_path } = draft;
    const workspace = await prepare(s, draft);
    assert.equal(workspace.branch, 'work/7');
    const head = s.change(workspace.path);
    await assert.rejects(s.invoke('pr-create', [task]), /pr_push_required/);
    assert.equal((await s.invoke('push', [task], workspace.path)).pushed_commit, head);
    assert.equal(s.native(['rev-parse', 'refs/heads/review/fix-7'], s.bare), head);
    write(pr_path, '\uFEFF' + text.replaceAll('\n', '\r\n') + '\r\n');
    const created = await s.invoke('pr-create', [task]);
    assert.equal(created.pr_created, true);
    assert.equal(created.pr_draft, true);
    assert.equal(created.pr_url, 'https://github.com/upstream/repo/pull/42');
    assert.equal(created.pushed_commit, head);
    assert.deepEqual(s.control.pr.head, { ref: 'review/fix-7', sha: head, repo: { full_name: 'test/repo' } });
    assert.deepEqual(s.control.pr.base, { ref: 'main', repo: { full_name: 'upstream/repo' } });
    assert.equal(s.control.pr.title, title);
    assert.equal(s.control.pr.body, body);
    const query = s.control.calls.find(args => args.at(-1).startsWith('repos/upstream/repo/pulls?')).at(-1);
    assert.equal(new URLSearchParams(query.split('?')[1]).get('head'), 'test:review/fix-7');
    assert.equal((await s.invoke('pr-create', [task])).pr_created, false);
    for (let retry = 0; retry < 2; retry++) {
      const ready = await s.invoke('pr-create', [task, '--ready', '42']);
      assert.equal(ready.pr, 42);
      assert.equal(ready.pr_draft, false);
      assert.equal(ready.pushed_commit, head);
    }
    const revised = s.change(workspace.path, 'address review comments');
    const pr = s.control.pr;
    for (const change of [{ state: 'closed' }, { base: { ...pr.base, ref: 'release' } },
      { head: { ...pr.head, ref: 'other' } }, { user: { login: 'other' } }]) {
      s.control.pr = { ...pr, ...change };
      await assert.rejects(s.invoke('push', [task]), /pr_changed/);
    }
    s.control.pr = { ...pr, head: { ...pr.head, sha: s.initial } };
    await assert.rejects(s.invoke('push', [task]), /pr_head_changed/);
    assert.equal(s.native(['rev-parse', 'refs/heads/review/fix-7'], s.bare), head);
    assert.equal(JSON.parse(readFileSync(join(draft.directory, 'state.json'), 'utf8')).pending_push, undefined);
    s.control.pr = pr;
    await s.invoke('push', [task]);
    s.control.pr.head.sha = s.native(['rev-parse', 'refs/heads/review/fix-7'], s.bare);
    const reused = await s.invoke('pr-create', [task]);
    assert.equal(reused.pr, 42);
    assert.equal(reused.pr_created, false);
    assert.equal(reused.pr_draft, false);
    assert.equal(reused.pushed_commit, revised);
    for (const action of ['merge', 'target-sync', 'close-issue', 'cleanup', 'issue.push'])
      await assert.rejects(s.invoke(action, [task]), /delivery_not_applicable/, action);
    assert.deepEqual(writes(s.control.calls).map(args => args.at(-1)), ['repos/upstream/repo/pulls', created.pr_url]);
    assert.ok(!s.control.calls.some(args => args.at(-1) === 'repos/test/repo/issues/7'));
    assert.equal(s.control.issues.get(7).state, 'open');
    assert.equal((await s.invoke('status', [task])).pr, 42);
    assert.ok(existsSync(workspace.path));
    assert.equal(s.native(['branch', '--show-current']), 'personal');
    assert.equal(s.native(['rev-parse', 'HEAD']), s.initial);
    assert.equal(s.native(['branch', '--list', 'main']), '');
    assert.equal(s.native(['remote', '-v']), remotes);
    assert.equal(s.native(['rev-parse', 'main'], s.bare), s.initial);
    assert.equal(s.native(['rev-parse', 'main'], s.control.fetchBare), draft.upstreamHead);
    assert.equal(s.native(['branch', '--list', 'review/fix-7'], s.control.fetchBare), '');
  } finally { await s.dispose(); }
});

test('cleanup of an unprepared contribution offers no unsupported replacement', async t => {
  const s = installation(t);
  try {
    const draft = await contributionTask(s);
    const run = action => s.invoke(action, [draft.task]);
    await run('issue.pull');
    s.control.fetchFailure = true;
    await assert.rejects(run('workspace.prepare'), /delivery_remote_failed/);
    assert.equal((await run('cleanup')).preparation_aborted, true);
    write(draft.issue_path, '# Edited\n\nKeep these changes.');
    const result = await run('cleanup');
    assert.equal(result.status, 'confirmation_required');
    assert.doesNotMatch(result.hint, /--replace/);
    assert.match(result.hint, /outside the task directory|任务目录外/);
  } finally { await s.dispose(); }
});

test('a same-repository contribution leaves divergent local main intact and uses the default source branch', async t => {
  const s = installation(t);
  try {
    const draft = await contributionTask(s, { direct: true });
    const local = s.change(s.target, 'local main only');
    const workspace = await prepare(s, draft);
    const head = s.change(workspace.path);
    await s.invoke('push', [draft.task]);
    write(draft.pr_path, text);
    let input;
    s.control.intercept = (_, args, options) => { if (args.includes('POST')) input = JSON.parse(options.input); };
    const created = await s.invoke('pr-create', [draft.task]);
    assert.deepEqual(input, { title, body, draft: true, head: 'gidd-issue-7', base: 'main' });
    assert.equal(created.pr_url, 'https://github.com/test/repo/pull/42');
    assert.equal(s.control.pr.head.sha, head);
    assert.equal(s.native(['rev-parse', 'main']), local);
    assert.equal(s.native(['rev-parse', 'main'], s.bare), draft.upstreamHead);
  } finally { await s.dispose(); }
});

test('push and PR writes reject a changed fork network, missing base or moved source', async t => {
  const s = installation(t);
  try {
    const draft = await contributionTask(s);
    const { task } = draft;
    const workspace = await prepare(s, draft);
    const head = s.change(workspace.path);
    const fork = s.control.repositories.get('test/repo');
    fork.source.full_name = 'other/repo';
    await assert.rejects(s.invoke('push', [task]), /delivery_fork_network_mismatch/);
    assert.equal(s.native(['branch', '--list', workspace.branch], s.bare), '');
    fork.source.full_name = 'upstream/repo';
    await s.invoke('push', [task]);
    write(draft.pr_path, text);
    const create = () => s.invoke('pr-create', [task]);
    fork.source.full_name = 'other/repo';
    await assert.rejects(create(), /delivery_fork_network_mismatch/);
    fork.source.full_name = 'upstream/repo';
    s.native(['update-ref', '-d', 'refs/heads/main'], s.control.fetchBare);
    await assert.rejects(create(), /delivery_remote_target_missing/);
    s.native(['update-ref', 'refs/heads/main', draft.upstreamHead], s.control.fetchBare);
    const branch = 'refs/heads/' + workspace.branch;
    s.native(['update-ref', branch, s.initial], s.bare);
    const report = await doctor(s.target, { taskId: task, execute: s.execute });
    assert.equal(report.checks.at(-1).details.code, 'delivery_push_branch_changed');
    await assert.rejects(create(), /pr_push_required/);
    assert.deepEqual(writes(s.control.calls), []);
    s.native(['update-ref', branch, head], s.bare);
    await create();
    fork.source.full_name = 'other/repo';
    await assert.rejects(s.invoke('pr-create', [task, '--ready', '42']), /delivery_fork_network_mismatch/);
    assert.equal(s.control.pr.draft, true);
    assert.equal(writes(s.control.calls).length, 1);
  } finally { await s.dispose(); }
});

test('a contribution submits only the reviewed pr.md and reuses the same open PR after a lost response', async t => {
  const s = installation(t);
  try {
    const draft = await contributionTask(s);
    const { task, pr_path } = draft;
    const workspace = await prepare(s, draft);
    const head = s.change(workspace.path);
    await s.invoke('push', [task]);
    const create = (...args) => s.invoke('pr-create', [task, ...args]);
    const ready = () => create('--ready', '42');
    await assert.rejects(create(), /pr_document_unreadable/);
    for (const invalid of ['No heading\n\nText', '# Missing body\n', '# ' + 'x'.repeat(257) + '\n\nText']) {
      write(pr_path, invalid);
      await assert.rejects(create(), /draft_pr_invalid/);
    }
    write(pr_path, text);
    s.control.intercept = (_, args) => {
      if (args.at(-1).includes('/pulls?')) write(pr_path, text + ' Edited while publishing.');
    };
    await assert.rejects(create(), /pr_document_changed/);
    assert.deepEqual(writes(s.control.calls), []);
    write(pr_path, text);
    s.control.intercept = (_, args, options) => {
      if (!args.includes('POST')) return;
      assert.deepEqual(JSON.parse(options.input), {
        head: 'test:gidd-issue-7', head_repo: 'repo', base: 'main', title, body, draft: true,
      });
      s.control.pr = { number: 42, state: 'open', title, body, draft: true, user: { login: 'tester' },
        head: { ref: workspace.branch, sha: head, repo: { full_name: 'test/repo' } },
        base: { ref: 'main', repo: { full_name: 'upstream/repo' } } };
      return { ok: false, reason: 'command_failed' };
    };
    const state = () => JSON.parse(readFileSync(join(draft.directory, 'state.json'), 'utf8'));
    await assert.rejects(create(), /pr_creation_unconfirmed/);
    assert.equal(state().pending_pr, true);
    s.control.intercept = null;
    const pr = s.control.pr;
    for (const changed of [null, { ...pr, state: 'closed' }, { ...pr, base: { ...pr.base, ref: 'release' } }]) {
      s.control.pr = changed;
      await assert.rejects(create(), /pr_creation_unconfirmed/);
      assert.equal(state().pending_pr, true);
      assert.equal(writes(s.control.calls).length, 1);
    }
    s.control.pr = pr;
    await assert.rejects(ready(), /pr_changed/);
    s.control.account = 'someone-else';
    await assert.rejects(create(), /unexpected_account/);
    s.control.account = 'tester';
    pr.user.login = 'someone-else';
    await assert.rejects(create(), /pr_changed/);
    pr.user.login = 'tester';
    pr.title = 'Other title';
    await assert.rejects(create(), /pr_document_changed/);
    pr.title = title;
    assert.equal((await create()).pr_created, false);
    assert.equal(state().pending_pr, undefined);
    assert.equal(state().pr, 42);
    await assert.rejects(create('--ready', '41'), /pr_changed/);
    pr.number = 43;
    await assert.rejects(create(), /pr_binding_mismatch/);
    pr.number = 42;
    pr.head.repo.full_name = 'someone/repo';
    await assert.rejects(ready(), /pr_binding_mismatch/);
    pr.head.repo.full_name = 'test/repo';
    pr.base.ref = 'release';
    await assert.rejects(ready(), /pr_binding_mismatch/);
    pr.base.ref = 'main';
    pr.head.sha = s.initial;
    await assert.rejects(ready(), /pr_head_changed/);
    pr.head.sha = head;
    pr.body = 'Different content';
    await assert.rejects(ready(), /pr_document_changed/);
    assert.equal(pr.draft, true);
    assert.equal(writes(s.control.calls).length, 1);
    pr.body = body.replaceAll('\n', '\r\n');
    assert.equal((await ready()).pr_draft, false);
    assert.equal(writes(s.control.calls).length, 2);
  } finally { await s.dispose(); }
});
