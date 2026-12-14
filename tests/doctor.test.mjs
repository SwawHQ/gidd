import { test } from 'node:test';
import { copyFileSync, statSync, symlinkSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { doctor as diagnose } from '../skills/gidd/scripts.js/commands/doctor/index.mjs';
import { saveTask } from '../skills/gidd/scripts.js/shared/task-records.mjs';
import { fixtureContract } from './support/task-contract.mjs';
import { parseCatalog } from '../skills/gidd/scripts.js/commands/doctor/catalog.mjs';
import { configure } from '../skills/gidd/scripts.js/shared/config.mjs';
import { parseConfiguration } from '../skills/gidd/scripts.js/shared/storage.mjs';
import { bindFixture, copySkill, diagnosis, toolsRoot, assert, compile, dirname, existsSync, findGit, fixture, join, json, mkdirSync, ok, readFileSync, repo, rmSync, run, snapshot, stub, write, initializeDataFixture } from './support/helpers.mjs';

const configText = 'schema_version = 1\n';
const checkOrder = [
  'tool.platform', 'tool.js_runtime', 'tool.forwarding_runtime', 'tool.git', 'tool.gh',
  'folder.git.worktree', 'folder.git.identity', 'folder.gidd',
  'config.toml', 'config.ui.language', 'folder.git.remote', 'folder.gidd.remote',
  'tool.gh.account..online', 'folder.git.remote..online',
];
const byId = (report, id) => {
  const ids = report.checks.map(item => item.id);
  assert.equal(report.hint.includes('severity "error"'), report.checks.some(item => item.severity === 'error'));
  assert.equal(report.hint.includes('severity "warning"'), report.checks.some(item => item.severity === 'warning'));
  assert.equal(report.hint.includes('Online checks were not run.'), report.mode === 'offline');
  assert.deepEqual(ids, checkOrder.filter(key => ids.includes(key)), 'Stable groups and order in every diagnostic state');
  for (const item of report.checks) if (item.blocked_by) assert.ok(ids.includes(item.blocked_by), 'Blockers reference current IDs');
  const matches = report.checks.filter(item => item.id === id);
  assert.equal(matches.length, 1, id);
  return matches[0];
};
const doctor = (target, options = {}) => diagnose(target, { lang: 'en', ...options });
const success = text => ({ ok: true, reason: 'process_exit', text });
const catalogText = readFileSync(join(repo, 'skills/gidd/references/doctor.toml'), 'utf8').replaceAll('\r\n', '\n');

// These tests exercise other diagnostic domains with initialized local data.
// Deliberately damaged TOML must remain damaged for the configuration checks.
function writeConfiguration(path, text) {
  write(path, text);
  try { parseConfiguration(text); } catch { return; }
  initializeDataFixture(dirname(dirname(dirname(dirname(path)))));
}

test('doctor catalog rejects malformed declarations before executing any checks', async () => {
  const f = fixture();
  try {
    const catalogPath = join(f.root, 'doctor.toml'), ids = new Set([...checkOrder, 'folder.gidd.contract']);
    assert.equal(parseCatalog(catalogText.replaceAll('\n', '\r\n'), ids).checks.size, ids.size);
    const invalid = [
      [catalogText.replace('schema_version = 1', 'schema_version = 2'), 'invalid_syntax'],
      [catalogText.replace('schema_version = 1', ''), 'invalid_schema'],
      [catalogText + '\n[checks."tool.unknown"]\nenabled = true\n', 'unknown_check'],
      [catalogText + '\n[checks."tool.git"]\nenabled = true\n', 'duplicate_table'],
      [catalogText.replace('\nenabled = true', '\nenabled = true\nenabled = false'), 'duplicate_key'],
      [catalogText.replace('\nenabled = true', '\nenabled = "true"'), 'invalid_enabled'],
      [catalogText.replace('\nenabled = true', ''), 'invalid_enabled'],
      [catalogText.replace('\nenabled = true', '\nenabled = true\nmodule = "../untrusted.mjs"'), 'unknown_field'],
      [catalogText.replace('Inspect this check', 'Unknown {credential} in this check'), 'unknown_placeholder'],
      [catalogText.replace('Inspect this check', 'Invalid {id in this check'), 'invalid_placeholder'],
      [catalogText.replace('commands = []', 'commands = ["unknown"]'), 'unknown_command'],
      [catalogText.replace('executable = "ensure"', 'executable = "shell"'), 'invalid_command'],
      [catalogText.replace('args = []', 'args = [1]'), 'invalid_syntax'],
      [catalogText.replace('args = []', 'args = ["{untrusted}"]'), 'unknown_placeholder'],
      [catalogText.replace('args = []', 'args = []\nrequired_inputs = true'), 'invalid_command'],
      [catalogText.replace('push.en = "Push permission is not checked."', ''), 'missing_translation'],
      [catalogText.replace('push.en = "Push permission is not checked."', 'push.en = "Unknown report context {id}"'), 'unknown_placeholder'],
      [catalogText.replace('hint.en = "This check is disabled', 'typo.en = "This check is disabled'), 'unknown_field'],
      [catalogText.replace(/^hint.zh-CN = .*\n/m, ''), 'missing_translation'],
      [catalogText.replace('请启用 {id}', '请启用此检查'), 'translation_placeholders_mismatch'],
      [catalogText.replace('hint.zh-CN =', 'hint.fr ='), 'unknown_field'],
      [catalogText + '\n[reasons."offline"]\nhint.en = "Duplicate"\nhint.zh-CN = "Duplicate"\n', 'duplicate_table'],
      [catalogText + '\n[checks."tool.git".reasons."bad*pattern"]\nhint.en = "Invalid pattern"\nhint.zh-CN = "Invalid pattern"\n', 'invalid_syntax'],
      [catalogText + '\n#' + 'x'.repeat(131072), 'too_large'],
    ];
    for (const [text, reason] of invalid) {
      assert.notEqual(text, catalogText, 'The invalid fixture must change the catalog: ' + reason);
      write(catalogPath, text);
      const result = await doctor(f.root, { catalogPath, execute: () => assert.fail('Invalid catalog executed a probe') });
      assert.equal(result.status, 'needs_attention');
      assert.ok(result.details.code?.startsWith('doctor_catalog_' + reason), result.details.code + ' expected ' + reason);
      assert.deepEqual(result.checks, []);
      assert.match(result.hint, /references\/doctor\.toml/);
    }
    rmSync(catalogPath);
    assert.equal((await doctor(f.root, { catalogPath })).details.code, 'doctor_catalog_missing');
    mkdirSync(catalogPath);
    assert.equal((await doctor(f.root, { catalogPath })).details.code, 'doctor_catalog_not_a_file');
    rmSync(catalogPath, { recursive: true });
    write(catalogPath, Buffer.from([0xff]));
    assert.equal((await doctor(f.root, { catalogPath })).details.code, 'doctor_catalog_unreadable');
    // Literal strings, trailing commas and hashes inside strings retain TOML meaning.
    const syntax = catalogText.replace('hint.en = "Use the currently supported Windows x64 platform."',
      "hint.en = 'Use # literal text.' # comment").replace('commands = ["ensure"]', "commands = ['ensure', ] # comment");
    assert.equal(parseCatalog(syntax, ids).checks.get('tool.platform')['hint.en'], 'Use # literal text.');
  } finally { f.dispose(); }
});

test('help and offline doctor start with a missing or damaged contract schema', () => {
  const f = fixture();
  try {
    const skill = join(f.root, 'installed'), driver = join(f.root, 'driver.mjs');
    copySkill(skill);
    const schema = join(skill, 'references/contract/schema/contract.json');
    write(join(skill, 'references/doctor.toml'), catalogText.replaceAll('enabled = true', 'enabled = false'));
    write(driver, 'import { main } from ' + JSON.stringify(pathToFileURL(join(skill, 'scripts.js/gidd.mjs')).href) +
      '; process.exitCode = await main(process.argv.slice(2), { boundRepository: ' + JSON.stringify(f.root) + ' });');
    rmSync(schema);
    for (const damaged of [false, true]) {
      if (damaged) write(schema, '{');
      const help = run(process.execPath, [driver, 'help', 'zh']);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /gidd <[^>]+>\.workspace.prepare/);
      const report = run(process.execPath, [driver, 'doctor', '--offline']);
      assert.equal(json(report).status, 'checks_incomplete');
    }
  } finally { f.dispose(); }
});

