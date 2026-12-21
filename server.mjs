import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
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
  inboundCallsEnabled: boolean(n.inboundCallsEnabled), outboundSms: str(n.outboundSms)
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
function liveProvider(key, fetchImpl, lifetime) {
  return async (resource, id) => {
    // No raw user URL becomes an upstream target. Validation is repeated at this boundary.
    if ((resource === 'messages' || resource === 'calls') && (typeof id !== 'string' || !ID.test(id))) {
      throw new ProviderError('号码标识无效。');
    }
    if (lifetime?.aborted) throw new ProviderError('本机连接已断开。');
    const paths = {
      numbers: '/v1/numbers?limit=100&offset=0',
      usage: '/v1/usage',
      messages: '/v1/numbers/' + id + '/messages?limit=100',
      calls: '/v1/numbers/' + id + '/calls?limit=100&offset=0'
    };
    const path = Object.hasOwn(paths, resource) ? paths[resource] : null;
    if (!path) throw new ProviderError('未知接口。');
    let response;
    try {
      response = await fetchImpl(BASE + path, {
        method: 'GET', redirect: 'manual', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        signal: lifetime ? AbortSignal.any([lifetime, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000)
      });
    } catch {
      throw new ProviderError('未能连接 AgentPhone 或请求超时，请检查网络后重试。');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = new ProviderError(friendly(response.status));
      error.upstreamStatus = response.status;
      throw error;
    }
    return readBoundedJson(response);
  };
}

function demoProvider(now) {
  return async (resource, id) => {
    const ago = mins => new Date(now() - mins * 60000).toISOString();
    if (resource === 'numbers') return { data: [
      { id: 'demo_primary', phoneNumber: '+12025550146', status: 'active', type: 'sms', createdAt: ago(9360), renewsAt: ago(9360 - 43200), inboundCallsEnabled: true, outboundSms: 'registration_required' },
      { id: 'demo_second', phoneNumber: '+12025550191', status: 'active', type: 'sms', createdAt: ago(5120), renewsAt: ago(5120 - 43200), inboundCallsEnabled: false, outboundSms: 'enabled' }
    ], hasMore: false };
    if (resource === 'usage') return { stats: { messagesLast30d: 6, callsLast30d: 2, webhookDeliveriesLast30d: 0 }, numbers: { used: 2, limit: 3, remaining: 1 } };
    if (id === 'demo_second') return { data: [], hasMore: false };
    if (resource === 'messages') return { data: [
      { id: 'demo_msg_01', from_: '+12025550118', to: '+12025550146', body: 'TEST 123 · 这是一条演示短信，不是真实收件。', receivedAt: ago(8), direction: 'inbound', channel: 'sms', status: 'received' },
      { id: 'demo_msg_02', from_: '+12025550146', to: '+12025550118', body: '已看到你的留言，谢谢。', createdAt: ago(41), direction: 'outbound', channel: 'sms', status: 'delivered' },
      { id: 'demo_msg_03', from_: '+12025550107', to: '+12025550146', body: '请问能否确认明天的安排？', receivedAt: ago(79), direction: 'inbound', channel: 'sms', status: 'received' }
    ], hasMore: false };
    if (resource === 'calls') return { data: [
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
async function readSessionInput(req) {
  if (req.headers['content-encoding'] ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
    req.resume();
    throw new LocalError(415, '连接请求需要 JSON 格式。');
  }
  if (Number(req.headers['content-length']) > SESSION_BODY_LIMIT) {
    req.resume();
    throw new LocalError(413, '连接请求过大。');
  }
  const chunks = [];
  let count = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    count += part.length;
    if (count > SESSION_BODY_LIMIT) {
      req.resume();
      throw new LocalError(413, '连接请求过大。');
    }
    chunks.push(part);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
  if (obj(input) && Object.keys(input).length === 1) {
    if (input.demo === true) return { demo: true };
    if (typeof input.apiKey === 'string' && KEY_FORMAT.test(input.apiKey.trim())) return { apiKey: input.apiKey.trim() };
  }
  throw new LocalError(400, '请粘贴有效的项目 API Key，不要输入邮箱、验证码或密码。');
}
const changed = () => new LocalError(409, '本机连接状态已改变，请以当前连接为准。', 'SESSION_CHANGED');
export function createApp({ apiKey = '', desktopSession, fetchImpl = globalThis.fetch, now = Date.now,
  desktopIdleMs = 30 * 60 * 1000 } = {}) {
  const desktop = desktopSession !== undefined;
  if (desktop && !(typeof desktopSession === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(desktopSession))) {
    throw new Error('桌面启动凭证无效。');
  }
  const cap = desktop ? Buffer.from(desktopSession, 'ascii') : null;
  const key = apiKey.trim();
  if ((key && !KEY_FORMAT.test(key)) || (desktop && key)) throw new Error('本机 API 密钥格式无效。');
  let session = { mode: desktop ? 'setup' : key ? 'live' : 'demo',
    provider: desktop ? null : key ? liveProvider(key, fetchImpl) : demoProvider(now) };
  let running = 0, serial = 0, idleTimer, closing = false;
  const status = () => desktop ? { mode: session.mode, desktop: true } : { mode: session.mode };
  function reset() {
    clearTimeout(idleTimer);
    session.controller?.abort();
    session = { mode: 'setup', provider: null };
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
      ++serial; reset();
      return send(res, 200, status());
    }
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST, DELETE'); throw new LocalError(405, '连接操作只接受 POST 或 DELETE。'); }
    const attempt = ++serial;
    const input = await readSessionInput(req);
    if (attempt !== serial || closing) throw changed();
    // New account attempts invalidate old data immediately, including network reads already in progress.
    reset();
    if (input.demo) {
      session = { mode: 'demo', provider: demoProvider(now) };
      return send(res, 200, status());
    }
    const controller = new AbortController();
    const provider = liveProvider(input.apiKey, fetchImpl, controller.signal);
    const pending = session = { mode: 'setup', controller, provider: null };
    try {
      listRows(await provider('numbers'), numberRow, LIMITS.numbers);
      if (attempt !== serial || pending !== session || closing) throw changed();
      session = { mode: 'live', controller, provider };
      touch();
      return send(res, 200, status());
    } catch (error) {
      if (pending === session) reset();
      if (attempt !== serial || closing) throw changed();
      const code = error.upstreamStatus;
      throw new LocalError(code === 401 || code === 403 ? 401 : code === 429 ? 429 : 502,
        error instanceof ProviderError ? error.message : '未能确认与 AgentPhone 的连接，请重试。');
    }
  }

  async function overview(requestedId, { mode, provider }) {
    const data = {
      mode, updatedAt: null, selectedNumberId: null, numbers: [], usage: null,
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
        if (!authorized(req)) return send(res, 403, { desktop: true, error: '请从 Mac 应用重新打开管理台。' });
        if (closing) throw new LocalError(410, '应用正在退出。');
        if (url.pathname === '/api/session' || url.pathname === '/api/quit') {
          if (url.search) throw new LocalError(400, '连接操作不接受网址参数。');
          return await desktopAction(req, res, url.pathname);
        }
      }
      if (req.method !== 'GET' && (req.method !== 'HEAD' || apiRoute)) {
        res.setHeader('Allow', apiRoute ? 'GET' : 'GET, HEAD');
        return send(res, 405, { error: '应用只支持读取，不发送短信、不拨号、不修改设置。' });
      }
      if (url.pathname === '/api/status') return send(res, 200, status());
      if (url.pathname === '/api/overview') {
        const keys = [...url.searchParams.keys()];
        const id = url.searchParams.get('numberId');
        if (keys.length > 1 || (keys.length && (keys[0] !== 'numberId' || !ID.test(id ?? '')))) {
          return send(res, 400, { error: '查询参数无效。' });
        }
        if (running >= 4) return send(res, 429, { error: '正在刷新，请等待当前请求结束。' });
        const context = session;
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
