import { dirname } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { unlinkSync, rmdirSync, symlinkSync } from 'node:fs';
import { workspaceReport } from '../skills/gidd/scripts.js/shared/workspace-report.mjs';
import { taskState } from '../skills/gidd/scripts.js/shared/task-directory.mjs';
import { readTasks } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { readCreatePending } from '../skills/gidd/scripts.js/shared/create-pending.mjs';
import { assert, existsSync, join, mkdirSync, readFileSync, write } from './support/helpers.mjs';
import { installation, noPreparedResources, taskCli } from './support/issue-task.mjs';

test('oversized serialized Issue journals preserve the previous record and allow retry', async t => {
  const s = installation(t);
  try {
    const make = name => s.loadContract(s.contractFile(name, { title: name, body: 'Acceptance' }));
    const first = await make('First');
    write(first.issue_path, '# First\n\nAcceptance');
    await s.invoke('issue.push', [first.task]);
    const journal = join(s.target + '.gidd', 'create-pending.json'), previous = readFileSync(journal);
    const second = await make('Second');
    // The raw body fits, but UTF-8 and JSON escaping put the journal over the limit.
    write(second.issue_path, '# Second\n\n' + '文"'.repeat(1800000));
    const publish = () => s.invoke('issue.push', [second.task]);
    const posts = () => s.control.calls.filter(args => args.includes('POST')).length;
    await assert.rejects(publish(), /issue_creation_record_too_large/);
    assert.deepEqual(readFileSync(journal), previous);
    assert.equal(posts(), 1);
    write(second.issue_path, '# Second\n\nAcceptance');
    assert.equal((await publish()).issue_created, true);
    assert.equal(posts(), 2);
    assert.equal(readCreatePending({ path: s.target + '.gidd' }).phase, 'ready');
  } finally { await s.dispose(); }
});

test('cleanup can retire a confirmed creation that failed before allocation', async (t) => {
  const s = installation(t);
  try {
    const first = s.contractFile('first', { title: 'First', body: 'Acceptance' }, 'github-issue.merge-push'), second = s.contractFile('second', { title: 'Second', body: 'Acceptance' }, 'github-issue.merge-push');
    s.native(['branch', 'gidd-issue-11']);
    await assert.rejects(s.prepareContract(first), /worktree_branch_exists/);
    const directory = s.draftFor(first).directory;
    const extra = join(directory, 'design.md');
    write(extra, 'retain the draft');
    await assert.rejects(s.command('cleanup', ['11']), { message: 'archive_unexpected_file', details: { path: extra } });
    assert.equal(readFileSync(extra, 'utf8'), 'retain the draft');
    assert.ok(existsSync(join(directory, 'issue.md')));
    fs.renameSync(extra, join(s.root, 'saved-design.md'));
    const retired = await s.command('cleanup', ['11']);
    assert.equal(retired.registration_removed, true);
    assert.ok(s.native(['branch', '--list', 'gidd-issue-11']));
    const next = await s.prepareContract(second);
    assert.equal(next.issue.number, 12);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 2);
  } finally { await s.dispose(); }
});

test('published task retries preparation after its input template is lost', async t => {
  const s = installation(t);
  try {
    const draft = { title: 'Create', body: 'Acceptance' };
    const original = s.contractFile('original', draft, 'github-issue.merge-push');
    s.control.fetchFailure = true;
    await assert.rejects(s.prepareContract(original), /delivery_remote_failed/);
    unlinkSync(original);
    s.control.fetchFailure = false;
    const storage = { path: s.target + '.gidd' };
    const pending = readCreatePending(storage);
    assert.equal(pending.phase, 'ready');
    const issue = pending.task.issue;
    const report = await s.invoke('workspace.prepare', [s.draftFor(original).task]);
    assert.equal(report.issue.number, issue);
    assert.equal(report.issue_created, false);
    assert.equal(report.workspace.state, 'assigned');
    assert.equal(readTasks(storage)[0].contract.github.issue, undefined);
    assert.equal(pending.document.body, draft.body);
    assert.equal(readCreatePending(storage).phase, 'ready');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
  } finally { await s.dispose(); }
});

