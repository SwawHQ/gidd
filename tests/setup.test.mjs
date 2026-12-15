import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { symlinkSync, unlinkSync } from 'node:fs';
import { toolEnvironment } from '../skills/gidd/scripts.js/shared/tools.mjs';
import { boundTools, boundExecutor, readBindings } from '../skills/gidd/scripts.js/shared/bindings.mjs';
import { prepare, diagnosis, toolsRoot, adapter as shellAdapter, assert, code, compile, copySkill, dirname, existsSync, fixture, findGit, bindFixture, bindNodeFixture, hash, installRequest, join, json, makeZip, mkdirSync, ok, ps, readFileSync, run, startAdapter as startShellAdapter, stub, until, write } from './support/helpers.mjs';

test('gh launchers preserve the caller environment and native arguments in every worktree', () => {
  const f=fixture();
  try {
    const git=findGit(), gh=compile(f.root,'wrapper-gh.cs'), root=toolsRoot(f.root);
    bindFixture(f.root,{git,gh});
    const prepare=()=>shellAdapter(f.root,{action:'prepare',repositoryRoot:f.root,names:['gh']},{env:{PATH:''}});
    ok(prepare());
    const link=join(root,'gh.link.cmd'), cmd=join(process.env.SystemRoot || process.env.SYSTEMROOT,'System32/cmd.exe');
    const skill=join(f.root,'installed skill'); copySkill(skill);
    bindNodeFixture(f.root);
    const target=join(f.root,'仓库 😀 %UNCHANGED% ! & (A)'), sub=join(target,'sub'), worktree=join(f.root,'工作树 😀 ! & B');
    mkdirSync(target); mkdirSync(sub);
    const gitEnv={GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_NOSYSTEM:'1'};
    const native=(args)=>ok(run(git,['-C',target,...args],{env:gitEnv}));
    native(['init','--quiet']);
    native(['-c','user.name=Fixture','-c','user.email=fixture@example.test','-c','commit.gpgsign=false','commit','--allow-empty','-m','fixture']);
    native(['worktree','add','--detach',worktree]);
    const decode=result=>result.stdout.trim().split(/\r?\n/).map(row=>{
      const i=row.indexOf('='); return [row.slice(0,i),Buffer.from(row.slice(i+1),'base64').toString('utf8')];
    });
    const invoke=(cwd,env={},raw='--test-profile --repo other/project "" "two words" "a & b" "!literal!" "中文 😀" "a\\\"b" "-?"')=>{
      const results=[link,join(skill,'gidd.cmd')].map(entry=>{
        const result=run(cmd,['/d','/s','/c',`""${entry}" ${entry===link?'':'gh '}${raw}"`],{windowsVerbatimArguments:true,cwd,input:'native stdin 中文',env:{...gitEnv,PATH:'',GH_CONFIG_DIR:'',GH_TOKEN:'fixture-explicit',GITHUB_TOKEN:'fixture-github',GH_ENTERPRISE_TOKEN:'fixture-enterprise',GITHUB_ENTERPRISE_TOKEN:'fixture-enterprise-github',GH_PROMPT_DISABLED:'caller',GH_EDITOR:'caller editor',...env}});
        assert.equal(result.status,23,JSON.stringify(result)); assert.equal(result.stderr,'native stderr\n');
        return decode(result);
      });
      assert.deepEqual(results[1],results[0]); return results[0];
    };
    assert.equal(Object.fromEntries(invoke(target)).GH_CONFIG_DIR,'');
    assert.equal(existsSync(target+'.gidd'),false,'Tool forwarding must not initialize storage');
    write(join(target+'.gidd','gh/hosts.yml'),'unused profile');
    for(const cwd of [target,sub,worktree]) {
      const rows=invoke(cwd), values=Object.fromEntries(rows);
      assert.equal(values.GH_CONFIG_DIR,'');
      assert.deepEqual(rows.filter(([key])=>key==='arg').map(([,value])=>value),['--test-profile','--repo','other/project','','two words','a & b','!literal!','中文 😀','a"b','-?']);
      assert.equal(values.cwd,cwd); assert.equal(values.input,'native stdin 中文');
      assert.equal(values.GH_TOKEN,'fixture-explicit'); assert.equal(values.GITHUB_TOKEN,'fixture-github');
      assert.equal(values.GH_ENTERPRISE_TOKEN,'fixture-enterprise'); assert.equal(values.GITHUB_ENTERPRISE_TOKEN,'fixture-enterprise-github');
      assert.equal(values.GH_PROMPT_DISABLED,'caller'); assert.equal(values.GH_EDITOR,'caller editor');
    }
    const explicit=join(f.root,'explicit missing profile');
    assert.equal(Object.fromEntries(invoke(target,{GH_CONFIG_DIR:explicit})).GH_CONFIG_DIR,explicit);
    assert.equal(Object.fromEntries(invoke(f.root)).GH_CONFIG_DIR,'');
    assert.equal(existsSync(join(root,'gh.link.ps1')),false);
    assert.doesNotMatch(readFileSync(link,'utf8'),/powershell|GH_CONFIG_DIR/i);
    ok(shellAdapter(f.root,{action:'prepare',repositoryRoot:f.root,names:['gh'],checkOnly:true},{env:{PATH:''}}));
  } finally {f.dispose();}
});

