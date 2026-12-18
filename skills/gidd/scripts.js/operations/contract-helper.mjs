import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { parse } from '../vendor/toml.mjs';
import { resolveLanguage } from '../shared/language.mjs';
import { taskReferences } from '../shared/task-records.mjs';

const directory = resolve(fileURLToPath(new URL('../../references/contract/', import.meta.url)));
const descriptions = {
  'local-issue.commit': '本地需求，在主工作区提交，不推送。',
  'local-issue.commit-push': '本地需求，在主工作区提交并推送。',
  'local-issue.merge': '本地需求，在专用工作区开发，合并到任务目标分支，不推送。',
  'local-issue.merge-push': '本地需求，在专用工作区开发，合并到任务目标分支并推送。',
  'github-issue.publish': '仅新建 GitHub Issue，归档本地任务，保留开放的 Issue。',
  'github-issue.publish.commit-push': '发布或更新 GitHub Issue，在主工作区提交并推送。',
  'github-issue.publish.merge-push': '发布或更新 GitHub Issue，在专用工作区开发，合并后推送。',
  'github-issue.publish.pr-merge': '发布或更新 GitHub Issue，推送工作分支，创建并合并 PR。',
  'github-issue.pull.commit-push': '拉取已有 GitHub Issue，在主工作区提交并推送。',
  'github-issue.pull.merge-push': '拉取已有 GitHub Issue，在专用工作区开发，合并后推送。',
  'github-issue.pull.pr-create': '拉取上游 Issue，通过 Fork 或上游工作分支提交 PR 供维护者审查，保留工作区。',
  'github-issue.pull.pr-merge': '拉取已有 GitHub Issue，推送工作分支，创建并合并 PR。',
};

// Only installed templates are selectable. Never resolve a caller-supplied path.
function names() {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.toml'))
    .map(entry => entry.name.slice(0, -5)).sort();
}

function readTemplate(name) {
  return parse(readFileSync(join(directory, name + '.toml'), 'utf8'));
}

export function contractHelper() {
  const english = resolveLanguage() === 'en';
  const templates = names().map(name => ({
    name, description: (!english && descriptions[name]) || readTemplate(name).description,
  }));
  return { contract_template_directory: directory, templates };
}

// Publish and pull can share a delivery mode. Their ordered steps distinguish them.
const actions = contract => contract.steps.map(step => step.action).join(',');

export function templateLookup(filter) {
  const name = filter?.replace(/\.toml$/, '');
  const available = names();
  if (name !== undefined && !available.includes(name)) throw new Error('invalid_arguments');
  const templates = new Map(available.map(key => [actions(readTemplate(key)), key]));
  return { name, identify: contract => templates.get(actions(contract)) };
}

export function recentContracts(storage, template) {
  const { name, identify } = templateLookup(template);
  const result = taskReferences(storage, identify, name);
  const english = resolveLanguage() === 'en';
  const exclude = english
    ? 'To exclude this contract from future task references, run gidd <task-id>.ref exclude.'
    : '如不希望后续任务参考本任务合同，运行 gidd <任务编号>.ref exclude。';
  const summary = english
    ? `Available contracts: ${result.total}. Showing up to 3 most recent contracts. Filter by template with gidd task.contract.recent <name>. `
    : `共 ${result.total} 份可参考合同，最多显示最近 3 份。按模板筛选请运行 gidd task.contract.recent <模板名>。`;
  return { ...(name && { template: name }), contract_template_directory: directory, ...result,
    hint: name ? exclude : summary + exclude };
}
