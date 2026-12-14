import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { parse, stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { existsSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { assert, fixture, join, repo, readFileSync, write, run, ok, nodeExecutable, shell } from './support/helpers.mjs';
import { discardReplacement, pendingReplacements, recoverReplacements } from '../skills/gidd/scripts.js/shared/task-replacements.mjs';
import { installation, taskCli } from './support/issue-task.mjs';
import { fixtureContract } from './support/task-contract.mjs';
import { readTask, readTasks, taskPath } from '../skills/gidd/scripts.js/shared/task-records.mjs';

function writeFixtureTask(storage, issue, { contract, ...state }) {
  const text = stringify(contract);
  write(join(dirname(taskPath(storage, issue)), 'contract.toml'), text);
  state.contract_sha256 = createHash('sha256').update(text).digest('hex');
  write(taskPath(storage, issue), JSON.stringify(state));
}

test('local-issue.merge respects main workspace ownership and reuses released worktrees', async t => {
  const s = installation(t);
  try {
    s.native(['remote', 'remove', 'origin']);
    const cli = taskCli(s.target);
    function create(mode, branch) {
      const task = cli('task.new');
      const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract', mode + '.toml'), 'utf8'));
      contract.target.repository = s.target;
      if (branch) contract.git.work_branch = branch;
      write(task.contract_path, stringify(contract));
      write(task.issue_path, '# Local task\n\nVerify ownership.');
      return task;
    }
    function cleanup(id) {
      const preview = cli(id + '.cleanup');
      assert.equal(preview.status, 'confirmation_required', JSON.stringify(preview));
      assert.equal(cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1)).status, 'success');
    }
    const first = create('local-issue.merge', 'main/feature');
    assert.equal(cli(first.task + '.workspace.prepare').details.code, 'worktree_branch_exists');
    const contract = parse(readFileSync(first.contract_path, 'utf8'));
    contract.git.work_branch = 'feature';
    write(first.contract_path, stringify(contract));
    const prepared = cli(first.task + '.workspace.prepare');
    assert.equal(prepared.status, 'success', JSON.stringify(prepared));
    const path = prepared.workspace.path;
    assert.equal(cli('worktree', path).task, first.task);
    s.native(['switch', '-c', 'elsewhere'], path);
    for (const command of [first.task, first.task + '.steps']) {
      const response = cli(command);
      assert.equal(response.details?.code, 'workspace_branch_changed', JSON.stringify(response));
      assert.equal(response.details.expected_branch, 'feature');
      assert.equal(response.details.actual_branch, 'elsewhere');
    }
    s.native(['switch', 'feature'], path);
    assert.equal(cli(first.task).status, 'success');
    const direct = create('local-issue.commit');
    assert.equal(cli(direct.task + '.workspace.prepare').status, 'success');
    write(join(path, 'uncommitted.txt'), 'keep');
    const queries = [first.task, first.task + '.steps'];
    for (const command of queries) assert.equal(cli(command).status, 'success');
    const moved = join(s.root, 'moved-checkout');
    renameSync(path, moved);
    try {
      for (const command of queries) {
        const response = cli(command);
        assert.equal(response.details?.code, 'worktree_missing', JSON.stringify(response));
        assert.equal(response.details.path, path);
      }
    } finally { renameSync(moved, path); }
    assert.equal(cli(first.task + '.cleanup').details.code, 'worktree_dirty');
    unlinkSync(join(path, 'uncommitted.txt'));
    s.change(path, 'dedicated');
    assert.equal(cli(first.task + '.merge').details.code, 'delivery_context_exists');
    cleanup(direct.task);
    assert.equal(cli(first.task + '.merge').merged, true);
    cleanup(first.task);
    const second = create('local-issue.merge');
    assert.equal(cli(second.task + '.workspace.prepare').workspace.path, path);
    assert.equal(cli('worktree', path).task, second.task);
    cleanup(second.task);
  } finally { await s.dispose(); }
});

test('local-issue.merge cannot change a target owned by an Issue github-issue.commit-push task', async t => {
  const s = installation(t);
  try {
    await s.prepareContract(s.contractFile('owner', { number: 1 }, 'github-issue.commit-push'));
    const cli = taskCli(s.target), task = cli('task.new');
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.merge.toml'), 'utf8'));
    contract.target.repository = s.target;
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Local merge\n\nProtect the occupied target.');
    const prepared = cli(task.task + '.workspace.prepare');
    assert.equal(prepared.status, 'success', JSON.stringify(prepared));
    s.change(prepared.workspace.path, 'dedicated');
    const before = s.native(['rev-parse', 'HEAD']);
    const result = cli(task.task + '.merge');
    assert.equal(result.details?.code, 'delivery_context_exists', JSON.stringify(result));
    assert.equal(s.native(['rev-parse', 'HEAD']), before);
  } finally { await s.dispose(); }
});

for (const method of ['merge', 'squash']) test('local-issue.merge without remotes: ' + method, async t => {
  const s = installation(t);
  try {
    s.native(['remote', 'remove', 'origin']);
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    delete bindings.tools.gh;
    write(s.binding, JSON.stringify(bindings));
    const cli = taskCli(s.target), task = cli('task.new'), id = task.task;
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.merge.toml'), 'utf8'));
    contract.target.repository = s.target;
    if (method === 'squash') Object.assign(contract.git, { merge_method: method, work_branch: 'topic/local' });
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Local merge\n\nDeliver local work.');
    const steps = cli(id + '.steps');
    assert.equal(steps.steps?.at(-2).command, 'gidd ' + id + '.merge', JSON.stringify(steps));
    const prepared = cli(id + '.workspace.prepare');
    assert.equal(prepared.status, 'success', JSON.stringify(prepared));
    const { path, branch } = prepared.workspace;
    assert.equal(branch, contract.git.work_branch ?? 'gidd-task-' + id);
    assert.equal(cli('task').tasks[0].delivery_mode, 'local-issue.merge');
    assert.equal(cli(id + '.steps').workspace.path, path);
    assert.equal(cli(id + '.push').details.code, 'delivery_not_applicable');
    s.change(path, 'feature');
    assert.equal(cli(id + '.workspace.prepare').workspace.path, path);
    assert.equal(cli(id + '.cleanup').details.code, 'worktree_not_delivered');
    write(join(s.target, 'pending.txt'), 'keep');
    assert.equal(cli(id + '.merge').details.code, 'delivery_target_dirty');
    unlinkSync(join(s.target, 'pending.txt'));
    const merged = cli(id + '.merge', '--message', 'Deliver feature');
    assert.equal(merged.merged, true, JSON.stringify(merged));
    assert.equal(cli(id + '.merge').already_merged, true);
    assert.equal(readFileSync(join(s.target, 'tracked.txt'), 'utf8').trim(), 'feature');
    const preview = cli(id + '.cleanup');
    assert.equal(preview.status, 'confirmation_required', JSON.stringify(preview));
    if (method === 'merge') {
      s.change(path, 'later');
      assert.equal(cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1)).details.code, 'worktree_not_delivered');
      assert.equal(cli(id + '.merge').merged, true);
    }
    const next = cli(id + '.cleanup').next;
    const result = cli(id + '.cleanup', '--confirm', next.split(' ').at(-1));
    assert.equal(result.status, 'success', JSON.stringify(result));
    assert.equal(s.native(['branch', '--list', branch]), '');
    assert.equal(cli('worktree', path).workspace.state, 'available');
    assert.equal(cli('task.new.helper').recent[0].source, 'archive');
  } finally { await s.dispose(); }
});