test('gh launcher discovers bound Git with empty PATH and refreshes after Git rebinding', () => {
  const f=fixture();
  try {
    const exe=compile(f.root), root=toolsRoot(f.root), gh=join(f.root,'gh-bin/gh.exe');stub(exe,gh);
    const invoke=(name,path,checkOnly=false)=>shellAdapter(f.root,{action:'prepare',repositoryRoot:f.root,names:[name],checkOnly},{env:{PATH:path}});
    ok(invoke('gh',dirname(gh)));
    assert.equal(readBindings(root).tools.git,undefined,'Preparing gh alone does not prepare Git');
    const link=join(root,'gh.link.cmd'), initial=readFileSync(link,'utf8');
    const log=join(f.root,'probe.log'), cmd=join(process.env.SystemRoot || process.env.SYSTEMROOT,'System32/cmd.exe');
    let previousGit;
    for (const directory of ['git first %GIDD_TEST_EXPAND% ! & bin','Git 中文 %GIDD_TEST_EXPAND% ! & bin']) {
      const git=join(f.root,directory,'git.exe');stub(exe,git);
      if(previousGit) unlinkSync(previousGit);
      ok(invoke('git',dirname(git)));
      ok(invoke('gh','',true));ok(invoke('git','',true));
      write(log,'');
      const result=run(cmd,['/d','/s','/c',`""${link}" --test-git "two words" "a & b" "!literal!""`],{
        windowsVerbatimArguments:true,input:'forwarded stdin',env:{PATH:'',GIT_EXEC_PATH:'invalid inherited path',GIDD_TEST_EXPAND:'unexpected',GIDD_TEST_PROBE_LOG:log}});
      assert.equal(result.status,23,JSON.stringify(result));
      assert.match(result.stdout,/--test-git\r?\ntwo words\r?\na & b\r?\n!literal!\r?\nGIT_EXEC_PATH=\r?\nforwarded stdin/);
      assert.match(result.stdout,/git version/);
      const calls=readFileSync(log,'utf8').trim().split(/\r?\n/);
      assert.equal(calls.length,2,'Only gh and the Git command it requested should run');
      assert.equal(hash(calls.at(-1)),hash(git));
      if(previousGit) assert.ok(!calls.includes(previousGit));
      previousGit=git;
    }
    // Model a process stopping after the JSON commit but before launcher refresh.
    write(link,initial);
    assert.equal(invoke('git','',true).status,1);
    assert.equal(invoke('gh','',true).status,1);
    ok(invoke('git',''));ok(invoke('gh','',true));
    assert.notEqual(readFileSync(link,'utf8'),initial);
  } finally {f.dispose();}
});

