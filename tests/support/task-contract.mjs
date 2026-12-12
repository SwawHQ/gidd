import { readTaskContract } from '../../skills/gidd/scripts.js/shared/task-contract.mjs';
import { fileURLToPath } from 'node:url';

export function fixtureContract(repository, mode = 'github-issue.commit-push', issue = { title: 'Fixture', body: 'Acceptance' }) {
  const path = new URL('../../skills/gidd/references/contract/' + mode + '.toml', import.meta.url);
  const { contract } = readTaskContract(fileURLToPath(path));
  contract.target.repository = repository;
  if (issue.number !== undefined) contract.github.issue = { number: issue.number };
  return JSON.parse(JSON.stringify(contract));
}
