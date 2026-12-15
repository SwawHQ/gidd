// The push repository is already canonical. A publication being archived
// can have only the compact state, which retains the same Issue URL.
export function issueKey(record) {
  if (!record?.issue) return;
  const repository = record.delivery?.remote?.push?.repository;
  if (repository) return repository + '/issues/' + record.issue;
  if (typeof record.issue_url === 'string' && record.issue_url.endsWith('/issues/' + record.issue))
    return record.issue_url;
}

export function sameIssue(left, right) {
  const key = issueKey(left);
  return key !== undefined && key === issueKey(right);
}