for (const name of ['gh', 'git']) test(`bootstrap ${name} bindings and repair survive interruption without overwriting unknown files`, {timeout:120000}, async()=>{
  const f=fixture();
  try {
    const exe=compile(f.root),license=join(f.root,'LICENSE');write(license,'upstream license');
    const root=join(f.root,name+'-storage'),archive=join(f.root,name+'.zip');
    const entries=name==='gh'?[{name:'bin/gh.exe',source:exe},{name:'LICENSE',source:license}]:
      [{name:'cmd/git.exe',source:exe},{name:'mingw64/bin/git.exe',source:exe},{name:'LICENSE.txt',source:license}];
    makeZip(archive,entries);
    const url=name==='gh'?'https://github.com/cli/cli/releases/download/v2.98.0/gh_2.98.0_windows_amd64.zip':
      'https://github.com/git-for-windows/git/releases/download/v2.55.0.windows.5/MinGit-2.55.0.5-64-bit.zip';
    const responses=name==='gh'?{
      'https://api.github.com/repos/cli/cli/releases/latest':JSON.stringify({tag_name:'v2.98.0'}),
      'https://github.com/cli/cli/releases/download/v2.98.0/gh_2.98.0_checksums.txt':hash(archive)+'  gh_2.98.0_windows_amd64.zip',
    }:{'https://api.github.com/repos/git-for-windows/git/releases/latest':JSON.stringify({tag_name:'v2.55.0.windows.5',
      assets:[{name:'MinGit-2.55.0.5-64-bit.zip',size:readFileSync(archive).length,digest:'sha256:'+hash(archive),browser_download_url:url}]})};
    const request={action:'prepare',repositoryRoot:f.root,root,names:[name],responses,downloads:{[url]:archive}};
    const invoke=patch=>shellAdapter(f.root,{...request,...patch},{env:{PATH:''}});
    assert.equal(json(ok(invoke())).tools[0].action,'installed');
    const executable=readBindings(root).tools[name].path,record=join(root,name,'install.json');
    const first=hash(record);
    assert.equal(json(ok(invoke({responses:{},downloads:{}}))).tools[0].binding_action,'reused');
    assert.equal(hash(record),first);
    assert.equal(json(ok(invoke({checkOnly:true,responses:{},downloads:{}}))).status,'ready');
    assert.equal(invoke({force:true,responses:{},downloads:{}}).status,1);
    assert.equal(hash(record),first,'Failed force preparation preserves the healthy installation');
    assert.equal(json(ok(invoke({force:true,publicReport:true}))).tools[0].action,'reinstalled');
    assert.notEqual(hash(record),first,'Force replaces even a healthy same-version installation');
    const external=join(f.root,'external-'+name,name+'.exe');stub(exe,external);
    const externalHash=hash(external),fresh=join(f.root,name+'-forced-storage');
    const forced=json(ok(shellAdapter(f.root,{...request,root:fresh,force:true},{env:{PATH:dirname(external)}})));
    assert.equal(forced.tools[0].action,'installed');assert.equal(readBindings(fresh).tools[name].source,'managed');
    assert.equal(hash(external),externalHash,'Force never modifies an external executable');
    for(const phase of ['extracted','backed_up','published','bound']) {
      write(executable,'damaged');
      const oldBinding=hash(join(root,'tool-bindings.json'));
      const killed=await startShellAdapter(f.root,{...request,stopAt:phase},{env:{PATH:''}}).result;
      assert.notEqual(killed.status,0);
      const afterCrash=hash(join(root,'tool-bindings.json'));
      assert.equal(afterCrash===oldBinding,phase!=='bound');
      const backup=join(root,'.cache','previous-'+name);
      assert.equal(existsSync(backup),phase!=='extracted');
      const readonly=invoke({checkOnly:true,responses:{},downloads:{}});
      assert.equal(readonly.status,1);assert.equal(hash(join(root,'tool-bindings.json')),afterCrash);
      const recovered=json(ok(invoke(phase==='bound'?{responses:{},downloads:{}}:{})));
      // A ready recovery already validates the managed payload and its binding.
      assert.equal(recovered.status,'ready');assert.equal(existsSync(backup),false);
      assert.notEqual(hash(record),first,'Same-version replacement has a distinct installation identity');
    }
    write(join(root,name,'user.txt'),'keep');write(executable,'damaged');
    const unknown=invoke({force:true,responses:{},downloads:{}});
    assert.equal(unknown.status,1);assert.equal(json(unknown).checks.at(-1).reason,'unknown_tool_ownership:'+name);
    assert.equal(readFileSync(join(root,name,'user.txt'),'utf8'),'keep');
  } finally {f.dispose();}
});

test('bound execution does not discover tools or revalidate installed payloads', async()=>{
  const f=fixture();
  try {
    const exe=compile(f.root),root=toolsRoot(f.root),external=join(f.root,'bound/git.exe');stub(exe,external);
    const originalPath=process.env.PATH;process.env.PATH=dirname(external);
    try {assert.equal(json(ok(shellAdapter(f.root,{action:'prepare',repositoryRoot:f.root,root,names:['git']}))).status,'ready');}
    finally {if(originalPath===undefined)delete process.env.PATH;else process.env.PATH=originalPath;}
    // An unrelated malformed tool tree is not traversed by normal binding reads.
    write(join(root,'unrelated/SKILL.md'),'not part of execution');
    const bindings=boundTools(root,['git']);assert.equal(bindings.git.path,external);
    let calls=0;
    const execute=boundExecutor(bindings,async(path,args,options)=>{
      calls++;assert.equal(path,external);assert.deepEqual(args,['status']);
      assert.ok(options.env.PATH.startsWith(dirname(external)));return {ok:false,reason:'command_failed',text:''};
    });
    assert.equal((await execute(external,['status'])).reason,'command_failed');assert.equal(calls,1);
    await assert.rejects(boundExecutor(bindings,async()=>({ok:false,reason:'process_start_failed'}))(external,['status']),/tool_binding_unusable:git/);
    write(join(root,'tool-bindings.json'),'broken');assert.throws(()=>boundTools(root),/tool_bindings_invalid/);
  } finally {f.dispose();}
});