test('uncertain creation makes one request and can recover by registering the existing Issue', async (t) => {
  const s = installation(t);
  try {
    s.select('github-issue.commit-push');
    const body = s.contractFile('draft', { title: 'Create', body: 'Acceptance' });
    s.control.intercept = (exe, args) => {
      if (!args.includes('POST')) return;
      s.control.issues.set(11, { number: 11, title: 'Create', body: 'Acceptance', state: 'open', html_url: 'https://github.com/test/repo/issues/11' });
      return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(s.prepareContract(body), error => {
      assert.equal(error.message, 'issue_creation_unconfirmed');
      assert.equal(error.workspace.delivery.remote.push.repository, 'https://github.com/test/repo');
      return true;
    });
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    await assert.rejects(s.prepareContract(body), /issue_creation_unconfirmed/);
    const other = s.contractFile('other', { title: 'Other', body: 'Acceptance' });
    await assert.rejects(s.prepareContract(other), /issue_creation_pending/);
    assert.equal(readTasks({ path: s.target + '.gidd' }).length, 0);
    assert.ok(existsSync(body));
    await noPreparedResources(s, s.initial);
    s.control.intercept = null;
    const numbered = s.contractFile('draft', { number: 11 });
    assert.equal((await s.prepareContract(numbered)).issue.number, 11);
    assert.equal(readFileSync(join(s.target + '.gidd', 'tasks', s.taskId(11), 'issue.md'), 'utf8'), '# Create\n\nAcceptance');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
  } finally { await s.dispose(); }
});

test('recovered Issue registration survives failed fetch and cleanup without blocking the next POST', async t => {
  const s = installation(t), storage = { path: s.target + '.gidd' };
  try {
    s.select('github-issue.merge-push');
    const first = s.contractFile('first', { title: 'First', body: 'Acceptance' });
    s.control.intercept = (exe, args) => {
      if (!args.includes('POST')) return;
      s.control.issues.set(11, { ...s.control.issues.get(1), number: 11, title: 'First', body: 'Acceptance',
        html_url: 'https://github.com/test/repo/issues/11' });
      return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(s.prepareContract(first), /issue_creation_unconfirmed/);
    assert.equal(readCreatePending(storage).phase, 'creating');
    s.control.intercept = null;
    s.control.fetchFailure = true;
    await assert.rejects(s.prepareContract(s.contractFile('first', { number: 11 })), /delivery_remote_failed/);
    assert.equal(readTasks(storage)[0].registration.complete, true);
    const recovered = readCreatePending(storage);
    assert.equal(recovered.phase, 'ready');
    assert.equal(recovered.task.issue, 11);
    s.control.fetchFailure = false;
    const id = s.draftFor(first).task;
    await s.invoke('cleanup', [id]);
    if (existsSync(s.draftFor(first).directory)) await s.invoke('cleanup', [id]);
    assert.equal(existsSync(s.draftFor(first).directory), false);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    const second = await s.prepareContract(s.contractFile('second', { title: 'Second', body: 'Acceptance' }));
    assert.equal(second.issue.number, 12);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 2);
  } finally { await s.dispose(); }
});

test('workspace.prepare recovers the confirmed Issue only for the original unbound task and contract', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('original', { title: 'Create', body: 'Acceptance' }, 'github-issue.commit-push');
    const original = await s.loadContract(file);
    const other = await s.loadContract(s.contractFile('other', { title: 'Other', body: 'Other' }, 'github-issue.commit-push'));
    write(other.contract_path, readFileSync(file));
    write(original.issue_path, '# Create\n\nAcceptance');
    const state = join(original.directory, 'state.json'), storage = { path: s.target + '.gidd' };
    s.control.intercept = (_, args) => { if (args.includes('POST')) mkdirSync(state); };
    await assert.rejects(s.invoke('issue.push', [original.task]), error => error.workspace?.issue === 11);
    rmdirSync(state);
    s.control.intercept = null;
    const journal = readCreatePending(storage);
    assert.equal(journal.phase, 'created');
    await assert.rejects(s.invoke('workspace.prepare', [other.task]), /issue_binding_required/);
    write(original.contract_path, readFileSync(s.contractFile('wrong', { number: 1 }, 'github-issue.commit-push')));
    const diagnostic = taskCli(s.target)(original.task + '.doctor', '--offline');
    assert.equal(diagnostic.checks[0].details.code, 'issue_binding_mismatch');
    assert.equal(diagnostic.checks[0].details.expected_issue, 11);
    assert.equal(diagnostic.checks[0].details.actual_issue, 1);
    const start = s.control.calls.length;
    for (const action of ['gh.auth', 'issue.compare', 'issue.pull', 'issue.push', 'workspace.prepare']) {
      await assert.rejects(s.invoke(action, [original.task]), {
        message: 'issue_binding_mismatch', details: { expected_issue: 11, actual_issue: 1 },
      });
    }
    assert.ok(!s.control.calls.slice(start).some(args => ['auth', 'api'].includes(args[0])));
    assert.deepEqual(readCreatePending(storage), journal);
    assert.equal(existsSync(state), false);
    write(original.contract_path, readFileSync(file, 'utf8') + '\n# edited');
    await assert.rejects(s.invoke('workspace.prepare', [original.task]), /issue_binding_required/);
    write(original.contract_path, readFileSync(file));
    const report = await s.invoke('workspace.prepare', [original.task]);
    assert.equal(report.issue.number, 11);
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).issue, 11);
    assert.equal(readCreatePending(storage).phase, 'ready');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    write(other.issue_path, '# Other\n\nOther');
    assert.equal((await s.invoke('issue.push', [other.task])).issue.number, 12);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 2);
  } finally { await s.dispose(); }
});

