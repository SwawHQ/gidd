import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assert, copySkill, fixture, join, repo, readFileSync, write } from './support/helpers.mjs';
import { fixtureContract, templateName } from './support/task-contract.mjs';
import { readTaskContract, validateTaskContract, inspectContractRepository } from '../skills/gidd/scripts.js/shared/task-contract.mjs';
import { deliveryOperations, isPrDelivery, stepsWithCommands, usesIssuePull } from '../skills/gidd/scripts.js/shared/contract/steps.mjs';
import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';

const templatePath = (mode, direction) => join(repo, 'skills/gidd/references/contract', templateName(mode, direction) + '.toml');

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
      const contract = fixtureContract('D:/repo', mode, github ? { number: 42 } : {}, direction);
      assert.equal(validateTaskContract(contract), mode, name);
      assert.equal(usesIssuePull(contract), direction === 'pull', name);
      assert.deepEqual(deliveryOperations(contract), { merge, push }, name);
      const setup = ['gidd 021.workspace.prepare'];
      if (github) setup.unshift(direction === 'pull' ? 'gidd 021.issue.pull' : 'gidd 021.issue.push');
      const names = showCleanup => stepsWithCommands(contract, '021', { showDelivery: false, showCleanup })
        .map(step => step.command).filter(Boolean);
      assert.deepEqual(names(false), setup, name);
      assert.deepEqual(names(true), [...setup, 'gidd 021.cleanup'], name);
      const steps = stepsWithCommands(contract, '021', { showDelivery: true, showCleanup: true });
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
      assert.deepEqual(steps.map(({ command, helper, check, ...step }) => step), contract.steps.map(step => ({ ...step })));
      assert.ok(contract.steps.every(step => !Object.hasOwn(step, 'command')));
    }
  }
});