test('download failures preserve HTTP status and retry time without exposing response text', async () => {
  const f=fixture(), reset=1791708387;
  const cases=[
    {status:503,headers:{},code:'http_error'},
    {status:403,headers:{},code:'http_error'},
    {status:403,headers:{'X-RateLimit-Remaining':'0','X-RateLimit-Reset':String(reset)},code:'http_rate_limited',retry:reset*1000},
    {status:429,headers:{'Retry-After':'120','X-RateLimit-Remaining':'0','X-RateLimit-Reset':'0'},code:'http_rate_limited',seconds:120},
    {status:429,headers:{'Retry-After':new Date(reset*1000).toUTCString()},code:'http_rate_limited',retry:reset*1000},
    {status:403,headers:{'Retry-After':'invalid','X-RateLimit-Remaining':'0','X-RateLimit-Reset':'9223372036854775807'},code:'http_rate_limited'},
  ];
  const server=createServer((request,response)=>{
    const value=cases[Number(request.url.slice(1))];
    response.writeHead(value.status,value.headers); response.end('private fixture response');
  });
  try {
    const insecure=shellAdapter(f.root,{action:'read-release',url:'http://127.0.0.1:1'},{env:{PATH:''}});
    assert.equal(insecure.status,1); assert.match(insecure.stderr,/https_required/);
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    for(const [index,value] of cases.entries()) {
      const started=Date.now();
      const result=ok(await startShellAdapter(f.root,{action:'download-failure',url:`http://127.0.0.1:${server.address().port}/${index}`},{env:{PATH:''}}).result);
      const report=json(result), details=report.native.tools[0].details;
      assert.deepEqual(details,report.runtime.details);
      assert.equal(details.code,value.code); assert.equal(details.http_status,value.status);
      if(value.retry!==undefined) assert.equal(Date.parse(details.retry_at),value.retry);
      else if(value.seconds!==undefined) {
        const retry=Date.parse(details.retry_at);
        assert.ok(retry>=started+value.seconds*1000 && retry<=Date.now()+value.seconds*1000);
      } else assert.equal(details.retry_at,undefined);
      assert.doesNotMatch(result.stdout,/private fixture|127\.0\.0\.1/);
    }
    for(const [networkStatus,code] of [['Timeout','network_timeout'],['ConnectFailure','network_error']]) {
      const report=json(ok(await startShellAdapter(f.root,{action:'download-failure',networkStatus},{env:{PATH:''}}).result));
      assert.deepEqual(report.native.tools[0].details,{code});
      assert.deepEqual(report.runtime.details,{code});
    }
  } finally { server.close(); f.dispose(); }
});

test('MinGit release selection requires the official regular ZIP and asset digest', async () => {
  for (const revision of [1,5]) {
    const name = `MinGit-2.55.0${revision === 1 ? '' : '.' + revision}-64-bit.zip`;
    const tag = `v2.55.0.windows.${revision}`;
    const asset = { name, size: 100, digest: 'sha256:' + 'a'.repeat(64),
      browser_download_url: `https://github.com/git-for-windows/git/releases/download/${tag}/${name}` };
    const release = { tag_name: tag, draft: false, prerelease: false, assets: [asset] };
    const f=fixture();
    const resolveRelease = data => shellAdapter(f.root,{action:'release',name:'git',version:'latest',source:'auto',pinnedPath:null,
      responses:{'https://api.github.com/repos/git-for-windows/git/releases/latest':JSON.stringify(data)}});
    try {
    const definition = json(ok(resolveRelease(release)));
    assert.equal(definition.archive,name); assert.equal(definition.sha256,'a'.repeat(64));
    assert.equal(definition.reported_version,`2.55.0.windows.${revision}`);
    for (const bad of [ { ...release, prerelease:true }, { ...release, assets:[] }, { ...release, assets:[asset,asset] },
      ...[{digest:null},{name:name.replace('-64-bit','-busybox-64-bit')},{browser_download_url:'https://example.invalid/git.zip'}]
        .map(change => ({...release,assets:[{...asset,...change}]})) ]) assert.notEqual(resolveRelease(bad).status,0);
    } finally { f.dispose(); }
  }
});

test('JS ZIP fixtures preserve binary and empty files through the real extractor', () => {
  const f = fixture();
  try {
    const binary = join(f.root, 'binary'), license = join(f.root, 'license'), empty = join(f.root, 'empty');
    const bytes = Buffer.from([0, 255, 1, 128, 13, 10]);
    write(binary, bytes); write(license, 'fixture license'); write(empty, '');
    const archivePath = join(f.root, 'fixture.zip'), destination = join(f.root, 'payload');
    const definitionPath = join(f.root, 'definition.json');
    makeZip(archivePath, [
      { name: 'cmd/git.exe', source: binary }, { name: 'LICENSE.txt', source: license }, { name: 'etc/empty', source: empty },
    ]);
    assert.throws(() => makeZip(archivePath, []), { code: 'EEXIST' });
    write(definitionPath, JSON.stringify({ name: 'git' })); mkdirSync(destination);
    ok(shellAdapter(f.root, { action: 'extract', archivePath, destination, definitionPath }));
    assert.deepEqual(readFileSync(join(destination, 'cmd/git.exe')), bytes);
    assert.equal(readFileSync(join(destination, 'etc/empty')).length, 0);
    assert.equal(readFileSync(join(destination, 'LICENSE.txt'), 'utf8'), 'fixture license');
  } finally { f.dispose(); }
});

