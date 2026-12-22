import { issueUrl } from './issue-identity.mjs';

const fail = reason => { throw new Error(reason); };
export const issueNumber = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
export const validCloseReason = value => value === 'completed' || value === 'not_planned';
export const closeIssueRetry = (id, reason) => id + '.close-issue' + (reason === 'not_planned' ? ' --reason not_planned' : '');

function parseIssue(text, target, number) {
  let issue;
  try { issue = JSON.parse(text); } catch { fail('issue_response_invalid'); }
  if (!issue || issue.number !== number || Object.hasOwn(issue, 'pull_request') || !['open', 'closed'].includes(issue.state) ||
      typeof issue.html_url !== 'string' || issue.html_url.toLowerCase() !== issueUrl(target.repository, number)?.toLowerCase())
    fail('issue_response_invalid');
  return issue;
}

async function fetchIssue(connection, number) {
  const { target } = connection, repository = new URL(target.repository).pathname.slice(1);
  const text = await connection.call('gh', ['api', '--hostname', target.hostname, '--method', 'GET', `repos/${repository}/issues/${number}`]);
  return parseIssue(text, target, number);
}

export async function createIssue(connection, title, body, { beforeWrite = async () => {}, document = false } = {}) {
  const { target } = connection, repository = new URL(target.repository).pathname.slice(1);
  await connection.verifyRemote();
  await beforeWrite();
  // JSON over stdin preserves body text and avoids the Windows command-line
  // length limit. Do not retry POST: a lost response can hide a created Issue.
  let text;
  try {
    text = await connection.call('gh', ['api', '--hostname', target.hostname, '--method', 'POST',
      '--input', '-', `repos/${repository}/issues`], undefined, JSON.stringify({ title, body }));
  } catch (cause) { throw new Error('issue_creation_unconfirmed', { cause }); }
  let number;
  try { number = JSON.parse(text)?.number; } catch { fail('issue_creation_unconfirmed'); }
  if (!Number.isSafeInteger(number) || number <= 0) fail('issue_creation_unconfirmed');
  let issue;
  try { issue = parseIssue(text, target, number); } catch { fail('issue_creation_unconfirmed'); }
  return document ? { number, state: issue.state, title: issue.title, body: issue.body } : { number };
}

export async function patchIssue(connection, number, patch) {
  const { target } = connection, repository = new URL(target.repository).pathname.slice(1);
  await connection.call('gh', ['api', '--hostname', target.hostname, '--method', 'PATCH',
    '--input', '-', `repos/${repository}/issues/${number}`], undefined, JSON.stringify(patch));
}

export async function readIssue(connection, number, { document = false, author = false } = {}) {
  const issue = await fetchIssue(connection, number);
  if (document && (typeof issue.title !== 'string' || !issue.title.trim() || /[\r\n]/.test(issue.title) ||
      issue.body != null && typeof issue.body !== 'string')) fail('issue_response_invalid');
  return { number, state: issue.state, ...(document ? { title: issue.title, body: issue.body ?? '' } : {}),
    ...(author && { author: issue.user?.login }) };
}

const nodeId = value => typeof value === 'string' && !!value && value.length <= 512;
const linksQuery = `query($issue:ID!) {
  node(id:$issue) { ... on Issue { id number url
    closedByPullRequestsReferences(first:100,includeClosedPrs:true) {
      nodes { id number url } pageInfo { hasNextPage }
    }
  } }
}`;
const linkMutation = `mutation($issue:ID!,$pr:ID!) {
  addCloseIssueReferences(input:{issueId:$issue,pullRequestIds:[$pr]}) { issue { id } }
}`;