test('issue.push restores the published baseline after interrupted registration', async t => {
  const s = installation(t), storage = { path: s.target + '.gidd' };
  try {
    const draft = await s.loadContract(s.contractFile('draft', {}));
    const original = '# Create\n\nAcceptance';
    const number = 42;
    s.control.nextIssue = number;
    const expected = {
      number, url: 'https://github.com/test/repo/issues/' + number,
      sha256: createHash('sha256').update(original).digest('hex'),
    };
    write(draft.issue_path, original);
    const publish = () => s.invoke('issue.push', [draft.task]);
    assert.equal((await publish()).issue.number, number);
    const path = join(draft.directory, 'state.json');
    const { issue_sync, ...registered } = JSON.parse(readFileSync(path));
    assert.deepEqual(issue_sync, expected);
    // The old path still resolves to the contract but must not select the state file.
    const alias = join(s.root, 'previous-task-path');
    symlinkSync(draft.directory, alias, 'junction');
    // Simulate interruption between completing registration and saving the published copy.
    write(path, JSON.stringify(registered));
    write(join(storage.path, 'create-pending.json'), JSON.stringify({
      ...readCreatePending(storage), phase: 'created', source: join(alias, 'contract.toml'),
    }));
    s.control.issues.get(number).body = 'Revised remotely';
    write(draft.issue_path, '# Create\n\nRevised locally');
    assert.equal((await publish()).issue_sync.status, 'confirmation_required');
    const recovered = JSON.parse(readFileSync(path));
    assert.equal(recovered.registration.id, registered.registration.id);
    assert.deepEqual(recovered.issue_sync, expected);
    assert.equal(readCreatePending(storage).phase, 'ready');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    assert.ok(!s.control.calls.some(args => args.includes('PATCH')));
  } finally { await s.dispose(); }
});

