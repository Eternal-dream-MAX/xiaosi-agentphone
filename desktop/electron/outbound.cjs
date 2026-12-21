// Sandboxed isolated preload: no API exposed to the page/world. Only a real user
// activation of a top-level official anchor can ask the main process to open it.
const { ipcRenderer } = require('electron');
if (process.isMainFrame) {
  const candidates = new Set([
    'https://agentphone.ai/dashboard',
    'https://agentphone.ai/settings',
    'https://docs.agentphone.ai/usage'
  ]);
  const follow = event => {
    if (!event.isTrusted || event.defaultPrevented || ![0, 1].includes(event.button)) return;
    const anchor = event.target?.closest?.('a[href]');
    const href = anchor?.href;
    if (!candidates.has(href)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    ipcRenderer.send('agentphone:open-official', href);
  };
  document.addEventListener('click', follow, true);
  document.addEventListener('auxclick', follow, true);
}
