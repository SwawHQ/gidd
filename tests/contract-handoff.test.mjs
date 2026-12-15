import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parse, stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { existsSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { assert, fixture, join, repo, readFileSync, write, run, ok, shell } from './support/helpers.mjs';
import { discardReplacement, pendingReplacements, recoverReplacements } from '../skills/gidd/scripts.js/shared/task-replacements.mjs';
import { installation, taskCli } from './support/issue-task.mjs';
import { fixtureContract } from './support/task-contract.mjs';
import { readTask, readTasks } from '../skills/gidd/scripts.js/shared/task-records.mjs';

test('first steps follows English language setting and first workspace reports conflicting Issue copies', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target);
    assert.equal(cli('lang.set', 'en').code, 0);
    const draft = cli('task.new'), steps = cli(draft.task + '.steps');
    const helper = cli('task.new.helper');
    assert.match(helper.hint, /local-issue.*github-issue\.publish.*github-issue\.pull.*github\.issue\.number/);
    assert.doesNotMatch(helper.hint, /[\u3400-\u9fff]/);
    assert.match(draft.hint, /exclude/);
    assert.match(steps.hint, /Run gidd task.new.helper/);
    assert.equal(steps.next, 'gidd task.new.helper');
    assert.equal(steps.helper, undefined);
    assert.equal(steps.issue_format.template, true);
    assert.doesNotMatch(steps.hint, /\.note/);
    assert.doesNotMatch(steps.hint, /[\u3400-\u9fff]/);
    write(draft.contract_path, readFileSync(s.contractFile('linked', { number: 1 })));
    const ready = cli(draft.task + '.steps');
    assert.match(ready.hint, /issue_write.*ask.*issue\.md/);
    assert.doesNotMatch(ready.hint, /[\u3400-\u9fff]|\.note/);
    assert.deepEqual(ready.github, { source: 'gh_default', hint: ready.github.hint });
    assert.match(ready.github.hint, /gidd 001\.doctor.*verify.*sign in.*gidd 001\.gh\.auth/);
    assert.deepEqual(ready.git, { credential_provider: 'native' });
    assert.equal(ready.workspace, undefined);
    assert.match(ready.notes.hint, /gidd 001\.note/);
    assert.equal(ready.next, undefined);
    const local = '# Local title\n\nLocal acceptance criteria';
    write(draft.issue_path, local);
    const result = await s.invoke('workspace.prepare', [draft.task]);
    assert.equal(result.issue_sync.status, 'conflict');
    for (const action of ['pull', 'push']) assert.ok(result.issue_sync.hint.includes(draft.task + '.issue.' + action));
    assert.equal(readFileSync(draft.issue_path, 'utf8'), local);
  } finally { await s.dispose(); }
});

test('steps distinguishes missing inputs, manual checks and an unverified pull without inferring progress', async t => {
  const s = installation(t);
  try {
    assert.equal(taskCli(s.target)('lang.set', 'zh').code, 0);
    const draft = await s.loadContract(s.contractFile('local', {}, 'local-issue.commit'));
    const read = () => s.invoke('steps', [draft.task]);
    const local = parse(readFileSync(draft.contract_path, 'utf8'));
    unlinkSync(draft.contract_path);
    assert.equal((await read()).next, 'gidd task.new.helper');
    assert.equal(existsSync(draft.contract_path), false);

    Object.assign(local.steps[0], { before: 'Check the brief', authorization: 'auto' });
    write(draft.contract_path, stringify(local));
    const initial = await read();
    assert.match(initial.hint, /issue_write.*before.*auto/);
    assert.equal(initial.github, undefined);
    assert.equal(initial.git, undefined);
    assert.doesNotMatch(initial.hint, /询问用户|user approval/);
    assert.equal(initial.next, undefined);
    assert.equal(initial.steps[0].before, 'Check the brief');
    assert.equal(initial.steps[0].command, undefined);

    const template = readFileSync(draft.issue_path, 'utf8');
    write(draft.issue_path, template.replace(/^# .*/, '# New title'));
    const partial = await read();
    assert.equal(partial.issue_format.valid, true);
    assert.equal(partial.issue_format.template, false);
    assert.match(partial.hint, /issue_write.*issue_confirm/);
    assert.equal(partial.next, undefined);

    const pull = fixtureContract(s.target, 'github-issue.pr-merge', { number: 7 }, 'pull');
    pull.github.account = 'Example';
    pull.git.credential_provider = 'gh';
    pull.steps[0].before = 'Verify the Issue number';
    write(draft.contract_path, stringify(pull));
    const text = '# Draft\n\nKeep this change.';
    write(draft.issue_path, text);
    const filled = await read();
    assert.equal(filled.issue_format.template, false);
    assert.deepEqual(filled.github, { source: 'contract', account: 'Example', hint: filled.github.hint });
    assert.match(filled.github.hint, /gidd 001\.doctor.*核验.*登录.*gidd 001\.gh\.auth/);
    assert.deepEqual(filled.git, { credential_provider: 'gh' });
    assert.match(filled.hint, /issue_pull.*before.*ask.*gidd 001\.issue\.pull/);
    assert.equal(filled.next, undefined);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), text);
    unlinkSync(draft.issue_path);
    const missing = await read();
    assert.equal(missing.issue_format.code, 'issue_document_unreadable');
    assert.match(missing.hint, /gidd 001\.issue\.pull/);
    assert.equal(existsSync(draft.issue_path), false);
    fs.mkdirSync(draft.issue_path);
    const blocked = await read();
    assert.equal(blocked.issue_format.valid, false);
    assert.doesNotMatch(blocked.hint, /\.issue\.pull/);
    assert.ok(!s.control.calls.some(args => ['auth', 'api'].includes(args[0])));
  } finally { await s.dispose(); }
});

