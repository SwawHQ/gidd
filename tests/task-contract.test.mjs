import { test } from 'node:test';
import { assert, fixture, join, repo, readFileSync, write } from './support/helpers.mjs';
import { readTaskContract, validateTaskContract, inspectContractRepository } from '../skills/gidd/scripts.js/shared/task-contract.mjs';

const templates = join(repo, 'skills/gidd/references/contract');

test('Issue titles require visible text and allow full-width spaces around it', () => {
  const { contract } = readTaskContract(join(templates, 'direct-commit.toml'));
  for (const title of ['\u3000', '\u00a0 \u3000']) {
    contract.issue.title = title;
    assert.throws(() => validateTaskContract(contract), { message: 'task_contract_invalid', details: { field: 'issue.title' } });
  }
  contract.issue.title = '\u3000修复标题\u3000';
  assert.equal(validateTaskContract(contract), 'direct-commit');
});

test('a saved contract can be checked after the source file changes', () => {
  const path = join(fixture().root, 'contract.toml');
  const source = readFileSync(join(templates, 'direct-commit.toml'), 'utf8');
  write(path, source);
  const first = readTaskContract(path);
  const saved = JSON.parse(JSON.stringify(first.contract));
  write(path, source.replace('authorization = "ask"', 'authorization = "auto"'));
  assert.notEqual(readTaskContract(path).sha256, first.sha256);
  assert.equal(validateTaskContract(saved), 'direct-commit');
  assert.equal(saved.steps[0].authorization, 'ask');
  delete saved.steps[0].authorization;
  assert.throws(() => validateTaskContract(saved), /task_contract_invalid/);
});

test('contract contents select the plan and keep PR creation authorization independent', () => {
  const path = join(fixture().root, 'task.toml');
  for (const mode of ['direct-commit', 'direct-merge', 'pr-merge']) {
    const source = readFileSync(join(templates, mode + '.toml'), 'utf8');
    write(path, source.replace(/(action = "pr_create",\s+authorization = )"ask"/, '$1"auto"'));
    const result = readTaskContract(path);
    assert.equal(result.mode, mode);
    if (mode === 'pr-merge') {
      assert.equal(result.contract.steps.find(s => s.action === 'pr_create').authorization, 'auto');
      assert.equal(result.contract.steps.find(s => s.action === 'pr_merge').authorization, 'ask');
      for (const invalid of [source.replace('# number = 123', 'number = 123'),
        source.replace('action = "push"', 'action = "cleanup"'),
        source.replace(', error_authorization = "ask"', ''),
        source.replace('# push_branch  = "review/task"', 'push_branch = "main"')]) {
        write(path, invalid);
        assert.throws(() => readTaskContract(path), /task_contract_invalid/);
      }
    }
  }
});

test('repository checks resolve the push destination separately from the fetch source', async () => {
  const { contract } = readTaskContract(join(templates, 'direct-commit.toml'));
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
  const { contract: worktree } = readTaskContract(join(templates, 'direct-merge.toml'));
  worktree.target.repository = contract.target.repository;
  worktree.git.work_branch = 'a'.repeat(255) + '/' + '😀'.repeat(125);
  await inspectContractRepository(worktree, git);
});
