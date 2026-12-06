import { lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { parse } from '../vendor/toml.mjs';
import { plainPath } from './storage.mjs';
import { parseList } from './git-worktrees.mjs';
import { sameRepositoryPath } from './repository-command.mjs';
import { resolveRemoteBinding, checkCredentialHost } from './remote-binding.mjs';

let schema;
function invalid(field) {
  throw Object.assign(new Error('task_contract_invalid'), { details: { field } });
}

// Use the field constraints and the three fixed plans directly from the shipped schema.
function check(value, rule, path) {
  if (rule === false || ('const' in rule && value !== rule.const) ||
      (rule.enum && !rule.enum.includes(value))) invalid(path);
  if (rule.type === 'string' && (typeof value !== 'string' || !new RegExp(rule.pattern ?? '').test(value))) invalid(path);
  if (rule.type === 'integer' && (!Number.isSafeInteger(value) || value < rule.minimum || value > rule.maximum)) invalid(path);
  if (rule.type === 'array' && !Array.isArray(value)) invalid(path);
  if (rule.type === 'object') {
    if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid(path);
    for (const key of rule.required ?? []) if (!Object.hasOwn(value, key)) invalid(path + '.' + key);
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(rule.properties, key)) invalid(path + '.' + key);
      check(item, rule.properties[key], path + '.' + key);
    }
  }
  if (rule.$ref) check(value, schema.$defs[rule.$ref.split('/').pop()], path);
}

export function readTaskContract(file) {
  const path = resolve(file);
  plainPath(path);
  let bytes, contract;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
    bytes = readFileSync(path);
    if (bytes.length > 1024 * 1024) throw new Error();
    contract = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { throw Object.assign(new Error('task_contract_unreadable'), { details: { path } }); }
  const mode = validateTaskContract(contract);
  return { contract, mode, path, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// Registration and recovery must validate the same contract, including saved snapshots.
export function validateTaskContract(contract) {
  schema ??= JSON.parse(readFileSync(new URL('../../references/contract/schema.json', import.meta.url), 'utf8'));
  check(contract, schema, 'contract');
  const { issue, git = {}, steps, workspace, push_from } = contract;
  check(issue, schema.properties.issue.oneOf[Object.hasOwn(issue ?? {}, 'number') ? 1 : 0], 'issue');
  const plan = schema.oneOf.find(({ properties: p }) => workspace === p.workspace.const && push_from === p.push_from.const);
  if (!plan) invalid('push_from');
  const rules = plan.properties.steps.prefixItems;
  if (rules.length !== steps.length) invalid('steps');
  const stepRule = schema.$defs.step;
  for (const [i, step] of steps.entries()) {
    const field = 'steps[' + i + ']';
    check(step, stepRule, field);
    check(step.action, rules[i].properties.action, field + '.action');
    const needsGrant = stepRule.allOf[0].if.properties.action.enum.includes(step.action);
    if (needsGrant !== Object.hasOwn(step, 'error_authorization')) invalid(field + '.error_authorization');
  }
  for (const [key, rule] of Object.entries(plan.properties.git?.properties ?? {})) {
    if (Object.hasOwn(git, key)) check(git[key], rule, 'git.' + key);
  }
  const workBranch = git.work_branch ?? (issue.number ? 'gidd-issue-' + issue.number : undefined);
  if (workspace === 'worktree' && workBranch === contract.target.branch) invalid('git.work_branch');
  if (push_from === 'work' && (git.push_branch ?? workBranch) === contract.target.branch) invalid('git.push_branch');
  return plan.title;
}

export async function inspectContractRepository(contract, git) {
  const { repository, branch } = contract.target;
  const [main] = parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
  if (!main?.path || main.bare || !sameRepositoryPath(main.path, repository)) invalid('target.repository');
  if (main.branch !== branch) invalid('target.branch');
  const options = contract.git ?? {};
  // Git's ref grammar also permits names that Windows cannot store as loose refs.
  const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/i;
  const parts = options.work_branch?.split('/') ?? [];
  for (const [index, part] of parts.entries()) {
    // NTFS counts UTF-16 code units. Git appends .lock to the final component.
    const limit = index === parts.length - 1 ? 250 : 255;
    if (part.length > limit) invalid('git.work_branch');
    if (/[<>"|]|[. ]$/.test(part) || deviceName.test(part)) invalid('git.work_branch');
  }
  for (const key of ['fetch_branch', 'work_branch', 'push_branch']) {
    if (options[key]) {
      try {
        await git(repository, ['check-ref-format', 'refs/heads/' + options[key]]);
        if (key === 'work_branch') await git(repository, ['check-ref-format', '--branch', options[key]]);
      }
      catch { invalid('git.' + key); }
    }
  }
  const remote = await resolveRemoteBinding(git, repository, branch);
  checkCredentialHost(remote, options.credential_provider);
  for (const [key, actual] of Object.entries({ fetch_url: remote.fetch.url, fetch_branch: remote.fetch.branch, push_url: remote.push.url })) {
    if (options[key] !== undefined && options[key] !== actual) invalid('git.' + key);
  }
  return remote;
}
