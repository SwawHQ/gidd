import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assert, copySkill, fixture, join, repo, readFileSync, write } from './support/helpers.mjs';
import { readTaskContract, validateTaskContract, inspectContractRepository } from '../skills/gidd/scripts.js/shared/task-contract.mjs';

import { deliveryOperations, stepsWithCommands } from '../skills/gidd/scripts.js/shared/contract/steps.mjs';
import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';

const templates = join(repo, 'skills/gidd/references/contract');

const cases = {
  'local-issue.commit': [undefined, undefined],
  'local-issue.commit-push': [undefined, 'target'],
  'local-issue.merge': ['local', undefined],
  'local-issue.merge-push': ['local', 'merged-target'],
  'github-issue.commit-push': [undefined, 'target'],
  'github-issue.merge-push': ['local', 'merged-target'],
  'github-issue.pr-merge': ['pr', 'pr-source'],
};

function pullContract(contract) {
  return {
    ...contract, github: { ...contract.github, issue: { number: 42 } },
    steps: [{ action: 'issue_pull', authorization: 'ask' }, contract.steps[1], ...contract.steps.slice(3)],
  };
}

test('delivery operations and command hints agree for all supported contracts', () => {
  for (const [mode, [merge, push]] of Object.entries(cases)) {
    const { contract } = readTaskContract(join(templates, mode + '.toml'));
    assert.deepEqual(deliveryOperations(contract), { merge, push }, mode);
    const steps = stepsWithCommands(contract, '021', { showDelivery: true, showCleanup: true });
    assert.equal(steps.filter(s => s.command === 'gidd 021.merge').length, Number(Boolean(merge)), mode);
    assert.equal(steps.filter(s => s.command === 'gidd 021.push').length, Number(Boolean(push)), mode);
    assert.equal(steps.find(s => s.action === 'development').command, undefined);
    assert.equal(steps.at(-1).command, 'gidd 021.cleanup');
    assert.deepEqual(steps.map(({ command, ...step }) => step), contract.steps.map(step => ({ ...step })));
    assert.ok(contract.steps.every(step => !Object.hasOwn(step, 'command')));
  }
});

test('GitHub setup hints remain available before the delivery commands', () => {
  const { contract } = readTaskContract(join(templates, 'github-issue.pr-merge.toml'));
  const names = showCleanup => stepsWithCommands(contract, '007', { showDelivery: false, showCleanup })
    .map(step => step.command).filter(Boolean);
  const setup = ['gidd 007.issue.push', 'gidd 007.workspace.prepare'];
  assert.deepEqual(names(false), setup);
  assert.deepEqual(names(true), [...setup, 'gidd 007.cleanup']);
  const pull = stepsWithCommands(pullContract(contract), '007', { showDelivery: false, showCleanup: false });
  assert.deepEqual(pull.map(step => step.command).filter(Boolean), ['gidd 007.issue.pull', 'gidd 007.workspace.prepare']);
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

for (const mode of Object.keys(cases)) test(mode + ' requires the template action order when reading TOML', () => {
  const { contract } = readTaskContract(join(templates, mode + '.toml'));
  checkStepOrder(mode, contract);
  if (mode.startsWith('local-issue.')) {
    contract.steps[0].action = 'issue_pull';
    assert.throws(() => validateTaskContract(contract), /task_contract_invalid/);
    return;
  }
  const pull = pullContract(contract);
  checkStepOrder(mode, pull);
  assert.deepEqual(deliveryOperations(pull), deliveryOperations(contract));
  assert.equal(validateTaskContract({ ...contract, github: pull.github }), mode);
  const mixed = [pull.steps[0], ...contract.steps.slice(1)];
  assert.throws(() => validateTaskContract({ ...pull, steps: mixed }),
    { message: 'task_contract_invalid', details: { field: 'steps' } });
});

test('issue_pull requires a linked Issue and its own authorization', () => {
  const { contract } = readTaskContract(join(templates, 'github-issue.pr-merge.toml'));
  const pull = pullContract(contract);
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
  const { contract } = readTaskContract(join(templates, 'github-issue.commit-push.toml'));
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
  const { contract } = readTaskContract(join(templates, 'local-issue.merge-push.toml'));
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
  const source = readFileSync(join(templates, 'github-issue.commit-push.toml'), 'utf8');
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
    const source = readFileSync(join(templates, mode + '.toml'), 'utf8');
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
  const { contract } = readTaskContract(join(templates, 'github-issue.commit-push.toml'));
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
  await assert.rejects(inspectContractRepository(contract, git), e => e.details.field === 'git.push_url');
  const { contract: worktree } = readTaskContract(join(templates, 'github-issue.merge-push.toml'));
  worktree.target.repository = contract.target.repository;
  worktree.git.work_branch = 'a'.repeat(255) + '/' + '😀'.repeat(125);
  await inspectContractRepository(worktree, git);
});