function checkStepOrder(mode, contract) {
  const f = fixture();
  try {
    const file = join(f.root, 'contract.toml');
    const read = steps => {
      write(file, stringify({ ...contract, steps }));
      return readTaskContract(file);
    };
    const steps = contract.steps;
    assert.equal(read(steps).mode, mode, 'The contract content selects the mode regardless of the filename');
    for (let i = 0; i < steps.length; i++) {
      assert.throws(() => read(steps.filter((_, n) => n !== i)),
        { message: 'task_contract_invalid', details: { field: 'steps' } });
      if (i + 1 === steps.length) continue;
      const swapped = [...steps];
      [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      assert.throws(() => read(swapped),
        { message: 'task_contract_invalid', details: { field: 'steps[' + i + '].action' } });
    }
    for (const invalid of [steps.slice(4), [...steps, steps.at(-1)]])
      assert.throws(() => read(invalid), { message: 'task_contract_invalid', details: { field: 'steps' } });
    const custom = steps.map(s => s.action === 'commit'
      ? { ...s, authorization: 'auto', before: 'Review staged changes', description: 'Commit reviewed files' } : s);
    assert.deepEqual(read(custom).contract.steps.map(s => ({ ...s })), custom.map(s => ({ ...s })));
  } finally { f.dispose(); }
}

test('publish-only fixes four steps and accepts an account without Git delivery options', () => {
  const mode = 'github-issue.publish';
  const { contract } = readTaskContract(templatePath(mode));
  contract.github.account = 'example';
  Object.assign(contract.steps[2], { authorization: 'auto', before: 'Review the Issue' });
  checkStepOrder(mode, contract);
  assert.deepEqual(deliveryOperations(contract), { merge: undefined, push: undefined });
  for (const field of [{ git: {} }, { push_from: 'target' }, { workspace: 'target' }])
    assert.throws(() => validateTaskContract({ ...contract, ...field }), /task_contract_invalid/);
});

test('github-issue.pr-create pulls an Issue and ends with review of the pushed working branch', () => {
  const mode = 'github-issue.pr-create';
  assert.equal(isPrDelivery(mode), true);
  assert.throws(() => readTaskContract(templatePath(mode)),
    { message: 'task_contract_invalid', details: { field: 'contract.github.issue.number' } });
  const contract = fixtureContract('D:/repo', mode, { number: 42 });
  checkStepOrder(mode, contract);
  assert.equal(usesIssuePull(contract), true);
  assert.deepEqual(deliveryOperations(contract), { merge: undefined, push: 'pr-source' });
  const commands = (showDelivery, prNumber) => stepsWithCommands(contract, '021', { showDelivery, showCleanup: true, prNumber })
    .map(step => step.command).filter(Boolean);
  const setup = ['gidd 021.issue.pull', 'gidd 021.workspace.prepare'];
  const delivery = [...setup, 'gidd 021.push', 'gidd 021.pr-create'];
  assert.deepEqual(commands(false), setup);
  assert.deepEqual(commands(true), [...delivery, 'gidd 021.pr-create --ready <PR#>']);
  assert.deepEqual(commands(true, 73), [...delivery, 'gidd 021.pr-create --ready 73']);
  for (const step of contract.steps.filter(s => ['pr_write', 'pr_confirm'].includes(s.action)))
    assert.match(step.description, /pr\.md/);
  contract.steps.find(s => s.action === 'pr_create').authorization = 'auto';
  assert.equal(validateTaskContract(contract), mode);
  assert.equal(contract.steps.at(-1).authorization, 'ask');
  contract.steps.at(-1).error_authorization = 'auto';
  assert.throws(() => validateTaskContract(contract), { message: 'task_contract_invalid', details: { field: 'steps[11].error_authorization' } });
});

test('only github-issue.pr-create binds an explicit upstream GitHub repository and requires both Git URLs', () => {
  const mode = 'github-issue.pr-create';
  const contract = fixtureContract('D:/repo', mode, { number: 42 });
  const invalid = (change, field) => assert.throws(() => validateTaskContract({ ...contract, ...change }),
    { message: 'task_contract_invalid', details: { field } });
  invalid({ github: { issue: { number: 42 } } }, 'github.repository');
  invalid({ github: { ...contract.github, repository: 'https://github.com/team/project' } }, 'contract.github.repository');
  const noGit = { ...contract };
  delete noGit.git;
  assert.throws(() => validateTaskContract(noGit), { message: 'task_contract_invalid', details: { field: 'git' } });
  for (const key of ['fetch_url', 'push_url']) {
    const git = { ...contract.git };
    delete git[key];
    invalid({ git }, 'git.' + key);
    invalid({ git: { ...git, [key]: 'origin' } }, 'git.' + key);
  }
  for (const [key, value] of [['merge_method', 'merge'], ['work_branch', 'main'], ['push_branch', 'main']])
    invalid({ git: { ...contract.git, [key]: value } }, 'git.' + key);
  invalid({ push_from: 'target' }, 'push_from');
  for (const other of ['github-issue.publish', ...Object.keys(cases)]) {
    const task = fixtureContract('D:/repo', other);
    task.github = { repository: contract.github.repository };
    assert.throws(() => validateTaskContract(task), /task_contract_invalid/, other);
  }
});

for (const mode of Object.keys(cases)) test(mode + ' requires the template action order when reading TOML', () => {
  const { contract } = readTaskContract(templatePath(mode));
  checkStepOrder(mode, contract);
  if (mode.startsWith('local-issue.')) {
    contract.steps[0].action = 'issue_pull';
    assert.throws(() => validateTaskContract(contract), /task_contract_invalid/);
    return;
  }
  assert.throws(() => readTaskContract(templatePath(mode, 'pull')),
    { message: 'task_contract_invalid', details: { field: 'contract.github.issue.number' } });
  const pull = fixtureContract(contract.target.repository, mode, { number: 42 }, 'pull');
  checkStepOrder(mode, pull);
  const mixed = [pull.steps[0], ...contract.steps.slice(1)];
  assert.throws(() => validateTaskContract({ ...pull, steps: mixed }),
    { message: 'task_contract_invalid', details: { field: 'steps' } });
});

test('issue_pull requires a linked Issue and its own authorization', () => {
  const pull = fixtureContract('D:/repo', 'github-issue.pr-merge', { number: 42 }, 'pull');
  const unbound = { ...pull };
  delete unbound.github;
  const invalid = (value, field) => assert.throws(() => validateTaskContract(value),
    { message: 'task_contract_invalid', details: { field } });
  invalid(unbound, 'contract.github.issue.number');
  for (const github of [{}, { issue: {} }, { issue: { number: 0 } }, { issue: { number: '42' } }])
    invalid({ ...pull, github }, 'contract.github.issue.number');
  const step = { ...pull.steps[0], authorization: 'auto', before: 'Verify the Issue', description: 'Read Issue #42' };
  const withStep = first => ({ ...pull, steps: [first, ...pull.steps.slice(1)] });
  const custom = withStep({ ...step });
  assert.equal(validateTaskContract(custom), 'github-issue.pr-merge');
  assert.deepEqual(custom.steps[0], step);
  invalid(withStep({ action: 'issue_pull' }), 'steps[0].authorization');
  invalid(withStep({ ...step, authorization: 'always' }), 'steps[0].authorization');
  invalid(withStep({ ...step, error_authorization: 'ask' }), 'steps[0].error_authorization');
  for (const key of ['before', 'description'])
    invalid(withStep({ ...step, [key]: ' ' }), 'steps[0].' + key);
});

test('a contract matching two installed delivery plans cannot select an operation', async () => {
  const f = fixture();
  try {
    const skill = join(f.root, 'gidd');
    copySkill(skill);
    const directory = join(skill, 'references/contract');
    const file = join(directory, 'schema/contract.json');
    const schema = JSON.parse(readFileSync(file, 'utf8'));
    schema.oneOf.push({ $ref: 'local-issue.merge.json' });
    write(file, JSON.stringify(schema));
    const installed = await import(pathToFileURL(join(skill, 'scripts.js/shared/task-contract.mjs')).href);
    assert.throws(() => installed.readTaskContract(join(directory, 'local-issue.merge.toml')),
      { message: 'task_contract_schema_invalid' });
  } finally { f.dispose(); }
});

test('GitHub Issue bindings require a positive number under github.issue', () => {
  const { contract } = readTaskContract(templatePath('github-issue.commit-push'));
  for (const number of [0, -1, '123']) {
    contract.github.issue = { number };
    assert.throws(() => validateTaskContract(contract), /task_contract_invalid/);
  }
  contract.github.issue = { number: 123 };
  assert.equal(validateTaskContract(contract), 'github-issue.commit-push');
  contract.issue = { number: 123 };
  assert.throws(() => validateTaskContract(contract), /task_contract_invalid/);
});

test('local-issue.merge-push requires target push and local requirements', () => {
  const { contract } = readTaskContract(templatePath('local-issue.merge-push'));
  for (const change of [{ push_from: 'work' }, { github: { issue: { number: 1 } } },
    { git: { credential_provider: 'gh' } }, { git: { merge_method: 'rebase' } }, { git: { fetch_branch: 'main' } }])
    assert.throws(() => validateTaskContract({ ...contract, ...change }), /task_contract_invalid/);
  for (const step of contract.steps.filter(item => ['direct_merge', 'push'].includes(item.action))) {
    const copy = structuredClone(contract);
    delete copy.steps.find(item => item.action === step.action).error_authorization;
    assert.throws(() => validateTaskContract(copy), /task_contract_invalid/);
  }
});

test('a saved contract can be checked after the source file changes', () => {
  const path = join(fixture().root, 'contract.toml');
  const source = readFileSync(templatePath('github-issue.commit-push'), 'utf8');
  write(path, source);
  const first = readTaskContract(path);
  const saved = JSON.parse(JSON.stringify(first.contract));
  write(path, source.replace('authorization = "ask"', 'authorization = "auto"'));
  assert.notEqual(readTaskContract(path).sha256, first.sha256);
  assert.equal(validateTaskContract(saved), 'github-issue.commit-push');
  assert.equal(saved.steps[0].authorization, 'ask');
  delete saved.steps[0].authorization;
  assert.throws(() => validateTaskContract(saved), /task_contract_invalid/);
});

test('contract contents select the plan and keep PR creation authorization independent', () => {
  const path = join(fixture().root, 'task.toml');
  for (const mode of ['github-issue.commit-push', 'github-issue.merge-push', 'github-issue.pr-merge']) {
    const source = readFileSync(templatePath(mode), 'utf8');
    write(path, source.replace(/(action = "pr_create",\s+authorization = )"ask"/, '$1"auto"'));
    const result = readTaskContract(path);
    assert.equal(result.mode, mode);
    if (mode === 'github-issue.pr-merge') {
      assert.equal(result.contract.steps.find(s => s.action === 'pr_create').authorization, 'auto');
      assert.equal(result.contract.steps.find(s => s.action === 'pr_merge').authorization, 'ask');
      for (const invalid of [source.replace('# issue.number = 123', 'issue.number = -1'),
        source.replace('action = "push"', 'action = "cleanup"'),
        source.replace(', error_authorization = "ask"', ''),
        source.replace('[git]', '[git]\npush_branch = "main"')]) {
        write(path, invalid);
        assert.throws(() => readTaskContract(path), /task_contract_invalid/);
      }
    }
  }
});

test('repository checks resolve the push destination separately from the fetch source', async () => {
  const { contract } = readTaskContract(templatePath('github-issue.commit-push'));
  contract.target.repository = fixture().root;
  const url = 'https://github.com/team/';
  const git = async (path, args) => {
    assert.equal(path, contract.target.repository);
    switch (args[0]) {
      case 'check-ref-format': return '';
      case 'worktree': return 'worktree ' + path + '\0branch refs/heads/main\0\0';
      case 'remote': return args.length === 1 ? 'origin' : url + (args.includes('--push') ? 'destination' : 'source');
      case 'config': return '';
      default: assert.fail(args);
    }
  };
  contract.git.push_url = url + 'destination';
  assert.equal((await inspectContractRepository(contract, git)).push.url, contract.git.push_url);
  contract.git.push_url = url + 'source';
  const overridden = await inspectContractRepository(contract, git);
  assert.equal(overridden.fetch.url, url + 'source');
  assert.equal(overridden.push.url, url + 'source');
  assert.equal(overridden.push.name, undefined);
  contract.git.fetch_url = url + 'upstream';
  contract.git.fetch_branch = 'trunk';
  const pinned = await inspectContractRepository(contract, git);
  assert.equal(pinned.fetch.url, url + 'upstream');
  assert.equal(pinned.fetch.branch, 'trunk');
  for (const value of ['https://secret@github.com/team/repo.git', 'ext::command', '--mirror', 'origin']) {
    contract.git.push_url = value;
    assert.throws(() => validateTaskContract(contract), e => e.details.field === 'git.push_url');
  }
  const { contract: worktree } = readTaskContract(templatePath('github-issue.merge-push'));
  worktree.target.repository = contract.target.repository;
  worktree.git.work_branch = 'a'.repeat(255) + '/' + '😀'.repeat(125);
  await inspectContractRepository(worktree, git);
});

test('only github-issue.pr-create can target an upstream branch absent from the main workspace', async () => {
  const repository = fixture().root;
  const contract = fixtureContract(repository, 'github-issue.pr-create', { number: 42 });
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
  const remote = await inspectContractRepository(contract, git);
  assert.equal(remote.fetch.branch, 'main');
  assert.equal(remote.github, 'https://github.com/team/project');
  assert.equal(remote.push.url, contract.git.push_url);
  const fork = { ...contract, github: { ...contract.github, repository: 'contributor/project' } };
  await assert.rejects(inspectContractRepository(fork, git), /delivery_repository_mismatch/);
  contract.git.fetch_branch = 'release';
  assert.equal((await inspectContractRepository(contract, git)).fetch.branch, 'release');
  const invalid = { message: 'task_contract_invalid', details: { field: 'target.branch' } };
  contract.target.branch = 'bad..ref';
  await assert.rejects(inspectContractRepository(contract, git), invalid);
  const other = fixtureContract(repository, 'github-issue.pr-merge', { number: 42 }, 'pull');
  await assert.rejects(inspectContractRepository(other, git), invalid);
});
