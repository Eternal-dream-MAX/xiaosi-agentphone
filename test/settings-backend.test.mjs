import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server.mjs';
import {allowRequest, isLocalDocument} from '../desktop/electron/policy.mjs';

const cap='a'.repeat(64), key='settings-only-mock-key', owner='master_1';
function fixture(){
  // No remote connection: this callback substitutes the whole provider.
  const subs=[{id:'child_a',name:'Alpha',parentAccountId:owner,private:'DO_NOT_EXPORT',createdAt:'2026-01-01T00:00:00Z'}], req=[];
  const fx={subs,req,hook:null,nums:new Map()};
  function number(scope){
    const last=scope?'92':'91';return {id:'same_id',phoneNumber:'+120255501'+last,type:'sms',status:'active',outboundSms:'enabled',agentId:'voice',voiceRouting:{method:'agent'}};
  }
  const json=x=>Response.json(x);
  fx.fetch=async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://api.agentphone.ai');
    assert.ok(['Bearer '+key,'Bearer second-fixture-key'].includes(opts.headers.Authorization));
    assert.equal(opts.redirect,'manual');
    const path=new URL(url).pathname,scope=opts.headers['X-Sub-Account-Id']??null;
    const q={path,url:String(url),method:opts.method,scope,body:opts.body&&JSON.parse(opts.body),signal:opts.signal};
    req.push(q);const res=await fx.hook?.(q);if(res)return res;
    if(path==='/v1/me'){assert.equal(scope,null);return json({account_id:owner,apiKey:'DO_NOT_EXPORT'});}
    if(path.startsWith('/v1/sub-accounts')){
      assert.equal(scope,null,'child scope must never manage parent credentials or siblings');
      if(q.method==='GET'){assert.equal(new URL(url).search,'?limit=500&offset=0');return json({data:subs,total:subs.length});}
      if(q.method==='POST'){const x={id:'created_'+subs.length,name:q.body.name,parentAccountId:owner};subs.push(x);return json({id:x.id,private:'DO_NOT_EXPORT'});}
      if(q.method==='PATCH'){const id=path.split('/').at(-1);subs.find(s=>s.id===id).name=q.body.name; return json({ok:true});}
    }
    if(path==='/v1/usage')return json({stats:{callsLast30d:scope?2:3}});
    if(path==='/v1/usage/daily'){assert.equal(new URL(url).search,'?days=30');return json({days:30,data:[{date:'2026-12-01',messages:1,calls:0,webhooks:0,private:'DO_NOT_EXPORT'}]});}
    if(path==='/v1/usage/monthly'){assert.equal(new URL(url).search,'?months=6');return json({months:6,data:[{month:'2026-12',messages:2,calls:1,webhooks:0}]});}
    if(path==='/v1/numbers')return json({data:[number(scope)]});
    if(path==='/v1/numbers/same_id')return json(number(scope));
    if(path==='/v1/numbers/same_id/messages')return json({data:[{id:'msg',body:'fixture '+(scope||'master')}]});
    if(path==='/v1/numbers/same_id/calls')return json({data:[{id:'c1',phoneNumberId:'same_id',direction:'outbound',status:'ringing',fromNumber:number(scope).phoneNumber,toNumber:'+12025550118'}]});
    if(path==='/v1/messages')return json({id:'sent',from_number:number(scope).phoneNumber,to_number:q.body.to_number,status:'queued'});
    if(path==='/v1/calls')return json({id:'c1',status:'ringing'});
    if(path==='/v1/calls/c1/end')return json({id:'c1',status:'in-progress'});
    throw Error('Unexpected mock path '+path);
  };
  return fx;
}
async function boot(t,options){
  const app=createApp(options);app.listen(0,'127.0.0.1');await once(app,'listening');
  t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));});
  const base='http://127.0.0.1:'+app.address().port;
  const api=async(path,method='GET',body,headers={})=>{
    const r=await fetch(base+path,{method,headers:{Origin:base,'X-AP-Session':cap,'Content-Type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,body:await r.json()};
  };
  const workspace=async()=>{const {body:b}=await api('/api/status');return {expectedScopeId:b.scopeId,expectedWorkspaceVersion:b.workspaceVersion};};
  const prepareRoute=async(path,d)=>api(path,'POST',{...d,...await workspace()});
  return {api,workspace,prepare:d=>prepareRoute('/api/settings/prepare',d),outbound:d=>prepareRoute('/api/outbound/prepare',d),commit:token=>api('/api/settings/commit','POST',{token})};
}
async function connected(t,extra={}){
  const f=fixture(),app=await boot(t,{desktopSession:cap,fetchImpl:f.fetch,...extra});
  assert.equal((await app.api('/api/session','POST',{apiKey:key})).status,200);
  return {...app,...f,fx:f};
}
async function change(a,d){
  const p=await a.prepare(d);assert.equal(p.status,200,JSON.stringify(p));
  const c=await a.commit(p.body.token);assert.equal(c.status,200,JSON.stringify(c));
  return c.body;
}
const sms={kind:'sms',numberId:'same_id',to:'+12025550118',body:'synthetic only'};
test('settings projections: authenticated owner, bounded series, optional fields, no secret and no billing fiction',async t=>{
  const a=await connected(t);const {body:b}=await a.api('/api/settings');assert.equal(b.accountId,owner);assert.equal(b.scopeId,null);assert.equal(b.usage.numbersLimit,null);
  assert.deepEqual(b.subAccounts,[{id:'child_a',name:'Alpha',createdAt:'2026-01-01T00:00:00.000Z'}]);
  assert.deepEqual(b.daily,[{date:'2026-12-01',messages:1,calls:0,webhooks:0}]);assert.deepEqual(b.monthly,[{month:'2026-12',messages:2,calls:1,webhooks:0}]);
  assert.deepEqual(b.errors,{});assert.doesNotMatch(JSON.stringify(b),/DO_NOT_EXPORT|settings-only-mock-key|balance|credit/);
  const n=a.req.length;assert.equal((await a.api('/api/settings?days=5')).status,400);assert.equal((await a.api('/api/settings','POST',{})).status,405);
  assert.equal((await a.api('/api/settings','GET',null,{'X-AP-Session':'bad'})).status,403);assert.equal((await a.api('/api/settings','GET',null,{Origin:'https://example.invalid'})).status,403);assert.equal(a.req.length,n);
});
test('settings partial failures: unavailable is not empty, invalid days/duplicates, primary ownership and prior private data are not guessed',async t=>{
  const a=await connected(t);
  a.fx.hook=q=>q.path==='/v1/usage/daily'?Response.json({data:[{date:'2026-02-30',messages:2}]}):q.path==='/v1/sub-accounts'?Response.json({data:[],total:1}):q.path==='/v1/usage'?Response.json({private:'DO_NOT_EXPORT'},{status:403}):null;
  const {body:b}=await a.api('/api/settings');assert.deepEqual(Object.keys(b.errors).sort(),['daily','subAccounts','usage']);assert.equal(b.daily,null);assert.equal(b.subAccounts,null);assert.equal(b.usage,null);assert.equal(b.monthly.length,1);
  for(const row of [{id:owner,name:'not child'},{id:'child_a',name:'x',parentAccountId:'another'}]){
    a.fx.hook=q=>q.path==='/v1/sub-accounts'?Response.json({data:[row]}):null;
    assert.equal((await a.api('/api/settings')).body.subAccounts,null);assert.equal((await a.prepare({kind:'rename',id:row.id,name:'z'})).status,502);
  }
  a.fx.hook=q=>q.path==='/v1/sub-accounts'?Response.json({data:[]}):null;
  assert.deepEqual((await a.api('/api/settings')).body.subAccounts,[]);
});
test('real settings are unavailable in source mode; demo CRUD/return is isolated and contacts no provider',async t=>{
  let attempts=0;const fx=()=>{attempts++;throw Error('must not reach provider')};
  const src=await boot(t,{apiKey:key,fetchImpl:fx});assert.equal((await src.api('/api/settings')).status,403);assert.equal((await src.prepare({kind:'create',name:'x'})).status,403);
  const demo=await boot(t,{fetchImpl:fx}), c=await change(demo,{kind:'create',name:'合成项目'});assert.equal(c.mode,'demo');
  await change(demo,{kind:'rename',id:c.id,name:'新名称'});await change(demo,{kind:'switch',id:c.id});
  const row=await demo.api('/api/settings');assert.equal(row.body.scopeId,c.id);assert.equal(row.body.subAccounts,null);assert.equal(row.body.usage.numbersUsed,0);
  await change(demo,{kind:'switch',id:null});assert.equal((await demo.api('/api/settings')).body.subAccounts.at(-1).name,'新名称');assert.equal(attempts,0);
});
test('exact write inputs, canonical names, under-specified and destructive ops rejected; commit once, no raw response',async t=>{
  const a=await connected(t), bad=[{kind:'delete',id:'child_a'},{kind:'create',name:' '},{kind:'create',name:'A\nB'},{kind:'create',name:'X'.repeat(101)},{kind:'create',name:'X',admin:true},{kind:'rename',id:'../bad',name:'x'},{kind:'switch',id:'x/y'},{kind:'switch',id:null,extra:1}];
  const n=a.req.length;for(const d of bad)assert.equal((await a.prepare(d)).status,400);
  assert.equal(a.req.length,n);assert.equal((await a.api('/api/settings/prepare?t=fixture','POST',bad[0])).status,400);
  assert.equal((await a.api('/api/settings/prepare','POST',{kind:'create',name:'X'},{Origin:'null'})).status,403);
  const p=await a.prepare({kind:'create',name:'  New  '});assert.deepEqual(p.body.preview,{kind:'create',name:'New',scopeId:null,workspaceVersion:p.body.workspaceVersion});
  assert.equal((await a.api('/api/outbound/commit','POST',{token:p.body.token})).status,409);
  const c=await a.commit(p.body.token);assert.equal(c.status,200);assert.equal(c.body.id,'created_1');assert.equal((await a.commit(p.body.token)).status,409);
  await change(a,{kind:'rename',id:c.body.id,name:'Updated'});
  assert.deepEqual(a.req.filter(q=>q.method!=='GET').map(q=>[q.path,q.method,q.body]),[['/v1/sub-accounts','POST',{name:'New'}],['/v1/sub-accounts/created_1','PATCH',{name:'Updated'}]]);
});
test('selected scope binds reads + paid writes; previous previews invalid; child cannot manage siblings; restore master with no header',async t=>{
  const a=await connected(t);const old=await a.outbound(sms);
  await change(a,{kind:'switch',id:'child_a'});assert.equal((await a.api('/api/outbound/commit','POST',{token:old.body.token})).status,409);
  const n=a.req.length;const ov=await a.api('/api/overview');assert.equal(ov.body.scopeId,'child_a');assert.equal(ov.body.messages[0].body,'fixture child_a');
  for(const draft of [sms,{kind:'call',numberId:'same_id',to:'+12025550118'},{kind:'end',numberId:'same_id',callId:'c1'}]){
    const p=await a.outbound(draft);assert.equal(p.status,200);
    assert.equal((await a.api('/api/outbound/commit','POST',{token:p.body.token})).status,200);
  }
  const s=await a.api('/api/settings');assert.equal(s.body.accountId,owner);assert.equal(s.body.scopeId,'child_a');assert.equal(s.body.subAccounts,null);
  assert.equal((await a.prepare({kind:'rename',id:'child_a',name:'no'})).status,409);assert.equal((await a.prepare({kind:'switch',id:'other'})).status,409);
  assert.ok(a.req.slice(n).every(q=>q.path==='/v1/me'?q.scope===null:q.scope==='child_a'));
  await change(a,{kind:'switch',id:null});const nn=a.req.length;assert.equal((await a.api('/api/overview')).body.scopeId,null);assert.ok(a.req.slice(nn).every(q=>q.scope===null));
});
test('mutating write stale name, wrong or stale target, expired confirmation, account reset or competing prepare cause no external write',async t=>{
  let now=Date.now();const a=await connected(t,{now:()=>now});
  assert.equal((await a.prepare({kind:'switch',id:'not_owned'})).status,409);
  const p=await a.prepare({kind:'rename',id:'child_a',name:'new'});a.subs[0].name='changed elsewhere';assert.equal((await a.commit(p.body.token)).status,409);
  const e=await a.prepare({kind:'create',name:'test'});now+=120001;assert.equal((await a.commit(e.body.token)).status,409);
  const f=await a.prepare({kind:'create',name:'test'});await a.outbound(sms);assert.equal((await a.commit(f.body.token)).status,409);
  const r=await a.prepare({kind:'create',name:'test'});await a.api('/api/session','POST',{demo:true});assert.equal((await a.commit(r.body.token)).status,409);
  assert.equal(a.req.filter(q=>q.method!=='GET').length,0);
});
test('scope changes fence old settings and overview reads even if mock provider ignores cancellation',async t=>{
  const a=await connected(t);let release,entered=0;const gate=new Promise(r=>release=r);
  a.fx.hook=async q=>{if(q.path==='/v1/usage'&&!q.scope){entered++;await gate;return Response.json({stats:{callsLast30d:777}});}};
  const oldRead=a.api('/api/settings'),oldOv=a.api('/api/overview');while(entered<2)await new Promise(r=>setTimeout(r,2));
  await change(a,{kind:'switch',id:'child_a'});release();
  for(const result of await Promise.all([oldRead,oldOv])){assert.equal(result.status,409);assert.equal(result.body.code,'SESSION_CHANGED');assert.doesNotMatch(JSON.stringify(result),/777|fixture master/);}
});
test('lost response, failed readback or malformed acknowledgement remain unknown; no automatic second creation',async t=>{
  const a=await connected(t);
  for(const behavior of ['lost','hidden','bad','reconcile403']){
    let posted=false;
    a.fx.hook=q=>{
      if(q.path!=='/v1/sub-accounts')return;
      if(q.method==='POST'){posted=true;if(behavior==='lost')throw Error('private fixture');return Response.json(behavior==='bad'?{}:{id:'not_seen',raw:'private fixture'});}
      if(posted&&behavior==='reconcile403')return Response.json({raw:'private fixture'},{status:403});
    };
    const p=await a.prepare({kind:'create',name:behavior});const start=a.req.filter(q=>q.method==='POST').length;
    const c=await a.commit(p.body.token);assert.equal(c.body.code,'OUTCOME_UNKNOWN');assert.doesNotMatch(JSON.stringify(c),/private fixture/);assert.equal((await a.commit(p.body.token)).status,409);assert.equal(a.req.filter(q=>q.method==='POST').length,start+1);
  }
});
test('same-process writing lock shared with outbound and double-clicked confirmation',async t=>{
  const a=await connected(t);let entered=false,release;const gate=new Promise(r=>release=r);
  a.fx.hook=async q=>{if(q.path==='/v1/sub-accounts'&&q.method==='POST'){entered=true;await gate;}};
  const p=await a.prepare({kind:'create',name:'test'});const first=a.commit(p.body.token);while(!entered)await new Promise(r=>setTimeout(r,2));
  assert.equal((await a.commit(p.body.token)).status,409);assert.equal((await a.outbound(sms)).status,409);assert.equal((await a.prepare({kind:'switch',id:'child_a'})).status,409);
  release();assert.equal((await first).status,200);assert.equal(a.req.filter(q=>q.method==='POST').length,1);
});
test('desktop settings routes, resource type and query admission are narrow and explicit',()=>{
 const origin='http://127.0.0.1:12345';
 for(const [path,method] of [['/api/settings','GET'],['/api/settings/prepare','POST'],['/api/settings/commit','POST']]){
   const check=(m,suffix='',resourceType='xhr')=>allowRequest({url:origin+path+suffix,method:m,resourceType},origin);
   assert.equal(check(method),true);assert.equal(check(method==='GET'?'POST':'GET'),false);assert.equal(check(method,'?subAccountId=bad'),false);assert.equal(check(method,'','mainFrame'),false);
 }
 assert.ok(allowRequest({url:origin+'/settings.js',method:'GET',resourceType:'script'},origin));
 assert.ok(isLocalDocument(origin+'/#settings',origin));
 assert.equal(allowRequest({url:origin+'/api/settings/delete',method:'DELETE',resourceType:'xhr'},origin),false);
});


test('explicit provider rejection differs from a lost acknowledgement; rejected preflight never claims unknown',async t=>{
  const a=await connected(t);a.fx.hook=q=>q.method==='POST'?Response.json({}, {status:403}):null;
  const p=await a.prepare({kind:'create',name:'reject'});const c=await a.commit(p.body.token);
  assert.equal(c.status,422);assert.equal(c.body.code,'SETTINGS_REJECTED');
  const r=await a.prepare({kind:'rename',name:'New',id:'child_a'});a.subs.length=0;
  const missing=await a.commit(r.body.token);assert.equal(missing.status,409);assert.equal(missing.body.code,'SETTINGS_REJECTED');
});


test('workspace revision guards stale renderer with repeated IDs: parent to child, ABA and new parent credential',async t=>{
 const a=await connected(t), old=await a.workspace();
 assert.match(old.expectedWorkspaceVersion,/^[a-f0-9]{32}$/);
 assert.deepEqual((await a.api('/api/overview')).body.scopeId,null);
 const p=await a.outbound(sms);assert.equal(p.body.preview.scopeId,null);
 assert.equal(p.body.preview.workspaceVersion,old.expectedWorkspaceVersion);
 const switched=await change(a,{kind:'switch',id:'child_a'});
 assert.equal(switched.scopeId,'child_a');assert.notEqual(switched.workspaceVersion,old.expectedWorkspaceVersion);
 assert.equal((await a.api('/api/outbound/commit','POST',{token:p.body.token})).status,409);
 async function assertStale(workspace){
   const n=a.req.length;
   for(const path of ['/api/outbound/prepare','/api/settings/prepare']){
     const payload=path.includes('outbound')?sms:{kind:'create',name:'stale mutation'};
     const stale=await a.api(path,'POST',{...payload,...workspace});assert.equal(stale.status,409);assert.equal(stale.body.code,'SESSION_CHANGED');
     assert.equal((await a.api(path,'POST',payload)).status,400);
   }
   assert.equal(a.req.length,n,'stale or missing workspace cannot even query provider');
 }
 await assertStale(old);
 const child=await a.workspace(), cp=await a.outbound(sms);
 assert.equal(cp.body.preview.scopeId,'child_a');assert.equal(cp.body.preview.workspaceVersion,child.expectedWorkspaceVersion);
 const cr=await a.api('/api/outbound/commit','POST',{token:cp.body.token});
 assert.equal(cr.body.scopeId,'child_a');assert.equal(cr.body.workspaceVersion,child.expectedWorkspaceVersion);
 await change(a,{kind:'switch',id:null});
 const again=await a.workspace();assert.notEqual(again.expectedWorkspaceVersion,old.expectedWorkspaceVersion);
 await assertStale(old);await assertStale(child);
 assert.equal((await a.api('/api/session','POST',{apiKey:'second-fixture-key'})).status,200);
 await assertStale(again);
 // Both scoped and reconnected workspaces can have the same number id.
 assert.equal((await a.api('/api/overview')).body.selectedNumberId,'same_id');
 assert.equal(a.req.filter(q=>q.method!=='GET').length,1,'only deliberately confirmed child request ever wrote');
});