for (const method of ['merge', 'squash']) test('local-issue.merge-push delivers the target: ' + method, async t => {
  const s = installation(t);
  try {
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    delete bindings.tools.gh;
    write(s.binding, JSON.stringify(bindings));
    s.native(['remote', 'remove', 'origin']);
    const cli = taskCli(s.target), task = cli('task.new'), id = task.task;
    const mode = 'local-issue.merge-push';
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract', mode + '.toml'), 'utf8'));
    contract.target.repository = s.target;
    if (method === 'squash') Object.assign(contract.git, { merge_method: method, push_branch: 'review/local', credential_provider: 'native' });
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Local requirements\n\nPublish the merged target.');
    const steps = cli(id + '.steps').steps;
    assert.deepEqual(steps.slice(-3).map(step => step.command), ['merge', 'push', 'cleanup'].map(action => 'gidd ' + id + '.' + action));
    assert.equal(cli(id + '.workspace.prepare').details.code, 'remote_name_unavailable');
    s.native(['remote', 'add', 'origin', s.bare]);
    const prepared = cli(id + '.workspace.prepare');
    assert.equal(prepared.status, 'success', JSON.stringify(prepared));
    const { path, branch } = prepared.workspace;
    assert.equal(prepared.workspace.delivery_mode, mode);
    assert.equal(cli('task').tasks[0].delivery_mode, mode);
    assert.equal(cli(id + '.issue.push').details.code, 'delivery_not_applicable');
    if (method === 'squash') {
      const other = cli('task.new');
      const conflicting = { ...contract, git: { push_branch: 'review' } };
      write(other.contract_path, stringify(conflicting));
      write(other.issue_path, '# Another task\n\nCheck branch ownership.');
      const collision = cli(other.task + '.workspace.prepare');
      assert.equal(collision.details?.code, 'delivery_push_branch_in_use', JSON.stringify(collision));
      assert.equal(collision.details.owner_task, id);
    }
    const source = s.change(path, 'feature');
    assert.equal(cli(id + '.push').details.code, 'worktree_not_delivered');
    write(join(s.target, 'independent.txt'), 'another change');
    s.native(['add', 'independent.txt']);
    s.native(['commit', '-m', 'non-fast-forward target']);
    const merged = cli(id + '.merge');
    assert.equal(merged.merged, true, JSON.stringify(merged));
    const head = s.native(['rev-parse', 'main']);
    assert.notEqual(head, source);
    assert.equal(cli(id + '.cleanup').details.code, 'delivery_remote_not_delivered');
    const result = cli(id + '.push');
    assert.equal(result.pushed_commit, head, JSON.stringify(result));
    const destination = contract.git.push_branch ?? 'main';
    assert.equal(result.pushed_branch, destination);
    assert.equal(s.native(['rev-parse', destination], s.bare), head);
    assert.equal(s.native(['branch', '--list', branch], s.bare), '');
    if (method === 'merge') {
      s.change(path, 'additional work');
      assert.equal(cli(id + '.cleanup').details.code, 'worktree_not_delivered');
      assert.equal(cli(id + '.merge').merged, true);
      assert.equal(cli(id + '.cleanup').details.code, 'delivery_remote_not_delivered');
      assert.equal(cli(id + '.push').pushed_commit, s.native(['rev-parse', 'main']));
    }
    s.change(s.target, 'later local change');
    assert.equal(cli(id + '.merge').already_merged, true);
    const preview = cli(id + '.cleanup');
    assert.equal(preview.status, 'confirmation_required', JSON.stringify(preview));
    const done = cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1));
    assert.equal(done.status, 'success', JSON.stringify(done));
    assert.equal(cli('worktree', path).workspace.state, 'available');
    assert.equal(s.native(['branch', '--list', branch]), '');
    assert.notEqual(s.native(['rev-parse', destination], s.bare), s.native(['rev-parse', 'main']));
  } finally { await s.dispose(); }
});

test('local-issue.commit-push rejects a second URL rewrite before registration, push and cleanup', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), task = cli('task.new'), id = task.task;
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit-push.toml'), 'utf8'));
    contract.target.repository = s.target;
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Test delivery\n\nVerify the actual push destination.');
    const first = s.bare.replaceAll('\\', '/');
    const second = join(s.root, 'second.git').replaceAll('\\', '/');
    s.native(['init', '--bare', second]);
    const head = s.change(s.target, 'only delivered to the second repository');
    s.native(['push', second, 'HEAD:refs/heads/main']);
    s.native(['remote', 'set-url', 'origin', 'alias:repo']);
    s.native(['config', 'url.' + first + '.insteadOf', 'alias:repo']);
    const key = 'url.' + second + '.insteadOf';
    s.native(['config', key, first]);
    assert.equal(s.native(['remote', 'get-url', '--push', 'origin']), first);
    assert.equal(s.native(['ls-remote', '--get-url', '--', first]), second);
    assert.equal(cli(id + '.workspace.prepare').details?.code, 'delivery_remote_changed');
    assert.equal(cli('task').tasks[0].state, 'local');
    s.native(['config', '--unset', key]);
    assert.equal(cli(id + '.workspace.prepare').status, 'success');
    s.native(['config', key, first]);
    for (const action of ['cleanup', 'push']) {
      assert.equal(cli(id + '.' + action).details?.code, 'delivery_remote_changed');
    }
    assert.equal(s.native(['rev-parse', 'main'], s.bare), s.initial);
    assert.equal(s.native(['rev-parse', 'main'], second), head);
    s.native(['config', '--unset', key]);
    assert.equal(cli(id + '.cleanup').details?.code, 'delivery_remote_not_delivered');
    assert.equal(cli(id + '.push').pushed_commit, head);
    assert.equal(s.native(['rev-parse', 'main'], s.bare), head);
    assert.equal(cli(id + '.cleanup').status, 'confirmation_required');
  } finally { await s.dispose(); }
});

for (const mode of ['local-issue.commit-push', 'local-issue.merge-push'])
test(mode + ' validates the receiving branch before registration and confirms endpoint changes', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), task = cli('task.new'), id = task.task;
    const prepare = (...args) => cli(id + '.workspace.prepare', ...args);
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract', mode + '.toml'), 'utf8'));
    contract.target.repository = s.target;
    write(task.issue_path, '# Publish locally\n\nCheck remote registration.');
    write(task.contract_path, stringify(contract));
    const setPush = path => s.native(['remote', 'set-url', '--push', 'origin', path]);
    const missing = join(s.root, 'missing.git');
    setPush(missing);
    assert.equal(prepare().details.code, 'delivery_git_failed');
    assert.equal(cli('task').tasks[0].state, 'local');
    setPush(s.bare);
    s.native(['push', s.bare, 'HEAD:refs/heads/review/item']);
    for (const name of ['main/feature', 'review']) {
      contract.git.push_branch = name;
      write(task.contract_path, stringify(contract));
      assert.equal(prepare().details.code, 'delivery_remote_branch_exists');
      assert.equal(cli('task').tasks[0].state, 'local');
    }
    delete contract.git.push_branch;
    write(task.contract_path, stringify(contract));
    assert.equal(prepare().status, 'success');
    const original = readFileSync(join(task.directory, 'state.json'), 'utf8');
    setPush(missing);
    const preview = prepare();
    assert.equal(preview.status, 'confirmation_required', JSON.stringify(preview));
    const token = preview.next.split(' ').at(-1);
    assert.equal(prepare('--confirm', token).details.code, 'delivery_git_failed');
    const replacement = join(s.root, 'new remote.git');
    s.native(['init', '--bare', replacement]);
    setPush(replacement);
    const diagnosis = () => cli('doctor', '--offline').checks.find(item => item.id === 'folder.gidd.remote');
    const changed = diagnosis();
    assert.equal(changed.status, 'invalid');
    assert.deepEqual(changed.details.issues, [{ task: id, code: 'delivery_remote_changed' }]);
    assert.ok(!JSON.stringify(changed).includes('new remote.git'));
    const updated = prepare('--confirm', token);
    assert.equal(updated.status, 'confirmation_required');
    assert.notEqual(updated.next, preview.next);
    assert.equal(cli(id + '.push').details.code, 'delivery_remote_changed');
    assert.equal(cli(id + '.cleanup').details.code, 'delivery_remote_changed');
    assert.equal(readFileSync(join(task.directory, 'state.json'), 'utf8'), original);
    assert.equal(prepare('--confirm', updated.next.split(' ').at(-1)).status, 'success');
    assert.equal(diagnosis().status, 'ready');
    assert.equal(s.native(['ls-remote', '--heads', replacement]), '');
    assert.equal(cli(id + '.push').pushed_commit, s.initial);
    assert.equal(s.native(['rev-parse', 'main'], replacement), s.initial);
    const cleanup = cli(id + '.cleanup');
    assert.equal(cli(id + '.cleanup', '--confirm', cleanup.next.split(' ').at(-1)).status, 'success');
  } finally { await s.dispose(); }
});

