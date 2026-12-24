import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { openOnMac, startLocal } from '../local-start.mjs';

const launcher = fileURLToPath(new URL('../打开中文管理台.command', import.meta.url));
const skip = process.platform === 'win32' ? 'macOS launcher requires Bash' : false;
const fixture = 'fixture-mac-key-only-not-a-real-credential';
const opts = { skip, timeout: 40_000 };
const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const close = server => new Promise(resolve => {
  server.close(resolve); server.closeAllConnections();
});
async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await close(server);
  return port;
}
function boot(t, port, input, extra = {}) {
  // Execute the same executable the user opens, from outside the project.
  const proc = spawn(launcher, [], {
    cwd: tmpdir(), env: { ...process.env, AGENTPHONE_API_KEY: fixture, PORT: String(port), OPEN_BROWSER: '0', ...extra },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '';
  proc.stdout.on('data', b => { output += b; });
  proc.stderr.on('data', b => { output += b; });
  const done = once(proc, 'close');
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGINT');
    await done;
  };
  t.after(stop);
  proc.stdin.end(input);
  return { proc, done, stop, output: () => output };
}
async function ready(srv, port) {
  const url = 'http://127.0.0.1:' + port;
  const deadline=Date.now()+10_000;
  while (Date.now()<deadline) {
    if (srv.proc.exitCode !== null) assert.fail('启动意外中止：' + srv.output());
    if (srv.output().includes(url)) {
      const res = await fetch(url + '/api/status');
      assert.equal(res.status, 200);
      return { mode: (await res.json()).mode, url };
    }
    await wait(25);
  }
  assert.fail('启动超时：' + srv.output());
}

test('actual .command: first run from outside project ignores inherited key; stop, enable fixture, restart demo on same port', opts, async t => {
  const port = await freePort();
  for (const [line, expected] of [['\n', 'demo'], [fixture + '\n', 'live'], ['\n', 'demo']]) {
    const srv = boot(t, port, line);
    const { url, mode } = await ready(srv, port);
    assert.equal(mode, expected);
    assert.equal((await fetch(url + '/', { method: 'HEAD' })).status, 200);
    if (mode === 'demo') {
      const demo = await (await fetch(url + '/api/overview')).json();
      assert.equal(demo.mode, 'demo');
    }
    await srv.stop();
    assert.ok(!srv.output().includes(fixture));
  }
});

test('actual .command: another service owns port; no probes, no reused tab and no disruption', opts, async t => {
  let reads = 0;
  const other = createServer((req, res) => { reads++; res.end('unrelated'); });
  const port = await listen(other);
  t.after(() => close(other));
  const candidate = boot(t, port, fixture + '\n', { OPEN_BROWSER: '1' });
  const [code] = await candidate.done;
  assert.notEqual(code, 0);
  assert.match(candidate.output(), /端口.*已被占用/);
  assert.doesNotMatch(candidate.output(), /http:\/\/127\.0\.0\.1:/);
  assert.ok(!candidate.output().includes(fixture));
  assert.equal(reads, 0);
  assert.equal(await (await fetch('http://127.0.0.1:' + port)).text(), 'unrelated');
});

test('actual .command: cancelled input and malformed config fail without exposing submitted text', opts, async t => {
  const badInput = fixture + ' has spaces';
  for (const [port, input, expected] of [
    [await freePort(), '', /未收到输入/],
    ['99x', fixture + '\n', /PORT 必须/],
    [await freePort(), badInput + '\n', /密钥格式无效/]
  ]) {
    const srv = boot(t, port, input);
    assert.notEqual((await srv.done)[0], 0);
    assert.match(srv.output(), expected);
    assert.ok(!srv.output().includes(fixture));
    assert.doesNotMatch(srv.output(), /http:\/\/127\.0\.0\.1:/);
  }
});

test('browser handoff follows successful local HEAD, including port, no other URL or credentials', async t => {
  const port = await freePort(), events = [], log = [], warnings = [];
  let openerCall;
  const app = await startLocal(() => createServer((req, res) => { events.push(req.method + ' ' + req.url); res.end(); }), {
    rawPort: String(port), apiKey: fixture, print: msg => log.push(msg), warn: msg => warnings.push(msg),
    openUrl: (url, warn) => openOnMac(url, warn, (exe, args, options) => {
      events.push('open');
      openerCall = { exe, args, options };
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('exit', 1));
      return child;
    }, { AGENTPHONE_API_KEY: fixture, UNRELATED_SECRET: fixture, HOME: '/Users/synthetic' })
  });
  t.after(() => close(app));
  assert.equal(openerCall.exe, '/usr/bin/open');
  assert.deepEqual(openerCall.args, ['http://127.0.0.1:' + port]);
  assert.ok(!JSON.stringify(openerCall.options).includes(fixture));
  assert.equal(openerCall.options.env.HOME, '/Users/synthetic');
  assert.deepEqual(events, ['HEAD /', 'HEAD /app.js', 'HEAD /settings.js', 'HEAD /styles.css', 'open']);
  assert.match(log[0], new RegExp(String(port)));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /请复制/);
  assert.equal((await fetch('http://127.0.0.1:' + port + '/')).status, 200);
});

test('missing front-end asset refuses browser handoff and releases the port for a subsequent clean start', async () => {
  const port = await freePort();
  let opened = false, announced = false;
  await assert.rejects(startLocal(() => createServer((req, res) => { res.statusCode = req.url === '/app.js' ? 404 : 200; res.end(); }), {
    rawPort: String(port), openUrl: () => { opened = true; }, print: () => { announced = true; }
  }), /首页未就绪/);
  assert.equal(opened, false);
  assert.equal(announced, false);
  const retry = await startLocal(() => createServer((req, res) => res.end()), { rawPort: String(port), print() {} });
  await close(retry);
});