test('Issue templates with LF or CRLF cannot be published', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), draft = cli('task.new');
    assert.equal(cli('lang.set', 'zh').code, 0);
    const contract = s.contractFile('template', { title: 'New', body: 'Acceptance' });
    write(draft.contract_path, readFileSync(contract));
    const template = readFileSync(draft.issue_path, 'utf8').replaceAll('\r\n', '\n');
    for (const newline of ['\r\n', '\n']) for (const prefix of ['', '\uFEFF']) {
      write(draft.issue_path, prefix + template.replaceAll('\n', newline));
      const plan = cli(draft.task + '.steps');
      assert.equal(plan.issue_format.template, true);
      assert.match(plan.hint, /初始模板.*issue_write.*ask.*询问用户/);
      await assert.rejects(s.invoke('issue.push', [draft.task]), /draft_issue_invalid/);
    }
    const linked = s.contractFile('linked', { number: 7 });
    write(draft.contract_path, readFileSync(linked));
    await assert.rejects(s.invoke('issue.push', [draft.task]), /draft_issue_invalid/);
    assert.ok(!s.control.calls.some(args => args.includes('POST') || args.includes('PATCH')));
    assert.equal((await s.invoke('issue.check', [draft.task, '--sync'])).issue_sync.status, 'synchronized');
  } finally { await s.dispose(); }
});

test('a UTF-8 BOM does not change the published Issue or its sync status', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), draft = cli('task.new');
    write(draft.contract_path, readFileSync(s.contractFile('bom', { title: 'Title', body: 'Acceptance' })));
    const text = '\uFEFF# Title\r\n\r\nAcceptance';
    write(draft.issue_path, text);
    assert.equal(cli(draft.task + '.steps').issue_format.title, 'Title');
    const result = await s.invoke('issue.push', [draft.task]);
    const remote = s.control.issues.get(result.issue.number);
    assert.equal(remote.title, 'Title');
    assert.equal(remote.body, 'Acceptance');
    assert.equal((await s.invoke('issue.check', [draft.task])).issue_sync.status, 'equal');
    assert.equal(readFileSync(draft.issue_path, 'utf8'), text);
  } finally { await s.dispose(); }
});

test('numbered task queries isolate invalid sibling state while Issue binding fails closed', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target);
    const healthy = await s.loadContract(s.contractFile('healthy', { title: 'Healthy', body: 'Acceptance' }));
    write(healthy.issue_path, '# Healthy\n\nAcceptance');
    const published = await s.invoke('issue.push', [healthy.task]);
    const sibling = cli('task.new');
    write(sibling.contract_path, readFileSync(s.contractFile('sibling', { title: 'Sibling', body: 'Acceptance' })));
    write(sibling.issue_path, '# Sibling\n\nAcceptance');
    await s.invoke('issue.push', [sibling.task]);
    await s.invoke('workspace.prepare', [healthy.task]);
    const other = await s.loadContract(s.contractFile('other', { number: published.issue.number }));
    const path = join(sibling.directory, 'state.json'), saved = readFileSync(path);
    write(path, '{');
    assert.equal(cli(healthy.task).issue.number, published.issue.number);
    assert.equal(cli(healthy.task + '.note', 'test').code, 0);
    assert.equal(cli(healthy.task + '.note').notes[0].text, 'test');
    assert.equal(cli(healthy.task + '.steps').code, 0);
    const references = cli('task.new.helper');
    assert.ok(references.recent.some(row => row.task === healthy.task));
    assert.ok(!references.recent.some(row => row.task === sibling.task));
    assert.ok(existsSync(references.contract_template_directory));
    const invalid = { task: sibling.task, state: 'invalid_state', details: { code: 'data_record_invalid', path } };
    const list = cli('task');
    assert.ok(list.tasks.some(row => row.task === healthy.task));
    assert.deepEqual(list.tasks.find(row => row.task === sibling.task), invalid);
    const filtered = cli('task', '--issue', String(published.issue.number));
    assert.deepEqual(filtered.tasks.map(row => row.task), [healthy.task]);
    assert.deepEqual(filtered.state_warnings, [invalid]);
    const broken = cli(sibling.task);
    assert.equal(broken.details.code, 'data_record_invalid');
    assert.equal(broken.details.path, path);
    assert.equal((await s.invoke('workspace.prepare', [healthy.task])).issue.number, published.issue.number);
    await assert.rejects(s.invoke('workspace.prepare', [other.task]), error =>
      error.message === 'data_record_invalid' && error.details.task === sibling.task && error.details.path === path);
    const incomplete = JSON.parse(saved);
    delete incomplete.github_account;
    write(path, JSON.stringify(incomplete));
    const partial = cli('task');
    assert.equal(partial.code, 0);
    assert.ok(partial.tasks.some(row => row.task === healthy.task && row.issue === published.issue.number));
    const invalidRegistration = { task: sibling.task, issue: incomplete.issue, state: 'invalid_state',
      details: { code: 'task_invalid', path } };
    assert.deepEqual(partial.tasks.find(row => row.task === sibling.task), invalidRegistration);
    assert.deepEqual(cli('task', '--issue', String(incomplete.issue)).tasks, [invalidRegistration]);
    write(path, saved);
    await assert.rejects(s.invoke('workspace.prepare', [other.task]), /issue_registered/);
    write(path, '{');
    assert.equal((await s.invoke('cleanup', [healthy.task])).status, 'success');
    assert.equal(existsSync(healthy.directory), false);
    assert.equal(readFileSync(path, 'utf8'), '{');
  } finally { await s.dispose(); }
});

