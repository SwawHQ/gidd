import { pathToFileURL } from 'node:url';
import { basename, dirname, relative, resolve } from 'node:path';
import { taskState } from '../../skills/gidd/scripts.js/shared/task-directory.mjs';
import { readTaskContract } from '../../skills/gidd/scripts.js/shared/task-contract.mjs';
import { stringify } from '../../skills/gidd/scripts.js/vendor/toml.mjs';
import { fixtureContract } from './task-contract.mjs';
import { parseIssueTaskArguments, issueTaskCommand } from '../../skills/gidd/scripts.js/commands/issue-task/index.mjs';
import { parseIssueArguments, issueCommand } from '../../skills/gidd/scripts.js/commands/issue/index.mjs';
import { executeWorktreeOperation as worktreeCommand } from '../../skills/gidd/scripts.js/operations/worktree/index.mjs';
import { runCommand } from '../../skills/gidd/scripts.js/shared/process.mjs';
import { workspaceReport } from '../../skills/gidd/scripts.js/shared/workspace-report.mjs';
import { readTasks } from '../../skills/gidd/scripts.js/shared/task-records.mjs';
import { assert, bindFixture, existsSync, findGit, fixture, initializeDataFixture, join, mkdirSync, ok, readFileSync, repo, run, write } from './helpers.mjs';

export function taskCli(cwd) {
  const entry = pathToFileURL(join(repo, 'skills/gidd/scripts.js/gidd.mjs')).href;
  return (...args) => {
    const script = 'import {main} from ' + JSON.stringify(entry) + '; process.exitCode=await main(process.argv.slice(1));';
    const result = run(process.execPath, ['--input-type=module', '-e', script, ...args], { cwd });
    return { code: result.status, ...JSON.parse(result.stdout) };
  };
}

// Git for Windows starts another process for every cmd/git.exe invocation.
// Only task fixtures use the matching binary directly. Entry tests keep the launcher.
let taskGit;
function taskGitExecutable() {
  const launcher = findGit();
  if (basename(dirname(launcher)).toLowerCase() !== 'cmd' || process.env.GIT_EXEC_PATH) return launcher;
  const root = dirname(dirname(launcher));
  const helpers = run(launcher, ['--exec-path']);
  if (helpers.status !== 0) return launcher;
  const path = helpers.stdout.trim();
  for (const platform of ['ucrt64', 'mingw64']) {
    const prefix = join(root, platform);
    if (relative(join(prefix, 'libexec/git-core'), path)) continue;
    const binary = join(prefix, 'bin/git.exe');
    if (!existsSync(binary)) return launcher;
    const probe = run(binary, ['--exec-path']);
    if (probe.status !== 0 || relative(path, probe.stdout.trim())) return launcher;
    const version = run(binary, ['--version']);
    return version.status === 0 && version.stdout === ok(run(launcher, ['--version'])).stdout ? binary : launcher;
  }
  return launcher;
}

