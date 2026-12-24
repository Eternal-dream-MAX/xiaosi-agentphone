// Tests the shipped script over actual loopback HTTP. This small DOM fixture tests
// event wiring and generated content, not browser layout, AT, or keyboard synthesis.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import vm from 'node:vm';
import { createApp } from '../server.mjs';

const asset = name => readFile(new URL('../public/' + name, import.meta.url), 'utf8');
const [html, core, settingsScript, css] = await Promise.all(['index.html','app.js','settings.js','styles.css'].map(asset));
const js=settingsScript+'\n'+core;
const routes = ['overview','numbers','messages','calls','usage','settings'];
class Element {
  constructor(tag = '', owner) {
    Object.assign(this, {tag, owner, children:[], attrs:{}, dataset:{}, listeners:{}, txt:'', value:'', hidden:false});
  }
  set textContent(x) { this.txt = String(x); this.children = []; }
  get textContent() { return this.txt + this.children.map(x => x.textContent).join(''); }
  append(...children) {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
      if (this.tag === 'select' && this.children.length === 1) this.value = child.value;
    }
  }
  replaceChildren(...children) { this.textContent = ''; this.append(...children); }
  all(check) { return this.children.flatMap(c => [...(check(c) ? [c] : []), ...c.all(check)]); }
  querySelector(s) { return this.all(c => '.'+c.className === s)[0]; }
  setAttribute(k,v) { this.attrs[k]=String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(k,fn) { (this.listeners[k] ??= []).push(fn); }
  async fire(k,event={}) { for(const fn of this.listeners[k]||[]) await fn(event); }
  focus() { this.owner.activeElement=this; }
  remove() { this.parent.children=this.parent.children.filter(e=>e!==this); }
}
async function wait(check) {
  const until=Date.now()+2500;
  while (!check()) { if(Date.now()>until) throw Error('Timed out waiting for UI'); await new Promise(r=>setTimeout(r,10)); }
}
async function app(t, desktop=false, provider=null, options={}) {
  const launch='test-launch-capability-only-000000000000000';
  let fetchCount=0;const upstream=[];
  const fetchImpl=async(url,opts)=>{
    if(!desktop) throw Error('Unexpected external request in demo');
    fetchCount++;upstream.push([new URL(url).pathname,opts.method]);
    if(opts.headers.Authorization!=='Bearer desktop-fixture-key') return Response.json({}, {status:401});
    if(provider)return provider(url,opts);
    if(new URL(url).pathname==='/v1/numbers') return Response.json({data:[{id:'desk_fixture',phoneNumber:'+12025550147',status:'active'}]});
    if(new URL(url).pathname==='/v1/usage') return Response.json({stats:{callsLast30d:0}});
    return Response.json({data:[]});
  };
  const server=createApp({apiKey:'',fetchImpl,...options.server,...(desktop?{desktopSession:launch}:{})});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{ await new Promise(resolve=>server.close(resolve)); });
  const base='http://127.0.0.1:'+server.address().port;
  const document={}; const e=tag=>new Element(tag,document);
  const ids=Object.fromEntries([...html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bid="([^"]+)"/gi)].map(m=>[m[2],e(m[1])]));
  const nav=[...html.matchAll(/<button\b[^>]*\bdata-view="([^"]+)"[^>]*>/gi)].map(m=>Object.assign(e('button'),{dataset:{view:m[1]}}));
  assert.deepEqual(nav.map(n=>n.dataset.view),routes,'the native navigation must expose all six views');
  Object.assign(document, {createElement:e,createTextNode:s=>Object.assign(e('text'),{textContent:s}),getElementById:k=>ids[k],querySelectorAll:()=>nav});
  let hash=desktop?'#session='+launch:'', hashChanged;
  const memory=new Map(),events=new Map(),idleTimers=[];document.hasFocus=()=>true;document.visibilityState='visible';
  const window={location:{pathname:'/',search:''}, history:{replaceState:(_,__,path)=>{hash=new URL(path,base).hash;}},
    sessionStorage:{getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)}, addEventListener:(key,fn)=>{events.set(key,fn);if(key==='hashchange') hashChanged=fn;}};
  Object.defineProperty(window.location,'hash',{get:()=>hash,set:value=>{ hash='#'+String(value).replace(/^#/,''); hashChanged?.(); }});
  let copied='', intercept=null;
  const requests=[];
  const fetchUI=async (route,opts={})=>{
    assert.equal(new URL(route,base).origin,base);
    if(!desktop) assert.equal(opts.method || 'GET','GET');
    else {
      assert.equal(opts.headers['X-AP-Session'],launch);
      if(opts.method && opts.method!=='GET'){
        assert.equal(opts.referrerPolicy,'same-origin');
        opts={...opts,headers:{...opts.headers,Origin:base}}; // UA's same-origin mutation header
      }
    }
    requests.push(route);
    return (intercept && await intercept(route)) || fetch(new URL(route,base),opts);
  };
  vm.runInNewContext(js,{document,window,fetch:fetchUI,navigator:{clipboard:{writeText:async x=>{ copied=x; }}},Intl,URLSearchParams,AbortController,SyntaxError,TypeError,setTimeout:(f,ms,...args)=>{if(ms===30*60*1000)idleTimers.push(f);return setTimeout(f,ms,...args).unref();},clearTimeout},{filename:'public/app.js'});
  await wait(()=>ids.mode.dataset.mode===(options.initial??(desktop?'setup':'demo'))&&(!desktop||options.initial==='live'||!ids['connect-submit'].disabled));
  const content=ids.content;
  const find=(predicate)=>{const node=content.all(predicate)[0]; assert.ok(node,'expected rendered control'); return node;};
  const label=x=>find(n=>n.attrs['aria-label']===x);
  const button=x=>find(n=>n.tag==='button' && n.textContent===x);
  const go=async v=>{await nav.find(x=>x.dataset.view===v).fire('click');assert.equal(nav.find(x=>x.attrs['aria-current']==='page')?.dataset.view,v);};
  return {base,ids,content,document,requests,upstream,fireIdle:()=>idleTimers.at(-1)?.(),emit:(name,event={})=>events.get(name)?.(event),go,find,label,button,memory,window,fetchCount:()=>fetchCount,copy:()=>copied, next:fn=>{intercept=fn;}, refresh:async()=>{await ids.refresh.fire('click'); await wait(()=>ids.content.attrs['aria-busy']==='false');}};
}

test('six views, active navigation and skip focus, read-only billing exit and safe demo connection',async t=>{
  const a=await app(t);
  assert.equal(a.ids['setup-guide'].hidden,false);
  assert.match(a.ids['setup-title'].textContent,/连接|实号/);
  assert.match(a.ids.context.textContent,/虚构|演示/);
  assert.equal(a.find(n=>n.className==='phone').textContent,'+1 (202) 555-0146','local display formats the owned number');
  assert.match(a.content.textContent,/最近通信/);
  const recent=a.find(n=>n.className==='recent-list');
  assert.equal(recent.children.length,3,'overview shows up to three recent records');
  const times=recent.all(n=>n.tag==='time').map(n=>Date.parse(n.dateTime));
  assert.equal(times.length,3); assert.ok(times.every(Number.isFinite)); assert.deepEqual(times,[...times].sort((a,b)=>b-a));
  const peers=recent.all(n=>n.className==='recent-peer');
  assert.equal(peers.length,3);
  for(const peer of peers) assert.match(peer.textContent,/^•••• \d{4}$/,'peers stay masked on overview');
  assert.doesNotMatch(recent.textContent,/TEST 123|这是一条演示短信|\+1|555[- ]?0118/,'overview must not surface SMS bodies or full peer numbers');
  await a.button('复制号码').fire('click'); assert.equal(a.copy(),'+12025550146');
  for (const v of routes.slice(1)) {
    await a.go(v); assert.equal(a.document.activeElement,a.ids['view-title']); assert.ok(a.content.textContent.length>10);
  }
  await a.go('usage');assert.match(a.content.textContent,/不是账单金额/);
  for(const link of a.content.all(el=>el.tag==='a')){
    assert.equal(new URL(link.href).protocol,'https:'); assert.ok(['agentphone.ai','docs.agentphone.ai'].includes(new URL(link.href).hostname)); assert.match(link.rel,/noreferrer/); assert.match(link.attrs['aria-label'],/在浏览器中打开/);
  }
  let prevented=false;
  await a.ids.skip.fire('click',{preventDefault(){prevented=true;}});
  assert.equal(prevented,true); assert.equal(a.document.activeElement,a.ids.main);
  assert.match(html,/<html lang="zh-CN">/); assert.match(html,/id="(?:main|view-title)"[^>]*tabindex="-1"/); assert.match(html,/<details[^>]*id="setup-guide"/);
  assert.match(html,/<section[^>]*id="connect-panel"[^>]*hidden/);
  assert.match(html,/href="https:\/\/agentphone\.ai\/settings"[^>]*target="_blank"[^>]*aria-label="打开官方设置（在浏览器中打开）"/);
  assert.doesNotMatch(js,/关闭这个标签页|在 Mac 上重新打开/);
  assert.match(html,/<input[^>]*id="api-key"[^>]*type="password"[^>]*autocomplete="off"/);
  assert.doesNotMatch(html,/<input[^>]+type="email"|<input[^>]+id="api-key"[^>]*name=/i);
  assert.doesNotMatch(js,/\b(?:localStorage|indexedDB|sendBeacon|WebSocket)\b/);
  assert.deepEqual([...js.matchAll(/sessionStorage\?\.setItem\(([^)]+)\)/g)].map(m=>m[1]),['"ap-launch",launch'],'only the local launch capability may be saved in the tab');
  for(const m of html.matchAll(/<(?:script|img|iframe)\b[^>]*\bsrc="([^"]+)"/gi)) assert.match(m[1],/^\/(?!\/)/);
  assert.match(html,/<title>Xiaosi-AgentPhone 号码管理台<\/title>/);
  assert.match(html,/<a class="brand" href="#overview"[^>]*aria-label="Xiaosi-AgentPhone 号码管理台：返回总览"/);
  assert.match(html,/<link rel="icon" type="image\/svg\+xml" href="\/brand-mark\.svg"/);
  const logo=await fetch(a.base+'/brand-mark.svg');
  assert.equal(logo.status,200);
  assert.match(logo.headers.get('content-type'),/^image\/svg\+xml/);
  assert.equal(await logo.text(),await asset('brand-mark.svg'));
  const home=await fetch(a.base); assert.equal(home.headers.get('cache-control'),'no-store');
  assert.match(home.headers.get('content-security-policy')||'',/connect-src 'self'/);
});

test('SMS privacy, directional local search, empty state, clear filters, calls and number selection',async t=>{
  const a=await app(t); await a.go('messages');
  const rows=()=>a.content.all(n=>n.className==='entry').length;
  const visiblePeer=/555-0118|5550118/;
  assert.equal(rows(),3); assert.doesNotMatch(a.content.textContent,/TEST 123/); assert.doesNotMatch(a.content.textContent,visiblePeer);
  const reveal=a.button('显示对方号码'); await reveal.fire('click'); assert.equal(a.find(n=>n.tag==='h3').textContent,'+1 (202) 555-0118');
  await reveal.fire('click'); assert.doesNotMatch(a.content.textContent,visiblePeer); assert.equal(a.find(n=>n.tag==='h3').textContent,'•••• 0118');
  const details=a.find(e=>e.tag==='details'); details.open=true; await details.fire('toggle');
  assert.match(a.content.textContent,/TEST 123/); details.open=false; await details.fire('toggle');
  assert.doesNotMatch(a.content.textContent,/TEST 123/);
  const dir=a.label('筛选通信方向'), search=a.label('搜索号码或短信内容'); const initialRequests=a.requests.length;
  search.value='test 123'; await search.fire('input'); assert.equal(rows(),1); assert.doesNotMatch(a.content.textContent,/TEST 123/);
  search.value=''; await search.fire('input');
  dir.value='outbound'; await dir.fire('change'); assert.equal(rows(),1);
  search.value='0107'; await search.fire('input'); assert.equal(rows(),0); assert.match(a.content.textContent,/没有匹配/);
  await a.button('清除筛选').fire('click'); assert.equal(rows(),3);
  assert.equal(a.document.activeElement,search); assert.equal(a.requests.length, initialRequests);
  const number=a.label('选择号码'); number.value='demo_second'; await number.fire('change');
  assert.match(a.content.textContent,/暂无短信/);
  a.next(path=>path.includes('demo_second') ? Response.json({error:'fixture'},{status:404}):null);
  await a.refresh(); assert.match(a.ids.context.textContent,/重置选择/); assert.equal(rows(),3);
  await a.go('calls'); assert.match(a.content.textContent,/58 秒/);
  await a.go('numbers'); assert.match(a.content.textContent,/下次续期/);
  await a.button('查看短信').fire('click'); assert.equal(a.ids['view-title'].textContent,'短信记录'); assert.equal(a.document.activeElement,a.ids['view-title']);
});

test('stale demo vs real read failure and reconnect; long private strings render as text only',async t=>{
  const a=await app(t);
  a.next(()=>Response.json({error:'fixture: unavailable'},{status:503}));
  await a.refresh(); assert.equal(a.ids.mode.dataset.mode,'stale'); assert.match(a.ids.context.textContent,/演示/); assert.equal(a.ids.error.hidden,false);
  const demo=await (await fetch(a.base+'/api/overview')).json();
  const live={...demo,mode:'live',numbers:[{id:'fixture',phoneNumber:'不间断名称'.repeat(30)}],selectedNumberId:'fixture',messages:[{from:'LONGSENDER'.repeat(30),direction:'inbound',body:'长正文'.repeat(150)+'<b>SYNTHETIC</b>'}],calls:[],errors:{},warnings:{}};
  // Local transport fixture only: a live-mode label is not proof of a real account sync.
  a.next(()=>Response.json(live)); await a.refresh();
  assert.equal(a.ids.mode.dataset.mode,'live'); assert.equal(a.ids.error.hidden,true); assert.equal(a.ids['setup-guide'].hidden,true);
  await a.go('messages'); assert.doesNotMatch(a.content.textContent,/LONGSENDER|SYNTHETIC/);
  await a.button('显示对方号码').fire('click'); assert.match(a.content.textContent,/LONGSENDER/);
  const details=a.find(n=>n.tag==='details'); details.open=true; await details.fire('toggle');
  const body=a.find(n=>n.className==='message-text'); assert.match(body.textContent,/<b>SYNTHETIC<\/b>/); assert.equal(body.children.length,0);
  a.next(()=>Response.json({...live,errors:{messages:'短信读取失败'}})); await a.refresh();
  assert.equal(a.ids.mode.dataset.mode,'partial'); assert.match(a.ids.context.textContent,/短信/); assert.match(a.content.textContent,/暂时无法读取/);
  a.next(()=>Response.json({...live,numbers:[],selectedNumberId:null,usage:null,errors:{numbers:'未授权',usage:'未授权'}})); await a.refresh();
  assert.equal(a.ids.mode.dataset.mode,'error'); assert.equal(a.ids['setup-guide'].hidden,false); assert.doesNotMatch(a.ids.context.textContent,/演示/);
  a.next(()=>Response.json(live)); await a.refresh(); assert.equal(a.ids.mode.dataset.mode,'live');
  assert.doesNotMatch(a.content.textContent,/LONGSENDER|SYNTHETIC/,'switching number resets disclosure');
});

test('static reflow safeguards for 320/390px: not a browser screenshot or WCAG audit',()=>{
  for(const width of [320,390]) {
    const blocks=[...css.matchAll(/@media\s*\(\s*max-width\s*:\s*(\d+)px\s*\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)].filter(m=>width<=Number(m[1])).map(m=>m[2]).join('\n');
    assert.match(blocks,/\.shell\s*\{[^}]*display\s*:\s*block/);
    assert.match(blocks,/repeat\(6,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(blocks,/min-height\s*:\s*44px/);
  }
  for(const selector of ['.entry h3','.message-text','.phone']) {
    const rule=css.split('}').find(r=>r.includes(selector+'{'));
    assert.match(rule||'',/overflow-wrap\s*:\s*anywhere/);
  }
});

test('desktop onboarding: tab token only, opt-in demo, fixture login, disconnect and quit',async t=>{
  const a=await app(t,true),i=a.ids;
  assert.deepEqual(a.requests,['/api/status']);assert.equal(i['connect-panel'].hidden,false);
  assert.equal(a.window.location.hash,'');assert.equal(a.memory.size,1);assert.equal(a.fetchCount(),0);
  const click=async id=>i[id].fire('click');
  const mode=m=>wait(()=>i.mode.dataset.mode===m);
  await click('try-demo');await mode('demo');await wait(()=>i['connect-panel'].hidden);assert.equal(a.fetchCount(),0);
  await click('account');i['api-key'].value='rejected-fixture';await i['connect-form'].fire('submit',{preventDefault(){}});
  await wait(()=>!i['connect-error'].hidden);assert.equal(i['api-key'].value,'');
  assert.doesNotMatch(i['connect-error'].textContent,/rejected-fixture/);
  i['api-key'].value='desktop-fixture-key';await i['connect-form'].fire('submit',{preventDefault(){}});
  await mode('live');assert.match(a.content.textContent,/555-0147/);assert.equal(i['api-key'].value,'');
  assert.equal(a.memory.size,1);assert.doesNotMatch(JSON.stringify([...a.memory]),/fixture-key/);
  // An incomplete business selection is not an expired session.
  a.next(()=>Response.json({error:'号码清单不完整'}, {status:409}));await a.refresh();
  assert.equal(i.mode.dataset.mode,'stale');assert.equal(i['connect-panel'].hidden,true);
  a.next(()=>Response.json({code:'SESSION_CHANGED',error:'本机连接状态已改变'}, {status:409}));await a.refresh();
  assert.equal(i['connect-panel'].hidden,false);assert.doesNotMatch(a.content.textContent,/555-0147/);
  a.next(null);i['api-key'].value='desktop-fixture-key';await i['connect-form'].fire('submit',{preventDefault(){}});
  await mode('live');await click('account');await wait(()=>i['connect-panel'].hidden===false&&i['connect-submit'].disabled===false);
  assert.doesNotMatch(a.content.textContent,/555-0147/);await click('quit-app');
  await wait(()=>i['view-title'].textContent==='应用已退出');assert.equal(a.memory.size,0);
  assert.match(i.context.textContent,/可以关闭此窗口/);assert.match(a.content.textContent,/重新打开 Xiaosi-AgentPhone 号码管理台/);
});

test('desktop demo visual workflow: editable SMS, exact preview, edit/cancel, confirmed send, Agent call and end',async t=>{
  const a=await app(t,true);
  await a.ids['try-demo'].fire('click');
  await wait(()=>a.ids.mode.dataset.mode==='demo'&&a.ids.content.attrs['aria-busy']==='false');
  await a.go('messages');
  assert.equal(a.button('预览短信').disabled,true,'first demo number has no registration');
  const picker=a.label('切换发件／主叫号码');picker.value='demo_second';await picker.fire('change');
  const to=a.label('收件／拨号号码'),body=a.label('短信正文');
  to.value='+12025550118';await to.fire('input');body.value='编辑之后发送 <synthetic>';await body.fire('input');
  await a.button('预览短信').fire('click');
  assert.match(a.content.textContent,/\+12025550191/);assert.match(a.content.textContent,/编辑之后发送 <synthetic>/);
  assert.equal(a.requests.filter(r=>r==='/api/outbound/commit').length,0);
  await a.button('返回编辑').fire('click');
  assert.equal(a.label('短信正文').value,'编辑之后发送 <synthetic>');
  await a.button('预览短信').fire('click');await a.button('确认发送').fire('click');
  await wait(()=>/演示：未发起真实通信/.test(a.content.textContent));
  assert.equal(a.requests.filter(r=>r==='/api/outbound/commit').length,1);
  assert.equal(a.fetchCount(),0,'demo uses no upstream');
  assert.doesNotMatch(a.content.textContent,/编辑之后发送 <synthetic>/,'sent body remains collapsed');
  const detail=a.find(e=>e.tag==='details');detail.open=true;await detail.fire('toggle');assert.match(a.content.textContent,/编辑之后发送 <synthetic>/);
  await a.button('编辑回复').fire('click');assert.equal(a.label('收件／拨号号码').value,'+12025550118');
  await a.go('calls');
  assert.match(a.content.textContent,/不使用本机麦克风/);
  let dial=a.label('收件／拨号号码');dial.value='+12025550118';await dial.fire('input');
  await a.button('预览外呼').fire('click');
  assert.match(a.content.textContent,/demo_agent_two/);
  await a.button('确认外呼').fire('click');
  await wait(()=>/响铃中/.test(a.content.textContent));
  await a.button('结束外呼').fire('click');await a.button('确认结束').fire('click');
  await wait(()=>/已结束/.test(a.content.textContent));
  assert.equal(a.requests.filter(r=>r==='/api/outbound/commit').length,3);assert.equal(a.fetchCount(),0);
});


for (const kind of ['sms','call']) test('ambiguous '+kind+' after provider accepted: no silent unblock on navigation, number switch or stale/empty history',async t=>{
  const own={id:'n_1',phoneNumber:'+12025550191',status:'active',type:'sms',outboundSms:'enabled',agentId:'agent_fixture',voiceRouting:{method:'agent'}};
  const second={...own,id:'n_2',phoneNumber:'+12025550192'};
  const writes=[];
  const a=await app(t,true,async(url,opts)=>{
    const path=new URL(url).pathname;
    if(opts.method==='POST'){
      writes.push({path,body:JSON.parse(opts.body)});
      if(writes.length===1)throw Error('fixture accepted then response lost');
      return Response.json({id:'accepted_2',status:kind==='sms'?'queued':'ringing',...(kind==='sms'?{from_number:second.phoneNumber,to_number:writes.at(-1).body.to_number}:{})});
    }
    if(path==='/v1/numbers')return Response.json({data:[own,second]});
    if(path==='/v1/numbers/n_1')return Response.json(own);
    if(path==='/v1/numbers/n_2')return Response.json(second);
    if(path==='/v1/usage')return Response.json({stats:{callsLast30d:0}});
    return Response.json({data:[]}); // Intentional lag despite the recorded write above.
  });
  a.ids['api-key'].value='desktop-fixture-key';
  await a.ids['connect-form'].fire('submit',{preventDefault(){}});
  await wait(()=>a.ids.mode.dataset.mode==='live'&&a.ids.content.attrs['aria-busy']==='false');
  const view=kind==='sms'?'messages':'calls', preview=kind==='sms'?'预览短信':'预览外呼', confirm=kind==='sms'?'确认发送':'确认外呼';
  const fill=async()=>{
    const to=a.label('收件／拨号号码');to.value='+12025550118';await to.fire('input');
    if(kind==='sms'){const body=a.label('短信正文');body.value='synthetic timeout';await body.fire('input');}
    await a.button(preview).fire('click');
    await a.button(confirm).fire('click');
  };
  await a.go(view);await fill();
  assert.equal(writes.length,1);
  assert.match(a.content.textContent,/结果未确认/);
  await a.go('overview');
  assert.match(a.ids.context.textContent,/结果未确认/);
  await a.go('settings');await wait(()=>a.ids.content.attrs['aria-busy']==='false');
  assert.match(a.content.textContent,/有一项通信结果未确认/);assert.match(a.ids.context.textContent,/结果未确认/);
  await a.go(kind==='sms'?'calls':'messages');
  assert.match(a.content.textContent,/结果未确认/,'the other communication view also blocks a new operation');
  assert.equal(a.content.all(n=>n.tag==='button'&&/预览短信|预览外呼/.test(n.textContent)).length,0);
  await a.go(view);
  assert.match(a.content.textContent,/结果未确认/,'navigation must not erase ambiguous outcome');
  a.next(path=>path.startsWith('/api/overview')?Response.json({error:'mock stale'},{status:503}):null);
  await a.refresh();assert.match(a.content.textContent,/结果未确认/);
  assert.equal(a.button('已核对，知悉风险并继续编辑').disabled,true,'stale data cannot dismiss warning');
  a.next(null);await a.refresh();assert.match(a.content.textContent,/结果未确认/);
  const picker=a.label('切换发件／主叫号码');picker.value='n_2';await picker.fire('change');
  assert.match(a.content.textContent,/结果未确认/);
  assert.match(a.content.textContent,/没有记录也不代表未执行/);
  assert.equal(a.content.all(n=>n.tag==='button'&&n.textContent===preview).length,0);
  assert.equal(writes.length,1);
  await a.button('已核对，知悉风险并继续编辑').fire('click');
  assert.equal(a.label('收件／拨号号码').value,'','new attempt starts with a fresh draft');
  assert.equal(writes.length,1,'acknowledgement does not submit');
  await fill();assert.equal(writes.length,2,'only a fresh explicit confirmation performs a second operation');
  assert.match(a.content.textContent,/官方已受理请求/);
});

test('settings user journey: six official sections, safe links, edit/cancel/create/rename/switch/return, no provider traffic',async t=>{
  const a=await app(t,true);await a.ids['try-demo'].fire('click');
  await wait(()=>a.ids.mode.dataset.mode==='demo'&&a.ids.content.attrs['aria-busy']==='false');
  assert.equal(a.requests.includes('/api/settings'),false,'settings are read only on demand');
  await a.go('settings');await wait(()=>a.content.textContent.includes('demo_sub_1'));
  for(const title of ['个人资料','项目名称','子账号','团队成员','API 密钥','删除整个账户'])assert.ok(a.content.textContent.includes(title),title);
  assert.match(a.content.textContent,/密钥所属账号 ID：demo_account/);
  assert.match(a.content.textContent,/不是账单/);assert.match(a.content.textContent,/30 天 · 按日/);
  for(const link of a.content.all(n=>n.tag==='a')){
    assert.ok(['https://agentphone.ai/settings','https://agentphone.ai/dashboard','https://agentphone.ai/billing'].includes(link.href));
    assert.equal(link.target,'_blank');assert.match(link.rel,/noopener noreferrer/);
    assert.match(link.attrs['aria-label'],/在浏览器中打开/);
  }
  const original=a.label('在官网核对并删除子账号：演示项目（在浏览器中打开）');
  assert.equal(original.href,'https://agentphone.ai/settings');assert.equal(original.listeners.click,undefined);
  const input=async v=>{const x=a.label('子账号名称');x.value=v;await x.fire('input');};
  const review=async label=>{await a.button(label).fire('click');await wait(()=>a.content.textContent.includes('确认设置操作'));};
  const send=async()=>{await a.button('确认设置操作').fire('click');await wait(()=>a.ids.content.attrs['aria-busy']==='false');};
  assert.equal(a.label('子账号名称').maxLength,200,'100 non-BMP Unicode characters need up to 200 UTF-16 units');
  await input('🌐'.repeat(101));const beforeTooLong=a.requests.length;await a.button('预览创建').fire('click');
  assert.match(a.content.textContent,/1 至 100 个字符/);assert.equal(a.requests.length,beforeTooLong);
  await input('🌐'.repeat(100));await review('预览创建');await a.button('返回编辑').fire('click');
  await input('演示项目');await a.button('预览创建').fire('click');
  assert.match(a.content.textContent,/已存在同名子账号/);assert.equal(a.requests.includes('/api/settings/commit'),false);
  await input('产品演示');await review('预览创建');
  assert.match(a.content.textContent,/新子账号名称：产品演示/);
  assert.equal(a.requests.filter(x=>x==='/api/settings/commit').length,0);
  await a.button('返回编辑').fire('click');assert.equal(a.label('子账号名称').value,'产品演示');
  await review('预览创建');await send();assert.match(a.content.textContent,/子账号已创建/);
  await input('更名后的项目');await a.label('预览改名：产品演示').fire('click');
  assert.match(a.content.textContent,/原名称：产品演示/);assert.match(a.content.textContent,/新名称：更名后的项目/);
  await send();assert.match(a.content.textContent,/名称已更新/);
  await a.label('切换至此账号：更名后的项目').fire('click');assert.match(a.content.textContent,/仅切换本应用/);
  await send();assert.match(a.content.textContent,/当前范围：子账号：demo_sub_2/);
  assert.doesNotMatch(a.content.textContent,/demo_sub_1|555-0146/);
  await a.go('numbers');assert.doesNotMatch(a.content.textContent,/555-0146/);
  assert.match(a.ids.context.textContent,/当前子账号：demo_sub_2/);
  await a.go('settings');await wait(()=>a.content.textContent.includes('预览返回默认账号'));
  await review('预览返回默认账号');await send();assert.match(a.content.textContent,/demo_sub_1/);
  await a.go('numbers');assert.match(a.content.textContent,/555-0146/);
  assert.equal(a.fetchCount(),0,'all demo steps including writes must stay local');
  assert.equal(a.memory.size,1,'no settings names, keys, drafts or receipts persisted');
});

test('settings partial/rejected/ambiguous reports stay distinct and no key/contacts/fees are leaked',async t=>{
  const a=await app(t,true);await a.ids['try-demo'].fire('click');
  await wait(()=>a.ids.content.attrs['aria-busy']==='false'&&a.ids.mode.dataset.mode==='demo');
  await a.go('settings');await wait(()=>a.content.textContent.includes('demo_sub_1'));
  const edit=async(name)=>{const x=a.label('子账号名称');x.value=name;await x.fire('input');await a.button('预览创建').fire('click');};
  const count=()=>a.requests.filter(x=>x==='/api/settings/commit').length;
  await edit('唯一性');a.next(route=>route==='/api/settings/commit'?Response.json({code:'SETTINGS_REJECTED',error:'官方拒绝设置操作'},{status:422}):null);
  await a.button('确认设置操作').fire('click');assert.match(a.content.textContent,/官方拒绝设置操作/);assert.doesNotMatch(a.content.textContent,/结果未确认/);
  a.next(null);await edit('可靠性');
  a.next(route=>route==='/api/settings/commit'?Response.json({code:'OUTCOME_UNKNOWN',error:'fixture'},{status:502}):null);
  await a.button('确认设置操作').fire('click');assert.match(a.content.textContent,/上次设置操作结果未确认/);const n=count();
  await a.go('usage');await a.go('settings');await wait(()=>a.content.textContent.includes('上次设置操作结果未确认'));
  await a.refresh();assert.match(a.content.textContent,/上次设置操作结果未确认/);assert.equal(count(),n);
  await a.button('已核对设置，重新编辑').fire('click');assert.equal(count(),n);assert.equal(a.label('子账号名称').value,'');
  const demoStatus=await(await fetch(a.base+'/api/status',{headers:{'X-AP-Session':a.memory.get('ap-launch')}})).json();
  a.next(route=>route==='/api/settings'?Response.json({scopeId:null,workspaceVersion:demoStatus.workspaceVersion,mode:'demo',accountId:null,subAccounts:null,usage:null,daily:null,monthly:null,errors:{subAccounts:'permission denied'},secret:'NEVER_SHOW_SECRET',email:'private@example.test'}):null);
  await a.refresh();assert.match(a.content.textContent,/列表未能核实/);assert.doesNotMatch(a.content.textContent,/已核实：当前列表为空|NEVER_SHOW|private@example/);
  assert.equal(a.content.all(x=>x.tag==='button'&&x.textContent==='预览创建').length,0);
  assert.equal(a.fetchCount(),0);
});

test('settings drops late responses on navigation and clears prior account on disconnect',async t=>{
  const a=await app(t,true);await a.ids['try-demo'].fire('click');await wait(()=>a.ids.mode.dataset.mode==='demo');
  let resolveRead;const deferred=new Promise(resolve=>{resolveRead=resolve;});
  a.next(route=>route==='/api/settings'?deferred:null);await a.go('settings');
  assert.match(a.content.textContent,/正在读取账号设置/);await a.go('numbers');
  resolveRead(Response.json({scopeId:null,mode:'demo',accountId:'OLD_PRIVATE_ACCOUNT',subAccounts:[],usage:null,daily:[],monthly:[],errors:{}}));
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(a.ids['view-title'].textContent,'我的号码');assert.doesNotMatch(a.content.textContent,/OLD_PRIVATE_ACCOUNT/);
  a.next(null);await a.go('settings');await wait(()=>a.content.textContent.includes('demo_account'));assert.doesNotMatch(a.content.textContent,/OLD_PRIVATE_ACCOUNT/);
  await a.ids['leave-demo'].fire('click');await wait(()=>!a.ids['connect-panel'].hidden);
  assert.doesNotMatch(a.content.textContent,/demo_account|demo_sub|OLD_PRIVATE_ACCOUNT/);
});


for(const where of ['read','prepare','commit'])test('invalid desktop capability at settings '+where+' hides previous account data',async t=>{
  const a=await app(t,true);
  // All records remain synthetic. A local capability rejection is different from
  // a successful settings snapshot with a provider-level 403 for one section.
  await a.ids['try-demo'].fire('click');
  await wait(()=>a.ids.content.attrs['aria-busy']==='false'&&a.ids.mode.dataset.mode==='demo');
  assert.match(a.content.textContent,/555-0146/);
  const target=where==='read'?'/api/settings':'/api/settings/'+where;
  a.next(route=>route===target?Response.json({desktop:true,error:'fixture unauthorized'},{status:403}):null);
  await a.go('settings');
  if(where!=='read'){
    await wait(()=>a.content.textContent.includes('demo_sub_1'));
    const x=a.label('子账号名称');x.value='权限测试';await x.fire('input');await a.button('预览创建').fire('click');
    if(where==='commit')await a.button('确认设置操作').fire('click');
  }
  await wait(()=>!a.ids['connect-panel'].hidden);
  // A real user can also change browser history; even that must not expose the old data.
  a.window.location.hash='overview';assert.equal(a.ids.content.hidden,true);assert.doesNotMatch(a.content.textContent,/555-0146|demo_sub_1|权限测试/);
  assert.match(a.ids['connect-error'].textContent,/旧记录已隐藏/);
  if(where==='commit')assert.match(a.ids['connect-error'].textContent,/核对结果/);
  assert.equal(a.fetchCount(),0);
});

test('outbound UI rejects stale workspace even after an A-to-B-to-A round trip with identical number IDs',async t=>{
  const a=await app(t,true);await a.ids['try-demo'].fire('click');
  await wait(()=>a.ids.content.attrs['aria-busy']==='false'&&a.ids.mode.dataset.mode==='demo');
  await a.go('messages');
  const number=a.label('切换发件／主叫号码');number.value='demo_second';await number.fire('change');
  const write=async(label,v)=>{const n=a.label(label);n.value=v;await n.fire('input');};
  await write('收件／拨号号码','+12025550118');await write('短信正文','OLD DRAFT');await write('搜索号码或短信内容','OLD VIEW');
  await a.button('显示对方号码').fire('click');
  const headers={'X-AP-Session':a.memory.get('ap-launch'),Origin:a.base,'Content-Type':'application/json'};
  const access=async()=> (await fetch(a.base+'/api/status',{headers})).json();
  const post=async(path,body)=>{const r=await fetch(a.base+'/api/settings/'+path,{method:'POST',headers,body:JSON.stringify(body)});
    assert.equal(r.status,200);return r.json();};
  const switchElsewhere=async(id)=>{
    const w=await access();const p=await post('prepare',{kind:'switch',id,expectedScopeId:w.scopeId,expectedWorkspaceVersion:w.workspaceVersion});
    return post('commit',{token:p.token});
  };
  const w=await access();await switchElsewhere('demo_sub_1');await switchElsewhere(null);
  assert.notEqual(w.workspaceVersion,(await access()).workspaceVersion);assert.equal((await access()).scopeId,null);
  await a.button('预览短信').fire('click');
  assert.match(a.ids.context.textContent,/范围已改变/);
  assert.equal(a.content.all(n=>n.textContent==='确认发送'&&n.tag==='button').length,0);
  assert.equal(a.label('收件／拨号号码').value,'');assert.equal(a.label('短信正文').value,'');assert.equal(a.label('搜索号码或短信内容').value,'');
  assert.equal(a.button('显示对方号码').attrs['aria-pressed'],'false');
  assert.equal(a.requests.filter(path=>path==='/api/outbound/commit').length,0);
  assert.equal(a.fetchCount(),0);
});

test('outbound renderer checks number and scope on preview, and rejects an acknowledgement for a different workspace',async t=>{
  const a=await app(t,true);await a.ids['try-demo'].fire('click');await wait(()=>a.ids.mode.dataset.mode==='demo'&&a.ids.content.attrs['aria-busy']==='false');
  const headers={'X-AP-Session':a.memory.get('ap-launch')};
  const {scopeId,workspaceVersion}=await(await fetch(a.base+'/api/status',{headers})).json();
  await a.go('messages');const num=a.label('切换发件／主叫号码');num.value='demo_second';await num.fire('change');
  const peer='+12025550118';const fill=async()=>{
    const to=a.label('收件／拨号号码');to.value=peer;await to.fire('input');
    const body=a.label('短信正文');body.value='fixture message';await body.fire('input');};
  await fill();
  const altVersion=workspaceVersion==='d'.repeat(32)?'e'.repeat(32):'d'.repeat(32);
  for(const override of [{from:'+12025550146'},{scopeId:'demo_sub_1'},{workspaceVersion:altVersion}]){
    a.next(path=>path==='/api/outbound/prepare'?Response.json({scopeId,workspaceVersion,mode:'demo',token:'a'.repeat(64),preview:{kind:'sms',numberId:'demo_second',body:'fixture message',to:peer,from:'+12025550191',scopeId,workspaceVersion,...override}}):null);
    await a.button('预览短信').fire('click');assert.equal(a.content.all(n=>n.tag==='button'&&n.textContent==='确认发送').length,0);
  }
  a.next(null);await a.button('预览短信').fire('click');
  a.next(path=>path==='/api/outbound/commit'?Response.json({accepted:true,mode:'demo',kind:'sms',scopeId,workspaceVersion:altVersion,id:'s_fixture'}):null);
  await a.button('确认发送').fire('click');
  assert.match(a.content.textContent,/结果未确认/);assert.equal(a.fetchCount(),0);
});

test('SMS readiness is read-only and distinguishes parent registration from child sender activation',async t=>{
  const requests=[];
  let childState='activating';
  const a=await app(t,true,async(url,opts)=>{
    const path=new URL(url).pathname,scope=opts.headers['X-Sub-Account-Id']||null;
    requests.push({path,method:opts.method,scope});
    assert.equal(opts.method,'GET','no provider mutation is needed to inspect readiness');
    if(path==='/v1/numbers')return Response.json({data:[{id:'fixture_sender',type:'sms',status:'active',
      phoneNumber:scope?'+12025550192':'+12025550191',outboundSms:scope?childState:'registration_required'}]});
    if(path==='/v1/me')return Response.json({account_id:'fixture_parent'});
    if(path==='/v1/sub-accounts')return Response.json({data:[{id:'child_fixture',name:'测试子账号'}],total:1});
    if(path==='/v1/usage')return Response.json({stats:{callsLast30d:0}});
    return Response.json({data:[]});
  });
  a.ids['api-key'].value='desktop-fixture-key';await a.ids['connect-form'].fire('submit',{preventDefault(){}});
  await wait(()=>a.ids.mode.dataset.mode==='live'&&a.ids.content.attrs['aria-busy']==='false');
  await a.go('messages');
  const note=()=>a.find(n=>n.className==='quality-note').textContent;
  assert.match(note(),/当前范围：默认账号.*registration_required.*同一账号范围内的既有短信登记.*登记获批不等于号码已激活.*不要为查询状态重复付费登记/);
  assert.match(a.content.textContent,/555-0191/);
  assert.equal(a.button('预览短信').disabled,true);
  await a.go('settings');await wait(()=>a.content.textContent.includes('测试子账号'));
  await a.label('切换至此账号：测试子账号').fire('click');
  await a.button('确认设置操作').fire('click');await wait(()=>a.ids.content.attrs['aria-busy']==='false');
  await a.go('messages');
  assert.match(note(),/当前范围：子账号：child_fixture.*正在激活.*稍后刷新.*不要重新登记/);
  assert.match(a.content.textContent,/555-0192/);assert.doesNotMatch(a.content.textContent,/555-0191/);
  assert.equal(a.button('预览短信').disabled,true);
  childState=null;await a.refresh();assert.match(note(),/尚未取得.*不要据此发起付费登记/);
  childState='enabled';await a.refresh();assert.equal(a.button('预览短信').disabled,false);
  assert.ok(requests.some(q=>q.scope==='child_fixture'&&q.path==='/v1/numbers'));
  assert.ok(requests.every(q=>q.method==='GET'&&!q.path.startsWith('/v1/register')));
  assert.equal(a.requests.filter(x=>x.startsWith('/api/outbound/')).length,0);
});


// The vault in these renderer tests is deliberately an in-memory sentinel, NOT an OS
// keychain. Native adapter behaviour and actual opaque on-disk storage have separate tests.
function syntheticVault(initial=false,available=true){
  let saved=initial;let writes=0;
  return {state:()=>({available,saved}),read:async()=>({key:'desktop-fixture-key',rotate:false}),
    seal:async()=>Buffer.from('opaque-fixture'),put:()=>{saved=true;writes++;},forget:()=>{saved=false;},
    count:()=>writes};
}
const connected=a=>wait(()=>a.ids.mode.dataset.mode==='live'&&a.ids['connect-panel'].hidden&&a.ids.content.attrs['aria-busy']==='false');
const connectFixture=async a=>{
  a.ids['api-key'].value='desktop-fixture-key';await a.ids['connect-form'].fire('submit',{preventDefault(){}});
  await connected(a);
};
test('installed UI: remember once; restart uses no input; buttons express quit versus forgetting',async t=>{
  const vault=syntheticVault();const server={credentialVault:vault};
  const a=await app(t,true,null,{server});
  assert.equal(a.ids['remember-key'].checked,true);assert.equal(a.ids['connect-submit'].textContent,'连接并安全记住');
  await connectFixture(a);assert.equal(vault.state().saved,true);assert.equal(vault.count(),1);
  assert.match(a.ids.account.textContent,/断开并忘记/);
  await a.ids['quit-app'].fire('click');await wait(()=>a.ids['view-title'].textContent==='应用已退出');
  assert.equal(vault.state().saved,true);const b=await app(t,true,null,{server,initial:'live'});await connected(b);
  assert.equal(b.ids['api-key'].value,'');assert.equal(vault.count(),1);
  assert.deepEqual(b.requests.slice(0,3),['/api/status','/api/session','/api/overview']);
  assert.ok(b.upstream.length>0&&b.upstream.every(([,method])=>method==='GET'));
  assert.doesNotMatch(JSON.stringify([...b.memory]),/desktop-fixture-key/);
  await b.ids.account.fire('click');await wait(()=>!b.ids['connect-panel'].hidden&&!b.ids['connect-submit'].disabled);
  assert.equal(vault.state().saved,false);assert.equal(b.ids['forget-saved'].hidden,true);
  const c=await app(t,true,null,{server});assert.deepEqual(c.requests,['/api/status']);assert.equal(c.fetchCount(),0);
});
test('installed UI: unchecked and unavailable storage never promise to remember; no store write',async t=>{
  for(const available of [true,false]){
    const v=syntheticVault(false,available),a=await app(t,true,null,{server:{credentialVault:v}});
    assert.equal(a.ids['remember-key'].disabled,!available);assert.equal(a.ids['remember-key'].checked,available);
    if(available){a.ids['remember-key'].checked=false;await a.ids['remember-key'].fire('change');}
    assert.equal(a.ids['connect-submit'].textContent,'仅本次连接');await connectFixture(a);
    assert.equal(a.ids.account.textContent,'断开连接');assert.equal(v.count(),0);
  }
});
test('installed UI: restricted key remains, demo never touches the official service and leaving restores with reads only',async t=>{
  let code=403;const v=syntheticVault(true),a=await app(t,true,(url)=>Response.json(new URL(url).pathname==='/v1/usage'?{stats:{callsLast30d:0}}:{data:[]},{status:code}),{server:{credentialVault:v}});
  assert.equal(v.state().saved,true);assert.match(a.ids['connect-error'].textContent,/权限/);const n=a.fetchCount();
  for(let i=0;i<10;i++)await a.emit('focus');assert.equal(a.fetchCount(),n);
  await a.ids['try-demo'].fire('click');await wait(()=>a.ids.mode.dataset.mode==='demo'&&a.ids.content.attrs['aria-busy']==='false');
  assert.equal(a.fetchCount(),n);assert.equal(v.state().saved,true);
  code=200;await a.ids['leave-demo'].fire('click');await connected(a);
  assert.equal(a.ids['api-key'].value,'');assert.equal(v.count(),0);assert.equal(v.state().saved,true);
  assert.ok(a.upstream.every(([,method])=>method==='GET'));
});
test('installed UI: revoked key stops automatically; retries and old numbers disappear',async t=>{
  const v=syntheticVault(true);const a=await app(t,true,()=>Response.json({},{status:401}),{server:{credentialVault:v}});
  assert.equal(a.ids['restore-saved'].hidden,true);assert.equal(v.state().saved,false);
  assert.match(a.ids['connect-error'].textContent,/撤销|未获官方认可/);
  for(let i=0;i<20;i++)await a.emit('focus');assert.equal(a.fetchCount(),1);
  assert.doesNotMatch(a.content.textContent,/555-0147/);
});

test('focused unattended desktop remains masked after the privacy timer; first genuine return reads only',async t=>{
  const vault=syntheticVault(true),a=await app(t,true,null,{server:{credentialVault:vault},initial:'live'});await connected(a);
  const before=a.fetchCount();a.fireIdle();
  assert.equal(a.ids['connect-panel'].hidden,false);assert.doesNotMatch(a.content.textContent,/555-0147/);assert.equal(vault.state().saved,true);
  await a.emit('pointerdown',{isTrusted:false});await new Promise(r=>setTimeout(r,25));assert.equal(a.fetchCount(),before);
  await a.emit('pointerdown',{isTrusted:true,target:{closest:()=>({})}});assert.equal(a.fetchCount(),before,'never preempt an explicit forget or new key');
  await a.emit('keydown',{isTrusted:true});await connected(a);assert.match(a.content.textContent,/555-0147/);
  assert.ok(a.upstream.every(([,method])=>method==='GET'));assert.equal(vault.count(),0);
});

test('rate-limit retains key; network-online or focus must not bypass provider backoff',async t=>{
  const v=syntheticVault(true),a=await app(t,true,()=>Response.json({},{status:429}),{server:{credentialVault:v}});
  assert.equal(v.state().saved,true);assert.match(a.ids['connect-error'].textContent,/请求受限/);
  await a.emit('online');await a.emit('focus');await new Promise(r=>setTimeout(r,20));
  assert.equal(a.fetchCount(),1);
});

test('unlock at first use: user can probe OS storage without a stored key or a single provider read',async t=>{
  const v=syntheticVault(false,false);let unlocked=false;
  v.state=()=>({saved:false,available:unlocked});v.refreshAvailability=async()=>{unlocked=true;return true;};
  const a=await app(t,true,null,{server:{credentialVault:v}});
  assert.equal(a.ids['restore-saved'].hidden,false);assert.equal(a.ids['restore-saved'].textContent,'重新检测安全存储');
  assert.equal(a.ids['remember-key'].checked,false);
  await a.ids['restore-saved'].fire('click');await wait(()=>a.ids['remember-key'].checked&&!a.ids['connect-submit'].disabled);
  assert.equal(a.fetchCount(),0);assert.equal(v.count(),0);assert.match(a.ids['connect-error'].textContent,/安全存储已就绪/);
});

test('visible app version identifies the installed copy and cannot drift from package metadata',async()=>{
  const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  assert.equal(html.match(/id="installed-version">v([^<]+)</)?.[1],version);
});
