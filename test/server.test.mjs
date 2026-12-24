import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../server.mjs';

const timestamp = '2026-01-01T00:00:00.000Z';
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' }
});

async function withApp(t, options = {}) {
  const app = createApp({ now: () => Date.parse(timestamp), ...options });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise(resolve => app.close(resolve)));
  const { port } = app.address();
  return (path, opts = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, ...opts }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString();
        resolve({
          status: res.statusCode, headers: res.headers, body,
          json: res.headers['content-type']?.startsWith('application/json') && body ? JSON.parse(body) : null
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const fakeFetch = (fn, requests) => (url, options) => {
  requests.push([url, options]);
  assert.equal(new URL(url).origin, 'https://api.agentphone.ai');
  assert.equal(options.method, 'GET');
  assert.equal(options.headers.Authorization, 'Bearer fixture-secret');
  assert.equal(options.redirect, 'manual');
  return fn(new URL(url));
};

test('demo is clearly marked, uses fictional numbers, supports selection, and never calls upstream', async t => {
  const call = await withApp(t, { fetchImpl: () => { assert.fail('demo tried to connect upstream'); } });
  const status = await call('/api/status');
  assert.deepEqual(status.json, { mode: 'demo',scopeId:null,workspaceVersion:status.json.workspaceVersion });
  assert.match(status.json.workspaceVersion,/^[a-f0-9]{32}$/);
  assert.equal(status.headers['cache-control'], 'no-store');
  const result = await call('/api/overview');
  assert.equal(result.status, 200);
  assert.equal(result.json.updatedAt, timestamp);
  assert.equal(result.json.numbers.length, 2);
  assert.equal(result.json.numbers[0].phoneNumber, '+12025550146');
  assert.equal(result.json.messages[0].direction, 'inbound');
  assert.equal(result.json.calls[1].durationSeconds, 0);
  const second = await call('/api/overview?numberId=demo_second');
  assert.equal(second.json.selectedNumberId, 'demo_second');
  assert.deepEqual(second.json.messages, []);
  assert.equal((await call('/api/overview?numberId=unknown')).status, 404);
});

test('live maps documented fields and excludes upstream keys, balances and recording URLs', async t => {
  const requests = [];
  const mock = fakeFetch(url => {
    if (url.pathname === '/v1/numbers') return json({ data: [
      { id: 'num_fixture', phoneNumber: '+12025550147', status: 'active', inboundCallsEnabled: false, outboundSms: 'registration_required', purchasedAt: timestamp, renewsAt: '2026-01-31T00:00:00.000Z', apiKey: 'fixture-secret' }
    ], hasMore: false });
    if (url.pathname === '/v1/usage') return json({
      numbers: { used: 1, limit: 3, remaining: 2 },
      stats: { messagesLast30d: 0, callsLast30d: 2 },
      balance: 100
    });
    if (url.pathname.endsWith('/messages')) return json({ data: [
      { id: 'msg_one', from_: '+12025550119', to: '+12025550147', receivedAt: timestamp, body: '<svg>not markup</svg>' },
      { id: 'msg_two', from_: '+1 (202) 555-0147', to: '+12025550119' },
      { id: 'msg_ambiguous', from_: '+12025550147', to: '+12025550147' }
    ], hasMore: true });
    if (url.pathname.endsWith('/calls')) return json({ data: [
      { id: 'call_one', fromNumber: '+12025550119', toNumber: '+12025550147', startedAt: timestamp, direction: 'inbound', durationSeconds: 0, recordingUrl: 'https://private.invalid/test', lastTranscriptSnippet: 'do not fetch' }
    ] });
    assert.fail('unexpected endpoint');
  }, requests);
  const call = await withApp(t, { apiKey: 'fixture-secret', fetchImpl: mock });
  const result = await call('/api/overview?numberId=num_fixture');
  assert.equal(result.status, 200);
  assert.equal(result.json.mode, 'live');
  assert.equal(result.json.numbers[0].inboundCallsEnabled, false);
  assert.equal(result.json.numbers[0].outboundSms, 'registration_required');
  assert.equal(result.json.numbers[0].createdAt, timestamp);
  assert.equal(result.json.numbers[0].renewsAt, '2026-01-31T00:00:00.000Z');
  assert.equal(result.json.messages[0].from, '+12025550119');
  assert.equal(result.json.messages[0].createdAt, timestamp);
  assert.deepEqual(result.json.messages.map(m => m.direction), ['inbound', 'outbound', null]);
  assert.equal(result.json.messages[0].body, '<svg>not markup</svg>');
  assert.equal(result.json.calls[0].durationSeconds, 0);
  assert.equal(result.json.usage.messagesLast30d, 0);
  assert.equal(result.json.usage.webhookDeliveriesLast30d, null);
  assert.equal(result.json.truncated.messages, true);
  assert.equal(result.json.truncated.calls, false);
  assert.doesNotMatch(result.body, /fixture-secret|private\.invalid|do not fetch|"balance"/);
  assert.deepEqual(new Set(requests.map(([url]) => new URL(url).pathname)), new Set([
    '/v1/numbers', '/v1/usage', '/v1/numbers/num_fixture/messages', '/v1/numbers/num_fixture/calls'
  ]));
});

test('mixed live errors remain errors and cannot fall back to demonstration or leak provider details', async t => {
  const requests = [];
  const call = await withApp(t, { apiKey: 'fixture-secret', fetchImpl: fakeFetch(url => {
    if (url.pathname === '/v1/numbers') return json({ data: [{ id: 'num_fixture', phoneNumber: '+12025550147' }] });
    if (url.pathname === '/v1/usage') return json({ detail: 'fixture-secret account data' }, 401);
    if (url.pathname.endsWith('/messages')) return new Response('fixture-secret', { status: 302, headers: { Location: 'https://evil.invalid/' } });
    if (url.pathname.endsWith('/calls')) return json({ data: {} });
  }, requests) });
  const result = await call('/api/overview');
  assert.equal(result.json.mode, 'live');
  assert.equal(result.json.usage, null);
  assert.deepEqual(result.json.messages, []);
  assert.match(result.json.errors.usage, /未授权/);
  assert.match(result.json.errors.messages, /重定向/);
  assert.match(result.json.errors.calls, /格式/);
  assert.doesNotMatch(result.body, /fixture-secret|evil\.invalid/);
  assert.equal(requests.length, 4);
  const before = requests.length;
  assert.equal((await call('/api/overview?numberId=unknown')).status, 404);
  assert.equal(requests.length, before + 2, 'unknown ID must never become a provider history request');
});

test('loopback host and cross-origin checks run before any provider access', async t => {
  const call = await withApp(t, { apiKey: 'fixture-secret', fetchImpl: () => assert.fail('unexpected upstream') });
  for (const options of [
    { headers: { Host: 'evil.invalid:4377' } },
    { headers: { Origin: 'https://evil.invalid' } },
    { headers: { Origin: 'null' } },
    { headers: { 'Sec-Fetch-Site': 'cross-site' } },
    { headers: { 'Sec-Fetch-Site': 'same-site' } }
  ]) {
    assert.equal((await call('/api/overview', options)).status, 403);
  }
  assert.equal((await call('/api/overview?numberId=%2F%2Fexample.test')).status, 400);
  assert.equal((await call('/api/overview?numberId=one&numberId=two')).status, 400);
  assert.equal((await call('/api/overview?target=http://example.test')).status, 400);
  assert.equal((await call('/api/overview', { method: 'POST' })).status, 405);
  assert.equal((await call('/api/number/delete')).status, 404);
  assert.equal((await call('/.env')).status, 404);
  assert.equal((await call('/../server.mjs')).status, 404);
  const result = await call('/api/status');
  assert.equal(result.headers['access-control-allow-origin'], undefined);
  assert.match(result.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('a partly malformed page retains trustworthy rows and never selects an ambiguous number ID', async t => {
  const requests = [];
  const call = await withApp(t, { apiKey: 'fixture-secret', fetchImpl: fakeFetch(url => {
    if (url.pathname === '/v1/numbers') return json({ data: [
      { id: 'duplicate', phoneNumber: '+12025550118' },
      { id: 'duplicate', phoneNumber: '+12025550119' }, null,
      { id: 'okay', phoneNumber: '+12025550147', purchasedAt: '0' }
    ], hasMore: false });
    if (url.pathname === '/v1/usage') return json({ stats: { messagesLast30d: 0 } });
    if (url.pathname.endsWith('/messages')) return json({ data: [
      { id: 'in', from_: '12345', to: '+12025550147' },
      { id: 'out', from_: '+12025550147', to: '123456' },
      { id: 'uncertain', from_: 'not-an-address', to: '+12025550147' },
      { id: 'explicit', from_: '12345', to: '+12025550147', direction: 'outbound' },
      { id: 'bad/id', body: 'skipped-private-body' }
    ], hasMore: true });
    if (url.pathname.endsWith('/calls')) return json({ data: [] });
    assert.fail('unexpected endpoint');
  }, requests) });
  const { json: data, body } = await call('/api/overview');
  assert.deepEqual(data.numbers.map(n => n.id), ['okay']);
  assert.equal(data.selectedNumberId, 'okay');
  assert.equal(data.numbers[0].createdAt, null);
  assert.deepEqual(data.messages.map(m => m.direction), ['inbound', 'outbound', null, 'outbound']);
  assert.deepEqual(data.errors, {});
  assert.match(data.warnings.numbers, /3 条/);
  assert.match(data.warnings.messages, /1 条/);
  assert.equal(data.truncated.messages, true);
  assert.doesNotMatch(body, /skipped-private-body|bad\/id/);
  const before = requests.length;
  const unknown = await call('/api/overview?numberId=duplicate');
  assert.equal(unknown.status, 409);
  assert.match(unknown.json.error, /不完整/);
  assert.equal(requests.length, before + 2, 'no history request for an ambiguous/omitted number');
});

test('unavailable or wholly malformed numbers are not a verified empty inbox; genuine empty remains empty', async t => {
  let numberPage;
  const requests = [];
  const call = await withApp(t, { apiKey: 'fixture-secret', fetchImpl: fakeFetch(url => {
    if (url.pathname === '/v1/numbers') return numberPage();
    if (url.pathname === '/v1/usage') return json({ numbers: {}, stats: { messagesLast30d: -1 } });
    assert.fail('no selected number, so history must not be requested');
  }, requests) });
  for (const fixture of [
    () => json({}, 503), () => json({ data: [null, { id: false }] }), () => json({ data: [], total: 1 }),
    () => json({ data: [], hasMore: true })
  ]) {
    numberPage = fixture;
    const { json: data } = await call('/api/overview');
    assert.equal(data.selectedNumberId, null);
    assert.deepEqual(data.numbers, []);
    assert.ok(data.errors.numbers);
    assert.match(data.errors.messages, /未能读取号码清单/);
    assert.match(data.errors.calls, /未能读取号码清单/);
    assert.equal(data.usage, null);
    assert.ok(data.errors.usage);
  }
  numberPage = () => json({ data: [], hasMore: false });
  const { json: data } = await call('/api/overview');
  assert.deepEqual(Object.keys(data.errors), ['usage']);
  assert.equal(requests.length, 10);
});

test('history starts as soon as a verified number arrives, without waiting for usage', async t => {
  let releaseUsage, markStarted;
  const usageGate = new Promise(r => { releaseUsage = r; });
  const started = new Promise(r => { markStarted = r; });
  const call = await withApp(t, { apiKey: 'fixture-secret', fetchImpl: fakeFetch(async url => {
    if (url.pathname === '/v1/usage') { await usageGate; return json({ stats: { callsLast30d: 0 } }); }
    if (url.pathname === '/v1/numbers') return json({ data: [{ id: 'okay', phoneNumber: '+12025550147' }] });
    if (url.pathname.endsWith('/calls')) markStarted('history');
    return json({ data: [] });
  }, []) });
  const pending = call('/api/overview');
  let timer;
  try {
    const ordering = await Promise.race([started, new Promise(r => { timer = setTimeout(() => r('blocked'), 2000); })]);
    assert.equal(ordering, 'history');
  } finally { clearTimeout(timer); releaseUsage(); }
  assert.equal((await pending).json.usage.callsLast30d, 0);
});