test('publishing a verified runtime retries a temporary file lock and rolls back a persistent one', () => {
  const f = fixture();
  try {
    const root = toolsRoot(f.root), archive = join(f.root, 'bun.zip'), definition = join(f.root, 'bun.json');
    const entry = 'bun-windows-x64/bun.exe';
    makeZip(archive, [{ name: entry, source: compile(f.root) }]);
    write(definition, JSON.stringify({ name: 'bun', version: '1.4.2', archive: 'bun.zip', url: 'https://example.invalid/bun.zip',
      sha256: hash(archive), files: [{ entry, name: 'bun.exe' }] }));
    const request = installRequest(root, definition, f.root);
    assert.equal(json(ok(shellAdapter(f.root, { ...request, payloadLock: 'temporary' }))).action, 'installed');
    const record = join(root, 'bun/install.json'), original = hash(record);
    const locked = shellAdapter(f.root, { ...request, replace: true, payloadLock: 'persistent' });
    assert.notEqual(locked.status, 0);
    assert.equal(hash(record), original);
    assert.equal(existsSync(join(root, '.cache/previous-bun')), false);
    assert.equal(json(ok(shellAdapter(f.root, request))).action, 'reused');
  } finally { f.dispose(); }
});

test('MinGit nested installation, integrity, recovery, managed selection and external reuse', { timeout: 120000 }, async () => {
  const f = fixture();
  try {
    const exe = compile(f.root), archive = join(f.root,'git.zip'), license = join(f.root,'license'), empty = join(f.root,'empty');
    write(license,'upstream license'); write(empty,'');
    const entries = [{name:'cmd/git.exe',source:exe},{name:'ucrt64/bin/git.exe',source:exe},
      {name:'ucrt64/bin/dependency.dll',source:license},{name:'LICENSE.txt',source:license},{name:'etc/empty',source:empty}];
    makeZip(archive,entries);
    const definition = {name:'git',version:'2.55.0',reported_version:'2.55.0.windows.5',release_tag:'v2.55.0.windows.5',
      archive:'git.zip',url:'https://example.invalid/git.zip',sha256:hash(archive)};
    const definitionPath = join(f.root,'git.json'); write(definitionPath,JSON.stringify(definition));
    const root = toolsRoot(f.root), target = join(root,'git');
    const install = where => shellAdapter(f.root,installRequest(where,definitionPath,f.root));
    assert.equal(json(ok(install(root))).action,'installed');
    assert.equal(json(ok(shellAdapter(f.root,{action:'validate',root:target,name:'git'}))),true);
    assert.equal(readFileSync(join(target,'etc/empty')).length,0);
    assert.equal(JSON.parse(readFileSync(join(target,'install.json'))).schema,'gidd.install/v2');
    assert.equal(json(ok(shellAdapter(f.root,installRequest(root,definitionPath,join(f.root,'no-download'))))).action,'reused');
    assert.equal(json(ok(prepare(f.root,'git',{env:{PATH:''}}))).tools[0].action,'reused');
    assert.equal(readBindings(root).tools.git.source,'managed');
    assert.equal(readBindings(root).tools.git.path,join(target,'cmd/git.exe'));
    const doctor = json(diagnosis(f.root,{env:{PATH:''}}));
    assert.equal(doctor.checks.find(item=>item.id==='tool.git')?.details?.gidd_managed,true,JSON.stringify(doctor));
    for (const phase of ['downloaded','extracted','verified','published']) {
      const where = join(f.root,'interrupted-'+phase);
      const killed = await startShellAdapter(f.root,installRequest(where,definitionPath,f.root,phase)).result;
      assert.notEqual(killed.status,0); assert.equal(existsSync(join(where,'git')),phase==='published');
      assert.equal(json(ok(install(where))).action,phase==='published'?'reused':'installed');
      assert.equal(existsSync(join(where,'.cache/git')),false);
    }
    const dependency = join(target,'ucrt64/bin/dependency.dll'); write(dependency,'corrupt dependency');
    assert.equal(json(ok(shellAdapter(f.root,{action:'validate',root:target,name:'git'}))),false);
    assert.equal(prepare(f.root,'git',{env:{PATH:''}}).status,1);
    assert.equal(readFileSync(dependency,'utf8'),'corrupt dependency');
    const outside = join(f.root,'external'), home = join(f.root,'external-home');
    stub(exe,join(outside,'git.exe'));
    assert.deepEqual(json(ok(prepare(f.root,'git',{env:{PATH:outside,USERPROFILE:home}}))).tools,
      [{name:'git',action:'reused',path:join(outside,'git.exe'),binding_action:'published'}]);
    assert.equal(existsSync(join(toolsRoot(home),'tool-bindings.json')),true);
    for (const required of ['cmd/git.exe','LICENSE.txt']) {
      const archivePath=join(f.root,'missing-'+required.replace(/\W/g,'_')+'.zip'), destination=archivePath+'.payload';
      makeZip(archivePath,entries.filter(entry=>entry.name!==required)); mkdirSync(destination);
      assert.match(shellAdapter(f.root,{action:'extract',archivePath,destination,definitionPath}).stderr,/missing_git_payload/);
    }
    for (const name of ['../escape','cmd/GIT.exe','cmd/CON.exe','etc/config.toml']) {
      const bad = join(f.root,'bad-'+name.replace(/\W/g,'_')+'.zip'), destination = join(f.root,'bad-'+name.replace(/\W/g,'_'));
      makeZip(bad,[...entries,{name,source:license}]); mkdirSync(destination);
      assert.notEqual(shellAdapter(f.root,{action:'extract',archivePath:bad,destination,definitionPath}).status,0);
    }
    const linked = Buffer.from(readFileSync(archive));
    const central = linked.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
    linked.writeUInt32LE(0xa1ff0000,central+38);
    const linkedDestination=join(f.root,'zip-link'); mkdirSync(linkedDestination);
    const linkedArchive=join(f.root,'linked.zip');write(linkedArchive,linked);
    assert.match(shellAdapter(f.root,{action:'extract',archivePath:linkedArchive,destination:linkedDestination,definitionPath}).stderr,/unsupported_zip_entry_type/);
    const badHash = {...definition,sha256:'0'.repeat(64)}; write(definitionPath,JSON.stringify(badHash));
    assert.match(install(join(f.root,'bad-hash')).stderr,/download_hash_mismatch/);
    write(definitionPath,JSON.stringify({...definition,reported_version:'2.55.0.windows.1'}));
    assert.match(install(join(f.root,'bad-version')).stderr,/installed_version_mismatch/);
    write(join(f.root,'unknown/git/user.txt'),'keep');
    assert.match(install(join(f.root,'unknown')).stderr,/occupied_or_invalid_target:git/);
    assert.equal(readFileSync(join(f.root,'unknown/git/user.txt'),'utf8'),'keep');
  } finally { f.dispose(); }
});

