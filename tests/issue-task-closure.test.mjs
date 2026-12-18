import { test } from 'node:test';
import { readdirSync, renameSync, unlinkSync } from 'node:fs';
import { executeWorktreeOperation as worktreeCommand } from '../skills/gidd/scripts.js/operations/worktree/index.mjs';
import { workspaceReport } from '../skills/gidd/scripts.js/shared/workspace-report.mjs';
import { assert, existsSync, join, readFileSync, run, write } from './support/helpers.mjs';
import { installation } from './support/issue-task.mjs';
import { issueTaskCommand } from '../skills/gidd/scripts.js/commands/issue-task/index.mjs';

test('github-issue.commit-push closure requires published target commits and preserves the context and user files', async (t) => {
  const s = installation(t);
  try {
    await s.command('workspace', ['1']); s.change(s.target);
    write(join(s.target, 'keep.tmp'), 'user file');
    const recordPath = join(s.target + '.gidd', 'tasks/001/state.json');
    const original = readFileSync(recordPath, 'utf8');
    await assert.rejects(s.command('close-issue', ['1']), error => {
      assert.equal(error.message, 'delivery_target_not_pushed');
      assert.equal(error.workspace.retry, '001.close-issue');
      const failed = workspaceReport({ schema: 'gidd.task-command/v1', status: 'error', reason: error.message, ...error.workspace });
      assert.deepEqual(failed.details, { code: 'delivery_target_not_pushed' });
      assert.equal(Object.hasOwn(failed, 'reason'), false); assert.equal(failed.workspace.details, undefined);
      assert.equal(failed.workspace.state, 'assigned');
      assert.equal(failed.workspace.delivery_mode, 'github-issue.commit-push');
      assert.equal(Object.hasOwn(failed, 'delivery_mode'), false);
      return true;
    });
    assert.equal(s.control.issues.get(1).state, 'open');
    await s.command('push', ['1']); write(join(s.target, 'keep.tmp'), 'user file');
    const issue = s.control.issues.get(1), originalBody = issue.body;
    s.control.intercept = (_, args) => {
      if (args.includes('fetch')) issue.body = 'Changed during delivery verification';
    };
    await assert.rejects(s.command('close-issue', ['1']), /delivery_issue_changed/);
    assert.equal(issue.state, 'open');
    assert.ok(!s.control.calls.some(args => args.includes('PATCH')));
    s.control.intercept = null;
    issue.body = originalBody;
    // Existing delivery settings remain authoritative when a different template is selected for a future task.
    s.select('github-issue.pr-merge');
    const result = await s.command('close-issue', ['1']);
    assert.equal(result.status, 'success'); assert.equal(result.issue_closed, true);
    assert.equal(result.workspace.state, 'assigned');
    assert.equal(result.workspace.delivery_mode, 'github-issue.commit-push'); assert.equal(result.already_closed, false);
    assert.equal(result.pr, undefined);
    assert.equal((await s.command('close-issue', ['1'])).already_closed, true);
    assert.equal(s.control.calls.filter(args => args.includes('PATCH')).length, 1);
    assert.equal(s.control.calls.some(args => args.at(-1) === 'graphql'), false);
    assert.equal(readFileSync(recordPath, 'utf8'), original);
    assert.equal(readFileSync(join(s.target, 'keep.tmp'), 'utf8'), 'user file');
    assert.equal(s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']), '');
    assert.equal((await s.command('status', ['1'])).workspace.state, 'assigned');
  } finally { await s.dispose(); }
});

test('a direct task without new commits uses the selected closure reason and defaults to completed', async t => {
  const s = installation(t);
  try {
    await s.command('workspace', ['1']);
    assert.equal((await s.command('close-issue', ['1'])).state_reason, 'completed');
    assert.equal((await s.command('close-issue', ['1', '--reason', 'completed'])).already_closed, true);
    assert.equal(s.control.issues.get(1).state_reason, 'completed');
    await s.command('cleanup', ['1']);
    await s.command('workspace', ['10']);
    const close = () => s.command('close-issue', ['10', '--reason', 'not_planned']);
    s.control.intercept = (_, args) => args.includes('PATCH') ? { ok: false, reason: 'command_failed' } : undefined;
    await assert.rejects(close(), error => {
      assert.equal(error.workspace.retry, s.taskId(10) + '.close-issue --reason not_planned');
      return true;
    });
    s.control.intercept = null;
    assert.equal((await close()).state_reason, 'not_planned');
    assert.equal(s.control.issues.get(10).state_reason, 'not_planned');
    await assert.rejects(s.command('close-issue', ['10']), /issue_close_reason_mismatch/);
    assert.equal(s.control.issues.get(10).state_reason, 'not_planned');
    assert.equal(s.native(['rev-parse', 'HEAD']), s.initial);
  } finally { await s.dispose(); }
});

test('github-issue.merge-push closure requires the working branch tip to be merged and pushed, without releasing it', async (t) => {
  const s = installation(t);
  try {
    const workspace = await s.command('workspace', ['2']);
    const head = s.change(workspace.workspace.path);
    await assert.rejects(s.command('close-issue', ['2', '--reason', 'not_planned']), /worktree_not_delivered/);
    await s.command('merge', ['2']);
    await assert.rejects(s.command('close-issue', ['2']), /delivery_target_not_pushed/);
    assert.equal(s.control.calls.some(args => args.includes('PATCH')), false);
    await s.command('push', ['2']);
    assert.equal((await s.command('close-issue', ['2'], workspace.workspace.path)).issue_closed, true);
    assert.equal(s.native(['rev-parse', 'gidd-issue-2']), head);
    assert.equal((await s.show(workspace.workspace.path)).worktree.state, 'assigned');
    assert.equal(s.control.issues.get(2).state, 'closed');
    assert.equal(s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']), '');
  } finally { await s.dispose(); }
});

test('PR closure verifies unique delivery and target synchronization before creating an association', async (t) => {
  const s = installation(t);
  try {
    const { workspace, merge } = await s.delivery();
    const pr = s.control.pr;
    s.control.pr = { ...pr, state: 'open', merged: false };
    await assert.rejects(s.command('close-issue', ['7']), /worktree_pr_not_found/);
    s.control.pr = { ...pr, head: { ...pr.head, sha: s.initial } };
    await assert.rejects(s.command('close-issue', ['7']), /worktree_pr_not_found/);
    s.control.pr = [pr, { ...pr, number: 43 }];
    await assert.rejects(s.command('close-issue', ['7']), /worktree_pr_ambiguous/);
    s.control.pr = pr;
    s.native(['update-ref', 'refs/heads/main', s.initial, merge], s.bare);
    await assert.rejects(s.command('close-issue', ['7']), /delivery_remote_not_delivered/);
    s.native(['update-ref', 'refs/heads/main', merge, s.initial], s.bare);
    await assert.rejects(s.command('close-issue', ['7', '--reason', 'not_planned']), /delivery_target_not_synced/);
    assert.equal(s.control.calls.some(args => args.at(-1) === 'graphql' || args.includes('PATCH')), false);
    await s.command('target-sync', ['7']);
    const result = await s.command('close-issue', ['7'], workspace.workspace.path);
    assert.equal(result.pr, 42); assert.equal(result.pr_linked, true); assert.equal(result.issue_closed, true);
    assert.equal(result.already_linked, false);
    const repeated = await s.command('close-issue', ['7']);
    assert.equal(repeated.already_linked, true); assert.equal(repeated.already_closed, true);
    assert.equal(s.control.calls.filter(args => args.some(arg => arg.includes('addCloseIssueReferences'))).length, 1);
    assert.equal(s.control.calls.filter(args => args.includes('PATCH')).length, 1);
    assert.equal((await s.show(workspace.workspace.path)).worktree.state, 'assigned');
    assert.equal(s.native(['rev-parse', 'gidd-issue-7'], s.bare), pr.head.sha);
  } finally { await s.dispose(); }
});

test('PR closure retains confirmed association progress when closing fails, then retries safely', async (t) => {
  const s = installation(t);
  try {
    const { workspace } = await s.delivery();
    await s.command('target-sync', ['7']);
    s.control.intercept = async (exe, args) => args.includes('PATCH') ? { ok: false, reason: 'command_failed' } : undefined;
    await assert.rejects(s.command('close-issue', ['7']), error => {
      assert.equal(error.workspace.pr_linked, true); assert.equal(error.workspace.pr, 42);
      assert.equal(error.workspace.issue_closed, undefined);
      assert.equal(error.workspace.retry, s.taskId(7) + '.close-issue'); return true;
    });
    assert.equal(s.control.issues.get(7).state, 'open');
    assert.equal((await s.show(workspace.workspace.path)).worktree.state, 'assigned');
    s.control.intercept = null;
    assert.equal((await s.command('close-issue', ['7'])).already_linked, true);
    assert.equal(s.control.calls.filter(args => args.some(arg => arg.includes('addCloseIssueReferences'))).length, 1);
    assert.equal(existsSync(join(s.target + '.gidd', '.lock')), false);
    assert.equal(s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']), '');
  } finally { await s.dispose(); }
});

test('closure detects a concurrent development change before making GitHub mutations', async (t) => {
  const s = installation(t);
  try {
    const { workspace } = await s.delivery();
    await s.command('target-sync', ['7']);
    s.control.intercept = async (exe, args) => {
      if (args.some(arg => arg.includes('closedByPullRequestsReferences'))) {
        s.control.intercept = null; s.change(workspace.workspace.path, 'concurrent development');
      }
    };
    await assert.rejects(s.command('close-issue', ['7']), /delivery_target_changed/);
    assert.equal(s.control.issues.get(7).state, 'open');
    assert.equal(s.control.calls.some(args => args.includes('PATCH') || args.some(arg => arg.includes('addCloseIssueReferences'))), false);
    assert.equal((await s.show(workspace.workspace.path)).worktree.state, 'assigned');
  } finally { await s.dispose(); }
});

test('PR merge retains rebase and completes synchronization and cleanup', async (t) => {
  const s = installation(t);
  s.control.mergeMethod = 'rebase';
  try {
    const workspace = await s.command('workspace', ['7']), source = s.change(workspace.workspace.path);
    await s.command('push', ['7']);
    s.control.pr = { number: 42, state: 'open', draft: false, merged: false,
      head: { ref: 'gidd-issue-7', sha: source, repo: { full_name: 'test/repo' } },
      base: { ref: 'main', repo: { full_name: 'test/repo' } } };
    const merged = await s.command('merge', ['7']);
    assert.equal(merged.merged, true); assert.equal(merged.pr, 42);
    const call = s.control.calls.findLast(args => args.includes('PUT'));
    assert.ok(call.includes('merge_method=rebase')); assert.ok(call.includes('sha=' + source));
    assert.equal(call.some(arg => arg.startsWith('commit_title=')), false);
    assert.equal(s.native(['rev-parse', 'gidd-issue-7']), source);
    assert.equal(s.native(['rev-parse', 'main']), s.initial);
    assert.equal((await s.show(workspace.workspace.path)).record.local_merge, undefined);
    assert.equal((await s.command('merge', ['7'])).already_merged, true);
    await s.command('target-sync', ['7']);
    assert.equal(s.native(['rev-parse', 'main']), source);
    assert.equal((await s.command('cleanup', ['7'])).local_branch_deleted, true);
  } finally { await s.dispose(); }
});

test('github-issue.commit-push cleanup preserves an unresolved stash pop and rechecks conflict edits', async t => {
  const s = installation(t);
  try {
    await s.command('workspace', ['2', 'github-issue.commit-push']);
    const file = join(s.target, 'tracked.txt');
    write(file, 'Stashed edit\n');
    s.native(['stash', 'push']);
    s.change(s.target, 'Delivered edit');
    await s.command('push', ['2']);
    assert.equal(run(s.git, ['-C', s.target, 'stash', 'pop']).status, 1);
    const stages = s.native(['ls-files', '--unmerged']);
    assert.equal(stages.split('\n').length, 3);
    const stash = s.native(['rev-parse', 'refs/stash']);
    const cleanup = (...args) => s.command('cleanup', ['2', ...args]);
    const first = await cleanup();
    assert.equal(first.status, 'confirmation_required');
    assert.ok(first.files.includes('tracked.txt'));
    write(file, 'Unstaged resolution\n');
    const retry = await cleanup('--confirm', first.next.split(' ').at(-1));
    assert.equal(retry.status, 'confirmation_required');
    assert.notEqual(first.next, retry.next);
    await cleanup('--confirm', retry.next.split(' ').at(-1));
    assert.equal(s.native(['ls-files', '--unmerged']), stages);
    assert.equal(s.native(['rev-parse', 'refs/stash']), stash);
    assert.equal(readFileSync(file, 'utf8'), 'Unstaged resolution\n');
    assert.equal(existsSync(join(s.target + '.gidd', 'tasks', s.taskId(2))), false);
  } finally { await s.dispose(); }
});

test('github-issue.commit-push cleanup preserves a directory replacing a tracked file', async t => {
  const s = installation(t);
  try {
    await s.command('workspace', ['2', 'github-issue.commit-push']);
    s.change(s.target);
    await s.command('push', ['2']);
    const path = join(s.target, 'tracked.txt'), child = join(path, 'page.md');
    unlinkSync(path);
    write(child, 'First edit');
    const cleanup = (...args) => s.command('cleanup', ['2', ...args]);
    const first = await cleanup();
    assert.equal(first.status, 'confirmation_required');
    assert.ok(first.files.includes('tracked.txt'));
    assert.ok(first.files.includes('tracked.txt/page.md'));
    write(child, 'Keep this edit');
    const changed = await cleanup('--confirm', first.next.split(' ').at(-1));
    assert.equal(changed.status, 'confirmation_required');
    assert.notEqual(changed.next, first.next);
    s.native(['add', '-A', '--', 'tracked.txt']);
    const staged = await cleanup('--confirm', changed.next.split(' ').at(-1));
    assert.equal(staged.status, 'confirmation_required');
    const index = s.native(['diff', '--cached']);
    await cleanup('--confirm', staged.next.split(' ').at(-1));
    assert.equal(s.native(['diff', '--cached']), index);
    assert.equal(readFileSync(child, 'utf8'), 'Keep this edit');
    assert.equal(existsSync(join(s.target + '.gidd', 'tasks', s.taskId(2))), false);
  } finally { await s.dispose(); }
});

test('github-issue.commit-push cleanup confirms the current submodule edits and preserves them', async t => {
  const s = installation(t);
  try {
    await s.command('workspace', ['2', 'github-issue.commit-push']);
    s.native(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-b', 'main', s.bare, 'lib']);
    s.native(['commit', '-m', 'Add submodule']);
    await s.command('push', ['2']);
    const file = join(s.target, 'lib', 'tracked.txt');
    const cleanup = (...args) => s.command('cleanup', ['2', ...args]);
    write(file, 'First edit');
    const first = await cleanup();
    assert.equal(first.status, 'confirmation_required');
    assert.ok(first.files.includes('lib'));
    write(file, 'Revised edit');
    const latest = await cleanup('--confirm', first.next.split(' ').at(-1));
    assert.equal(latest.status, 'confirmation_required');
    assert.notEqual(latest.next, first.next);
    s.native(['clone', '-b', 'main', s.bare, 'nested']);
    const nestedFile = join(s.target, 'nested', 'tracked.txt');
    const nested = await cleanup('--confirm', latest.next.split(' ').at(-1));
    assert.equal(nested.status, 'confirmation_required');
    assert.ok(nested.files.includes('nested/'));
    write(nestedFile, 'Keep this edit');
    const edited = await cleanup('--confirm', nested.next.split(' ').at(-1));
    assert.equal(edited.status, 'confirmation_required');
    assert.notEqual(edited.next, nested.next);
    await cleanup('--confirm', edited.next.split(' ').at(-1));
    assert.equal(readFileSync(nestedFile, 'utf8'), 'Keep this edit');
    assert.equal(existsSync(join(s.target + '.gidd', 'tasks', s.taskId(2))), false);
    assert.equal(readFileSync(file, 'utf8'), 'Revised edit');
  } finally { await s.dispose(); }
});

test('cleanup requires fresh confirmation when workspace preparation changes removal to archival', async t => {
  const s = installation(t);
  try {
    const file = s.contractFile('publish', { title: 'Fixture', body: 'Acceptance' }, 'github-issue.commit-push');
    const draft = await s.loadContract(file);
    write(draft.issue_path, '# Fixture\n\nAcceptance\n');
    await s.command('issue.push', [draft.task]);
    const edited = '# Fixture\n\nRevised acceptance\n';
    write(draft.issue_path, edited);
    const cleanup = (...args) => s.command('cleanup', [draft.task, ...args]);
    const removal = await cleanup();
    assert.equal(removal.status, 'confirmation_required');
    assert.match(removal.hint, /removes the local copy|移除本地副本/);
    await s.command('workspace.prepare', [draft.task]);
    const archive = await cleanup('--confirm', removal.next.split(' ').at(-1));
    assert.equal(archive.status, 'confirmation_required');
    assert.match(archive.hint, /archives the local issue\.md|归档本地 issue\.md/);
    assert.notEqual(archive.next, removal.next);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), edited);
    await cleanup('--confirm', archive.next.split(' ').at(-1));
    const root = join(s.target + '.gidd', 'archive');
    assert.equal(readFileSync(join(root, readdirSync(root)[0], 'issue.md'), 'utf8'), edited);
  } finally { await s.dispose(); }
});

test('cleanup confirms only the reviewed Issue copy and still checks delivery', async t => {
  const s = installation(t);
  try {
    const first = await s.command('workspace', ['2']);
    await s.command('issue.compare', ['2', '--sync']);
    s.change(first.workspace.path);
    await s.command('merge', ['2']);
    const file = join(s.target + '.gidd', 'tasks', s.taskId(2), 'issue.md');
    const original = readFileSync(file, 'utf8');
    write(file, original + '\nNext task');
    const cleanup = (...args) => s.command('cleanup', ['2', ...args]);
    const prompt = await cleanup();
    assert.equal(prompt.status, 'confirmation_required');
    assert.equal(prompt.issue_path, file);
    assert.match(prompt.hint, /gidd task.new/);
    assert.match(prompt.hint, /archives the local issue\.md|归档本地 issue\.md/);
    const token = prompt.next.split(' ').at(-1);
    await assert.rejects(cleanup('--confirm', token), /delivery_target_not_pushed/);
    write(file, original);
    await s.command('push', ['2']);
    write(file, original + '\nRevised follow-up');
    const latest = await cleanup('--confirm', token);
    assert.equal(latest.status, 'confirmation_required');
    assert.notEqual(latest.next, prompt.next);
    assert.equal((await s.show(first.workspace.path)).record.issue, 2);
    assert.equal((await cleanup('--confirm', latest.next.split(' ').at(-1))).workspace.state, 'available');
    assert.equal(existsSync(file), false);
    const root = join(s.target + '.gidd', 'archive');
    assert.equal(readFileSync(join(root, readdirSync(root)[0], 'issue.md'), 'utf8'), original + '\nRevised follow-up');
  } finally { await s.dispose(); }
});

test('cleanup protects extra files before releasing a workspace and when retrying a failed archive', async (t) => {
  const s = installation(t);
  try {
    const first = await s.command('workspace', ['2']), path = first.workspace.path;
    s.change(path); await s.command('merge', ['2']); await s.command('push', ['2']);
    const directory = join(s.target + '.gidd', 'tasks', s.taskId(2));
    const state = join(directory, 'state.json');
    const before = readFileSync(state, 'utf8');
    const extra = join(directory, 'assets');
    write(join(extra, 'design.md'), 'keep this design');
    await assert.rejects(s.command('cleanup', ['2']), { message: 'archive_unexpected_file', details: { path: extra } });
    assert.equal(readFileSync(join(extra, 'design.md'), 'utf8'), 'keep this design');
    assert.equal(readFileSync(state, 'utf8'), before);
    assert.equal((await s.show(path)).worktree.state, 'assigned');
    assert.equal(s.native(['branch', '--show-current'], path), first.workspace.branch);
    renameSync(extra, join(s.root, 'saved-assets'));
    const archive = join(s.target + '.gidd', 'archive');
    write(archive, 'block archive directory creation');
    await assert.rejects(s.command('cleanup', ['2']), /EEXIST|ENOTDIR/);
    const list = await issueTaskCommand(s.target, { action: 'list' }, { execute: s.execute, signal: s.signal, cwd: s.target });
    assert.equal(list.tasks.find(item => item.task === s.taskId(2)).next, 'gidd ' + s.taskId(2) + '.cleanup');
    unlinkSync(archive);
    assert.equal((await s.show(path)).worktree.state, 'available');
    await assert.rejects(s.track(worktreeCommand(s.target, { action: 'remove', path }, { execute: s.execute, signal: s.signal })), /task_cleanup_pending/);
    const second = await s.command('workspace', ['8']);
    assert.notEqual(second.id, first.id);
    assert.equal((await s.show(path)).record.issue, 2);
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).workspace, first.id);
    const personal = join(directory, 'state.json.personal.tmp');
    write(personal, 'keep this file');
    await assert.rejects(s.command('cleanup', ['2']), { message: 'archive_unexpected_file', details: { path: personal } });
    assert.equal(readFileSync(personal, 'utf8'), 'keep this file');
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).cleanup_pending, true);
    renameSync(personal, join(s.root, 'saved-file'));
    assert.equal((await s.command('cleanup', ['2'])).workspace.state, 'available');
    assert.equal(existsSync(state), false);
    assert.equal(readFileSync(join(s.root, 'saved-assets/design.md'), 'utf8'), 'keep this design');
    assert.equal((await s.command('status', ['8'])).workspace.path, second.workspace.path);
  } finally { await s.dispose(); }
});
