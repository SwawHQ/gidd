import { createHash } from 'node:crypto';
import { fixtureContract } from './support/task-contract.mjs';
import { test } from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseIssueArguments } from '../skills/gidd/scripts.js/commands/issue/index.mjs';
import { createPendingPath, newCreatePending, readCreatePending, sameCreationRequest,
  saveCreatePending } from '../skills/gidd/scripts.js/shared/create-pending.mjs';
import { completeTaskRegistration } from '../skills/gidd/scripts.js/shared/task-registration.mjs';
import { issuePath, readTask, taskPath } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { assert, fixture, join, repo, run, ok, bindFixture, findGit, existsSync,
  initializeDataFixture, readFileSync, write } from './support/helpers.mjs';

test('Issue creation accepts a contract path and rejects other command domains', () => {
  assert.deepEqual(parseIssueArguments('issue', ['--file', 'draft notes.md']),
    { action: 'create', file: 'draft notes.md' });
  for (const args of [[], ['7'], ['7', '--policy', '00/00'], ['--file', ''],
    ['--file', 'draft', '--file', 'other'], ['--file', 'draft', '--policy', '--bad'], ['--file', 'draft', '--spec', '00/00'],
    ['--file', 'draft', '--flow', '00/00'],
    ['--file', 'draft', '--policy', '00/00', '--policy', '01/00'], ['--file', 'draft', '--unknown', 'value']])
    assert.throws(() => parseIssueArguments('issue', args), /invalid_arguments/);
  for (const route of ['gh.auth', '7', '7.workspace', '7.policy', 'task'])
    assert.throws(() => parseIssueArguments(route, ['--file', 'draft']), /invalid_arguments/);
});

test('Issue CLI checks the draft before login or initializing repository data', () => {
  const f = fixture();
  try {
    const target = join(f.root, 'repo'), git = findGit();
    bindFixture(f.root, { git });
    ok(run(git, ['init', '-b', 'main', target]));
    const entry = pathToFileURL(join(repo, 'skills/gidd/scripts.js/gidd.mjs')).href;
    const result = run(process.execPath, ['--input-type=module', '-e',
      `const {main}=await import(${JSON.stringify(entry)}); process.exitCode=await main(['issue','--file','missing.md'],{boundRepository:process.argv[1]});`, target], { cwd: target });
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stdout).details.code, 'task_contract_unreadable');
    assert.equal(existsSync(target + '.gidd'), false);
  } finally { f.dispose(); }
});

function creationPlan() {
  const contract = fixtureContract('D:/repo');
  return { schema: 'gidd.task/v1', target_branch: 'main', contract, github_account: 'tester',
    delivery: { mode: 'direct-commit', remote: {
      fetch: { repository: 'https://github.com/test/repo', branch: 'main' },
      push: { repository: 'https://github.com/test/repo' },
    } } };
}

test('creation intent retains the frozen plan and matches only the same source and content', () => {
  const f = fixture();
  try {
    initializeDataFixture(f.root);
    const storage = { path: f.root + '.gidd' }, source = join(f.root, 'draft.md');
    write(source, '\uFEFF# Create\r\nAcceptance');
    assert.equal(readCreatePending(storage), null);
    const original = readFileSync(source), hash = createHash('sha256').update(readFileSync(source)).digest('hex');
    const pending = newCreatePending(source, hash, creationPlan());
    saveCreatePending(storage, pending);
    const restored = readCreatePending(storage);
    assert.deepEqual(restored, pending);
    assert.equal(sameCreationRequest(restored, source, hash), true);
    assert.equal(sameCreationRequest(restored, join(f.root, 'other.md'), hash), false);
    write(source, '# Changed\nAcceptance');
    assert.equal(sameCreationRequest(restored, source, createHash('sha256').update(readFileSync(source)).digest('hex')), false);
    write(source, original);
    assert.deepEqual(readFileSync(source), original);
    assert.equal(Object.hasOwn(restored, 'body'), false);
  } finally { f.dispose(); }
});

