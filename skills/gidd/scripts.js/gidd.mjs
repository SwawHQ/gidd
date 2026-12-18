import { existsSync } from 'node:fs';
import { runTool, toolNames } from './commands/tool/index.mjs';
import { isAbsolute, resolve } from 'node:path';
import { configurationHint } from './shared/config.mjs';
import { bindingHint, commandHint } from './shared/command-hints.mjs';
import { resolveLanguage } from './shared/language.mjs';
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
    : route === 'task' || route === 'task.new' || route === 'task.contract.helper' || route === 'task.contract.recent' || /^[0-9]+(?:\.|$)/.test(route) ? 'issue-task' : route;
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
    const language = resolveLanguage();
    const setupHint = reason.startsWith('tool_binding') ? bindingHint(language) : configurationHint(reason, language);
    if (setupHint) console.error(setupHint);
    const hint = error.taskAuthHint || ((repositoryCommand || command === 'worktree') && commandHint(reason, route, error, language));
    const errorFields = { schema, status: 'error', reason,
      ...(error.dataReport ? { details: error.dataReport } : {}),
      ...(error.identity?.details ? { details: error.identity.details } : {}),
      ...(error.details ? { details: error.details } : {}),
      ...(repositoryCommand && error.workspace ? error.workspace : {}),
      ...(hint && { hint }) };
    const errorReport = JSON.stringify(repositoryCommand || command === 'worktree' ? workspaceReport(errorFields) : diagnosticReport(errorFields));
    if (command === 'set.show') console.error(errorReport);
    else console.log(errorReport);
    return 2;
  }
}