test('archive root permission errors preserve task creation and local references', {
  skip: process.versions.bun ? 'Node fs fault injection' : false,
}, async t => {
  const s = installation(t), list = fs.readdirSync;
  try {
    const { issueTaskCommand } = await import('../skills/gidd/scripts.js/commands/issue-task/index.mjs');
    const run = action => issueTaskCommand(s.target, { action }, { execute: s.execute, cwd: s.target });
    const first = await s.loadContract(s.contractFile('reference', { title: 'Task', body: 'Acceptance' }));
    const root = join(s.target + '.gidd', 'archive');
    fs.mkdirSync(root, { recursive: true });
    fs.readdirSync = (path, ...args) => {
      if (path === root) throw Object.assign(new Error('access denied'), { code: 'EACCES', path });
      return list(path, ...args);
    };
    syncBuiltinESMExports();
    const next = await run('new'), helper = await run('new-helper');
    assert.equal(next.task, '002');
    assert.deepEqual(next.archive_warnings.map(w => [w.path, w.reason]), [[root, 'EACCES']]);
    assert.deepEqual(helper.archive_warnings, next.archive_warnings);
    assert.deepEqual(helper.recent.map(row => row.path), [first.contract_path]);
    assert.ok(existsSync(helper.contract_template_directory));
    fs.readdirSync = list; syncBuiltinESMExports();
    assert.equal((await run('new-helper')).archive_warnings, undefined);
  } finally { fs.readdirSync = list; syncBuiltinESMExports(); await s.dispose(); }
});

test('task.new skips an unreadable expired archive and retries it later', {
  skip: process.versions.bun ? 'Node fs fault injection' : false,
}, async t => {
  const s = installation(t), list = fs.readdirSync, stat = fs.lstatSync;
  try {
    const { issueTaskCommand } = await import('../skills/gidd/scripts.js/commands/issue-task/index.mjs');
    const create = () => issueTaskCommand(s.target, { action: 'new' }, { execute: s.execute, cwd: s.target });
    await create();
    const root = join(s.target + '.gidd', 'archive'), suffix = '-' + (Date.now() - 101 * 86400000) + '-01234567-89ab-4def-8012-3456789abcde';
    const denied = join(root, '005' + suffix), other = join(root, '006' + suffix);
    const deniedPath = join(root, '007' + suffix, 'contract.toml');
    fs.lstatSync = (path, ...args) => {
      if (path === deniedPath) throw Object.assign(new Error('access denied'), { code: 'EACCES', path });
      return stat(path, ...args);
    };
    for (const dir of [denied, other, dirname(deniedPath)]) fs.mkdirSync(dir, { recursive: true });
    fs.readdirSync = (path, ...args) => {
      if (path === denied) throw Object.assign(new Error('access denied'), { code: 'EACCES', path });
      return list(path, ...args);
    };
    syncBuiltinESMExports();
    const result = await create();
    assert.equal(result.task, '002');
    assert.deepEqual(result.archive_warnings.map(w => [w.path, w.reason]).sort(), [[denied, 'EACCES'], [deniedPath, 'EACCES']].sort());
    assert.ok(existsSync(denied));
    assert.equal(existsSync(other), false);
    fs.readdirSync = list; fs.lstatSync = stat; syncBuiltinESMExports();
    assert.equal((await create()).archive_warnings, undefined);
    assert.equal(existsSync(denied), false);
    assert.equal(existsSync(dirname(deniedPath)), false);
  } finally { fs.readdirSync = list; fs.lstatSync = stat; syncBuiltinESMExports(); await s.dispose(); }
});

test('task list reads each registered state once and cleanup resumes after unlink failure', {
  skip: process.versions.bun ? 'Node fs fault injection' : false,
}, async t => {
  const s = installation(t), read = fs.readFileSync, unlink = fs.unlinkSync;
  try {
    const cli = taskCli(s.target), ids = [];
    for (const name of ['first', 'second']) {
      const draft = cli('task.new');
      write(draft.contract_path, readFileSync(s.contractFile(name, { title: name, body: 'Acceptance' })));
      write(draft.issue_path, '# ' + name + '\n\nAcceptance');
      await s.invoke('issue.push', [draft.task]);
      ids.push(draft.task);
    }
    let reads = 0;
    fs.readFileSync = (path, ...rest) => {
      if (String(path).endsWith('state.json')) reads++;
      return read(path, ...rest);
    };
    syncBuiltinESMExports();
    const { issueTaskCommand } = await import('../skills/gidd/scripts.js/commands/issue-task/index.mjs');
    const list = await issueTaskCommand(s.target, { action: 'list' }, { execute: s.execute, cwd: s.target });
    assert.deepEqual(list.tasks.map(task => task.task), ids);
    assert.equal(reads, ids.length);
    const { inspectData } = await import('../skills/gidd/scripts.js/shared/data-inspection.mjs');
    const { locateStorage } = await import('../skills/gidd/scripts.js/shared/managed-storage.mjs');
    const git = async (cwd, args) => s.native(args, cwd);
    const storage = await locateStorage(s.target, git);
    reads = 0;
    assert.deepEqual((await inspectData(storage, git)).issues, []);
    assert.equal(reads, ids.length);
    const paths = ids.map(id => join(storage.path, 'tasks', id, 'state.json'));
    const original = read(paths[1]);
    write(paths[1], read(paths[0]));
    assert.deepEqual((await inspectData(storage, git)).issues.filter(i => i.code === 'task_invalid').map(i => i.path), paths);
    write(paths[1], original);
    fs.readFileSync = read; syncBuiltinESMExports();
    const retired = join(s.target + '.gidd', 'tasks', ids[0] + '-removing');
    fs.unlinkSync = path => {
      if (dirname(path) === retired && path.endsWith('state.json')) throw Object.assign(new Error('file locked'), { code: 'EBUSY' });
      return unlink(path);
    };
    syncBuiltinESMExports();
    await assert.rejects(s.invoke('cleanup', [ids[0]]), /file locked/);
    fs.unlinkSync = unlink; syncBuiltinESMExports();
    assert.equal(existsSync(join(retired, 'contract.toml')), false);
    assert.equal(cli('task').tasks.find(task => task.task === ids[0]).state, 'cleanup_pending');
    assert.equal((await s.invoke('cleanup', [ids[0]])).registration_removed, true);
    assert.equal(existsSync(retired), false);
    assert.deepEqual(cli('task').tasks.map(task => task.task), [ids[1]]);
  } finally {
    fs.readFileSync = read; fs.unlinkSync = unlink; syncBuiltinESMExports(); await s.dispose();
  }
});