export function installation(t) {
  const f = fixture(), git = (taskGit ??= taskGitExecutable());
  const target = join(f.root, 'repo with spaces'), bare = join(f.root, 'remote.git');
  const cancellation = new AbortController(), pending = new Set(), dispose = f.dispose;
  const signal = t.signal ? AbortSignal.any([t.signal, cancellation.signal]) : cancellation.signal;
  const track = operation => {
    pending.add(operation);
    operation.finally(() => pending.delete(operation)).catch(() => {});
    return operation;
  };
  f.dispose = async () => {
    f.closed = true;
    cancellation.abort();
    await Promise.allSettled([...pending]);
    dispose();
  };
  signal.throwIfAborted();
  mkdirSync(target);
  const native = (args, cwd = target) => ok(run(git, ['-C', cwd, ...args])).stdout.trim();
  native(['init', '-b', 'main']);
  native(['config', 'user.name', 'Fixture']); native(['config', 'user.email', 'fixture@example.test']);
  native(['config', 'commit.gpgsign', 'false']); native(['config', 'core.autocrlf', 'false']);
  write(join(target, '.gitignore'), '.agents/\n'); write(join(target, 'tracked.txt'), 'base\n');
  native(['add', '.']); native(['commit', '-m', 'base']);
  const initial = native(['rev-parse', 'HEAD']);
  native(['init', '--bare', bare]); native(['push', bare, 'main']);
  native(['remote', 'add', 'origin', 'https://github.com/test/repo.git']);
  bindFixture(f.root, { git });
  const binding = join(f.root, '.agents/skills.tools/gidd/tool-bindings.json');
  const bindings = JSON.parse(readFileSync(binding, 'utf8'));
  bindings.tools.gh = { path: process.execPath, source: 'path', version: '99.0.0' }; write(binding, JSON.stringify(bindings));
  const config = join(target, '.agents/skills/gidd/config.toml');
  const configuration = 'schema_version = 1\n';
  write(config, configuration);
  initializeDataFixture(target);
  const control = { issues: new Map(), links: new Map(), pr: null, calls: [], intercept: null, fetchFailure: false };
  const plans = new Map([[1, 'github-issue.commit-push'], [10, 'github-issue.commit-push'], [2, 'github-issue.merge-push'],
    [3, 'github-issue.pr-merge'], [4, 'github-issue.pr-merge'], [5, 'github-issue.pr-merge'], [6, 'github-issue.pr-merge'], [7, 'github-issue.pr-merge'], [8, 'github-issue.merge-push']]);
  for (const number of plans.keys()) control.issues.set(number, {
    number, title: '[gidd] Fixture ' + number, node_id: 'I_' + number, state: 'open', html_url: 'https://github.com/test/repo/issues/' + number, body: 'Requirements and acceptance',
  });
  let selected;
  const select = mode => { selected = mode; };
  const contractFile = (name, issue, mode = selected ?? plans.get(issue.number) ?? 'github-issue.commit-push') => {
    const contract = fixtureContract(target, mode, issue);
    if (control.mergeMethod) contract.git.merge_method = control.mergeMethod;
    const path = join(f.root, name, 'contract.toml');
    if (issue.title !== undefined) write(join(f.root, name, 'issue.md'), '# ' + issue.title + '\n\n' + issue.body);
    write(path, stringify(contract));
    return path;
  };
  const execute = (exe, args, options) => track(executeCommand(exe, args, { ...options, signal }));
  const executeCommand = async (exe, args, options) => {
    signal.throwIfAborted();
    control.calls.push(args);
    const intercepted = await control.intercept?.(exe, args, options);
    signal.throwIfAborted();
    if (intercepted) return intercepted;
    if (exe === (control.gh ?? process.execPath)) {
      if (args[0] === '--version') return { ok: true, text: 'gh version 99.0.0' };
      assert.equal(options.env.GH_CONFIG_DIR, process.env.GH_CONFIG_DIR);
      if (args[0] === 'auth') return { ok: true, text: 'fixture-token' };
      assert.equal(options.env.GH_TOKEN, 'fixture-token');
      if (args.includes('user')) return { ok: true, text: control.account ?? 'tester' };
      const endpoint = args.at(-1);
      if (args[0] === 'pr' && args[1] === 'ready') {
        assert.equal(endpoint, 'https://github.com/' + control.pr.base.repo.full_name + '/pull/' + control.pr.number);
        control.pr.draft = false;
        return { ok: true, text: '' };
      }
      const remote = repository => repository === 'upstream/repo' ? control.fetchBare : bare;
      const repository = /^repos\/([^/]+\/[^/]+)(?:\/branches\/(.+))?$/.exec(endpoint);
      if (repository && control.repositories) {
        const [, name, branch] = repository;
        assert.ok(control.repositories.has(name));
        if (!branch) return { ok: true, text: JSON.stringify(control.repositories.get(name)) };
        const ref = decodeURIComponent(branch);
        const sha = native(['for-each-ref', '--format=%(objectname)', 'refs/heads/' + ref], remote(name));
        return sha ? { ok: true, text: JSON.stringify({ name: ref, commit: { sha } }) } : { ok: false, reason: 'command_failed' };
      }
      if (endpoint.endsWith('/issues') && args.includes('POST')) {
        assert.ok(args.includes('--input') && args.includes('-'));
        const content = JSON.parse(options.input);
        const number = sNumber();
        const repository = endpoint.slice('repos/'.length, -'/issues'.length);
        const issue = { number, node_id: 'I_' + number, state: 'open', ...content,
          html_url: `https://github.com/${repository}/issues/${number}` };
        control.issues.set(number, issue);
        return { ok: true, text: JSON.stringify(issue) };
      }
      if (endpoint.includes('/issues/')) {
        const issue = control.issues.get(Number(endpoint.split('/').at(-1)));
        if (args.includes('PATCH') && args.includes('--input')) {
          const content = JSON.parse(options.input);
          assert.ok(Object.keys(content).length && Object.keys(content).every(key => ['body', 'title'].includes(key)));
          (control.issuePatches ??= []).push(content);
          Object.assign(issue, content);
        } else if (args.includes('PATCH')) {
          assert.ok(args.includes('state=closed'));
          const reason = args.find(arg => arg.startsWith('state_reason='))?.slice('state_reason='.length);
          assert.ok(['completed', 'not_planned'].includes(reason));
          issue.state = 'closed'; issue.state_reason = reason;
        }
        return { ok: true, text: JSON.stringify(issue ?? null) };
      }
      if (endpoint === 'graphql') {
        const number = Number(args.find(arg => arg.startsWith('issue=')).slice('issue=I_'.length));
        const issue = control.issues.get(number);
        if (args.some(arg => arg.includes('addCloseIssueReferences'))) {
          assert.ok(args.includes('pr=PR_42'));
          control.links.set(number, [{ id: 'PR_42', number: 42, url: 'https://github.com/test/repo/pull/42' }]);
          return { ok: true, text: JSON.stringify({ data: { addCloseIssueReferences: { issue: { id: issue.node_id } } } }) };
        }
        assert.ok(args.some(arg => arg.includes('includeClosedPrs:true')));
        return { ok: true, text: JSON.stringify({ data: { node: { id: issue.node_id, number, url: issue.html_url,
          closedByPullRequestsReferences: { nodes: control.links.get(number) ?? [], pageInfo: { hasNextPage: false } } } } }) };
      }
      if (endpoint.endsWith('/pulls/42/merge')) {
        if (control.mergeResponse) return { ok: true, text: JSON.stringify(control.mergeResponse) };
        assert.ok(args.includes('sha=' + control.pr.head.sha));
        control.pr = { ...control.pr, state: 'closed', merged: true, merged_at: '2026-10-05T00:00:00Z', merge_commit_sha: control.pr.head.sha };
        native(['update-ref', 'refs/heads/main', control.pr.head.sha], bare);
        return { ok: true, text: JSON.stringify({ merged: true, sha: control.pr.head.sha }) };
      }
      if (endpoint.endsWith('/pulls') && args.includes('POST')) {
        const baseName = endpoint.slice('repos/'.length, -'/pulls'.length);
        const { head, head_repo, base, draft, title, body } = JSON.parse(options.input);
        const ref = head.split(':').at(-1);
        const source = head.includes(':') ? head.split(':')[0] + '/' + (head_repo ?? baseName.split('/')[1]) : baseName;
        assert.ok(control.repositories ? control.repositories.has(source) && control.repositories.has(baseName) : source === 'test/repo');
        control.pr = { number: 42, node_id: 'PR_42', state: 'open', draft, title, body,
          user: { login: control.account ?? 'tester' },
          head: { ref, sha: native(['rev-parse', 'refs/heads/' + ref], remote(source)), repo: { full_name: source } },
          base: { ref: base, repo: { full_name: baseName } } };
        return { ok: true, text: JSON.stringify(control.pr) };
      }
      if (endpoint.includes('/pulls?')) {
        const state = new URLSearchParams(endpoint.split('?')[1]).get('state');
        const prs = control.pr ? (Array.isArray(control.pr) ? control.pr : [control.pr]).filter(pr => pr.state === state) : [];
        return { ok: true, text: JSON.stringify(prs) };
      }
      if (endpoint.endsWith('/pulls/42')) return { ok: true, text: JSON.stringify(control.pr) };
      throw new Error('unexpected API request');
    }
    // Redirect only transport. Keep the named remote's refspec/prune/mirror
    // configuration active so tests exercise the same semantics as production.
    const redirected = !args.includes('--get-url') && args.some(arg => ['ls-remote', 'push', 'fetch'].includes(arg))
      ? ['-c', `url.${bare.replaceAll('\\', '/')}.insteadOf=https://github.com/test/repo.git`,
        '-c', `url.${bare.replaceAll('\\', '/')}.insteadOf=https://github.com/test/another.git`,
        '-c', `url.${bare.replaceAll('\\', '/')}.insteadOf=https://github.com/test/other.git`,
        '-c', `url.${bare.replaceAll('\\', '/')}.insteadOf=git@github.com:test/repo.git`,
        ...(control.fetchBare ? ['-c', `url.${control.fetchBare.replaceAll('\\', '/')}.insteadOf=https://github.com/upstream/repo.git`] : []), ...args] : args;
    const result = await runCommand(exe, redirected, options);
    return control.fetchFailure && args.includes('fetch') && result.ok ? { ok: false, reason: 'command_failed' } : result;
  };
  const sNumber = () => control.nextIssue ?? Math.max(...control.issues.keys()) + 1;
  const drafts = new Map(), aliases = new Map();
  const taskId = number => aliases.get(Number(number)) ?? String(number).padStart(3, '0');
  const loadContract = async (file, cwd = target) => {
    file = resolve(cwd, file);
    let draft = drafts.get(file);
    if (!draft || !existsSync(draft.directory)) {
      draft = await issueTaskCommand(target, parseIssueTaskArguments('task.new', []), { execute, cwd: target, signal });
      drafts.set(file, draft);
    }
    write(draft.contract_path, readFileSync(file));
    return draft;
  };
  const prepareContract = async (file, cwd = target) => {
    file = resolve(cwd, file);
    const draft = await loadContract(file);
    let contract;
    try { ({ contract } = readTaskContract(draft.contract_path)); }
    catch { return invoke('workspace.prepare', [draft.task], cwd); }
    const number = contract.github?.issue?.number;
    if (number) aliases.set(number, draft.task);
    else if (!taskState(draft.directory).issue) {
      write(draft.issue_path, readFileSync(join(dirname(file), 'issue.md')));
      const published = await invoke('issue.push', [draft.task], cwd);
      aliases.set(published.issue.number, draft.task);
    }
    return invoke('workspace.prepare', [draft.task], cwd);
  };
  const invoke = (action, args = [], cwd = target) => {
    signal.throwIfAborted();
    args = [...args];
    if (action === 'workspace') {
      const number = Number(args[0]), path = join(f.root, 'existing-' + number, 'contract.toml');
      if (!existsSync(path)) contractFile('existing-' + number, { number }, args[1]);
      return prepareContract(path, cwd);
    }
    const number = args.shift();
    const id = typeof number === 'string' && /^0/.test(number) ? number : taskId(number);
    const route = id + (action === 'status' ? '' : '.' + action);
    const issueRoute = ['workspace.prepare', 'issue.push'].includes(action);
    const command = issueRoute ? issueCommand : issueTaskCommand;
    const parsed = issueRoute ? parseIssueArguments(route, args) : parseIssueTaskArguments(route, args);
    return track(command(target, parsed, { execute, cwd, signal }).then(workspaceReport));
  };
  const create = async (number, mode = selected) => {
    const previous = control.nextIssue, issue = control.issues.get(Number(number));
    const file = contractFile('create-' + number, { title: issue?.title ?? 'Fixture', body: issue?.body ?? 'Acceptance' }, mode);
    control.nextIssue = Number(number);
    try { return await prepareContract(file); }
    finally { control.nextIssue = previous; }
  };
  const register = async (number, mode = selected) => {
    const previous = control.fetchFailure; control.fetchFailure = true;
    try { await assert.rejects(invoke('workspace', [number, mode]), /delivery_remote_failed/); }
    finally { control.fetchFailure = previous; }
    await invoke('cleanup', [number]);
    return invoke('status', [number]);
  };
  const show = path => track(worktreeCommand(target, { action: 'show', path }, { execute, signal }));
  const change = (path, message = 'feature') => { write(join(path, 'tracked.txt'), message + '\n'); native(['commit', '-am', message], path); return native(['rev-parse', 'HEAD'], path); };
  let remoteUpdates = 0;
  const advanceRemote = () => {
    const previous = native(['rev-parse', 'main']);
    const head = change(target, 'remote update' + (++remoteUpdates === 1 ? '' : ' ' + remoteUpdates));
    native(['push', bare, 'main']); native(['reset', '--hard', previous]);
    return head;
  };
  async function delivery() {
    const workspace = await invoke('workspace', ['7']);
    const head = change(workspace.workspace.path);
    await invoke('push', ['7'], workspace.workspace.path);
    native(['merge', '--squash', 'gidd-issue-7']); native(['commit', '-m', 'squash delivery']);
    const merge = native(['rev-parse', 'HEAD']); native(['push', bare, 'main']); native(['reset', '--hard', initial]);
    control.pr = { number: 42, node_id: 'PR_42', state: 'closed', merged: true, merged_at: '2026-10-03T00:00:00Z', merge_commit_sha: merge,
      head: { ref: 'gidd-issue-7', sha: head, repo: { full_name: 'test/repo' } }, base: { ref: 'main', repo: { full_name: 'test/repo' } } };
    return { workspace, head, merge };
  }
  return { ...f, git, target, bare, initial, native, config, configuration, control, contractFile, loadContract, prepareContract, taskId, draftFor: file => drafts.get(file), select, invoke, execute, binding, command: invoke, create, register, show, change, advanceRemote, delivery, signal, track };
}

