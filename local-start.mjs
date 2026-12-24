import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';

class StartupError extends Error {}
const HOST = '127.0.0.1';
const cannotOpen = '未能自动打开浏览器。请复制上面显示的本机地址，粘贴到浏览器。';

// Called only after this process owns the port, never to discover/reuse another listener.
function testPage(url) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'HEAD', agent: false }, res => {
      res.resume();
      if (res.statusCode !== 200) reject(new Error('page'));
      else resolve();
    });
    req.on('error', reject);
    req.setTimeout(2500, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

export function openOnMac(url, warn, spawnImpl = spawn, env = process.env) {
  // Explicit allowlist; do not propagate account credentials or inherited tokens.
  const safeEnv = { PATH: '/usr/bin:/bin' };
  for (const name of ['HOME', 'USER', 'TMPDIR', 'LANG', 'LC_CTYPE', '__CF_USER_TEXT_ENCODING']) {
    if (env[name]) safeEnv[name] = env[name];
  }
  try {
    const opener = spawnImpl('/usr/bin/open', [url], { stdio: 'ignore', env: safeEnv });
    opener.once('error', () => warn(cannotOpen));
    opener.once('exit', code => { if (code !== 0) warn(cannotOpen); });
    opener.unref();
  } catch { warn(cannotOpen); }
}

export async function startLocal(createApp, {
  rawPort = '4377', apiKey = '', openUrl, print = console.log, warn = console.error
} = {}) {
  const port = Number(rawPort);
  if (!/^\d{1,5}$/.test(rawPort) || port < 1 || port > 65535) {
    throw new StartupError('PORT 必须是 1 到 65535 的整数。');
  }
  let app;
  try { app = createApp({ apiKey }); }
  catch { throw new StartupError('本机 API 密钥格式无效。请重新启动并粘贴官方项目密钥，或留空查看演示。'); }
  try {
    await new Promise((resolve, reject) => {
      app.once('error', reject);
      app.listen(port, HOST, () => { app.off('error', reject); resolve(); });
    });
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      throw new StartupError('端口 ' + port + ' 已被占用。本次没有打开浏览器，也没有停止原来的程序。若已有管理台，请在原来的终端按 Ctrl+C 后重试；其他程序占用时，可运行 PORT=' + (port === 4378 ? 4379 : 4378) + ' bash ./打开中文管理台.command（示例端口需空闲）。');
    }
    throw new StartupError('无法启动本机服务，请检查端口及本机权限。');
  }
  const url = 'http://' + HOST + ':' + port;
  try {
    for (const path of ['/', '/app.js', '/settings.js', '/styles.css']) await testPage(url + path);
  }
  catch {
    await new Promise(resolve => { app.close(resolve); app.closeAllConnections(); });
    throw new StartupError('首页未就绪，本次服务已停止。请确认 public 文件夹完整，重新解压整个项目后启动。');
  }
  print('AgentPhone 中文管理台：' + url);
  // Opener failures must not take down a ready server.
  if (openUrl) { try { openUrl(url, warn); } catch { warn(cannotOpen); } }
  return app;
}

export async function runLocal(createApp) {
  try {
    const options = {
      rawPort: process.env.PORT ?? '4377',
      apiKey: process.argv.includes('--key-stdin') ? readFileSync(0, 'utf8') : process.env.AGENTPHONE_API_KEY ?? '',
      openUrl: process.platform === 'darwin' && process.env.OPEN_BROWSER === '1' ? openOnMac : undefined
    };
    delete process.env.AGENTPHONE_API_KEY;
    await startLocal(createApp, options);
  } catch (err) {
    console.error(err instanceof StartupError ? err.message : '无法启动本机服务，请检查启动参数后重试。');
    process.exitCode = 1;
  }
}
