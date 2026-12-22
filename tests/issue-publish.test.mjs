import { test } from 'node:test';
import fs, { readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { newCreatePending, readCreatePending, saveCreatePending } from '../skills/gidd/scripts.js/shared/create-pending.mjs';
import { readTaskFlow } from '../skills/gidd/scripts.js/shared/task-flow.mjs';
import { issueDocument } from '../skills/gidd/scripts.js/shared/local-tasks.mjs';
import { taskState } from '../skills/gidd/scripts.js/shared/task-directory.mjs';
import { documentHash } from '../skills/gidd/scripts.js/shared/issue-sync.mjs';
import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { assert, existsSync, join, mkdirSync, readFileSync, write } from './support/helpers.mjs';
import { installation, taskCli } from './support/issue-task.mjs';
import { fixtureFlow } from './support/task-flow.mjs';

const mode = 'github-issue.publish';
const original = '# Request\n\nRequirements\nAcceptance';
const edited = original + '\nLater edit';
const journal = s => readCreatePending({ path: s.target + '.gidd' });
const writes = s => s.control.calls.flatMap(args => args.filter(arg => ['POST', 'PATCH'].includes(arg)));
const publication = async (s, name = 'publish') => {
  const file = s.flowFile(name, {}, mode);
  const draft = await s.loadFlow(file);
  const run = (action, ...args) => s.invoke(action, [draft.task, ...args]);
  const number = n => write(draft.flow_path, readFileSync(file, 'utf8') + '\n[github.issue]\nnumber = ' + n + '\n');
  return { ...draft, file, run, number, publish: () => run('issue.push') };
};

test('publish-only targets a community repository without a Git remote or checked out branch', async t => {
  const s = installation(t);
  try {
    s.native(['remote', 'remove', 'origin']);
    s.native(['checkout', '--detach']);
    const d = await publication(s);
    const missing = await d.run('steps');
    assert.equal(missing.github.repository_error, 'remote_name_unavailable');
    assert.match(missing.github.hint, /github\.repository/);
    assert.deepEqual((await d.run('issue.helper')).github, missing.github);
    const flow = fixtureFlow(s.target, mode);
    flow.github.repository = 'Community/Project';
    flow.steps.find(step => step.action === 'issue_confirm').authorization = 'auto';
    write(d.flow_path, stringify(flow));
    write(d.issue_path, original);
    const repository = 'https://github.com/community/project';
    const plan = await d.run('steps');
    const confirm = plan.steps.find(step => step.action === 'issue_confirm');
    assert.equal(confirm.authorization, 'auto');
    assert.match(confirm.description, /title and body/);
    assert.doesNotMatch(confirm.description, /ask the user/i);
    const preview = plan.github;
    assert.equal(preview.repository, repository);
    assert.equal(preview.repository_source, 'flow');
    assert.equal(preview.source, 'gh_default');
    assert.deepEqual((await d.run('issue.helper')).github, preview);
    const result = await d.publish();
    assert.equal(result.issue.url, repository + '/issues/11');
    const state = taskState(d.directory);
    assert.deepEqual(state.delivery.remote, { github: repository });
    assert.equal(state.target_branch, undefined);
    s.native(['remote', 'add', 'origin', 'https://github.com/me/fork.git']);
    const saved = (await d.run('steps')).github;
    assert.equal(saved.repository, repository);
    assert.equal(saved.repository_source, 'record');
    assert.equal(saved.recorded_account, 'tester');
    assert.deepEqual((await d.publish()).issue, result.issue);
    assert.deepEqual(writes(s), ['POST']);
    const cleaned = taskCli(s.target)(d.task + '.cleanup');
    assert.equal(cleaned.status, 'success');
    const root = join(s.target + '.gidd', 'archive');
    assert.equal(cleaned.archive_directory, join(root, readdirSync(root)[0]));
    assert.equal(taskState(cleaned.archive_directory).issue_url, result.issue.url);
  } finally { await s.dispose(); }
});

test('publication previews follow an unchanged plan until the flow or document changes', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    const { flow, sha256, text } = readTaskFlow(d.flow_path);
    const github = 'https://github.com/test/repo';
    const task = { schema: 'gidd.task/v1', flow, github_account: 'tester', delivery: { mode, remote: { github } } };
    const plan = newCreatePending(d.flow_path, sha256, task, text, issueDocument(d.directory));
    saveCreatePending({ path: s.target + '.gidd' }, plan);
    const other = 'https://github.com/test/other';
    s.native(['remote', 'set-url', 'origin', other + '.git']);
    async function checkPreview(saved) {
      for (const action of ['steps', 'issue.helper']) {
        const preview = (await d.run(action)).github;
        assert.equal(preview.repository, saved ? github : other);
        assert.equal(preview.repository_source, saved ? 'record' : 'git_push');
        assert.equal(preview.recorded_account, saved ? 'tester' : undefined);
      }
      assert.equal(journal(s).request, plan.request);
    }
    await checkPreview(true);
    await assert.rejects(d.publish(), /delivery_remote_changed/);
    write(d.issue_path, '# Incomplete');
    await checkPreview(false);
    write(d.issue_path, edited);
    await checkPreview(false);
    write(d.issue_path, original);
    await checkPreview(true);
    write(d.flow_path, text + '\n# revised\n');
    await checkPreview(false);
    assert.deepEqual(writes(s), []);
    assert.equal((await d.publish()).issue.url, other + '/issues/11');
    assert.deepEqual(writes(s), ['POST']);
  } finally { await s.dispose(); }
});

