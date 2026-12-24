// TEST ONLY: deliberately not part of the release package or shipped desktop entry.
// Real Electron and real OS safeStorage; every provider response is synthetic.
import { app, BrowserWindow, session, safeStorage } from 'electron';
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, writeSync, existsSync, realpathSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname, basename, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const E = process.env;
const currentPhase = E.AP_UI_FIXTURE_PHASE;
const validPhase = ['enter-save','restore-forget','forgotten-restart'].includes(currentPhase);
// Only fixed, machine-readable phase labels; no paths, credentials or raw errors.
// A synchronous isolated ledger is also kept because Windows GUI stdout may be absent.
let stageLedger=null,traceCount=0;
function trace(stage){
  if(!validPhase||++traceCount>64)return;
  if(stageLedger)appendFileSync(stageLedger,stage+'\n',{mode:0o600});
  try{writeSync(1,'AP_UI_STAGE '+currentPhase+' '+stage+'\n');}catch{/* optional detached stdout */}
}
trace('entry');
if (E.GITHUB_ACTIONS !== 'true' || E.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    !['darwin', 'win32'].includes(process.platform) || process.versions.electron !== '45.8.2' ||
    !validPhase || !E.RUNNER_TEMP || !E.AP_UI_FIXTURE_PROFILE || !E.AP_UI_FIXTURE_SOURCE || !E.AP_UI_FIXTURE_MANIFEST)
  throw Error('Disposable native CI fixture only');
const profile = realpathSync(E.AP_UI_FIXTURE_PROFILE);
const temp = realpathSync(E.RUNNER_TEMP);
const runDir = dirname(profile);
const rel = relative(temp, runDir);
assert(basename(profile)==='profile' && /^agentphone-integrated-vault-[A-Za-z0-9_-]+$/.test(basename(runDir))
  && rel && !rel.startsWith('..') && !isAbsolute(rel), 'Isolated runner profile required');
assert.equal(readFileSync(join(runDir,'fixture-marker.txt'),'utf8'),'disposable-vault-ui-fixture-v1');
stageLedger=join(runDir,currentPhase+'.stages');
writeFileSync(stageLedger,'entry\n',{mode:0o600,flag:'wx'});
const source = realpathSync(E.AP_UI_FIXTURE_SOURCE);
const manifest = JSON.parse(readFileSync(E.AP_UI_FIXTURE_MANIFEST,'utf8'));
const target = process.platform+'-'+process.arch;
const names = [
  'server.mjs','local-start.mjs','public/index.html','public/styles.css','public/app.js','public/settings.js','public/brand-mark.svg',
  'desktop/electron/main.mjs','desktop/electron/vault.mjs','desktop/electron/policy.mjs','desktop/electron/outbound.cjs'
];
const sha = input=>createHash('sha256').update(input).digest('hex');
assert.deepEqual(Object.keys(manifest.appSourceSHA256).sort(), [...names].sort());
assert.equal(manifest.target,target);assert.equal(manifest.version,'1.2.0');
for(const name of names)assert.equal(sha(readFileSync(join(source,name))),manifest.appSourceSHA256[name],'Candidate source mismatch: '+name);
trace('source-verified');
// Set native identity and both storage paths synchronously before asynchronous
// imports can yield to app.ready; never initialize a real/default user profile.
app.setName('AgentPhone isolated native UI fixture'); // stable across the three test-only processes
app.setPath('userData',profile);
const sessionData=join(profile,'session-data');
mkdirSync(sessionData,{mode:0o700,recursive:true});
app.setPath('sessionData',sessionData);
app.commandLine.removeSwitch('remote-debugging-port');
app.commandLine.removeSwitch('remote-debugging-pipe');
app.commandLine.removeSwitch('inspect');
app.commandLine.removeSwitch('inspect-brk');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-sync');
trace('profile-configured');

let server, win, failure='before-ready',failing=false;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// No raw input, DOM dump, upstream diagnostics or environment are printed on failure.
const fail=()=>{
  if(failing)return;failing=true;
  if(server?.listening){server.close();server.closeAllConnections();}
  try{writeSync(2,'Isolated native UI phase failed: '+currentPhase+' / '+failure+'\n');}catch{}
  app.exit(1);
};
process.on('uncaughtException',fail);
process.on('unhandledRejection',fail);