test('registration rejects a shortened contract before publishing or preparing', async t => {
  const s = installation(t);
  try {
    for (const [step, issue] of [['issue_push', { title: 'New', body: 'Acceptance' }], ['workspace_prepare', { number: 7 }]]) {
      const file = s.contractFile(step, issue);
      const contract = parse(readFileSync(file, 'utf8'));
      contract.steps = contract.steps.slice(contract.steps.findIndex(item => item.action === 'development'));
      write(file, stringify(contract));
      await assert.rejects(s.prepareContract(file), { message: 'task_contract_invalid', details: { field: 'steps' } });
    }
    assert.equal(s.control.calls.some(args => args.includes('POST')), false);
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
  } finally { await s.dispose(); }
});

test('a missing source alone does not promote a pending replacement', () => {
  const f = fixture(), storage = { path: f.root };
  try {
    const directory = join(f.root, 'tasks/002-replaces-001-pending');
    write(join(directory, 'replacement.json'), JSON.stringify({ replaces: '001', source_sha256: '0'.repeat(64) }));
    assert.deepEqual(recoverReplacements(storage), []);
    assert.equal(pendingReplacements(storage)[0].directory, directory);
    assert.equal(existsSync(join(f.root, 'tasks/002')), false);
  } finally { f.dispose(); }
});

test('discard hashes all chunks of a pending file before accepting confirmation', () => {
  const f = fixture(), storage = { path: f.root };
  try {
    const path = join(f.root, 'tasks/002-replaces-001-pending/artifact.bin');
    const bytes = Buffer.alloc(4 * 1024 * 1024 + 1, 7);
    write(path, bytes);
    const token = discardReplacement(storage, '002').next.split(' ').at(-1);
    bytes[bytes.length - 1]++;
    write(path, bytes);
    const retry = discardReplacement(storage, '002', token);
    assert.equal(retry.status, 'confirmation_required');
    assert.notEqual(retry.next.split(' ').at(-1), token);
    assert.equal(discardReplacement(storage, '002', retry.next.split(' ').at(-1)).discarded, true);
  } finally { f.dispose(); }
});

test('discard preserves an edit saved immediately before renaming the pending directory', () => {
  const f = fixture(), storage = { path: f.root }, rename = fs.renameSync;
  try {
    const pending = join(f.root, 'tasks/002-replaces-001-pending');
    write(join(pending, 'issue.md'), 'First version');
    const preview = discardReplacement(storage, '002');
    fs.renameSync = (from, to) => {
      if (from === pending) write(join(from, 'issue.md'), 'Updated version');
      return rename(from, to);
    };
    syncBuiltinESMExports();
    const retry = discardReplacement(storage, '002', preview.next.split(' ').at(-1));
    assert.equal(retry.status, 'confirmation_required');
    assert.notEqual(retry.next, preview.next);
    assert.equal(readFileSync(join(retry.directory, 'issue.md'), 'utf8'), 'Updated version');
    assert.equal(discardReplacement(storage, '002', retry.next.split(' ').at(-1)).discarded, true);
  } finally { fs.renameSync = rename; syncBuiltinESMExports(); f.dispose(); }
});

test('an interrupted discard never leaves a partially removed pending replacement', () => {
  const f = fixture(), storage = { path: f.root };
  try {
    const pending = join(f.root, 'tasks/002-replaces-001-pending');
    const retired = join(f.root, 'tasks/002-replaces-001-discarding');
    write(join(pending, 'issue.md'), 'Reviewed');
    write(join(pending, 'z-notes.md'), 'Locked');
    const token = discardReplacement(storage, '002').next.split(' ').at(-1);
    const worker = join(f.root, 'discard.mjs');
    const module = pathToFileURL(join(repo, 'skills/gidd/scripts.js/shared/task-replacements.mjs')).href;
    write(worker, 'import {discardReplacement} from ' + JSON.stringify(module) +
      '; console.log(JSON.stringify(discardReplacement({path:process.cwd()},"002",process.argv[2])));');
    const whileLocked = directory => {
      const script = "$file = [IO.File]::Open($env:DISCARD_TEST_FILE, 'Open', 'Read', 'Read'); " +
        'try { & $env:DISCARD_TEST_RUNTIME $env:DISCARD_TEST_WORKER $env:DISCARD_TEST_TOKEN; exit $LASTEXITCODE } finally { $file.Dispose() }';
      return JSON.parse(ok(run(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { cwd: f.root,
        env: { DISCARD_TEST_FILE: join(directory, 'z-notes.md'), DISCARD_TEST_RUNTIME: process.execPath,
          DISCARD_TEST_WORKER: worker, DISCARD_TEST_TOKEN: token } })).stdout);
    };
    assert.equal(whileLocked(pending).status, 'discard_interrupted');
    if (existsSync(pending)) {
      assert.equal(readFileSync(join(pending, 'issue.md'), 'utf8'), 'Reviewed');
      assert.equal(readFileSync(join(pending, 'z-notes.md'), 'utf8'), 'Locked');
      renameSync(pending, retired);
      assert.equal(whileLocked(retired).status, 'discard_interrupted');
    }
    assert.deepEqual(pendingReplacements(storage), []);
    assert.equal(existsSync(join(retired, 'z-notes.md')), true);
    const retry = discardReplacement(storage, '002');
    assert.equal(discardReplacement(storage, '002', retry.next.split(' ').at(-1)).discarded, true);
    assert.equal(existsSync(retired), false);
  } finally { f.dispose(); }
});

