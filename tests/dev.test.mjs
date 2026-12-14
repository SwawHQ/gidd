import { test } from 'node:test';
import { cpSync, statSync } from 'node:fs';
import { toolsRoot, adapter, assert, compile, dirname, existsSync, fixture, join, json, mkdirSync, nodeExecutable, ok, readFileSync, readdirSync, repo, run, snapshot, stub, support, write } from './support/helpers.mjs';

test('PowerShell sources are ASCII and parse without BOM', { timeout: 120000 }, () => {
  const f=fixture();
  try {
    const paths=[];
    function visit(dir) {
      for (const entry of readdirSync(dir,{withFileTypes:true})) {
        const path=join(dir,entry.name);
        if (entry.isDirectory()) visit(path); else if (entry.name.endsWith('.ps1')) paths.push(path);
      }
    }
    for (const dir of ['dev','skills/gidd/scripts.powershell','skills/gidd/scripts.js','tests']) visit(join(repo,dir));
    for (const path of paths) assert.ok(readFileSync(path).every(byte => byte < 128), `PowerShell source must be ASCII without BOM: ${path}`);
    assert.equal(json(ok(adapter(f.root,{action:'syntax',paths}))).checked,paths.length);
  } finally { f.dispose(); }
});

test('test command executes every suite and rejects failures or premature zero exits', { timeout: 120000 }, () => {
  const f=fixture();
  try {
    const runner=join(f.root,'dev/dev.mjs');
    write(runner,readFileSync(join(repo,'dev/dev.mjs'),'utf8'));
    write(join(f.root,'dev/node-test.cjs'),readFileSync(join(repo,'dev/node-test.cjs'),'utf8'));
    for (const name of ['test-process.mjs', 'test-process.cs', 'compile-test-process.ps1'])
      write(join(f.root, 'dev', name), readFileSync(join(repo, 'dev', name), 'utf8'));
    const suites = ['doctor','task-doctor','setup','process','dev','skill','config','remotes','github','execution','entry','repository-entry','task-contract','contract-registration','worktree','issues','gh','issue','issue-task','issue-task-create','issue-task-prepare','issue-task-delivery','issue-task-merge','data','init'];
    for (const suite of suites) {
      const marker=join(f.root,`${suite}.ran`);
      write(join(f.root,`tests/${suite}.test.mjs`),
        `import {test,after} from 'node:test'; import {writeFileSync} from 'node:fs';\nafter(() => writeFileSync(process.env.GIDD_TEST_COMPLETION, 'completed'));\ntest('${suite}', () => { writeFileSync(${JSON.stringify(marker)}, 'ran'); ${suite === 'setup' ? "throw new Error('expected fixture failure');" : suite === 'entry' ? 'process.exit(0);' : ''} });\n`);
    }
    const result=run(process.execPath,[runner,'.test']);
    assert.equal(result.status,1,'A failing suite must fail the command');
    assert.match(result.stdout,/Suite summary: 23 passed, 2 failed/);
    assert.match(result.stderr,/Test worker did not complete: tests\/entry.test.mjs \(exit 0\)/);
    assert.match(result.stdout,/FAIL tests\/setup.test.mjs \(\d+\.\d+s\)/);
    assert.match(result.stdout,/Rerun \(PowerShell\): .*\.test-(bun|node) setup/);
    for (const suite of suites) {
      assert.equal(existsSync(join(f.root,`${suite}.ran`)),true,`${suite} must actually execute, including after a failure`);
    }
    const selected=ok(run(process.execPath,[runner,'.test','doctor']));
    assert.match(selected.stdout,/Suite summary: 2 passed, 0 failed/);
    assert.match(selected.stdout,/PASS tests\/task-doctor\.test\.mjs/);
    assert.doesNotMatch(selected.stdout,/Rerun \(PowerShell\):/);
    const tasks = ok(run(process.execPath, [runner, '.test', 'issue-task']));
    assert.match(tasks.stdout, /Suite summary: 5 passed, 0 failed/);
    for (const suffix of ['', '-create', '-prepare', '-delivery', '-merge']) assert.match(tasks.stdout, new RegExp(`PASS tests/issue-task${suffix}\\.test\\.mjs`));
    write(join(f.root, 'tests/issue-task-merge.test.mjs'), "import {test} from 'node:test'; test('unfinished', () => process.exit(0));");
    const unfinished = run(process.execPath, [runner, '.test', 'issue-task']);
    assert.equal(unfinished.status, 1);
    assert.match(unfinished.stdout, /Suite summary: 4 passed, 1 failed/);
    assert.match(unfinished.stdout, /Rerun \(PowerShell\): .*\.test-(bun|node) issue-task\r?\n/);
    assert.notEqual(run(process.execPath,[runner,'.test','unknown']).status,0);
    assert.notEqual(run(process.execPath,[runner,'.test-live',f.root]).status,0);
    const locked = join(f.root, 'suite-child'), executable = nodeExecutable(), script = join(support, 'fixture-worker.mjs');
    write(join(f.root, 'tests/doctor.test.mjs'),
      `import {test} from 'node:test'; import {spawn} from 'node:child_process'; test('hang', () => { spawn(${JSON.stringify(executable)}, [${JSON.stringify(script)}, 'hold', ${JSON.stringify(locked)}], {stdio:'inherit'}); return new Promise(()=>{}); });`);
    const timedOut = run(process.execPath, [runner, '.test', 'doctor'], { env: { GIDD_TEST_SUITE_TIMEOUT_MS: '1500' } });
    assert.equal(timedOut.status, 1);
    assert.match(timedOut.stderr, /Test command timed out/);
    assert.match(timedOut.stdout, /FAIL tests\/doctor\.test\.mjs/);
    assert.match(timedOut.stdout, /PASS tests\/task-doctor\.test\.mjs/);
    assert.match(timedOut.stdout, /Suite summary: 1 passed, 1 failed/);
    const pid = Number(readFileSync(locked + '.pid', 'utf8'));
    assert.throws(() => process.kill(pid, 0), 'Timed-out suites must not leave their descendants');
  } finally { f.dispose(); }
});