test('installed doctor loads its own catalog and returns nonzero for disabled or undeclared checks', () => {
  const f = fixture();
  try {
    const skill = join(f.root, 'installed skill 中文 & space');
    copySkill(skill);
    const catalog = join(skill, 'references/doctor.toml'), driver = join(f.root, 'doctor-driver.mjs');
    write(driver, 'import { main } from ' + JSON.stringify(pathToFileURL(join(skill, 'scripts.js/gidd.mjs')).href) +
      '; process.exitCode = await main(["doctor", "--offline"], { boundRepository: ' + JSON.stringify(f.root) + ' });');
    for (const [text, reason] of [
      [catalogText.replaceAll('enabled = true', 'enabled = false'), 'disabled'],
      [catalogText.slice(0, catalogText.indexOf('[checks.')), 'not_declared'],
    ]) {
      write(catalog, text);
      const before = snapshot(f.root), output = run(process.execPath, [driver]);
      assert.equal(output.status, 1);
      assert.equal(json(output).status, 'checks_incomplete');
      assert.ok(json(output).checks.every(c => c.details.code === reason));
      assert.ok(json(output).checks.every(c => !Object.hasOwn(c, 'reason')));
      assert.deepEqual(snapshot(f.root), before);
    }
    write(catalog, 'bad TOML');
    const damaged = run(process.execPath, [driver]);
    assert.equal(damaged.status, 1);
    assert.equal(json(damaged).status, 'needs_attention');
    assert.match(json(damaged).details.code, /^doctor_catalog_/);
  } finally { f.dispose(); }
});

