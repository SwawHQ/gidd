import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assert, bindNodeFixture, compile, copySkill, fixture, join, json, repo, snapshot, toolsRoot, write,
  findGit, initializeDataFixture, ok, run, readFileSync, existsSync } from './support/helpers.mjs';
import { fixtureContract } from './support/task-contract.mjs';
import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { saveTask } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { parseIssueTaskArguments } from '../skills/gidd/scripts.js/commands/issue-task/index.mjs';
import { runRepositoryCommand } from './support/repository.mjs';

const entry = join(repo, 'skills/gidd/gidd.cmd');

function taskFixture(home, launcher = entry) {
  bindNodeFixture(home);
  const target = join(home, 'project'), git = findGit(), gh = compile(home, 'wrapper-gh.cs');
  const gitRun = args => ok(run(git, ['-C', target, ...args]));
  ok(run(git, ['init', '-q', '-b', 'main', target]));
  gitRun(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'start']);
  const endpoint = 'https://github.com/test/repo';
  gitRun(['remote', 'add', 'origin', endpoint]);
  initializeDataFixture(target);
  const path = target + '.gidd';
  write(join(toolsRoot(home), 'tool-bindings.json'), JSON.stringify({
    schema: 'gidd.tool-bindings/v1', platform: 'windows-x64',
    tools: { git: { path: git, source: 'path', version: gitRun(['--version']).stdout.match(/\d+\.\d+\.\d+/)[0] },
      gh: { path: gh, source: 'path', version: '2.100.0' } },
  }));
  const put = (id, account, mode) => {
    const contract = fixtureContract(target, mode);
    if (account) contract.github.account = account;
    write(join(path, 'tasks', id, 'contract.toml'), stringify(contract));
    return contract;
  };
  const invoke = (id, browser = '', env = {}, action = 'gh.auth') => {
    const config = join(home, 'caller', id);
    write(join(config, 'marker'), '');
    const before = snapshot(path);
    const result = runRepositoryCommand(target, [id + '.' + action], { entry: launcher, env: {
      GH_CONFIG_DIR: config, GIDD_TEST_BROWSER_USER: browser, ...env,
    } });
    assert.deepEqual(snapshot(path), before);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-|secret-token/);
    const active = join(config, 'active.txt');
    return { ...result, report: json(result), active: existsSync(active) && readFileSync(active, 'utf8') };
  };
  return { put, invoke, path, endpoint, gitRun };
}

test('task gh.auth accepts only a canonical task number without flags', () => {
  assert.deepEqual(parseIssueTaskArguments('001.gh.auth', []), { action: 'gh.auth', taskId: '001' });
  for (const args of [['--check'], ['--online'], ['--user', 'someone']])
    assert.throws(() => parseIssueTaskArguments('001.gh.auth', args), /invalid_arguments/);
  assert.throws(() => parseIssueTaskArguments('1.gh.auth', []), /invalid_arguments/);
});

test('steps and doctor lead to explicit sign-in and a successful recheck without changing the task', { timeout: 90000 }, () => {
  const f = fixture();
  try {
    const { put, invoke } = taskFixture(f.root);
    put('001', 'Alice');
    const steps = invoke('001', 'Alice', {}, 'steps');
    assert.equal(steps.report.github.account, 'Alice');
    assert.equal(steps.report.git.credential_provider, 'native');
    assert.match(steps.report.github.hint, /001\.gh\.auth/);
    assert.equal(steps.active, false);
    const before = invoke('001', 'Alice', {}, 'doctor');
    assert.equal(before.active, false);
    assert.equal(before.report.status, 'needs_attention', before.stdout);
    const missing = before.report.checks.find(check => check.id === 'tool.gh.account..online');
    assert.equal(missing.details.expected, 'Alice');
    assert.deepEqual(missing.commands[0].args, ['001.gh.auth']);
    const login = invoke('001', 'Alice');
    assert.equal(login.status, 0, login.stdout);
    assert.equal(login.active, 'Alice');
    const after = invoke('001', 'Alice', {}, 'doctor');
    assert.equal(after.report.status, 'checks_passed', after.stdout);
    assert.equal(after.report.checks.find(check => check.id === 'tool.gh.account..online').details.actual, 'Alice');
    assert.equal(invoke('001', 'Alice').report.github.login_performed, false);
  } finally { f.dispose(); }
});

