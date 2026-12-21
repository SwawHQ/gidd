import { readFileSync } from 'node:fs';
import { parse } from '../../skills/gidd/scripts.js/vendor/toml.mjs';

export function templateName(mode, direction = 'publish') {
  if (mode === 'github-issue.publish') return mode;
  if (mode === 'github-issue.pr-create') return 'github-issue.pull.pr-create';
  return mode.replace('github-issue.', 'github-issue.' + direction + '.');
}

export function fixtureFlow(repository, mode = 'github-issue.commit-push', issue = {}, direction = 'publish') {
  const path = new URL('../../skills/gidd/references/flow/' + templateName(mode, direction) + '.toml', import.meta.url);
  // Fill the template before validation. Pull flows require an explicit Issue number.
  const flow = parse(readFileSync(path, 'utf8'));
  flow.target.repository = repository;
  if (issue.number !== undefined) flow.github.issue = { number: issue.number };
  return JSON.parse(JSON.stringify(flow));
}
