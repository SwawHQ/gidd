import { test } from 'node:test';
import { assert, fixture, join, repo, readFileSync, write } from './support/helpers.mjs';
import { readTaskContract, validateTaskContract, inspectContractRepository } from '../skills/gidd/scripts.js/shared/task-contract.mjs';

import { stringify } from '../skills/gidd/scripts.js/vendor/toml.mjs';

const templates = join(repo, 'skills/gidd/references/contract');

for (const mode of ['github-issue.commit-push', 'github-issue.merge-push', 'github-issue.pr-merge', 'local-issue.commit', 'local-issue.commit-push', 'local-issue.merge']) test(mode + ' requires the template action order when reading TOML', () => {
  const f = fixture();
  try {
    const file = join(f.root, 'contract.toml');
    const { contract } = readTaskContract(join(templates, mode + '.toml'));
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