test('GitHub identity checks work without a development workspace or Git push', { timeout: 90000 }, async () => {
  const f = fixture();
  try {
    // Exercise the real CLI with a test-only plan. The installed plans stay unchanged.
    const skill = join(f.root, 'skill');
    copySkill(skill);
    const file = join(skill, 'references/contract/schema/contract.json');
    const schema = JSON.parse(readFileSync(file, 'utf8'));
    const actions = ['issue_write', 'issue_confirm', 'issue_push', 'cleanup'];
    schema.properties.workspace.enum.push('none');
    schema.oneOf.push({ title: 'github-issue.publish', properties: {
      workspace: { const: 'none' }, push_from: false, git: false,
      steps: { minItems: 4, maxItems: 4, prefixItems: actions.map(action => ({ properties: { action: { const: action } } })) },
    } });
    write(file, JSON.stringify(schema));
    const { put, path, invoke, gitRun, endpoint } = taskFixture(f.root, join(skill, 'gidd.cmd'));
    const { target, github } = put('001', 'Alice');
    const contract = { schema: 'gidd.task-contract/v1', target, github, workspace: 'none',
      steps: actions.map(action => ({ action, authorization: 'ask' })) };
    write(join(path, 'tasks/001/contract.toml'), stringify(contract));
    gitRun(['remote', 'add', 'other', 'https://github.com/test/other']);
    gitRun(['config', 'branch.main.remote', 'other']);
    gitRun(['config', 'branch.main.pushRemote', 'origin']);
    const storage = { path, initialized: true };
    const remote = { fetch: { repository: endpoint, branch: 'main' }, push: { repository: endpoint } };
    saveTask(storage, { schema: 'gidd.task/v1', target_branch: 'main', issue: 2, github_account: 'Other',
      contract: put('002'), delivery: { mode: 'github-issue.commit-push', remote },
      workspace: 'target', start_commit: gitRun(['rev-parse', 'HEAD']).stdout.trim() });
    write(join(target.repository, 'untracked.txt'), 'keep');
    const before = snapshot(target.repository);
    const data = snapshot(path);
    const { prepareTaskRegistration } = await import(pathToFileURL(join(skill, 'scripts.js/shared/task-registration.mjs')).href);
    const git = async (cwd, args) => {
      assert.equal(cwd, target.repository);
      assert.ok(['worktree', 'config', 'remote'].includes(args[0]), args.join(' '));
      return gitRun(args).stdout.trimEnd();
    };
    const { task, tasks } = await prepareTaskRegistration(target.repository,
      { mode: 'github-issue.publish', contract }, { storage, git });
    assert.equal(tasks[0].workspace, 'target');
    assert.equal(task.delivery.remote.push.repository, endpoint);
    assert.equal(task.delivery.remote.fetch.repository, 'https://github.com/test/other');
    assert.equal(task.workspace, undefined);
    assert.deepEqual(snapshot(path), data);
    const steps = invoke('001', '', {}, 'steps').report;
    assert.equal(steps.github.account, 'Alice');
    assert.equal(steps.git, undefined);
    assert.deepEqual(steps.steps.map(step => step.command).filter(Boolean), ['gidd 001.issue.push']);
    const auth = invoke('001', 'Alice');
    assert.equal(auth.report.github.account, 'Alice', auth.stdout);
    const result = invoke('001', 'Alice', {}, 'doctor');
    assert.equal(result.report.status, 'checks_passed', result.stdout);
    assert.equal(result.report.checks[0].details.repository, endpoint);
    assert.equal(result.report.checks[0].details.credential_provider, undefined);
    assert.doesNotMatch(result.report.hint, /Push permission|推送权限/);
    const catalog = join(skill, 'references/doctor.toml');
    write(catalog, readFileSync(catalog, 'utf8').replace(/(\[checks\."folder\.git\.remote"\]\s+enabled = )true/, '$1false'));
    const disabled = invoke('001', 'Alice', {}, 'doctor').report;
    assert.equal(disabled.status, 'checks_incomplete');
    assert.ok(!disabled.checks.some(item => item.id === 'tool.gh.account..online'));
    assert.deepEqual(snapshot(target.repository), before);
  } finally { f.dispose(); }
});