test('Git and gh share selected PATH without changing the parent environment', async () => {
  const f = fixture();
  try {
    const git=join(f.root,'git/cmd/git.exe'), gh=join(f.root,'gh.exe');
    const original={Path:'external',GIT_EXEC_PATH:'another-git',git_template_dir:'another-template',KEEP:'value'};
    const env=toolEnvironment(git,original);
    assert.equal(env.PATH,dirname(git)+';external'); assert.equal(env.KEEP,'value');
    assert.equal(env.GIT_EXEC_PATH,undefined); assert.equal(env.git_template_dir,'another-template');
    assert.equal(original.Path,'external'); assert.equal(original.GIT_EXEC_PATH,'another-git');
    const calls=[];
    const execute = boundExecutor({git:{path:git},gh:{path:gh}},async (exe,args,options)=>{
      calls.push({exe,env:options.env});
      assert.ok(options.env.PATH.startsWith(dirname(git)));
      return {ok:false,reason:'test_unavailable',text:''};
    });
    await execute(git,['--version']); await execute(gh,['--version']);
    assert.equal(calls[0].env,calls[1].env);
    assert.deepEqual(calls.map(c=>c.exe),[git,gh]);
  } finally {f.dispose();}
});

test('Native installers exclude each other and reclaim a killed owner', { timeout: 60000 }, async () => {
  const f = fixture();
  try {
    const exe = compile(f.root), archive = join(f.root,'bun.zip'), definitionPath = join(f.root,'definition.json');
    makeZip(archive,[{ name: 'bun/bun.exe', source: exe }]);
    write(definitionPath,JSON.stringify({ name: 'bun', version: '1.4.2', archive: 'bun.zip', url: 'https://fixture.invalid/bun.zip', sha256: hash(archive), files: [{ entry: 'bun/bun.exe', name: 'bun.exe' }], supplements: [] }));
    {
      const root = join(f.root,'native-lock'), requestData = installRequest(root,definitionPath,f.root);
      const owner = startShellAdapter(f.root,{ ...requestData, stopAt: 'locked' });
      try {
        await until(() => existsSync(owner.marker));
        const competing = shellAdapter(f.root,requestData);
        assert.notEqual(competing.status,0); assert.match(competing.stderr,/install_locked/);
      } finally { await owner.stop(); }
      ok(shellAdapter(f.root,requestData));
      assert.equal(existsSync(join(root,'bun/install.json')),true);
    }
    const root = join(f.root,'file-in-lock-location');
    for (const text of ['', 'unknown owner data']) {
      write(join(root,'.cache/install.lock'),text);
      assert.match(shellAdapter(f.root,{ action: 'guide', root }).stderr,/install_locked/);
      assert.equal(readFileSync(join(root,'.cache/install.lock'),'utf8'),text);
    }
  } finally { f.dispose(); }
});

