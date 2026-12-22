import { apiRepository } from './remote-binding.mjs';

export function issueUrl(repository, number) {
  if (repository && number) return repository + '/issues/' + number;
}

// An archived publication can have only the compact state with the same Issue URL.
export function issueKey(record) {
  if (!record?.issue) return;
  const repository = apiRepository(record.delivery?.remote);
  if (repository) return issueUrl(repository, record.issue);
  if (typeof record.issue_url === 'string' && record.issue_url.endsWith('/issues/' + record.issue))
    return record.issue_url;
}

export function sameIssue(left, right) {
  const key = issueKey(left);
  return key !== undefined && key === issueKey(right);
}