test('community publication recovers only the original repository after a lost POST', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    const flow = fixtureFlow(s.target, mode);
    flow.github.repository = 'community/project';
    write(d.flow_path, stringify(flow));
    write(d.issue_path, original);
    s.control.intercept = (_, args) => {
      if (!args.includes('POST')) return;
      assert.equal(args.at(-1), 'repos/community/project/issues');
      s.control.issues.set(11, { number: 11, title: 'Request', body: 'Requirements\nAcceptance',
        state: 'open', user: { login: 'tester' }, html_url: 'https://github.com/community/project/issues/11' });
      return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(d.publish(), /issue_creation_unconfirmed/);
    s.control.intercept = null;
    flow.github.issue = { number: 11 };
    flow.github.repository = 'test/repo';
    write(d.flow_path, stringify(flow));
    await assert.rejects(d.run('steps'), /issue_binding_mismatch/);
    await assert.rejects(d.publish(), /issue_binding_mismatch/);
    flow.github.repository = 'community/project';
    write(d.flow_path, stringify(flow));
    assert.equal((await d.publish()).issue.url, 'https://github.com/community/project/issues/11');
    assert.deepEqual(writes(s), ['POST']);
  } finally { await s.dispose(); }
});

test('publish-only leaves an occupied dirty checkout intact and never updates or closes the Issue', async t => {
  const s = installation(t);
  try {
    await s.invoke('workspace', [1]);
    write(join(s.target, 'tracked.txt'), 'staged');
    s.native(['add', 'tracked.txt']);
    write(join(s.target, 'tracked.txt'), 'unstaged');
    write(join(s.target, 'new.txt'), 'untracked');
    const checkout = () => [s.native(['worktree', 'list', '--porcelain']), s.native(['show-ref']),
      s.native(['diff', '--cached']), s.native(['diff']), s.native(['status', '--porcelain'])];
    const before = checkout();
    const d = await publication(s);
    const steps = await d.run('steps');
    assert.deepEqual(steps.steps.map(step => step.action), ['issue_write', 'issue_confirm', 'issue_push', 'cleanup']);
    assert.equal(existsSync(join(d.directory, 'state.json')), false);
    await assert.rejects(d.publish(), /draft_issue_invalid/);
    write(d.issue_path, original);
    d.number(1);
    for (const action of ['steps', 'issue.push']) await assert.rejects(d.run(action), /issue_publication_number_invalid/);
    write(d.flow_path, readFileSync(d.file));
    assert.deepEqual(writes(s), []);
    const report = await d.publish();
    assert.equal(report.issue_created, true);
    assert.deepEqual(report.issue, { number: 11, url: 'https://github.com/test/repo/issues/11' });
    assert.equal(report.next, 'gidd ' + d.task + '.cleanup');
    assert.equal((await d.run('status')).next, report.next);
    const registered = taskState(d.directory);
    assert.equal(registered.workspace, undefined);
    assert.equal(registered.issue_sync.sha256, documentHash(original));
    const count = s.control.calls.length;
    const repeated = await d.publish();
    assert.equal(repeated.issue_created, false);
    assert.deepEqual(repeated.issue, report.issue);
    for (const action of ['workspace.prepare', 'issue.pull', 'push', 'merge', 'pr-create', 'target-sync', 'close-issue'])
      await assert.rejects(d.run(action), /delivery_not_applicable/);
    await assert.rejects(d.run('issue.compare', '--sync'), /delivery_not_applicable/);
    write(d.issue_path, edited);
    assert.equal((await d.publish()).issue_sync.status, 'local_changed');
    assert.match((await d.run('steps')).hint, /\.cleanup/);
    const offline = await d.run('issue.check');
    assert.equal(offline.issue_sync.local_changed, true);
    assert.match(offline.hint, /\.cleanup/);
    assert.equal((await d.run('issue.helper')).template, 'github-issue.publish');
    assert.ok(!s.control.calls.slice(count).some(args => args[0] === 'api'));
    assert.deepEqual(taskState(d.directory), registered);
    await d.run('note', 'Published');
    const confirmation = await d.run('cleanup');
    assert.equal(confirmation.status, 'confirmation_required');
    assert.match(confirmation.hint, /archives the local issue\.md|归档本地 issue\.md/);
    write(d.issue_path, edited + '!');
    const again = await d.run('cleanup', '--confirm', confirmation.next.split(' ').at(-1));
    assert.equal(again.status, 'confirmation_required');
    assert.equal((await d.run('cleanup', '--confirm', again.next.split(' ').at(-1))).status, 'success');
    assert.ok(!existsSync(d.directory));
    const root = join(s.target + '.gidd', 'archive');
    const archived = join(root, readdirSync(root).find(name => name.startsWith(d.task + '-')));
    assert.equal(taskState(archived).issue_url, report.issue.url);
    assert.equal(taskState(archived).issue, 11);
    assert.equal(readFileSync(join(archived, 'issue.md'), 'utf8'), edited + '!');
    assert.ok(existsSync(join(archived, 'notes.json')));
    assert.ok(taskCli(s.target)('task.flow.recent', 'github-issue.publish').recent.some(row => row.task === d.task && row.source === 'archive'));
    assert.equal(s.control.issues.get(11).state, 'open');
    assert.deepEqual(writes(s), ['POST']);
    assert.deepEqual(checkout(), before);
  } finally { await s.dispose(); }
});

