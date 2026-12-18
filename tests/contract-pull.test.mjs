import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { parse, stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';
import { existsSync, unlinkSync } from 'node:fs';
import { test } from 'node:test';
import { assert, join, readFileSync, write, ok } from './support/helpers.mjs';
import { installation, taskCli } from './support/issue-task.mjs';
import { fixtureContract } from './support/task-contract.mjs';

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
    changed.git.push_url = 'https://github.com/test/other.git';
    write(draft.contract_path, stringify(changed));
    s.control.calls.length = 0;
    for (const action of ['issue.check', 'steps'])
      await assert.rejects(s.invoke(action, [draft.task]), /issue_binding_mismatch/);
    changed.git.push_url = 'git@github.com:Test/Repo.git';
    write(draft.contract_path, stringify(changed));
    assert.equal((await s.invoke('issue.check', [draft.task])).issue_sync.local_changed, false);
    assert.ok(!s.control.calls.some(args => ['auth', 'api'].includes(args[0]) || args.includes('ls-remote')));
    delete changed.git.push_url;
    changed.github.issue.number = 2;
    for (const field of ['number', 'repository']) {
      write(draft.contract_path, field === 'number' ? stringify(changed) : original);
      if (field === 'repository') s.native(['remote', 'set-url', 'origin', 'https://github.com/test/other.git']);
      s.control.calls.length = 0;
      const report = diagnose();
      assert.equal(report.status, 'needs_attention', field);
      assert.equal(report.checks[0].details.code, 'issue_binding_mismatch');
      for (const action of ['gh.auth', 'issue.compare', 'issue.pull', 'workspace.prepare'])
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
    const template = join(cli('task.contract.helper').contract_template_directory, 'github-issue.pull.pr-merge.toml');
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
    assert.equal((await invoke('issue.compare', '--sync')).issue_sync.status, 'synchronized');
    const published = baseline(), copy = readFileSync(draft.issue_path);
    switchToPull(draft);
    assert.equal((await invoke('steps')).issue_sync.status, 'unverified');
    const equal = (await invoke('issue.compare')).issue_sync;
    assert.equal(equal.status, 'equal');
    assert.match(equal.hint, /issue_pull.*gidd 001\.issue\.pull/);
    assert.doesNotMatch(equal.hint, /--sync/);
    for (const [action, ...args] of [['workspace.prepare'], ['issue.compare', '--sync']])
      await assert.rejects(invoke(action, ...args), { message: 'issue_pull_required', details: { next: 'gidd 001.issue.pull' } });
    assert.deepEqual(baseline(), published);

    assert.equal((await invoke('issue.pull')).issue_sync.status, 'equal');
    assert.deepEqual(baseline(), { ...published, pulled: true });
    assert.deepEqual(readFileSync(draft.issue_path), copy);
    assert.equal((await invoke('steps')).issue_sync.status, 'cached');
    s.control.issues.get(1).body = 'Updated after the first pull';
    assert.equal((await invoke('issue.compare', '--sync')).issue_sync.status, 'synchronized');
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

    assert.match((await invoke('steps')).hint, /gidd 001\.issue\.compare/);
    const equal = (await invoke('issue.compare')).issue_sync;
    assert.equal(equal.status, 'equal');
    assert.match(equal.hint, /issue_pull.*gidd 001\.issue\.compare --sync/);
    assert.equal(equal.next, undefined);
    assert.deepEqual(readFileSync(state), before);
    await assert.rejects(invoke('workspace.prepare'), /issue_pull_required/);

    const refreshed = (await invoke('issue.compare', '--sync')).issue_sync;
    assert.equal(refreshed.status, 'equal');
    assert.doesNotMatch(refreshed.hint, /--sync/);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), text);
    assert.equal((await invoke('issue.compare')).issue_sync.hint, undefined);
    assert.doesNotMatch((await invoke('steps')).hint, /\.issue\.compare/);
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
    const offline = await s.invoke('issue.check', [draft.task]);
    const helper = await s.invoke('issue.helper', [draft.task]);
    s.control.intercept = null;
    assert.deepEqual(ghCalls, []);
    assert.equal(issue_format, undefined);
    assert.equal(offline.format.template, true);
    assert.equal(offline.hint, hint);
    assert.equal(helper.issue_template_path, undefined);
    assert.match(helper.hint, /issue_pull.*issue_confirm/);
    assert.equal(steps[1].check, 'gidd 001.issue.check');
    assert.match(hint, /issue_pull.*before.*auto.*gidd 001\.issue\.pull/);
    assert.equal(next, undefined);
    assert.deepEqual(issue_sync, { status: 'unverified', number: 1 });
    assert.deepEqual(files(), before);
    assert.deepEqual(steps.map(({ command, helper, check, ...step }) => step), draft.steps);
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
    await assert.rejects(s.invoke('issue.compare', [draft.task, '--sync']), { message: 'issue_pull_required' });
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
    await assert.rejects(invoke('issue.compare', '--sync'), missingBody);
    await assert.rejects(invoke('workspace.prepare'), missingBody);
    assert.deepEqual(snapshot(), template);

    remote.body = original;
    assert.equal((await invoke('issue.compare', '--sync')).issue_sync.status, 'synchronized');
    const valid = snapshot();
    remote.body = null;
    const check = (await invoke('issue.compare')).issue_sync;
    assert.equal(check.status, 'remote_changed');
    assert.deepEqual(snapshot(), valid);
    await assert.rejects(invoke('issue.compare', '--sync'), missingBody);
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
    const check = (await invoke('issue.compare')).issue_sync;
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
    await assert.rejects(invoke('issue.compare', '--sync'), missingBody);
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
    const { format, hint } = await s.invoke('issue.check', [draft.task]);
    assert.equal(format.valid, false);
    assert.match(hint, /GitHub Issue (body|正文)/);
    assert.match(hint, /gidd 001\.issue\.pull/);
    await assert.rejects(s.invoke('workspace.prepare', [draft.task]), /issue_body_required/);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    assert.equal((await s.invoke('issue.pull', [draft.task])).issue_sync.status, 'pulled');
    assert.equal((await s.invoke('issue.check', [draft.task])).format.valid, true);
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
    assert.doesNotMatch((await steps()).hint, /\.issue\.compare/);
    write(draft.issue_path, edited);
    const statePath = join(draft.directory, 'state.json'), before = readFileSync(statePath);
    const plan = await steps();
    assert.equal(plan.issue_sync.status, 'cached');
    const offline = await s.invoke('issue.check', [draft.task]);
    assert.equal(offline.format.valid, true);
    assert.equal(offline.issue_sync.local_changed, true);
    assert.equal(offline.hint, plan.hint);
    assert.match(plan.hint, /issue\.md.*gidd 001\.issue\.compare/);
    assert.doesNotMatch(plan.hint, /issue_confirm|\.issue\.push/);
    assert.equal(plan.next, undefined);
    assert.equal(plan.baseline, undefined);
    assert.deepEqual(readFileSync(statePath), before);
    assert.equal(readFileSync(draft.issue_path, 'utf8'), edited);
    assert.ok(!s.control.calls.some(args => args.includes('api')));
    await assert.rejects(s.invoke('workspace.prepare', [draft.task]), { message: 'issue_pull_required' });
    const check = await s.invoke('issue.compare', [draft.task]);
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
    assert.equal((await invoke('issue.compare')).issue_sync.status, 'remote_changed');
    assert.deepEqual(snapshot(), before);
    assert.equal((await invoke('issue.compare', '--sync')).issue_sync.status, 'synchronized');
    assert.match(readFileSync(draft.issue_path, 'utf8'), /Changed after workspace preparation/);
    assert.equal((await invoke('issue.compare')).issue_sync.status, 'equal');
    await assert.rejects(invoke('issue.push'), { message: 'delivery_not_applicable' });
  } finally { await s.dispose(); }
});