test('local-issue.commit-push checks the push endpoint and requires every new commit before cleanup', async t => {
  const s = installation(t);
  try {
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    delete bindings.tools.gh;
    write(s.binding, JSON.stringify(bindings));
    s.native(['remote', 'remove', 'origin']);
    const cli = taskCli(s.target), task = cli('task.new'), id = task.task;
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit-push.toml'), 'utf8'));
    contract.target.repository = s.target;
    contract.git.push_branch = 'review/local';
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Local requirements\n\nPublish the change.');
    const steps = cli(id + '.steps').steps;
    assert.equal(steps.at(-2).command, 'gidd ' + id + '.push');
    assert.equal(cli(id + '.workspace.prepare').details.code, 'remote_name_unavailable');
    s.native(['remote', 'add', 'origin', s.bare]);
    const prepared = cli(id + '.workspace.prepare');
    assert.equal(prepared.code, 0, JSON.stringify(prepared));
    assert.equal(cli('task').tasks[0].delivery_mode, 'local-issue.commit-push');
    s.native(['remote', 'remove', 'origin']);
    const checks = cli('doctor', '--offline', '--lang', 'zh').checks;
    assert.match(checks.find(item => item.id === 'folder.git.remote').hint, /未配置 Git 远端/);
    const binding = checks.find(item => item.id === 'folder.gidd.remote');
    assert.equal(binding.severity, 'error');
    assert.deepEqual(binding.details.issues, [{ task: id, code: 'remote_name_unavailable' }]);
    s.native(['remote', 'add', 'origin', s.bare]);
    assert.equal(cli(id + '.issue.push').details.code, 'delivery_not_applicable');
    assert.equal(cli(id + '.cleanup').details.code, 'delivery_remote_not_delivered');
    const first = s.change(s.target, 'publish first');
    const pushed = cli(id + '.push');
    assert.equal(pushed.pushed_commit, first, JSON.stringify(pushed));
    assert.equal(s.native(['rev-parse', 'review/local'], s.bare), first);
    const second = s.change(s.target, 'publish second');
    const blocked = cli(id + '.cleanup');
    assert.equal(blocked.details?.code, 'delivery_remote_not_delivered', JSON.stringify(blocked));
    s.native(['remote', 'set-url', '--push', 'origin', s.target]);
    assert.equal(cli(id + '.push').details.code, 'delivery_remote_changed');
    s.native(['remote', 'set-url', '--push', 'origin', s.bare]);
    assert.equal(cli(id + '.push').pushed_commit, second);
    const ahead = s.change(s.target, 'another contributor');
    s.native(['push', 'origin', ahead + ':refs/heads/review/local']);
    s.native(['branch', 'other-contributor', ahead]);
    s.native(['switch', '--detach', second]);
    s.native(['branch', '-f', 'main', second]);
    s.native(['switch', 'main']);
    const preview = cli(id + '.cleanup');
    assert.equal(preview.status, 'confirmation_required', JSON.stringify(preview));
    assert.equal(cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1)).status, 'success');
    assert.equal(cli('task.new.helper').recent[0].source, 'archive');
  } finally { await s.dispose(); }
});

test('local-issue.commit completes in a repository without remotes', async t => {
  const s = installation(t);
  try {
    s.native(['remote', 'remove', 'origin']);
    const bindings = JSON.parse(readFileSync(s.binding, 'utf8'));
    delete bindings.tools.gh;
    write(s.binding, JSON.stringify(bindings));
    assert.equal(s.native(['remote']), '');
    const cli = taskCli(s.target), task = cli('task.new'), id = task.task;
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit.toml'), 'utf8'));
    contract.target.repository = s.target;
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Local delivery\n\nCommit the acceptance change.');
    const steps = cli(id + '.steps').steps;
    assert.ok(steps.every(step => step.authorization === 'ask'));
    assert.equal(steps.at(-1).command, 'gidd ' + id + '.cleanup');
    const prepare = cli(id + '.workspace.prepare');
    assert.equal(prepare.code, 0, JSON.stringify(prepare));
    assert.equal(cli('task').tasks[0].delivery_mode, 'local-issue.commit');
    const other = cli('task.new');
    write(other.contract_path, readFileSync(s.contractFile('remote-task', { number: 1 })));
    assert.equal(cli(other.task + '.workspace.prepare').details.code, 'delivery_context_exists');
    write(join(s.target, 'tracked.txt'), 'local acceptance');
    assert.equal(readFileSync(join(s.target, 'tracked.txt'), 'utf8'), 'local acceptance');
    s.native(['add', 'tracked.txt']);
    s.native(['commit', '-m', 'local acceptance']);
    const head = s.native(['rev-parse', 'HEAD']);
    write(join(s.target, 'remaining.txt'), 'keep');
    const preview = cli(id + '.cleanup');
    assert.equal(preview.status, 'confirmation_required');
    write(join(s.target, 'remaining.txt'), 'updated');
    const changed = cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1));
    assert.notEqual(changed.next, preview.next);
    assert.equal(cli(id + '.cleanup', '--confirm', changed.next.split(' ').at(-1)).status, 'success');
    assert.equal(s.native(['rev-parse', 'HEAD']), head);
    assert.equal(readFileSync(join(s.target, 'remaining.txt'), 'utf8'), 'updated');
    assert.equal(existsSync(task.directory), false);
  } finally { await s.dispose(); }
});

test('local checkout protects its contract and permits preparation without a fast-forward', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), task = cli('task.new'), id = task.task;
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit.toml'), 'utf8'));
    contract.target.repository = s.target;
    const original = stringify(contract);
    write(task.contract_path, original);
    write(task.issue_path, '# Local delivery\n\nVerify local ownership.');
    const marker = join(s.target, '.git', 'MERGE_HEAD');
    write(marker, s.initial + '\n');
    assert.equal(cli(id + '.workspace.prepare').details.code, 'worktree_operation_in_progress');
    unlinkSync(marker);
    assert.equal(cli(id + '.workspace.prepare').code, 0);
    for (const text of ['', '[broken']) {
      write(task.contract_path, text);
      for (const command of [id, id + '.steps', id + '.workspace.prepare']) {
        const error = cli(command).details;
        assert.equal(error.problem, 'contract_hash_mismatch');
        assert.match(error.hint, /registered_contract_text/);
      }
      assert.equal(cli('task').tasks.find(row => row.task === id).state, 'invalid_contract');
    }
    write(task.contract_path, original);
    s.native(['switch', '-c', 'elsewhere']);
    for (const command of [id, id + '.steps']) {
      const error = cli(command).details;
      assert.equal(error.code, 'delivery_target_branch_mismatch');
      assert.equal(error.actual_branch, 'elsewhere');
    }
    s.native(['switch', 'main']);
    assert.equal(cli(id).code, 0);
    write(task.contract_path, original + '\n# edited');
    const failure = cli(id + '.cleanup');
    assert.equal(failure.details.problem, 'contract_hash_mismatch');
    assert.match(failure.details.hint, /registered_contract_text/);
    write(task.contract_path, JSON.parse(readFileSync(join(task.directory, 'state.json'))).registered_contract_text);
    assert.equal(readFileSync(task.contract_path, 'utf8'), original);
    assert.equal((await s.invoke('workspace', [2])).status, 'success');
    const ahead = s.advanceRemote();
    await assert.rejects(s.invoke('workspace', [8]), /delivery_context_exists/);
    assert.equal(s.native(['rev-parse', 'HEAD']), s.initial);
    const preview = cli(id + '.cleanup');
    assert.equal(cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1)).code, 0);
    assert.equal((await s.invoke('workspace', [8])).status, 'success');
    assert.equal(s.native(['rev-parse', 'HEAD']), ahead);
  } finally { await s.dispose(); }
});