test('task gh.auth validates the actual browser login, reuses named credentials and keeps task data untouched', { timeout: 90000 }, () => {
  const f = fixture();
  try {
    const { put, invoke, gitRun } = taskFixture(f.root);
    put('001', 'Alice');
    const named = invoke('001', '', { GH_TOKEN: 'fixture-Other' });
    assert.equal(named.status, 0, named.stdout);
    assert.deepEqual(named.report.github, { hostname: 'github.com', account: 'Alice', source: 'contract', login_performed: false });
    assert.equal(named.stderr, '');
    const wrong = invoke('001', 'Other', { GH_TOKEN: 'fixture-Alice' });
    assert.equal(wrong.status, 2, wrong.stdout);
    assert.equal(wrong.report.details.code, 'unexpected_account');
    assert.equal(wrong.report.details.expected, 'Alice');
    assert.equal(wrong.report.details.actual, 'Other');
    assert.equal(wrong.active, 'Other');
    assert.match(wrong.stderr, /Alice/);
    assert.match(wrong.stderr, /opening simulated browser/);
    assert.match(wrong.report.hint, /001\.doctor/);
    put('002', 'Alice');
    gitRun(['remote', 'set-url', 'origin', 'git@github.example.test:team/project.git']);
    const correct = invoke('002', 'alice', { GH_ENTERPRISE_TOKEN: 'secret-token', GH_HOST: 'ignored.test' });
    assert.equal(correct.status, 0, correct.stdout);
    assert.equal(correct.report.task, '002');
    assert.deepEqual(correct.report.github, { hostname: 'github.example.test', account: 'alice', source: 'contract', login_performed: true });
    assert.equal(correct.active, 'alice');
    put('003');
    const foreign = { GH_ENTERPRISE_TOKEN: 'fixture-Alice', GH_HOST: 'gh.company.test' };
    const diagnostic = invoke('003', 'Other', foreign, 'doctor');
    const check = diagnostic.report.checks.find(item => item.id === 'tool.gh.account..online');
    assert.equal(check.details.code, 'enterprise_token_host_mismatch');
    assert.match(check.hint, /GH_HOST/);
    assert.equal(check.commands, undefined);
    const refused = invoke('003', 'Other', foreign);
    assert.equal(refused.report.details.code, 'enterprise_token_host_mismatch');
    assert.match(refused.report.hint, /GH_HOST/);
    assert.equal(refused.active, false);
    const trusted = invoke('003', 'Other', { ...foreign, GH_HOST: 'github.example.test' });
    assert.equal(trusted.report.github.account, 'Alice');
    assert.equal(trusted.report.github.login_performed, false);
    assert.equal(trusted.active, false);
    assert.equal(invoke('003', 'cancel').report.details.code, 'cancelled');
    assert.equal(invoke('003', 'fail').report.details.code, 'gh_login_failed');
    const first = invoke('003', 'Example');
    assert.deepEqual(first.report.github, { hostname: 'github.example.test', account: 'Example', source: 'gh_default', login_performed: true });
  } finally { f.dispose(); }
});

