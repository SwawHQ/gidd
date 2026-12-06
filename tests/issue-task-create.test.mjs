import { test } from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { unlinkSync, rmdirSync, symlinkSync } from 'node:fs';
import { workspaceReport } from '../skills/gidd/scripts.js/shared/workspace-report.mjs';
import { readTasks } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { readCreatePending } from '../skills/gidd/scripts.js/shared/create-pending.mjs';
import { assert, existsSync, join, mkdirSync, readFileSync, write } from './support/helpers.mjs';
import { installation, noPreparedResources } from './support/issue-task.mjs';

test('cleanup can retire a confirmed creation that failed before allocation', async (t) => {
  const s = installation(t);
  try {
    const first = s.contractFile('first', { title: 'First', body: 'Acceptance' }, 'direct-merge'), second = s.contractFile('second', { title: 'Second', body: 'Acceptance' }, 'direct-merge');
    s.native(['branch', 'gidd-issue-11']);
    await assert.rejects(s.invoke('issue', ['--file', first]), /worktree_branch_exists/);
    const retired = await s.command('cleanup', ['11']);
    assert.equal(retired.registration_removed, true);
    assert.ok(s.native(['branch', '--list', 'gidd-issue-11']));
    const next = await s.invoke('issue', ['--file', second]);
    assert.equal(next.issue.number, 12);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 2);
  } finally { await s.dispose(); }
});

test('numbered contract resumes interrupted creation after the original file is lost', async t => {
  const s = installation(t);
  try {
    const draft = { title: 'Create', body: 'Acceptance' };
    const original = s.contractFile('original', draft, 'direct-merge');
    s.control.fetchFailure = true;
    await assert.rejects(s.invoke('issue', ['--file', original]), /delivery_remote_failed/);
    unlinkSync(original);
    s.control.fetchFailure = false;
    const storage = { path: s.target + '.gidd' };
    const pending = readCreatePending(storage);
    assert.equal(pending.phase, 'created');
    const issue = pending.task.issue;
    const changed = s.contractFile('changed', { number: issue }, 'pr-merge');
    await assert.rejects(s.invoke('issue', ['--file', changed]), /issue_registered/);
    const numbered = s.contractFile('resume', { number: issue }, 'direct-merge');
    const report = await s.invoke('issue', ['--file', numbered]);
    assert.equal(report.issue.number, issue);
    assert.equal(report.issue_created, false);
    assert.equal(report.workspace.state, 'assigned');
    assert.deepEqual(readTasks(storage)[0].contract.issue, draft);
    assert.equal(readCreatePending(storage).phase, 'ready');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
  } finally { await s.dispose(); }
});