test('publish-only keeps the POST number until the returned open Issue matches the submitted document', async t => {
  const s = installation(t);
  try {
    for (const difference of [{ title: 'Different' }, { body: 'Different' }, { state: 'closed' }]) {
      const d = await publication(s, Object.keys(difference)[0]);
      write(d.issue_path, original);
      const number = Math.max(...s.control.issues.keys()) + 1;
      const expected = { number, title: 'Request', body: 'Requirements\r\nAcceptance', state: 'open',
        html_url: 'https://github.com/test/repo/issues/' + number };
      const remote = { ...expected, ...difference };
      s.control.intercept = (_, args) => {
        if (!args.includes('POST')) return;
        s.control.issues.set(number, remote);
        return { ok: true, text: JSON.stringify(remote) };
      };
      const before = writes(s).length;
      await assert.rejects(d.publish(), error => error.message === 'issue_publication_mismatch' &&
        error.details.url === remote.html_url && error.workspace.issue === number &&
        error.workspace.retry === 'gidd ' + d.task + '.issue.push');
      s.control.intercept = null;
      assert.equal(journal(s).phase, 'created');
      assert.equal(journal(s).task.issue, number);
      await assert.rejects(d.publish(), /issue_publication_mismatch/);
      assert.equal(taskState(d.directory).issue_sync, undefined);
      assert.equal((await d.run('cleanup')).status, 'cleanup_blocked');
      assert.equal(readFileSync(d.issue_path, 'utf8'), original);
      s.control.issues.set(number, expected);
      const recovered = await d.publish();
      assert.equal(recovered.issue.number, number);
      assert.equal(recovered.issue_created, false);
      assert.equal(taskState(d.directory).issue_sync.sha256, documentHash(original));
      assert.deepEqual(writes(s).slice(before), ['POST']);
    }
  } finally { await s.dispose(); }
});

