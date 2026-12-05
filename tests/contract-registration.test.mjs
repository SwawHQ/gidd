import { test } from 'node:test';
import { assert, join, repo, readFileSync, write } from './support/helpers.mjs';
import { installation } from './support/issue-task.mjs';
import { readTask } from '../skills/gidd/scripts.js/shared/task-records.mjs';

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
    const head = s.change(workspace.path);
    await s.invoke('push', ['7']);
    s.control.pr = { number: 42, node_id: 'PR_42', state: 'open', draft: false,
      head: { ref: 'review/task', sha: head, repo: { full_name: 'test/repo' } },
      base: { ref: 'main', repo: { full_name: 'test/repo' } } };
    await s.invoke('merge', ['7']);
    await s.invoke('target-sync', ['7']);
    await s.invoke('close-issue', ['7']);
    await s.invoke('cleanup', ['7']);
    assert.equal(s.native(['branch', '--list', 'review/task'], s.bare), '');
    assert.equal(s.native(['branch', '--list', 'task/example']), '');
    assert.equal(s.control.issues.get(7).state, 'closed');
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