test('discard removes only the pending replacement at its reviewed directory version', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), first = cli('task.new');
    write(first.contract_path, readFileSync(join(repo, 'skills/gidd/references/contract/github-issue.publish.commit-push.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/')));
    write(first.issue_path, '# Report\n\nOriginal requirements');
    await s.invoke('issue.push', [first.task]);
    const pending = cli('task.new', '--replace', first.task);
    const discard = (...args) => cli(pending.task + '.discard', ...args);
    assert.equal(cli('task').pending_replacements[0].discard, 'gidd 002.discard');
    const preview = discard();
    assert.equal(preview.status, 'confirmation_required');
    write(join(pending.directory, 'notes', 'extra.md'), 'Keep for review');
    const changed = discard('--confirm', preview.next.split(' ').at(-1));
    assert.equal(changed.status, 'confirmation_required');
    assert.notEqual(changed.next, preview.next);
    assert.equal(cli('001.discard').details.code, 'discard_requires_pending_replacement');
    // Simulate process exit after the rename and the first file deletion.
    const retired = pending.directory.replace(/-pending$/, '-discarding');
    renameSync(pending.directory, retired);
    unlinkSync(join(retired, 'contract.toml'));
    const list = cli('task');
    assert.equal(list.pending_replacements, undefined);
    assert.deepEqual(list.interrupted_discards, [{ task: '002', replaces: '001', directory: retired,
      state: 'discard_interrupted', next: 'gidd 002.discard' }]);
    const retry = cli(list.interrupted_discards[0].next.split(' ')[1]);
    assert.equal(retry.status, 'confirmation_required');
    assert.notEqual(retry.next, changed.next);
    assert.equal(cli(...retry.next.split(' ').slice(1)).next, 'gidd 001.cleanup');
    assert.equal(cli('task').interrupted_discards, undefined);
    assert.equal(existsSync(retired), false);
    assert.equal(existsSync(pending.directory), false);
    assert.equal(readFileSync(first.issue_path, 'utf8'), '# Report\n\nOriginal requirements');
    assert.equal(cli('task.new', '--replace', first.task).task, '003');
  } finally { await s.dispose(); }
});

test('a replacement stays pending until confirmed cleanup promotes the reviewed draft', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), first = cli('task.new');
    const contract = readFileSync(join(repo, 'skills/gidd/references/contract/github-issue.publish.commit-push.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'));
    write(first.contract_path, contract);
    write(first.issue_path, '# Report\n\nExport CSV.');
    await s.invoke('issue.push', [first.task]);
    write(first.issue_path, '# Report\n\nExport CSV. Add JSON export.');
    const cleanup = (...args) => cli(first.task + '.cleanup', ...args);
    assert.equal(cli('lang.set', 'en').code, 0);
    const initial = cleanup();
    assert.equal(initial.status, 'confirmation_required');
    assert.match(initial.hint, /Cleanup removes the local copy/);
    assert.doesNotMatch(initial.hint, /\p{Script=Han}/u);
    assert.equal(cli('lang.set', 'zh').code, 0);
    const translated = cleanup();
    assert.match(translated.hint, /清理会移除本地副本/);
    assert.equal(translated.next, initial.next);
    assert.equal(cli('lang.set', 'en').code, 0);
    const replacement = cli('task.new', '--replace', first.task);
    assert.equal(replacement.task, '002');
    const tasks = dirname(first.directory);
    assert.equal(replacement.directory, join(tasks, '002-replaces-001-pending'));
    assert.equal(replacement.issue_path, join(replacement.directory, 'issue.md'));
    assert.equal(existsSync(join(tasks, '002')), false);
    assert.equal(cli('task.new', '--replace', first.task).directory, replacement.directory);
    assert.equal(cli('task.new').task, '003');
    const list = cli('task');
    assert.ok(!list.tasks.some(row => row.task === replacement.task));
    assert.ok(list.pending_replacements.some(row => row.task === replacement.task && row.state === 'replacement_pending'));
    assert.notEqual(cli('002.workspace.prepare').code, 0);
    assert.notEqual(cli('002.issue.push').code, 0);
    const empty = cleanup('--confirm', initial.next.split(' ').at(-1));
    assert.equal(empty.status, 'replacement_incomplete');
    assert.match(empty.hint, /Cleanup stopped/);
    const template = readFileSync(replacement.issue_path, 'utf8');
    write(replacement.issue_path, template.includes('\r\n') ? template.replaceAll('\r\n', '\n') : template.replaceAll('\n', '\r\n'));
    assert.equal(cleanup('--confirm', initial.next.split(' ').at(-1)).status, 'replacement_incomplete');
    assert.ok(existsSync(first.issue_path));
    write(replacement.issue_path, '# Follow-up\n\nAdd JSON export.');
    const reviewed = cleanup();
    assert.equal(reviewed.replacement.task, replacement.task);
    write(first.issue_path, '# Report\n\nExport CSV. Add JSON export with Unicode column names.');
    const latest = cleanup('--confirm', reviewed.next.split(' ').at(-1));
    assert.equal(latest.status, 'confirmation_required');
    assert.notEqual(latest.next, reviewed.next);
    assert.equal(latest.replacement.directory, replacement.directory);
    assert.equal(cli('task.new', '--replace', first.task).task, replacement.task);
    const acceptance = '# Follow-up\n\nAdd JSON export with Unicode column names.';
    write(replacement.issue_path, acceptance);
    const changed = cleanup('--confirm', latest.next.split(' ').at(-1));
    assert.equal(changed.status, 'confirmation_required');
    assert.notEqual(changed.next, latest.next);
    assert.ok(existsSync(first.issue_path));
    const done = cleanup('--confirm', changed.next.split(' ').at(-1));
    assert.equal(done.status, 'success');
    assert.equal(done.replacement.state, 'local');
    assert.equal(existsSync(first.directory), false);
    assert.equal(existsSync(replacement.directory), false);
    assert.equal(readFileSync(join(tasks, '002/issue.md'), 'utf8'), acceptance);
    assert.ok(cli('task').tasks.some(row => row.task === replacement.task));
    assert.equal(cli('002.steps').code, 0);
  } finally { await s.dispose(); }
});