test('a confirmed POST reserves the Issue against another task before registration', async t => {
  const s = installation(t);
  try {
    const owner = await publication(s);
    write(owner.issue_path, original);
    const path = join(owner.directory, 'state.json');
    s.control.intercept = (_, args) => { if (args.includes('POST')) mkdirSync(path); };
    await assert.rejects(owner.publish(), error => error.workspace?.issue === 11);
    s.control.intercept = null;
    rmdirSync(path);
    const pending = journal(s);
    assert.equal(pending.phase, 'created');
    const other = await s.loadFlow(s.flowFile('other', { number: 11 }));
    write(other.issue_path, original);
    await s.invoke('issue.compare', [other.task, '--sync']);
    write(other.issue_path, edited);
    const before = { ...s.control.issues.get(11) };
    const push = (...args) => s.invoke('issue.push', [other.task, ...args]);
    await assert.rejects(push(), error => error.message === 'issue_registered' && error.details.source === owner.flow_path);
    await assert.rejects(push('--confirm', 'a'.repeat(64)), /issue_registered/);
    await assert.rejects(s.invoke('workspace.prepare', [other.task]), /issue_registered/);
    assert.deepEqual(s.control.issues.get(11), before);
    assert.deepEqual(journal(s), pending);
    assert.equal((await owner.publish()).issue.number, 11);
    assert.equal(journal(s).phase, 'ready');
    assert.deepEqual(writes(s), ['POST']);
  } finally { await s.dispose(); }
});

test('an interrupted publication reserves its Issue only in the original repository', async t => {
  const s = installation(t);
  try {
    const owner = await publication(s);
    write(owner.issue_path, original);
    const blocked = join(owner.directory, 'state.json');
    s.control.intercept = (_, args) => { if (args.includes('POST')) mkdirSync(blocked); };
    await assert.rejects(owner.publish(), error => error.workspace?.issue === 11);
    s.control.intercept = null;
    rmdirSync(blocked);
    const pending = journal(s), remote = s.control.issues.get(11);
    const other = await s.loadFlow(s.flowFile('other', { number: 11 }));
    const flow = fixtureFlow(s.target, 'github-issue.commit-push', { number: 11 });
    flow.git.push_url = 'https://github.com/test/other.git';
    write(other.flow_path, stringify(flow));
    write(other.issue_path, original);
    const url = 'https://github.com/test/other/issues/11';
    s.control.issues.set(11, { ...remote, html_url: url });
    assert.equal((await s.invoke('issue.push', [other.task])).issue_sync.status, 'equal');
    assert.equal((await s.invoke('workspace.prepare', [other.task])).issue.url, url);
    assert.deepEqual(journal(s), pending);
    s.control.issues.set(11, remote);
    const state = taskState(other.directory);
    assert.equal((await owner.publish()).issue.url, remote.html_url);
    assert.equal((await owner.run('cleanup')).status, 'success');
    assert.deepEqual(taskState(other.directory), state);
    assert.deepEqual(writes(s), ['POST']);
  } finally { await s.dispose(); }
});

