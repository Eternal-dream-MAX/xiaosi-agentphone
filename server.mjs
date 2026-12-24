import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const BASE = 'https://api.agentphone.ai';
const HOST = '127.0.0.1';
const LIMITS = Object.freeze({ numbers: 100, messages: 100, calls: 100 });
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/settings.js': ['settings.js', 'text/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/brand-mark.svg': ['brand-mark.svg', 'image/svg+xml; charset=utf-8']
};
const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

const str = (value, max = 256) => typeof value === 'string' ? value.slice(0, max) : null;
const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const boolean = value => typeof value === 'boolean' ? value : null;
// Require a timestamp with an explicit zone; Date.parse("0") and local-time guesses invent dates.
const date = value => typeof value === 'string' && value.length <= 48 &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
  Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const obj = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const numberRow = n => ({
  id: n.id, phoneNumber: str(n.phoneNumber), status: str(n.status),
  type: str(n.numberType ?? n.type), createdAt: date(n.createdAt ?? n.purchasedAt), expiresAt: date(n.expiresAt), renewsAt: date(n.renewsAt),
  inboundCallsEnabled: boolean(n.inboundCallsEnabled), outboundSms: str(n.outboundSms),
  agentAttached: typeof n.agentId === 'string' && ID.test(n.agentId), voiceRouting: str(n.voiceRouting?.method)
});
function e164(value) {
  const compact = typeof value === 'string' ? value.replace(/[ ()-]/g, '') : '';
  return /^\+[1-9]\d{6,14}$/.test(compact) ? compact : null;
}
function messageRow(m, ownNumber) {
  const from = str(m.from_ ?? m.fromNumber ?? m.from), to = str(m.to ?? m.toNumber);
  const endpoint = value => e164(value) || (typeof value === 'string' && /^\d{3,6}$/.test(value) ? value : null);
  const own = e164(ownNumber), sender = endpoint(from), recipient = endpoint(to);
  let direction = str(m.direction);
  // The guide's historical examples omit direction. Accept recognized short-code peers, but never infer from a missing or ambiguous endpoint.
  if (!direction && own && sender && recipient && (sender === own) !== (recipient === own)) {
    direction = recipient === own ? 'inbound' : 'outbound';
  }
  return {
    id: m.id, from, to,
    body: str(m.body, 16000), createdAt: date(m.receivedAt ?? m.sentAt ?? m.createdAt),
    direction, channel: str(m.channel), status: str(m.status)
  };
}
const callRow = c => ({
  id: c.id, from: str(c.fromNumber ?? c.from), to: str(c.toNumber ?? c.to),
  createdAt: date(c.startedAt ?? c.createdAt), direction: str(c.direction),
  status: str(c.status), durationSeconds: integer(c.durationSeconds)
});
const usageRow = u => {
  if (!obj(u) || (!obj(u.stats) && !obj(u.numbers))) throw new ProviderError('格式');
  const result = {
    messagesLast30d: integer(u.stats?.messagesLast30d),
    callsLast30d: integer(u.stats?.callsLast30d),
    webhookDeliveriesLast30d: integer(u.stats?.webhookDeliveriesLast30d),
    numbersUsed: integer(u.numbers?.used),
    numbersLimit: integer(u.numbers?.limit),
    numbersRemaining: integer(u.numbers?.remaining)
  };
  if (Object.values(result).every(value => value === null)) throw new ProviderError('格式');
  return result;
};

