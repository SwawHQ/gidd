import { readTaskContract } from '../../skills/gidd/scripts.js/shared/task-contract.mjs';
import { fileURLToPath } from 'node:url';

export function fixtureContract(repository, mode = 'direct-commit', issue = { title: 'Fixture', body: 'Acceptance' }) {
  const path = new URL('../../skills/gidd/references/contract/' + mode + '.toml', import.meta.url);
  const { contract } = readTaskContract(fileURLToPath(path));
  contract.target.repository = repository;
  contract.issue = issue;
  return JSON.parse(JSON.stringify(contract));
}
