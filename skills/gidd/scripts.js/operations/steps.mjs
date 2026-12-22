import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { remoteAddress } from '../shared/config.mjs';
import { configuredIssueRepository } from '../shared/remote-binding.mjs';
import { issueUrl } from '../shared/issue-identity.mjs';
import { stepsWithCommands } from '../shared/flow/steps.mjs';
import { documentHash, issueText } from '../shared/issue-sync.mjs';
import { issueDocument } from '../shared/local-tasks.mjs';
import { resolveLanguage } from '../shared/language.mjs';
import { activeTaskIds, taskState } from '../shared/task-directory.mjs';

function inspectDocument(directory, baseline) {
  const path = join(directory, 'issue.md');
  try {
    const document = issueDocument(directory);
    const { title, template } = document;
    // Use the same normalization as workspace preparation, not the raw file hash.
    const changed = !!baseline && documentHash(issueText(document)) !== baseline;
    return { format: { path, valid: true, template, title }, changed };
  } catch (error) {
    if (!['draft_issue_invalid', 'issue_document_unreadable', 'reparse_path'].includes(error.message)) throw error;
    return { format: { path, valid: false, code: error.message } };
  }
}

function flowGuidance(error, repository, retry, english) {
  const field = error.details?.field;
  const problem = error.details?.problem;
  if (english) {
    let instruction;
    if (problem === 'empty' || problem === 'missing')
      instruction = 'Run gidd task.flow.helper to choose a template by requirements source and delivery method. Run gidd task.flow.recent <name> to review previous authorizations and checks. Confirm each step’s authorization (ask or auto) with the user for this task. Use the selected template to complete the flow at flow_path.';
    else if (problem === 'toml') instruction = 'Check the UTF-8 encoding and TOML syntax of flow.toml.';
    else if (problem === 'unreadable') instruction = 'Check that flow_path points to a readable regular file of at most 1 MiB.';
    else if (error.message === 'repository_root_mismatch' || field?.endsWith('target.repository')) instruction = 'Set target.repository to ' + repository + '.';
    else if (field?.endsWith('github.issue.number')) instruction = 'Set github.issue.number to the number of an existing GitHub Issue.';
    else if (field?.endsWith('.error_authorization')) instruction = 'Check the template for this step. Set error_authorization to ask or auto if required.';
    else if (field?.endsWith('.authorization')) instruction = 'Set authorization to ask for confirmation or auto for work within the agreed scope.';
    else if (field === 'steps' || field?.endsWith('.action')) instruction = 'Check the step count, action names and order against the template.';
    else instruction = 'Check ' + (field ?? 'flow.toml') + ' against the template.';
    return instruction + ' Save the flow and rerun ' + retry + '.';
  }
  if (problem === 'empty' || problem === 'missing')
    return '运行 gidd task.flow.helper，按需求来源和交付方式选择模板。再运行 gidd task.flow.recent <模板名>，参考同类任务流的授权和检查约定。与用户确认本次任务的各步授权（ask 或 auto），按所选模板填写 flow_path 指向的任务流。保存后再次运行 ' + retry + '。';
  if (problem === 'toml') return '请检查 flow.toml 的 UTF-8 编码和 TOML 语法，修正后运行 ' + retry + '。';
  if (problem === 'unreadable') return '请确认 flow_path 指向可读取的普通文件，大小不超过 1 MiB，再运行 ' + retry + '。';
  if (error.message === 'repository_root_mismatch' || field?.endsWith('target.repository'))
    return '请将 target.repository 设为本任务的仓库路径 ' + repository + '，保存后再次运行 ' + retry + '。';
  if (field?.endsWith('github.issue.number'))
    return '请将 github.issue.number 设为已有的 GitHub Issue 编号，保存后再次运行 ' + retry + '。';
  if (field?.endsWith('.error_authorization'))
    return '请对照所选模板检查此步骤是否需要错误处理授权；需要时填写 ask 或 auto，保存后再次运行 ' + retry + '。';
  if (field?.endsWith('.authorization'))
    return '请填写该步骤的授权。ask 要求执行前询问用户，auto 允许在约定范围内执行。保存后再次运行 ' + retry + '。';
  if (field === 'steps' || field?.endsWith('.action'))
    return '请对照所选交付模式的模板核对步骤数量、动作名称和顺序，保存后再次运行 ' + retry + '。';
  return '请对照模板补全或修正字段 ' + field + '，保存后再次运行 ' + retry + '。';
}

export function configureFlow(directory, repository, error) {
  const blank = ['empty', 'missing'].includes(error.details?.problem);
  const helper = 'gidd task.flow.helper';
  const retry = 'gidd ' + basename(directory) + '.steps';
  return {
    directory, flow_path: join(directory, 'flow.toml'), phase: 'configure_flow',
    hint: flowGuidance(error, repository, retry, resolveLanguage() === 'en'),
    ...(blank ? { next: helper } : { helper }),
    ...(error.details?.field ? { field: error.details.field } : {}),
  };
}