for (const action of ['merge', 'target-sync']) test(action + ' respects local ownership only for target updates', async t => {
  const s = installation(t);
  try {
    const sync = action === 'target-sync';
    const { workspace } = sync ? await s.delivery() : { workspace: await s.invoke('workspace', [2]) };
    const path = workspace.workspace.path;
    if (!sync) s.change(path);
    const deliver = () => s.invoke(action, [sync ? '7' : '2'], path);
    const cli = taskCli(s.target);
    const acquire = () => {
      const task = cli('task.new');
      const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit.toml'), 'utf8'));
      contract.target.repository = s.target;
      write(task.contract_path, stringify(contract));
      write(task.issue_path, '# Local task\n\nKeep the main checkout stable.');
      assert.equal(cli(task.task + '.workspace.prepare').code, 0);
      return task.task;
    };
    const id = acquire();
    await assert.rejects(deliver(), /delivery_context_exists/);
    assert.equal(s.native(['rev-parse', 'HEAD']), s.initial);
    const preview = cli(id + '.cleanup');
    assert.equal(cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1)).status, 'success');
    assert.equal((await deliver()).status, 'success');
    const head = s.native(['rev-parse', 'HEAD']);
    assert.notEqual(head, s.initial);
    acquire();
    const repeated = await deliver();
    assert.equal(sync ? repeated.updated : repeated.already_merged, !sync);
    assert.equal(s.native(['rev-parse', 'HEAD']), head);
  } finally { await s.dispose(); }
});

test('local workspace cleanup archives reference preferences and notes', async t => {
  const s = installation(t);
  try {
    s.native(['remote', 'remove', 'origin']);
    const cli = taskCli(s.target);
    const archive = join(s.target + '.gidd', 'archive');
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit.toml'), 'utf8'));
    contract.target.repository = s.target;
    const text = stringify(contract);
    for (const reference of ['include', 'exclude']) {
      const task = cli('task.new'), id = task.task;
      write(task.contract_path, text);
      write(task.issue_path, '# Local task\n\nVerify the archive.');
      assert.equal(cli(id + '.workspace.prepare').code, 0);
      assert.equal(cli(id + '.ref', reference).code, 0);
      assert.equal(cli(id + '.note', reference).code, 0);
      const notes = readFileSync(join(task.directory, 'notes.json'), 'utf8');
      const preview = cli(id + '.cleanup');
      assert.equal(preview.status, 'confirmation_required');
      assert.equal(cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1)).status, 'success');
      assert.equal(existsSync(task.directory), false);
      const entries = fs.readdirSync(archive).filter(name => name.startsWith(id + '-'));
      assert.equal(entries.length, 1);
      const archived = join(archive, entries[0]);
      assert.deepEqual(fs.readdirSync(archived).sort(), ['contract.toml', 'notes.json', 'state.json']);
      assert.equal(readFileSync(join(archived, 'contract.toml'), 'utf8'), text);
      assert.equal(readFileSync(join(archived, 'notes.json'), 'utf8'), notes);
      assert.deepEqual(JSON.parse(readFileSync(join(archived, 'state.json'))), {
        reference, contract_sha256: createHash('sha256').update(text).digest('hex'),
      });
      const matches = cli('task.new.helper').recent.filter(row => row.task === id);
      assert.deepEqual(matches, reference === 'include' ? [{ task: id, source: 'archive', path: join(archived, 'contract.toml') }] : []);
    }
  } finally { await s.dispose(); }
});

