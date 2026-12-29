/* Jarvis Chrome control: the popup. Asking Chrome for a site's access needs this click (a user gesture). */
'use strict';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
// The words (popup-strings.js, loaded before this file): English or Bangla by the browser's language.
const LANG = popupLanguage(navigator);
const T = (key, vars) => popupText(LANG, key, vars);
const STATUS_CODES = ['not_paired', 'offline', 'not_connected', 'other_extension', 'forbidden'];
const statusText = (code) => popupText(LANG, `status.${STATUS_CODES.includes(code) ? code : 'offline'}`);
document.documentElement.lang = LANG;
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = T(el.getAttribute('data-i18n'));
for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', T(el.getAttribute('data-i18n-label')));

let tab = null;

async function refresh(message) {
  $('msg').textContent = message || '';
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = active || null;
  const s = await send({ type: 'state' });
  const paired = Boolean(s && s.paired);
  $('pairBox').hidden = paired && s.code !== 'not_paired';
  $('unpair').hidden = !paired;
  if (!s || !s.connected) {
    $('status').textContent = statusText((s && s.code) || 'offline');
  } else if (s.locked) {
    $('status').textContent = T('status.locked');
  } else {
    $('status').textContent = T('status.connected');
  }
  const handed = new Set((s && s.handed) || []);
  $('stopAll').hidden = handed.size === 0;
  const url = tab && tab.url ? tab.url : '';
  const onThis = tab && handed.has(tab.id);
  $('tabBox').hidden = !paired || !s.connected;
  $('site').textContent = onThis ? T('site.using', { host: new URL(url).hostname })
    : url.startsWith('https://') ? T('site.this', { host: new URL(url).hostname }) : T('site.notHttps');
  $('hand').hidden = Boolean(onThis);
  $('hand').disabled = !url.startsWith('https://') && !onThis;
  $('release').hidden = !onThis;
}

$('pair').addEventListener('click', async () => {
  const r = await send({ type: 'pair', code: $('code').value });
  $('code').value = '';
  await refresh(r && r.ok ? T('pair.done') : (r && r.message) || T('pair.failed'));
});

$('hand').addEventListener('click', async () => {
  if (!tab) return;
  // The page address is only visible here because clicking the button gave this tab temporary access.
  const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = current && current.url ? current.url : '';
  let origin = '';
  try { const u = new URL(url); if (u.protocol === 'https:') origin = `${u.origin}/*`; } catch (e) { origin = ''; }
  if (!origin) { await refresh(T('tab.onlyHttps')); return; }
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) { await refresh(T('tab.notGranted')); return; }
  const r = await send({ type: 'hand', tabId: current.id, url });
  await refresh(r && r.ok ? '' : (r && r.message) || T('tab.refused'));
});

$('release').addEventListener('click', async () => { if (tab) await send({ type: 'release', tabId: tab.id }); await refresh(T('stop.done')); });
$('stopAll').addEventListener('click', async () => { await send({ type: 'release-all' }); await refresh(T('stop.done')); });
$('unpair').addEventListener('click', async () => { await send({ type: 'unpair' }); await refresh(T('unpair.done')); });

refresh();
