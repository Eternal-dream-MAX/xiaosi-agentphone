import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createApp } from '../server.mjs';

const valid = 'fixture_key_A';
function statusView(data,mode){assert.deepEqual(data,{mode,desktop:true,scopeId:null,workspaceVersion:data.workspaceVersion});assert.match(data.workspaceVersion,/^[a-f0-9]{32}$/);}
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const delay = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
async function app(t, upstream, extra = {}) {
  const token = randomBytes(32).toString('hex');
  const calls = [];
  const server = createApp({ desktopSession: token, ...extra, fetchImpl: async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://api.agentphone.ai');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.method, 'GET');
    assert.equal(parsed.searchParams.has('token'), false);
    const key = options.headers.Authorization.slice('Bearer '.length);
    calls.push({ path: parsed.pathname, key, signal: options.signal });
    return await upstream(parsed.pathname, key, options);
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    if (!server.listening) return resolve();
    server.close(resolve);
    server.closeAllConnections();
  }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const read = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const finalHeaders = { 'x-ap-session': token, ...(method !== 'GET' && { Origin: origin }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers };
    for (const [k,v] of Object.entries(finalHeaders)) if (v === null) delete finalHeaders[k];
    const resp = await fetch(origin + path, {
      method, headers: finalHeaders, body: typeof body === 'string' ? body : body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await resp.text();
    const result = resp.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null;
    return { status: resp.status, data: result, text, headers: resp.headers };
  };
  const connect = (apiKey = valid) => read('/api/session', { method:'POST', body:{ apiKey } });
  return { server, read, connect, token, calls, origin };
}

test('desktop initial setup, unauthorized tabs do not learn state or see data; demo and disconnect make no external calls', async t => {
  const { read, token, calls } = await app(t, () => assert.fail('unexpected provider request'));
  const initial = await read('/api/status');
  statusView(initial.data,'setup');
  assert.equal((await read('/api/overview')).data.code,'SESSION_REQUIRED');
  for (const path of ['/api/status', '/api/overview']) {
    assert.equal((await read(path, { headers: { 'x-ap-session': null } })).status,403);
    assert.equal((await read(path + '?session=' + token, { headers: { 'x-ap-session':null } })).status,403);
  }
  const page = await read('/');
  assert.equal(page.status,200);
  assert.ok(!page.text.includes(token));
  statusView((await read('/api/session', { method:'POST', body:{demo:true} })).data,'demo');
  assert.equal((await read('/api/overview')).data.selectedNumberId,'demo_primary');
  statusView((await read('/api/session', { method:'DELETE' })).data,'setup');
  assert.equal((await read('/api/overview')).status,409);
  assert.equal(calls.length,0);
});

test('key verification reads only official scoped numbers, accepts a truly empty project, never returns the key', async t => {
  const { read, connect, calls, token } = await app(t, path => path === '/v1/usage' ? json({stats:{callsLast30d:0}}) : json({data:[],total:0}));
  const resp = await connect();
  assert.equal(resp.status,200);
  statusView(resp.data,'live');
  assert.deepEqual(calls.map(({path,key})=>[path,key]),[['/v1/numbers',valid]]);
  const home = await read('/api/overview');
  assert.equal(home.data.mode,'live');
  assert.deepEqual(home.data.numbers,[]);
  assert.deepEqual(home.data.errors,{});
  for (const output of [home,resp,await read('/api/status')]) {
    assert.ok(!output.text.includes(valid) && !output.text.includes(token));
    assert.equal(output.headers.get('cache-control'),'no-store');
  }
});

test('failed credentials, redirect, malformed page, rate limit and offline remain unconnected, no raw provider errors', async t => {
  const cases = [
    [() => json({detail: valid},401),401], [() => json({detail: valid},403),401],
    [() => new Response(valid,{status:302,headers:{location:'https://example.invalid'}}),502],
    [() => json({data:[],total:1}),502], [() => json({data:[{}]}),502],
    [() => json({detail: valid},429),429], [() => { throw new Error(valid); },502]
  ];
  let handler;
  const { read, connect, calls } = await app(t, () => handler());
  for (const [fn,code] of cases) {
    handler=fn;
    const out=await connect();
    assert.equal(out.status,code);
    assert.ok(!out.text.includes(valid) && !out.text.includes('example.invalid'));
    statusView((await read('/api/status')).data,'setup');
  }
  assert.equal(calls.length,cases.length);
});

test('mutations require same-origin desktop admission, strict small JSON body, no query secret or key echoed', async t => {
  const { read, calls } = await app(t, () => assert.fail('unexpected provider request'));
  for (const options of [
    { headers:{Origin:null} }, { headers:{Origin:'null'} }, { headers:{Origin:'https://example.com'} },
    { headers:{'x-ap-session':null} }, { headers:{'Sec-Fetch-Site':'same-site'} }
  ]) {
    const out = await read('/api/session',{method:'POST',body:{apiKey:valid},...options});
    assert.equal(out.status,403);
  }
  for (const body of ['', 'broken', {demo:false}, {demo:true,apiKey:valid}, [], {apiKey:42}, {apiKey:'a b'}, {apiKey:' '.repeat(30)}]) {
    assert.equal((await read('/api/session',{method:'POST',body})).status,400);
  }
  assert.equal((await read('/api/session',{method:'POST',body:{apiKey:valid},headers:{'Content-Type':'text/plain'}})).status,415);
  assert.equal((await read('/api/session',{method:'POST',body:' '.repeat(2099)})).status,413);
  assert.equal((await read('/api/session?key=fixture',{method:'POST',body:{demo:true}})).status,400);
  assert.equal(calls.length,0);
});

test('disconnect during a pending connect cancels the prior request and cannot resurrect its key', async t => {
  const entered=delay(), release=delay();
  const { read,connect,calls } = await app(t, async () => {
    entered.resolve(); await release.promise; return json({data:[]});
  });
  const attempt=connect();
  await entered.promise;
  try {
    assert.equal((await read('/api/session',{method:'DELETE'})).status,200);
    assert.equal(calls[0].signal.aborted,true);
  } finally {release.resolve();}
  assert.equal((await attempt).status,409);
  assert.equal((await read('/api/status')).data.mode,'setup');
});

test('a newer connect wins even when the older validation returns last',async t=>{
  const entered=delay(),release=delay();
  const { read,connect,calls } = await app(t, async (path,key) => {
    if (key===valid) { entered.resolve(); await release.promise; }
    return path==='/v1/usage' ? json({stats:{callsLast30d:0}}) : json({data:[]});
  });
  const first=connect(); await entered.promise;
  try { assert.equal((await connect('fixture_key_B')).status,200); } finally {release.resolve();}
  assert.equal((await first).status,409);
  const n=calls.length;
  assert.equal((await read('/api/overview')).data.mode,'live');
  assert.deepEqual(calls.slice(n).map(x=>x.key),['fixture_key_B','fixture_key_B']);
});

test('read that overlapped an account switch never delivers prior private records, even when transport ignores abort', async t=>{
  const entered=delay(),release=delay();
  const { read,connect }=await app(t,async path=>{
    if(path==='/v1/numbers') return json({data:[{id:'n_fixture',phoneNumber:'+12025550101'}]});
    if(path.endsWith('/messages')) {entered.resolve(); await release.promise; return json({data:[{id:'m',body:'previous message marker'}]});}
    if(path==='/v1/usage') return json({stats:{callsLast30d:0}});
    return json({data:[]});
  });
  assert.equal((await connect()).status,200);
  const stale=read('/api/overview'); await entered.promise;
  try {assert.equal((await read('/api/session',{method:'POST',body:{demo:true}})).data.mode,'demo');}
  finally {release.resolve();}
  const dropped=await stale;
  assert.equal(dropped.status,409); assert.equal(dropped.data.code,'SESSION_CHANGED');
  assert.ok(!dropped.text.includes('previous message marker'));
  assert.equal((await read('/api/overview')).data.mode,'demo');
});

test('active key expires on idle; status reads do not extend retention',async t=>{
  const { read,connect }=await app(t,()=>json({data:[]}),{desktopIdleMs:45});
  assert.equal((await connect()).status,200);
  await new Promise(resolve=>setTimeout(resolve,90));
  statusView((await read('/api/status')).data,'setup');
  assert.equal((await read('/api/overview')).status,409);
});

test('desktop quit requires live application admission, clears state and closes the loopback server',async t=>{
  const { read,server }=await app(t,()=>assert.fail('unexpected provider request'));
  assert.equal((await read('/api/quit',{method:'POST',headers:{Origin:null}})).status,403);
  assert.equal((await read('/api/quit',{method:'POST',headers:{'x-ap-session':null}})).status,403);
  const closed=once(server,'close');
  assert.deepEqual((await read('/api/quit',{method:'POST'})).data,{closed:true});
  await closed;
  assert.equal(server.listening,false);
});
