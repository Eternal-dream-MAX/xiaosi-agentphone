import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';
import { createApp } from '../server.mjs';
import { createCredentialVault } from '../desktop/electron/vault.mjs';

// Purely synthetic OS fixture. These tests are not macOS Keychain/Windows DPAPI certification.
const keyA='fictional_key_A', keyB='fictional_key_B';
function vaultFixture(t,platform=process.platform==='win32'?'win32':'darwin'){
  const directory=fs.mkdtempSync(join(tmpdir(),'ap-synthetic-vault-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const saved=new Map();let ready=true;
  const counts={probe:0,encrypt:0,decrypt:0};
  const os={
    async isAsyncEncryptionAvailable(){counts.probe++;return ready;},
    async encryptStringAsync(value){counts.encrypt++;const token=randomUUID();saved.set(token,value);return Buffer.from(token);},
    async decryptStringAsync(blob){counts.decrypt++;const result=saved.get(blob.toString());if(!result)throw Error('invalid fixture');return {result,shouldReEncrypt:false};}
  };
  const make=()=>createCredentialVault({directory,safeStorage:os,platform});
  return {directory,os,counts,make,setReady:x=>{ready=x;},file:join(directory,'credentials','agentphone-v1.bin')};
}
const gate=()=>{let release;const promise=new Promise(r=>release=r);return {promise,release};};
async function boot(t,vault,options={}){
  const launch='synthetic-capability-'+randomUUID(),log=[];
  let code=200;
  const server=createApp({desktopSession:launch,credentialVault:vault, ...options,fetchImpl:async(url,opt)=>{
    log.push({route:new URL(url).pathname,method:opt.method,which:opt.headers.Authorization==='Bearer '+keyA?'A':'B'});
    assert.equal(new URL(url).origin,'https://api.agentphone.ai');
    assert.equal(opt.method,'GET','restore and settings tests never write to provider');
    return Response.json(new URL(url).pathname==='/v1/usage'?{stats:{}}:{data:[]},{status:code});
  }});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{if(server.listening){const stopped=once(server,'close');server.close();server.closeAllConnections();await stopped;}});
  const origin='http://127.0.0.1:'+server.address().port;
  async function request(method,path,input,extra={}){
    const headers={'X-AP-Session':launch,...(method!=='GET'?{Origin:origin}:{}),...(input?{'Content-Type':'application/json'}:{}),...extra};
    const res=await fetch(origin+path,{method,headers,...(input?{body:JSON.stringify(input)}:{})});const text=await res.text();
    for(const secret of [keyA,keyB,launch])assert.ok(!text.includes(secret));
    return {code:res.status,data:JSON.parse(text)};
  }
  const status=async()=>(await request('GET','/api/status')).data;
  const restore=async(expectedWorkspaceVersion)=>
    request('POST','/api/session',{restore:true,expectedWorkspaceVersion:expectedWorkspaceVersion??(await status()).workspaceVersion});
  return {request,status,log,restore,setCode:n=>{code=n;},
    connect:(key=keyA,remember=true)=>request('POST','/api/session',{apiKey:key,remember}),
    forget:async(v)=>request('DELETE','/api/session',null,{'X-AP-Workspace':v??(await status()).workspaceVersion}),
    quit:()=>request('POST','/api/quit')
  };
}
test('sealed file only, bounded reads, restrictive ACL on POSIX, no basic-text fallback or renderer decryption',async t=>{
  const f=vaultFixture(t),v=await f.make();
  assert.deepEqual(v.state(),{available:true,saved:false});
  const blob=await v.seal(keyA);v.put(blob);
  assert.equal(fs.readFileSync(f.file).includes(keyA),false);
  if(process.platform!=='win32')assert.equal(fs.statSync(f.file).mode&0o777,0o600);
  assert.equal((await v.read()).key,keyA);
  f.setReady(false);await assert.rejects(v.read());await assert.rejects(v.seal(keyB));
  assert.equal(v.state().saved,true);f.setReady(true);
  fs.writeFileSync(f.file,Buffer.alloc(32*1024+1));await assert.rejects(v.read());
  if(process.platform!=='win32'){
    fs.unlinkSync(f.file);fs.symlinkSync('/nonexistent-fixture-target',f.file);
    await assert.rejects(v.read());assert.ok(v.state().saved);
  }
  v.forget();assert.equal(v.state().saved,false);
  const unsupported=await createCredentialVault({directory:f.directory,platform:'linux',safeStorage:{
    async isAsyncEncryptionAvailable(){assert.fail('OS calls on unsupported platform');}
  }});
  assert.deepEqual(unsupported.state(),{available:false,saved:false});await assert.rejects(unsupported.seal(keyA));
});
test('remembered connection survives a complete service restart and idle expiry without retaining drafts, plaintext or paid writes',async t=>{
  const f=vaultFixture(t),a=await boot(t,await f.make());
  const live=await a.connect();assert.equal(live.data.persistence.saved,true);await a.quit();
  const b=await boot(t,await f.make(),{desktopIdleMs:80});
  const start=await b.status();assert.equal(start.persistence.autoResume,true);
  const restored=await b.restore();assert.equal(restored.data.mode,'live');
  assert.notEqual(restored.data.workspaceVersion,live.data.workspaceVersion);
  await new Promise(r=>setTimeout(r,125));
  const expired=await b.status();assert.equal(expired.mode,'setup');assert.equal(expired.persistence.autoResume,true);
  assert.equal((await b.restore()).data.mode,'live');
  assert.deepEqual(b.log.map(x=>[x.route,x.which]),[['/v1/numbers','A'],['/v1/numbers','A']]);
  const denied=await b.forget(start.workspaceVersion);assert.equal(denied.code,409);
  // The intentionally tiny idle timeout can legitimately expire between a GET and
  // DELETE under parallel CI load, yielding 409. Forget in a stable setup epoch.
  await b.quit();
  const third=await boot(t,await f.make());const removed=await third.forget();assert.equal(removed.code,200);
  assert.equal(removed.data.persistence.saved,false);assert.equal((await third.status()).persistence.autoResume,false);
  assert.equal((await third.restore()).code,404);
});
for(const code of [403,429,502])test('restore '+code+' retains sealed key, stops automatic attempts and allows explicit retry',async t=>{
  const f=vaultFixture(t);const a=await boot(t,await f.make());await a.connect();await a.quit();
  const b=await boot(t,await f.make());b.setCode(code);
  const denied=await b.restore();assert.equal(denied.code,code);
  const status=await b.status();assert.equal(status.persistence.saved,true);assert.equal(status.persistence.autoResume,false);
  b.setCode(200);assert.equal((await b.restore()).data.mode,'live');assert.equal(b.log.length,2);
});
test('confirmed 401 on restore or live credential read requires a new credential, not repeated requests',async t=>{
  const f=vaultFixture(t);const a=await boot(t,await f.make());await a.connect();await a.quit();
  const b=await boot(t,await f.make());b.setCode(401);
  assert.equal((await b.restore()).data.code,'SAVED_KEY_INVALID');
  assert.equal((await b.status()).persistence.saved,false);b.setCode(200);
  await b.connect();b.setCode(401);
  assert.equal((await b.request('GET','/api/overview')).code,409);
  const invalid=await b.status();assert.equal(invalid.mode,'setup');assert.equal(invalid.persistence.saved,false);assert.match(invalid.persistence.notice,/拒绝/);
});
test('failed/locked disk replacement never silently keeps the wrong account; explicit only-this-session also removes older one',async t=>{
  const f=vaultFixture(t);const a=await boot(t,await f.make());await a.connect();f.setReady(false);
  const next=await a.connect(keyB);assert.equal(next.data.mode,'live');assert.equal(next.data.persistence.saved,false);assert.match(next.data.persistence.notice,/没有保存/);
  f.setReady(true);await a.connect();const tmp=await a.connect(keyB,false);assert.equal(tmp.data.persistence.saved,false);
  a.setCode(401);assert.equal((await a.connect(keyA)).code,401);assert.equal((await a.status()).persistence.saved,false);
});
test('forget during pending seal fences delayed write; failed unlink does not claim forgotten',async t=>{
  const f=vaultFixture(t),vault=await f.make();
  const entered=gate(),release=gate();const original=vault.seal;
  vault.seal=async k=>{if(k===keyB){entered.release();await release.promise;}return original(k);};
  const a=await boot(t,vault);await a.connect();
  const pending=a.connect(keyB);await entered.promise;
  assert.equal((await a.forget()).data.persistence.saved,false);release.release();
  assert.equal((await pending).code,409);assert.equal((await a.status()).persistence.saved,false);
  await a.connect();vault.forget=()=>{throw Error('synthetic denied');};
  const fail=await a.forget();assert.equal(fail.code,503);assert.equal(fail.data.code,'FORGET_FAILED');
  const s=await a.status();assert.equal(s.mode,'setup');assert.equal(s.persistence.saved,true);assert.equal(s.persistence.autoResume,false);
});
test('restore requires current setup workspace and desktop transport capability; no future writes can use old confirmation', async t=>{
  const f=vaultFixture(t),a=await boot(t,await f.make());const start=await a.status();
  const bad=await a.request('POST','/api/session',{restore:true,expectedWorkspaceVersion:start.workspaceVersion},{Origin:'null'});assert.equal(bad.code,403);
  const forbidden=await a.request('GET','/api/status',null,{'X-AP-Session':'unknown'});assert.equal(forbidden.code,403);assert.equal(forbidden.data.persistence,undefined);
  const live=await a.connect();assert.equal((await a.restore(start.workspaceVersion)).code,409);
  assert.equal((await a.restore(live.data.workspaceVersion)).code,409);assert.equal(a.log.length,1);
  assert.equal((await a.request('POST','/api/outbound/prepare',{kind:'sms',numberId:'old',to:'+12025550112',body:'synthetic',expectedScopeId:null,expectedWorkspaceVersion:start.workspaceVersion})).code,409);
  assert.equal(a.log.length,1);
});
test('forget from the exact visible setup wins over its own pending restore but not a completed replacement',async t=>{
  const f=vaultFixture(t),v=await f.make();const a=await boot(t,v);await a.connect();await a.quit();
  const b=await boot(t,v);const entered=gate(),release=gate();const read=v.read;
  v.read=async()=>{const result=await read();entered.release();await release.promise;return result;};
  const start=await b.status();const pending=b.restore(start.workspaceVersion);
  await entered.promise;assert.equal((await b.forget(start.workspaceVersion)).data.persistence.saved,false);
  release.release();assert.equal((await pending).code,409);assert.equal(b.log.length,0);
  await b.connect(keyB);assert.equal((await b.forget(start.workspaceVersion)).code,409);
  assert.equal((await b.status()).persistence.saved,true);
});
test('rejected explicit account replacement never drops a valid saved key or resumes it silently',async t=>{
  const f=vaultFixture(t),a=await boot(t,await f.make());
  await a.connect();a.setCode(403);
  const no=await a.connect(keyB,false);assert.equal(no.code,403);assert.equal(no.data.code,'KEY_FORBIDDEN');
  const s=await a.status();assert.equal(s.persistence.autoResume,false);assert.equal(s.persistence.saved,true);
  assert.match(s.persistence.notice,/原先/);
});
test('leave demo returns to setup, never forgets a saved credential and makes no network calls until explicit restore',async t=>{
  const f=vaultFixture(t),a=await boot(t,await f.make());const live=await a.connect();const start=a.log.length;
  const demo=await a.request('POST','/api/session',{demo:true});assert.equal(demo.data.mode,'demo');
  const leave=v=>a.request('POST','/api/session',{leaveDemo:true,expectedWorkspaceVersion:v});
  assert.equal((await leave(live.data.workspaceVersion)).code,409);
  const setup=await leave(demo.data.workspaceVersion);assert.equal(setup.data.mode,'setup');
  assert.equal(setup.data.persistence.saved,true);assert.equal(setup.data.persistence.autoResume,false);
  assert.equal(a.log.length,start);
  assert.equal((await a.restore()).data.mode,'live');assert.equal(a.log.length,start+1);
});

for(const platform of ['darwin','win32'])test(platform+' mock probes availability independently; no insecure fallback after denied unlock',async t=>{
  // No file operations in the cross-platform branch: POSIX ACL checks are tested
  // using the host-compatible platform fixture above; Windows mode bits differ.
  const f=vaultFixture(t,platform);f.setReady(false);const vault=await f.make();
  assert.deepEqual(vault.state(),{saved:false,available:false});
  await assert.rejects(vault.seal(keyA));assert.equal(f.counts.encrypt,0);
  f.setReady(true);assert.equal(await vault.refreshAvailability(),true);
  assert.equal(vault.state().available,true);assert.ok((await vault.seal(keyA)).length);
  assert.equal(f.counts.decrypt,0);
});
test('cold-start storage denied without a key: explicit authorized reprobe enables secure save after unlock',async t=>{
  const f=vaultFixture(t);f.setReady(false);const a=await boot(t,await f.make());
  const start=await a.status();assert.deepEqual(start.persistence,{available:false,saved:false,autoResume:false});
  assert.equal(f.counts.probe,1);
  f.setReady(true);
  // Merely polling status or using stale/cross-origin requests cannot prompt the
  // system or change the session. Only an explicit current local action rechecks.
  assert.equal((await a.status()).persistence.available,false);
  const probe=(v,headers={})=>a.request('POST','/api/session',{checkStorage:true,expectedWorkspaceVersion:v},headers);
  assert.equal((await probe('b'.repeat(32))).code,409);
  assert.equal((await probe(start.workspaceVersion,{Origin:'null'})).code,403);
  assert.equal(f.counts.probe,1);
  const checked=await probe(start.workspaceVersion);
  assert.equal(checked.code,200);assert.equal(checked.data.workspaceVersion,start.workspaceVersion);
  assert.deepEqual(checked.data.persistence,{available:true,saved:false,autoResume:false});
  assert.deepEqual(f.counts,{probe:2,encrypt:0,decrypt:0});assert.equal(a.log.length,0);
  assert.equal((await a.connect()).data.persistence.saved,true);
  assert.equal((await probe(start.workspaceVersion)).code,409);
});
test('cold-start storage denied with a saved key: explicit reprobe and retry recover account after unlock',async t=>{
  const f=vaultFixture(t);const a=await boot(t,await f.make());
  assert.equal((await a.connect()).data.persistence.saved,true);await a.quit();
  f.setReady(false);
  const b=await boot(t,await f.make());const start=await b.status();
  assert.deepEqual(start.persistence,{available:false,saved:true,autoResume:false});
  const refused=await b.restore();assert.equal(refused.code,503);assert.equal(refused.data.code,'SAVED_KEY_UNAVAILABLE');
  assert.equal(b.log.length,0);
  f.setReady(true);const locked=await b.status();
  assert.equal(locked.persistence.saved,true);assert.equal(locked.persistence.autoResume,false);
  const checked=await b.request('POST','/api/session',{checkStorage:true,expectedWorkspaceVersion:locked.workspaceVersion});
  assert.equal(checked.data.persistence.available,true);assert.equal(checked.data.persistence.autoResume,false);
  assert.equal(b.log.length,0);
  assert.equal((await b.restore()).data.mode,'live');
  assert.deepEqual(b.log,[{route:'/v1/numbers',method:'GET',which:'A'}]);
});
test('a stale storage reprobe cannot change identity or overlap with an active restore',async t=>{
  const f=vaultFixture(t),v=await f.make(),a=await boot(t,v);
  const start=await a.status(),entered=gate(),release=gate();const check=v.refreshAvailability;
  v.refreshAvailability=async()=>{entered.release();await release.promise;return check();};
  const stale=a.request('POST','/api/session',{checkStorage:true,expectedWorkspaceVersion:start.workspaceVersion});
  await entered.promise;
  assert.equal((await a.connect()).data.mode,'live');
  release.release();assert.equal((await stale).code,409);
  await a.quit();
  const b=await boot(t,v);const reading=gate(),finished=gate(),read=v.read;
  v.read=async()=>{reading.release();await finished.promise;return read();};
  const restoring=b.restore();await reading.promise;
  const pending=await b.status();
  assert.equal((await b.request('POST','/api/session',{checkStorage:true,expectedWorkspaceVersion:pending.workspaceVersion})).code,409);
  assert.equal((await b.restore(pending.workspaceVersion)).code,409);
  finished.release();assert.equal((await restoring).data.mode,'live');
  assert.equal(b.log.length,1);
});