test('cleanup removes only reviewed local task files', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), blank = cli('task.new');
    assert.equal(cli(blank.task + '.cleanup').status, 'success');
    assert.equal(existsSync(blank.directory), false);
    const draft = cli('task.new'), cleanup = (...args) => cli(draft.task + '.cleanup', ...args);
    const head = s.change(s.target, 'local development');
    write(draft.issue_path, '# Edited');
    const preview = cleanup();
    assert.equal(preview.status, 'confirmation_required');
    cli(draft.task + '.note', 'Follow up');
    const changed = cleanup('--confirm', preview.next.split(' ').at(-1));
    assert.equal(changed.status, 'confirmation_required');
    assert.notEqual(changed.next, preview.next);
    write(draft.contract_path, 'incomplete');
    const current = cleanup('--confirm', changed.next.split(' ').at(-1));
    assert.equal(current.status, 'confirmation_required');
    const extra = join(draft.directory, 'work.txt');
    write(extra, 'preserve');
    assert.equal(cleanup('--confirm', current.next.split(' ').at(-1)).details.code, 'local_task_unexpected_file');
    assert.equal(readFileSync(extra, 'utf8'), 'preserve');
    unlinkSync(extra);
    assert.equal(cleanup('--confirm', current.next.split(' ').at(-1)).status, 'success');
    assert.equal(existsSync(draft.directory), false);
    assert.equal(s.native(['rev-parse', 'HEAD']), head);
    assert.deepEqual(cli('task').tasks, []);
  } finally { await s.dispose(); }
});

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
    const initial = cleanup();
    assert.equal(initial.status, 'confirmation_required');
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
    await s.invoke('workspace', ['1', 'github-issue.commit-push']);
    const child = s.contractFile('direct-child', { number: 2 }, 'github-issue.merge-push');
    write(child, readFileSync(child, 'utf8').replace('[git]', '[git]\npush_branch = "main/child"'));
    await assert.rejects(s.prepareContract(child), { message: 'delivery_push_branch_in_use' });
    await s.invoke('workspace', ['2', 'github-issue.merge-push']);
    await s.invoke('workspace', ['7', 'github-issue.pr-merge']);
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
    assert.deepEqual(cli('task').tasks, []);
    assert.equal(cli('task', 'extra').code, 2);
    assert.equal(cli('7.steps').code, 2);
    const helper = cli('task.new.helper');
    assert.deepEqual(helper.recent, []);
    assert.equal(helper.contract_template_directory, join(repo, 'skills/gidd/references/contract'));
    assert.equal(helper.templates, undefined);
    const template = join(helper.contract_template_directory, 'github-issue.publish.commit-push.toml');
    const original = readFileSync(template, 'utf8');
    const custom = original.replace(/(action = "commit",\s+authorization = "ask")/, '$1, before = "Review the staged diff"');
    const file = join(s.root, 'task.toml');
    const source = custom
      .replace('D:/path/to/repository', s.target.replaceAll('\\', '/'))
      .replace('# issue.number = 123', 'issue.number = 1');
    write(file, source);
    await s.prepareContract(file);
    assert.deepEqual(cli('task').tasks, [{ task: '001', issue: 1, delivery_mode: 'github-issue.commit-push', target_branch: 'main' }]);
    assert.equal(cli('001.steps').steps_prompt, cli('001').contract.steps_prompt);
    assert.match(cli('001.steps').steps_prompt, /ask/);
    const steps = cli('001.steps').steps;
    assert.equal(steps.find(step => step.action === 'commit').description, '提交');
    assert.equal(steps.find(step => step.action === 'commit').before, 'Review the staged diff');
    assert.deepEqual(steps.map(({ command, ...step }) => step), cli('001').contract.steps);
    assert.deepEqual(steps.map(step => step.command), [undefined, undefined, 'gidd 001.issue.push', 'gidd 001.workspace.prepare', undefined, undefined, undefined, undefined,
      'gidd 001.push', 'gidd 001.close-issue', 'gidd 001.cleanup']);
    assert.equal(cli('001.commands').code, 2);
    assert.equal(JSON.parse(readFileSync(join(s.target + '.gidd', 'tasks/001/state.json'), 'utf8')).contract, undefined);
    const active = cli('task.new.helper').recent[0];
    assert.equal(active.source, 'active');
    assert.equal(readFileSync(active.path, 'utf8'), source);
    write(active.path, source + '\n# changed after registration');
    assert.equal(cli('001.steps').code, 2);
    write(active.path, source);
    await s.invoke('cleanup', ['1']);
    assert.deepEqual(cli('task').tasks, []);
    const [archive] = cli('task.new.helper').recent;
    assert.equal(archive.source, 'archive');
    assert.equal(archive.mode, undefined);
    assert.deepEqual(Object.keys(archive).sort(), ['path', 'source', 'task']);
    const snapshot = readFileSync(archive.path, 'utf8');
    assert.equal(snapshot, source);
    assert.ok(archive.path.endsWith('contract.toml'));
    const expired = join(dirname(dirname(archive.path)), '002-' + (Date.now() - 101 * 86400000) +
      '-01234567-89ab-4def-8012-3456789abcde', 'contract.toml');
    write(expired, snapshot);
    assert.deepEqual(cli('task.new.helper').recent.map(row => row.path), [archive.path]);
    const archivedState = readFileSync(join(dirname(archive.path), 'state.json'));
    // Simulate a crash before the full registration state was compacted.
    const largeContract = snapshot + '\n#' + '"'.repeat(600000);
    write(expired, largeContract);
    const fullState = JSON.stringify({ ...JSON.parse(archivedState), registered_contract_text: largeContract,
      contract_sha256: createHash('sha256').update(largeContract).digest('hex') });
    assert.ok(Buffer.byteLength(fullState) > 1024 * 1024);
    write(join(dirname(expired), 'state.json'), fullState);
    const two = cli('task.new.helper');
    assert.equal(two.recent.length, 2);
    assert.equal(two.contract_template_directory, helper.contract_template_directory);
    for (const age of [102, 103]) {
      const directory = join(dirname(dirname(archive.path)), age + '-' + (Date.now() - age * 86400000) +
        '-01234567-89ab-4def-8012-3456789abcde');
      write(join(directory, 'contract.toml'), snapshot);
      write(join(directory, 'state.json'), archivedState);
    }
    const three = cli('task.new.helper');
    assert.deepEqual(three.recent.map(item => item.task), ['001', '002', '102']);
    const edited = snapshot.replace(/(authorization\s*=\s*)"ask"/, '$1"auto"');
    assert.notEqual(edited, snapshot);
    write(archive.path, edited);
    assert.deepEqual(cli('task.new.helper').recent.map(row => row.task), ['002', '102', '103']);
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
    assert.deepEqual(cli('task.new.helper').recent.map(row => row.path), [archive.path]);
    assert.equal(readFileSync(damaged, 'utf8'), 'steps = [');
    assert.equal(existsSync(dirname(expired)), false);
    assert.ok(existsSync(archive.path));
    assert.equal(draft.task, '002');
    assert.match(draft.hint, /002\.ref exclude/);
    assert.doesNotMatch(cli('002.steps').hint, /\.ref/);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), readFileSync(join(helper.contract_template_directory, 'issue.md'), 'utf8'));
    assert.equal(cli('002.workspace.prepare', 'extra').code, 2);
    write(brokenState, JSON.stringify({ contract_sha256: createHash('sha256').update(snapshot).digest('hex') }));
    assert.equal(cli('task.new').task, '003');
    assert.equal(existsSync(dirname(brokenContract)), false);
    assert.equal(existsSync(dirname(retryContract)), false);
    assert.equal(cli('task').tasks.at(-1).task, '003');
    assert.equal(readFileSync(draft.contract_path, 'utf8'), '');
    assert.equal(cli('lang.set', 'zh').code, 0);
    assert.match(cli('task.new.helper').hint, /recent.*本地.*github-issue\.publish.*github-issue\.pull.*必填 github\.issue\.number/);
    const blank = cli('002.steps');
    assert.equal(blank.phase, 'configure_contract');
    assert.equal(blank.issue_format.valid, true);
    assert.equal(blank.issue_format.template, true);
    assert.match(blank.hint, /ask 或 auto.*保存后运行 gidd 002\.steps/);
    assert.equal(blank.next, 'gidd task.new.helper');
    assert.equal(blank.helper, undefined);
    write(draft.contract_path, 'invalid toml');
    const broken = cli('002.steps');
    assert.equal(broken.helper, 'gidd task.new.helper');
    assert.equal(broken.next, undefined);
    assert.match(broken.hint, /TOML 语法.*gidd 002\.steps/);
    write(draft.contract_path, custom.replace('authorization = "ask"', 'authorization = "invalid"'));
    const invalid = cli('002.steps');
    assert.match(invalid.field, /authorization$/);
    assert.match(invalid.hint, /询问用户/);
    write(draft.contract_path, custom.replace(/steps = \[\r?\n[\s\S]*?\r?\n\]/, 'steps = []'));
    assert.equal(cli('002.steps').field, 'steps');
    write(draft.contract_path, custom.replace('D:/path/to/repository', s.target.replaceAll('\\','/')));
    assert.ok(cli('task.new.helper').recent.some(item => item.task === '002'));
    const initial = cli('002.steps');
    assert.match(initial.hint, /初始模板.*issue_write.*ask.*询问用户/);
    assert.doesNotMatch(initial.hint, /\.note/);
    assert.match(initial.notes.hint, /gidd 002\.note/);
    assert.equal(initial.helper, undefined);
    assert.equal(initial.next, undefined);
    write(draft.issue_path, '# Missing body');
    const badIssue = cli('002.steps');
    assert.equal(badIssue.issue_format.code, 'draft_issue_invalid');
    assert.match(badIssue.hint, /issue_write.*一级标题.*正文/);
    assert.equal(cli('002.issue.push').details.code, 'draft_issue_invalid');
    write(draft.issue_path, '# Changed title\n\nAcceptance criteria');
    const filled = cli('002.steps');
    assert.deepEqual(filled.issue_format, { path: draft.issue_path, valid: true, template: false, title: 'Changed title' });
    assert.match(filled.hint, /issue_confirm/);
    assert.equal(filled.next, undefined);
    assert.equal(cli('002').contract.github.issue, undefined);
    assert.ok(cli('002.steps').steps.some(step => step.command === 'gidd 002.workspace.prepare'));
    write(draft.issue_path, '# Changed title\n\nUpdated criteria');
    assert.ok(cli('002.steps').steps.every(step => !Object.hasOwn(step, 'status')));
    assert.equal(cli('002.note', 'Special case').notes[0].text, 'Special case');
    assert.ok(cli('task.new.helper').recent.some(item => item.task === '002'));
    assert.equal(cli('002.ref', 'exclude').code, 0);
    assert.ok(!cli('task.new.helper').recent.some(item => item.task === '002'));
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
    assert.ok(!cli('task.new.helper').recent.some(item => item.task === '002'));
    const next = cli('task.new');
    write(next.contract_path, custom.replace('D:/path/to/repository', s.target.replaceAll('\\','/')));
    write(next.issue_path, '# From Markdown\n\n    code block  \n');
    s.control.nextIssue = 1001;
    assert.equal(cli(next.task + '.workspace.prepare').details.code, 'issue_binding_required');
    const created = await s.invoke('issue.push', [next.task]);
    assert.equal(s.control.issues.get(1001).body, '    code block  \n');
    assert.equal((await s.invoke('issue.check', [next.task])).issue_sync.status, 'equal');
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