test('creation phases distinguish an uncertain POST from a confirmed Issue and reject malformed records', () => {
  const f = fixture();
  try {
    initializeDataFixture(f.root);
    const storage = { path: f.root + '.gidd' }, source = join(f.root, 'draft.md');
    write(source, '# Create\nAcceptance');
    const pending = newCreatePending(source, createHash('sha256').update(readFileSync(source)).digest('hex'), creationPlan());
    pending.phase = 'creating'; saveCreatePending(storage, pending);
    assert.equal(readCreatePending(storage).task.issue, undefined);
    pending.phase = 'created';
    assert.throws(() => saveCreatePending(storage, pending), /issue_creation_record_invalid/);
    pending.task.issue = 42; saveCreatePending(storage, pending);
    assert.equal(readCreatePending(storage).task.issue, 42);
    pending.phase = 'ready'; saveCreatePending(storage, pending);
    assert.equal(readCreatePending(storage).phase, 'ready');
    const { contract, ...withoutContract } = pending.task;
    for (const malformed of [{ ...pending, task: { ...pending.task, github_account: '-invalid' } },
      { ...pending, task: { ...pending.task, registration: { id: pending.request, complete: true } } },
      { ...pending, extra: true },
      { ...pending, task: withoutContract },
      { ...pending, task: { ...pending.task, extra: true } },
      { ...pending, phase: 'creating' }, { ...pending, source: 'relative.md' },
      { ...pending, sha256: 'bad' }, { ...pending, body: 'unexpected' }]) {
      write(createPendingPath(storage), JSON.stringify(malformed));
      assert.throws(() => readCreatePending(storage), /issue_creation_record_invalid/);
    }
    write(createPendingPath(storage), '{');
    assert.throws(() => readCreatePending(storage), /issue_creation_record_invalid/);
  } finally { f.dispose(); }
});


test('registration rejects an occupied Issue copy path and repairs a missing completed copy', () => {
  const f = fixture();
  try {
    initializeDataFixture(f.root);
    const storage = { path: f.root + '.gidd', initialized: true }, task = { ...creationPlan(), issue: 42 };
    const copy = issuePath(storage, 42);
    fs.mkdirSync(copy, { recursive: true });
    assert.throws(() => completeTaskRegistration(storage, task, '# Create\nAcceptance'), /issue_copy_invalid/);
    assert.equal(existsSync(taskPath(storage, 42)), false);
    fs.rmdirSync(copy);
    const first = completeTaskRegistration(storage, task, '# Create\nAcceptance');
    fs.unlinkSync(copy);
    const restored = completeTaskRegistration(storage, task, '# Restored\nAcceptance');
    assert.equal(restored.registration.complete, true);
    assert.equal(restored.registration.id, first.registration.id);
    assert.equal(readFileSync(copy, 'utf8'), '# Restored\nAcceptance');
  } finally { f.dispose(); }
});

test('registration preserves its ID and Issue copy after its final task save fails', {
  skip: process.versions.bun ? 'Bun does not update named fs exports for rename fault injection' : false,
}, () => {
  const f = fixture(), rename = fs.renameSync;
  try {
    initializeDataFixture(f.root);
    const storage = { path: f.root + '.gidd', initialized: true }, task = { ...creationPlan(), issue: 42 };
    let stateWrites = 0;
    fs.renameSync = (source, destination) => {
      if (destination === taskPath(storage, 42) && ++stateWrites === 2)
        throw Object.assign(new Error('fixture_state_save_failed'), { code: 'EPERM' });
      return rename(source, destination);
    };
    syncBuiltinESMExports();
    assert.throws(() => completeTaskRegistration(storage, task, '# Create\nAcceptance'), /fixture_state_save_failed/);
    fs.renameSync = rename; syncBuiltinESMExports();
    const partial = readTask(storage, 42);
    assert.equal(partial.registration.complete, false);
    const complete = completeTaskRegistration(storage, task);
    assert.equal(complete.registration.id, partial.registration.id);
    assert.equal(complete.registration.complete, true);
  } finally { fs.renameSync = rename; syncBuiltinESMExports(); f.dispose(); }
});
