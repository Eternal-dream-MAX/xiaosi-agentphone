import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server.mjs';
import {allowRequest} from '../desktop/electron/policy.mjs';

const token='desktop-fixture-outbound-000000000000000000000';
const own='+12025550191', peer='+12025550118';
function fixture(){
  let num={id:'n_1',phoneNumber:own,status:'active',type:'sms',outboundSms:'enabled',agentId:'a_1',voiceRouting:{method:'agent'}};
  let calls=[], sent=[], error=null, gate=null;
  const requests=[];
  const fetchImpl=async(url,opt)=>{
    const path=new URL(url).pathname;
    assert.equal(new URL(url).origin,'https://api.agentphone.ai');
    assert.equal(opt.redirect,'manual');
    assert.equal(opt.headers.Authorization,'Bearer fixture-key');
    requests.push({path,method:opt.method,body:opt.body&&JSON.parse(opt.body)});
    if(opt.method==='GET'){
      if(path==='/v1/numbers')return Response.json({data:[num]});
      if(path==='/v1/numbers/n_1')return Response.json(num);
      if(path==='/v1/numbers/n_1/calls')return Response.json({data:calls});
      if(path==='/v1/numbers/n_1/messages')return Response.json({data:sent});
      if(path==='/v1/usage')return Response.json({stats:{callsLast30d:0}});
    }
    if(gate)await gate;
    if(error){if(error==='throw')throw Error('transport fixture');return Response.json({error:{code:'DELIVERY_UNCONFIRMED',message:'private raw provider error'}},{status:error});}
    const data=opt.body&&JSON.parse(opt.body);
    if(path==='/v1/messages'){
      assert.deepEqual(Object.keys(data).sort(),['body','number_id','to_number']);
      sent.push({id:'s_1',from_:own,to:data.to_number,body:data.body,status:'sent',direction:'outbound'});
      return Response.json({id:'s_1',status:'sent',channel:'sms',from_number:own,to_number:data.to_number,privateField:'secret'});
    }
    if(path==='/v1/calls'){
      assert.deepEqual(data,{agentId:'a_1',fromNumberId:'n_1',toNumber:peer,disableRecording:true});
      const row={id:'c_1',phoneNumberId:'n_1',fromNumber:own,toNumber:peer,status:'ringing',direction:'outbound'};
      calls.push(row);return Response.json({...row,recordingUrl:'not-public'});
    }
    if(path==='/v1/calls/c_1/end'){calls[0].status='in-progress';return Response.json(calls[0]);}
    throw Error('Unexpected fixture route: '+path);
  };
  return {fetchImpl,requests,setNum:fields=>{num={...num,...fields};},setError:v=>{error=v;},setGate:v=>{gate=v;},setCalls:v=>{calls=v;},writes:()=>requests.filter(r=>r.method==='POST')};
}
async function start(t,options={}){
  const server=createApp(options);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const base='http://127.0.0.1:'+server.address().port;
  const post=async(path,body,{cap=token,origin=base,contentType='application/json'}={})=>{
    const headers={'Content-Type':contentType,...(cap?{'X-AP-Session':cap}:{}),...(origin?{Origin:origin}:{})};
    const r=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
    return {status:r.status,data:await r.json()};
  };
  const read=async path=>{const r=await fetch(base+path,{headers:{'X-AP-Session':token}});return r.json();};
  const prepare=async(v,o)=>{
    const status=await read('/api/status');
    return post('/api/outbound/prepare',{...v,expectedScopeId:status.scopeId,expectedWorkspaceVersion:status.workspaceVersion},o);
  };
  return {post,read,prepare,commit:(v,o)=>post('/api/outbound/commit',{token:v},o)};
}
const sms={kind:'sms',numberId:'n_1',to:peer,body:'TEST — 本地模拟'};
const call={kind:'call',numberId:'n_1',to:peer};
async function live(t, now){
  const f=fixture();const a=await start(t,{desktopSession:token,fetchImpl:f.fetchImpl,...(now?{now}:{})});
  assert.equal((await a.post('/api/session',{apiKey:'fixture-key'})).status,200);
  return {...a,...f};
}
test('desktop live: fresh confirmation, official explicit sender + single use, no raw response or duplicate',async t=>{
  const a=await live(t);
  const prep=await a.prepare(sms);
  assert.equal(prep.status,200); assert.equal(prep.data.preview.body,sms.body);
  assert.equal(prep.data.preview.from,own); assert.equal(a.writes().length,0);
  const result=await a.commit(prep.data.token);
  assert.deepEqual(result.data,{accepted:true,mode:'live',kind:'sms',id:'s_1',status:'sent',scopeId:null,workspaceVersion:prep.data.workspaceVersion});
  assert.equal(a.writes().length,1);assert.deepEqual(a.writes()[0].body,{number_id:'n_1',to_number:peer,body:sms.body});
  assert.equal((await a.commit(prep.data.token)).status,409);assert.equal(a.writes().length,1);
  assert.equal((await a.read('/api/overview')).messages[0].body,sms.body);
});
test('call uses the attached Agent and explicit caller ID; end only current active outgoing call; accepted end not completed',async t=>{
  const a=await live(t);
  const p=await a.prepare(call);assert.equal(p.data.preview.agentId,'a_1');
  assert.equal((await a.commit(p.data.token)).data.status,'ringing');
  const e=await a.prepare({kind:'end',numberId:'n_1',callId:'c_1'});
  assert.equal(e.status,200);
  assert.equal((await a.commit(e.data.token)).data.status,'in-progress');
  assert.deepEqual(a.writes().map(x=>x.path),['/v1/calls','/v1/calls/c_1/end']);
  a.setCalls([{id:'wrong',fromNumber:peer,toNumber:own,direction:'inbound',status:'in-progress'}]);
  assert.equal((await a.prepare({kind:'end',numberId:'n_1',callId:'wrong'})).status,409);
  assert.equal(a.writes().length,2);
});
test('same-origin capability, no arbitrary paths, invalid data, stale number, registration/SIP, expiry and switching accounts block writes',async t=>{
  let now=Date.now();const a=await live(t,()=>now);
  assert.equal((await a.prepare(sms,{cap:null})).status,403);
  assert.equal((await a.prepare(sms,{origin:'https://evil.example'})).status,403);
  assert.equal((await a.prepare(sms,{origin:null})).status,403);
  assert.equal((await a.prepare({...sms,to:'911'})).status,400);
  assert.equal((await a.prepare({...sms,body:' '})).status,400);
  assert.equal((await a.prepare({...sms,media_url:'https://example.com/'})).status,400);
  assert.equal((await a.prepare({...sms,numberId:'n/1'})).status,400);
  a.setNum({outboundSms:'registration_required'});assert.equal((await a.prepare(sms)).status,409);
  a.setNum({outboundSms:'enabled',voiceRouting:{method:'sip_trunk'}});assert.equal((await a.prepare(call)).status,409);
  a.setNum({voiceRouting:{method:'agent'}});
  const s=await a.prepare(sms);a.setNum({status:'released'});assert.equal((await a.commit(s.data.token)).status,409);
  a.setNum({status:'active'});
  const p=await a.prepare(sms);now+=120001;assert.equal((await a.commit(p.data.token)).status,409);
  const newer=await a.prepare(sms);assert.equal((await a.post('/api/session',{demo:true})).status,200);
  assert.equal((await a.commit(newer.data.token)).status,409);assert.equal(a.writes().length,0);
});
test('ambiguous 409 delivery, timeout and 5xx are never automatically retried; no upstream diagnostic leaks',async t=>{
  const a=await live(t);
  for(const error of [409,502,'throw']){
    a.setError(error);const p=await a.prepare(sms);const before=a.writes().length;
    const result=await a.commit(p.data.token);
    assert.equal(result.data.code,'OUTCOME_UNKNOWN');assert.doesNotMatch(JSON.stringify(result),/private raw/);
    assert.equal(a.writes().length,before+1);assert.equal((await a.commit(p.data.token)).status,409);
  }
  a.setError(402);const p=await a.prepare(call);assert.equal((await a.commit(p.data.token)).status,402);
});
test('concurrent confirmation consumes token once',async t=>{
  const a=await live(t);let release;const gate=new Promise(r=>release=r);
  const p=await a.prepare(sms);a.setGate(gate);
  const first=a.commit(p.data.token);while(!a.writes().length)await new Promise(r=>setTimeout(r,2));
  const second=await a.commit(p.data.token);assert.equal(second.status,409);release();
  assert.equal((await first).status,200);assert.equal(a.writes().length,1);
});
test('source mode live writes denied; demo updates local history without upstream traffic',async t=>{
  const f=fixture();const liveSource=await start(t,{apiKey:'fixture-key',fetchImpl:f.fetchImpl});
  assert.equal((await liveSource.prepare(sms)).status,403);assert.equal(f.requests.length,0);
  const demo=await start(t,{fetchImpl:()=>{throw Error('unexpected upstream')}});
  const p=await demo.prepare({...sms,numberId:'demo_second'});assert.equal(p.status,200);
  assert.equal((await demo.commit(p.data.token)).data.mode,'demo');
  assert.equal((await demo.read('/api/overview?numberId=demo_second')).messages[0].body,sms.body);
  const c=await demo.prepare({...call,numberId:'demo_second'});assert.equal((await demo.commit(c.data.token)).data.status,'ringing');
  const list=(await demo.read('/api/overview?numberId=demo_second')).calls;
  const stop=await demo.prepare({kind:'end',numberId:'demo_second',callId:list[0].id});assert.equal((await demo.commit(stop.data.token)).data.status,'completed');
});
test('electron network allowlist permits exactly two new POST endpoints only',()=>{
  const origin='http://127.0.0.1:34567';
  for(const path of ['/api/outbound/prepare','/api/outbound/commit']){
    const check=(method,resourceType='xhr',suffix='')=>allowRequest({url:origin+path+suffix,method,resourceType},origin);
    assert.equal(check('POST'),true);assert.equal(check('GET'),false);
    assert.equal(check('POST','xhr','?x=1'),false);assert.equal(check('POST','mainFrame'),false);
  }
  assert.equal(allowRequest({url:origin+'/api/outbound/arbitrary',method:'POST',resourceType:'xhr'},origin),false);
});
