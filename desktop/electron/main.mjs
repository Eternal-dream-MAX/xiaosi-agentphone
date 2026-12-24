import { app, BrowserWindow, Menu, dialog, ipcMain, session, shell, safeStorage } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { allowRequest, isLocalDocument, mayWriteSanitizedClipboard, officialURL } from './policy.mjs';
import { createApp } from '../../server.mjs';
import { createCredentialVault } from './vault.mjs';

const name = 'Xiaosi-AgentPhone 号码管理台';
const preload = fileURLToPath(new URL('./outbound.cjs', import.meta.url));
const icon = fileURLToPath(new URL('./icon.png', import.meta.url));
let server, mainWindow, origin, credential, quitting = false;
app.setName(name);
if (process.platform === 'win32') app.setAppUserModelId('cn.xiaosiai.agentphone.personal');
// Disable developer tooling for normal desktop launches; the renderer has no external pages.
app.commandLine.removeSwitch('remote-debugging-port');
app.commandLine.removeSwitch('remote-debugging-pipe');
app.commandLine.removeSwitch('inspect');
app.commandLine.removeSwitch('inspect-brk');

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}
function retire() {
  credential = undefined;
  const running = server;
  server = undefined;
  if (running?.listening) {
    // Refuse new clients and close even keep-alive/in-progress connections. createApp's
    // 'close' handler aborts any active provider access and discards the API key.
    running.close();
    running.closeAllConnections();
  }
}
function report(message) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    dialog.showMessageBoxSync(mainWindow, { type:'error', title:name, message, buttons:['好的'] });
  } else {
    dialog.showErrorBox(name, message);
  }
}
function failClosed(message) {
  if (quitting) return;
  quitting = true;
  retire();
  report(message);
  app.quit();
}
async function openOfficial(value) {
  const approved = officialURL(value);
  if (!approved || quitting) return;
  try { await shell.openExternal(approved); }
  catch { if (!quitting) report('无法打开系统浏览器。请检查默认浏览器后重试。'); }
}
function setMenu() {
  const quit = { role:'quit', label:'退出 '+name };
  const menu = [
    ...(process.platform === 'darwin' ? [{ label:name, submenu:[{ label:'关于 '+name, role:'about' }, { type:'separator' }, quit] }] : [
      { label:'应用', submenu:[quit] }
    ]),
    { label:'编辑', submenu:[
      { role:'undo', label:'撤销' }, { role:'redo', label:'重做' }, { type:'separator' },
      { role:'cut', label:'剪切' }, { role:'copy', label:'复制' }, { role:'paste', label:'粘贴' },
      { role:'selectAll', label:'全选' }
    ] },
    { label:'视图', submenu:[
      { role:'resetZoom', label:'实际大小' }, { role:'zoomIn', label:'放大' }, { role:'zoomOut', label:'缩小' },
      { role:'togglefullscreen', label:'切换全屏' }
    ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
}
async function startServer() {
  credential = randomBytes(32).toString('hex');
  const credentialVault = await createCredentialVault({ directory:app.getPath('userData'), safeStorage });
  server = createApp({ desktopSession:credential, credentialVault });
  return new Promise((resolve, reject)=>{
    const running = server;
    running.once('error', reject);
    running.once('close', ()=>{
      if (server === running) server = undefined;
      if (!quitting) app.quit();
    });
    running.listen(0,'127.0.0.1', ()=>{
      running.off('error',reject);
      const bound = running.address();
      if (!bound || typeof bound === 'string' || bound.address !== '127.0.0.1') return reject(new Error('bind'));
      running.on('error',()=>{ if (!quitting) app.quit(); });
      resolve('http://127.0.0.1:'+bound.port);
    });
  });
}
async function start() {
  origin = await startServer();
  for (const path of ['/', '/app.js', '/settings.js', '/styles.css', '/brand-mark.svg']) {
    const ready = await fetch(origin+path, { method:'HEAD', redirect:'error', signal:AbortSignal.timeout(3000) });
    if (ready.status !== 200) throw new Error('assets');
  }
  const partition = session.fromPartition('agentphone-' + randomBytes(16).toString('hex'));
  await partition.setProxy({ mode:'direct' });
  const checkClipboard = (contents, permission, details, requestingOrigin) =>
    mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents &&
    mayWriteSanitizedClipboard(permission, details, requestingOrigin, origin);
  partition.setPermissionCheckHandler((contents,permission,requestingOrigin,details)=>
    !!checkClipboard(contents,permission,details,requestingOrigin));
  partition.setPermissionRequestHandler((contents,permission,reply,details)=>
    reply(!!checkClipboard(contents,permission,details,origin)));
  partition.setDisplayMediaRequestHandler((_request,reply)=>reply(null));
  partition.on('will-download',event=>event.preventDefault());
  partition.webRequest.onBeforeRequest((details,reply)=>reply({cancel:!allowRequest(details,origin)}));
  const win = new BrowserWindow({
    title:name, width:1360, height:900, minWidth:440, minHeight:570, show:false,
    backgroundColor:'#f5f8ff', ...(existsSync(icon) ? {icon} : {}),
    webPreferences:{
      session:partition, contextIsolation:true, sandbox:true, nodeIntegration:false,
      nodeIntegrationInWorker:false, nodeIntegrationInSubFrames:false, preload,
      webSecurity:true, allowRunningInsecureContent:false, spellcheck:false,
      devTools:false, webviewTag:false, navigateOnDragDrop:false
    }
  });
  mainWindow = win;
  win.webContents.setWindowOpenHandler(()=>({ action:'deny' }));
  win.webContents.on('will-attach-webview',event=>event.preventDefault());
  win.webContents.on('will-redirect',event=>event.preventDefault());
  win.webContents.on('will-navigate',event=>event.preventDefault());
  win.webContents.on('will-frame-navigate',event=>event.preventDefault());
  win.webContents.on('render-process-gone',()=>{
    if (!win.isDestroyed()) failClosed('管理台窗口已意外关闭。请重新打开应用。');
  });
  win.on('closed',()=>{ if (mainWindow === win) mainWindow = undefined; });
  await win.loadURL(origin+'/#session='+credential);
  if (!quitting) showWindow();
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  ipcMain.on('agentphone:open-official', (event, url)=>{
    const frame = event.senderFrame;
    // Subframes, other windows, future navigation, and malformed targets are never admitted.
    if (quitting || !mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
        !frame || frame !== event.sender.mainFrame || !isLocalDocument(frame.url, origin)) return;
    void openOfficial(url);
  });
  app.on('second-instance',showWindow);
  app.on('activate',showWindow);
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit',()=>{quitting=true;retire();});
  app.whenReady().then(async()=>{setMenu();await start();}).catch(()=>{
    failClosed('无法启动 '+name+'。安装版请重新安装；ZIP 便携版请完整解压后再打开。若仍无法启动，请核对系统版本及所选安装包架构。');
  });
}