test('a replacement survives failed archival and requires a fresh confirmation after source removal', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), root = s.target + '.gidd';
    const task = await s.invoke('workspace', ['2', 'github-issue.commit-push']);
    s.change(task.workspace.path);
    await s.invoke('push', ['2']);
    const old = join(root, 'tasks', task.task), file = join(old, 'issue.md');
    write(file, readFileSync(file, 'utf8') + '\nNew acceptance criterion.');
    const replacement = cli('task.new', '--replace', task.task);
    write(replacement.issue_path, '# Follow-up\n\nNew acceptance criterion.');
    const cleanup = (...args) => s.invoke('cleanup', ['2', ...args]);
    const first = await cleanup();
    assert.equal(first.status, 'confirmation_required');
    const archive = join(root, 'archive');
    write(archive, 'block archive directory creation');
    await assert.rejects(cleanup('--confirm', first.next.split(' ').at(-1)), /EEXIST|ENOTDIR/);
    assert.ok(existsSync(old));
    assert.equal(existsSync(file), false);
    assert.ok(existsSync(replacement.directory));
    assert.equal(existsSync(join(root, 'tasks', replacement.task)), false);
    unlinkSync(archive);
    const retry = await cleanup('--confirm', first.next.split(' ').at(-1));
    assert.equal(retry.status, 'confirmation_required');
    assert.notEqual(retry.next, first.next);
    const result = await cleanup('--confirm', retry.next.split(' ').at(-1));
    assert.equal(result.status, 'success');
    assert.equal(result.replacement.state, 'local');
    assert.equal(existsSync(old), false);
    assert.equal(existsSync(replacement.directory), false);
    assert.equal(readFileSync(join(root, 'tasks', replacement.task, 'issue.md'), 'utf8'), '# Follow-up\n\nNew acceptance criterion.');
  } finally { await s.dispose(); }
});

test('numbered commands recover a lost Issue response and allow the next task to publish', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target);
    const source = readFileSync(join(repo, 'skills/gidd/references/contract/github-issue.publish.commit-push.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'));
    const makeTask = title => {
      const draft = cli('task.new');
      write(draft.contract_path, source);
      write(draft.issue_path, '# ' + title + '\n\nAcceptance');
      return draft;
    };
    const first = makeTask('First'), second = makeTask('Second');
    s.control.intercept = (_, args) => {
      if (!args.includes('POST')) return;
      s.control.issues.set(11, { number: 11, title: 'First', body: 'Acceptance', state: 'open',
        html_url: 'https://github.com/test/repo/issues/11' });
      return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(s.invoke('issue.push', [first.task]), /issue_creation_unconfirmed/);
    s.control.intercept = null;
    assert.equal(cli(first.task + '.cleanup').status, 'cleanup_blocked');
    assert.ok(existsSync(first.directory));
    await assert.rejects(s.invoke('issue.push', [first.task]), /issue_creation_unconfirmed/);
    await assert.rejects(s.invoke('issue.push', [second.task]), /issue_creation_pending/);
    const journal = join(s.target + '.gidd', 'create-pending.json');
    const pending = JSON.parse(readFileSync(journal, 'utf8'));
    pending.source = pending.source.replace('repo with spaces', 'REPO WITH SPACES');
    assert.notEqual(pending.source, first.contract_path);
    write(journal, JSON.stringify(pending));
    const local = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit.toml'), 'utf8'));
    local.target.repository = s.target;
    write(first.contract_path, stringify(local));
    await assert.rejects(s.invoke('workspace.prepare', [first.task]), /issue_binding_mismatch/);
    write(first.contract_path, source.replace('# issue.number = 123', 'issue.number = 11'));
    const saved = readFileSync(journal, 'utf8'), beforeRecovery = s.control.calls.length;
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/other.git']);
    for (const action of ['issue.check', 'issue.push', 'workspace.prepare'])
      await assert.rejects(s.invoke(action, [first.task]), /delivery_remote_changed/);
    assert.ok(s.control.calls.slice(beforeRecovery).every(args => !['auth', 'api'].includes(args[0])));
    assert.equal(readFileSync(journal, 'utf8'), saved);
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/repo.git']);
    s.control.account = 'another';
    for (const action of ['issue.check', 'issue.push', 'workspace.prepare'])
      await assert.rejects(s.invoke(action, [first.task]), /unexpected_account/);
    assert.equal(readFileSync(journal, 'utf8'), saved);
    assert.deepEqual(readTasks({ path: s.target + '.gidd' }), []);
    assert.ok(s.control.calls.slice(beforeRecovery).every(args => args[0] !== 'api' || args.includes('user')));
    s.control.account = 'TESTER';
    assert.equal((await s.invoke('workspace.prepare', [first.task])).issue.number, 11);
    assert.equal(readTask({ path: s.target + '.gidd' }, 11).github_account, 'tester');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 1);
    const next = await s.invoke('issue.push', [second.task]);
    assert.equal(next.issue_created, true);
    assert.notEqual(next.issue.number, 11);
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 2);
  } finally { await s.dispose(); }
});

test('task list identifies invalid contracts without hiding healthy tasks', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), registered = cli('task.new'), blank = cli('task.new'), broken = cli('task.new');
    const original = readFileSync(s.contractFile('example', { number: 7 }), 'utf8');
    write(registered.contract_path, original);
    await s.invoke('workspace.prepare', [registered.task]);
    write(broken.contract_path, 'bad [');
    const contract = parse(original);
    contract.steps = contract.steps.slice(4);
    write(registered.contract_path, stringify(contract));
    const list = cli('task');
    assert.equal(list.code, 0);
    assert.deepEqual(list.tasks, [
      { task: registered.task, issue: 7, state: 'invalid_contract', details: { code: 'task_contract_invalid', field: 'steps', path: registered.contract_path } },
      { task: blank.task, state: 'local' },
      { task: broken.task, state: 'invalid_contract', details: { code: 'task_contract_unreadable', problem: 'toml', path: broken.contract_path } },
    ]);
    assert.deepEqual(cli('task', '--issue', '7').tasks, list.tasks.slice(0, 1));
    write(registered.contract_path, original + '\n# edited after registration');
    assert.equal(cli('task').tasks[0].details.problem, 'contract_hash_mismatch');
    assert.notEqual(cli(registered.task + '.steps').code, 0);
    write(registered.contract_path, original);
    assert.equal(cli('task').tasks[0].delivery_mode, 'github-issue.pr-merge');
  } finally { await s.dispose(); }
});

