// Pure desktop admission rules; use exact canonical URLs, not hostname substring matches.
const OFFICIAL_LINKS = new Set([
  'https://agentphone.ai/dashboard',
  'https://agentphone.ai/settings',
  'https://docs.agentphone.ai/usage'
]);
const ASSETS = new Set(['/app.js', '/settings.js', '/styles.css', '/brand-mark.svg']);
const API = new Map([
  ['/api/status', new Set(['GET'])],
  ['/api/settings', new Set(['GET'])],
  ['/api/settings/prepare', new Set(['POST'])],
  ['/api/settings/commit', new Set(['POST'])],
  ['/api/overview', new Set(['GET'])],
  ['/api/session', new Set(['POST', 'DELETE'])],
  ['/api/quit', new Set(['POST'])],
  ['/api/outbound/prepare', new Set(['POST'])],
  ['/api/outbound/commit', new Set(['POST'])]
]);
const UI_FRAGMENTS = new Set(['', '#main', '#overview', '#numbers', '#messages', '#calls', '#usage', '#settings']);
const SESSION_FRAGMENT = /^#session=[a-f0-9]{64}$/;
export function officialURL(value) {
  return typeof value === 'string' && OFFICIAL_LINKS.has(value) ? value : null;
}
export function isLocalDocument(value, origin) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.origin === origin && url.pathname === '/' &&
      !url.username && !url.password && !url.search && (UI_FRAGMENTS.has(url.hash) || SESSION_FRAGMENT.test(url.hash));
  } catch { return false; }
}
export function allowRequest({ url: value, method, resourceType }, origin) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.origin !== origin || url.username || url.password) return false;
    if (resourceType === 'mainFrame') return method === 'GET' && isLocalDocument(value, origin);
    if (resourceType === 'subFrame' || url.hash) return false;
    if (ASSETS.has(url.pathname)) return method === 'GET' && !url.search;
    if (url.pathname !== '/api/overview' && url.search) return false;
    return API.get(url.pathname)?.has(method) ?? false;
  } catch { return false; }
}
export function mayWriteSanitizedClipboard(permission, details, requestingOrigin, origin) {
  // Needed only for the user's Copy number action. Never grant clipboard reading,
  // capture, mic, camera, location, file access, or unknown future permissions.
  return permission === 'clipboard-sanitized-write' &&
    (requestingOrigin === origin || requestingOrigin === origin + '/') &&
    details?.isMainFrame === true && isLocalDocument(details.requestingUrl, origin);
}