// Electron waits for ESM entry evaluation before signaling app.ready. Do not
// top-level await app.whenReady(); register a callback and let this entry finish.
async function run(){
  trace('ready');
  const { createApp } = await import(pathToFileURL(join(source,'server.mjs')).href);
  const { createCredentialVault } = await import(pathToFileURL(join(source,'desktop/electron/vault.mjs')).href);
  const { allowRequest } = await import(pathToFileURL(join(source,'desktop/electron/policy.mjs')).href);
  trace('source-imported');
  assert.equal(realpathSync(app.getPath('userData')),profile);
  failure='vault-initial';
  trace('vault-probe-start');
  const nativeVault=await createCredentialVault({directory:profile,safeStorage});
  trace('vault-probe-returned');
  // Passive tracing only: preserve native API results and errors unchanged.
  const tracedAsync=(name,operation)=>async(...args)=>{trace(name+'-start');const result=await operation(...args);trace(name+'-ok');return result;};
  const tracedSync=(name,operation)=>(...args)=>{trace(name+'-start');const result=operation(...args);trace(name+'-ok');return result;};
  const vault={...nativeVault,refreshAvailability:tracedAsync('reprobe',nativeVault.refreshAvailability),
    seal:tracedAsync('seal',nativeVault.seal),put:tracedSync('write',nativeVault.put),
    read:tracedAsync('read',nativeVault.read),forget:tracedSync('forget',nativeVault.forget)};
  const sealed=join(profile,'credentials','agentphone-v1.bin');
  const hasSaved=currentPhase==='restore-forget';
  assert.deepEqual(vault.state(),{available:true,saved:hasSaved},'Native secure store unavailable or wrong initial state');
  assert.equal(existsSync(sealed),hasSaved);
  trace('vault-state-ok');
  // Synthetic canary is generated only in the entering process, never placed in
  // a command line, environment, local file or public receipt. Next processes
  // receive only its SHA-256 to match the exact login in the in-process provider.
  const canary=currentPhase==='enter-save'?'invalid-ci-ui-'+randomBytes(32).toString('hex'):null;
  const expectedHash=canary?sha(canary):E.AP_UI_FIXTURE_EXPECTED_SHA;
  assert.match(expectedHash??'',/^[a-f0-9]{64}$/);
  const cap=randomBytes(32).toString('hex');
  const calls=[],violations=[];
  const numberPath='/v1/numbers', syntheticId='ci_line_001';
  function syntheticProvider(input, options) {
    // This interception is the existing server.mjs fetchImpl seam. No socket,
    // DNS rewrite, hosts file, redirect, certificate or real external request.
    const url=new URL(input);
    const auth=options?.headers?.Authorization;
    const isExpected=typeof auth==='string'&&auth.startsWith('Bearer ')&&sha(auth.slice(7))===expectedHash;
    if(currentPhase==='forgotten-restart'||!isExpected||url.origin!=='https://api.agentphone.ai'||
       options.method!=='GET'||options.body||options.headers['X-Sub-Account-Id']){
      violations.push('unapproved provider operation');throw Error('fixture violation');
    }
    calls.push(url.pathname);
    if(url.pathname===numberPath)return Response.json({data:[{id:syntheticId,phoneNumber:'+12025550112',status:'active',type:'local'}]});
    if(url.pathname==='/v1/usage')return Response.json({stats:{messagesLast30d:0,callsLast30d:0},numbers:{used:1,limit:1,remaining:0}});
    if([numberPath+'/'+syntheticId+'/messages',numberPath+'/'+syntheticId+'/calls'].includes(url.pathname))return Response.json({data:[]});
    violations.push('unexpected route');throw Error('fixture violation');
  }
  failure='loopback';
  trace('loopback-start');
  server=createApp({desktopSession:cap,credentialVault:vault,fetchImpl:syntheticProvider});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  assert.equal(server.address().address,'127.0.0.1');
  const origin='http://127.0.0.1:'+server.address().port;
  trace('loopback-ready');
  // Real Chromium renderer, original source/isolated preload/network policy;
  // no bridge for fixture actions, no devtools/CDP, no prod main modification.
  session.defaultSession.webRequest.onBeforeRequest((_d,reply)=>reply({cancel:true}));
  const partition=session.fromPartition('agentphone-ui-fixture-'+randomBytes(16).toString('hex'));
  await partition.setProxy({mode:'direct'});
  partition.webRequest.onBeforeRequest((details,reply)=>reply({cancel:!allowRequest(details,origin)}));
  partition.setPermissionCheckHandler(()=>false);
  partition.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
  partition.setDisplayMediaRequestHandler((_request,reply)=>reply(null));
  partition.on('will-download',event=>event.preventDefault());
  failure='renderer';
  trace('renderer-start');
  win=new BrowserWindow({title:'AgentPhone disposable CI fixture',width:1360,height:900,show:true,webPreferences:{
    session:partition,contextIsolation:true,sandbox:true,nodeIntegration:false,nodeIntegrationInWorker:false,
    nodeIntegrationInSubFrames:false,webSecurity:true,allowRunningInsecureContent:false,devTools:false,webviewTag:false,
    navigateOnDragDrop:false,preload:join(source,'desktop/electron/outbound.cjs')
  }});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  for(const event of ['will-attach-webview','will-redirect','will-navigate','will-frame-navigate'])
    win.webContents.on(event,e=>e.preventDefault());
  win.webContents.on('render-process-gone',fail);
  let closingNormally=false;
  win.on('closed',()=>{if(!closingNormally)fail();});
  await win.loadURL(origin+'/#session='+cap);
  trace('renderer-ready');
  const ui=sourceCode=>win.webContents.executeJavaScript(sourceCode);
  const visible=id=>`(!document.getElementById(${JSON.stringify(id)}).hidden)`;
  const enabled=id=>`(!document.getElementById(${JSON.stringify(id)}).disabled)`;
  const value=id=>`document.getElementById(${JSON.stringify(id)}).value`;
  const text=id=>`document.getElementById(${JSON.stringify(id)}).textContent`;
  const checked=id=>`document.getElementById(${JSON.stringify(id)}).checked`;
  const mode=v=>`document.getElementById('mode').dataset.mode===${JSON.stringify(v)}`;
  async function waitFor(condition,timeout=25000){
    const until=Date.now()+timeout;
    while(Date.now()<until){
      if(await ui(`Boolean(${condition})`))return;
      await sleep(100);
    }
    throw Error('UI condition timeout');
  }
  const setup=`${mode('setup')} && ${visible('connect-panel')} && ${enabled('api-key')} && ${enabled('connect-submit')} && ${value('api-key')}==='' `;
  const live=`${mode('live')} && !${visible('connect-panel')} && ${visible('account')} && ${enabled('account')} && ${value('api-key')}==='' && ${text('account')}.includes('忘记') && document.querySelectorAll('.number-card').length===1`;
  function assertReadRoutes(){
    assert.equal(violations.length,0);
    assert.ok(calls.filter(path=>path===numberPath).length>=2); // validate credential + populate actual renderer
    assert.ok(calls.includes('/v1/usage'));
    assert.ok(calls.includes(numberPath+'/'+syntheticId+'/messages'));
    assert.ok(calls.includes(numberPath+'/'+syntheticId+'/calls'));
  }
  if(currentPhase==='enter-save'){
    failure='initial UI and save';
    trace('ui-save-wait');
    await waitFor(`(${setup}) && ${enabled('remember-key')} && ${checked('remember-key')}`);
    assert.equal(calls.length,0);
    await ui(`(()=>{const field=document.getElementById('api-key');field.focus();field.value=${JSON.stringify(canary)};field.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('connect-submit').click();return true})()`);
    await waitFor(`(${live}) && ${text('context')}.includes('已在本机安全记住')`);
    assertReadRoutes();
    assert.deepEqual(vault.state(),{available:true,saved:true});
    const blob=readFileSync(sealed);
    assert.ok(blob.length>0 && blob.length<=32768 && !blob.includes(Buffer.from(canary)),'Plaintext or invalid sealed file');
    assert.equal(await ui(`document.body.textContent.includes(${JSON.stringify(canary)})`),false);
    trace('ui-save-ok');
  }else if(currentPhase==='restore-forget'){
    failure='native restart and automatic UI restore';
    trace('ui-restore-wait');
    // No UI action until original renderer autonomously shows its verified data.
    // Fixture knows only the hash. The key can only come from native saved storage.
    await waitFor(`(${live}) && ${text('context')}.includes('已使用本机密钥重新连接')`);
    assertReadRoutes();
    assert.deepEqual(vault.state(),{available:true,saved:true});
    trace('ui-restore-ok');
    failure='forget using current original UI button';
    trace('ui-forget-wait');
    const before=calls.length;
    await ui("document.getElementById('account').click();true");
    await waitFor(`(${setup}) && !${visible('forget-saved')} && ${text('connect-error')}.includes('未保留此密钥')`);
    assert.deepEqual(vault.state(),{available:true,saved:false});
    assert.equal(existsSync(sealed),false);
    assert.equal(calls.length,before);
    trace('ui-forget-ok');
  }else{
    failure='cold restart after forget';
    trace('ui-absent-wait');
    await waitFor(`(${setup}) && !${visible('forget-saved')} && !${visible('restore-saved')} && ${enabled('remember-key')}`);
    await sleep(2000); // boot/reconcile and focus effects must settle without provider access
    await waitFor(setup);
    assert.equal(calls.length,0);
    assert.equal(existsSync(sealed),false);
    assert.deepEqual(vault.state(),{available:true,saved:false});
    trace('ui-absent-ok');
  }
  assert.equal(violations.length,0);
  failure='quit original UI and close server';
  trace('quit-start');
  await waitFor(`${visible('quit-app')} && ${enabled('quit-app')}`);
  const stopped=once(server,'close');
  await ui("document.getElementById('quit-app').click();true");
  // The app has no generic debug bridge. This is test-only process lifecycle,
  // after the original renderer sent /api/quit and closed the server.
  await Promise.race([stopped,sleep(15000).then(()=>{throw Error('Quit timeout')})]);
  assert.equal(server.listening,false);
  assert.equal(violations.length,0);
  assert.equal(existsSync(sealed),currentPhase==='enter-save');
  closingNormally=true;
  writeFileSync(join(runDir,currentPhase+'.json'),JSON.stringify({
    phase:currentPhase,pid:process.pid,target,providerReadCount:calls.length,providerViolations:violations.length,
    localServerClosed:true,ciphertextPresent:existsSync(sealed),sourceHashes:11,
    ...(canary?{syntheticComparisonDigest:expectedHash}:{})
  }),{mode:0o600,flag:'wx'});
  trace('quit-ok');
  app.quit();
}
try{
  assert.equal(app.requestSingleInstanceLock(),true,'Test profile already running');
  trace('ready-registered');
  // The Promise is handled, not awaited by the entry module.
  app.whenReady().then(run).catch(fail);
}catch{fail();}