test('publish-only verifies a lost POST against the original request before manual recovery', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    const remote = { number: 11, title: 'Request', body: 'Requirements\r\nAcceptance', user: { login: 'other' },
      state: 'open', html_url: 'https://github.com/test/repo/issues/11' };
    s.control.intercept = (_, args) => {
      if (!args.includes('POST')) return;
      s.control.issues.set(11, remote);
      return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(d.publish(), /issue_creation_unconfirmed/);
    s.control.intercept = null;
    const blocked = await d.run('cleanup');
    assert.equal(blocked.status, 'cleanup_blocked');
    assert.equal(blocked.next, 'gidd ' + d.task + '.steps');
    const retry = taskCli(s.target)(d.task + '.issue.push');
    assert.equal(retry.details.code, 'issue_creation_unconfirmed');
    assert.ok(retry.hint.includes('gidd ' + d.task + '.issue.push'));
    assert.doesNotMatch(retry.hint, /workspace\.prepare/);
    assert.match((await d.run('steps')).hint, /github.issue.number/);
    write(d.issue_path, edited);
    await assert.rejects(d.publish(), /issue_creation_unconfirmed/);
    write(d.flow_path, readFileSync(s.flowFile('wrong', { number: 11 })));
    await assert.rejects(d.publish(), /issue_binding_mismatch/);
    d.number(11);
    s.control.account = 'different';
    await assert.rejects(d.publish(), /unexpected_account/);
    s.control.account = 'tester';
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/other.git']);
    const recovery = (await d.run('steps')).github;
    assert.equal(recovery.repository, 'https://github.com/test/repo');
    assert.equal(recovery.repository_source, 'record');
    await assert.rejects(d.publish(), /delivery_remote_changed/);
    s.native(['remote', 'set-url', 'origin', 'https://github.com/test/repo.git']);
    await assert.rejects(d.publish(), /issue_publication_mismatch/);
    remote.user.login = 'TESTER';
    remote.state = 'closed';
    await assert.rejects(d.publish(), /issue_publication_mismatch/);
    remote.state = 'open';
    remote.title = 'different';
    await assert.rejects(d.publish(), /issue_publication_mismatch/);
    remote.title = 'Request';
    remote.body = 'different';
    await assert.rejects(d.publish(), /issue_publication_mismatch/);
    remote.body = 'Requirements\r\nAcceptance';
    assert.equal(journal(s).phase, 'creating');
    assert.equal(taskState(d.directory).issue, undefined);
    assert.equal((await d.publish()).issue.number, 11);
    assert.equal(journal(s).phase, 'ready');
    assert.equal(taskState(d.directory).issue_sync.sha256, documentHash(original));
    assert.equal((await d.publish()).issue_sync.status, 'local_changed');
    assert.equal(readFileSync(d.issue_path, 'utf8'), edited);
    assert.deepEqual(writes(s), ['POST']);
  } finally { await s.dispose(); }
});

test('publish-only resumes a confirmed POST and replays after the journal has moved to another task', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    const path = join(d.directory, 'state.json');
    s.control.intercept = (_, args) => { if (args.includes('POST')) mkdirSync(path); };
    await assert.rejects(d.publish(), error => error.workspace?.retry === 'gidd ' + d.task + '.issue.push');
    s.control.intercept = null;
    rmdirSync(path);
    assert.equal(journal(s).phase, 'created');
    write(d.issue_path, edited);
    d.number(10);
    await assert.rejects(d.publish(), /issue_binding_mismatch/);
    write(d.flow_path, readFileSync(d.file));
    assert.equal((await d.publish()).issue_sync.status, 'local_changed');
    assert.equal(taskState(d.directory).issue_sync.sha256, documentHash(original));
    assert.equal(readFileSync(d.issue_path, 'utf8'), edited);
    const other = await publication(s, 'other');
    write(other.issue_path, original);
    assert.equal((await other.publish()).issue.number, 12);
    assert.equal((await d.publish()).issue.number, 11);
    assert.equal(journal(s).task.issue, 12);
    assert.deepEqual(writes(s), ['POST', 'POST']);
  } finally { await s.dispose(); }
});