test('uncertain creation makes one request and can recover by registering the existing Issue', async (t) => {
  const s = installation(t);
  try {
    s.select('direct-commit');
    const body = s.contractFile('draft', { title: 'Create', body: 'Acceptance' });
    s.control.intercept = (exe, args) => {
      if (!args.includes('POST')) return;
      s.control.issues.set(11, { number: 11, title: 'Create', body: 'Acceptance', state: 'open', html_url: 'https://github.com/test/repo/issues/11' });
      return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(s.invoke('issue', ['--file', body]), error => {
      assert.equal(error.message, 'issue_creation_unconfirmed');
      assert.equal(error.workspace.delivery.remote.push.repository, 'https://github.com/test/repo');
      return true;
    });
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    await assert.rejects(s.invoke('issue', ['--file', body]), /issue_creation_unconfirmed/);
    const other = s.contractFile('other', { title: 'Other', body: 'Acceptance' });
    await assert.rejects(s.invoke('issue', ['--file', other]), /issue_creation_pending/);
    assert.equal(readTasks({ path: s.target + '.gidd' }).length, 0);
    assert.ok(existsSync(body));
    await noPreparedResources(s, s.initial);
    s.control.intercept = null;
    assert.equal((await s.invoke('workspace', ['11'])).issue.number, 11);
    assert.equal(readFileSync(join(s.target + '.gidd', '11/issue.md'), 'utf8'), '# Create\n\nAcceptance');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
  } finally { await s.dispose(); }
});

test('a local save failure after creation reports the Issue number and preserves recovery', async (t) => {
  const s = installation(t);
  try {
    s.select('direct-commit');
    const body = s.contractFile('draft', { title: 'Create', body: 'Acceptance' });
    const blocked = join(s.target + '.gidd', '11/state.json');
    s.control.intercept = (exe, args) => {
      if (args.includes('POST')) mkdirSync(blocked, { recursive: true });
    };
    await assert.rejects(s.invoke('issue', ['--file', body]), error => {
      const report = workspaceReport({ status: 'error', ...error.workspace });
      assert.equal(report.issue.number, 11); assert.equal(report.issue_created, true);
      assert.equal(report.issue.url, 'https://github.com/test/repo/issues/11');
      assert.equal(report.retry, 'issue --file ' + JSON.stringify(body));
      return true;
    });
    assert.ok(existsSync(body));
    rmdirSync(blocked); s.control.intercept = null;
    unlinkSync(body);
    const storage = { path: s.target + '.gidd' };
    const planned = readCreatePending(storage).task;
    const numbered = s.contractFile('resume', { number: 11 }, 'direct-commit');
    const source = readFileSync(numbered, 'utf8');
    write(numbered, source.replace('"ask"', '"auto"'));
    await assert.rejects(s.invoke('issue', ['--file', numbered]), /issue_registered/);
    assert.equal(existsSync(blocked), false);
    assert.equal(readCreatePending(storage).phase, 'created');
    write(numbered, source);
    const report = await s.invoke('issue', ['--file', numbered]);
    assert.equal(report.issue.number, 11);
    assert.equal(report.issue_created, false);
    assert.deepEqual(readTasks(storage)[0].contract, planned.contract);
    assert.equal(readCreatePending(storage).phase, 'ready');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
  } finally { await s.dispose(); }
});

test('Issue copies survive registration and failed cleanup; successful cleanup removes only the numbered directory', async (t) => {
  const s = installation(t);
  try {
    s.select('direct-commit');
    await s.create('1');
    const data = s.target + '.gidd', directory = join(data, '1');
    const copy = join(directory, 'issue.md'), state = readFileSync(join(directory, 'state.json'), 'utf8');
    write(copy, '# Local notes\n\nKeep until cleanup');
    await s.invoke('status', ['1']);
    assert.equal(readFileSync(copy, 'utf8'), '# Local notes\n\nKeep until cleanup');
    write(join(s.root, 'next-task.md'), '# Next task\n\nDraft');
    const outside = join(s.root, 'outside-notes'); mkdirSync(outside);
    write(join(outside, 'keep.txt'), 'keep');
    const link = join(directory, 'linked-notes'); symlinkSync(outside, link, 'junction');
    await assert.rejects(s.invoke('cleanup', ['1']), /reparse_path/);
    assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), state);
    assert.equal(readFileSync(copy, 'utf8'), '# Local notes\n\nKeep until cleanup');
    unlinkSync(link);
    write(join(directory, 'temporary/notes.txt'), 'temporary');
    await s.invoke('cleanup', ['1']);
    assert.equal(existsSync(directory), false);
    assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'keep');
    assert.equal(readFileSync(join(s.root, 'next-task.md'), 'utf8'), '# Next task\n\nDraft');
    assert.ok(existsSync(join(data, 'storage.json')));
  } finally { await s.dispose(); }
});

test('creation cannot overwrite an existing local number after a remote change', async (t) => {
  const s = installation(t);
  try {
    s.select('direct-commit');
    await s.create('1');
    const path = join(s.target + '.gidd', '1/state.json'), original = readFileSync(path, 'utf8');
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/other.git']);
    s.control.nextIssue = 1;
    const body = s.contractFile('draft', { title: 'Create', body: 'Acceptance' });
    await assert.rejects(s.invoke('issue', ['--file', body]), error => {
      assert.equal(error.message, 'issue_registered');
      assert.equal(error.workspace.issue_created, true);
      assert.equal(error.workspace.delivery.remote.push.repository, 'https://github.com/test/other');
      return true;
    });
    assert.equal(readFileSync(path, 'utf8'), original);
  } finally { await s.dispose(); }
});

test('creation retries a failed remote verification without treating it as an uncertain POST', async (t) => {
  const s = installation(t);
  try {
    s.select('direct-commit');
    const source = s.contractFile('draft', { title: 'Create', body: 'Acceptance' }), storage = { path: s.target + '.gidd' };
    let failed = false;
    s.control.intercept = (exe) => {
      if (failed || exe === process.execPath || !existsSync(join(storage.path, 'create-pending.json'))) return;
      failed = true;
      return { ok: false, reason: 'command_failed' };
    };
    await assert.rejects(s.invoke('issue', ['--file', source]), /delivery_remote_failed/);
    assert.equal(failed, true);
    assert.equal(readCreatePending(storage).phase, 'planned');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 0);
    s.control.intercept = null;
    const created = await s.invoke('issue', ['--file', source]);
    assert.equal(created.workspace.state, 'assigned');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    assert.equal(readCreatePending(storage).phase, 'ready');
  } finally { await s.dispose(); }
});