function authorizationHint({ action, before, authorization }, english) {
  if (english) {
    const check = before ? 'complete the before check, then ' : '';
    const grant = authorization === 'ask' ? 'get user approval for this step (ask). ' : 'proceed within the agreed scope (auto). ';
    return 'For ' + action + ', ' + check + grant;
  }
  const check = before ? '先完成 before 检查，再' : '';
  const grant = authorization === 'ask' ? '按 ask 约定询问用户并取得本次确认。' : '按 auto 授权在约定范围内继续。';
  return '在 ' + action + ' 步骤中，' + check + grant;
}

// Only report what local files establish. A valid document does not prove that
// the user approved it or that any later step has been completed.
function stepsHint({ format, changed }, first, { id, sync, english }) {
  if (format.code === 'reparse_path' || (format.code === 'issue_document_unreadable' && existsSync(format.path)))
    return english ? 'Check that issue.md is a readable regular file.' : '请确认 issue.md 是可读取的普通文件。';

  if (changed) {
    const check = 'gidd ' + id + '.issue.compare';
    return english
      ? 'issue.md differs from the last synchronized copy. Run ' + check + ' to compare it with GitHub before continuing.'
      : 'issue.md 与上次同步的内容不同。请先运行 ' + check + ' 核对本地和 GitHub 上的需求。';
  }

  if (first.action === 'issue_pull') {
    if (sync?.status === 'unverified' || !format.valid) {
      const emptyBody = format.code === 'draft_issue_invalid'
        ? english ? 'If the GitHub Issue body is empty, add the requirements and acceptance criteria on GitHub first. '
          : '若 GitHub Issue 正文为空，请先在 GitHub 补充需求和验收清单。'
        : '';
      return emptyBody + authorizationHint(first, english) + (english
        ? 'Run ' + first.command + ' to pull the requirements into issue.md. Review them at issue_confirm.'
        : '运行 ' + first.command + ' 将需求拉取到 issue.md，再按 issue_confirm 核对需求和验收清单。');
    }
    if (format.template) return english
      ? 'issue.md matches the initial template. Check the linked GitHub Issue for the requirements and acceptance criteria.'
      : 'issue.md 与初始模板相同。请核对关联的 GitHub Issue 是否已填写需求和验收清单。';
  } else if (format.template) {
    return english ? 'issue.md is still the initial template. Complete it first.' : 'issue.md 仍是初始模板，应优先完善。';
  } else if (!format.valid) {
    const reason = english ? 'issue.md is missing or incomplete. ' : 'issue.md 缺失或内容不完整。';
    return reason + authorizationHint(first, english) + (english
      ? 'Write the task title as a level-one heading in issue.md. Include requirements and acceptance criteria in the body.'
      : '在 issue.md 中用一级标题填写任务名称，在正文中写明需求和验收清单。');
  }
  const writing = first.action === 'issue_write';
  if (english) return 'Check progress against the conversation. ' +
    (writing ? 'If the requirements or acceptance criteria are incomplete, follow issue_write. ' : '') +
    'If the document is ready but unconfirmed, follow issue_confirm. Apply each step’s checks and authorizations in flow order.';
  return '请结合对话核对进度。' + (writing ? '若需求或验收清单未写完，按 issue_write 继续填写。' : '') +
    '若内容已齐但尚未确认，按 issue_confirm 核对。按任务流中的步骤顺序和各步的检查、授权约定继续。';
}

export function credentialSummary(flow, { mode, recordedAccount, publication }, id, english = resolveLanguage() === 'en') {
  if (!mode.startsWith('github-issue.')) return {};
  const account = flow.github?.account;
  return {
    github: {
      source: account ? 'flow' : 'gh_default',
      ...publication,
      ...(account && { account }),
      ...(recordedAccount && { recorded_account: recordedAccount }),
      hint: publication?.repository_error
        ? (english ? 'Cannot determine the Issue destination. Set github.repository to owner/project in flow.toml or check the Git push repository.'
          : '无法确定 Issue 发布仓库。请在 flow.toml 中设置 github.repository 为 owner/project，或核对 Git 推送仓库。')
        : english
          ? `Run gidd ${id}.doctor to verify the repository and GitHub account. If you need to sign in, run gidd ${id}.gh.auth.`
          : `运行 gidd ${id}.doctor 核验仓库和 GitHub 账号。需登录时，运行 gidd ${id}.gh.auth。`,
    },
    ...(flow.push_from && { git: { credential_provider: flow.git?.credential_provider ?? 'native' } }),
  };
}