async function issuePullDraft(s, mode = 'github-issue.commit-push', authorization = 'auto') {
  const contract = fixtureContract(s.target, mode, { number: 1 }, 'pull');
  Object.assign(contract.steps[0], { authorization, before: 'Check the Issue number' });
  const file = join(s.root, 'pull.toml');
  write(file, stringify(contract));
  const draft = await s.loadContract(file);
  return { ...draft, steps: contract.steps };
}

function switchToPull(draft) {
  const { target, github } = parse(readFileSync(draft.contract_path, 'utf8'));
  const contract = fixtureContract(target.repository, 'github-issue.commit-push', github.issue, 'pull');
  write(draft.contract_path, stringify(contract));
}

test('a pulled Issue binds the number and repository before registration or authentication', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s);
    const cli = taskCli(s.target);
    const diagnose = () => cli(draft.task + '.doctor', '--offline');
    assert.equal((await s.invoke('issue.pull', [draft.task])).issue_sync.status, 'pulled');
    const state = join(draft.directory, 'state.json'), before = readFileSync(state);
    const original = readFileSync(draft.contract_path, 'utf8');
    const changed = parse(original);
    changed.github.issue.number = 2;
    for (const field of ['number', 'repository']) {
      write(draft.contract_path, field === 'number' ? stringify(changed) : original);
      if (field === 'repository') s.native(['remote', 'set-url', 'origin', 'https://github.com/test/other.git']);
      s.control.calls.length = 0;
      const report = diagnose();
      assert.equal(report.status, 'needs_attention', field);
      assert.equal(report.checks[0].details.code, 'issue_binding_mismatch');
      for (const action of ['gh.auth', 'issue.check', 'issue.pull', 'workspace.prepare'])
        await assert.rejects(s.invoke(action, [draft.task]), /issue_binding_mismatch/, action);
      assert.ok(!s.control.calls.some(args => ['auth', 'api'].includes(args[0])), field);
      assert.deepEqual(readFileSync(state), before);
    }
    s.native(['remote', 'set-url', 'origin', 'git@github.com:Test/Repo.git']);
    assert.equal(diagnose().status, 'local_ready');
    assert.equal((await s.invoke('gh.auth', [draft.task])).status, 'success');
    assert.deepEqual(readFileSync(state), before);
  } finally { await s.dispose(); }
});

test('issue_pull template guides the user to fill in the Issue number before the first pull', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target);
    const draft = cli('task.new');
    const template = join(cli('task.new.helper').contract_template_directory, 'github-issue.pull.pr-merge.toml');
    const source = readFileSync(template, 'utf8').replace('D:/path/to/repository', s.target.replaceAll('\\', '/'));
    write(draft.contract_path, source);
    const unbound = cli(draft.task + '.steps');
    assert.equal(unbound.phase, 'configure_contract');
    assert.equal(unbound.field, 'contract.github.issue.number');
    assert.match(unbound.hint, /github\.issue\.number/);
    assert.equal(unbound.next, undefined);
    assert.doesNotMatch(unbound.hint, /\.issue\.pull/);
    write(draft.contract_path, source.replace('# issue.number = 123', 'issue.number = 7'));
    const bound = cli(draft.task + '.steps');
    assert.deepEqual(bound.issue_sync, { status: 'unverified', number: 7 });
    assert.equal(bound.steps[0].command, 'gidd ' + draft.task + '.issue.pull');
    assert.equal(bound.steps[0].authorization, 'ask');
    assert.match(bound.hint, /issue_pull.*ask.*gidd 001\.issue\.pull/);
    assert.equal(bound.next, undefined);
    assert.equal(bound.steps[1].action, 'issue_confirm');
    assert.ok(!bound.steps.some(step => step.action === 'issue_push'));
  } finally { await s.dispose(); }
});

test('issue_pull checks a registered contract before suggesting a first pull', async t => {
  const s = installation(t);
  try {
    const draft = await s.loadContract(s.contractFile('linked', { number: 1 }, 'github-issue.commit-push'));
    const invoke = action => s.invoke(action, [draft.task]);
    await invoke('workspace.prepare');
    const stateFile = join(draft.directory, 'state.json');
    const state = readFileSync(stateFile), copy = readFileSync(draft.issue_path);
    switchToPull(draft);
    s.control.calls.length = 0;
    for (const action of ['workspace.prepare', 'issue.pull']) {
      await assert.rejects(invoke(action), error => {
        assert.equal(error.message, 'task_invalid');
        assert.equal(error.details.problem, 'contract_hash_mismatch');
        assert.equal(error.details.next, undefined);
        return true;
      });
    }
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    assert.deepEqual(readFileSync(stateFile), state);
    assert.deepEqual(readFileSync(draft.issue_path), copy);
    write(draft.contract_path, JSON.parse(state).registered_contract_text);
    assert.equal((await invoke('workspace.prepare')).workspace.path, s.target);
  } finally { await s.dispose(); }
});

test('issue_pull requires an explicit first pull after a publish contract synchronized identical copies', async t => {
  const s = installation(t);
  try {
    const draft = await s.loadContract(s.contractFile('linked', { number: 1 }, 'github-issue.commit-push'));
    const invoke = (action, ...args) => s.invoke(action, [draft.task, ...args]);
    const baseline = () => JSON.parse(readFileSync(join(draft.directory, 'state.json'))).issue_sync;
    assert.equal((await invoke('issue.check', '--sync')).issue_sync.status, 'synchronized');
    const published = baseline(), copy = readFileSync(draft.issue_path);
    switchToPull(draft);
    assert.equal((await invoke('steps')).issue_sync.status, 'unverified');
    const equal = (await invoke('issue.check')).issue_sync;
    assert.equal(equal.status, 'equal');
    assert.match(equal.hint, /issue_pull.*gidd 001\.issue\.pull/);
    assert.doesNotMatch(equal.hint, /--sync/);
    for (const [action, ...args] of [['workspace.prepare'], ['issue.check', '--sync']])
      await assert.rejects(invoke(action, ...args), { message: 'issue_pull_required', details: { next: 'gidd 001.issue.pull' } });
    assert.deepEqual(baseline(), published);

    assert.equal((await invoke('issue.pull')).issue_sync.status, 'equal');
    assert.deepEqual(baseline(), { ...published, pulled: true });
    assert.deepEqual(readFileSync(draft.issue_path), copy);
    assert.equal((await invoke('steps')).issue_sync.status, 'cached');
    s.control.issues.get(1).body = 'Updated after the first pull';
    assert.equal((await invoke('issue.check', '--sync')).issue_sync.status, 'synchronized');
    assert.equal(baseline().pulled, true);
    assert.equal((await invoke('workspace.prepare')).workspace.path, s.target);
  } finally { await s.dispose(); }
});

test('issue_pull guides equal copies with a stale baseline through explicit sync before preparation', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s, 'github-issue.commit-push', 'ask');
    const invoke = (action, ...args) => s.invoke(action, [draft.task, ...args]);
    await invoke('issue.pull');
    const state = join(draft.directory, 'state.json'), before = readFileSync(state);
    const remote = s.control.issues.get(1);
    remote.body = 'Agreed new acceptance criteria';
    const text = '# ' + remote.title + '\r\n\r\n' + remote.body + '\r\n';
    write(draft.issue_path, text);

    assert.match((await invoke('steps')).hint, /gidd 001\.issue\.check/);
    const equal = (await invoke('issue.check')).issue_sync;
    assert.equal(equal.status, 'equal');
    assert.match(equal.hint, /issue_pull.*gidd 001\.issue\.check --sync/);
    assert.equal(equal.next, undefined);
    assert.deepEqual(readFileSync(state), before);
    await assert.rejects(invoke('workspace.prepare'), /issue_pull_required/);

    const refreshed = (await invoke('issue.check', '--sync')).issue_sync;
    assert.equal(refreshed.status, 'equal');
    assert.doesNotMatch(refreshed.hint, /--sync/);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), text);
    assert.equal((await invoke('issue.check')).issue_sync.hint, undefined);
    assert.doesNotMatch((await invoke('steps')).hint, /\.issue\.check/);
    assert.equal((await invoke('workspace.prepare')).workspace.path, s.target);
  } finally { await s.dispose(); }
});