test('a local save failure after creation reports the Issue number and preserves recovery', async (t) => {
  const s = installation(t);
  try {
    s.select('github-issue.commit-push');
    const body = s.contractFile('draft', { title: 'Create', body: 'Acceptance' });
    const blocked = join(s.target + '.gidd', 'tasks/001/state.json');
    s.control.intercept = (exe, args) => {
      if (args.includes('POST')) mkdirSync(blocked, { recursive: true });
    };
    await assert.rejects(s.prepareContract(body), error => {
      const report = workspaceReport({ status: 'error', ...error.workspace });
      assert.equal(report.issue.number, 11); assert.equal(report.issue_created, true);
      assert.equal(report.issue.url, 'https://github.com/test/repo/issues/11');
      assert.equal(report.retry, 'gidd 001.workspace.prepare');
      return true;
    });
    assert.ok(existsSync(body));
    rmdirSync(blocked); s.control.intercept = null;
    const storage = { path: s.target + '.gidd' };
    const planned = readCreatePending(storage).task;
    const numbered = s.contractFile('draft', { number: 11 }, 'github-issue.commit-push');
    const source = readFileSync(numbered, 'utf8');
    write(numbered, source.replace('"ask"', '"auto"'));
    await assert.rejects(s.prepareContract(numbered), /issue_registered/);
    assert.equal(existsSync(blocked), false);
    assert.equal(readCreatePending(storage).phase, 'created');
    write(numbered, source);
    const report = await s.prepareContract(numbered);
    assert.equal(report.issue.number, 11);
    assert.equal(report.issue_created, false);
    assert.deepEqual(readTasks(storage)[0].contract, { ...planned.contract, github: { ...planned.contract.github, issue: { number: 11 } } });
    assert.equal(readCreatePending(storage).phase, 'ready');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
  } finally { await s.dispose(); }
});

test('Issue copies survive registration and failed cleanup; successful cleanup removes only the numbered directory', async (t) => {
  const s = installation(t);
  try {
    s.select('github-issue.commit-push');
    await s.create('1');
    const data = s.target + '.gidd', directory = join(data, 'tasks', '001');
    const copy = join(directory, 'issue.md'), state = readFileSync(join(directory, 'state.json'), 'utf8');
    write(copy, '# Local notes\n\nKeep until cleanup');
    await s.invoke('status', ['1']);
    assert.equal(readFileSync(copy, 'utf8'), '# Local notes\n\nKeep until cleanup');
    write(join(s.root, 'next-task.md'), '# Next task\n\nDraft');
    const outside = join(s.root, 'outside-notes'); mkdirSync(outside);
    write(join(outside, 'keep.txt'), 'keep');
    const link = join(directory, 'linked-notes'); symlinkSync(outside, link, 'junction');
    const prompt = await s.invoke('cleanup', ['1']);
    assert.equal(prompt.status, 'confirmation_required');
    assert.equal(prompt.issue_path, copy);
    const confirmedCleanup = () => s.invoke('cleanup', ['1', '--confirm', prompt.next.split(' ').at(-1)]);
    await assert.rejects(confirmedCleanup(), /reparse_path/);
    assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), state);
    assert.equal(readFileSync(copy, 'utf8'), '# Local notes\n\nKeep until cleanup');
    unlinkSync(link);
    const folder = join(directory, 'temporary');
    write(join(folder, 'notes.txt'), 'keep these notes');
    await assert.rejects(confirmedCleanup(), { message: 'archive_unexpected_file', details: { path: folder } });
    assert.equal(readFileSync(join(folder, 'notes.txt'), 'utf8'), 'keep these notes');
    assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), state);
    fs.renameSync(folder, join(s.root, 'saved-notes'));
    write(join(directory, 'state.json.01234567-89ab-4def-8012-3456789abcde.tmp'), 'interrupted write');
    assert.equal((await confirmedCleanup()).status, 'success');
    assert.equal(existsSync(directory), false);
    assert.equal(readFileSync(join(s.root, 'saved-notes/notes.txt'), 'utf8'), 'keep these notes');
    assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'keep');
    assert.equal(readFileSync(join(s.root, 'next-task.md'), 'utf8'), '# Next task\n\nDraft');
    assert.ok(existsSync(join(data, 'storage.json')));
  } finally { await s.dispose(); }
});

