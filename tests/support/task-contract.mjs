import { readFileSync } from 'node:fs';
import { parse } from '../../skills/gidd/scripts.js/vendor/toml.mjs';

export function templateName(mode, direction = 'publish') {
  if (mode === 'github-issue.publish') return mode;
  if (mode === 'github-issue.pr-create') return 'github-issue.pull.pr-create';
  return mode.replace('github-issue.', 'github-issue.' + direction + '.');
}

export function fixtureContract(repository, mode = 'github-issue.commit-push', issue = {}, direction = 'publish') {
  const path = new URL('../../skills/gidd/references/contract/' + templateName(mode, direction) + '.toml', import.meta.url);
  // Fill the template before validation. Pull contracts require an explicit Issue number.
  const contract = parse(readFileSync(path, 'utf8'));
  contract.target.repository = repository;
  if (issue.number !== undefined) contract.github.issue = { number: issue.number };
  return JSON.parse(JSON.stringify(contract));
}