test('issue_pull lists steps locally and requires a current baseline to prepare the workspace', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s);
    const files = () => fs.readdirSync(draft.directory).map(name => [name, readFileSync(join(draft.directory, name))]);
    const before = files(), ghCalls = [];
    s.control.intercept = (exe, args) => { if (exe === process.execPath) ghCalls.push(args); };
    const { steps, issue_format, issue_sync, hint, next } = await s.invoke('steps', [draft.task]);
    s.control.intercept = null;
    assert.deepEqual(ghCalls, []);
    assert.equal(issue_format.template, true);
    assert.match(hint, /issue_pull.*before.*auto.*gidd 001\.issue\.pull/);
    assert.equal(next, undefined);
    assert.deepEqual(issue_sync, { status: 'unverified', number: 1 });
    assert.deepEqual(files(), before);
    assert.deepEqual(steps.map(({ command, ...step }) => step), draft.steps);
    assert.equal(steps[0].command, 'gidd 001.issue.pull');
    assert.equal(steps[2].command, 'gidd 001.workspace.prepare');
    const lock = join(s.target + '.gidd', '.lock');
    fs.mkdirSync(lock);
    await assert.rejects(s.invoke('steps', [draft.task]), { message: 'data_locked' });
    assert.deepEqual(fs.readdirSync(lock), []);
    fs.rmdirSync(lock);

    const prepare = () => s.invoke('workspace.prepare', [draft.task]);
    const pull = () => s.invoke('issue.pull', [draft.task]);
    await assert.rejects(prepare(), { message: 'issue_pull_required', details: { next: 'gidd 001.issue.pull' } });
    await assert.rejects(s.invoke('issue.check', [draft.task, '--sync']), { message: 'issue_pull_required' });
    await assert.rejects(s.invoke('issue.push', [draft.task]), { message: 'delivery_not_applicable' });
    assert.deepEqual(files(), before);
    assert.equal((await pull()).issue_sync.status, 'pulled');
    const state = () => JSON.parse(readFileSync(join(draft.directory, 'state.json')));
    const remote = s.control.issues.get(1), original = '# ' + remote.title + '\n\n' + remote.body;
    const baseline = state().issue_sync;
    assert.equal(readFileSync(draft.issue_path, 'utf8'), original);
    assert.equal(baseline.sha256, createHash('sha256').update(original).digest('hex'));

    remote.body = 'Updated acceptance criteria';
    await assert.rejects(prepare(), { message: 'issue_pull_required' });
    assert.equal(readFileSync(draft.issue_path, 'utf8'), original);
    assert.deepEqual(state().issue_sync, baseline);
    assert.equal(state().issue, undefined);
    assert.equal((await pull()).issue_sync.status, 'pulled');
    assert.equal(readFileSync(draft.issue_path, 'utf8'), '# ' + remote.title + '\n\n' + remote.body);
    assert.equal((await prepare()).workspace.path, s.target);
    assert.equal(state().issue, 1);
    unlinkSync(draft.issue_path);
    await assert.rejects(prepare(), { message: 'issue_pull_required' });
    assert.equal(existsSync(draft.issue_path), false);
  } finally { await s.dispose(); }
});

test('publish protects the last good Issue copy and allows confirmed repair of an empty remote body', async t => {
  const s = installation(t);
  try {
    const draft = await s.loadContract(s.contractFile('linked', { number: 1 }, 'github-issue.commit-push'));
    const invoke = (action, ...args) => s.invoke(action, [draft.task, ...args]);
    const remote = s.control.issues.get(1), original = remote.body;
    const missingBody = { message: 'issue_body_required', details: { url: remote.html_url } };
    const snapshot = () => fs.readdirSync(draft.directory).map(name => [name, readFileSync(join(draft.directory, name))]);
    const template = snapshot();
    remote.body = '';
    await assert.rejects(invoke('issue.check', '--sync'), missingBody);
    await assert.rejects(invoke('workspace.prepare'), missingBody);
    assert.deepEqual(snapshot(), template);

    remote.body = original;
    assert.equal((await invoke('issue.check', '--sync')).issue_sync.status, 'synchronized');
    const valid = snapshot();
    remote.body = null;
    const check = (await invoke('issue.check')).issue_sync;
    assert.equal(check.status, 'remote_changed');
    assert.deepEqual(snapshot(), valid);
    await assert.rejects(invoke('issue.check', '--sync'), missingBody);
    assert.match(check.hint, /issue_push.*gidd 001\.issue\.push/);
    assert.doesNotMatch(check.hint, /issue_pull|\.issue\.pull/);
    remote.body = '';
    await assert.rejects(invoke('issue.pull'), missingBody);
    remote.body = ' \t\r\n ';
    await assert.rejects(invoke('workspace.prepare'), missingBody);
    assert.deepEqual(snapshot(), valid);

    const preview = (await invoke('issue.push')).issue_sync;
    assert.equal(preview.status, 'confirmation_required');
    assert.match(preview.hint, /GitHub Issue/);
    assert.doesNotMatch(preview.hint, /\.issue\.pull/);
    assert.equal(remote.body, ' \t\r\n ');
    assert.equal((await invoke('issue.push', '--confirm', preview.next.split(' ').at(-1))).issue_sync.status, 'pushed');
    assert.equal(remote.body, original);

    s.control.fetchFailure = true;
    await assert.rejects(invoke('workspace.prepare'), /delivery_remote_failed/);
    s.control.fetchFailure = false;
    unlinkSync(draft.issue_path);
    remote.body = null;
    await assert.rejects(invoke('workspace.prepare'), missingBody);
    assert.equal(existsSync(draft.issue_path), false);
    remote.body = original;
    assert.equal((await invoke('workspace.prepare')).workspace.path, s.target);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), '# ' + remote.title + '\n\n' + original);
  } finally { await s.dispose(); }
});

test('issue_pull keeps the template and the last good copy when the remote body is empty', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s);
    const invoke = (action, ...args) => s.invoke(action, [draft.task, ...args]);
    const snapshot = () => fs.readdirSync(draft.directory).map(name => [name, readFileSync(join(draft.directory, name))]);
    const remote = s.control.issues.get(1), initial = snapshot();
    const missingBody = { message: 'issue_body_required', details: { url: remote.html_url } };
    remote.body = null;
    const check = (await invoke('issue.check')).issue_sync;
    assert.equal(check.status, 'remote_changed');
    assert.match(check.hint, /GitHub Issue (?:正文为空|body is empty).*issue_pull.*gidd 001\.issue\.pull/);
    assert.doesNotMatch(check.hint, /\.issue\.push/);
    await assert.rejects(invoke('issue.pull'), missingBody);
    await assert.rejects(invoke('workspace.prepare'), /issue_pull_required/);
    assert.deepEqual(snapshot(), initial);

    remote.body = 'First valid requirements';
    assert.equal((await invoke('issue.pull')).issue_sync.status, 'pulled');
    const valid = snapshot();
    remote.body = ' \t\r\n ';
    await assert.rejects(invoke('issue.check', '--sync'), missingBody);
    await assert.rejects(invoke('issue.pull'), missingBody);
    await assert.rejects(invoke('workspace.prepare'), missingBody);
    assert.deepEqual(snapshot(), valid);

    remote.body = 'Revised acceptance criteria';
    assert.equal((await invoke('issue.pull')).issue_sync.status, 'pulled');
    assert.equal((await invoke('workspace.prepare')).workspace.path, s.target);
  } finally { await s.dispose(); }
});