test('dev.cmd: help without runtimes, language selection, validation and explicit setup reuse', { timeout: 120000 }, () => {
  const f=fixture();
  try {
    const checkout=join(f.root,'开发 repo & spaces'); mkdirSync(checkout);
    for (const path of ['dev.cmd','dev','skills/gidd/scripts.powershell','skills/gidd/scripts.js']) cpSync(join(repo,path),join(checkout,path),{recursive:true});
    const script=join(checkout,'dev/windows.ps1');
    // Exercise different UI and regional cultures regardless of the test host.
    write(script,'[Globalization.CultureInfo]::CurrentUICulture = [Globalization.CultureInfo]::GetCultureInfo("en-US")\n[Globalization.CultureInfo]::CurrentCulture = [Globalization.CultureInfo]::GetCultureInfo("zh-CN")\n'+readFileSync(script,'utf8'));
    const entry=join(checkout,'dev.cmd'), cmd=join(process.env.SystemRoot || process.env.SYSTEMROOT,'System32/cmd.exe');
    const invoke=(args, env={}) => run(cmd,['/d','/s','/c',`""${entry}" ${args.join(' ')}"`],{
      cwd:f.root,windowsVerbatimArguments:true,env:{PATH:'',GIDD_DEV_LANG:'',LC_ALL:'en_US.UTF-8',...env},
    });
    const before=snapshot(checkout);
    assert.match(ok(invoke(['.help','zh'])).stdout,/仓库开发/);
    assert.match(ok(invoke(['.help','en'])).stdout,/repository development/);
    assert.match(ok(invoke([],{GIDD_DEV_LANG:'zh-CN'})).stdout,/仓库开发/);
    assert.match(ok(invoke(['.help','en'],{GIDD_DEV_LANG:'zh-CN'})).stdout,/repository development/);
    const systemHelp=ok(invoke(['.help','zh'])).stdout;
    for (const locale of ['en_US.UTF-8','zh_CN.UTF-8','C.UTF-8']) {
      assert.equal(ok(invoke([],{LC_ALL:locale,LC_MESSAGES:locale,LANG:locale})).stdout,systemHelp);
    }
    for (const args of [['.help','invalid'],['.help','en','extra'],['.unknown'],['.auth'],['.auth','Octocat'],['.info','extra'],['.test','unknown'],['.setup','relative-path'],['.test-live',`"${f.root}"`],['.test']]) {
      assert.notEqual(invoke(args).status,0,`Must reject: ${args.join(' ')}`);
    }
    const info=invoke(['.info']); assert.equal(info.status,1); assert.equal(json(info).bun.status,'missing');
    assert.deepEqual(snapshot(checkout),before,'Help, diagnostics and invalid commands must not install or write');
    const bin=join(f.root,'bin'); stub(compile(f.root),join(bin,'bun.exe'));
    const bunOnly=invoke(['.info'],{PATH:bin}); assert.equal(bunOnly.status,1); assert.equal(json(bunOnly).node.status,'missing');
    assert.match(invoke(['.test'],{PATH:bin}).stderr,/node unavailable/);
    stub(join(bin,'bun.exe'),join(bin,'node.exe'));
    ok(invoke(['.setup'],{PATH:bin}));
    const failedRuntimes=invoke(['.test','config'],{PATH:bin});
    assert.equal(failedRuntimes.status,1);
    assert.match(failedRuntimes.stdout,/Runtime summary:[\s\S]*FAIL bun[\s\S]*FAIL node[\s\S]*exit 1/);
    assert.equal(existsSync(toolsRoot(f.root)),false,'External runtime reuse must not create development data');
    assert.equal(json(ok(invoke(['.info'],{PATH:bin}))).bun.details.path,join(bin,'bun.exe'));
    const localBun=join(toolsRoot(f.root),'bun/bun.exe');
    stub(join(bin,'bun.exe'),localBun,undefined,true);
    const localNode=join(toolsRoot(f.root),'node/node.exe');
    stub(join(bin,'node.exe'),localNode,undefined,true);
    const leftover=join(toolsRoot(f.root),'.cache/bun/download.part'); write(leftover,'leftover after publication');
    const nodeLeftover=join(toolsRoot(f.root),'.cache/node/download.part'); write(nodeLeftover,'leftover after publication');
    ok(invoke(['.setup'])); assert.equal(existsSync(leftover),false,'Reuse must clean staging left after publication');
    assert.equal(existsSync(nodeLeftover),false);
    assert.equal(existsSync(join(toolsRoot(f.root),'.cache/install.lock')),false);
    const localInfo=json(ok(invoke(['.info'])));
    assert.equal(localInfo.bun.details.source,'managed');
    assert.equal(localInfo.node.details.source,'managed');
    // PowerShell may expand the temporary directory's Windows 8.3 alias.
    for (const [actual,expected] of [[localInfo.bun.details.path,localBun],[localInfo.node.details.path,localNode],[localInfo.tools_root,toolsRoot(f.root)]]) {
      const a=statSync(actual,{bigint:true}), b=statSync(expected,{bigint:true});
      assert.equal(a.dev,b.dev); assert.equal(a.ino,b.ino);
    }
    assert.equal(existsSync(join(toolsRoot(f.root),'tools')),false,'Setup must use the flat development root');
    const occupied=join(toolsRoot(f.root),'bun/user.txt'); write(occupied,'keep');
    const result=invoke(['.setup']); assert.notEqual(result.status,0); assert.match(result.stderr,/occupied_or_version_conflicting_target/);
    assert.equal(readFileSync(occupied,'utf8'),'keep');
    stub(join(bin,'bun.exe'),localBun,undefined,true);
    const config=join(checkout,'skills/gidd/config.toml');
    const configuredRoot = toolsRoot(f.root);
    write(config,'# retain this comment\nschema_version = 1\n[tools]\n');
    const configuredInfo=json(ok(invoke(['.info'])));
    assert.equal(Object.hasOwn(configuredInfo.storage,'configured'),false);
    assert.equal(statSync(configuredInfo.tools_root,{bigint:true}).ino,statSync(configuredRoot,{bigint:true}).ino);
    assert.match(readFileSync(config,'utf8'),/^# retain this comment/);
    const configuredText=readFileSync(config,'utf8');
    write(config,configuredText+'node = { version = "24.0.1", source = "https://nodejs.org/dist" }\n');
    ok(invoke(['.info']));
    ok(invoke(['.setup']));
    write(config,'invalid = true');
    ok(invoke(['.setup'])); ok(invoke(['.info']));
    assert.match(ok(invoke(['.help','en'])).stdout,/repository development/);
  } finally { f.dispose(); }
});

test('development setup keeps runtime selectors and retires the gh shortcut',()=>{
  const f=fixture();
  try {
    const checkout=join(f.root,'checkout');
    for(const path of ['dev.cmd','dev','skills/gidd'])cpSync(join(repo,path),join(checkout,path),{recursive:true});
    const cmd=join(process.env.SystemRoot || process.env.SYSTEMROOT,'System32/cmd.exe');
    const invoke=tool=>run(cmd,['/d','/s','/c',`""${join(checkout,'dev.cmd')}" .setup ${tool}"`],{windowsVerbatimArguments:true,env:{PATH:''}});
    const rejected=invoke('gh');assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/tools\.ensure/);
    assert.equal(existsSync(toolsRoot(f.root)),false);
    for(const tool of ['unknown','bun extra','node extra'])assert.notEqual(invoke(tool).status,0);
  } finally {f.dispose();}
});