test('creation in a different repository keeps both registrations for the same Issue number', async (t) => {
  const s = installation(t);
  try {
    s.select('github-issue.commit-push');
    await s.create('1');
    const path = join(s.target + '.gidd', 'tasks/001/state.json'), original = readFileSync(path, 'utf8');
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/other.git']);
    s.control.nextIssue = 1;
    const body = s.contractFile('draft', { title: 'Create', body: 'Acceptance' });
    const draft = await s.loadContract(body);
    write(draft.issue_path, '# Create\n\nAcceptance');
    const result = await s.invoke('issue.push', [draft.task]);
    assert.equal(result.issue_created, true);
    const urls = ['https://github.com/test/repo/issues/1', 'https://github.com/test/other/issues/1'];
    assert.equal(taskState(draft.directory).issue_sync.url, urls[1]);
    const list = () => taskCli(s.target)('task', '--issue', '1').tasks.map(task => task.issue_url);
    assert.deepEqual(list(), urls);
    // A second registration does not grant access to the occupied target checkout.
    await assert.rejects(s.invoke('workspace.prepare', [draft.task]), /delivery_context_exists/);
    assert.equal((await s.invoke('cleanup', [draft.task])).registration_removed, true);
    assert.deepEqual(list(), urls.slice(0, 1));
    assert.equal(readFileSync(path, 'utf8'), original);
  } finally { await s.dispose(); }
});

test('binding an existing Issue releases only the same task planned creation', async t => {
  const s = installation(t), storage = { path: s.target + '.gidd' };
  try {
    const draft = s.contractFile('draft', { title: 'First', body: 'Acceptance' });
    s.control.intercept = exe => {
      if (exe !== process.execPath && existsSync(join(storage.path, 'create-pending.json')))
        return { ok: false, reason: 'command_failed' };
    };
    await assert.rejects(s.prepareContract(draft), /delivery_remote_failed/);
    s.control.intercept = null;
    const next = s.contractFile('next', { title: 'Next', body: 'Acceptance' });
    await assert.rejects(s.prepareContract(next), /issue_creation_pending/);
    const bound = s.contractFile('draft', { number: 1 }, 'github-issue.merge-push');
    const issue = s.control.issues.get(1);
    write(s.draftFor(draft).issue_path, '# ' + issue.title + '\n\n' + issue.body);
    s.control.fetchFailure = true;
    await assert.rejects(s.prepareContract(bound), /delivery_remote_failed/);
    assert.equal(readTasks(storage)[0].issue, 1);
    assert.equal(readCreatePending(storage), null);
    s.control.fetchFailure = false;
    const first = s.draftFor(draft);
    await s.invoke('cleanup', [first.task]);
    if (existsSync(first.directory)) await s.invoke('cleanup', [first.task]);
    assert.equal(existsSync(first.directory), false);
    const second = s.draftFor(next);
    await s.invoke('issue.push', [second.task]);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
  } finally { await s.dispose(); }
});

test('creation retries a failed remote verification without treating it as an uncertain POST', async (t) => {
  const s = installation(t);
  try {
    s.select('github-issue.commit-push');
    const source = s.contractFile('draft', { title: 'Create', body: 'Acceptance' }), storage = { path: s.target + '.gidd' };
    let failed = false;
    s.control.intercept = (exe) => {
      if (failed || exe === process.execPath || !existsSync(join(storage.path, 'create-pending.json'))) return;
      failed = true;
      return { ok: false, reason: 'command_failed' };
    };
    await assert.rejects(s.prepareContract(source), /delivery_remote_failed/);
    assert.equal(failed, true);
    assert.equal(readCreatePending(storage).phase, 'planned');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 0);
    s.control.intercept = null;
    const other = s.contractFile('other', { title: 'Other', body: 'Other request' });
    await assert.rejects(s.prepareContract(other), /issue_creation_pending/);
    const revisedContract = readFileSync(source, 'utf8') + '\n# Reviewed before publishing\n';
    write(source, revisedContract);
    write(join(dirname(source), 'issue.md'), '# Revised title\n\nRevised acceptance criteria');
    const created = await s.prepareContract(source);
    assert.equal(created.workspace.state, 'assigned');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    const published = s.control.issues.get(created.issue.number);
    assert.equal(readCreatePending(storage).contract_text, revisedContract);
    assert.equal(published.title, 'Revised title');
    assert.equal(published.body, 'Revised acceptance criteria');
    assert.equal(readCreatePending(storage).phase, 'ready');
  } finally { await s.dispose(); }
});