test('doctor CLI resolves language precedence and validates flags in installed copies', () => {
  const f = fixture();
  try {
    const skill = join(f.root, 'installed bilingual skill 中文'), driver = join(f.root, 'language-driver.mjs');
    copySkill(skill);
    const catalog = join(skill, 'references/doctor.toml');
    write(catalog, catalogText.replaceAll('enabled = true', 'enabled = false'));
    write(driver, 'import { main } from ' + JSON.stringify(pathToFileURL(join(skill, 'scripts.js/gidd.mjs')).href) +
      '; process.exitCode = await main(process.argv.slice(2), { boundRepository: ' + JSON.stringify(f.root) + ' });');
    const invoke = (args, env = {}) => run(process.execPath, [driver, ...args], {
      env: { LC_ALL: '', LC_MESSAGES: '', LANG: 'en_US.UTF-8', ...env },
    });
    const configuration = join(f.root, '.agents/skills.tools/gidd/config.toml');
    const systemZh = /^zh(?:$|[-_])/.test(Intl.DateTimeFormat().resolvedOptions().locale);
    for (const [args, env, preference, zh] of [
      [['--lang', 'zh'], {}, 'en', true],
      [['--lang', 'en'], { LC_ALL: 'zh_CN.UTF-8' }, 'fr', false],
      [['--lang', 'zh-CN'], {}, undefined, true],
      [['--lang', 'zh_CN'], {}, undefined, true],
      [[], { LC_ALL: 'en_US.UTF-8' }, 'zh', true],
      [[], { LC_ALL: 'zh_CN.UTF-8' }, 'en', false],
      [[], { LC_ALL: 'zh_CN.UTF-8' }, 'fr', systemZh],
      [[], { LC_ALL: 'en_US.UTF-8' }, undefined, systemZh],
      [[], { LC_ALL: 'zh_CN.UTF-8', LC_MESSAGES: 'en_US.UTF-8' }, undefined, systemZh],
      [[], { LC_MESSAGES: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' }, undefined, systemZh],
      [[], { LANG: 'zh_TW.UTF-8' }, undefined, systemZh],
      [[], { LC_ALL: 'fr_FR.UTF-8', LANG: 'zh_CN.UTF-8' }, undefined, systemZh],
      [[], { LC_ALL: 'C.UTF-8' }, undefined, systemZh],
    ]) {
      write(configuration, 'schema_version = 1\n' + (preference === undefined ? '' : '[ui]\nlanguage = ' + JSON.stringify(preference) + '\n'));
      const result = invoke(['doctor', ...args, '--offline'], env), report = json(result);
      assert.equal(result.status, 1); assert.equal(report.status, 'checks_incomplete');
      assert.equal(/未发现错误/.test(report.hint), zh);
      for (const item of report.checks) {
        assert.equal(item.details.code, 'disabled'); assert.equal(/已在/.test(item.hint), zh);
        assert.ok(item.hint.includes(item.id));
      }
    }
    assert.match(json(invoke(['doctor', '--offline', '--lang', 'zh'])).hint, /未执行联网检查/);
    for (const args of [['--lang'], ['--lang', '--offline'], ['--lang', 'en', '--lang', 'zh'], ['--offline', '--offline'], ['--unknown']]) {
      const result = invoke(['doctor', ...args]);
      assert.equal(result.status, 2); assert.equal(json(result).details.code, 'invalid_arguments');
    }
    for (const args of [['--lang', 'fr']]) {
      const result = invoke(['doctor', ...args]);
      assert.equal(result.status, 2); assert.equal(json(result).details.code, 'unsupported_doctor_language');
    }
    write(catalog, 'invalid TOML');
    const en = json(invoke(['doctor', '--lang', 'en'])), zh = json(invoke(['doctor', '--lang', 'zh']));
    assert.equal(en.details.code, zh.details.code); assert.deepEqual(zh.checks, []);
    assert.match(en.hint, /Repair or restore/); assert.match(zh.hint, /请修复或恢复/);
  } finally { f.dispose(); }
});

test('doctor reports optional language independently and blocks it when configuration cannot be read', async () => {
  const f = fixture();
  try {
    const configuration = join(f.root, '.agents/skills.tools/gidd/config.toml');
    const catalogPath = join(f.root, 'doctor.toml');
    const catalog = catalogText.replaceAll('enabled = true', 'enabled = false');
    write(catalogPath, ['config.toml', 'config.ui.language'].reduce((text, id) =>
      text.replace(`[checks."${id}"]\nenabled = false`, `[checks."${id}"]\nenabled = true`), catalog));
    const inspect = () => doctor(f.root, { fixedRepository: true, catalogPath,
      execute: () => { throw new Error('Disabled checks must not run tools'); } });
    for (const value of [undefined, 'zh', 'en', 'fr', '']) {
      write(configuration, 'schema_version = 1\n' + (value === undefined ? '' : '[ui]\nlanguage = ' + JSON.stringify(value) + '\n'));
      const before = snapshot(f.root), report = await inspect();
      assert.equal(byId(report, 'config.toml').status, 'ready');
      const language = byId(report, 'config.ui.language');
      if (value === undefined) {
        assert.equal(language.status, 'ready'); assert.equal(language.details.source, 'system');
      } else if (['zh', 'en'].includes(value)) {
        assert.equal(language.status, 'ready'); assert.equal(language.details.configured, value);
      } else {
        assert.equal(language.status, 'invalid'); assert.equal(language.details.code, 'config_invalid_ui_language');
        assert.ok(language.commands.some(command => command.args[0] === 'lang.set' && command.args[1] === '<zh|en>'));
        assert.ok(language.commands.some(command => command.args[0] === 'lang.set' && command.args.length === 1));
      }
      assert.deepEqual(snapshot(f.root), before);
    }
    for (const content of ['broken TOML', null]) {
      if (content === null) rmSync(configuration); else write(configuration, content);
      const before = snapshot(f.root), report = await inspect();
      assert.equal(byId(report, 'config.toml').status, content === null ? 'ready' : 'invalid');
      const language = byId(report, 'config.ui.language');
      assert.equal(language.status, content === null ? 'ready' : 'not_checked');
      if (content !== null) assert.equal(language.blocked_by, 'config.toml');
      assert.deepEqual(snapshot(f.root), before);
    }
    write(configuration, 'schema_version = 1\n[ui]\nlanguage = "fr"\n');
    write(catalogPath, catalog);
    assert.equal(byId(await inspect(), 'config.ui.language').details.code, 'disabled');
  } finally { f.dispose(); }
});

const nodeLauncher = (path = '%~dp0node\\node.exe') =>
  '@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "GIDD_JS_EXEC=' + path + '"\r\n"%GIDD_JS_EXEC%" %*\r\nexit /b %ERRORLEVEL%\r\n';

test('doctor checks only the prepared forwarding runtime without installing or executing launcher text', async () => {
  const f = fixture();
  try {
    const root = toolsRoot(f.root), launcher = join(root, 'node.link.cmd'), node = join(root, 'node/node.exe');
    const catalogPath = join(f.root, 'doctor.toml'), id = 'tool.forwarding_runtime';
    const disabled = catalogText.replaceAll('enabled = true', 'enabled = false');
    write(catalogPath, disabled.replace('[checks."tool.forwarding_runtime"]\nenabled = false',
      '[checks."tool.forwarding_runtime"]\nenabled = true'));
    const inspect = async execute => byId(await doctor(f.root, { offline: true, catalogPath, execute }), id);
    const text = nodeLauncher();
    write(launcher, text);
    const fake = compile(f.root);
    for (const state of ['missing executable', 'incompatible', 'failed', 'modified launcher', 'utf16le', 'utf8', 'ready']) {
      if (state === 'incompatible') stub(fake, node, 'v18.0.0');
      if (state === 'failed') write(node + '.mode', 'fail');
      if (state === 'modified launcher') {
        rmSync(node + '.mode');
        write(launcher, text + 'rem unexpected content\r\n');
      }
      if (state === 'utf16le' || state === 'utf8') write(launcher, Buffer.from('\uFEFF' + text, state));
      if (state === 'ready') write(launcher, text);
      const before = snapshot(root), item = await inspect();
      assert.deepEqual(snapshot(root), before);
      if (state === 'ready') {
        assert.deepEqual(item, { id, status: 'ready', severity: 'info', details: { name: 'node' } });
      } else {
        assert.equal(item.status, 'invalid', state);
        assert.equal(item.severity, 'warning');
        assert.equal(item.details.code, 'node_launcher_invalid');
        assert.deepEqual(item.commands[0].args, ['node']);
        assert.doesNotMatch(JSON.stringify(item), /private-test-secret/);
      }
    }
    const failed = await inspect(() => ({ ok: false, reason: 'process_timeout' }));
    assert.equal(failed.details.code, 'forwarding_probe_failed');
    assert.equal(failed.severity, 'warning');
    assert.equal(failed.commands, undefined);
    for (const catalog of [disabled, disabled.slice(0, disabled.indexOf('[checks.'))]) {
      write(catalogPath, catalog);
      const item = await inspect(() => assert.fail('Skipped forwarding check ran a probe'));
      assert.equal(item.status, 'not_checked');
      assert.equal(item.commands, undefined);
    }
  } finally { f.dispose(); }
});

test('doctor skips network Node paths and distinguishes a broken runtime policy from an invalid launcher', async () => {
  const f = fixture();
  try {
    const skill = join(f.root, 'installed'), launcher = join(toolsRoot(f.root), 'node.link.cmd');
    const policy = join(skill, 'scripts.powershell/runtime-policy.json'), marker = join(f.root, 'node-probe');
    copySkill(skill);
    // Record attempted probes without ever running an executable on a network share.
    write(join(skill, 'scripts.powershell/lib/_process.ps1'),
      'function Invoke-GiddProcess {\n' +
      '  [IO.File]::WriteAllText((Join-Path $env:USERPROFILE "node-probe"), "called")\n' +
      '  return @{ok=$true; text="v24.24.0"}\n}');
    const installed = await import(pathToFileURL(join(skill, 'scripts.js/commands/doctor/index.mjs')).href);
    const inspect = async (offline = true) => byId(await installed.doctor(f.root, { offline, lang: 'en' }), 'tool.forwarding_runtime');
    const expectSkipped = async offline => {
      const item = await inspect(offline);
      assert.equal(item.details.code, 'forwarding_path_unsupported');
      assert.equal(item.severity, 'warning');
      assert.equal(item.commands, undefined);
      assert.equal(existsSync(marker), false);
    };
    write(launcher, nodeLauncher('\\\\fileserver\\tools\\node.exe'));
    for (const offline of [true, false]) await expectSkipped(offline);

    // A junction exercises the reparse-point guard without a network share or
    // symlink privileges. The missing leaf must not be inspected through it.
    const nodeDir = join(toolsRoot(f.root), 'node'), target = join(f.root, 'linked directory');
    mkdirSync(target);
    symlinkSync(target, nodeDir, 'junction');
    write(launcher, nodeLauncher());
    await expectSkipped(true);
    rmSync(nodeDir);
    write(join(nodeDir, 'node.exe'), 'local probe fixture');
    assert.equal((await inspect()).status, 'ready');
    assert.equal(existsSync(marker), true);
    rmSync(marker);
    for (const content of ['{}', '{', null]) {
      if (content === null) rmSync(policy); else write(policy, content);
      const item = await inspect();
      assert.equal(item.details.code, 'forwarding_probe_failed');
      assert.equal(item.severity, 'warning');
      assert.match(item.hint, /runtime-policy\.json/);
      assert.equal(item.commands, undefined);
      assert.equal(existsSync(marker), false);
    }
  } finally { f.dispose(); }
});

test('doctor combines independent checks once; offline never invokes network or authentication', async () => {
  const f = fixture();
  try {
    writeConfiguration(join(f.root,'.agents/skills.tools/gidd/config.toml'),configText);
    mkdirSync(join(f.root,'.git'));
    const git = join(f.root,'bound/git.exe'), gh = join(f.root,'bound/gh.exe');
    write(join(toolsRoot(f.root),'tool-bindings.json'),JSON.stringify({
      schema:'gidd.tool-bindings/v1',platform:'windows-x64',
      tools:{git:{path:git,source:'path',version:'2.55.0'},gh:{path:gh,source:'path',version:'2.98.0'}},
    }));
    const scenario = (overrides = {}) => {
      const calls = [];
      return { calls, execute: async (exe, args, options) => {
        if (args.includes('--get-url')) {
          calls.push({ key: 'resolve', exe, args, options });
          return success(args.at(-1));
        }
        const key = args.includes('--git-common-dir') ? 'common' : args.includes('worktree') && args.includes('list') ? 'worktrees' : args[0] === '--version' ? exe === git ? 'git' : 'gh' :
          exe === gh && args[0] === 'config' ? 'account' : args[0] === 'auth' ? 'token' : args[0] === 'api' ? 'api' : args[0] === 'repo' ? 'gh_repo' : args.includes('--is-inside-work-tree') ? 'inside' :
          args.includes('--show-toplevel') ? 'root' : args.includes('--verify') ? 'head' :
          args.includes('symbolic-ref') ? 'symbolic' : args.includes('GIT_AUTHOR_IDENT') ? 'author' :
          args.includes('GIT_COMMITTER_IDENT') ? 'committer' :
          args.includes('--show-current') ? 'branch' : args.includes('--null') && args.includes('config') ? 'configuration' : args.includes('get-url') ? 'url' : args.includes('remote') ? 'remotes' : 'read';
        calls.push({key,exe,args,options});
        assert.ok([git,gh].includes(exe),'Only bound executables');
        assert.ok(!args.some(x=>['login','switch','setup-git','push','fetch'].includes(x)));
        if (key === 'url' && args.includes('--push') && overrides.pushUrl) return overrides.pushUrl;
        return overrides[key] || success({common:join(f.root,'.git'),worktrees:`worktree ${f.root}\0HEAD ${'a'.repeat(40)}\0branch refs/heads/main\0\0`,git:'git version 2.55.0.windows.5',gh:'gh version 2.98.0',api:'Octocat',account:'Octocat',token:'fixture-token',
          inside:'true',root:f.root,head:'a'.repeat(40),symbolic:'refs/heads/main',
          author:'Local Author <author@example.test> 1234567890 +0800',
          committer:'Local Committer <committer@example.test> 1234567890 +0800',remotes:'origin',
          branch:'main',configuration:'remote.origin.url\nhttps://github.com/owner/repo.git\0',url:'https://github.com/owner/repo.git',read:'',gh_repo:JSON.stringify({url:'https://github.com/owner/repo'})}[key]);
      }};
    };
    const accountId='tool.gh.account..online', urlId='folder.git.remote..online';
    const before=snapshot(f.root), online=scenario(), report=await doctor(f.root,online);
    assert.equal(report.status,'checks_passed');assert.equal(report.checks.length,checkOrder.length - 1);
    const localizedCatalogPath = join(f.root, 'bilingual-doctor.toml');
    // Compare actual diagnoses and executed probes, including failures and skips.
    // Only human-facing hints and notes may differ between languages.
    const machineFields = value => JSON.parse(JSON.stringify(value, (key, item) => ['hint', 'note'].includes(key) ? undefined : item));
    const failed = { ok: false, reason: 'command_failed', text: 'PRIVATE_TOKEN' };
    for (const options of [
      {},
      { offline: true },
      { overrides: { gh: failed } },
      { overrides: { head: failed } },
      { overrides: { url: success('git@github.com:owner/repo.git') } },
      { catalog: catalogText.replace('[checks."tool.git"]\nenabled = true', '[checks."tool.git"]\nenabled = false') },
      { catalog: catalogText.slice(0, catalogText.indexOf('[checks.')) },
      { config: 'invalid TOML', offline: true },
      { config: configText + '[git]\nuser.mode = "inherit"\n' },
      { config: configText + '[repo]\nremote.account = "PRIVATE_TOKEN:invalid"\n' },
    ]) {
      write(localizedCatalogPath, options.catalog || catalogText);
      writeConfiguration(join(f.root, '.agents/skills.tools/gidd/config.toml'), options.config || configText);
      const enRun = scenario(options.overrides), zhRun = scenario(options.overrides);
      const en = await doctor(f.root, { ...enRun, offline: options.offline, catalogPath: localizedCatalogPath, lang: 'en' });
      const zh = await doctor(f.root, { ...zhRun, offline: options.offline, catalogPath: localizedCatalogPath, lang: 'zh' });
      assert.deepEqual(machineFields(zh), machineFields(en));
      assert.deepEqual(zhRun.calls, enRun.calls);
      assert.ok(!JSON.stringify(zh).includes('PRIVATE_TOKEN'));
      const messages = r => [r.hint, ...r.checks.flatMap(c => [c.hint, c.details?.note]).filter(Boolean)];
      assert.ok(messages(en).every(text => !/\p{Script=Han}/u.test(text)));
      assert.ok(messages(zh).every(text => /\p{Script=Han}/u.test(text)));
      assert.ok(messages(zh).every(text => !/[{}]/.test(text)));
    }
    rmSync(localizedCatalogPath);
    writeConfiguration(join(f.root, '.agents/skills.tools/gidd/config.toml'), configText);
    for (const key of ['git','gh','inside','root','head','author','committer','token','api','gh_repo'])
      assert.equal(online.calls.filter(call => call.key === key).length, 1, key);
    const firstRun = scenario({ token: success('first-fixture-token') });
    const secondRun = scenario({ token: success('second-fixture-token'), account: success('Other'), api: success('Other') });
    const [firstReport, secondReport] = await Promise.all([doctor(f.root, firstRun), doctor(f.root, secondRun)]);
    assert.equal(byId(firstReport, accountId).status, 'ready');
    assert.equal(byId(secondReport, accountId).status, 'ready');
    assert.equal(firstRun.calls.find(call => call.key === 'api').options.env.GH_TOKEN, 'first-fixture-token');
    assert.equal(secondRun.calls.find(call => call.key === 'api').options.env.GH_TOKEN, 'second-fixture-token');
    assert.ok(!JSON.stringify([firstReport, secondReport]).includes('fixture-token'), 'Private observations stay out of reports');
    const unavailableHead = { ok: false, reason: 'command_failed', text: '' };
    for (const [symbolic, reason] of [[success('refs/heads/main'), 'unborn_branch'], [unavailableHead, 'head_unreadable']]) {
      const headReport = await doctor(f.root, { ...scenario({ head: unavailableHead, symbolic }), offline: true });
      assert.equal(byId(headReport, 'folder.git.worktree').details.code, reason);
      assert.equal(byId(headReport, 'folder.git.identity').status, 'ready', 'Readable worktrees still supply identities when HEAD is unavailable');
      assert.equal(byId(headReport, 'folder.git.remote').status, 'ready', 'HEAD readiness does not block remote observations');
    }
    assert.deepEqual(byId(report, 'folder.git.identity').details, {
      author: { name: 'Local Author', email: 'author@example.test' },
      committer: { name: 'Local Committer', email: 'committer@example.test' },
    });
    for (const role of ['author', 'committer']) {
      for (const [response, reason] of [[success('malformed identity'), 'invalid_identity_response'],
        [{ ok: false, reason: 'command_failed', text: '' }, 'command_failed']]) {
        const failed = await doctor(f.root, { ...scenario({ [role]: response }), offline: true });
        const identity = byId(failed, 'folder.git.identity');
        assert.equal(identity.status, 'failed'); assert.equal(identity.details.code, reason);
        assert.equal(failed.status, 'needs_attention');
        assert.match(identity.hint, /author and committer/);
      }
    }
    assert.ok(report.checks.every(item => !item.id.startsWith('config.git.')));
    assert.equal(report.folder, f.root); assert.equal(Object.hasOwn(report, 'repository'), false);
    assert.equal(report.hint, 'No errors found in local or online checks. Review checks with severity "warning". Push permission is not checked.');
    const forwarding = byId(report, 'tool.forwarding_runtime');
    assert.equal(forwarding.status, 'missing');
    assert.equal(forwarding.severity, 'warning');
    assert.equal(forwarding.details.code, 'node_launcher_missing');
    assert.deepEqual(forwarding.commands, [{ executable: join(repo, 'skills/gidd/tools.ensure.cmd'), args: ['node'] }]);
    assert.equal(byId(report,'folder.git.remote').details.push.repository,'https://github.com/owner/repo');
    assert.equal(byId(report,accountId).details.actual,'Octocat');
    const onlineUrl = byId(report,urlId);
    assert.equal(Object.hasOwn(onlineUrl, 'checks'), false);
    assert.deepEqual(onlineUrl.details.gh_remote_read, { status: 'ready' });
    assert.deepEqual(onlineUrl.details.git_fetch_read, { status: 'ready' });
    const api=online.calls.find(c=>c.key==='api'), ghRepo=online.calls.find(c=>c.key==='gh_repo');
    assert.deepEqual(api.args,['api','--hostname','github.com','--method','GET','user','--jq','.login']);
    assert.deepEqual(ghRepo.args,['repo','view','https://github.com/owner/repo','--json','url']);
    assert.equal(ghRepo.options.cwd,f.root);assert.equal(ghRepo.options.timeoutMs,15000);
    const offline=scenario(), local=await doctor(f.root,{...offline,offline:true});
    assert.equal(local.status,'local_ready');assert.ok(!offline.calls.some(c=>['token','api','read','gh_repo'].includes(c.key)));
    assert.deepEqual(byId(local, 'tool.forwarding_runtime'), forwarding);
    for(const id of [accountId,urlId]) assert.equal(byId(local,id).details.code,'offline');
    assert.deepEqual(snapshot(f.root),before);
    const catalogPath = join(f.root, 'doctor.toml');
    const withDisabled = (...ids) => ids.reduce((text, id) =>
      text.replace(`[checks."${id}"]\nenabled = true`, `[checks."${id}"]\nenabled = false`), catalogText);
    const selection = async (text, overrides = {}, offline = false) => {
      write(catalogPath, text);
      const sc = scenario(overrides), result = await doctor(f.root, { ...sc, catalogPath, offline });
      return { result, calls: sc.calls };
    };
    for (const disabled of ['tool.git', 'tool.gh', 'folder.git.worktree', 'folder.git.identity', 'config.toml', 'config.ui.language',
      'folder.git.remote', 'folder.gidd.remote',
      accountId, urlId]) {
      const { result, calls } = await selection(withDisabled(disabled));
      assert.equal(byId(result, disabled).details.code, 'disabled');
      assert.equal(result.status, 'checks_incomplete', disabled);
      const forbidden = {
        'tool.git': ['git', 'inside', 'root', 'head', 'author', 'committer', 'url', 'remotes', 'read'],
        'tool.gh': ['gh', 'token', 'api', 'gh_repo'],
        'folder.git.worktree': ['inside', 'root', 'head', 'author', 'committer', 'url', 'remotes', 'read'],
        'folder.git.identity': ['author', 'committer'],
        'config.toml': [],
        'config.ui.language': [],
        'folder.gidd.remote': [],
        'folder.git.remote': ['remotes', 'url', 'token', 'api', 'gh_repo', 'read'],
          [accountId]: ['token', 'api', 'gh_repo'],
        [urlId]: ['gh_repo', 'read'],
      }[disabled];
      assert.ok(!calls.some(call => forbidden.includes(call.key)), `Disabled ${disabled}: ${calls.map(c => c.key)}`);
    }
    const skipped = await selection(withDisabled(accountId, urlId), {}, true);
    assert.equal(byId(skipped.result, accountId).details.code, 'disabled', 'Explicit disabling wins over offline');
    assert.equal(skipped.result.status, 'checks_incomplete');
    assert.ok(!skipped.calls.some(c => ['token', 'api', 'gh_repo', 'read'].includes(c.key)));
    const noChecks = await selection(catalogText.slice(0, catalogText.indexOf('[checks.')));
    assert.equal(noChecks.result.status, 'checks_incomplete'); assert.equal(noChecks.calls.length, 0);
    assert.ok(noChecks.result.checks.every(c => c.details.code === 'not_declared'));
    const disabledAll = await selection(catalogText.replaceAll('enabled = true', 'enabled = false'));
    assert.equal(disabledAll.result.status, 'checks_incomplete'); assert.equal(disabledAll.calls.length, 0);
    assert.ok(disabledAll.result.checks.every(c => c.details.code === 'disabled'));
    const customized = await selection(catalogText + '\n[checks."tool.gh".reasons."command_failed"]\nhint.en = "Repair {id}: {reason}."\nhint.zh-CN = "Repair {id}: {reason}."\ncommands = []\n',
      { gh: { ok: false, reason: 'command_failed', text: 'PRIVATE_TOKEN' } });
    const customCheck = byId(customized.result, 'tool.gh');
    assert.equal(customCheck.hint, 'Repair tool.gh: command_failed.'); assert.equal(customCheck.commands, undefined);
    assert.ok(!JSON.stringify(customized.result).includes('PRIVATE_TOKEN'));
    const disabledHint = await selection(withDisabled(accountId) +
      '\n[checks."' + accountId + '".reasons."disabled"]\nhint.en = "Account probe disabled: {id}."\nhint.zh-CN = "Account probe disabled: {id}."\n');
    assert.equal(byId(disabledHint.result, accountId).hint, 'Account probe disabled: ' + accountId + '.');
    assert.ok(!disabledHint.calls.some(c => ['token', 'api', 'gh_repo'].includes(c.key)));
    const patterns = catalogText + '\n[reasons."command_*"]\nhint.en = "Shared reason."\nhint.zh-CN = "Shared reason."\n' +
      '\n[checks."tool.gh".reasons."command_*"]\nhint.en = "Check reason prefix."\nhint.zh-CN = "Check reason prefix."\n' +
      '\n[checks."tool.gh".reasons."command_fail*"]\nhint.en = "Longer reason prefix."\nhint.zh-CN = "Longer reason prefix."\n';
    const failure = { gh: { ok: false, reason: 'command_failed', text: '' } };
    assert.equal(byId((await selection(patterns, failure)).result, 'tool.gh').hint, 'Longer reason prefix.');
    assert.equal(byId((await selection(patterns + '\n[checks."tool.gh".reasons."command_failed"]\nhint.en = "Exact reason."\nhint.zh-CN = "Exact reason."\n', failure)).result,
      'tool.gh').hint, 'Exact reason.');
    const partial = catalogText.replace('[checks."tool.js_runtime"]\nenabled = true\n', '');
    assert.equal(byId((await selection(partial)).result, 'tool.js_runtime').details.code, 'not_declared');
    const accountSection = '[checks."' + accountId + '".reasons."account_token_unavailable"]';
    const taskCommand = catalogText.replace(accountSection, accountSection + '\ncommands = ["task_gh_auth"]');
    const noTask = await selection(taskCommand, { token: failed });
    assert.equal(byId(noTask.result, accountId).commands, undefined, 'Do not render a command without its task number');
    // Selection and templates are reloaded per invocation and never mutate the registry.
    assert.equal((await selection(catalogText)).result.status, 'checks_passed');
    for(const key of ['api','read','gh_repo']) {
      const failed=scenario({[key]:{ok:false,reason:'process_timeout',text:'PRIVATE_TOKEN'}}), r=await doctor(f.root,failed);
      assert.equal(r.status,'needs_attention');assert.ok(!JSON.stringify(r).includes('PRIVATE_TOKEN'));
      if(key==='api') {
        assert.equal(byId(r,accountId).details.code,'process_timeout');assert.equal(byId(r,accountId).commands,undefined);
        assert.equal(byId(r,urlId).details.gh_remote_read.blocked_by,accountId);
        assert.ok(!failed.calls.some(c=>c.key==='gh_repo'));
      } else assert.equal(byId(r,urlId).details[key==='read'?'git_fetch_read':'gh_remote_read'].details.code,'process_timeout');
    }
    for(const [login,status] of [['Other','ready'],['token=PRIVATE_TOKEN','failed'],['octocat','ready']]) {
      const r=await doctor(f.root,scenario({api:success(login)}));
      assert.equal(byId(r,accountId).status,status);assert.ok(!JSON.stringify(r).includes('PRIVATE_TOKEN'));
      assert.equal(byId(r, accountId).details.source, 'gh_default');
      assert.equal(byId(r,urlId).details.git_fetch_read.status,'ready');
    }
    for(const text of ['bad JSON','{}','{"url":"https://github.com/other/repo"}']) {
      const r=await doctor(f.root,scenario({gh_repo:success(text)}));
      assert.equal(byId(r,urlId).status,'failed');
    }
    for(const url of ['git@github.com:owner/repo.git','ssh://git@github.com:22/OWNER/Repo.git/']) {
      const sc=scenario({url:success(url)}), r=await doctor(f.root,sc);
      assert.equal(byId(r,'folder.git.remote').status,'ready');
      assert.equal(byId(r,urlId).status,'not_checked');assert.equal(byId(r,urlId).details.code,'online_incomplete');
      assert.equal(r.status,'checks_incomplete');
      assert.match(r.hint, /some online checks remain unverified/);
      assert.equal(byId(r,urlId).details.git_fetch_read.details.code,'ssh_probe_unsupported');
      assert.ok(!sc.calls.some(c=>c.key==='read'));
    }
    for (const url of ['../local', 'https://git.example.test/team/subgroup/repo.git', 'https://git.example.test:443/team/repo.git']) {
      const sc = scenario({ url: success(url) });
      const r = await doctor(f.root, sc);
      assert.equal(byId(r, 'folder.git.remote').status, 'ready');
      assert.equal(byId(r, accountId).status, 'not_applicable');
      assert.equal(byId(r, urlId).details.git_push_read.status, 'ready');
      assert.equal(r.status, 'checks_passed');
      assert.ok(!sc.calls.some(call => ['account', 'token', 'api', 'gh_repo'].includes(call.key)));
      assert.ok(!JSON.stringify(r).includes(url));
    }
    const nativeSsh = await doctor(f.root, scenario({ url: success('git@git.example.test:team/subgroup/repo.git') }));
    assert.equal(byId(nativeSsh, 'folder.git.remote').details.push.transport, 'ssh');
    for (const hostname of ['sample.ghe.com', 'github.com']) {
      for (const url of [
        `https://${hostname}:443/team/repo.git`,
        `git@${hostname.toUpperCase()}:team/subgroup/repo.git`,
        `ssh://git@${hostname}./team/subgroup/repo.git`,
      ]) {
        const sc = scenario({ url: success(url) });
        const invalid = await doctor(f.root, sc);
        assert.equal(invalid.status, 'needs_attention', url);
        assert.equal(byId(invalid, 'folder.git.remote').details.code, 'remote_address_unsupported');
        assert.equal(byId(invalid, urlId).blocked_by, 'folder.git.remote');
        assert.ok(!sc.calls.some(call => ['account', 'token', 'api', 'gh_repo', 'read'].includes(call.key)));
      }
      const cloud = scenario({ url: success('https://' + hostname + '/team/repo.git'), token: failed });
      const missing = await doctor(f.root, cloud);
      assert.equal(missing.status, 'needs_attention');
      assert.equal(byId(missing, accountId).details.code, 'account_token_unavailable');
      assert.ok(!cloud.calls.some(call => call.key === 'account'));
      assert.equal(byId(missing, urlId).details.gh_remote_read.blocked_by, accountId);
    }
    const native = scenario({ url: success('https://git.example.test/team/repo.git'), account: failed });
    const nativeReport = await doctor(f.root, native);
    assert.equal(byId(nativeReport, accountId).details.code, 'github_account_not_configured');
    assert.equal(byId(nativeReport, urlId).details.git_fetch_read.status, 'ready');
    assert.ok(!native.calls.some(call => ['token', 'api', 'gh_repo'].includes(call.key)));
    for(const url of ['https://u:PRIVATE_TOKEN@github.com/owner/repo','https://github.com/owner/repo?PRIVATE_TOKEN','https://u:PRIVATE_TOKEN@host/team/group/repo',
      'https://github.com/owner/repo\nhttps://github.com/other/repo']) {
      const r=await doctor(f.root,scenario({url:success(url)}));
      assert.equal(byId(r,'folder.git.remote').status,'invalid');assert.ok(!JSON.stringify(r).includes('PRIVATE_TOKEN'));
    }
    const config=join(f.root,'.agents/skills.tools/gidd/config.toml');
    writeConfiguration(config,configText);
    const broken=await doctor(f.root,scenario({inside:{ok:false,reason:'command_failed',text:''}}));
    assert.equal(byId(broken,'folder.git.remote').blocked_by,'folder.git.worktree');
    assert.equal(byId(broken,accountId).blocked_by,'folder.git.remote');
    writeConfiguration(config,configText.replaceAll('github.com','github.example.test'));
    const enterprise=scenario({url:success('git@github.example.test:owner/repo.git'),gh_repo:success('{"url":"https://github.example.test/owner/repo"}')});
    assert.equal(byId(await doctor(f.root,enterprise),accountId).details.hostname,'github.example.test');
    assert.equal(enterprise.calls.find(c=>c.key==='api').args[2],'github.example.test');
    // A gh profile does not identify the host that issued an environment token.
    process.env.GH_ENTERPRISE_TOKEN = 'fixture-enterprise';
    process.env.GH_HOST = 'other.example.test';
    const endpoint = { url: success('git@github.example.test:owner/repo.git'),
      gh_repo: success('{"url":"https://github.example.test/owner/repo"}') };
    const wrongHost = scenario(endpoint);
    const refused = byId(await doctor(f.root, wrongHost), accountId);
    assert.equal(refused.details.code, 'enterprise_token_host_mismatch');
    assert.match(refused.hint, /GH_HOST/);
    assert.ok(!wrongHost.calls.some(call => ['token', 'api', 'gh_repo'].includes(call.key)));
    assert.equal(wrongHost.calls.find(call => call.key === 'account').options.env.GH_ENTERPRISE_TOKEN, undefined);
    process.env.GH_HOST = 'github.example.test';
    const explicit = scenario({ ...endpoint, account: failed });
    assert.equal(byId(await doctor(f.root, explicit), accountId).status, 'ready');
    assert.equal(explicit.calls.find(call => call.key === 'api').options.env.GH_ENTERPRISE_TOKEN, 'fixture-enterprise');
    assert.ok(!explicit.calls.some(call => ['account', 'token'].includes(call.key)));
    // Git can invoke gh as a credential helper independently of the API check.
    const trusted = 'https://github.example.test/owner/repo.git', other = 'https://other.example.test/owner/repo.git';
    process.env.GITHUB_ENTERPRISE_TOKEN = 'fixture-fallback';
    process.env.GH_TOKEN = 'fixture-cloud';
    for (const [host, fetch, push, allowFetch, allowPush] of [
      ['GITHUB.EXAMPLE.TEST', trusted, other, true, false],
      ['github.example.test', other, trusted, false, true],
      [undefined, trusted, trusted, false, false],
      ['github.example.test', 'https://github.example.test:8443/owner/repo.git', '../local', false, false],
      ['github.com', 'https://github.com/owner/repo.git', other, false, false],
    ]) {
      if (host) process.env.GH_HOST = host;
      else delete process.env.GH_HOST;
      const sc = scenario({ url: success(fetch), pushUrl: success(push), gh_repo: endpoint.gh_repo });
      const result = await doctor(f.root, sc);
      if (push === other || !host) assert.equal(byId(result, accountId).details.code, 'enterprise_token_host_mismatch');
      const probes = byId(result, urlId).details;
      assert.equal(probes.git_fetch_read.status, 'ready');
      assert.equal(probes.git_push_read.status, 'ready');
      const reads = sc.calls.filter(call => call.args.includes('ls-remote'));
      assert.deepEqual(reads.map(call => call.args[call.args.indexOf('--') + 1]), [fetch, fetch, push, push]);
      for (const [i, { options: { env } }] of reads.entries()) {
        const allowed = i < 2 ? allowFetch : allowPush;
        assert.equal(env.GH_ENTERPRISE_TOKEN, allowed ? 'fixture-enterprise' : undefined);
        assert.equal(env.GITHUB_ENTERPRISE_TOKEN, allowed ? 'fixture-fallback' : undefined);
        assert.equal(env.GH_TOKEN, 'fixture-cloud');
        assert.equal(env.GIT_TERMINAL_PROMPT, '0');
      }
      assert.doesNotMatch(JSON.stringify(result), /fixture-(enterprise|fallback|cloud)/);
    }
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_ENTERPRISE_TOKEN;
    delete process.env.GH_HOST;
    delete process.env.GH_ENTERPRISE_TOKEN;
    for (const [text, line] of [['invalid TOML', 1], ['schema_version = 1\n[github]\n', 2],
      ['schema_version = 1\n[tools]\n', 2], ['schema_version = 1\n[bootstrap]\n', 2], ['schema_version = 1\n[custom]\n', 2]]) {
      writeConfiguration(config,text);const sc=scenario(), r=await doctor(f.root,sc);
      assert.equal(byId(r,'config.toml').status,'invalid');
      assert.equal(byId(r, 'folder.git.identity').status, 'ready');
      assert.equal(byId(r,'config.toml').details.code, 'config_unsupported_syntax_or_field:' + line);
      assert.ok(sc.calls.some(c=>c.key==='api'));
    }
    writeConfiguration(config, configText);
    const noToken = scenario({ token: { ok: false, reason: 'command_failed', text: 'PRIVATE_TOKEN' } });
    const failedGh = await doctor(f.root, noToken);
    assert.equal(byId(failedGh, accountId).details.code, 'account_token_unavailable');
    assert.match(byId(failedGh, accountId).hint, /gidd gh auth login/);
    assert.doesNotMatch(byId(failedGh, accountId).hint, /\.gh\.auth/);
    assert.equal(byId(failedGh, accountId).commands, undefined);
    assert.equal(byId(failedGh, urlId).details.git_fetch_read.status, 'ready');
    assert.ok(!JSON.stringify(failedGh).includes('PRIVATE_TOKEN'));
    rmSync(config); const missing=await doctor(f.root,scenario());
    assert.equal(byId(missing,'config.toml').status,'ready');
    assert.equal(byId(missing,'config.ui.language').details.source,'system');
    await assert.rejects(doctor('.'),/repository_must_be_absolute/);

    // An active GitHub task identifies a self-hosted GitHub Enterprise server.
    const repository = 'https://github.example.test/owner/repo';
    const remote = { fetch: { branch: 'main', repository }, push: { repository } };
    const mode = 'github-issue.commit-push';
    saveTask({ path: f.root + '.gidd', initialized: true }, {
      schema: 'gidd.task/v1', target_branch: 'main', issue: 1, github_account: 'Octocat',
      contract: fixtureContract(f.root, mode, { number: 1 }), delivery: { mode, remote },
    });
    const registered = await doctor(f.root, scenario({ url: success(repository), account: failed, token: failed }));
    assert.equal(byId(registered, 'folder.gidd.remote').status, 'ready');
    assert.equal(byId(registered, accountId).details.code, 'account_token_unavailable');
    assert.doesNotMatch(byId(registered, accountId).hint, /\.gh\.auth|Octocat/);
    const zh = await doctor(f.root, { ...scenario({ url: success(repository), token: failed }), lang: 'zh' });
    assert.match(zh.checks.find(check => check.id === accountId).hint, /gidd gh auth login/);
  } finally {f.dispose();}
});

test('doctor probes only published tools and reports minimal repair hints without fallback', {timeout:60000}, () => {
  const f=fixture();
  try {
    const exe=compile(f.root), git=findGit(), gh=join(f.root,'bound/gh.exe'), decoy=join(f.root,'path/gh.exe');
    stub(exe,gh); stub(exe,decoy,'fail');
    writeConfiguration(join(f.root,'.agents/skills.tools/gidd/config.toml'),configText);
    const invoke=()=>json(diagnosis(f.root,{env:{PATH:dirname(decoy)}}));
    assert.equal(byId(invoke(),'tool.gh').details.code,'tool_bindings_missing');
    bindFixture(f.root,{git,gh});
    // Unrelated runtimes and corrupt installation metadata must not enter doctor.
    write(join(toolsRoot(f.root),'bun/bun.exe'),'not executable');
    write(join(toolsRoot(f.root),'node/install.json'),'invalid');
    write(join(toolsRoot(f.root),'unrelated/SKILL.md'),'ignored');
    write(join(toolsRoot(f.root),'.cache/previous-gh/unknown'),'not a doctor concern');
    const before=snapshot(f.root), good=invoke();
    assert.equal(byId(good,'tool.gh').details.path,gh); assert.equal(byId(good,'tool.git').status,'ready');
    assert.equal(good.checks.filter(c=>['tool.js_runtime','tool.git','tool.gh'].includes(c.id)).length,3);
    assert.deepEqual(snapshot(f.root),before);
    for (const [mode,reason] of [['fail','command_failed'],['not gh','unrecognized_version'],
      ['gh version 2.97.0','version_below_minimum'],['gh version 2.99.0','tool_binding_version_changed'],['hang','process_timeout']]) {
      write(gh+'.mode',mode);
      const report=invoke();
      assert.equal(byId(report,'tool.gh').details.code,reason); assert.match(byId(report,'tool.gh').hint,/tools\.ensure/);
      assert.equal(byId(report,'tool.git').status,'ready');
    }
    rmSync(gh);
    assert.equal(byId(invoke(),'tool.gh').details.code,'process_start_failed');
    const binding=join(toolsRoot(f.root),'tool-bindings.json');
    write(binding,'broken');
    assert.equal(byId(invoke(),'tool.git').details.code,'tool_bindings_invalid');
    assert.equal(byId(invoke(),'tool.gh').details.code,'tool_bindings_invalid');
    bindFixture(f.root,{git});
    assert.equal(byId(invoke(),'tool.git').status,'ready'); assert.equal(byId(invoke(),'tool.gh').details.code,'tool_binding_missing');
    writeConfiguration(join(f.root,'.agents/skills.tools/gidd/config.toml'),'invalid TOML');
    assert.equal(byId(invoke(),'tool.git').status,'ready','Broken repo config does not hide bound tools');
    const managedGh=join(toolsRoot(f.root),'gh/gh.exe'); stub(exe,managedGh);
    bindFixture(f.root,{git,gh:managedGh});
    const record=JSON.parse(readFileSync(binding,'utf8'));
    Object.assign(record.tools.gh,{source:'managed',record_sha256:'0'.repeat(64)});
    write(binding,JSON.stringify(record));
    const managed=invoke();
    assert.equal(byId(managed,'tool.gh').details.gidd_managed,true);
    assert.equal(byId(managed,'tool.git').details.gidd_managed,false);
  } finally {f.dispose();}
});

test('doctor distinguishes managed runtimes from external runtimes reached through junctions', () => {
  const f=fixture();
  try {
    const name=process.versions.bun?'bun':'node', root=toolsRoot(f.root);
    const managed=join(root,name,name+'.exe');
    mkdirSync(dirname(managed),{recursive:true}); copyFileSync(process.execPath,managed);
    const invoke=executable=>byId(json(run(executable,[join(repo,'tests/support/doctor.mjs'),f.root])),'tool.js_runtime').details;
    assert.equal(invoke(managed).gidd_managed,true);
    const alias=join(root,'.runtime-path-fixture');
    symlinkSync(dirname(process.execPath),alias,'junction');
    assert.equal(invoke(join(alias,name+'.exe')).gidd_managed,false);
    // Even the expected directory name must not disguise an external target.
    rmSync(managed); rmSync(dirname(managed),{recursive:true});
    symlinkSync(dirname(process.execPath),dirname(managed),'junction');
    assert.equal(invoke(managed).gidd_managed,false);
  } finally {f.dispose();}
});

test('doctor offline validates real worktrees, config, authors and selected remotes without writes', {timeout:120000}, async () => {
  let worktreeConfig = configText.replace('owner/repo', 'swawhq/gidd');
  const f=fixture();
  try {
    const git=findGit(), gh=join(f.root,'bound/gh.exe'); stub(compile(f.root),gh); bindFixture(f.root,{git,gh});
    const repository=join(f.root,'repo 中文 & spaces'); mkdirSync(repository);
    const config=join(toolsRoot(f.root),'config.toml');
    writeConfiguration(config,worktreeConfig);
    const invoke=(args,target=repository)=>ok(run(git,['-C',target,...args]));
    const diagnose=(target=repository)=>{
      const before=snapshot(f.root), output=diagnosis(target,{env:{PATH:''}}), report=json(output);
      assert.deepEqual(snapshot(f.root),before);
      assert.equal(output.status,report.status==='local_ready'?0:1);
      return report;
    };
    assert.equal(byId(diagnose(),'folder.git.worktree').details.code,'not_git_repository');
    invoke(['init','--quiet']);
    invoke(['config','user.name','Fixture']); invoke(['config','user.email','fixture@example.test']);
    assert.equal(byId(diagnose(),'folder.git.worktree').details.code,'unborn_branch');
    invoke(['-c','commit.gpgsign=false','commit','--allow-empty','--quiet','-m','fixture']);
    const local = diagnose(), remote = byId(local, 'folder.git.remote');
    assert.equal(local.status, 'local_ready');
    assert.equal(remote.details.code, 'remote_not_configured');
    assert.equal(remote.severity, 'warning');
    assert.match(remote.hint, /local-issue\.commit.*local-issue\.merge/);
    assert.equal(remote.commands, undefined);
    initializeDataFixture(repository);
    assert.equal(diagnose().status, 'local_ready');
    invoke(['config','remote.pushDefault','missing']);
    const brokenRemote = byId(diagnose(), 'folder.git.remote');
    assert.equal(brokenRemote.details.code, 'remote_name_unavailable');
    assert.equal(brokenRemote.severity, 'error');
    invoke(['config','--unset','remote.pushDefault']);
    const gitOnly = join(f.root, 'local remote 中文.git');
    ok(run(git, ['init', '--bare', '--quiet', gitOnly]));
    invoke(['remote', 'add', 'origin', gitOnly]);
    const relative = ['remotes/origin.git', '../C# project.git'];
    for (const url of relative) invoke(['init', '--bare', '--quiet', url]);
    for (const [url, transport] of [[gitOnly, 'path'], [pathToFileURL(gitOnly).href, 'file'],
      ['../local remote 中文.git', 'path'], ...relative.map(url => [url, 'path'])]) {
      invoke(['remote', 'set-url', 'origin', url]);
      const offline = diagnose();
      assert.equal(offline.status, 'local_ready');
      assert.equal(byId(offline, 'folder.git.remote').details.push.transport, transport);
      const online = await doctor(repository);
      assert.equal(byId(online, 'tool.gh.account..online').status, 'not_applicable');
      assert.equal(byId(online, 'folder.git.remote..online').details.git_push_read.status, 'ready');
    }
    const missing = join(f.root, 'missing.git').replaceAll('\\', '/');
    const alias = 'url.' + missing + '.insteadOf', second = 'url.' + gitOnly.replaceAll('\\', '/') + '.insteadOf';
    invoke(['remote', 'set-url', 'origin', 'alias:test']);
    invoke(['config', alias, 'alias:test']);
    invoke(['config', second, missing]);
    assert.equal(invoke(['remote', 'get-url', 'origin']).stdout.trim(), missing);
    const rewritten = byId(await doctor(repository), 'folder.git.remote..online');
    for (const key of ['git_fetch_read', 'git_push_read'])
      assert.equal(rewritten.details[key].details.code, 'delivery_remote_changed');
    invoke(['config', '--unset', alias]);
    invoke(['config', '--unset', second]);
    invoke(['remote','set-url','origin','https://github.com/SwawHQ/gidd.git']);
    invoke(['remote','add','unrelated','https://u:PRIVATE_TOKEN@elsewhere.test/private']);
    assert.equal(diagnose().status,'local_ready');
    // Read and delivery repositories are reported separately.
    invoke(['remote','set-url','--push','origin','https://github.com/different/push-target.git']);
    assert.equal(byId(diagnose(),'folder.git.remote').status,'ready');
    invoke(['remote','set-url','origin','https://github.com/Other/Fork.git']);
    assert.equal(byId(diagnose(),'folder.git.remote').status,'ready');
    assert.equal(readFileSync(config,'utf8'),worktreeConfig);
    invoke(['remote','set-url','origin','git@GITHUB.COM:SwawHQ/gidd.git']);
    assert.equal(diagnose().status,'local_ready');
    invoke(['remote','rename','origin','upstream']);
    invoke(['config','branch.'+invoke(['branch','--show-current']).stdout.trim()+'.remote','upstream']);
    assert.equal(byId(diagnose(),'folder.git.remote').status,'ready','Use the configured remote, not hardcoded origin');
    invoke(['remote','rename','upstream','origin']);
    writeConfiguration(config,worktreeConfig);
    for (const [url,reason] of [['https://GitHub.com/SwawHQ/gidd.git/',undefined],
      ['git@github.com:SwawHQ/gidd.git',undefined],['ssh://git@github.com:22/SwawHQ/gidd',undefined],
      ['https://elsewhere.test/SwawHQ/gidd',undefined],
      ['https://u:PRIVATE_TOKEN@github.com/SwawHQ/gidd','remote_address_unsupported']]) {
      invoke(['remote','set-url','origin',url]);
      const r=diagnose(); assert.equal(byId(r,'folder.git.remote').details.code,reason);
      assert.ok(!JSON.stringify(r).includes('PRIVATE_TOKEN'));
    }
    invoke(['remote','set-url','origin','https://github.com/SwawHQ/gidd.git']);
    invoke(['config','--add','remote.origin.url','https://github.com/Other/Repo.git']);
    assert.equal(byId(diagnose(),'folder.git.remote').status,'ready');
    invoke(['config','--unset-all','remote.origin.pushurl']);
    assert.equal(byId(diagnose(),'folder.git.remote').details.code,'remote_multiple_push_urls');
    invoke(['config','--replace-all','remote.origin.url','https://github.com/SwawHQ/gidd.git']);
    // The selected URL uses Git's insteadOf expansion, not a second remote lookup.
    invoke(['config','url.https://elsewhere.test/.insteadOf','https://github.com/']);
    assert.equal(byId(diagnose(),'folder.git.remote').status,'ready');
    invoke(['config','--unset','url.https://elsewhere.test/.insteadOf']);
    const nested=join(repository,'nested');mkdirSync(nested);
    assert.equal(statSync(byId(diagnose(nested),'config.toml').details.path,{bigint:true}).ino,statSync(config,{bigint:true}).ino);
    const fixed = await doctor(nested,{offline:true,fixedRepository:true});
    assert.equal(byId(fixed,'config.toml').details.path,config);
    assert.equal(byId(fixed,'config.toml').status,'ready','All targets share user preferences');
    assert.equal(byId(fixed,'folder.git.worktree').details.code,'not_git_repository');
    writeConfiguration(config,worktreeConfig.replace('github.com','github.example.invalid'));
    invoke(['remote','set-url','origin','ssh://git@github.example.invalid/Team/Repo.git']);
    const movedIdentity=byId(diagnose(),'folder.git.remote');
    assert.equal(movedIdentity.details.push.repository,'https://github.example.invalid/team/repo');
    assert.equal(diagnose().status,'local_ready');
    rmSync(config);assert.equal(byId(diagnose(),'config.toml').status,'ready');
    mkdirSync(config);assert.equal(byId(diagnose(),'config.toml').details.code,'config_not_a_file');
    const bare=join(f.root,'bare.git');ok(run(git,['init','--bare','--quiet',bare]));
    assert.equal(byId(diagnose(bare),'folder.git.worktree').details.code,'not_worktree');
    const broken=join(f.root,'broken');write(join(broken,'.git'),'gitdir: nowhere\n');
    assert.equal(byId(diagnose(broken),'folder.git.worktree').details.code,'not_readable_worktree');
    assert.equal(byId(diagnose(join(f.root,'absent')),'folder.git.worktree').details.code,'directory_missing');
  } finally {f.dispose();}
});
