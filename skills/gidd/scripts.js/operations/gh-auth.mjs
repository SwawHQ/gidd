import { runAttachedCommand } from '../shared/attached-process.mjs';
import { boundTools } from '../shared/bindings.mjs';
import { githubEnvironment, selectGitHubAccount, verifyRecordedAccount } from '../shared/execution-env.mjs';
import { resolveLanguage } from '../shared/language.mjs';
import { toolsRoot } from '../shared/storage.mjs';
import { readTaskTarget, taskGitHubTarget } from '../shared/task-target.mjs';
import { toolEnvironment } from '../shared/tools.mjs';

// Only an explicit .gh.auth may start the browser. A failed API request is
// not evidence of missing credentials and must not change the active account.
export async function authorizeTaskGitHub(id, { storage, git, invoke, env }, { signal }) {
  const english = resolveLanguage(undefined, undefined, storage.main) === 'en';
  let target, publication;
  try {
    const task = readTaskTarget(storage, id);
    publication = task.flow.workspace === 'none';
    ({ target } = await taskGitHubTarget(task, git));
  } catch (error) {
    if (error.message === 'delivery_not_applicable') {
      error.taskAuthHint = english ? 'Local Issue tasks do not require GitHub sign-in.' : '此任务使用本地需求，无需登录 GitHub。';
    } else if (['task_flow_invalid', 'task_flow_unreadable'].includes(error.message)) {
      error.taskAuthHint = english
        ? 'Run gidd ' + id + '.steps to complete or correct the task flow.'
        : '请运行 gidd ' + id + '.steps，按提示填写或修正任务流。';
    }
    throw error;
  }
  const { hostname, account, recorded } = target;
  const expected = account ?? recorded;
  const tools = boundTools(toolsRoot());
  const gh = tools.gh.path;
  const options = { cwd: storage.main, env, signal, execute: invoke };
  const source = account ? 'flow' : 'gh_default';
  const diagnose = 'gidd ' + id + '.doctor';
  let signedIn = false;
  try {
    let selected;
    try {
      selected = await selectGitHubAccount({ gh, ...target }, options);
    } catch (error) {
      if (error.message !== 'account_token_unavailable') throw error;
      const loginEnv = toolEnvironment(tools.git.path, githubEnvironment(target, env));
      console.error(english
        ? 'Sign in to ' + hostname + (expected ? ' as ' + expected : '') + '. This may change the active gh account for this host.'
        : '请在浏览器登录 ' + hostname + (expected ? '，选择账号 ' + expected : '') + '。登录可能更改该主机的 gh 默认账号。');
      const code = await runAttachedCommand(gh, ['auth', 'login', '--hostname', hostname, '--web', '--skip-ssh-key'],
        { cwd: storage.main, env: loginEnv, signal, stdio: ['ignore', 2, 2] });
      if (signal?.aborted || code === 130) throw new Error('cancelled');
      if (code !== 0) throw new Error('gh_login_failed');
      signedIn = true;
      // Verify the active login first. Passing --user here could silently
      // select an older credential even if the browser authorized someone else.
      selected = await selectGitHubAccount({ gh, hostname, repository: target.repository, expected: account },
        { ...options, env: loginEnv });
    }
    verifyRecordedAccount(selected.identity, recorded);
    return { hostname, ...(publication && { repository: target.repository }),
      account: selected.identity.details.actual, source, login_performed: signedIn };
  } catch (error) {
    const required = error.identity?.details?.recorded ?? expected;
    error.details = { task: id, hostname, source, ...error.identity?.details, expected: required };
    if (error.message === 'unexpected_account') {
      error.taskAuthHint = english
        ? 'Expected ' + required + ', got ' + error.details.actual + '. Check the active credentials with ' + diagnose + '.'
        : '任务要求账号 ' + required + '，实际账号为 ' + error.details.actual + '。请运行 ' + diagnose + ' 核对凭据。';
    } else if (error.message === 'enterprise_token_host_mismatch') {
      error.taskAuthHint = english
        ? 'GH_HOST is missing or differs from ' + hostname + '. Verify the Enterprise token host before setting GH_HOST, or remove the token from this shell.'
        : 'GH_HOST 未设置或与 ' + hostname + ' 不符。请先核实 Enterprise 令牌所属的主机，再设置 GH_HOST，或从当前终端移除该令牌。';
    } else if (error.message !== 'cancelled') {
      error.taskAuthHint = english
        ? 'Check the connection and credentials for ' + hostname + ' with ' + diagnose + '.'
        : '请运行 ' + diagnose + ' 检查 ' + hostname + ' 的网络连接与账号凭据。';
    }
    throw error;
  }
}
