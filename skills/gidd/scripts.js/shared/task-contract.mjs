import { lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { changedLocalContract } from './task-directory.mjs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { remoteAddress } from './config.mjs';
import { gitTransport } from './git-transport.mjs';
import { parse } from '../vendor/toml.mjs';
import { plainPath } from './storage.mjs';
import { parseList } from './git-worktrees.mjs';
import { samePath } from './managed-storage.mjs';
import { resolveRemoteBinding, checkCredentialHost } from './remote-binding.mjs';

let schema;

export function readContractSchema() {
  const entry = new URL('../../references/contract/schema/contract.json', import.meta.url);
  const root = JSON.parse(readFileSync(entry, 'utf8'));
  // Only the shipped top-level tables and delivery plans use relative file references.
  const load = rule => {
    if (!rule.$ref) return rule;
    if (!/^(?:(?:local|github)-issue\.)?[a-z-]+\.json$/.test(rule.$ref)) throw new Error('task_contract_schema_invalid');
    return JSON.parse(readFileSync(new URL(rule.$ref, entry), 'utf8'));
  };
  for (const key of Object.keys(root.properties)) root.properties[key] = load(root.properties[key]);
  root.oneOf = root.oneOf.map(load);
  return root;
}
function invalid(field) {
  throw Object.assign(new Error('task_contract_invalid'), { details: { field } });
}

// Use the field constraints and the fixed plans directly from the shipped schema.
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

export function readTaskContract(file, localWorkspace) {
  const path = resolve(file);
  plainPath(path);
  let bytes;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
    bytes = readFileSync(path);
    if (bytes.length > 1024 * 1024) throw new Error();
  } catch (error) {
    if (localWorkspace && error.code === 'ENOENT') throw changedLocalContract(dirname(path));
    throw Object.assign(new Error('task_contract_unreadable'), { details: { path, problem: error.code === 'ENOENT' ? 'missing' : 'unreadable' } });
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (localWorkspace && sha256 !== localWorkspace.contract_sha256) throw changedLocalContract(dirname(path));
  return parseContractSnapshot(bytes, path, sha256);
}

export function parseContractSnapshot(bytes, path, sha256 = createHash('sha256').update(bytes).digest('hex')) {
  let contract;
  try {
    contract = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { throw Object.assign(new Error('task_contract_unreadable'), { details: { path, problem: 'toml' } }); }
  if (Object.keys(contract).length === 0)
    throw Object.assign(new Error('task_contract_invalid'), { details: { path, problem: 'empty' } });
  const mode = validateTaskContract(contract);
  return { contract, mode, path, text: bytes.toString('utf8'), sha256 };
}

// Adding or omitting one action can produce the length of a different sequence.
function hasExtraAction(longer, shorter) {
  if (longer.length !== shorter.length + 1) return false;
  const gap = shorter.findIndex((action, i) => action !== longer[i]);
  return gap === -1 || shorter.every((action, i) => i < gap || action === longer[i + 1]);
}

// Registration and recovery must validate the same contract, including saved snapshots.
export function validateTaskContract(contract) {
  schema ??= readContractSchema();
  check(contract, schema, 'contract');
  const { git = {}, steps, workspace, push_from } = contract;
  const plans = schema.oneOf.filter(({ properties: p }) => workspace === p.workspace.const);
  const sequences = plans.flatMap(plan => (plan.properties.steps.oneOf ?? [plan.properties.steps])
    .map(sequence => ({ plan, sequence, order: sequence.prefixItems.map(item => item.properties.action.const) })));
  const actions = steps.map(step => step?.action);
  const candidates = sequences.filter(({ plan }) => plan.properties.push_from?.const === push_from);
  if (!candidates.length) invalid('push_from');
  const sameOrder = ({ order }) => order.length === actions.length && order.every((action, i) => action === actions[i]);
  const sameLength = candidates.filter(({ sequence }) => sequence.minItems === steps.length);
  const matches = sameLength.filter(sameOrder);
  if (matches.length > 1) throw new Error('task_contract_schema_invalid');
  // Use a near match only to report the offending field or step index below.
  if (!matches.length && candidates.some(({ order }) => hasExtraAction(order, actions) || hasExtraAction(actions, order)))
    invalid('steps');
  if (!matches.length && sequences.some(sameOrder)) invalid('push_from');
  const { plan, sequence } = matches[0] ?? sameLength[0] ?? candidates[0];
  for (const [key, rule] of Object.entries(plan.properties)) {
    if (rule === false && Object.hasOwn(contract, key)) invalid(key);
  }
  const { prefixItems: rules, minItems, maxItems } = sequence;
  if (steps.length < minItems || steps.length > maxItems) invalid('steps');
  const stepRule = schema.$defs.step;
  for (const [i, step] of steps.entries()) {
    const field = 'steps[' + i + ']';
    check(step, stepRule, field);
    check(step.action, rules[i].properties.action, field + '.action');
    const needsGrant = stepRule.allOf[0].if.properties.action.enum.includes(step.action);
    if (needsGrant !== Object.hasOwn(step, 'error_authorization')) invalid(field + '.error_authorization');
  }
  if (actions[0] === 'issue_pull' && !contract.github?.issue) invalid('contract.github.issue.number');
  for (const key of plan.required ?? []) if (!Object.hasOwn(contract, key)) invalid(key);
  for (const table of ['git', 'github']) {
    const fields = contract[table];
    if (!fields) continue;
    const limits = plan.properties[table];
    for (const key of limits?.required ?? []) if (!Object.hasOwn(fields, key)) invalid(table + '.' + key);
    for (const [key, rule] of Object.entries(limits?.properties ?? {})) {
      if (Object.hasOwn(fields, key)) check(fields[key], rule, table + '.' + key);
    }
  }
  for (const key of ['fetch_url', 'push_url']) {
    const url = git[key];
    if (!url || remoteAddress(url)) continue;
    const transport = plan.title.startsWith('local-issue.') && gitTransport(url);
    if (!transport || (transport === 'path' && !isAbsolute(url))) invalid('git.' + key);
  }
  const workBranch = git.work_branch ?? (contract.github?.issue?.number ? 'gidd-issue-' + contract.github.issue.number : undefined);
  if (workspace === 'worktree' && workBranch === contract.target.branch) invalid('git.work_branch');
  if (push_from === 'work' && (git.push_branch ?? workBranch) === contract.target.branch) invalid('git.push_branch');
  if (!matches.length) invalid('steps');
  return plan.title;
}

export async function inspectContractRepository(contract, git, mode = validateTaskContract(contract)) {
  const { repository, branch } = contract.target;
  const [main] = parseList(await git(repository, ['worktree', 'list', '--porcelain', '-z']));
  if (!main?.path || main.bare || !samePath(main.path, repository)) invalid('target.repository');
  if (mode === 'github-issue.pr-create') {
    // The upstream PR base may have no local ref.
    try { await git(repository, ['check-ref-format', 'refs/heads/' + branch]); }
    catch { invalid('target.branch'); }
  } else if (main.branch !== branch) invalid('target.branch');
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
  // Local Issue tasks resolve their optional Git destination in local-push.mjs.
  if (mode.startsWith('local-issue.')) return;
  const remote = await resolveRemoteBinding(git, repository, branch, options, contract.github?.repository);
  checkCredentialHost(remote, options.credential_provider);
  return remote;
}