test('dev.cmd bun/node forwards argv, stdin, cwd and exit code using the selected runtime', { timeout: 60000 }, () => {
  const f = fixture();
  try {
    const checkout = join(f.root, '开发 repo & spaces');
    for (const path of ['dev.cmd','dev','skills/gidd/scripts.powershell','skills/gidd/scripts.js']) cpSync(join(repo, path), join(checkout, path), { recursive: true });
    const config = join(checkout, 'skills/gidd/config.toml');
    write(config, 'schema_version = 1\n[tools]\n');
    const name = process.versions.bun ? 'bun' : 'node', other = name === 'bun' ? 'node' : 'bun';
    const script = join(f.root, 'script with spaces.mjs');
    write(script, "import {readFileSync} from 'node:fs'; console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),exe:process.execPath,input:readFileSync(0,'utf8')})); console.error('fixture stderr'); process.exit(17);");
    const entry = join(checkout, 'dev.cmd'), cmd = join(process.env.SystemRoot || process.env.SYSTEMROOT, 'System32/cmd.exe');
    const invoke = (args, input = '') => run(cmd, ['/d','/s','/c', `""${entry}" ${args}"`], {
      cwd: f.root, input, windowsVerbatimArguments: true, env: { PATH: dirname(process.execPath) },
    });
    assert.notEqual(invoke(`${other} --version`).status, 0, 'Only the selected runtime is required');
    assert.equal(existsSync(join(toolsRoot(f.root))), false);
    assert.notEqual(invoke(`${name} --version`).status, 0, 'Portable mode must not use an available PATH runtime');
    assert.notEqual(invoke('sys').status, 0);
    assert.notEqual(invoke('sys unknown').status, 0);
    const result = invoke(`sys ${name} "${script}" "two words" "" --Argument --help "tail\\\\" - "a & b"`, 'stdin fixture');
    assert.equal(result.status, 17, result.stderr);
    const output = json(result);
    assert.deepEqual(output.args, ['two words', '', '--Argument', '--help', 'tail\\', '-', 'a & b']);
    assert.equal(statSync(output.cwd, { bigint: true }).ino, statSync(f.root, { bigint: true }).ino);
    assert.equal(output.input, 'stdin fixture');
    assert.match(result.stderr, /fixture stderr/);
    assert.equal(existsSync(join(toolsRoot(f.root))), false, 'Forwarding must not install');
    const evaluated = ok(invoke(`sys ${name} -e "console.log('evaluation works')"`));
    assert.match(evaluated.stdout, /evaluation works/);
    const inputScript = "console.log('stdin script works'); process.exit(19);";
    const systemInput = invoke(`sys ${name} -`, inputScript);
    assert.equal(systemInput.status, 19, systemInput.stderr);
    assert.match(systemInput.stdout, /stdin script works/);
    // A real managed executable wins over the same runtime on PATH.
    const managed = join(toolsRoot(f.root), `${name}/${name}.exe`);
    stub(process.execPath, managed, undefined, true);
    const managedInput = invoke(`${name} -`, inputScript);
    assert.equal(managedInput.status, 19, managedInput.stderr);
    assert.match(managedInput.stdout, /stdin script works/);
    const selected = json(invoke(`${name} "${script}"`));
    assert.equal(statSync(selected.exe, { bigint: true }).ino, statSync(managed, { bigint: true }).ino);
    const system = json(invoke(`sys ${name} "${script}" --system sys`));
    assert.equal(statSync(system.exe, { bigint: true }).ino, statSync(process.execPath, { bigint: true }).ino);
    assert.deepEqual(system.args, ['--system', 'sys'], 'Only the command prefix selects the runtime source');
    const missingSystem = run(cmd, ['/d','/s','/c', `""${entry}" sys ${name} --version"`], {
      cwd: f.root, windowsVerbatimArguments: true, env: { PATH: '' },
    });
    assert.notEqual(missingSystem.status, 0, 'System mode must not fall back to the valid portable runtime');
    const extra = join(dirname(managed), 'unexpected.txt'); write(extra, 'keep this file');
    assert.notEqual(invoke(`${name} --version`).status, 0, 'Damaged managed storage must not fall back to PATH');
    assert.equal(readFileSync(extra, 'utf8'), 'keep this file');
    assert.equal(invoke(`sys ${name} --version`).status, 0, 'System mode does not validate portable runtime integrity');
  } finally { f.dispose(); }
});
