import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { isLocalDocument, allowRequest, officialURL, mayWriteSanitizedClipboard } from '../desktop/electron/policy.mjs';

const origin = 'http://127.0.0.1:54321';
const launch = 'a'.repeat(64);
const approved = ['https://agentphone.ai/dashboard', 'https://agentphone.ai/settings', 'https://docs.agentphone.ai/usage'];
test('same secured homepage across every UI view and accessibility skip target',()=>{
  for(const frag of ['', '#main', '#overview', '#numbers', '#messages', '#calls', '#usage', '#settings', '#session='+launch]) {
    assert.equal(isLocalDocument(origin+'/'+frag,origin),true);
  }
  for(const url of [undefined, 'https://agentphone.ai/dashboard', origin+'/foo', origin+'/?session='+launch, origin+'/#some-unrecognized-view', origin+'/#session=bad','http://localhost:54321/','http://another@127.0.0.1:54321/']) {
    assert.equal(isLocalDocument(url,origin),false);
  }
});
test('renderer network confined to local packaged assets and read/connection transport',()=>{
  const request = (path, method, resourceType='xhr') => allowRequest({url:origin+path,method,resourceType},origin);
  assert.ok(request('/#session='+launch,'GET','mainFrame'));
  assert.ok(request('/#messages','GET','mainFrame'));
  assert.ok(request('/app.js','GET','script'));
  assert.ok(request('/settings.js','GET','script'));
  assert.ok(request('/styles.css','GET','stylesheet'));
  assert.ok(request('/brand-mark.svg','GET','image'));
  for(const [path,method,type] of [
    ['/brand-mark.svg?x=1','GET','image'], ['/brand-mark.svg#x','GET','image'],
    ['/brand-mark.svg','POST','image'], ['/brand-mark.svg','GET','mainFrame'],
    ['/brand-mark.svg','GET','subFrame'], ['/arbitrary.svg','GET','image']
  ]) assert.equal(request(path,method,type),false);
  assert.equal(allowRequest({url:'https://agentphone.ai/brand-mark.svg',method:'GET',resourceType:'image'},origin),false);
  assert.ok(request('/api/status','GET'));
  assert.ok(request('/api/overview?numberId=demo_primary','GET'));
  assert.ok(request('/api/session','POST'));
  assert.ok(request('/api/session','DELETE'));
  assert.ok(request('/api/quit','POST'));
  for (const [path,method,type] of [['/api/overview','POST'],['/api/session','GET'],['/api/quit','GET'],
    ['/api/overview','GET','mainFrame'],['/api/session?spy=1','POST'],['/api/status?spy=1','GET'],
    ['/api/numbers','GET'],['/app.js?spy=1','GET','script'],['/','GET','subFrame'],['/styles.css','POST','stylesheet']]) {
    assert.equal(request(path,method,type),false);
  }
  for(const url of ['https://evil.invalid/', approved[0], origin.replace('54321','9999')+'/', 'file:///tmp/sample', 'data:text/html,sample']) {
    assert.equal(allowRequest({url,method:'GET',resourceType:'xhr'},origin),false);
  }
});
test('external allowlist exact scheme, origin and destination; no arbitrary suffix/tokens',()=>{
  for(const url of approved) assert.equal(officialURL(url),url);
  for(const url of [null,'http://agentphone.ai/dashboard','https://agentphone.ai:443/dashboard','https://agentphone.ai.evil.invalid/dashboard','https://agentphone.ai@example.invalid/dashboard','https://agentphone.ai/dashboard?credential=fixture','https://agentphone.ai/settings#'+launch,'https://agentphone.ai/dashboard/','https://docs.agentphone.ai/other','file:///etc/passwd','javascript:void(0)']) assert.equal(officialURL(url),null);
});
test('only sanitized clipboard writes may be granted, same trusted top frame; no clipboard read',()=>{
  const d = {isMainFrame:true, requestingUrl:origin+'/#numbers'};
  assert.ok(mayWriteSanitizedClipboard('clipboard-sanitized-write',d,origin,origin));
  assert.ok(mayWriteSanitizedClipboard('clipboard-sanitized-write',d,origin+'/',origin));
  for(const detail of [null,{}, {...d,isMainFrame:false}, {...d,requestingUrl:approved[0]}]) {
    assert.equal(mayWriteSanitizedClipboard('clipboard-sanitized-write',detail,origin,origin),false);
  }
  assert.equal(mayWriteSanitizedClipboard('clipboard-sanitized-write',d,'http://127.0.0.1:54322',origin),false);
  for(const p of ['clipboard-read','deprecated-sync-clipboard-read','media','local-network','display-capture','notifications','geolocation']) {
    assert.equal(mayWriteSanitizedClipboard(p,d,origin,origin),false);
  }
});
test('sandbox preload observes genuine approved activations without providing IPC to the page',()=>{
  const code = readFileSync(new URL('../desktop/electron/outbound.cjs',import.meta.url),'utf8');
  const handlers = {};
  const sent = [];
  function stub(isMainFrame) {
    return { require(id){ assert.equal(id,'electron'); return {
      ipcRenderer: { send: (...args)=>sent.push(args) }
    }; }, process:{isMainFrame}, document:{addEventListener:(event,handler,capture)=>{ assert.equal(capture,true); handlers[event]=handler;}} };
  }
  runInNewContext(code,stub(false));
  assert.deepEqual(handlers,{});
  runInNewContext(code,stub(true));
  assert.deepEqual(Object.keys(handlers),['click','auxclick']);
  const fire=(type,options={})=>{
    const invoked=[];
    handlers[type]({isTrusted:true,button:0,defaultPrevented:false,
      target:{closest:()=>({href:approved[0]})},preventDefault:()=>invoked.push('prevent'),stopImmediatePropagation:()=>invoked.push('stop'),...options});
    return invoked;
  };
  for(const options of [{isTrusted:false},{defaultPrevented:true},{button:2},{target:null},
    {target:{closest:()=>({href:approved[0]+'?secret=fixture'})}},
    {target:{closest:()=>({href:'https://evil.invalid/'})}}]) assert.deepEqual(fire('click',options),[]);
  assert.deepEqual(sent,[]);
  for (const href of approved) assert.deepEqual(fire('click',{target:{closest:()=>({href})}}),['prevent','stop']);
  assert.deepEqual(fire('auxclick',{button:1}),['prevent','stop']);
  assert.deepEqual(sent, [...approved, approved[0]].map(href=>['agentphone:open-official',href]));
});


test('actual loopback serves exactly the packaged brand asset as a local SVG', async () => {
  const server = createApp({desktopSession:'a'.repeat(64)});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const endpoint = base + '/brand-mark.svg';
    const svg = readFileSync(new URL('../public/brand-mark.svg', import.meta.url));
    const response = await fetch(endpoint);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^image\/svg\+xml/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), svg);
    const ready = await fetch(endpoint, {method:'HEAD'});
    assert.equal(ready.status, 200);
    assert.equal(await ready.text(), '');
    const html = await (await fetch(base)).text();
    assert.match(html, /<title>Xiaosi-AgentPhone 号码管理台<\/title>/);
    assert.match(html, /rel="icon" type="image\/svg\+xml" href="\/brand-mark.svg"/);
    assert.match(html, /<img class="brand-mark" src="\/brand-mark.svg"/);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