test('a draft cannot push an Issue registered to another local task', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), owner = cli('task.new'), other = cli('task.new');
    const contract = readFileSync(s.contractFile('linked', { number: 7 }), 'utf8');
    for (const draft of [owner, other]) write(draft.contract_path, contract);
    write(other.issue_path, '# Proposed change\n\nReplace the acceptance checklist.');
    const push = (...args) => s.invoke('issue.push', [other.task, ...args]);
    const preview = (await push()).issue_sync;
    assert.equal(preview.status, 'confirmation_required');
    await s.invoke('workspace.prepare', [owner.task]);
    const before = { ...s.control.issues.get(7) };
    s.control.calls.length = 0;
    await assert.rejects(push(), /issue_registered/);
    await assert.rejects(push('--confirm', preview.next.split(' ').at(-1)), /issue_registered/);
    assert.ok(!s.control.calls.some(args => args.includes('PATCH')));
    assert.deepEqual(s.control.issues.get(7), before);
    write(owner.issue_path, '# Reviewed\n\nNew acceptance checklist.');
    assert.equal((await s.invoke('issue.push', [owner.task])).issue_sync.status, 'pushed');
    assert.equal(s.control.issues.get(7).body, 'New acceptance checklist.');
  } finally { await s.dispose(); }
});

test('steps reads only local Issue metadata and rejects a changed binding', async t => {
  const s = installation(t);
  try {
    const draft = await s.loadContract(s.contractFile('draft', {}));
    const steps = () => s.invoke('steps', [draft.task]);
    const check = () => s.invoke('issue.check', [draft.task]);
    assert.equal((await steps()).issue_sync, undefined);
    assert.equal((await check()).issue_sync.status, 'unbound');
    await assert.rejects(s.invoke('issue.pull', [draft.task]), /issue_binding_required/);
    await assert.rejects(s.invoke('issue.push', [draft.task, '--confirm', 'a'.repeat(64)]), /issue_binding_required/);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    await s.loadContract(s.contractFile('draft', { number: 7 }));
    s.control.intercept = (_, args) => {
      if (args.includes('GET') && args.at(-1).endsWith('/issues/7')) return { ok: false, reason: 'process_timeout' };
    };
    const { issue_sync } = await steps();
    assert.deepEqual(issue_sync, { status: 'unverified', number: 7 });
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    await assert.rejects(check(), /process_timeout/);
    s.control.intercept = null;
    assert.equal((await steps()).issue_sync.status, 'unverified');
    assert.equal((await s.invoke('issue.pull', [draft.task])).issue_sync.status, 'pulled');
    s.control.calls.length = 0;
    assert.equal((await steps()).issue_sync.status, 'cached');
    await s.loadContract(s.contractFile('draft', { number: 8 }));
    await assert.rejects(steps(), /issue_binding_mismatch/);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
  } finally { await s.dispose(); }
});

test('issue.push keeps the previous baseline when either copy changes after PATCH', async t => {
  const s = installation(t);
  try {
    const draft = await s.loadContract(s.contractFile('linked', { number: 7 }));
    await s.invoke('issue.check', [draft.task, '--sync']);
    const baseline = () => JSON.parse(readFileSync(join(draft.directory, 'state.json'))).issue_sync;
    const saved = baseline(), remote = s.control.issues.get(7), original = remote.body;
    for (const code of ['issue_update_unconfirmed', 'issue_copy_changed']) {
      remote.body = original;
      write(draft.issue_path, '# ' + remote.title + '\n\nNew criteria');
      s.control.issuePatches = [];
      s.control.intercept = (_, args) => {
        if (!s.control.issuePatches.length || !args.includes('GET') || !args.at(-1).endsWith('/issues/7')) return;
        if (code === 'issue_update_unconfirmed') remote.body = 'Concurrent update';
        else write(draft.issue_path, '# Local\n\nConcurrent edit');
      };
      await assert.rejects(s.invoke('issue.push', [draft.task]), { message: code });
      assert.deepEqual(s.control.issuePatches, [{ body: 'New criteria' }]);
      assert.deepEqual(baseline(), saved);
    }
  } finally { await s.dispose(); }
});

