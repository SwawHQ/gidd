import { lstatSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { usesIssuePull } from '../../shared/flow/steps.mjs';
import { resolveLanguage } from '../../shared/language.mjs';
import { issueDocument } from '../../shared/local-tasks.mjs';
import { taskArchiveConflict } from '../../shared/task-directory.mjs';
import { referenceCandidates, referenceFlow } from '../../shared/task-records.mjs';
import { templateLookup } from '../flow-helper.mjs';

function recentIssues(storage, current, identify, template) {
  const candidates = [], warnings = [];
  for (const candidate of referenceCandidates(storage, warnings)) {
    const { task, source } = candidate;
    if (task === current || (source === 'local' && taskArchiveConflict(storage, task))) continue;
    const directory = dirname(candidate.path);
    const path = join(directory, 'issue.md');
    try {
      const stat = lstatSync(path);
      // An archive is dated by cleanup, even when issue.md was last edited much earlier.
      if (stat.isFile()) candidates.push({ task, source, directory, path, time: candidate.time ?? stat.mtimeMs });
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  const recent = [];
  for (const { task, source, directory, path } of candidates.sort((a, b) => b.time - a.time || Number(b.task) - Number(a.task))) {
    try {
      const reference = referenceFlow(join(directory, 'flow.toml'), source);
      if (!reference || identify(reference.flow) !== template) continue;
      const document = issueDocument(directory);
      if (document.template) continue;
      recent.push({ task, source: reference.source, title: document.title, path });
      if (recent.length === 3) break;
    } catch (error) {
      if (!['draft_issue_invalid', 'issue_document_unreadable', 'reparse_path'].includes(error.message)) throw error;
    }
  }
  return { recent, ...(warnings.length && { archive_warnings: warnings }) };
}

function guidance(flow, english) {
  if (usesIssuePull(flow)) return english
    ? 'Follow issue_pull to obtain the GitHub Issue. At issue_confirm, review the scope and acceptance criteria. Ask about missing details before development.'
    : '按 issue_pull 的约定拉取 GitHub Issue。在 issue_confirm 中核对范围和验收条件。需求不明确时，先向用户澄清。';
  const scope = flow.workspace === 'none'
    ? (english ? 'Describe the requested change for the maintainer. Check the destination and remove sensitive information before publishing. '
      : '向维护者说明期望的变更。发布前核对目标仓库，移除敏感信息。')
    : '';
  return scope + (english
    ? 'Use a level-one heading for the title. Describe the goal, scope and exclusions. For each acceptance criterion, give a check and its expected result. Resolve open questions with the user at issue_confirm.'
    : '用一级标题写任务名称。在正文中写明目标、范围和不做的事项。为每条验收条件写明检查方法和预期结果。在 issue_confirm 中与用户核对待确认事项。');
}

export function issueHelper(storage, directory, flow, filter) {
  const { name, identify } = templateLookup(filter);
  const template = identify(flow);
  const recentTemplate = name ?? template;
  return {
    template, issue_path: join(directory, 'issue.md'),
    ...(!usesIssuePull(flow) && { issue_template_path: fileURLToPath(new URL('../../../references/flow/issue.md', import.meta.url)) }),
    hint: guidance(flow, resolveLanguage() === 'en'),
    ...(name && { recent_template: name }),
    ...(recentTemplate ? recentIssues(storage, basename(directory), identify, recentTemplate) : { recent: [] }),
  };
}