const injectFs = { skip: process.versions.bun ? 'Bun does not refresh named fs exports' : false };

test('publish-only cleanup preserves an edit made after confirmation but before isolation', injectFs, async t => {
  const s = installation(t), rename = fs.renameSync;
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    await d.publish();
    write(d.issue_path, edited);
    const first = await d.run('cleanup');
    const later = edited + '\nUnreviewed';
    let changed = false;
    fs.renameSync = (from, to) => {
      const result = rename(from, to);
      if (!changed && to === join(d.directory, 'state.json')) {
        changed = true;
        write(d.issue_path, later);
      }
      return result;
    };
    syncBuiltinESMExports();
    const stopped = await d.run('cleanup', '--confirm', first.next.split(' ').at(-1));
    assert.equal(changed, true);
    assert.equal(stopped.status, 'confirmation_required');
    assert.equal(stopped.issue_path, d.issue_path);
    assert.notEqual(stopped.next, first.next);
    assert.equal(readFileSync(d.issue_path, 'utf8'), later);
    assert.equal((await d.run('cleanup', '--confirm', stopped.next.split(' ').at(-1))).status, 'success');
    assert.deepEqual(writes(s), ['POST']);
  } finally { fs.renameSync = rename; syncBuiltinESMExports(); await s.dispose(); }
});

test('publish-only cleanup restores an interrupted task and checks the isolated copy again', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    await d.publish();
    const root = join(s.target + '.gidd', 'tasks', '.archiving');
    const staged = join(root, d.task);
    mkdirSync(root, { recursive: true });
    write(join(d.directory, 'state.json'), JSON.stringify({ ...taskState(d.directory), cleanup_pending: true }));
    write(d.issue_path, edited);
    fs.renameSync(d.directory, staged);
    assert.equal(taskCli(s.target)('task').tasks.find(row => row.task === d.task).state, 'cleanup_pending');
    assert.ok(existsSync(staged));
    const stopped = await d.run('cleanup');
    assert.equal(stopped.status, 'confirmation_required');
    assert.equal(readFileSync(d.issue_path, 'utf8'), edited);
    assert.equal(existsSync(staged), false);
    assert.equal((await d.run('cleanup', '--confirm', stopped.next.split(' ').at(-1))).status, 'success');
    assert.deepEqual(writes(s), ['POST']);
  } finally { await s.dispose(); }
});

