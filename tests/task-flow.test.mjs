import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assert, copySkill, fixture, join, repo, readFileSync, write } from './support/helpers.mjs';
import { fixtureFlow, templateName } from './support/task-flow.mjs';
import { readTaskFlow, validateTaskFlow, inspectFlowRepository } from '../skills/gidd/scripts.js/shared/task-flow.mjs';
import { deliveryOperations, isPrDelivery, stepsWithCommands, usesIssuePull } from '../skills/gidd/scripts.js/shared/flow/steps.mjs';
import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';

const templatePath = (mode, direction) => join(repo, 'skills/gidd/references/flow', templateName(mode, direction) + '.toml');

const cases = {
  'local-issue.commit': [undefined, undefined],
  'local-issue.commit-push': [undefined, 'target'],
  'local-issue.merge': ['local', undefined],
  'local-issue.merge-push': ['local', 'merged-target'],
  'github-issue.commit-push': [undefined, 'target'],
  'github-issue.merge-push': ['local', 'merged-target'],
  'github-issue.pr-merge': ['pr', 'pr-source'],
};

test('delivery and command hints follow the template direction even with a linked Issue', () => {
  for (const [mode, [merge, push]] of Object.entries(cases)) {
    const github = mode.startsWith('github-issue.');
    assert.equal(isPrDelivery(mode), mode === 'github-issue.pr-merge');
    for (const direction of github ? ['publish', 'pull'] : ['local']) {
      const name = templateName(mode, direction);
      const flow = fixtureFlow('D:/repo', mode, github ? { number: 42 } : {}, direction);
      assert.equal(validateTaskFlow(flow), mode, name);
      assert.equal(usesIssuePull(flow), direction === 'pull', name);
      assert.deepEqual(deliveryOperations(flow), { merge, push }, name);
      const setup = ['gidd 021.workspace.prepare'];
      if (github) setup.unshift(direction === 'pull' ? 'gidd 021.issue.pull' : 'gidd 021.issue.push');
      const names = showCleanup => stepsWithCommands(flow, '021', { showDelivery: false, showCleanup })
        .map(step => step.command).filter(Boolean);
      assert.deepEqual(names(false), setup, name);
      assert.deepEqual(names(true), [...setup, 'gidd 021.cleanup'], name);
      const steps = stepsWithCommands(flow, '021', { showDelivery: true, showCleanup: true });
      assert.equal(steps[0].helper, direction === 'pull' ? undefined : 'gidd 021.issue.helper', name);
      assert.equal(steps[1].check, 'gidd 021.issue.check', name);
      const commands = [...setup];
      if (merge === 'local') commands.push('gidd 021.merge');
      if (push) commands.push('gidd 021.push');
      if (merge === 'pr') commands.push('gidd 021.pr-create', 'gidd 021.merge', 'gidd 021.target-sync');
      if (github) commands.push('gidd 021.close-issue');
      assert.deepEqual(steps.map(step => step.command).filter(Boolean), [...commands, 'gidd 021.cleanup'], name);
      assert.equal(steps.find(s => s.action === 'development').command, undefined);
      assert.equal(steps.at(-1).command, 'gidd 021.cleanup');
      assert.deepEqual(steps.map(({ command, helper, check, ...step }) => step), flow.steps.map(step => ({ ...step })));
      assert.ok(flow.steps.every(step => !Object.hasOwn(step, 'command')));
    }
  }
});

