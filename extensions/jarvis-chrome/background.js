/* Jarvis Chrome control: service worker. All logic is in bridge.js (tested with a stand-in chrome API). */
importScripts('bridge.js');

const bridge = self.JarvisBridge.createBridge({
  chrome,
  fetchImpl: (url, init) => fetch(url, init),
  version: chrome.runtime.getManifest().version,
});
const ready = bridge.loadCfg().then(() => bridge.hello()).catch(() => null);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  ready.then(() => bridge.onMessage(msg, sender)).then(reply, () => reply({ ok: false }));
  return true; // answered asynchronously
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => { ready.then(() => bridge.onTabUpdated(tabId, change, tab)); });
chrome.tabs.onRemoved.addListener((tabId) => { ready.then(() => bridge.onTabRemoved(tabId)); });
// Every 30 s: tell Jarvis the extension is here (and pick the poll up again after Chrome put the worker to sleep).
chrome.alarms.create('jarvis-hello', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'jarvis-hello') ready.then(() => bridge.hello()); });
// Site access taken back in chrome://extensions: any tab on that site is let go.
chrome.permissions.onRemoved.addListener(() => {
  ready.then(async () => {
    for (const id of bridge.handed()) {
      let tab = null;
      try { tab = await chrome.tabs.get(id); } catch (e) { tab = null; }
      if (!tab || !tab.url) await bridge.releaseLocal(id, 'permission_removed');
    }
  });
});