test(`setup shell: install, integrity, interrupted publication, locks, preservation and reuse`, { timeout: 120000 }, async () => {
  const f = fixture();
  try {
    const exe = compile(f.root), archive = join(f.root,'bun.zip');
    makeZip(archive,[{name:'bun-windows-x64/bun.exe',source:exe}]);
    const definition = {name:'bun',version:'1.4.2',archive:'bun.zip',url:'https://example.invalid/bun.zip',sha256:hash(archive),files:[{entry:'bun-windows-x64/bun.exe',name:'bun.exe'}],supplements:[]};
    const definitionPath = join(f.root,'definition.json'); write(definitionPath,JSON.stringify(definition));
    const install = (root, path = definitionPath, archives = f.root) => shellAdapter(f.root,installRequest(root,path,archives));
    const valid = root => json(ok(shellAdapter(f.root,{action:'validate',root:join(root,'bun'),name:'bun'})));
    const tools = join(f.root,'技能 space/gidd.tools');
    ok(shellAdapter(f.root,{action:'guide',root:tools}));
    write(join(tools,'INSTALLATION.md'),'old guide'); ok(shellAdapter(f.root,{action:'guide',root:tools}));
    assert.equal(readFileSync(join(tools,'INSTALLATION.md'),'utf8'),
      readFileSync(new URL('../skills/gidd/scripts.powershell/INSTALLATION.md',import.meta.url),'utf8'));
    assert.equal(json(ok(install(tools))).action,'installed'); assert.equal(valid(tools),true);
    assert.equal(existsSync(join(tools,'.cache/bun')),false,'Successful install must remove downloads and extraction');
    assert.equal(existsSync(join(tools,'.cache/install.lock')),false,'Finished installer releases its lock');
    const recordPath=join(tools,'bun/install.json'), recordHash=hash(recordPath), recordText=readFileSync(recordPath,'utf8');
    assert.equal(json(ok(install(tools,definitionPath,join(f.root,'missing')))).action,'reused'); assert.equal(hash(recordPath),recordHash);
    const managedBin=join(tools,'bun'), managedExe=join(managedBin,'bun.exe');
    for (const [searchPath,managedPath] of [
      [managedBin,managedExe], [managedBin.replaceAll('\\','/'),managedExe.replaceAll('\\','/')],
      [managedBin+'\\..\\bun',managedExe], [managedBin.toUpperCase(),managedExe.replaceAll('\\','/')],
    ]) {
      const requestData={action:'find',name:'bun',minimum:'1.2',pattern:'^(\\d+\\.\\d+\\.\\d+)$',managedPath};
      write(recordPath,recordText);
      assert.equal(json(ok(shellAdapter(f.root,requestData,{env:{PATH:searchPath}}))).status,'ready');
      write(recordPath,'incomplete manifest');
      const check=json(ok(shellAdapter(f.root,requestData,{env:{PATH:searchPath}})));
      assert.equal(check.status,'invalid'); assert.ok(check.details.rejected.length>=2);
      assert.ok(check.details.rejected.every(x=>x.reason==='managed_integrity_failed'));
    }
    write(recordPath,recordText);
    for (const phase of ['downloaded','extracted','verified','published']) {
      const root=join(f.root,`kill-${phase}/gidd.tools`);
      const killed=await startShellAdapter(f.root,installRequest(root,definitionPath,f.root,phase)).result;
      assert.notEqual(killed.status,0); assert.equal(existsSync(join(root,'bun')),phase==='published');
      assert.equal(json(ok(install(root))).action,phase==='published'?'reused':'installed'); assert.equal(existsSync(join(root,'.cache/bun')),false);
    }
    const concurrent=join(f.root,'concurrent/gidd.tools');
    const owner=startShellAdapter(f.root,installRequest(concurrent,definitionPath,f.root,'locked'));
    try {
      await until(()=>existsSync(owner.marker));
      assert.equal(existsSync(join(concurrent,'.cache/install.lock')),true);
      const other=await startShellAdapter(f.root,installRequest(concurrent,definitionPath,f.root)).result;
      assert.notEqual(other.status,0); assert.match(other.stderr,/install_locked/);
    } finally { await owner.stop(); }
    ok(install(concurrent));
    const partial=join(f.root,'partial/gidd.tools');
    write(join(partial,'.cache/bun/download.part'),'truncated download'); write(join(partial,'.cache/bun/payload/bun.exe'),'partial extraction');
    ok(install(partial)); assert.equal(valid(partial),true);
    write(managedExe,'corrupted'); const corruptHash=hash(managedExe);
    assert.notEqual(install(tools).status,0); assert.equal(hash(managedExe),corruptHash);
    const rejected=json(ok(shellAdapter(f.root,{action:'find',name:'bun',minimum:'1.2',pattern:'^(\\d+\\.\\d+\\.\\d+)$',managedPath:managedExe},{env:{PATH:''}})));
    assert.equal(rejected.details.rejected.at(-1).reason,'managed_integrity_failed');
    const unknown=join(f.root,'unknown/gidd.tools'); write(join(unknown,'bun/user.txt'),'keep');
    assert.notEqual(install(unknown).status,0); assert.equal(readFileSync(join(unknown,'bun/user.txt'),'utf8'),'keep');
    const pair=join(f.root,'pair/gidd.tools'); ok(install(pair));
    const ghPath=join(f.root,'gh.json'); write(ghPath,JSON.stringify({...definition,name:'gh',archive:'absent-gh.zip',version:'2.98.0'}));
    assert.notEqual(install(pair,ghPath).status,0); assert.equal(valid(pair),true); assert.equal(existsSync(join(pair,'gh')),false);
    for (const scenario of ['hash','zip','traversal','version']) {
      const bad=structuredClone(definition), root=join(f.root,`${scenario}/gidd.tools`);
      if (scenario==='hash') bad.sha256='0'.repeat(64);
      if (scenario==='zip') { bad.archive='broken.zip'; write(join(f.root,bad.archive),'not zip'); bad.sha256=hash(join(f.root,bad.archive)); }
      if (scenario==='traversal') { bad.archive='traversal.zip'; makeZip(join(f.root,bad.archive),[{name:'../escape.exe',source:exe}]); bad.sha256=hash(join(f.root,bad.archive)); }
      if (scenario==='version') bad.version='1.9.9';
      const path=join(f.root,`${scenario}.json`); write(path,JSON.stringify(bad));
      assert.notEqual(install(root,path).status,0); assert.equal(existsSync(join(root,'bun')),false);
    }
    const outside=join(f.root,'outside'); write(join(outside,'keep.txt'),'keep');
    const linked=join(f.root,'linked'), stage=join(f.root,'junction-stage/gidd.tools/.cache/bun');
    const cacheTools=join(f.root,'junction-cache/gidd.tools'), cache=join(cacheTools,'.cache');
    mkdirSync(cacheTools,{recursive:true}); symlinkSync(outside,cache,'junction');
    mkdirSync(dirname(stage),{recursive:true}); symlinkSync(outside,linked,'junction'); symlinkSync(outside,stage,'junction');
    try {
      assert.notEqual(install(join(linked,'gidd.tools')).status,0);
      assert.notEqual(install(cacheTools).status,0,'Lock creation must reject a redirected cache directory');
      assert.equal(existsSync(join(outside,'install.lock')),false);
      assert.notEqual(shellAdapter(f.root,{action:'stage',root:join(f.root,'junction-stage/gidd.tools'),name:'bun'}).status,0);
      assert.equal(readFileSync(join(outside,'keep.txt'),'utf8'),'keep');
    } finally { unlinkSync(linked); unlinkSync(stage); unlinkSync(cache); }
    const external=join(f.root,'external'); stub(exe,join(external,'gh.exe'));
    const home=join(f.root,'gh-home');
    for (const existing of [false,true]) {
      if (existing) mkdirSync(toolsRoot(home),{recursive:true});
      const report=json(ok(prepare(f.root,'gh',{env:{PATH:external,USERPROFILE:home}})));
      assert.equal(report.status,'ready');
      assert.deepEqual(report.tools,[{ name:'gh', action:'reused', path:join(external,'gh.exe'), binding_action:existing?'reused':'published' }]);
      assert.equal(existsSync(join(toolsRoot(home),'tool-bindings.json')),true);
    }
  } finally { f.dispose(); }
});