test('issue_pull refuses a matching title-only baseline and gives offline instructions to complete the Issue', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s);
    const remote = s.control.issues.get(1);
    const title = '# ' + remote.title;
    write(draft.issue_path, title + '\n\n');
    write(join(draft.directory, 'state.json'), JSON.stringify({ issue_sync: {
      number: 1, url: remote.html_url, sha256: createHash('sha256').update(title).digest('hex'), pulled: true,
    } }));
    s.control.calls.length = 0;
    const { issue_format, hint } = await s.invoke('steps', [draft.task]);
    assert.equal(issue_format.valid, false);
    assert.match(hint, /GitHub Issue (body|正文)/);
    assert.match(hint, /gidd 001\.issue\.pull/);
    await assert.rejects(s.invoke('workspace.prepare', [draft.task]), /issue_body_required/);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    assert.equal((await s.invoke('issue.pull', [draft.task])).issue_sync.status, 'pulled');
    assert.equal((await s.invoke('steps', [draft.task])).issue_format.valid, true);
  } finally { await s.dispose(); }
});

test('issue_pull with auto authorization still requires confirmation to overwrite local edits', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s);
    const pull = (...args) => s.invoke('issue.pull', [draft.task, ...args]);
    await pull();
    const original = readFileSync(draft.issue_path, 'utf8'), edited = original + '\nLocal criterion';
    const steps = () => s.invoke('steps', [draft.task]);
    s.control.calls.length = 0;
    write(draft.issue_path, '\uFEFF' + original.replaceAll('\n', '\r\n') + '\r\n');
    assert.doesNotMatch((await steps()).hint, /\.issue\.check/);
    write(draft.issue_path, edited);
    const statePath = join(draft.directory, 'state.json'), before = readFileSync(statePath);
    const plan = await steps();
    assert.equal(plan.issue_sync.status, 'cached');
    assert.equal(plan.issue_format.valid, true);
    assert.match(plan.hint, /issue\.md.*gidd 001\.issue\.check/);
    assert.doesNotMatch(plan.hint, /issue_confirm|\.issue\.push/);
    assert.equal(plan.next, undefined);
    assert.equal(plan.baseline, undefined);
    assert.deepEqual(readFileSync(statePath), before);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), edited);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    await assert.rejects(s.invoke('workspace.prepare', [draft.task]), { message: 'issue_pull_required' });
    const check = await s.invoke('issue.check', [draft.task]);
    assert.equal(check.issue_sync.status, 'local_changed');
    assert.doesNotMatch(check.issue_sync.hint ?? '', /\.issue\.push/);
    const preview = (await pull()).issue_sync;
    assert.equal(preview.status, 'confirmation_required');
    assert.doesNotMatch(preview.hint ?? '', /\.issue\.push/);
    assert.match(preview.next, /^gidd 001\.issue\.pull --confirm /);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), edited);
    assert.equal((await pull('--confirm', preview.next.split(' ').at(-1))).issue_sync.status, 'pulled');
    assert.equal(readFileSync(draft.issue_path, 'utf8'), original);
  } finally { await s.dispose(); }
});

for (const [mode, scenario] of [
  ['github-issue.merge-push', 'after worktree allocation'],
  ['github-issue.pr-merge', 'after a failed PR cleanup'],
]) test('issue_pull rechecks remote changes ' + scenario + ' until preparation finishes', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s, mode);
    const prepare = () => s.invoke('workspace.prepare', [draft.task]);
    const pull = () => s.invoke('issue.pull', [draft.task]);
    const state = () => JSON.parse(readFileSync(join(draft.directory, 'state.json'), 'utf8'));
    await pull();
    const local = readFileSync(draft.issue_path, 'utf8'), baseline = state().issue_sync;
    let checks = 0;
    s.control.intercept = (_, args) => {
      if (args.includes('symbolic-ref') && args.at(-1).startsWith('refs/gidd/delivery/') && ++checks === 2)
        return { ok: false, reason: 'process_timeout' };
    };
    await assert.rejects(prepare(), /process_timeout/);
    s.control.intercept = null;
    const { preparation, workspace } = state();
    assert.ok(preparation && workspace);
    const worktree = join(s.target + '.gidd', workspace);
    const registry = JSON.parse(readFileSync(join(s.target + '.gidd', 'storage.json'), 'utf8'));
    assert.equal(registry.worktrees[workspace].preparation, undefined);

    if (mode === 'github-issue.pr-merge') {
      await assert.rejects(s.invoke('cleanup', [draft.task]), /pr_push_required/);
      assert.deepEqual(state().preparation, preparation);
      assert.equal(s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']), '');
    }
    s.control.issues.get(1).body = 'Changed after worktree allocation';
    await assert.rejects(prepare(), { message: 'issue_pull_required' });
    const pending = state();
    assert.deepEqual(pending.preparation, preparation);
    assert.equal(pending.workspace, workspace);
    assert.equal(s.native(['rev-parse', 'HEAD'], worktree), preparation.start_commit);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), local);
    assert.deepEqual(pending.issue_sync, baseline);

    assert.equal((await pull()).issue_sync.status, 'pulled');
    assert.equal((await prepare()).workspace.path, worktree);
    assert.equal(state().preparation, undefined);
    s.control.calls.length = 0;
    s.control.intercept = (_, args) => args.includes('api') ? { ok: false, reason: 'command_failed' } : undefined;
    assert.equal((await prepare()).workspace.path, worktree);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
  } finally { await s.dispose(); }
});

test('issue_pull rechecks remote changes when resuming an interrupted worktree allocation', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s, 'github-issue.merge-push');
    const prepare = () => s.invoke('workspace.prepare', [draft.task]);
    const pull = () => s.invoke('issue.pull', [draft.task]);
    await pull();
    const local = readFileSync(draft.issue_path, 'utf8');
    s.control.intercept = (_, args) => args.includes('worktree') && args.includes('add')
      ? { ok: false, reason: 'command_failed' } : undefined;
    await assert.rejects(prepare(), /worktree_git_failed/);
    s.control.intercept = null;
    s.control.issues.get(1).body = 'Changed while allocation was pending';
    await assert.rejects(prepare(), /issue_pull_required/);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), local);
    assert.equal((await pull()).issue_sync.status, 'pulled');
    assert.equal((await prepare()).workspace.state, 'assigned');
  } finally { await s.dispose(); }
});

test('issue_pull keeps ask on a registered PR task and only refreshes its cache on explicit sync', async t => {
  const s = installation(t);
  try {
    const draft = await issuePullDraft(s, 'github-issue.pr-merge', 'ask');
    const invoke = (action, ...args) => s.invoke(action, [draft.task, ...args]);
    const original = (await invoke('steps')).steps[0];
    assert.equal(original.authorization, 'ask');
    await invoke('issue.pull');
    await invoke('workspace.prepare');
    const snapshot = () => [draft.issue_path, join(draft.directory, 'state.json')].map(path => readFileSync(path));
    const before = snapshot();
    s.control.issues.get(1).body = 'Changed after workspace preparation';
    s.control.calls.length = 0;
    const { steps, issue_sync, hint, next } = await invoke('steps');
    assert.deepEqual(steps[0], original);
    assert.equal(issue_sync.status, 'cached');
    assert.equal(next, undefined);
    assert.doesNotMatch(hint, /\.issue\.pull|\.note/);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    assert.deepEqual(snapshot(), before);
    assert.equal((await invoke('issue.check')).issue_sync.status, 'remote_changed');
    assert.deepEqual(snapshot(), before);
    assert.equal((await invoke('issue.check', '--sync')).issue_sync.status, 'synchronized');
    assert.match(readFileSync(draft.issue_path, 'utf8'), /Changed after workspace preparation/);
    assert.equal((await invoke('issue.check')).issue_sync.status, 'equal');
    await assert.rejects(invoke('issue.push'), { message: 'delivery_not_applicable' });
  } finally { await s.dispose(); }
});