test('task gh.auth cannot replace a recorded identity or start login on API errors and local tasks', { timeout: 90000 }, () => {
  const f = fixture();
  try {
    const { path, endpoint, put, invoke, gitRun } = taskFixture(f.root);
    put('001', undefined, 'local-issue.commit');
    const local = invoke('001', 'Other');
    assert.equal(local.report.details.code, 'delivery_not_applicable');
    assert.match(local.report.hint, /GitHub/);
    assert.equal(local.active, false);
    write(join(path, 'tasks', '003', 'contract.toml'), '');
    const blank = invoke('003', 'Other');
    assert.equal(blank.report.details.code, 'task_contract_invalid');
    assert.match(blank.report.hint, /gidd 003\.steps/);
    assert.equal(blank.active, false);
    const contract = put('002');
    const remote = { fetch: { repository: endpoint, branch: 'main' }, push: { repository: endpoint } };
    saveTask({ path, initialized: true }, { schema: 'gidd.task/v1', target_branch: 'main', issue: 2,
      github_account: 'Original', contract, delivery: { mode: 'github-issue.commit-push', remote } });
    const reused = invoke('002', 'Other', { GITHUB_TOKEN: 'fixture-Original' });
    assert.deepEqual(reused.report.github, { hostname: 'github.com', account: 'Original', source: 'gh_default', login_performed: false });
    const mismatch = invoke('002', 'Original', { GH_TOKEN: 'fixture-Other' });
    assert.equal(mismatch.report.details.code, 'unexpected_account');
    assert.equal(mismatch.report.details.recorded, 'Original');
    assert.equal(mismatch.active, false);
    const failed = invoke('002', 'Original', { GH_TOKEN: 'secret-token' });
    assert.equal(failed.status, 2);
    assert.equal(failed.active, false);
    assert.doesNotMatch(failed.stderr, /opening simulated browser/);
    const other = invoke('002', 'Other');
    assert.equal(other.report.details.code, 'unexpected_account');
    assert.equal(other.report.details.actual, 'Other');
    assert.equal(other.report.details.recorded, 'Original');
    assert.equal(other.report.details.expected, 'Original');
    gitRun(['remote', 'set-url', 'origin', 'https://github.com/other/project.git']);
    const changed = invoke('002');
    assert.equal(changed.report.details.code, 'delivery_remote_changed');
  } finally { f.dispose(); }
});

test('removed authorization and forwarding routes fail before repository or tool lookup', () => {
  const f = fixture();
  try {
    bindNodeFixture(f.root);
    const before = snapshot(f.root);
    for (const route of ['gh.auth', 'gh.auth.git', 'gh.auth.clear', 'gh.auth.git.clear', 'git.auth', '.git', '.gh', 'policy.deliveries']) {
      const result = runRepositoryCommand(f.root, [route], { entry, env: { PATH: '' } });
      assert.equal(result.status, 2, route);
      assert.equal(result.stderr, '', route);
      const report = json(result);
      assert.equal(report.schema, 'gidd.cli/v1');
      assert.equal(report.details.code, 'unknown_command');
    }
    assert.deepEqual(snapshot(f.root), before);
  } finally { f.dispose(); }
});

test('gidd gh auth login forwards the native command outside a repository', () => {
  const f = fixture();
  try {
    bindNodeFixture(f.root);
    const gh = compile(f.root, 'wrapper-gh.cs');
    write(join(toolsRoot(f.root), 'gh.link.cmd'), 'set "GIDD_JS_EXEC=' + gh + '"\r\n');
    const args = ['auth', 'login', '--hostname', 'github.example.test', '--web'];
    const result = runRepositoryCommand(f.root, ['gh', ...args], { entry, env: { PATH: '' }, input: 'native stdin' });
    assert.equal(result.status, 23, result.stderr);
    assert.equal(result.stderr, 'native stderr\n');
    const rows = result.stdout.trim().split(/\r?\n/).map(row => {
      const i = row.indexOf('=');
      return [row.slice(0, i), Buffer.from(row.slice(i + 1), 'base64').toString('utf8')];
    });
    assert.deepEqual(rows.filter(([key]) => key === 'arg').map(([, value]) => value), args);
    assert.equal(Object.fromEntries(rows).input, 'native stdin');
  } finally { f.dispose(); }
});
