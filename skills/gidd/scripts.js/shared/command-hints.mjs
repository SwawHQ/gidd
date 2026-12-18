import { resolveLanguage } from './language.mjs';

// Tool and configuration hints go to stderr. Task and worktree hints stay in the JSON report.
export function bindingHint(language = resolveLanguage()) {
  return language === 'en'
    ? 'Run tools.ensure.cmd to prepare shared tools and rebuild bindings.'
    : '请运行 tools.ensure.cmd 准备共享工具并重新建立工具绑定。';
}

export function commandHint(reason, route, error = {}, language = resolveLanguage()) {
  const english = language === 'en';
  const numbered = /^\d+\./.test(route);
  const id = /^\d+(?:\.|$)/.test(route) ? route.split('.')[0] : '<task-id>';
  switch (reason) {
    case 'pr_document_unreadable':
    case 'draft_pr_invalid':
      return english
        ? 'Write pr.md in the task directory. Start with # followed by a space and the PR title. Include a nonempty body.'
        : '请在任务目录中填写 pr.md。首行用一级标题填写 PR 标题，正文不能为空。';
    case 'pr_document_changed':
      return english
        ? 'Compare pr.md with the open PR. Confirm the title and body before continuing.'
        : '请对照 pr.md 和已创建的 PR，确认标题和正文后再继续。';
    case 'delivery_repository_unavailable':
      return english
        ? 'Check that the task account can read the repository in details.repository. If the fork is missing, prepare it before retrying.'
        : '请核对任务账号能否读取 details.repository 指定的仓库。若缺少 Fork，请先准备好再重试。';
    case 'delivery_repository_mismatch':
      return english
        ? 'Check that github.repository identifies the fetch repository and both Git URLs use the same host.'
        : '请检查 github.repository 是否指向拉取来源仓库，以及两个 Git 地址的主机名是否一致。';
    case 'delivery_fork_network_mismatch':
      return english
        ? 'Use the upstream repository or an existing fork in the same GitHub fork network for git.push_url.'
        : '请将 git.push_url 指向上游仓库或同一 GitHub Fork 网络中的已有仓库。';
    case 'delivery_push_permission_denied':
      return english
        ? 'Check the push repository and whether the selected account can write to it.'
        : '请核对推送仓库的状态和所选账号的写入权限。';
    case 'pr_creation_unconfirmed':
      return english
        ? 'Check GitHub for the original PR. If it is open and still matches the task, rerun the same .pr-create command to register it.'
        : '请在 GitHub 核对原 PR。若原 PR 仍开放且符合合同约定，请重试同一条 .pr-create 命令补登记。';
    case 'pr_binding_mismatch':
      return english
        ? 'Check the registered PR and the matching open PR before continuing.'
        : '请核对已登记的 PR 和匹配的开放 PR，再继续。';
    case 'pr_draft':
      return english
        ? `When ready for review, run gidd ${id}.pr-create --ready ${error.details.pr}, then retry gidd ${id}.merge.`
        : `PR 可供审查时，运行 gidd ${id}.pr-create --ready ${error.details.pr}，再重试 gidd ${id}.merge。`;
    case 'credential_host_mismatch':
      return english
        ? 'The gh credential provider uses the push repository host. Check the HTTPS fetch URL or use native Git credentials for separate hosts.'
        : 'gh 凭据使用推送仓库的主机。请核对 HTTPS 拉取地址。若拉取与推送使用不同主机，请改用 Git 原生凭据。';
    case 'enterprise_token_host_mismatch':
      return english
        ? 'GH_HOST is missing or differs from the remote host. Verify the Enterprise token host before setting GH_HOST, or remove the token from this shell.'
        : '未设置 GH_HOST，或其值与远端主机不符。请核对签发 Enterprise 令牌的主机后设置 GH_HOST，或从当前终端移除该令牌。';
    case 'task_required':
      if (route.endsWith('.gh.auth') || route === 'task.new') {
        return english
          ? 'Run gidd task to find the active task number.'
          : '运行 gidd task 查找当前任务编号。';
      }
      return english
        ? `Register and prepare the Issue with gidd ${id}.workspace.prepare.`
        : `运行 gidd ${id}.workspace.prepare 登记 Issue 并准备工作区。`;
    case 'replacement_pending':
      return english
        ? 'Finish the handoff using the old task cleanup command. The replacement becomes available after cleanup.'
        : '请用旧任务的清理命令完成交接。清理完成后才能领取接替任务。';
    case 'issue_binding_required':
      return english
        ? `Publish the task with gidd ${id}.issue.push or set github.issue.number to an existing Issue.`
        : `请运行 gidd ${id}.issue.push 发布需求，或将 github.issue.number 设为已有 Issue 的编号。`;
    case 'issue_pull_required':
      return english
        ? `The Issue copy is missing, unverified or changed. Follow the issue_pull authorization and run gidd ${id}.issue.pull. Review the requirements and acceptance criteria before preparing the workspace.`
        : `Issue 副本缺失、未经核验或已有变动。请按 issue_pull 的授权约定运行 gidd ${id}.issue.pull。准备工作区前，请核对需求和验收清单。`;
    case 'issue_body_required':
      return english
        ? `The Issue body is empty. Run gidd ${id}.issue.compare for the recovery steps allowed by this task.`
        : `Issue 正文为空。请运行 gidd ${id}.issue.compare 查看本任务可用的恢复步骤。`;
    case 'task_registration_pending':
      return english
        ? `Registration is incomplete. Repeat gidd ${id}.workspace.prepare to continue.`
        : `任务登记尚未完成。请再次运行 gidd ${id}.workspace.prepare 继续登记。`;
    case 'account_token_unavailable':
      if (numbered) {
        return english
          ? `Run gidd ${id}.gh.auth to sign in and verify the task account.`
          : `请运行 gidd ${id}.gh.auth 登录并核验任务账号。`;
      }
      return english
        ? 'Check the GitHub credentials with gidd gh auth status.'
        : '请运行 gidd gh auth status 核对 GitHub 凭据。';
    case 'push_ssh_write_denied':
      return english
        ? 'Check which SSH identity Git uses for this repository. Verify that the account has write access, then retry the push.'
        : '请检查 Git 访问此仓库时使用的 SSH 身份。确认该账号有写入权限后再推送。';
    case 'pr_push_required':
      return english
        ? `Run gidd ${id}.push to publish the current working commit, then retry.`
        : `请运行 gidd ${id}.push 推送工作分支的当前提交，再重试。`;
    case 'unexpected_account':
      if (numbered) {
        return english
          ? `The GitHub login differs from the contract or task registration. Run gidd ${id}.doctor.`
          : `当前 GitHub 账号与合同或任务登记不符。请运行 gidd ${id}.doctor 核对。`;
      }
      return english
        ? 'Check the GitHub account with gidd gh auth status.'
        : '请运行 gidd gh auth status 核对 GitHub 账号。';
    case 'issue_ambiguous':
      return english
        ? 'Multiple workspace records match this Issue. Inspect local records before continuing.'
        : '多个工作区记录与此 Issue 匹配。请核对本地记录后再继续。';
    case 'task_workspace_changed':
      return english
        ? 'The task and workspace records disagree. Inspect local records before continuing.'
        : '任务记录与工作区记录不一致。请核对本地记录后再继续。';
    case 'issue_creation_record_too_large':
      return english
        ? 'Shorten issue.md and retry the same task. The Issue recovery record must fit within 8 MiB.'
        : 'Issue 创建恢复记录不能超过 8 MiB。请缩短 issue.md 的内容后重试原任务。';
    case 'issue_creation_unconfirmed': {
      const recovery = error.workspace?.delivery?.mode === 'github-issue.publish' ? 'issue.push' : 'workspace.prepare';
      return english
        ? `Check GitHub for the original Issue. Only after confirming it, set github.issue.number in the same contract and run gidd ${id}.${recovery}.`
        : `请先在 GitHub 核对原请求创建的 Issue。确认后，在原合同中填写 github.issue.number，再运行 gidd ${id}.${recovery}。`;
    }
    case 'issue_publication_number_invalid':
      return english
        ? 'Remove github.issue.number. A publish-only task accepts a number only to recover its own interrupted request.'
        : '请移除 github.issue.number。仅发布任务只在恢复本任务中断的创建请求时接受 Issue 编号。';
    case 'issue_publication_mismatch':
      return english
        ? `Check the Issue number, author, open state, title and body on GitHub against the original request. Once they match, retry gidd ${id}.issue.push to register the same Issue.`
        : `请将 GitHub 上的 Issue 编号、作者、开放状态、标题和正文与原请求逐项核对。一致后，重试 gidd ${id}.issue.push 登记同一条 Issue。`;
    case 'issue_publication_incomplete':
      return english
        ? `Repeat gidd ${id}.issue.push to complete local registration before cleanup.`
        : `请在清理前再次运行 gidd ${id}.issue.push 完成本地登记。`;
    case 'archive_unexpected_file':
      return english
        ? `GIDD kept the unexpected file or directory. Review the reported path, move the item outside the task directory, then retry gidd ${id}.cleanup.`
        : `GIDD 已保留额外的文件或目录。请核对所列路径，将其移出任务目录，再重试 gidd ${id}.cleanup。`;
    case 'task_archive_conflict':
      return english
        ? 'Review the files at the reported directory path and move that folder outside tasks. Leave staged_directory in place, then retry the original task’s .cleanup.'
        : '请核对所列 directory 中的文件，将该目录移到 tasks 之外。保留 staged_directory 原位，再重试原任务的 .cleanup。';
    case 'issue_creation_pending':
      return english
        ? 'An unfinished creation request is recorded. Repeat its original command, or inspect create-pending.json and resolve that request first.'
        : '还有未完成的 Issue 创建请求。请重试原命令，或检查 create-pending.json，先处理该请求。';
    case 'issue_copy_required':
      return english
        ? `The local Issue copy is missing. Repeat gidd ${id}.workspace.prepare to complete registration.`
        : `本地 Issue 副本缺失。请再次运行 gidd ${id}.workspace.prepare 完成登记。`;
    case 'issue_binding_mismatch':
      return english
        ? 'Check github.issue.number and the remote against state.json or create-pending.json. If Issue creation was interrupted, restore the original contract and verify the result on GitHub before retrying.'
        : '请对照 state.json 或 create-pending.json 核对 github.issue.number 和远端。若创建 Issue 时中断，请恢复原合同并在 GitHub 核对结果后再重试。';
    case 'worktree_preparation_pending':
      return english
        ? `Preparation is incomplete. Repeat gidd ${id}.workspace.prepare, or run gidd ${id}.cleanup to abort preparation.`
        : `工作区准备尚未完成。请再次运行 gidd ${id}.workspace.prepare，或运行 gidd ${id}.cleanup 撤销准备。`;
    case 'issue_copy_invalid':
      return english
        ? 'Inspect the task directory. Its Issue copy must be a regular file.'
        : '请检查任务目录。Issue 副本必须是普通文件。';
    case 'delivery_context_exists':
      return english
        ? `Another task is using the main worktree. Inspect gidd ${id}. Resume with gidd ${id}.workspace.prepare. After delivery, run gidd ${id}.cleanup before starting a new task.`
        : `另一任务正在使用主工作区。请用 gidd ${id} 查看任务，用 gidd ${id}.workspace.prepare 继续。交付后先运行 gidd ${id}.cleanup，再开始新任务。`;
    case 'issue_registered':
      if (error.details?.source) {
        return english
          ? 'Another task created this Issue. Complete registration using the original contract at the reported source path.'
          : '另一任务已创建此 Issue。请用所列 source 路径中的原合同完成登记。';
      }
      return english
        ? 'This Issue number already has a local task record. Run gidd task to find the owner.'
        : '此 Issue 编号已有本地任务记录。请运行 gidd task 查找对应任务。';
    case 'delivery_target_branch_required':
      return english
        ? 'Check out the intended target branch in the target repository, then prepare the workspace again.'
        : '请在目标仓库检出预期的任务目标分支，再准备工作区。';
    case 'delivery_target_ahead':
      return english
        ? 'The local target branch is ahead of its remote counterpart. Inspect unpublished commits or a remote history rewrite, resolve the difference, then retry workspace preparation. Nothing was pushed or reset.'
        : '本地任务目标分支领先于对应的远端分支。请检查未推送的提交或远端历史改写，处理差异后再准备工作区。GIDD 未推送或重置分支。';
    case 'delivery_target_diverged':
      return english
        ? 'Local and remote target histories have diverged. Resolve the target branch history before preparing a new workspace. Local changes are retained.'
        : '任务目标分支的本地与远端历史已分叉。GIDD 已保留本地修改。请处理分叉后再准备新工作区。';
    case 'delivery_target_dirty':
      return english
        ? 'The target checkout has uncommitted changes. Preserve or finish them before retrying the target update.'
        : '任务目标分支所在的工作区有未提交修改。请先保存或完成这些修改，再重试更新。';
    case 'delivery_target_busy':
      return english
        ? 'The target checkout has an unfinished Git operation or a Git lock. Resolve it before retrying the target update.'
        : '任务目标分支所在的工作区有未完成的 Git 操作或 Git 锁。请处理后再重试更新。';
    case 'delivery_target_index_flags':
      return english
        ? 'The target index hides tracked changes. Inspect assume-unchanged or skip-worktree flags before retrying the target update.'
        : '任务目标分支的索引可能隐藏已跟踪文件的修改。请核对 assume-unchanged 或 skip-worktree 标记后再重试更新。';
    case 'delivery_target_changed':
      return english
        ? 'The target branch changed during this command. Inspect the current branches and workspace records before retrying.'
        : '执行命令期间，任务目标分支已发生变化。请核对当前分支和工作区记录后再重试。';
    case 'delivery_merge_changed':
      return english
        ? 'The saved squash plan differs from the current branches or arguments. Inspect the target checkout and saved plan, and resolve the difference with Git before continuing.'
        : '保存的 squash 计划与当前分支或参数不符。请核对目标工作区和计划，用 Git 处理差异后再继续。';
    case 'delivery_merge_unconfirmed':
      return english
        ? 'The local merge result is not confirmed. Inspect the target checkout, commit history and saved squash plan before continuing.'
        : '本地合并结果尚未确认。请核对目标工作区、提交历史和保存的 squash 计划后再继续。';
    case 'workspace_branch_changed':
      return english
        ? 'The checkout differs from the recorded working branch. Inspect the expected and actual branches, restore the working branch, then retry.'
        : '当前检出的分支与登记的工作分支不符。请核对预期分支和实际分支，恢复工作分支后再重试。';
    case 'worktree_branch_mismatch':
      return english
        ? 'The checkout differs from the recorded working branch. Inspect the expected and actual branches before retrying.'
        : '当前检出的分支与登记的工作分支不符。请核对预期分支和实际分支后再重试。';
    case 'delivery_context_required':
      if (route === 'task.new') {
        return english
          ? 'Use gidd task.new --replace only for a task with a registered GitHub Issue. Run gidd task to check the task records.'
          : 'gidd task.new --replace 仅适用于已登记 GitHub Issue 的任务。请运行 gidd task 核对任务记录。';
      }
      return english
        ? `No local workspace is recorded for this Issue. Run gidd worktree, then prepare the workspace with gidd ${id}.workspace.prepare.`
        : `此 Issue 尚未登记本地工作区。请用 gidd worktree 检查工作树，再运行 gidd ${id}.workspace.prepare 准备工作区。`;
    case 'delivery_target_checkout_required':
      return english
        ? `Check out the recorded target branch in its intended directory, then retry ${id}.merge.`
        : `请在指定目录检出已登记的任务目标分支，再重试 ${id}.merge。`;
    case 'pr_head_changed':
      return english
        ? 'The PR head differs from the local working branch commit. Inspect and synchronize the intended changes before retrying.'
        : 'PR 的最新提交与本地工作分支的提交不符。请核对并同步预期修改后再重试。';
    case 'pr_merge_pending':
      return english
        ? 'The PR is not confirmed merged. Inspect its checks, branch rules or queue before retrying. Retain the workspace.'
        : '尚未确认 PR 已合并。请保留工作区，核对 PR 的检查结果、分支规则或合并队列后再重试。';
    case 'delivery_target_not_synced':
      return english
        ? `Run gidd ${id}.target-sync before closing the Issue.`
        : `关闭 Issue 前，请运行 gidd ${id}.target-sync。`;
    case 'issue_link_failed':
      return english
        ? `GitHub rejected the Development association. Inspect permissions and API availability, then retry ${id}.close-issue.`
        : `GitHub 拒绝建立 Development 关联。请检查权限和 API 可用性，再重试 ${id}.close-issue。`;
    case 'issue_link_unconfirmed':
      return english
        ? `The Development association is not confirmed. Inspect the Issue and retry ${id}.close-issue. Resources are retained.`
        : `尚未确认 Development 关联。GIDD 已保留资源。请检查 Issue，再重试 ${id}.close-issue。`;
    case 'issue_links_incomplete':
      return english
        ? 'The Issue has more PR associations than this command can inspect. Inspect its Development links before retrying.'
        : '此 Issue 关联的 PR 数量超出本命令的检查上限。请检查 Development 关联后再重试。';
    case 'issue_close_reason_mismatch':
      return english
        ? 'The Issue is closed. GitHub did not confirm the requested reason. Check the closure details on GitHub.'
        : '此 Issue 已关闭，GitHub 未确认所选的关闭原因。请在 GitHub 核对关闭记录。';
    case 'issue_close_unconfirmed':
      return english
        ? 'Issue closure is not confirmed. Check the state and reason on GitHub, then retry the same command. GIDD kept the task resources.'
        : '尚未确认 Issue 已关闭。GIDD 已保留任务资源。请在 GitHub 核对状态和关闭原因，再重试原命令。';
    case 'worktree_branch_exists':
      return english
        ? 'The generated working branch already exists. Inspect it and worktree. Continue its recorded task or resolve the existing branch before preparing this Issue again.'
        : '生成的工作分支已存在。请核对该分支和工作树，继续已登记的任务，或处理已有分支后再为此 Issue 准备工作区。';
    case 'delivery_remote_branch_exists':
      return english
        ? 'The receiving branch name conflicts with an existing branch on the push remote. Check git.push_branch in the contract.'
        : '接收分支名称与推送远端的已有分支冲突。请检查合同中的 git.push_branch。';
    case 'delivery_push_branch_changed':
      return english
        ? 'Inspect the remote PR source branch. Its state differs from the last push confirmed by this task.'
        : '请核对远端 PR 源分支。当前状态与本任务上次确认的推送结果不同。';
    case 'delivery_push_unconfirmed':
      return english
        ? `Verify who updated the remote branch in the hosting service activity log. Only after confirming this task made the update, run gidd ${id}.push --confirm <commit> with the reported commit.`
        : `请在托管平台的活动记录中核对远端分支更新者。仅在确认本任务已更新该分支后，使用所列提交运行 gidd ${id}.push --confirm <commit>。`;
    case 'delivery_push_confirmation_invalid':
      return english
        ? 'Confirmation requires a pending PR push with the same full commit ID on the recorded remote branch.'
        : '确认推送时，须有待确认的 PR 推送记录。登记的远端分支和完整提交 ID 必须与该记录一致。';
    case 'delivery_push_branch_in_use':
      return english
        ? 'Another active task uses this remote branch. Check owner_issue and push_branch in the error details.'
        : '另一活动任务正在使用此远端分支。请检查错误详情中的 owner_issue 和 push_branch。';
    case 'workspace_released':
      return english
        ? 'This dedicated worktree has already been released. Start a new task for a new Issue. Its directory may be reused.'
        : '此专用工作树已释放。请为新的 Issue 新建任务。GIDD 可以复用该目录。';
    case 'worktree_not_released':
      return english
        ? `This directory has not been released. After delivery, run gidd ${id}.cleanup before gidd worktree.remove <path>.`
        : `此目录尚未释放。交付后先运行 gidd ${id}.cleanup，再运行 gidd worktree.remove <path>。`;
    case 'worktree_state_changed':
      return english
        ? 'The Git checkout no longer matches its verified state. Inspect the registered directory before retrying.'
        : 'Git 工作区已偏离核验时的状态。请检查已登记的目录后再重试。';
    case 'worktree_target_repository_protected':
      return english
        ? `The target repository checkout cannot be removed by worktree.remove. Use ${id}.cleanup after delivery.`
        : `worktree.remove 不能移除目标仓库的主工作区。请在交付后运行 ${id}.cleanup。`;
    case 'worktree_unknown_selector':
      if (route === 'worktree' || route.startsWith('worktree.')) {
        return english
          ? 'No GIDD worktree is registered at this directory. Use gidd worktree to find its path.'
          : '此目录没有已登记的 GIDD 工作树。请运行 gidd worktree 查找工作树路径。';
      }
      return english
        ? 'No GIDD workspace record matches this Issue. Use gidd worktree to inspect registered workspaces.'
        : '没有与此 Issue 匹配的工作区记录。请运行 gidd worktree 检查已登记的工作区。';
    case 'worktree_pr_not_found':
      return english
        ? 'No merged PR matches the recorded repository, branches and working branch commit. Resources are retained. Inspect delivery before retrying.'
        : '没有已合并的 PR 与登记的仓库、分支及工作分支提交匹配。GIDD 已保留资源。请核对交付结果后再重试。';
    case 'worktree_pr_ambiguous':
      return english
        ? 'Multiple merged PRs match this working branch and commit. Resources are retained. Inspect the conflicting delivery records.'
        : '多个已合并的 PR 与此工作分支和提交匹配。GIDD 已保留资源。请核对冲突的交付记录。';
    case 'worktree_pr_discovery_incomplete':
      return english
        ? 'PR discovery could not inspect the complete matching history. Resources are retained. Inspect delivery before retrying.'
        : '无法查完所有匹配的 PR 记录。GIDD 已保留资源。请核对交付结果后再重试。';
  }
}