test('creation freezes submitted content and its hash before a concurrent draft edit', {
  skip: process.versions.bun ? 'Bun does not update named fs exports for read fault injection' : false,
}, async (t) => {
  const s = installation(t), originalRead = fs.readFileSync;
  try {
    s.select('direct-commit');
    const source = s.contractFile('draft', { title: 'Old title', body: 'Old body' });
    const old = readFileSync(source, 'utf8'), next = old.replace('Old body', 'New body');
    write(source, old);
    let changed = false;
    fs.readFileSync = (path, ...args) => {
      const value = originalRead(path, ...args);
      if (String(path) === source && !changed) { changed = true; write(source, next); }
      return value;
    };
    syncBuiltinESMExports();
    const first = await s.invoke('issue', ['--file', source]);
    fs.readFileSync = originalRead; syncBuiltinESMExports();
    assert.equal(changed, true);
    assert.equal(s.control.issues.get(first.issue.number).body, 'Old body');
    assert.equal(readCreatePending({ path: s.target + '.gidd' }).sha256, createHash('sha256').update(old).digest('hex'));
    assert.equal(readFileSync(source, 'utf8'), next);
    await s.command('cleanup', [String(first.issue.number)]);
    const second = await s.invoke('issue', ['--file', source]);
    assert.notEqual(second.issue.number, first.issue.number);
    assert.equal(s.control.issues.get(second.issue.number).body, 'New body');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 2);
  } finally { fs.readFileSync = originalRead; syncBuiltinESMExports(); await s.dispose(); }
});

test('an invalid contract fails before authentication or creating data', async t => {
  const s = installation(t);
  try {
    const path = join(s.root, 'request.toml');
    for (const input of [Buffer.from([0xff]), 'workspace = [', 'schema = "unknown"', 'x'.repeat(1024 * 1024 + 1)]) {
      write(path, input);
      await assert.rejects(s.invoke('issue', ['--file', path]), /task_contract_(invalid|unreadable)/);
    }
    assert.equal(readTasks({ path: s.target + '.gidd' }).length, 0);
    assert.equal(s.control.calls.length, 0);
  } finally { await s.dispose(); }
});

test('issue registration checks the calling worktree before creating an Issue or updating the target', async t => {
  const s = installation(t);
  try {
    const { workspace } = await s.command('workspace', ['2']);
    const unmanaged = join(s.root, 'unregistered');
    s.native(['worktree', 'add', '--detach', unmanaged, 'main']);
    s.advanceRemote();
    const draft = s.contractFile('draft', { title: 'New', body: 'Acceptance' }, 'direct-commit');
    const existing = s.contractFile('existing', { number: 1 }, 'direct-commit');
    for (const file of [draft, existing]) {
      await assert.rejects(s.invoke('issue', ['--file', file], unmanaged), /execution_worktree_unregistered/);
      await assert.rejects(s.invoke('issue', ['--file', file], workspace.path), /task_entry_required/);
    }
    assert.equal(s.native(['rev-parse', 'main']), s.initial);
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }).map(t => t.issue), [2]);
    assert.ok(!s.control.calls.some(args => args.includes('POST')));
  } finally { await s.dispose(); }
});

test('relative contract paths in separate worktrees preserve distinct Issue contents', async t => {
  const s = installation(t);
  try {
    const file = '.agents/request.toml', body = '验收 "$value"\n'.repeat(4000);
    const workspaces = [];
    for (const number of [2, 3]) {
      const { workspace } = await s.command('workspace', [String(number)]);
      workspaces.push(workspace.path);
    }
    for (const [i, cwd] of workspaces.entries()) {
      const issue = { title: 'Request ' + i, body: body + i };
      const original = readFileSync(s.contractFile('input', issue, 'direct-merge'));
      write(join(cwd, file), original);
      const created = await s.invoke('issue', ['--file', file], cwd);
      assert.equal(created.issue.number, 11 + i);
      assert.equal(s.control.issues.get(11 + i).title, issue.title);
      assert.equal(s.control.issues.get(11 + i).body, issue.body);
      assert.deepEqual(readFileSync(join(cwd, file)), original);
    }
  } finally { await s.dispose(); }
});