test('a recreated task directory cannot republish an Issue during interrupted archival', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    await d.publish();
    const root = join(s.target + '.gidd', 'tasks', '.archiving');
    const staged = join(root, d.task);
    mkdirSync(root, { recursive: true });
    write(join(d.directory, 'state.json'), JSON.stringify({ ...taskState(d.directory), cleanup_pending: true }));
    fs.renameSync(d.directory, staged);
    const other = await publication(s, 'other');
    write(other.issue_path, original);
    await other.publish();
    const pending = journal(s);
    assert.equal(pending.task.issue, 12);
    write(d.flow_path, readFileSync(d.file));
    write(d.issue_path, edited);
    const conflict = error => error.message === 'task_archive_conflict' &&
      error.details.directory === d.directory && error.details.staged_directory === staged;
    await assert.rejects(d.publish(), conflict);
    await assert.rejects(d.run('cleanup'), conflict);
    const cli = taskCli(s.target);
    const list = cli('task').tasks;
    assert.equal(list.find(row => row.task === d.task).details.code, 'task_archive_conflict');
    assert.equal(list.find(row => row.task === other.task).issue, 12);
    const diagnostic = cli(d.task + '.doctor', '--offline').checks.find(row => row.id === 'folder.gidd.flow');
    assert.equal(diagnostic.details.code, 'task_archive_conflict');
    assert.equal(diagnostic.details.directory, d.directory);
    assert.equal(diagnostic.details.staged_directory, staged);
    assert.equal(readFileSync(d.issue_path, 'utf8'), edited);
    assert.equal(readFileSync(join(staged, 'issue.md'), 'utf8'), original);
    assert.deepEqual(journal(s), pending);
    fs.renameSync(d.directory, join(s.root, 'saved-edits'));
    assert.equal((await d.run('cleanup')).status, 'success');
    assert.deepEqual(writes(s), ['POST', 'POST']);
  } finally { await s.dispose(); }
});

test('publish-only cleanup discards only its own interrupted summary writes', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    await d.publish();
    const temp = 'state.json.archive.01234567-89ab-4def-8012-3456789abcde.tmp';
    const extra = join(d.directory, 'state.json.archive.personal.tmp');
    write(join(d.directory, temp), 'partial summary');
    write(extra, 'preserve me');
    await assert.rejects(d.run('cleanup'), error => error.message === 'archive_unexpected_file' &&
      error.details.path === extra);
    assert.equal(readFileSync(extra, 'utf8'), 'preserve me');
    assert.equal(readFileSync(d.issue_path, 'utf8'), original);
    unlinkSync(extra);
    assert.equal((await d.run('cleanup')).status, 'success');
    const archive = join(s.target + '.gidd', 'archive');
    const dir = join(archive, readdirSync(archive)[0]);
    assert.deepEqual(readdirSync(dir).sort(), ['flow.toml', 'issue.md', 'state.json']);
    assert.equal(readFileSync(join(dir, 'issue.md'), 'utf8'), original);
    const expired = d.task + '-' + (Date.now() - 101 * 86400000) + '-01234567-89ab-4def-8012-3456789abcde';
    fs.renameSync(dir, join(archive, expired));
    assert.equal(taskCli(s.target)('task.new').code, 0);
    assert.deepEqual(readdirSync(archive), []);
  } finally { await s.dispose(); }
});