class ProviderError extends Error {}
class LocalError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function friendly(status) {
  if (status === 401 || status === 403) return 'AgentPhone 未授权，请检查本机 API 密钥和项目权限。';
  if (status === 404) return 'AgentPhone 未返回该资源，请检查号码和项目。';
  if (status === 429) return '官方接口访问频繁，请稍后再刷新。';
  if (status >= 300 && status < 400) return '官方接口返回重定向，应用没有转发密钥。';
  return 'AgentPhone 暂时无法提供这一项，请稍后重试。';
}
async function readBoundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError('官方接口没有返回有效数据。');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 12 * 1024 * 1024) throw new Error('response limit');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    await reader.cancel().catch(() => {});
    throw new ProviderError('官方接口响应异常或过大，请稍后重试。');
  } finally {
    reader.releaseLock();
  }
}
function liveProvider(key, fetchImpl, lifetime, onRejected) {
  return async (resource, id, payload, scopeId=null) => {
    // No raw user URL becomes an upstream target. Validation is repeated at this boundary.
    if ((['messages','calls','number','end','renameSub'].includes(resource)) && (typeof id !== 'string' || !ID.test(id))) {
      throw new ProviderError('号码标识无效。');
    }
    if (scopeId !== null && !validId(scopeId)) throw new ProviderError('账户作用域无效。');
    if (scopeId !== null && ['subs','createSub','renameSub'].includes(resource)) throw new ProviderError('仅主账号可管理子账号。');
    if (lifetime?.aborted) throw new ProviderError('本机连接已断开。');
    const paths = {
      numbers: '/v1/numbers?limit=100&offset=0',
      usage: '/v1/usage', me:'/v1/me', subs:'/v1/sub-accounts?limit=500&offset=0',
      daily:'/v1/usage/daily?days=30', monthly:'/v1/usage/monthly?months=6',
      createSub:'/v1/sub-accounts', renameSub:'/v1/sub-accounts/'+id,
      messages: '/v1/numbers/' + id + '/messages?limit=100',
      calls: '/v1/numbers/' + id + '/calls?limit=100&offset=0',
      number: '/v1/numbers/' + id,
      send: '/v1/messages', dial: '/v1/calls', end: '/v1/calls/' + id + '/end'
    };
    const path = Object.hasOwn(paths, resource) ? paths[resource] : null;
    if (!path) throw new ProviderError('未知接口。');
    const method = resource==='renameSub' ? 'PATCH' : ['send','dial','end','createSub'].includes(resource) ? 'POST' : 'GET';
    let response;
    try {
      response = await fetchImpl(BASE + path, {
        method, redirect: 'manual', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', ...(scopeId!==null && resource!=='me' ? {'X-Sub-Account-Id':scopeId} : {}), ...(payload ? {'Content-Type':'application/json'} : {}) },
        ...(payload ? {body:JSON.stringify(payload)} : {}),
        signal: lifetime ? AbortSignal.any([lifetime, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000)
      });
    } catch {
      throw new ProviderError('未能连接 AgentPhone 或请求超时，请检查网络后重试。');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if(response.status===401 && (resource==='me'||(resource==='numbers'&&scopeId===null)))onRejected?.();
      const error = new ProviderError(friendly(response.status));
      error.upstreamStatus = response.status;
      throw error;
    }
    return readBoundedJson(response);
  };
}

function demoProvider(now) {
  const writes = {messages: [], calls: []};
  let nextSub=1;
  const subs=[{id:'demo_sub_1',name:'演示项目'}];
  return async (resource, id, payload, scopeId=null) => {
    if(resource==='me')return {account_id:'demo_account'};
    if(resource==='subs')return {data:subs.map(x=>({...x}))};
    if(resource==='createSub'){
      const row={id:'demo_sub_'+(++nextSub),name:payload.name};subs.push(row);return {...row};
    }
    if(resource==='renameSub'){
      const row=subs.find(x=>x.id===id);if(!row)throw new ProviderError('不存在');
      row.name=payload.name;return {...row};
    }
    if(resource==='daily'||resource==='monthly'){
      const day=new Date(now()).toISOString().slice(0,10);
      return {data:scopeId?[]:[{[resource==='daily'?'date':'month']:resource==='daily'?day:day.slice(0,7),
        messages:6+writes.messages.length,calls:2+writes.calls.length,webhooks:0}],
        ...(resource==='daily'?{days:30}:{months:6})};
    }
    if(scopeId){
      if(!subs.some(x=>x.id===scopeId))throw new ProviderError('不存在');
      if(resource==='usage')return {stats:{messagesLast30d:0,callsLast30d:0},numbers:{used:0}};
      if(resource==='numbers')return {data:[]};
      throw new ProviderError('演示子项目中没有该资源。');
    }
    const ago = mins => new Date(now() - mins * 60000).toISOString();
    const numbers = [
      { id: 'demo_primary', phoneNumber: '+12025550146', status: 'active', type: 'sms', createdAt: ago(9360), renewsAt: ago(9360 - 43200), inboundCallsEnabled: true, outboundSms: 'registration_required', agentId:'demo_agent', voiceRouting:{method:'agent'} },
      { id: 'demo_second', phoneNumber: '+12025550191', status: 'active', type: 'sms', createdAt: ago(5120), renewsAt: ago(5120 - 43200), inboundCallsEnabled: false, outboundSms: 'enabled', agentId:'demo_agent_two', voiceRouting:{method:'agent'} }
    ];
    if(resource==='numbers')return {data:numbers,hasMore:false};
    if(resource==='number')return numbers.find(n=>n.id===id);
    if(resource==='send'){
      const row={id:'demo_msg_'+randomBytes(8).toString('hex'),from_:numbers.find(n=>n.id===payload.number_id).phoneNumber,to:payload.to_number,body:payload.body,createdAt:ago(0),direction:'outbound',channel:'sms',status:'queued',numberId:payload.number_id};
      writes.messages.unshift(row); writes.messages.length=Math.min(writes.messages.length,100); return {id:row.id,status:row.status,from_number:row.from_,to_number:row.to};
    }
    if(resource==='dial'){
      const row={id:'demo_call_'+randomBytes(8).toString('hex'),fromNumber:numbers.find(n=>n.id===payload.fromNumberId).phoneNumber,toNumber:payload.toNumber,startedAt:ago(0),direction:'outbound',status:'ringing',numberId:payload.fromNumberId};
      writes.calls.unshift(row); writes.calls.length=Math.min(writes.calls.length,100); return row;
    }
    if(resource==='end'){const row=writes.calls.find(c=>c.id===id); if(resource==='end'&&row)row.status='completed'; return row;}
    if (resource === 'usage') return { stats: { messagesLast30d: 6+writes.messages.length, callsLast30d: 2+writes.calls.length, webhookDeliveriesLast30d: 0 }, numbers: { used: 2, limit: 3, remaining: 1 } };
    if (id === 'demo_second') return { data: (writes[resource]||[]).filter(r=>r.numberId===id), hasMore: false };
    if (resource === 'messages') return { data: [
      ...writes.messages.filter(r=>r.numberId===id),
      { id: 'demo_msg_01', from_: '+12025550118', to: '+12025550146', body: 'TEST 123 · 这是一条演示短信，不是真实收件。', receivedAt: ago(8), direction: 'inbound', channel: 'sms', status: 'received' },
      { id: 'demo_msg_02', from_: '+12025550146', to: '+12025550118', body: '已看到你的留言，谢谢。', createdAt: ago(41), direction: 'outbound', channel: 'sms', status: 'delivered' },
      { id: 'demo_msg_03', from_: '+12025550107', to: '+12025550146', body: '请问能否确认明天的安排？', receivedAt: ago(79), direction: 'inbound', channel: 'sms', status: 'received' }
    ], hasMore: false };
    if (resource === 'calls') return { data: [
      ...writes.calls.filter(r=>r.numberId===id),
      { id: 'demo_call_01', fromNumber: '+12025550118', toNumber: '+12025550146', startedAt: ago(42), direction: 'inbound', status: 'completed', durationSeconds: 58 },
      { id: 'demo_call_02', fromNumber: '+12025550146', toNumber: '+12025550107', startedAt: ago(187), direction: 'outbound', status: 'failed', durationSeconds: 0 }
    ], hasMore: false };
    return { data: [], hasMore: false };
  };
}
function listRows(payload, project, limit) {
  // Current public responses use {data,...}; tolerate a bare list from older versions.
  const rows = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(rows)) throw new ProviderError('官方接口的数据格式与预期不符。');
  const total = integer(payload?.total), hasMore = boolean(payload?.hasMore);
  if (!rows.length && (hasMore === true || (total !== null && total > 0))) {
    throw new ProviderError('官方接口报告存在记录，但没有返回当前页，暂时无法确认数据。');
  }
  const window = rows.slice(0, limit);
  const validId = row => obj(row) && typeof row.id === 'string' && ID.test(row.id);
  const counts = new Map();
  for (const row of window) if (validId(row)) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  // A conflicting identifier must never choose a number or attribute history to it.
  const valid = window.filter(row => validId(row) && counts.get(row.id) === 1);
  if (window.length && !valid.length) throw new ProviderError('官方接口返回了记录，但没有格式正确且标识唯一的记录。');
  return {
    rows: valid.map(project),
    skipped: window.length - valid.length,
    truncated: rows.length > limit || hasMore === true || (total !== null && total > rows.length) ||
      (hasMore === null && total === null && rows.length >= limit)
  };
}
function send(res, status, data, type = 'application/json; charset=utf-8', head = false) {
  const body = type.startsWith('application/json') ? JSON.stringify(data) : data;
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(head ? undefined : body);
}
function originPermitted(req, port) {
  const host = req.headers.host;
  if (host !== HOST + ':' + port && host !== 'localhost:' + port) return false;
  if (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}
const SESSION_BODY_LIMIT = 2048;
const KEY_FORMAT = /^[!-~]{1,512}$/;
async function readJsonInput(req, maxBytes = SESSION_BODY_LIMIT) {
  if (req.headers['content-encoding'] ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
    req.resume();
    throw new LocalError(415, '连接请求需要 JSON 格式。');
  }
  if (Number(req.headers['content-length']) > maxBytes) {
    req.resume();
    throw new LocalError(413, '连接请求过大。');
  }
  const chunks = [];
  let count = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    count += part.length;
    if (count > maxBytes) {
      req.resume();
      throw new LocalError(413, '连接请求过大。');
    }
    chunks.push(part);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
  if (!obj(input)) throw new LocalError(400, '请求数据无效。');
  return input;
}
async function readSessionInput(req) {
  const input=await readJsonInput(req);
  const keys=Object.keys(input);
  if(keys.length===1 && input.demo===true)return {demo:true};
  if(keys.length===2 && typeof input.expectedWorkspaceVersion==='string' && /^[a-f0-9]{32}$/.test(input.expectedWorkspaceVersion)){
    const action=keys.find(k=>k!=='expectedWorkspaceVersion');
    if(['restore','leaveDemo','checkStorage'].includes(action)&&input[action]===true)return {[action]:true,expectedWorkspaceVersion:input.expectedWorkspaceVersion};
  }
  if(keys.every(k=>['apiKey','remember'].includes(k))&&typeof input.apiKey==='string'&&KEY_FORMAT.test(input.apiKey.trim()) &&
     (!Object.hasOwn(input,'remember')||typeof input.remember==='boolean'))return {apiKey:input.apiKey.trim(),remember:input.remember===true};
  throw new LocalError(400, '请粘贴有效的项目 API Key，不要输入邮箱、验证码或密码。');
}
const confirmExpired = () => new LocalError(409, '确认已失效，请重新核对内容。', 'CONFIRM_EXPIRED');
const uncertain = () => new LocalError(502, '通信结果未确认，可能已执行。请先检查官方记录，不要直接重发或重拨。', 'OUTCOME_UNKNOWN');
const validId = v => typeof v==='string' && ID.test(v);
const activeCall = v => ['queued','ringing','answered','in-progress','in_progress','initiated','pending'].includes(v);
function normalizeOutbound(input) {
  const {kind,numberId}=input;
  const keys=Object.keys(input);
  const allowed=kind==='sms'?['kind','numberId','to','body']:kind==='call'?['kind','numberId','to']:kind==='end'?['kind','numberId','callId']:null;
  if(!allowed || keys.length!==allowed.length || keys.some(k=>!allowed.includes(k)) || !validId(numberId)) throw new LocalError(400,'操作内容或号码无效。');
  if(kind==='end'){
    if(!validId(input.callId))throw new LocalError(400,'通话标识无效。');
    return {kind,numberId,callId:input.callId};
  }
  const to=e164(input.to);
  if(!to)throw new LocalError(400,'请输入带国家区号的国际号码，例如 +12025550123。');
  if(kind==='sms' && (typeof input.body!=='string'||!input.body.trim()||input.body.length>1600))throw new LocalError(400,'请输入 1–1600 字符的非空短信。');
  return {kind,numberId,to,...(kind==='sms'?{body:input.body}:{})};
}
async function verifiedTarget(provider, draft) {
  let n;
  try{n=await provider('number',draft.numberId);}catch{throw new LocalError(502,'无法重新确认所选号码，请刷新后再试。');}
  if(!obj(n)||n.id!==draft.numberId||n.status!=='active'||!e164(n.phoneNumber))throw new LocalError(409,'所选号码并非已确认的使用中号码。');
  const from=e164(n.phoneNumber);
  if(draft.kind==='sms'){
    if((n.numberType??n.type)!=='sms'||n.outboundSms!=='enabled') throw new LocalError(409,'仅已开通发送的标准 SMS 号码可发短信。请先在官方后台完成登记与激活。');
    return {...draft,from};
  }
  if(draft.kind==='call'){
    if((n.numberType??n.type)!=='sms'||!validId(n.agentId)||n.voiceRouting?.method==='sip_trunk')throw new LocalError(409,'此号码没有可确认的语音 Agent 外呼能力。请在官方后台检查绑定；真人语音需要单独 SIP 接入。');
    return {...draft,from,agentId:n.agentId};
  }
  let c;
  try{c=listRows(await provider('calls',draft.numberId),row=>row,LIMITS.calls).rows.find(row=>row.id===draft.callId);}catch{throw new LocalError(502,'无法确认通话状态，请先刷新。');}
  if(!obj(c)||c.id!==draft.callId||c.direction!=='outbound'||(c.phoneNumberId!=null&&c.phoneNumberId!==draft.numberId)||e164(c.fromNumber??c.from)!==from||!e164(c.toNumber??c.to)||!activeCall(c.status))throw new LocalError(409,'无法确认这是当前号码正在进行的外呼。');
  return {...draft,from,to:e164(c.toNumber??c.to)};
}
function providerWriteError(error){
  const status=error?.upstreamStatus;
  if(status===402)return new LocalError(402,'官方拒绝：外呼或发送资格/余额不足，请到官方后台核对。');
  // 409 also carries DELIVERY_UNCONFIRMED, so never classify it as a failed send.
  if(status===429)return new LocalError(429,'官方限制请求频率或并发，请核对记录后再操作。');
  if([400,401,403,404,422].includes(status))return new LocalError(422,'官方拒绝此通信操作，请核对号码、权限、发送登记及资格。');
  return uncertain();
}
// Settings responses are allowlisted and projected, never raw provider JSON. Collection
// endpoints whose response schema is open must fail closed on unrecognised envelopes.
function subList(payload, owner) {
  if (!validId(owner)) throw new ProviderError('无法核对主账号标识。');
  const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.subAccounts ?? payload?.sub_accounts;
  if (!Array.isArray(rows) || rows.length>500 || payload?.hasMore===true ||
      (integer(payload?.total)!==null && payload.total!==rows.length)) throw new ProviderError('子账号列表不完整，无法核对作用域。');
  const seen=new Set();
  return rows.map(r=>{
    if(!obj(r)||!validId(r.id)||r.id===owner||(r.parentAccountId!=null&&r.parentAccountId!==owner)||seen.has(r.id)||!safeSubName(r.name))throw new ProviderError('子账号标识或名称无法核对。');
    seen.add(r.id);return {id:r.id,name:r.name,createdAt:date(r.createdAt)};
  });
}
const safeSubName = v => typeof v==='string' && v.trim().length>0 && [...v].length<=100 &&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(v);
function trend(payload, monthly){
  const period=monthly?'month':'date', size=monthly?6:30, span=monthly?'months':'days';
  if(!obj(payload)||!Array.isArray(payload.data)||payload.data.length>size||
     (Object.hasOwn(payload,span)&&payload[span]!==size))throw new ProviderError('用量时段数据格式异常。');
  const seen=new Set();
  return payload.data.map(r=>{
    const d=r?.[period], iso=monthly?d+'-01':d;
    if(typeof d!=='string'||!(monthly?/^\d{4}-\d{2}$/:/^\d{4}-\d{2}-\d{2}$/).test(d) ||
      !Number.isFinite(Date.parse(iso+'T00:00:00Z'))||new Date(iso+'T00:00:00Z').toISOString().slice(0,10)!==iso||seen.has(d))
      throw new ProviderError('用量时段标识无法核对。');
    seen.add(d);
    const out={[period]:d,messages:integer(r.messages),calls:integer(r.calls),webhooks:integer(r.webhooks)};
    if(out.messages===null&&out.calls===null&&out.webhooks===null)throw new ProviderError('用量统计不可用。');
    return out;
  }).sort((a,b)=>a[period].localeCompare(b[period]));
}
function credentialOwner(raw) {
  if(!validId(raw?.account_id))throw new ProviderError('未取得主账号标识。');
  return raw.account_id;
}
async function ownedSubs(provider){
  const [me,raw]=await Promise.all([provider('me'),provider('subs')]);
  return subList(raw,credentialOwner(me));
}
async function settingsSummary(context, now){
  const {mode,provider}=context, scopeId=context.scopeId??null;
  const result={mode,...workspaceView(context),accountId:null,subAccounts:null,usage:null,daily:null,monthly:null,errors:{}};
  const owner=provider('me').then(credentialOwner);
  async function one(key, get){
    try{result[key]=await get();}
    catch(e){result.errors[key]=e instanceof ProviderError&&e.message!=='格式'?e.message:'无法核对这一项，请稍后刷新。';}
  }
  await Promise.all([
    one('accountId',()=>owner),
    ...(scopeId===null?[one('subAccounts',async()=>{
      const [id,raw]=await Promise.all([owner,provider('subs')]);return subList(raw,id);
    })]:[]),
    one('usage',async()=>usageRow(await provider('usage'))),
    one('daily',async()=>trend(await provider('daily'),false)),one('monthly',async()=>trend(await provider('monthly'),true)),
  ]);
  result.updatedAt=new Date(now()).toISOString();return result;
}
function settingsDraft(input){
  const {kind,id,name}=input;
  const keys=Object.keys(input),exact=(...ks)=>ks.length===keys.length&&ks.every(k=>Object.hasOwn(input,k));
  if(kind==='switch'&&exact('kind','id')&&(id===null||validId(id)))return {kind,id};
  if(kind==='create'&&exact('kind','name')&&safeSubName(name))return {kind,name:name.trim()};
  if(kind==='rename'&&exact('kind','id','name')&&validId(id)&&safeSubName(name))return {kind,id,name:name.trim()};
  throw new LocalError(400,'设置请求或子账号名称无效。');
}
async function settingsTarget(context, draft){
  const scopeId=context.scopeId??null;
  if(draft.kind==='switch'&&draft.id===null){
    if(scopeId===null)throw new LocalError(409,'已经位于主账号。');
    return {...draft,scopeId};
  }
  if(scopeId!==null)throw new LocalError(409,'请先返回主账号，不能在子账号内管理其他账户。');
  let children;
  try{children=await ownedSubs(context.provider);}
  catch{throw new LocalError(502,'无法核实完整子账号清单，不执行设置。');}
  if(draft.kind==='create'){
    if(children.length>=500)throw new LocalError(409,'子账号已达到官方上限。');
    if(children.some(c=>c.name===draft.name))throw new LocalError(409,'已存在同名子账号，请先核对。');
    return {...draft,scopeId};
  }
  const child=children.find(c=>c.id===draft.id);
  if(!child)throw new LocalError(409,'目标不在当前主账号的子账号清单中。');
  if(draft.kind==='rename'&&children.some(c=>c.name===draft.name))throw new LocalError(409,'已存在同名子账号，请核对。');
  return {...draft,scopeId,previousName:child.name};
}
const workspaceVersion = () => randomBytes(16).toString('hex');
const workspaceView = context => ({ scopeId:context.scopeId??null, workspaceVersion:context.workspaceVersion });
function workspaceInput(input, context){
  const {expectedScopeId,expectedWorkspaceVersion,...draft}=input;
  if(!Object.hasOwn(input,'expectedScopeId')||(expectedScopeId!==null&&!validId(expectedScopeId))||
     typeof expectedWorkspaceVersion!=='string'||!/^[a-f0-9]{32}$/.test(expectedWorkspaceVersion))
    throw new LocalError(400,'操作需要已核实的工作范围与连接版本。','WORKSPACE_REQUIRED');
  if(expectedScopeId!==(context.scopeId??null)||expectedWorkspaceVersion!==context.workspaceVersion)throw changed();
  // This local correlation marker is never forwarded to the provider.
  return draft;
}
const changed = () => new LocalError(409, '本机连接状态已改变，请以当前连接为准。', 'SESSION_CHANGED');
export function createApp({ apiKey = '', desktopSession, fetchImpl = globalThis.fetch, now = Date.now,
  desktopIdleMs = 30 * 60 * 1000, credentialVault = null } = {}) {
  const desktop = desktopSession !== undefined;
  if (desktop && !(typeof desktopSession === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(desktopSession))) {
    throw new Error('桌面启动凭证无效。');
  }
  const cap = desktop ? Buffer.from(desktopSession, 'ascii') : null;
  const key = apiKey.trim();
  if ((key && !KEY_FORMAT.test(key)) || (desktop && key)) throw new Error('本机 API 密钥格式无效。');
  let session = { mode: desktop ? 'setup' : key ? 'live' : 'demo', workspaceVersion:workspaceVersion(),
    provider: desktop ? null : key ? liveProvider(key, fetchImpl) : demoProvider(now) };
  let running = 0, serial = 0, idleTimer, closing = false, pendingWrite = null, pendingTimer, writing = false, prepareSerial = 0;
  function clearPendingWrite(){clearTimeout(pendingTimer);pendingWrite=null;}
  let pauseAuto=false, vaultNotice='';
  const vault=desktop?credentialVault:null;
  const persistence=()=>{
    const {available,saved}=vault.state();
    return {available,saved,autoResume:!!(available&&saved&&!pauseAuto&&session.mode==='setup'),...(vaultNotice?{notice:vaultNotice}:{})};
  };
  const status = () => ({mode:session.mode,...workspaceView(session),...(desktop?{desktop:true}:{}),...(vault?{persistence:persistence()}:{})});
  function forgetStored() {
    if(!vault)return;
    try{vault.forget();}
    catch{pauseAuto=true;vaultNotice='无法移除原先保存的密钥。已断开本次会话，但重新启动后旧账号可能仍可恢复；请解锁系统安全存储并重试忘记。';
      throw new LocalError(503,vaultNotice,'FORGET_FAILED');}
  }
  function reset() {
    clearTimeout(idleTimer);
    clearPendingWrite(); ++prepareSerial;
    session.controller?.abort();
    session = { mode: 'setup', provider: null, workspaceVersion:workspaceVersion() };
  }
  function touch() {
    if (!desktop || session.mode !== 'live') return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { ++serial; reset(); }, desktopIdleMs);
    idleTimer.unref();
  }
  function authorized(req) {
    const value = req.headers['x-ap-session'];
    if (typeof value !== 'string' || value.length !== cap.length) return false;
    const input = Buffer.from(value, 'utf8');
    return input.length === cap.length && timingSafeEqual(input, cap);
  }
  async function desktopAction(req, res, path) {
    if (req.headers.origin !== 'http://' + req.headers.host) throw new LocalError(403, '连接操作只能在本应用页面完成。');
    if (path === '/api/quit') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); throw new LocalError(405, '退出操作需要 POST。'); }
      closing = true;
      ++serial; reset();
      res.setHeader('Connection', 'close');
      res.once('finish', () => { server.close(); server.closeAllConnections(); });
      return send(res, 200, { closed: true });
    }
    if (req.method === 'DELETE') {
      if(vault){
        const seen=req.headers['x-ap-workspace'];
        // A visible setup screen may cancel the exact restore it just started, but a
        // delayed DELETE cannot remove a replacement account or a completed restore.
        if(typeof seen!=='string'||(seen!==session.workspaceVersion && seen!==session.restoreFromVersion))throw changed();
      }
      ++serial; reset();pauseAuto=true;vaultNotice='';
      forgetStored();
      return send(res, 200, status());
    }
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST, DELETE'); throw new LocalError(405, '连接操作只接受 POST 或 DELETE。'); }
    const admitted=serial;
    const input = await readSessionInput(req);
    if (admitted !== serial || closing) throw changed();
    if((input.restore||input.checkStorage) && (!vault || session.mode!=='setup'||session.controller||input.expectedWorkspaceVersion!==session.workspaceVersion))throw changed();
    if(input.checkStorage){
      // A user-directed probe may refresh OS availability after unlock, even without
      // any saved key. It does not decrypt, contact the provider, or change identity.
      const context=session;
      await vault.refreshAvailability();
      if(context!==session||admitted!==serial||closing)throw changed();
      return send(res,200,status());
    }
    if(input.leaveDemo) {
      if(session.mode!=='demo'||input.expectedWorkspaceVersion!==session.workspaceVersion)throw changed();
      ++serial;reset();pauseAuto=true;
      return send(res,200,status());
    }
    const attempt = ++serial;
    // New account attempts invalidate old data immediately, including network reads already in progress.
    reset();
    if (input.demo) {
      session = { mode: 'demo', provider: demoProvider(now), workspaceVersion:workspaceVersion() };
      return send(res, 200, status());
    }
    const controller = new AbortController();
    const pending = session = { mode: 'setup', controller, provider: null, workspaceVersion:workspaceVersion() };
    const current=()=>attempt===serial && !closing && session===pending;
    const ensure=()=>{if(!current())throw changed();};
    if(input.restore)pending.restoreFromVersion=input.expectedWorkspaceVersion;
    else if(vault)pauseAuto=true; // an attempted account change must not bounce the UI back to the older identity
    let key=input.apiKey,rotate=false;
    let connectedSaved=false;
    function rejected() {
      // Late errors from old credentials/scopes must never clear a newer account.
      if(session.controller!==controller || session.mode!=='live' || closing)return;
      ++serial;reset();pauseAuto=true;
      vaultNotice='AgentPhone 已拒绝此密钥，请重新连接有效密钥。';
      if(connectedSaved){try{forgetStored();}catch{/* keep accurate failure notice */}}
    }
    try {
      if(input.restore){
        pauseAuto=true; // one automatic attempt; transient errors permit an explicit retry
        if(!vault.state().saved)throw new LocalError(404,'这台设备没有已保存的密钥。','NO_SAVED_KEY');
        try{const stored=await vault.read();key=stored.key;rotate=stored.rotate;}
        catch{throw new LocalError(503,'无法解锁已保存的密钥。请先解锁系统安全存储后重试，或重新输入。','SAVED_KEY_UNAVAILABLE');}
        ensure();
        if(typeof key!=='string'||!KEY_FORMAT.test(key))throw new LocalError(503,'已保存的密钥不可用，请重新输入。','SAVED_KEY_UNAVAILABLE');
      }
      const provider = liveProvider(key, fetchImpl, controller.signal, rejected);
      listRows(await provider('numbers'), numberRow, LIMITS.numbers);
      ensure();
      vaultNotice='';
      if(vault){
        if(input.restore) {
          connectedSaved=true;
          if(rotate){
            let blob;
            try{blob=await vault.seal(key);}catch{}
            ensure();
            try{if(blob)vault.put(blob);else throw Error();}catch{vaultNotice='已恢复连接，但未能更新系统保护格式；原密文仍保留。';}
          }
        }else if(input.remember){
          let blob;
          try{blob=await vault.seal(key);}catch{}
          ensure(); // atomic sync commit follows the final revision check: Forget wins.
          try{if(!blob)throw Error();vault.put(blob);connectedSaved=true;}
          catch{
            // Never reconnect the previous identity behind a successful replacement.
            forgetStored();
            vaultNotice='系统安全存储暂不可用。此密钥仅在本次连接中使用，没有保存。';
          }
        }else forgetStored(); // a successfully verified session-only account cannot revive the prior saved identity.
      }
      ensure();
      pauseAuto=!connectedSaved;
      session = { mode: 'live', controller, provider, workspaceVersion:workspaceVersion() };
      touch();
      return send(res, 200, status());
    } catch (error) {
      if(!current())throw changed();
      reset();
      const code=error.upstreamStatus;
      if(input.restore){
        pauseAuto=true;
        if(code===401){
          forgetStored();
          vaultNotice='AgentPhone 未接受已保存的密钥。请从官方设置取得有效密钥后重新连接。';
          throw new LocalError(401,vaultNotice,'SAVED_KEY_INVALID');
        }
        vaultNotice=error instanceof LocalError?error.message:
          (code===403?'此密钥的项目权限不足，已保留密钥。请核对官方权限后重试。':'未能确认连接；密钥仍在本机，请稍后重试。');
        if(error instanceof LocalError)throw error;
        throw new LocalError(code===403?403:code===429?429:502,vaultNotice,code===403?'SAVED_KEY_FORBIDDEN':'SAVED_RETRY');
      }
      if(error instanceof LocalError)throw error;
      if(vault && vault.state().saved)vaultNotice='本次连接没有替换原先保存的密钥。重新启动后可能恢复之前的账号。';
      if(vault && code===403)throw new LocalError(403,'官方未授予当前密钥访问项目的权限，请核对项目设置。','KEY_FORBIDDEN');
      throw new LocalError(code===401||code===403?401:code===429?429:502,error instanceof ProviderError?error.message:'未能确认与 AgentPhone 的连接，请重试。');
    }
  }

  async function outboundAction(req,res,path) {
    if(req.method!=='POST'){res.setHeader('Allow','POST');throw new LocalError(405,'通信操作需要 POST。');}
    if(req.headers.origin!=='http://'+req.headers.host)throw new LocalError(403,'通信操作只能在同源应用内完成。');
    const context=session;
    if(!context.provider)throw new LocalError(409,'请先连接账号。','SESSION_REQUIRED');
    if(context.mode==='live'&&!desktop)throw new LocalError(403,'真实通信仅在有本机会话授权的桌面应用内开放。');
    // A stalled preparation is fenced by the account and preparation generation.
    // Consume the single-use token before any upstream write, never auto-retry.
    const input=await readJsonInput(req,12000);
    if(context!==session||closing)throw changed();
    touch();
    if(path==='/api/outbound/prepare'){
      if(writing)throw new LocalError(409,'上一项通信仍在处理。');
      const draft=normalizeOutbound(workspaceInput(input,context));
      const attempt=++prepareSerial; clearPendingWrite();
      const target=await verifiedTarget(context.provider,draft);
      if(context!==session||closing||attempt!==prepareSerial||writing)throw changed();
      const token=randomBytes(32).toString('hex');
      pendingWrite={token,target,context,channel:'outbound',expires:now()+120000};
      pendingTimer=setTimeout(clearPendingWrite,120000);pendingTimer.unref();
      return send(res,200,{token,preview:{...target,...workspaceView(context)},mode:context.mode,...workspaceView(context),expiresInSeconds:120});
    }
    if(Object.keys(input).length!==1||typeof input.token!=='string'||!/^([a-f0-9]{64})$/.test(input.token))throw new LocalError(400,'确认凭证无效。');
    if(writing)throw new LocalError(409,'上一项通信仍在处理。');
    const pending=pendingWrite;
    if(!pending||pending.channel!=='outbound'||pending.context!==context||pending.token!==input.token||pending.expires<=now())throw confirmExpired();
    clearPendingWrite(); ++prepareSerial; writing=true;
    let started=false;
    try{
      const target=await verifiedTarget(context.provider,pending.target);
      if(context!==session||closing||JSON.stringify(target)!==JSON.stringify(pending.target))throw changed();
      const {kind,numberId,to,body,agentId,callId,from}=target;
      started=true;
      const out=kind==='sms'?await context.provider('send',null,{number_id:numberId,to_number:to,body}):
        kind==='call'?await context.provider('dial',null,{agentId,toNumber:to,fromNumberId:numberId,disableRecording:true}):
        await context.provider('end',callId);
      if(context!==session||closing)throw uncertain();
      // A successful response must identify the operation; acceptance is not delivery/hangup.
      const id=out?.id;
      if(!validId(id)||(kind==='end'&&id!==callId)||(kind==='sms'&&(e164(out.from_number)!==from||e164(out.to_number)!==to)))throw uncertain();
      return send(res,200,{accepted:true,mode:context.mode,kind,id,status:str(out.status),...workspaceView(context)});
    }catch(e){if(e instanceof LocalError)throw e;throw started?providerWriteError(e):new LocalError(502,'未执行通信：无法确认号码状态。');}
    finally{writing=false;}
  }

  async function settingsAction(req,res,path) {
    if(req.method!=='POST'){res.setHeader('Allow','POST');throw new LocalError(405,'账户设置操作需要 POST。');}
    if(req.headers.origin!=='http://'+req.headers.host)throw new LocalError(403,'设置操作仅允许同源应用。');
    const context=session;
    if(!context.provider)throw new LocalError(409,'尚未连接。','SESSION_REQUIRED');
    if(context.mode==='live'&&!desktop)throw new LocalError(403,'真实设置仅可在本机授权的桌面版访问。');
    const input=await readJsonInput(req);
    if(context!==session||closing)throw changed();
    touch();
    if(writing)throw new LocalError(409,'另一个已确认的操作仍在处理中。');
    if(path==='/api/settings/prepare'){
      const draft=settingsDraft(workspaceInput(input,context));
      const attempt=++prepareSerial; clearPendingWrite();
      const target=await settingsTarget(context,draft);
      if(context!==session||closing||attempt!==prepareSerial||writing)throw changed();
      const token=randomBytes(32).toString('hex');
      pendingWrite={channel:'settings',token,target,draft,context,expires:now()+120000};
      pendingTimer=setTimeout(clearPendingWrite,120000);pendingTimer.unref();
      return send(res,200,{token,preview:{...target,...workspaceView(context)},mode:context.mode,...workspaceView(context),expiresInSeconds:120});
    }
    if(Object.keys(input).length!==1||typeof input.token!=='string'||!/^[a-f0-9]{64}$/.test(input.token))
      throw new LocalError(400,'确认凭证无效。');
    const pending=pendingWrite;
    if(!pending||pending.channel!=='settings'||pending.context!==context||pending.token!==input.token||pending.expires<=now())throw confirmExpired();
    clearPendingWrite();++prepareSerial;writing=true;
    let started=false;
    try{
      const target=await settingsTarget(context,pending.draft);
      if(context!==session||closing||JSON.stringify(target)!==JSON.stringify(pending.target))throw changed();
      const {kind,id,name}=target;
      if(kind==='switch'){
        // Immutable per-request account scope. In-flight reads retain their original
        // context and are discarded at the response fence; no child → master fallback.
        const rootProvider=context.rootProvider??context.provider;
        session={...context,rootProvider,scopeId:id,workspaceVersion:workspaceVersion(),provider:id===null?rootProvider:(r,i,p)=>rootProvider(r,i,p,id)};
        return send(res,200,{accepted:true,kind,id,mode:context.mode,...workspaceView(session)});
      }
      started=true;
      let raw;
      try{raw=await context.provider(kind==='create'?'createSub':'renameSub',id,{name});}
      catch(e){if(e instanceof ProviderError)e.operationRejected=true;throw e;}
      if(context!==session||closing)throw Error('unconfirmed');
      // The documented creation response includes id. PATCH has an open response
      // schema; independently reconcile the exact name/id against the parent list.
      const resultId=kind==='create'?raw?.id:id;
      if(!validId(resultId))throw Error('unconfirmed');
      const verified=(await ownedSubs(context.provider)).find(c=>c.id===resultId&&c.name===name);
      if(!verified||context!==session||closing)throw Error('unconfirmed');
      return send(res,200,{accepted:true,kind,id:resultId,mode:context.mode,...workspaceView(context)});
    }catch(e){
      if(e instanceof LocalError)throw e;
      if(started&&[400,401,403,404,422,429].includes(e?.upstreamStatus)&&e?.operationRejected)
        throw new LocalError(422,'官方拒绝设置操作，请检查权限及填写内容。');
      throw new LocalError(started?502:409,started?'结果未确认。可能已执行，请到官方设置核对；不要直接重复操作。':'设置未执行。',started?'OUTCOME_UNKNOWN':'SETTINGS_REJECTED');
    }finally{writing=false;}
  }

  async function overview(requestedId, context) {
    const {mode,provider}=context;
    const data = {
      mode,...workspaceView(context), updatedAt: null, selectedNumberId: null, numbers: [], usage: null,
      messages: [], calls: [], limits: LIMITS,
      truncated: { numbers: false, messages: false, calls: false }, warnings: {}, errors: {}
    };
    const pull = async (name, project, id) => {
      try {
        const page = listRows(await provider(name, id), project, LIMITS[name]);
        data[name] = page.rows;
        data.truncated[name] = page.truncated;
        if (page.skipped) data.warnings[name] = `已略过 ${page.skipped} 条格式异常或标识重复的记录，以下仅显示可确认的数据。`;
      } catch (e) {
        data.errors[name] = e instanceof ProviderError ? e.message : '无法取得这一项，请稍后重试。';
      }
    };
    // Usage never selects a number; do not make history wait for a slow independent request.
    const readSelection = async () => {
      await pull('numbers', numberRow);
      if (data.errors.numbers) {
        data.errors.messages = '未能读取号码清单，无法确定应读取哪个号码的短信。';
        data.errors.calls = '未能读取号码清单，无法确定应读取哪个号码的通话。';
        return null;
      }
      const selected = requestedId ? data.numbers.find(n => n.id === requestedId) : data.numbers[0];
      if (!selected && requestedId) {
        return data.truncated.numbers || data.warnings.numbers
          ? new LocalError(409, '号码清单不完整，无法确认所选号码。请重新打开首页选择已加载的号码。')
          : new LocalError(404, '这一号码不在当前号码清单中，请刷新后重新选择。');
      }
      if (selected) {
        data.selectedNumberId = selected.id;
        await Promise.all([
          pull('messages', m => messageRow(m, selected.phoneNumber), selected.id),
          pull('calls', callRow, selected.id)
        ]);
      }
      return null;
    };
    const readUsage = async () => {
      try { data.usage = usageRow(await provider('usage')); }
      catch (e) { data.errors.usage = e instanceof ProviderError && e.message !== '格式' ? e.message : '官方用量接口没有返回可用数据。'; }
    };
    const [selectionError] = await Promise.all([readSelection(), readUsage()]);
    if (selectionError) throw selectionError;
    data.updatedAt = new Date(now()).toISOString();
    return data;
  }
  const server = createServer(async (req, res) => {
    try {
      if (!originPermitted(req, server.address()?.port)) return send(res, 403, { error: '只接受同源的本机访问。' });
      if (!req.url || !req.url.startsWith('/') || req.url.startsWith('//')) return send(res, 400, { error: '请求地址无效。' });
      const url = new URL(req.url, 'http://' + HOST);
      const apiRoute = url.pathname.startsWith('/api/');
      if (desktop && apiRoute) {
        if (!authorized(req)) return send(res, 403, { desktop: true, error: '请从桌面应用重新打开管理台。' });
        if (closing) throw new LocalError(410, '应用正在退出。');
        if (url.pathname === '/api/session' || url.pathname === '/api/quit') {
          if (url.search) throw new LocalError(400, '连接操作不接受网址参数。');
          return await desktopAction(req, res, url.pathname);
        }
      }
      if (['/api/settings/prepare','/api/settings/commit'].includes(url.pathname)) {
        if(url.search)throw new LocalError(400,'设置操作不接受网址参数。');
        try{return await settingsAction(req,res,url.pathname);}
        catch(e){
          // Only known local or explicit upstream rejections use this code. Unknown
          // post-write outcomes were already classified inside settingsAction.
          if(e instanceof LocalError && !e.code)e.code='SETTINGS_REJECTED';
          throw e;
        }
      }
      if (['/api/outbound/prepare','/api/outbound/commit'].includes(url.pathname)) {
        if(url.search) throw new LocalError(400,'通信操作不接受网址参数。');
        return await outboundAction(req,res,url.pathname);
      }
      if (req.method !== 'GET' && (req.method !== 'HEAD' || apiRoute)) {
        res.setHeader('Allow', apiRoute ? 'GET' : 'GET, HEAD');
        return send(res, 405, { error: '不支持此操作。通信和子账号设置仅通过专用确认接口进行。' });
      }
      if (url.pathname === '/api/status') return send(res, 200, status());
      if (url.pathname === '/api/settings') {
        if(url.search)throw new LocalError(400,'账户设置不接受网址参数。');
        if(running>=4)throw new LocalError(429,'正在读取，请稍后刷新。');
        const context=session;
        if(!context.provider)throw new LocalError(409,'尚未连接。','SESSION_REQUIRED');
        if(context.mode==='live'&&!desktop)throw new LocalError(403,'真实设置仅可在本机授权的桌面版访问。');
        touch(); running++;
        try{
          const result=await settingsSummary(context,now);
          if(context!==session||closing)throw changed();
          return send(res,200,result);
        }finally{running--;}
      }
      if (url.pathname === '/api/overview') {
        const keys = [...url.searchParams.keys()];
        const id = url.searchParams.get('numberId');
        if (keys.length > 1 || (keys.length && (keys[0] !== 'numberId' || !ID.test(id ?? '')))) {
          return send(res, 400, { error: '查询参数无效。' });
        }
        if (running >= 4) return send(res, 429, { error: '正在刷新，请等待当前请求结束。' });
        const context = session;
        clearPendingWrite(); ++prepareSerial;
        if (!context.provider) throw new LocalError(409, '请先连接账号，或选择演示模式。', 'SESSION_REQUIRED');
        touch();
        running++;
        try {
          const data = await overview(id, context);
          if (context !== session || closing) throw changed();
          return send(res, 200, data);
        } finally { running--; }
      }
      const asset = Object.hasOwn(ASSETS, url.pathname) ? ASSETS[url.pathname] : null;
      if (asset) {
        const [file, type] = asset;
        try {
          const contents = await readFile(new URL('./public/' + file, import.meta.url));
          return send(res, 200, contents, type, req.method === 'HEAD');
        } catch (e) {
          if (e?.code === 'ENOENT') return send(res, 404, { error: '页面文件不存在。' });
          throw e;
        }
      }
      return send(res, 404, { error: '页面不存在。' });
    } catch (e) {
      if (!res.headersSent) return send(res, e instanceof LocalError ? e.status : 500, {
        ...(e instanceof LocalError && e.code ? { code: e.code } : {}),
        error: e instanceof LocalError ? e.message : '本机应用遇到错误，请重试。'
      });
      res.end();
    }
  });
  if (desktop) server.once('close', () => { closing = true; ++serial; reset(); });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { runLocal } = await import('./local-start.mjs');
  await runLocal(createApp);
}