// Acceptance and permission belong to the caller. The PR proof comes from
// exact repository/branch/commit matching, not Issue prose or ordinary Refs.
// Read server state on every call: no local closure journal or rollback of a
// successful association is needed when closing fails or a response is lost.
export async function closeIssue(connection, number, { pr, reason = 'completed', beforeWrite = async () => {} } = {}) {
  if (!validCloseReason(reason)) fail('invalid_arguments');
  const { target } = connection, repository = new URL(target.repository).pathname.slice(1);
  const progress = {};
  const checkReason = issue => {
    if (issue.state === 'closed' && issue.state_reason !== reason)
      throw Object.assign(new Error('issue_close_reason_mismatch'), {
        details: { requested_reason: reason, state_reason: issue.state_reason ?? null },
      });
  };
  const graphql = async (query, variables) => {
    const args = ['api', '--hostname', target.hostname, '--method', 'POST', '--raw-field', 'query=' + query];
    for (const [key, value] of Object.entries(variables)) args.push('--raw-field', key + '=' + value);
    const text = await connection.call('gh', [...args, 'graphql']);
    let result;
    try { result = JSON.parse(text); } catch { fail('issue_response_invalid'); }
    if (result?.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length)) fail('issue_link_failed');
    if (!result?.data) fail('issue_response_invalid');
    return result.data;
  };
  try {
    const issue = await fetchIssue(connection, number);
    if (!nodeId(issue.node_id)) fail('issue_response_invalid');
    checkReason(issue);
    const refresh = async () => {
      const latest = await fetchIssue(connection, number);
      if (latest.node_id !== issue.node_id) fail('issue_response_invalid');
      checkReason(latest);
      return latest;
    };
    const verifyWrite = async () => {
      await beforeWrite();
      // Another actor may have changed or closed the Issue during delivery verification.
      const latest = await refresh();
      if (latest.title !== issue.title || latest.body !== issue.body) fail('delivery_issue_changed');
      return latest;
    };
    // Linking a merged PR can close the Issue as completed. Never add that
    // association when the caller chose not_planned.
    if (pr && reason === 'completed') {
      if (!Number.isSafeInteger(pr.number) || pr.number <= 0 || !nodeId(pr.node_id)) fail('worktree_pr_response_invalid');
      progress.pr = pr.number;
      const linked = async () => {
        const node = (await graphql(linksQuery, { issue: issue.node_id })).node;
        const refs = node?.closedByPullRequestsReferences;
        if (node?.id !== issue.node_id || node.number !== number || typeof node.url !== 'string' || node.url.toLowerCase() !== issue.html_url.toLowerCase() ||
            !Array.isArray(refs?.nodes) || typeof refs.pageInfo?.hasNextPage !== 'boolean') fail('issue_response_invalid');
        const found = refs.nodes.some(ref => ref?.id === pr.node_id && ref.number === pr.number && typeof ref.url === 'string' &&
          ref.url.toLowerCase() === `${target.repository}/pull/${pr.number}`.toLowerCase());
        if (!found && refs.pageInfo.hasNextPage) fail('issue_links_incomplete');
        return found;
      };
      const alreadyLinked = await linked();
      if (!alreadyLinked) {
        await verifyWrite();
        const result = await graphql(linkMutation, { issue: issue.node_id, pr: pr.node_id });
        if (result.addCloseIssueReferences?.issue?.id !== issue.node_id) fail('issue_response_invalid');
        if (!await linked()) fail('issue_link_unconfirmed');
      }
      progress.pr_linked = true;
      progress.already_linked = alreadyLinked;
    }
    let confirmed = progress.pr_linked ? await refresh() : issue;
    if (confirmed.state === 'open') confirmed = await verifyWrite();
    if (confirmed.state === 'open') {
      await connection.call('gh', ['api', '--hostname', target.hostname, '--method', 'PATCH',
        '--raw-field', 'state=closed', '--raw-field', 'state_reason=' + reason, `repos/${repository}/issues/${number}`]);
      confirmed = await refresh();
    }
    if (confirmed.state !== 'closed') fail('issue_close_unconfirmed');
    return { ...progress, issue_closed: true, state_reason: confirmed.state_reason, already_closed: issue.state === 'closed' };
  } catch (error) {
    error.issueClosure = { ...progress, retry: closeIssueRetry(number, reason) };
    throw error;
  }
}
