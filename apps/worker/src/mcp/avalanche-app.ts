import { cardCss } from '../avalanche/card';
import { expiryWatcher } from '../avalanche/expiry';
import { avalanchePath } from '../avalanche/service';
import { escapeHtml } from '../web/render/html';

export const refreshAvalancheTool = 'refresh_avalanche_danger';

// Hosts may cache the HTML resource indefinitely. Keep it free of selections and bulletins.
export function avalancheApp(origin: string) {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; script-src-attr 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Powdercrawl · JAN</title>
<style>
:root{color-scheme:light dark;font:1rem/1.5 system-ui,sans-serif}
body{margin:0;padding:1rem;overflow-wrap:anywhere}
a{color:light-dark(#116582,#79cce7);text-underline-offset:.2em}
footer{margin-top:.7rem;font-size:.88rem}
output{user-select:all}
${cardCss}
</style>
</head>
<body>
<main aria-live="polite"></main>
<footer><a href="${escapeHtml(origin + avalanchePath)}" target="_blank" rel="noopener noreferrer">Powdercrawl で雪崩情報を確認する · Open on Powdercrawl</a>
<output></output></footer>
<script>
${expiryWatcher}
const main = document.querySelector('main');
const link = document.querySelector('footer a');
const address = document.querySelector('output');
const site = new URL(link.href).origin;
const protocolVersion = '2026-01-26';
let nextId = 1;
let capabilities, input, pending, timer, stopWatching, openId;
let target = '*';

function send(message) {
  parent.postMessage({jsonrpc: '2.0', ...message}, target);
}

function safeLink(value) {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (url.username || url.password) return;
  if (url.protocol === 'https:' || (url.protocol === 'http:' && url.origin === site)) return url;
}

function clearView() {
  clearTimeout(timer);
  stopWatching?.();
  stopWatching = undefined;
  pending = undefined;
  main.replaceChildren();
  address.textContent = '';
}

function refresh() {
  clearView();
  if (!input || !capabilities?.serverTools || document.hidden) return;
  pending = {id: crypto.randomUUID(), started: performance.now()};
  timer = setTimeout(clearView, 10000);
  send({id: pending.id, method: 'tools/call', params: {name: '${refreshAvalancheTool}', arguments: {...input, view_request_id: pending.id}}});
}

function display(result) {
  const requestId = pending.id;
  const elapsed = performance.now() - pending.started;
  clearView();
  if (document.hidden || result?._meta?.viewRequestId !== requestId || result.isError || typeof result?._meta?.html !== 'string') return;
  const {html, expiresAt, serverTime} = result._meta;
  if (expiresAt !== null || result.structuredContent?.status === 'ok') {
    // Use both clocks so a slow device clock cannot extend the display period.
    const end = Date.parse(expiresAt);
    const remaining = Math.min(end - Date.now(), end - serverTime - elapsed);
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    stopWatching = watchExpiry(end, remaining, clearView);
  }
  // Only accept the server-rendered view in a reply to this frame's latest live request.
  main.innerHTML = html;
  for (const a of main.querySelectorAll('a')) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
}

function receive({source, origin, data}) {
  if (source !== parent || (target !== '*' && origin !== target) || data?.jsonrpc !== '2.0') return;
  const {method, params, id, result} = data;
  if (!capabilities) {
    if (id !== 1 || method || result?.protocolVersion !== protocolVersion || !result.hostCapabilities) return;
    capabilities = result.hostCapabilities;
    if (origin && origin !== 'null') target = origin;
    send({method: 'ui/notifications/initialized'});
    new ResizeObserver(() => send({method: 'ui/notifications/size-changed', params: {
      width: document.body.offsetWidth, height: document.body.offsetHeight
    }})).observe(document.body);
    return;
  }
  if (method === 'ui/notifications/tool-input') {
    input = params?.arguments;
    const en = input?.lang === 'en';
    document.documentElement.lang = en ? 'en' : 'ja';
    link.textContent = en ? 'Check avalanche information on Powdercrawl' : 'Powdercrawl で雪崩情報を確認する';
    link.href = site + (en ? '/en' : '') + '${avalanchePath}';
    refresh();
  } else if (method === 'ui/notifications/tool-result') {
    // A stored result can supply a link, never the card or a rating.
    const url = safeLink(params?.structuredContent?.url);
    if (url?.origin === site) link.href = url.href;
  } else if (method === 'ui/notifications/tool-cancelled' || method === 'ui/resource-teardown') {
    input = undefined;
    clearView();
    if (method === 'ui/resource-teardown') {
      removeEventListener('message', receive);
      send({id, result: {}});
    }
  } else if (method === 'ping') {
    send({id, result: {}});
  } else if (!method && pending && id === pending.id) {
    display(result);
  } else if (!method && id === openId && result && !result.isError) {
    address.textContent = '';
  }
}

document.addEventListener('click', event => {
  const a = event.target.closest('a');
  if (!a) return;
  const url = safeLink(a.href);
  if (!url) {
    event.preventDefault();
    return;
  }
  // If the sandbox blocks popups or the host denies the request, the URL can still be copied.
  address.textContent = ' ' + url.href;
  if (capabilities?.openLinks) {
    event.preventDefault();
    openId = ++nextId;
    send({id: openId, method: 'ui/open-link', params: {url: url.href}});
  }
});
addEventListener('message', receive);
addEventListener('pagehide', clearView);
addEventListener('pageshow', event => { if (event.persisted) refresh(); });
document.addEventListener('visibilitychange', refresh);
send({id: nextId, method: 'ui/initialize', params: {
  protocolVersion, appInfo: {name: 'Powdercrawl', version: '1.0.0'}, appCapabilities: {}
}});
</script>
</body></html>`;
}
