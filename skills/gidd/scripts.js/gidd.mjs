import { existsSync } from 'node:fs';
import { runTool, toolNames } from './commands/tool/index.mjs';
import { isAbsolute, resolve } from 'node:path';
import { configurationHint } from './shared/config.mjs';
import { doctor, parseDoctorArguments } from './commands/doctor/index.mjs';
import { printHelp } from './commands/help.mjs';
import { parseLangArguments, langCommand } from './commands/lang/index.mjs';
import { show } from './commands/set/show.mjs';
import { parseWorktreeArguments, runWorktree } from './commands/worktree/index.mjs';
import { parseIssueArguments, runIssue } from './commands/issue/index.mjs';
import { parseIssueTaskArguments, runIssueTask } from './commands/issue-task/index.mjs';
import { workspaceReport } from './shared/workspace-report.mjs';
import { diagnosticReport } from './shared/diagnostics.mjs';
import { currentRepository } from './shared/current-repository.mjs';
import { validTaskId } from './shared/task-directory.mjs';

// Keep validation order, output channels and exit codes at the CLI boundary.
export async function main(args, { boundRepository } = {}) {
  const route = (args.shift() || 'help').toLowerCase();
  if (toolNames.includes(route)) return runTool(route, args);
  const issueTask = /^([0-9]+)\.(workspace\.prepare|issue\.push)$/.exec(route);
  const taskDoctor = /^([0-9]+)\.doctor$/.exec(route);
  const command = taskDoctor ? 'doctor' : issueTask ? 'issue' : route === 'issue' ? 'unknown' : route.startsWith('worktree.') ? 'worktree'
    : route.startsWith('lang.') ? 'lang'
    : route === 'task' || route === 'task.new' || route === 'task.new.helper' || /^[0-9]+(?:\.|$)/.test(route) ? 'issue-task' : route;
  const repositoryCommand = ['issue', 'issue-task'].includes(command);
  const configurationCommand = ['set.show', 'lang'].includes(command);
  const schemas = { 'set.show': 'gidd.config/v1', lang: 'gidd.config/v1', doctor: 'gidd.doctor/v1', worktree: 'gidd.worktree/v1', issue: 'gidd.task-command/v1', 'issue-task': 'gidd.task-command/v1' };
  let schema = 'gidd.cli/v1';
  try {
    if (['help','--help','-h'].includes(command)) {
      if (args.length > 1) throw new Error('invalid_arguments');
      printHelp(args[0], boundRepository); return 0;
    }
    if (!Object.hasOwn(schemas,command)) throw new Error('unknown_command');
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('unsupported_platform');
    let worktreeOptions, commandOptions;
    if (repositoryCommand) {
      schema = schemas[command];
      commandOptions = command === 'issue' ? parseIssueArguments(route, args) : parseIssueTaskArguments(route, args);
      args = [];
    }
    if (command === 'lang') {
      schema = schemas.lang;
      commandOptions = parseLangArguments(route, args);
      args = [];
    }
    if (command === 'worktree') {
      schema = schemas.worktree;
      worktreeOptions = parseWorktreeArguments(route, args);
      args = [];
    }
    let doctorOptions;
    if (command === 'doctor') {
      doctorOptions = parseDoctorArguments(args);
      if (taskDoctor) {
        if (!validTaskId(taskDoctor[1])) throw new Error('invalid_arguments');
        doctorOptions.taskId = taskDoctor[1];
      }
      args = [];
    }
    if (args.length) throw new Error('invalid_arguments');
    const needsRepository = !configurationCommand && command !== 'doctor';
    const repository = needsRepository ? boundRepository || await currentRepository()
      : command === 'doctor' ? boundRepository || process.cwd() : undefined;
    if (repository && !isAbsolute(repository)) throw new Error('repository_must_be_absolute');
    if (needsRepository && repository && !existsSync(resolve(repository, '.git'))) throw new Error('not_git_repository_root');
    schema = schemas[command];
    let report;
    if (command === 'doctor') report = await doctor(repository, { ...doctorOptions, fixedRepository: !!boundRepository });
    else if (command === 'worktree') report = await runWorktree(repository, worktreeOptions);
    else if (command === 'issue') report = await runIssue(repository, commandOptions);
    else if (command === 'issue-task') report = await runIssueTask(repository, commandOptions);
    else if (command === 'lang') report = langCommand(repository, commandOptions);
    else if (command === 'set.show') report = show(repository);
    if (command === 'set.show') process.stdout.write(report.content);
    else console.log(JSON.stringify(repositoryCommand || command === 'worktree' ? workspaceReport(report) : report));
    // Explicit omissions and blocked local checks cannot establish readiness.
    // Preserve the existing zero exit for otherwise healthy, partial online probes.
    if (command === 'doctor' && report.checks?.some(item => item.status === 'not_checked' &&
      (!item.id.endsWith('..online') || ['disabled', 'not_declared'].includes(item.details?.code)))) return 1;
    return ['ready','local_ready','checks_passed','checks_incomplete'].includes(report.status) ? 0 : 1;
  } catch (error) {
    const reason = /^[a-z][a-z0-9_]*(?::[a-zA-Z0-9_.-]+)*$/.test(error.message) ? error.message : 'operation_failed';
    const bindingHint = reason.startsWith('tool_binding') ? 'Run tools.ensure.cmd to prepare shared tools and rebuild bindings.' : '';
    const hint = configurationHint(reason);
    if (bindingHint) console.error(bindingHint);
    if (hint) console.error(hint);
    const worktreeHints = {
      pr_binding_mismatch: 'Check the registered PR and the matching open PR before continuing.',
      pr_draft: reason === 'pr_draft' && 'When ready for review, run gidd ' + route.split('.')[0] + '.pr-create --ready ' + error.details.pr +
        ', then retry gidd ' + route.split('.')[0] + '.merge.',
      credential_host_mismatch: 'The gh credential provider uses the push repository host. Check the HTTPS fetch URL or use native Git credentials for separate hosts.',
      enterprise_token_host_mismatch: 'GH_HOST is missing or differs from the remote host. Verify the Enterprise token host before setting GH_HOST, or remove the token from this shell.',
      task_required: route.endsWith('.gh.auth') ? 'Run gidd task to find the active task number.' :
        'Register and prepare the Issue with gidd <task-id>.workspace.prepare.',
      replacement_pending: 'Finish the handoff using the old task cleanup command. The replacement becomes available after cleanup.',
      issue_binding_required: 'Publish the task with gidd <task-id>.issue.push or set github.issue.number to an existing Issue.',
      issue_pull_required: 'The Issue copy is missing, unverified or changed. Follow the issue_pull authorization and run gidd <task-id>.issue.pull. Review the requirements and acceptance criteria before preparing the workspace.',
      issue_body_required: 'The Issue body is empty. Run gidd <task-id>.issue.check for the recovery steps allowed by this task.',
      task_registration_pending: 'Registration is incomplete. Repeat gidd <task-id>.workspace.prepare to continue.',
      account_token_unavailable: /^\d+\./.test(route) ? 'Run gidd <task-id>.gh.auth to sign in and verify the task account.' :
        'Check the GitHub credentials with gidd gh auth status.',
      push_ssh_write_denied: 'Check which SSH identity Git uses for this repository. Verify that the account has write access, then retry the push.',
      pr_push_required: 'Run gidd <task-id>.push to publish the current working commit, then retry.',
      unexpected_account: /^\d+\./.test(route) ? 'The GitHub login differs from the contract or task registration. Run gidd <task-id>.doctor.' :
        'Check the GitHub account with gidd gh auth status.',
      issue_ambiguous: 'Multiple workspace records match this Issue. Inspect local records before continuing.',
      task_workspace_changed: 'The task and workspace records disagree. Inspect local records before continuing.',
      issue_creation_record_too_large: 'Shorten issue.md and retry the same task. The Issue recovery record must fit within 8 MiB.',
      issue_creation_unconfirmed: 'Check GitHub for the original Issue. Only after confirming it, set github.issue.number in the same contract and run gidd <task-id>.' +
        (error.workspace?.delivery?.mode === 'github-issue.publish' ? 'issue.push.' : 'workspace.prepare.'),
      issue_publication_number_invalid: 'Remove github.issue.number. A publish-only task accepts a number only to recover its own interrupted request.',
      issue_publication_mismatch: 'Check the Issue number, author, open state, title and body on GitHub against the original request. Once they match, retry gidd <task-id>.issue.push to register the same Issue.',
      issue_publication_incomplete: 'Repeat gidd <task-id>.issue.push to complete local registration before cleanup.',
      archive_unexpected_file: 'GIDD kept the unexpected file. Check the reported path, move the file outside the task directory, then retry gidd <task-id>.cleanup.',
      task_archive_conflict: 'Review the files at the reported directory path and move that folder outside tasks. Leave staged_directory in place, then retry the original task’s .cleanup.',
      issue_creation_pending: 'An unfinished creation request is recorded. Repeat its original command, or inspect create-pending.json and resolve that request first.',
      issue_copy_required: 'The local Issue copy is missing. Repeat gidd <task-id>.workspace.prepare to complete registration.',
      issue_binding_mismatch: 'Check github.issue.number and the remote against state.json or create-pending.json. If Issue creation was interrupted, restore the original contract and verify the result on GitHub before retrying.',
      worktree_preparation_pending: 'Preparation is incomplete. Repeat gidd <task-id>.workspace.prepare, or run gidd <task-id>.cleanup to abort preparation.',
      issue_copy_invalid: 'Inspect the task directory. Its Issue copy must be a regular file.',
      delivery_context_exists: 'Another task is using the main worktree. Inspect gidd <task-id>; resume with gidd <task-id>.workspace.prepare. After delivery, run gidd <task-id>.cleanup before starting a new task.',
      issue_registered: error.details?.source
        ? 'Another task created this Issue. Complete registration using the original contract at the reported source path.'
        : 'This Issue number already has a local task record. Run gidd task to find the owner.',
      delivery_target_branch_required: 'Check out the intended target branch in the target repository, then prepare the workspace again.',
      delivery_target_ahead: 'The local target branch is ahead of its remote counterpart. Inspect unpublished commits or a remote history rewrite, resolve the difference, then retry workspace preparation. Nothing was pushed or reset.',
      delivery_target_diverged: 'Local and remote target histories have diverged. Resolve the target branch history before preparing a new workspace; local changes are retained.',
      delivery_target_dirty: 'The target checkout has uncommitted changes. Preserve or finish them before retrying the target update.',
      delivery_target_busy: 'The target checkout has an unfinished Git operation or a Git lock. Resolve it before retrying the target update.',
      delivery_target_index_flags: 'The target index hides tracked changes. Inspect assume-unchanged or skip-worktree flags before retrying the target update.',
      delivery_target_changed: 'The target branch changed during this command. Inspect the current branches and workspace records before retrying.',
      delivery_merge_changed: 'The saved squash plan differs from the current branches or arguments. Inspect the target checkout and saved plan, and resolve the difference with Git before continuing.',
      delivery_merge_unconfirmed: 'The local merge result is not confirmed. Inspect the target checkout, commit history and saved squash plan before continuing.',
      workspace_branch_changed: 'The checkout differs from the recorded working branch. Inspect the expected and actual branches, restore the working branch, then retry.',
      worktree_branch_mismatch: 'The checkout differs from the recorded working branch. Inspect the expected and actual branches before retrying.',
      delivery_context_required: 'No local workspace is recorded for this Issue. Inspect worktree, then prepare it with gidd <task-id>.workspace.prepare.',
      delivery_target_checkout_required: 'Check out the recorded target branch in its intended directory, then retry <task-id>.merge.',
      pr_head_changed: 'The PR head differs from the local working branch commit. Inspect and synchronize the intended changes before retrying.',
      pr_merge_pending: 'The PR is not confirmed merged. Inspect its checks, branch rules or queue before retrying; retain the workspace.',
      delivery_target_not_synced: 'Run gidd <task-id>.target-sync before closing the Issue.',
      issue_link_failed: 'GitHub rejected the Development association. Inspect permissions and API availability, then retry <task-id>.close-issue.',
      issue_link_unconfirmed: 'The Development association is not confirmed. Inspect the Issue and retry <task-id>.close-issue; resources are retained.',
      issue_links_incomplete: 'The Issue has more PR associations than this command can inspect. Inspect its Development links before retrying.',
      issue_not_completed: 'The Issue was closed as not planned. Confirm how it should be resolved before retrying.',
      issue_close_unconfirmed: 'Issue closure is not confirmed. Inspect its state and retry <task-id>.close-issue; resources are retained.',
      worktree_branch_exists: 'The generated working branch already exists. Inspect it and worktree; continue its recorded task or resolve the existing branch before preparing this Issue again.',
      delivery_remote_branch_exists: 'The receiving branch name conflicts with an existing branch on the push remote. Check git.push_branch in the contract.',
      delivery_push_branch_changed: 'Inspect the remote PR source branch. Its state differs from the last push confirmed by this task.',
      delivery_push_unconfirmed: 'Verify who updated the remote branch in the hosting service activity log. Only after confirming this task made the update, run gidd <task-id>.push --confirm <commit> with the reported commit.',
      delivery_push_confirmation_invalid: 'Confirmation requires a pending PR push with the same full commit ID on the recorded remote branch.',
      delivery_push_branch_in_use: 'Another active task uses this remote branch. Check owner_issue and push_branch in the error details.',
      workspace_released: 'This dedicated worktree has already been released. Start a new task for a new Issue; its directory may be reused.',
      worktree_not_released: 'This directory has not been released. After delivery, run gidd <task-id>.cleanup before gidd worktree.remove <path>.',
      worktree_state_changed: 'The Git checkout no longer matches its verified state. Inspect the registered directory before retrying.',
      worktree_target_repository_protected: 'The target repository checkout cannot be removed by worktree.remove. Use <task-id>.cleanup after delivery.',
      worktree_unknown_selector: command === 'worktree'
        ? 'No GIDD worktree is registered at this directory. Use gidd worktree to find its path.'
        : 'No GIDD workspace record matches this Issue. Use gidd worktree to inspect registered workspaces.',
      worktree_pr_not_found: 'No merged PR matches the recorded repository, branches and working branch commit. Resources are retained; inspect delivery before retrying.',
      worktree_pr_ambiguous: 'Multiple merged PRs match this working branch and commit. Resources are retained; inspect the conflicting delivery records.',
      worktree_pr_discovery_incomplete: 'PR discovery could not inspect the complete matching history. Resources are retained; inspect delivery before retrying.'
    };
    const errorFields = { schema, status: 'error', reason,
      ...(error.dataReport ? { details: error.dataReport } : {}),
      ...(error.identity?.details ? { details: error.identity.details } : {}),
      ...(error.details ? { details: error.details } : {}),
      ...(repositoryCommand && error.workspace ? error.workspace : {}),
      ...(error.taskAuthHint ? { hint: error.taskAuthHint } : (command === 'worktree' || repositoryCommand) && worktreeHints[reason] ? {
        hint: /^\d+(?:\.|$)/.test(route) ? worktreeHints[reason].replaceAll('<task-id>', route.split('.')[0]) : worktreeHints[reason]
      } : {}) };
    const errorReport = JSON.stringify(repositoryCommand || command === 'worktree' ? workspaceReport(errorFields) : diagnosticReport(errorFields));
    if (command === 'set.show') console.error(errorReport);
    else console.log(errorReport);
    return 2;
  }
}