test('linked Issue checks preserve drafts and safely refresh the local acceptance criteria', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), draft = cli('task.new');
    const source = readFileSync(join(repo, 'skills/gidd/references/contract/github-issue.publish.commit-push.toml'), 'utf8')
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace('# issue.number = 123', 'issue.number = 2');
    write(draft.contract_path, source);
    const check = (...flags) => s.invoke('issue.check', [draft.task, ...flags]);
    const template = readFileSync(draft.issue_path, 'utf8');
    assert.equal((await check()).issue_sync.status, 'remote_changed');
    assert.equal(readFileSync(draft.issue_path, 'utf8'), template);
    assert.equal((await s.invoke('steps', [draft.task])).issue_sync.status, 'unverified');
    assert.equal(readFileSync(draft.issue_path, 'utf8'), template);
    assert.equal((await check('--sync')).issue_sync.status, 'synchronized');
    assert.match(readFileSync(draft.issue_path, 'utf8'), /Requirements and acceptance/);
    assert.equal((await s.invoke('steps', [draft.task])).issue_sync.status, 'cached');
    write(draft.issue_path, '# Local\n\nKeep this');
    const editedPlan = await s.invoke('steps', [draft.task]);
    assert.match(editedPlan.hint, /issue\.md.*gidd 001\.issue\.check/);
    assert.doesNotMatch(editedPlan.hint, /\.issue\.(push|pull)/);
    assert.equal((await check('--sync')).issue_sync.status, 'local_changed');
    s.control.issues.get(2).body = 'New criteria';
    assert.equal((await check('--sync')).issue_sync.status, 'conflict');
    assert.equal(readFileSync(draft.issue_path, 'utf8'), '# Local\n\nKeep this');
    write(draft.issue_path, '# ' + s.control.issues.get(2).title + '\r\n\r\nNew criteria\r\n');
    const equal = (await check()).issue_sync;
    assert.equal(equal.status, 'equal');
    assert.match(equal.hint, /gidd 001\.issue\.check --sync/);
    assert.doesNotMatch(equal.hint, /issue_pull|issue_push/);
    assert.equal((await check('--sync')).issue_sync.status, 'equal');
    assert.equal((await check()).issue_sync.hint, undefined);
    s.control.issues.get(2).body = 'Updated acceptance checklist';
    const read = fs.readFileSync, edited = '# Concurrent edit\n\nKeep this criterion';
    const baseline = read(draft.issue_path);
    try {
      let editedOnce = false;
      fs.readFileSync = (path, ...args) => {
        const bytes = read(path, ...args);
        if (!editedOnce && path === draft.issue_path && args[0] === 'utf8') {
          editedOnce = true;
          write(path, edited);
        }
        return bytes;
      };
      syncBuiltinESMExports();
      const changed = (await s.invoke('issue.pull', [draft.task])).issue_sync;
      assert.equal(changed.status, 'confirmation_required');
      assert.equal(changed.local, edited);
      assert.equal(read(draft.issue_path, 'utf8'), edited);
    } finally { fs.readFileSync = read; syncBuiltinESMExports(); }
    write(draft.issue_path, baseline);
    assert.equal((await check('--sync')).issue_sync.status, 'synchronized');
    assert.match(readFileSync(draft.issue_path, 'utf8'), /Updated acceptance checklist/);
    write(draft.contract_path, source.replace('issue.number = 2', 'issue.number = 7'));
    await assert.rejects(check('--sync'), /issue_binding_mismatch/);
    write(draft.contract_path, source);
    await s.invoke('workspace.prepare', [draft.task]);
    assert.equal((await check()).issue_sync.status, 'equal');
    const second = cli('task.new');
    write(second.contract_path, source.replace('issue.number = 2', 'issue.number = 7'));
    write(second.issue_path, '# Existing draft\n\nKeep this too');
    assert.equal((await s.invoke('steps', [second.task])).issue_sync.status, 'unverified');
    assert.equal((await s.invoke('issue.check', [second.task])).issue_sync.status, 'conflict');
    assert.equal(readFileSync(second.issue_path, 'utf8'), '# Existing draft\n\nKeep this too');
    const pull = (...args) => s.invoke('issue.pull', [second.task, ...args]);
    const preview = (await pull()).issue_sync;
    assert.equal(preview.status, 'confirmation_required');
    s.control.issues.get(7).body = 'Revised remotely';
    const again = (await pull('--confirm', preview.next.split(' ').at(-1))).issue_sync;
    assert.equal(again.status, 'confirmation_required');
    assert.equal((await pull('--confirm', again.next.split(' ').at(-1))).issue_sync.status, 'pulled');
    assert.match(readFileSync(second.issue_path, 'utf8'), /Revised remotely/);
    write(second.issue_path, '# Final\n\n \t\n');
    const patches = () => s.control.calls.filter(args => args.includes('PATCH')).length;
    const before = patches();
    await assert.rejects(s.invoke('issue.push', [second.task]), /draft_issue_invalid/);
    assert.equal(patches(), before);
    assert.equal(s.control.issues.get(7).body, 'Revised remotely');
    write(second.issue_path, '# Final\n\nLocal checklist');
    assert.equal((await s.invoke('issue.push', [second.task])).issue_sync.status, 'pushed');
    assert.equal(s.control.issues.get(7).body, 'Local checklist');
    assert.deepEqual(s.control.issuePatches.at(-1), { title: 'Final', body: 'Local checklist' });
    write(second.issue_path, '# Revised title\n\nLocal checklist');
    await s.invoke('issue.push', [second.task]);
    assert.deepEqual(s.control.issuePatches.at(-1), { title: 'Revised title' });
    assert.equal((await pull()).issue_sync.status, 'equal');
    s.control.issues.get(7).body = 'Concurrent change';
    const push = (...args) => s.invoke('issue.push', [second.task, ...args]);
    const overwrite = (await push()).issue_sync;
    assert.equal(overwrite.status, 'confirmation_required');
    assert.equal(s.control.issues.get(7).body, 'Concurrent change');
    let gets = 0;
    const beforeRetry = patches();
    s.control.intercept = (_, args) => {
      if (args.includes('GET') && args.at(-1).endsWith('/issues/7') && ++gets === 2)
        s.control.issues.get(7).body = 'Edited during verification';
    };
    const refreshed = (await push('--confirm', overwrite.next.split(' ').at(-1))).issue_sync;
    s.control.intercept = null;
    assert.equal(refreshed.status, 'confirmation_required');
    assert.match(refreshed.remote, /Edited during verification/);
    assert.notEqual(refreshed.next, overwrite.next);
    assert.equal(patches(), beforeRetry);
    assert.equal((await push('--confirm', refreshed.next.split(' ').at(-1))).issue_sync.status, 'pushed');
    assert.deepEqual(s.control.issuePatches.at(-1), { body: 'Local checklist' });
    assert.equal(s.control.issues.get(7).body, 'Local checklist');
    assert.equal(s.control.calls.filter(args => args.includes('POST')).length, 0);
  } finally { await s.dispose(); }
});