test('publish-only cleanup is retryable after a summary write or final archive rename fails', injectFs, async t => {
  const s = installation(t), open = fs.openSync, rename = fs.renameSync;
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    const result = await d.publish();
    const base = s.target + '.gidd', archive = join(base, 'archive');
    const staged = join(base, 'tasks', '.archiving', d.task);
    fs.openSync = (file, ...rest) => {
      if (String(file).startsWith(join(staged, 'state.json.'))) throw new Error('summary_write_failed');
      return open(file, ...rest);
    };
    syncBuiltinESMExports();
    await assert.rejects(d.run('cleanup'), /summary_write_failed/);
    fs.openSync = open;
    assert.equal(readFileSync(d.issue_path, 'utf8'), original);
    assert.equal(taskState(d.directory).issue, result.issue.number);
    assert.deepEqual(readdirSync(archive), []);
    const cli = taskCli(s.target);
    const replacement = cli('task.new', '--replace', d.task);
    write(replacement.issue_path, edited);
    const confirmation = await d.run('cleanup');
    assert.equal(confirmation.status, 'confirmation_required');
    fs.renameSync = (from, to) => {
      if (from === staged && to.startsWith(archive)) throw new Error('final_rename_failed');
      return rename(from, to);
    };
    syncBuiltinESMExports();
    await assert.rejects(d.run('cleanup', '--confirm', confirmation.next.split(' ').at(-1)), /final_rename_failed/);
    const list = cli('task');
    assert.equal(list.tasks.find(row => row.task === d.task).state, 'cleanup_pending');
    assert.equal(list.pending_replacements[0].task, replacement.task);
    assert.equal(cli('task', '--issue', '11').tasks[0].next, 'gidd ' + d.task + '.cleanup');
    assert.equal((await d.run('status')).next, 'gidd ' + d.task + '.cleanup');
    const developer = await s.loadFlow(s.flowFile('develop', { number: 11 }));
    write(developer.flow_path, stringify(fixtureFlow(s.target, 'github-issue.commit-push', { number: 11 }, 'pull')));
    assert.equal((await s.invoke('issue.pull', [developer.task])).issue_sync.status, 'pulled');
    await assert.rejects(s.invoke('workspace.prepare', [developer.task]), /issue_registered/);
    const other = await publication(s, 'other');
    write(other.issue_path, original);
    await other.publish();
    assert.equal((await other.run('cleanup')).status, 'success');
    assert.ok(existsSync(staged));
    assert.ok(existsSync(replacement.directory));
    fs.renameSync = rename; syncBuiltinESMExports();
    const retry = await d.run('cleanup');
    assert.equal(retry.status, 'success');
    assert.equal(retry.replacement.task, replacement.task);
    const archives = readdirSync(archive).filter(name => name.startsWith(d.task + '-'));
    assert.equal(archives.length, 1);
    const dir = join(archive, archives[0]);
    assert.equal(retry.archive_directory, dir);
    assert.equal(taskState(dir).issue_url, result.issue.url);
    assert.deepEqual(readdirSync(dir).sort(), ['flow.toml', 'issue.md', 'state.json']);
    assert.equal(readFileSync(join(dir, 'issue.md'), 'utf8'), original);
    assert.deepEqual(writes(s), ['POST', 'POST']);
  } finally { fs.openSync = open; fs.renameSync = rename; syncBuiltinESMExports(); await s.dispose(); }
});

test('publish-only cleanup can retry and release the open Issue for an independent pull task', async t => {
  const s = installation(t);
  try {
    const d = await publication(s);
    write(d.issue_path, original);
    await d.run('ref', 'exclude');
    await d.publish();
    const developer = await s.loadFlow(s.flowFile('develop', { number: 11 }));
    write(developer.flow_path, stringify(fixtureFlow(s.target, 'github-issue.commit-push', { number: 11 }, 'pull')));
    assert.equal((await s.invoke('issue.pull', [developer.task])).issue_sync.status, 'pulled');
    const prepare = () => s.invoke('workspace.prepare', [developer.task]);
    await assert.rejects(prepare(), /issue_registered/);
    const archive = join(s.target + '.gidd', 'archive');
    if (existsSync(archive)) rmdirSync(archive);
    write(archive, 'blocked');
    await assert.rejects(d.run('cleanup'));
    assert.equal(taskState(d.directory).cleanup_pending, true);
    unlinkSync(archive);
    assert.equal((await d.run('cleanup')).status, 'success');
    const saved = taskState(join(archive, readdirSync(archive)[0]));
    assert.equal(saved.reference, 'exclude');
    assert.equal(saved.issue, 11);
    assert.equal(readFileSync(join(archive, readdirSync(archive)[0], 'issue.md'), 'utf8'), original);
    assert.deepEqual((await s.invoke('issue.helper', [developer.task, 'github-issue.publish'])).recent, []);
    assert.ok(!taskCli(s.target)('task.flow.recent', 'github-issue.publish').recent.some(row => row.task === d.task));
    assert.equal((await prepare()).issue.number, 11);
    assert.equal(taskState(developer.directory).workspace, 'target');
    assert.equal(readFileSync(developer.issue_path, 'utf8'), original);
    assert.equal(s.control.issues.get(11).state, 'open');
    assert.deepEqual(writes(s), ['POST']);
  } finally { await s.dispose(); }
});