test('creation freezes submitted content and its hash before a concurrent draft edit', {
  skip: process.versions.bun ? 'Bun does not update named fs exports for read fault injection' : false,
}, async (t) => {
  const s = installation(t), originalRead = fs.readFileSync;
  try {
    s.select('github-issue.commit-push');
    const source = s.contractFile('draft', { title: 'Old title', body: 'Old body' });
    const draft = await s.loadContract(source), document = draft.issue_path;
    const old = readFileSync(join(dirname(source), 'issue.md'), 'utf8'), next = old.replace('Old body', 'New body');
    write(document, old);
    let changed = false;
    fs.readFileSync = (path, ...args) => {
      const value = originalRead(path, ...args);
      if (String(path) === document && !changed) { changed = true; write(document, next); }
      return value;
    };
    syncBuiltinESMExports();
    const first = await s.invoke('issue.push', [draft.task]);
    fs.readFileSync = originalRead; syncBuiltinESMExports();
    assert.equal(changed, true);
    assert.equal(s.control.issues.get(first.issue.number).body, 'Old body');
    assert.equal(readCreatePending({ path: s.target + '.gidd' }).document.hash, createHash('sha256').update(old).digest('hex'));
    assert.equal(readFileSync(document, 'utf8'), next);
    const preview = await s.command('cleanup', [draft.task]);
    assert.equal(preview.status, 'confirmation_required');
    await s.command('cleanup', [draft.task, '--confirm', preview.next.split(' ').at(-1)]);
    write(join(dirname(source), 'issue.md'), next);
    const second = await s.prepareContract(source);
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
      await assert.rejects(s.prepareContract(path), /task_contract_(invalid|unreadable)/);
    }
    assert.equal(readTasks({ path: s.target + '.gidd' }).length, 0);
    assert.ok(!s.control.calls.some(args => ['auth', 'api'].includes(args[0])));
  } finally { await s.dispose(); }
});

test('issue registration checks the calling worktree before creating an Issue or updating the target', async t => {
  const s = installation(t);
  try {
    const { workspace } = await s.command('workspace', ['2']);
    const unmanaged = join(s.root, 'unregistered');
    s.native(['worktree', 'add', '--detach', unmanaged, 'main']);
    s.advanceRemote();
    const draft = s.contractFile('draft', { title: 'New', body: 'Acceptance' }, 'github-issue.commit-push');
    const existing = s.contractFile('existing', { number: 1 }, 'github-issue.commit-push');
    for (const file of [draft, existing]) {
      await assert.rejects(s.prepareContract(file, unmanaged), /execution_worktree_unregistered/);
      await assert.rejects(s.prepareContract(file, workspace.path), /task_entry_required/);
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
      const original = readFileSync(s.contractFile('input', issue, 'github-issue.merge-push'));
      write(join(cwd, file), original);
      write(join(cwd, dirname(file), 'issue.md'), '# ' + issue.title + '\n\n' + issue.body);
      const created = await s.prepareContract(file, cwd);
      assert.equal(created.issue.number, 11 + i);
      assert.equal(s.control.issues.get(11 + i).title, issue.title);
      assert.equal(s.control.issues.get(11 + i).body, issue.body);
      assert.deepEqual(readFileSync(join(cwd, file)), original);
    }
  } finally { await s.dispose(); }
});
