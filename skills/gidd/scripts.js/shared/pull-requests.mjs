import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { issueParts } from './local-tasks.mjs';
import { normalizeIssueText } from './issue-sync.mjs';
import { repositoryConnection } from './repository-remote.mjs';
import { plainPath } from './storage.mjs';

const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const fail = reason => { throw new Error(reason); };

function prDocument(directory) {
  const path = join(directory, 'pr.md');
  plainPath(path);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)); }
  catch { fail('pr_document_unreadable'); }
  const parts = issueParts(text);
  const title = parts?.[1].trim();
  if (!title || [...title].length > 256 || !parts[2].trim()) fail('draft_pr_invalid');
  return { title, body: normalizeIssueText(parts[2]) };
}

function checkDocument(pr, document) {
  if (pr.title !== document.title || typeof pr.body !== 'string' || normalizeIssueText(pr.body) !== document.body)
    fail('pr_document_changed');
}

// Merge, sync, Issue closure and cleanup share repository/branch/commit matching.
export async function prConnection(repository, execute, signal, record) {
  const connection = await repositoryConnection(repository, { execute, signal, github: true, prefix: 'worktree', record });
  const { target, call, verifyRemote: address } = connection;
  const api = async (path, method = 'GET', fields = {}) => {
    const args = ['api', '--hostname', target.hostname, '--method', method];
    for (const [key, value] of Object.entries(fields)) args.push('--raw-field', key + '=' + value);
    const text = await call('gh', [...args, path]);
    try { return JSON.parse(text); } catch { fail('worktree_pr_response_invalid'); }
  };
  const repo = new URL(target.repository).pathname.slice(1);
  const source = new URL(connection.remote.push.repository).pathname.slice(1);
  const [owner, name] = source.split('/');
  const endpoint = `repos/${repo}/pulls`;
  const branchesMatch = (pr, record) => Number.isSafeInteger(pr?.number) && pr.number > 0 &&
    pr.head?.ref === (record.contract?.git?.push_branch ?? record.branch) && pr.base?.ref === record.target_branch &&
    pr.head?.repo?.full_name?.toLowerCase() === source && pr.base?.repo?.full_name?.toLowerCase() === repo;
  const delivered = (pr, record, head) => branchesMatch(pr, record) && pr.state === 'closed' &&
    !!pr.merged_at && pr.head.sha === head && oid(pr.merge_commit_sha);
  async function discover(record, state, matches) {
    const candidates = [];
    for (let page = 1; ; page++) {
      if (page > 20) fail('worktree_pr_discovery_incomplete');
      const query = new URLSearchParams({ state, head: owner + ':' + (record.contract?.git?.push_branch ?? record.branch),
        base: record.target_branch, per_page: '100', page: String(page) });
      const list = await api(endpoint + '?' + query);
      if (!Array.isArray(list)) fail('worktree_pr_response_invalid');
      candidates.push(...list.filter(matches));
      if (list.length < 100) return candidates;
    }
  }
  function checkRegisteredPr(record, number) {
    if (record.pr !== undefined && record.pr !== number) throw Object.assign(new Error('pr_binding_mismatch'), {
      details: { registered_pr: record.pr, found_pr: number ?? null },
    });
  }
  async function proof(record, head, number = record.pr) {
    checkRegisteredPr(record, number);
    if (record.published_head !== head) fail('pr_push_required');
    if (!number) {
      const candidates = await discover(record, 'closed', pr => delivered(pr, record, head));
      if (!candidates.length) fail('worktree_pr_not_found');
      if (candidates.length !== 1) fail('worktree_pr_ambiguous');
      number = candidates[0].number;
    }
    const pr = await api(endpoint + '/' + number);
    if (pr?.number !== number || pr.merged !== true || !delivered(pr, record, head)) fail('worktree_pr_not_delivered');
    return { number, merge: pr.merge_commit_sha, node_id: pr.node_id };
  }
  async function verifyFollowup(record, published) {
    const pr = await api(endpoint + '/' + record.pr);
    if (!branchesMatch(pr, record) || pr.number !== record.pr || pr.state !== 'open' ||
        typeof pr.user?.login !== 'string' || pr.user.login.toLowerCase() !== target.account.toLowerCase()) fail('pr_changed');
    if (pr.head.sha !== published) fail('pr_head_changed');
  }
  async function create(record, head, readyNumber, directory, { pending, beforeCreate } = {}) {
    const branch = record.contract.git?.push_branch ?? record.branch;
    const contribution = record.delivery.mode === 'github-issue.pr-create';
    // A retry after a lost POST must first recover and register the draft.
    if (contribution && readyNumber && readyNumber !== record.pr) fail('pr_changed');
    const document = contribution ? prDocument(directory) : undefined;
    const candidates = await discover(record, 'open', pr => branchesMatch(pr, record) && pr.state === 'open');
    if (candidates.length > 1) fail('worktree_pr_ambiguous');
    let pr = candidates[0];
    if (!pr && pending) fail('pr_creation_unconfirmed');
    checkRegisteredPr(record, pr?.number);
    if (readyNumber && pr?.number !== readyNumber) fail('pr_changed');
    if (contribution) {
      await connection.verifyContribution();
      if (!await connection.branchHead(record.target_branch, 'fetch')) fail('delivery_remote_target_missing');
    }
    if ((await remoteHead(branch)).head !== head) fail('pr_push_required');
    function checkOpen(pr, number) {
      if (!branchesMatch(pr, record) || pr.state !== 'open' || (number !== undefined && pr.number !== number)) fail('pr_changed');
      if (pr.head.sha !== head) fail('pr_head_changed');
      if (document) {
        if (typeof pr.draft !== 'boolean' || typeof pr.user?.login !== 'string' ||
            pr.user.login.toLowerCase() !== target.account.toLowerCase()) fail('pr_changed');
        checkDocument(pr, document);
      }
    }
    if (!pr) {
      let content = document;
      if (!content) {
        const title = await connection.git(repository, ['show', '-s', '--format=%s', head]);
        content = { title: title && [...title].length <= 256 ? title : 'Issue #' + record.issue, body: 'Refs #' + record.issue };
      }
      const from = source === repo ? { head: branch } : { head: owner + ':' + branch, head_repo: name };
      const input = JSON.stringify({ ...content, ...from, base: record.target_branch, draft: true });
      await address();
      if (document) checkDocument(prDocument(directory), document);
      beforeCreate?.();
      let text;
      try {
        text = await call('gh', ['api', '--hostname', target.hostname, '--method', 'POST', '--input', '-', endpoint], repository, input);
      } catch (error) {
        if (contribution) throw new Error('pr_creation_unconfirmed', { cause: error });
        throw error;
      }
      try { pr = JSON.parse(text); } catch { fail('worktree_pr_response_invalid'); }
      if (document && pr?.draft !== true) fail('pr_changed');
    } else if (document) {
      // Discovery can be stale. Verify the individual PR before reusing or marking it ready.
      pr = await api(endpoint + '/' + pr.number);
    }
    checkOpen(pr, candidates[0]?.number);
    if (readyNumber && pr.draft) {
      await address();
      if (document) checkDocument(prDocument(directory), document);
      await call('gh', ['pr', 'ready', target.repository + '/pull/' + readyNumber]);
      pr = await api(endpoint + '/' + readyNumber);
      checkOpen(pr, readyNumber);
      if (pr.draft !== false) fail('pr_changed');
    }
    return { pr: pr.number, pr_url: target.repository + '/pull/' + pr.number, pr_created: !candidates.length,
      ...(document && { pr_draft: pr.draft, pushed_commit: head }) };
  }
  async function merge(record, head, { method = 'merge', message } = {}) {
    const candidates = await discover(record, 'open', pr => branchesMatch(pr, record) && pr.state === 'open');
    if (!candidates.length) return { ...await proof(record, head), already_merged: true };
    if (candidates.length !== 1) fail('worktree_pr_ambiguous');
    const number = candidates[0].number;
    checkRegisteredPr(record, number);
    const pr = await api(endpoint + '/' + number);
    if (!branchesMatch(pr, record) || pr.number !== number || pr.state !== 'open') fail('pr_changed');
    if (pr.head.sha !== head) fail('pr_head_changed');
    if (pr.draft) throw Object.assign(new Error('pr_draft'), {
      details: { pr: number, pr_url: target.repository + '/pull/' + number, issue: record.issue },
    });
    // GitHub atomically rejects a moved PR head via sha. Server branch rules
    // remain authoritative; no admin bypass, auto-merge or queue polling.
    const result = await api(endpoint + '/' + number + '/merge', 'PUT', {
      sha: head, merge_method: method, ...(message ? { commit_title: message } : {}),
    });
    if (result?.merged !== true || !oid(result.sha)) fail('pr_merge_pending');
    const confirmed = await proof(record, head, number);
    if (confirmed.merge !== result.sha) fail('pr_merge_unconfirmed');
    return { ...confirmed, already_merged: false };
  }
  async function remoteHead(branch) {
    await address();
    const ref = 'refs/heads/' + branch;
    const text = await call('git', ['-C', repository, '-c', 'core.hooksPath=NUL', 'ls-remote', '--refs', connection.remote.push.url, ref]);
    if (!text) return { ref, head: null };
    const lines = text.split('\n'), fields = lines[0].split('\t');
    if (lines.length !== 1 || fields[1] !== ref || !oid(fields[0])) fail('worktree_remote_response_invalid');
    return { ref, head: fields[0] };
  }
  return { ...connection, proof, create, merge, verifyFollowup, remoteHead, async removeRemote(branch, expected) {
    const remote = await remoteHead(branch);
    if (remote.head === null) return;
    if (remote.head !== expected) fail('worktree_remote_branch_changed');
    await connection.push([`--force-with-lease=${remote.ref}:${expected}`], ':' + remote.ref, { disableHooks: true });
  } };
}
