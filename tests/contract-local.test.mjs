import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { parse, stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { existsSync, renameSync, unlinkSync } from 'node:fs';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assert, join, repo, readFileSync, write } from './support/helpers.mjs';
import { installation, taskCli } from './support/issue-task.mjs';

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
    assert.equal(cli('task.contract.recent', 'local-issue.merge').recent[0].source, 'archive');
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

test('a local contract supplies its own push URL and pushInsteadOf cannot redirect it', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), task = cli('task.new');
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit-push.toml'), 'utf8'));
    contract.target.repository = s.target;
    contract.git.push_url = pathToFileURL(s.bare).href;
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Delivery\n\nPush only to the repository in the contract.');
    const wrong = join(s.root, 'wrong.git').replaceAll('\\', '/');
    s.native(['init', '--bare', wrong]);
    s.native(['remote', 'remove', 'origin']);
    s.native(['config', 'url.' + wrong + '.pushInsteadOf', contract.git.push_url]);
    assert.equal(cli(task.task + '.workspace.prepare').status, 'success');
    const head = s.change(s.target, 'contract only');
    assert.equal(cli(task.task + '.push').pushed_commit, head);
    assert.equal(s.native(['rev-parse', 'main'], s.bare), head);
    assert.equal(s.native(['for-each-ref'], wrong), '');
    assert.equal(s.native(['remote']), '');
    assert.equal(cli('doctor', '--offline').checks.find(c => c.id === 'folder.gidd.remote').status, 'ready');
    assert.equal(cli(task.task + '.cleanup').status, 'confirmation_required');
    for (const value of ['--mirror', 'ext::program', 'https://name:secret@host.test/team/repo']) {
      const draft = cli('task.new');
      write(draft.contract_path, stringify({ ...contract, git: { push_url: value } }));
      assert.equal(cli(draft.task + '.steps').field, 'git.push_url');
    }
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
    assert.equal(cli('task.contract.recent', 'local-issue.commit-push').recent[0].source, 'archive');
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

test('local workspace cleanup archives issue.md and notes even when excluded from references', async t => {
  const s = installation(t);
  try {
    s.native(['remote', 'remove', 'origin']);
    const cli = taskCli(s.target);
    const archive = join(s.target + '.gidd', 'archive');
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit.toml'), 'utf8'));
    contract.target.repository = s.target;
    const text = stringify(contract);
    const expected = [];
    for (const reference of ['include', 'exclude']) {
      const task = cli('task.new'), id = task.task;
      write(task.contract_path, text);
      const issue = '\uFEFF# Local task ' + id + '\r\n\r\nVerify the archive.\r\n';
      write(task.issue_path, issue);
      assert.equal(cli(id + '.workspace.prepare').code, 0);
      assert.equal(cli(id + '.ref', reference).code, 0);
      assert.equal(cli(id + '.note', reference).code, 0);
      const notes = readFileSync(join(task.directory, 'notes.json'), 'utf8');
      const preview = cli(id + '.cleanup');
      assert.equal(preview.status, 'confirmation_required');
      assert.match(preview.hint, /archive.*issue\.md|归档.*issue\.md/);
      assert.equal(cli(id + '.cleanup', '--confirm', preview.next.split(' ').at(-1)).status, 'success');
      assert.equal(existsSync(task.directory), false);
      const entries = fs.readdirSync(archive).filter(name => name.startsWith(id + '-'));
      assert.equal(entries.length, 1);
      const archived = join(archive, entries[0]);
      assert.deepEqual(fs.readdirSync(archived).sort(), ['contract.toml', 'issue.md', 'notes.json', 'state.json']);
      const path = join(archived, 'issue.md');
      assert.equal(readFileSync(path, 'utf8'), issue);
      if (reference === 'include') expected.push({ task: id, source: 'archive', title: 'Local task ' + id, path });
      assert.equal(readFileSync(join(archived, 'contract.toml'), 'utf8'), text);
      assert.equal(readFileSync(join(archived, 'notes.json'), 'utf8'), notes);
      assert.deepEqual(JSON.parse(readFileSync(join(archived, 'state.json'))), {
        reference, contract_sha256: createHash('sha256').update(text).digest('hex'),
      });
      const matches = cli('task.contract.recent', 'local-issue.commit').recent.filter(row => row.task === id);
      assert.deepEqual(matches, reference === 'include' ? [{ task: id, source: 'archive', path: join(archived, 'contract.toml') }] : []);
    }
    const next = cli('task.new');
    write(next.contract_path, text);
    assert.deepEqual(cli(next.task + '.issue.helper').recent, expected);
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
    const archive = join(s.target + '.gidd', 'archive');
    assert.deepEqual(existsSync(archive) ? fs.readdirSync(archive) : [], []);
  } finally { await s.dispose(); }
});

test('local contract accepts a Windows push path with spaces', async t => {
  const s = installation(t);
  try {
    const cli = taskCli(s.target), task = cli('task.new');
    const contract = parse(readFileSync(join(repo, 'skills/gidd/references/contract/local-issue.commit-push.toml'), 'utf8'));
    contract.target.repository = s.target;
    const destination = join(s.root, 'remote with spaces.git');
    s.native(['init', '--bare', destination]);
    contract.git.push_url = destination;
    write(task.contract_path, stringify(contract));
    write(task.issue_path, '# Delivery\n\nPush to a Windows path.');
    assert.equal(cli(task.task + '.workspace.prepare').status, 'success');
    const head = s.change(s.target, 'Windows path');
    assert.equal(cli(task.task + '.push').pushed_commit, head);
    assert.equal(s.native(['rev-parse', 'main'], destination), head);
  } finally { await s.dispose(); }
});