function publicationHint(document, steps, recovery, english) {
  if (recovery) {
    const push = steps.find(step => step.action === 'issue_push');
    const inspect = recovery === 'number' ? (english
      ? 'Check GitHub for the original Issue. Only after verifying it, set github.issue.number in this flow. '
      : '创建结果不明。请在 GitHub 核对原请求创建的 Issue，确认后在当前任务流中补填 github.issue.number。') : '';
    return inspect + authorizationHint(push, english) + (english
      ? 'Run ' + push.command + ' to finish registration without creating another Issue.'
      : '运行 ' + push.command + ' 补登记，不会再次创建 Issue。');
  }
  const cleanup = steps.at(-1);
  const changed = document.changed || !document.format.valid;
  return (english
    ? 'Issue published. ' + (changed ? 'Review the local issue.md before cleanup. The GitHub Issue will not be updated. ' : '')
    : 'Issue 已发布。' + (changed ? '本地 issue.md 有变动或无法读取。请先核对，远端 Issue 不会更新。' : '')) +
    authorizationHint(cleanup, english) + (english ? 'Run ' + cleanup.command + ' to archive the task.' : '运行 ' + cleanup.command + ' 归档任务。');
}

// A push sends the target branch history even when tasks use different receiving branches.
function sharedTargetHint(storage, id, branch, english) {
  const others = activeTaskIds(storage).filter(other => {
    if (other === id) return false;
    try {
      const state = taskState(join(storage.path, 'tasks', other));
      return state.local_workspace?.branch === branch ||
        ((state.workspace || state.preparation) && state.delivery?.mode !== 'github-issue.pr-create' && state.target_branch === branch);
    } catch (error) {
      // An unreadable sibling must not prevent inspection of this task.
      if (error.code || ['data_record_invalid', 'reparse_path'].includes(error.message)) return false;
      throw error;
    }
  });
  if (!others.length) return '';
  return english
    ? ' Other tasks share the target branch ' + branch + ' (' + others.join(', ') + '). Check the outgoing commits. The push may include their changes.'
    : ' 任务 ' + others.join('、') + ' 也使用任务目标分支 ' + branch + '。推送可能包含其他任务的提交，请先核对待推送的提交。';
}

// Show the proposed direction before registration without contacting GitHub.
function contributionSummary(directory, flow, prNumber) {
  const { github, git, target } = flow;
  const upstream = configuredIssueRepository(flow);
  const branch = git.work_branch ?? 'gidd-issue-' + github.issue.number;
  return {
    issue_url: issueUrl(upstream, github.issue.number),
    fetch: { repository: upstream, branch: git.fetch_branch ?? target.branch },
    head: { repository: remoteAddress(git.push_url).identity, branch: git.push_branch ?? branch },
    base: { repository: upstream, branch: target.branch },
    work_branch: branch, pr_path: join(directory, 'pr.md'),
    ...(prNumber && { pr_url: upstream + '/pull/' + prNumber }),
  };
}

function issueOverview(directory, flow, { issue_sync, baseline, recovery }, display) {
  const id = basename(directory);
  const english = resolveLanguage() === 'en';
  const document = inspectDocument(directory, baseline);
  const steps = stepsWithCommands(flow, id, display);
  const hint = flow.workspace === 'none' && (recovery || display.showCleanup)
    ? publicationHint(document, steps, recovery, english)
    : stepsHint(document, steps[0], { id, sync: issue_sync, english });
  return { document, hint, steps };
}

export function checkLocalIssue(directory, flow, state, registered) {
  const { document, hint } = issueOverview(directory, flow, state, { showCleanup: registered });
  const { path: issue_path, ...format } = document.format;
  const { issue_sync, baseline } = state;
  return {
    issue_path, format, hint,
    ...(issue_sync && { issue_sync: { ...issue_sync, ...(baseline && format.valid && { local_changed: document.changed }) } }),
  };
}

export function taskSteps(directory, flow, state, display) {
  const id = basename(directory);
  const english = resolveLanguage() === 'en';
  const note = 'gidd ' + id + '.note';
  const { hint, steps } = issueOverview(directory, flow, state, display);
  const { issue_sync } = state;
  return {
    hint: flow.push_from === 'target'
      ? hint + sharedTargetHint(display.storage, id, flow.target.branch, english) : hint,
    ...credentialSummary(flow, display, id, english),
    ...(display.mode === 'github-issue.pr-create' && { contribution: contributionSummary(directory, flow, display.prNumber) }),
    ...(issue_sync && { issue_sync }), steps_prompt: flow.steps_prompt, steps,
    notes: { hint: english ? 'Read notes with ' + note + ' or append one with ' + note + ' "<text>".'
      : '用 ' + note + ' 查看笔记，用 ' + note + ' "<text>" 追加笔记。' },
  };
}