test(`setup shell: Node archive version, integrity and reuse without downloads`, { timeout: 120000 }, () => {
  const f=fixture();
  try {
    const exe=compile(f.root), archive=join(f.root,'node.zip'), root=join(f.root,'node-storage');
    makeZip(archive,[{name:'node/node.exe',source:exe}]);
    const definition={name:'node',version:'24.19.0',archive:'node.zip',url:'https://example.invalid/node.zip',sha256:hash(archive),files:[{entry:'node/node.exe',name:'node.exe'}],supplements:[]};
    const path=join(f.root,'node.json'); write(path,JSON.stringify(definition));
    assert.equal(json(ok(shellAdapter(f.root,installRequest(root,path,f.root)))).action,'installed');
    assert.equal(existsSync(join(root,'.cache/node')),false);
    assert.equal(json(ok(shellAdapter(f.root,installRequest(root,path,join(f.root,'missing'))))).action,'reused');
    write(path,JSON.stringify({...definition,version:'24.1.0'}));
    const installedHash=hash(join(root,'node/node.exe'));
    assert.match(shellAdapter(f.root,installRequest(root,path,f.root)).stderr,/installed_version_conflict/);
    assert.equal(hash(join(root,'node/node.exe')),installedHash);
    assert.match(shellAdapter(f.root,installRequest(join(f.root,'wrong-version'),path,f.root)).stderr,/installed_version_mismatch/);
    write(join(root,'node/node.exe'),'corrupt');
    assert.match(shellAdapter(f.root,installRequest(root,path,f.root)).stderr,/occupied_or_invalid_target/);
  } finally { f.dispose(); }
});