export async function contributionTask(s, { direct = false, git = {} } = {}) {
  const { control, native, target, bare, initial } = s;
  const name = direct ? 'test/repo' : 'upstream/repo';
  const upstreamHead = native(['commit-tree', 'HEAD^{tree}', '-p', initial, '-m', 'Upstream']);
  control.fetchBare = direct ? bare : join(s.root, 'upstream.git');
  if (!direct) native(['init', '--bare', control.fetchBare]);
  native(['push', control.fetchBare, upstreamHead + ':refs/heads/main']);
  control.repositories = new Map([[name, { full_name: name, fork: false, permissions: { push: direct } }]]);
  if (!direct) control.repositories.set('test/repo', {
    full_name: 'test/repo', fork: true, source: { full_name: name }, permissions: { push: true },
  });
  control.issues.get(7).html_url = 'https://github.com/' + name + '/issues/7';
  const contract = fixtureContract(target, 'github-issue.pr-create', { number: 7 }, 'pull');
  contract.github.repository = name;
  Object.assign(contract.git, { fetch_url: 'https://github.com/' + name + '.git', push_url: 'https://github.com/test/repo.git' }, git);
  const file = join(s.root, 'contribution.toml');
  write(file, stringify(contract));
  const draft = await s.loadContract(file);
  return { ...draft, pr_path: join(draft.directory, 'pr.md'), upstreamHead };
}

export async function noPreparedResources(s, head) {
  assert.equal(s.native(['rev-parse', 'main']), head);
  assert.equal(s.native(['branch', '--list', 'gidd-issue-*']), '');
  assert.equal((await s.track(worktreeCommand(s.target, { action: 'list' }, { execute: s.execute, signal: s.signal }))).worktrees.length, 0);
  assert.ok(readTasks({ path: s.target + '.gidd' }).every(task => !task.workspace));
  const references = readTasks({ path: s.target + '.gidd' }).flatMap(task => task.preparation?.reference ? [task.preparation.reference] : []);
  const actual = s.native(['for-each-ref', '--format=%(refname)', 'refs/gidd/']);
  assert.ok((actual ? actual.split('\n') : []).every(reference => references.includes(reference)));
  assert.equal(existsSync(join(s.target + '.gidd', '.lock')), false);
}