function checkStepOrder(mode, flow) {
  const f = fixture();
  try {
    const file = join(f.root, 'flow.toml');
    const read = steps => {
      write(file, stringify({ ...flow, steps }));
      return readTaskFlow(file);
    };
    const steps = flow.steps;
    assert.equal(read(steps).mode, mode, 'The flow content selects the mode regardless of the filename');
    for (let i = 0; i < steps.length; i++) {
      assert.throws(() => read(steps.filter((_, n) => n !== i)),
        { message: 'task_flow_invalid', details: { field: 'steps' } });
      if (i + 1 === steps.length) continue;
      const swapped = [...steps];
      [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      assert.throws(() => read(swapped),
        { message: 'task_flow_invalid', details: { field: 'steps[' + i + '].action' } });
    }
    for (const invalid of [steps.slice(4), [...steps, steps.at(-1)]])
      assert.throws(() => read(invalid), { message: 'task_flow_invalid', details: { field: 'steps' } });
    const custom = steps.map(s => s.action === 'commit'
      ? { ...s, authorization: 'auto', before: 'Review staged changes', description: 'Commit reviewed files' } : s);
    assert.deepEqual(read(custom).flow.steps.map(s => ({ ...s })), custom.map(s => ({ ...s })));
  } finally { f.dispose(); }
}

test('publish-only fixes four steps and accepts an account without Git delivery options', () => {
  const mode = 'github-issue.publish';
  const { flow } = readTaskFlow(templatePath(mode));
  flow.github.account = 'example';
  flow.github.repository = 'team/project';
  assert.equal(validateTaskFlow(flow), mode);
  assert.throws(() => validateTaskFlow({ ...flow, target: { ...flow.target, branch: 'main' } }), /task_flow_invalid/);
  Object.assign(flow.steps[2], { authorization: 'auto', before: 'Review the Issue' });
  checkStepOrder(mode, flow);
  assert.deepEqual(deliveryOperations(flow), { merge: undefined, push: undefined });
  for (const field of [{ git: {} }, { push_from: 'target' }, { workspace: 'target' }])
    assert.throws(() => validateTaskFlow({ ...flow, ...field }), /task_flow_invalid/);
});

test('github-issue.pr-create pulls an Issue and ends with review of the pushed working branch', () => {
  const mode = 'github-issue.pr-create';
  assert.equal(isPrDelivery(mode), true);
  assert.throws(() => readTaskFlow(templatePath(mode)),
    { message: 'task_flow_invalid', details: { field: 'flow.github.issue.number' } });
  const flow = fixtureFlow('D:/repo', mode, { number: 42 });
  checkStepOrder(mode, flow);
  assert.equal(usesIssuePull(flow), true);
  assert.deepEqual(deliveryOperations(flow), { merge: undefined, push: 'pr-source' });
  const commands = (showDelivery, prNumber) => stepsWithCommands(flow, '021', { showDelivery, showCleanup: true, prNumber })
    .map(step => step.command).filter(Boolean);
  const setup = ['gidd 021.issue.pull', 'gidd 021.workspace.prepare'];
  const delivery = [...setup, 'gidd 021.push', 'gidd 021.pr-create'];
  assert.deepEqual(commands(false), setup);
  assert.deepEqual(commands(true), [...delivery, 'gidd 021.pr-create --ready <PR#>']);
  assert.deepEqual(commands(true, 73), [...delivery, 'gidd 021.pr-create --ready 73']);
  for (const step of flow.steps.filter(s => ['pr_write', 'pr_confirm'].includes(s.action)))
    assert.match(step.description, /pr\.md/);
  flow.steps.find(s => s.action === 'pr_create').authorization = 'auto';
  assert.equal(validateTaskFlow(flow), mode);
  assert.equal(flow.steps.at(-1).authorization, 'ask');
  flow.steps.at(-1).error_authorization = 'auto';
  assert.throws(() => validateTaskFlow(flow), { message: 'task_flow_invalid', details: { field: 'steps[11].error_authorization' } });
});

test('only github-issue.pr-create binds an explicit upstream GitHub repository for development', () => {
  const mode = 'github-issue.pr-create';
  const flow = fixtureFlow('D:/repo', mode, { number: 42 });
  const invalid = (change, field) => assert.throws(() => validateTaskFlow({ ...flow, ...change }),
    { message: 'task_flow_invalid', details: { field } });
  invalid({ github: { issue: { number: 42 } } }, 'github.repository');
  invalid({ github: { ...flow.github, repository: 'https://github.com/team/project' } }, 'flow.github.repository');
  const noGit = { ...flow };
  delete noGit.git;
  assert.throws(() => validateTaskFlow(noGit), { message: 'task_flow_invalid', details: { field: 'git' } });
  for (const key of ['fetch_url', 'push_url']) {
    const git = { ...flow.git };
    delete git[key];
    invalid({ git }, 'git.' + key);
    invalid({ git: { ...git, [key]: 'origin' } }, 'git.' + key);
  }
  for (const [key, value] of [['merge_method', 'merge'], ['work_branch', 'main'], ['push_branch', 'main']])
    invalid({ git: { ...flow.git, [key]: value } }, 'git.' + key);
  invalid({ push_from: 'target' }, 'push_from');
  for (const other of Object.keys(cases)) {
    const task = fixtureFlow('D:/repo', other);
    task.github = { repository: flow.github.repository };
    assert.throws(() => validateTaskFlow(task), /task_flow_invalid/, other);
  }
});

for (const mode of Object.keys(cases)) test(mode + ' requires the template action order when reading TOML', () => {
  const { flow } = readTaskFlow(templatePath(mode));
  checkStepOrder(mode, flow);
  if (mode.startsWith('local-issue.')) {
    flow.steps[0].action = 'issue_pull';
    assert.throws(() => validateTaskFlow(flow), /task_flow_invalid/);
    return;
  }
  assert.throws(() => readTaskFlow(templatePath(mode, 'pull')),
    { message: 'task_flow_invalid', details: { field: 'flow.github.issue.number' } });
  const pull = fixtureFlow(flow.target.repository, mode, { number: 42 }, 'pull');
  checkStepOrder(mode, pull);
  const mixed = [pull.steps[0], ...flow.steps.slice(1)];
  assert.throws(() => validateTaskFlow({ ...pull, steps: mixed }),
    { message: 'task_flow_invalid', details: { field: 'steps' } });
});

test('issue_pull requires a linked Issue and its own authorization', () => {
  const pull = fixtureFlow('D:/repo', 'github-issue.pr-merge', { number: 42 }, 'pull');
  const unbound = { ...pull };
  delete unbound.github;
  const invalid = (value, field) => assert.throws(() => validateTaskFlow(value),
    { message: 'task_flow_invalid', details: { field } });
  invalid(unbound, 'flow.github.issue.number');
  for (const github of [{}, { issue: {} }, { issue: { number: 0 } }, { issue: { number: '42' } }])
    invalid({ ...pull, github }, 'flow.github.issue.number');
  const step = { ...pull.steps[0], authorization: 'auto', before: 'Verify the Issue', description: 'Read Issue #42' };
  const withStep = first => ({ ...pull, steps: [first, ...pull.steps.slice(1)] });
  const custom = withStep({ ...step });
  assert.equal(validateTaskFlow(custom), 'github-issue.pr-merge');
  assert.deepEqual(custom.steps[0], step);
  invalid(withStep({ action: 'issue_pull' }), 'steps[0].authorization');
  invalid(withStep({ ...step, authorization: 'always' }), 'steps[0].authorization');
  invalid(withStep({ ...step, error_authorization: 'ask' }), 'steps[0].error_authorization');
  for (const key of ['before', 'description'])
    invalid(withStep({ ...step, [key]: ' ' }), 'steps[0].' + key);
});

test('a flow matching two installed delivery plans cannot select an operation', async () => {
  const f = fixture();
  try {
    const skill = join(f.root, 'gidd');
    copySkill(skill);
    const directory = join(skill, 'references/flow');
    const file = join(directory, 'schema/flow.json');
    const schema = JSON.parse(readFileSync(file, 'utf8'));
    schema.oneOf.push({ $ref: 'local-issue.merge.json' });
    write(file, JSON.stringify(schema));
    const installed = await import(pathToFileURL(join(skill, 'scripts.js/shared/task-flow.mjs')).href);
    assert.throws(() => installed.readTaskFlow(join(directory, 'local-issue.merge.toml')),
      { message: 'task_flow_schema_invalid' });
  } finally { f.dispose(); }
});

test('GitHub Issue bindings require a positive number under github.issue', () => {
  const { flow } = readTaskFlow(templatePath('github-issue.commit-push'));
  for (const number of [0, -1, '123']) {
    flow.github.issue = { number };
    assert.throws(() => validateTaskFlow(flow), /task_flow_invalid/);
  }
  flow.github.issue = { number: 123 };
  assert.equal(validateTaskFlow(flow), 'github-issue.commit-push');
  flow.issue = { number: 123 };
  assert.throws(() => validateTaskFlow(flow), /task_flow_invalid/);
});

test('local-issue.merge-push requires target push and local requirements', () => {
  const { flow } = readTaskFlow(templatePath('local-issue.merge-push'));
  for (const change of [{ push_from: 'work' }, { github: { issue: { number: 1 } } },
    { git: { credential_provider: 'gh' } }, { git: { merge_method: 'rebase' } }, { git: { fetch_branch: 'main' } }])
    assert.throws(() => validateTaskFlow({ ...flow, ...change }), /task_flow_invalid/);
  for (const step of flow.steps.filter(item => ['direct_merge', 'push'].includes(item.action))) {
    const copy = structuredClone(flow);
    delete copy.steps.find(item => item.action === step.action).error_authorization;
    assert.throws(() => validateTaskFlow(copy), /task_flow_invalid/);
  }
});

test('a saved flow can be checked after the source file changes', () => {
  const path = join(fixture().root, 'flow.toml');
  const source = readFileSync(templatePath('github-issue.commit-push'), 'utf8');
  write(path, source);
  const first = readTaskFlow(path);
  const saved = JSON.parse(JSON.stringify(first.flow));
  write(path, source.replace('authorization = "ask"', 'authorization = "auto"'));
  assert.notEqual(readTaskFlow(path).sha256, first.sha256);
  assert.equal(validateTaskFlow(saved), 'github-issue.commit-push');
  assert.equal(saved.steps[0].authorization, 'ask');
  delete saved.steps[0].authorization;
  assert.throws(() => validateTaskFlow(saved), /task_flow_invalid/);
});

test('flow contents select the plan and keep PR creation authorization independent', () => {
  const path = join(fixture().root, 'task.toml');
  for (const mode of ['github-issue.commit-push', 'github-issue.merge-push', 'github-issue.pr-merge']) {
    const source = readFileSync(templatePath(mode), 'utf8');
    write(path, source.replace(/(action = "pr_create",\s+authorization = )"ask"/, '$1"auto"'));
    const result = readTaskFlow(path);
    assert.equal(result.mode, mode);
    if (mode === 'github-issue.pr-merge') {
      assert.equal(result.flow.steps.find(s => s.action === 'pr_create').authorization, 'auto');
      assert.equal(result.flow.steps.find(s => s.action === 'pr_merge').authorization, 'ask');
      for (const invalid of [source.replace('# issue.number = 123', 'issue.number = -1'),
        source.replace('action = "push"', 'action = "cleanup"'),
        source.replace(', error_authorization = "ask"', ''),
        source.replace('[git]', '[git]\npush_branch = "main"')]) {
        write(path, invalid);
        assert.throws(() => readTaskFlow(path), /task_flow_invalid/);
      }
    }
  }
});

test('repository checks resolve the push destination separately from the fetch source', async () => {
  const { flow } = readTaskFlow(templatePath('github-issue.commit-push'));
  flow.target.repository = fixture().root;
  const url = 'https://github.com/team/';
  const git = async (path, args) => {
    assert.equal(path, flow.target.repository);
    switch (args[0]) {
      case 'check-ref-format': return '';
      case 'worktree': return 'worktree ' + path + '\0branch refs/heads/main\0\0';
      case 'remote': return args.length === 1 ? 'origin' : url + (args.includes('--push') ? 'destination' : 'source');
      case 'config': return '';
      default: assert.fail(args);
    }
  };
  flow.git.push_url = url + 'destination';
  assert.equal((await inspectFlowRepository(flow, git)).push.url, flow.git.push_url);
  flow.git.push_url = url + 'source';
  const overridden = await inspectFlowRepository(flow, git);
  assert.equal(overridden.fetch.url, url + 'source');
  assert.equal(overridden.push.url, url + 'source');
  assert.equal(overridden.push.name, undefined);
  flow.git.fetch_url = url + 'upstream';
  flow.git.fetch_branch = 'trunk';
  const pinned = await inspectFlowRepository(flow, git);
  assert.equal(pinned.fetch.url, url + 'upstream');
  assert.equal(pinned.fetch.branch, 'trunk');
  for (const value of ['https://secret@github.com/team/repo.git', 'ext::command', '--mirror', 'origin']) {
    flow.git.push_url = value;
    assert.throws(() => validateTaskFlow(flow), e => e.details.field === 'git.push_url');
  }
  const { flow: worktree } = readTaskFlow(templatePath('github-issue.merge-push'));
  worktree.target.repository = flow.target.repository;
  worktree.git.work_branch = 'a'.repeat(255) + '/' + '😀'.repeat(125);
  await inspectFlowRepository(worktree, git);
});

test('only github-issue.pr-create can target an upstream branch absent from the main workspace', async () => {
  const repository = fixture().root;
  const flow = fixtureFlow(repository, 'github-issue.pr-create', { number: 42 });
  const git = async (path, args) => {
    assert.equal(path, repository);
    switch (args[0]) {
      case 'worktree': return 'worktree ' + path + '\0branch refs/heads/contributor\0\0';
      case 'remote': return '';
      case 'config': return 'branch.main.merge\nrefs/heads/other\0';
      case 'check-ref-format':
        if (args[1].includes('..')) throw new Error('invalid ref');
        return '';
      default: assert.fail(args);
    }
  };
  const remote = await inspectFlowRepository(flow, git);
  assert.equal(remote.fetch.branch, 'main');
  assert.equal(remote.github, 'https://github.com/team/project');
  assert.equal(remote.push.url, flow.git.push_url);
  const fork = { ...flow, github: { ...flow.github, repository: 'contributor/project' } };
  await assert.rejects(inspectFlowRepository(fork, git), /delivery_repository_mismatch/);
  flow.git.fetch_branch = 'release';
  assert.equal((await inspectFlowRepository(flow, git)).fetch.branch, 'release');
  const invalid = { message: 'task_flow_invalid', details: { field: 'target.branch' } };
  flow.target.branch = 'bad..ref';
  await assert.rejects(inspectFlowRepository(flow, git), invalid);
  const other = fixtureFlow(repository, 'github-issue.pr-merge', { number: 42 }, 'pull');
  await assert.rejects(inspectFlowRepository(other, git), invalid);
});
