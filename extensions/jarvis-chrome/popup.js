/* Jarvis Chrome control: the popup. Asking Chrome for a site's access needs this click (a user gesture). */
'use strict';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const STATUS = {
  not_paired: 'Not paired with Jarvis yet.',
  offline: 'Jarvis is not answering. Is it open, with Chrome control switched on?',
  not_connected: 'Jarvis is not answering.',
  other_extension: 'Jarvis is paired with another copy of this extension. Make a new pairing code in Jarvis.',
  forbidden: 'Jarvis refused this extension. Make a new pairing code in Jarvis.',
};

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
    $('status').textContent = STATUS[(s && s.code) || 'offline'] || STATUS.offline;
  } else if (s.locked) {
    $('status').textContent = 'Jarvis is locked. Unlock it first.';
  } else {
    $('status').textContent = 'Connected to Jarvis.';
  }
  const handed = new Set((s && s.handed) || []);
  $('stopAll').hidden = handed.size === 0;
  const url = tab && tab.url ? tab.url : '';
  const onThis = tab && handed.has(tab.id);
  $('tabBox').hidden = !paired || !s.connected;
  $('site').textContent = onThis ? `Jarvis is using this tab (${new URL(url).hostname}).`
    : url.startsWith('https://') ? `This tab: ${new URL(url).hostname}` : 'This tab is not an https page Jarvis can use.';
  $('hand').hidden = Boolean(onThis);
  $('hand').disabled = !url.startsWith('https://') && !onThis;
  $('release').hidden = !onThis;
}

$('pair').addEventListener('click', async () => {
  const r = await send({ type: 'pair', code: $('code').value });
  $('code').value = '';
  await refresh(r && r.ok ? 'Paired.' : (r && r.message) || 'Pairing did not work.');
});

$('hand').addEventListener('click', async () => {
  if (!tab) return;
  // The page address is only visible here because clicking the button gave this tab temporary access.
  const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = current && current.url ? current.url : '';
  let origin = '';
  try { const u = new URL(url); if (u.protocol === 'https:') origin = `${u.origin}/*`; } catch (e) { origin = ''; }
  if (!origin) { await refresh('Only https pages can be used.'); return; }
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) { await refresh('Chrome access to this site was not given.'); return; }
  const r = await send({ type: 'hand', tabId: current.id, url });
  await refresh(r && r.ok ? '' : (r && r.message) || 'Jarvis said no.');
});

$('release').addEventListener('click', async () => { if (tab) await send({ type: 'release', tabId: tab.id }); await refresh('Stopped.'); });
$('stopAll').addEventListener('click', async () => { await send({ type: 'release-all' }); await refresh('Stopped.'); });
$('unpair').addEventListener('click', async () => { await send({ type: 'unpair' }); await refresh('Unpaired.'); });

refresh();
