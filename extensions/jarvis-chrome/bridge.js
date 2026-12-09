/*
 * Jarvis Chrome control: the extension's side of the channel (runs in the service worker).
 *
 * - Talks ONLY to Jarvis at http://127.0.0.1:<port>, with the pairing secret the user pasted once.
 * - Knows only the tabs the user handed over from the popup ("Let Jarvis use this tab"). It never lists
 *   other tabs, never reads history, cookies or passwords (the extension has no such permission).
 * - Works on a tab only while Chrome has granted host access for that tab's site (asked per site when the
 *   user hands a tab) AND Jarvis says the site is on the user's allowlist. A tab that goes anywhere else
 *   is let go at once.
 * - Shows it: a badge on the extension button of a handed tab and a bar with Stop inside the page.
 *
 * createBridge({ chrome, fetchImpl, version }) so tests can drive it with a stand-in chrome API.
 */
(function install(root) {
  'use strict';

  const RETRY_MS = 3000;
  const PAGE_FILE = 'page.js';
  const OPS = new Set(['snapshot', 'inspect', 'click', 'type', 'press', 'scroll', 'navigate']);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function parseCode(raw) {
    const m = /^\s*JARVIS-(\d{2,5})-([A-Za-z0-9_-]{20,100})\s*$/.exec(String(raw || ''));
    if (!m) return null;
    const port = Number(m[1]);
    return port > 0 && port < 65536 ? { port, secret: m[2] } : null;
  }

  const originOf = (url) => { try { const u = new URL(url); return u.protocol === 'https:' ? `${u.origin}/*` : ''; } catch (e) { return ''; } };
  const hostOf = (url) => { try { return new URL(url).hostname; } catch (e) { return ''; } };

  function createBridge({ chrome, fetchImpl, version = '1.0.0', retryMs = RETRY_MS }) {
    let cfg = null;
    const handed = new Map();   // tabId -> host
    let looping = false;
    let stopped = false;
    let lastState = { connected: false, code: 'not_paired', enabled: false, locked: false };

    async function loadCfg() {
      const s = await chrome.storage.local.get(['port', 'secret']);
      cfg = s && s.port && s.secret ? { port: s.port, secret: s.secret } : null;
      const t = await chrome.storage.session.get(['handed']);
      handed.clear();
      for (const [id, host] of Object.entries((t && t.handed) || {})) handed.set(Number(id), host);
      return cfg;
    }

    const saveHanded = () => chrome.storage.session.set({ handed: Object.fromEntries(handed) });

    async function post(route, body) {
      if (!cfg) return { ok: false, code: 'not_paired' };
      try {
        const r = await fetchImpl(`http://127.0.0.1:${cfg.port}${route}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.secret}` },
          body: JSON.stringify(body || {}),
          cache: 'no-store',
        });
        const j = await r.json().catch(() => null);
        return j && typeof j === 'object' ? j : { ok: false, code: 'bad_reply' };
      } catch (e) {
        return { ok: false, code: 'offline' };
      }
    }

    async function hello() {
      if (!cfg) { lastState = { connected: false, code: 'not_paired', enabled: false, locked: false }; return lastState; }
      const r = await post('/hello', { version });
      lastState = r.ok
        ? { connected: true, code: '', enabled: r.enabled === true, locked: r.locked === true }
        : { connected: false, code: r.code || 'offline', enabled: false, locked: false };
      if (!r.ok && handed.size && r.code !== 'offline') await releaseAllLocal();
      if (r.ok && handed.size) loop();
      return lastState;
    }

    async function pair(code) {
      const c = parseCode(code);
      if (!c) return { ok: false, code: 'bad_code', message: 'That is not a Jarvis pairing code. It looks like JARVIS-12345-…' };
      const before = cfg;
      cfg = c;
      const r = await post('/hello', { version });
      if (!r.ok) { cfg = before; return { ok: false, code: r.code || 'offline', message: r.message || 'Jarvis did not answer. Is it open, with Chrome control on?' }; }
      await chrome.storage.local.set({ port: c.port, secret: c.secret });
      lastState = { connected: true, code: '', enabled: r.enabled === true, locked: r.locked === true };
      return { ok: true };
    }

    async function unpair() {
      await releaseAllLocal();
      cfg = null;
      await chrome.storage.local.remove(['port', 'secret']);
      lastState = { connected: false, code: 'not_paired', enabled: false, locked: false };
      return { ok: true };
    }

    // ── Marker: badge + in-page bar ──

    async function mark(tabId, on) {
      try {
        await chrome.action.setBadgeText({ tabId, text: on ? 'ON' : '' });
        if (on) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#c2410c' });
        await chrome.action.setTitle({ tabId, title: on ? 'Jarvis is using this tab. Click to stop.' : 'Jarvis' });
      } catch (e) { /* tab gone */ }
      try {
        if (on) await inject(tabId);
        await callPage(tabId, 'banner', { on, site: handed.get(tabId) || '' });
      } catch (e) { /* no access any more: nothing to show or hide */ }
    }

    async function inject(tabId) {
      await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', files: [PAGE_FILE] });
    }

    async function callPage(tabId, op, opts) {
      const out = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'ISOLATED',
        func: (name, o) => (globalThis.__jarvisPage && typeof globalThis.__jarvisPage[name] === 'function'
          ? globalThis.__jarvisPage[name](o) : { ok: false, code: 'not_ready', message: 'The page is not ready. Read it again.' }),
        args: [op, opts || {}],
      });
      const first = Array.isArray(out) ? out[0] : null;
      return first && first.result && typeof first.result === 'object' ? first.result : { ok: false, code: 'no_result', message: 'The page did not answer.' };
    }

    // ── Hand over / take back ──

    async function canUse(url) {
      const origin = originOf(url);
      if (!origin) return false;
      try { return await chrome.permissions.contains({ origins: [origin] }); } catch (e) { return false; }
    }

    /** From the popup, after the user clicked "Let Jarvis use this tab" (and Chrome granted the site). */
    async function hand(tabId, url) {
      if (!cfg) return { ok: false, code: 'not_paired', message: 'Pair this extension with Jarvis first.' };
      if (!(await canUse(url))) return { ok: false, code: 'no_permission', message: 'Chrome did not allow access to this site. Only https sites can be used.' };
      const r = await post('/hand', { tabId, url });
      if (!r.ok) return { ok: false, code: r.code || 'refused', message: r.message || 'Jarvis said no.' };
      handed.set(tabId, hostOf(url));
      await saveHanded();
      await mark(tabId, true);
      loop();
      return { ok: true };
    }

    async function releaseLocal(tabId, why, tell = true) {
      if (!handed.has(tabId)) return;
      handed.delete(tabId);
      await saveHanded();
      await mark(tabId, false);
      if (tell) await post('/release', { tabId, why });
    }

    async function releaseAllLocal() {
      for (const id of [...handed.keys()]) await releaseLocal(id, 'extension', false);
    }

    // ── Commands from Jarvis ──

    async function waitLoaded(tabId, capMs) {
      const end = Date.now() + capMs;
      for (;;) {
        let t = null;
        try { t = await chrome.tabs.get(tabId); } catch (e) { return null; }
        if (!t || t.status === 'complete' || Date.now() > end) return t;
        await sleep(150);
      }
    }

    async function execute(cmd) {
      const tabId = Number(cmd && cmd.tabId);
      const op = String(cmd && cmd.op);
      if (!OPS.has(op)) return { ok: false, code: 'bad_op', message: 'Unknown command.' };
      if (!handed.has(tabId)) return { ok: false, code: 'not_handed', message: 'That tab is not handed to Jarvis.' };
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (e) { tab = null; }
      if (!tab) { await releaseLocal(tabId, 'closed'); return { ok: false, code: 'tab_closed', message: 'The tab was closed.' }; }
      // Without host access Chrome hides the address: then this is not a site the user allowed.
      if (!tab.url || !(await canUse(tab.url))) {
        await releaseLocal(tabId, 'no_permission');
        return { ok: false, code: 'not_allowed', message: 'The tab is on a site Jarvis may not use, so it was let go.' };
      }
      const opts = (cmd && cmd.opts) || {};
      if (op === 'navigate') {
        const to = String(opts.url || '');
        if (!(await canUse(to))) return { ok: false, code: 'not_allowed', message: 'Chrome has not allowed Jarvis on that site. The user must hand a tab on it once.' };
        await chrome.tabs.update(tabId, { url: to });
        await sleep(300);
        const t = await waitLoaded(tabId, 15000);
        if (t && t.url && handed.has(tabId)) await mark(tabId, true);
        return { ok: true, url: (t && t.url) || '', title: (t && t.title) || '' };
      }
      try {
        await inject(tabId);
        const out = await callPage(tabId, op, opts);
        if (op === 'click' || op === 'press') {
          await sleep(400);
          const t = await waitLoaded(tabId, 10000);
          if (t) { out.url = t.url || ''; out.title = t.title || ''; }
          if (t && t.url && handed.has(tabId) && (await canUse(t.url))) { try { await mark(tabId, true); } catch (e) { /* ignore */ } }
        }
        if (!out.url) out.url = tab.url;
        return out;
      } catch (e) {
        return { ok: false, code: 'page_failed', message: String((e && e.message) || e).slice(0, 200) };
      }
    }

    async function reconcile(ids) {
      const keep = new Set((Array.isArray(ids) ? ids : []).map(Number));
      for (const id of [...handed.keys()]) if (!keep.has(id)) await releaseLocal(id, 'jarvis', false);
    }

    /** Long-poll while at least one tab is handed. */
    async function loop() {
      if (looping || stopped) return;
      looping = true;
      try {
        while (cfg && handed.size && !stopped) {
          const r = await post('/poll', {});
          if (!r.ok) {
            lastState = { ...lastState, connected: false, code: r.code || 'offline' };
            if (r.code === 'not_paired' || r.code === 'other_extension' || r.code === 'forbidden') { await releaseAllLocal(); break; }
            await sleep(retryMs);
            continue;
          }
          lastState = { connected: true, code: '', enabled: r.enabled === true, locked: r.locked === true };
          await reconcile(r.tabs);
          if (r.command) {
            const result = await execute(r.command);
            await post('/result', { id: r.command.id, result });
          }
        }
      } finally {
        looping = false;
      }
    }

    // ── Chrome events ──

    async function onTabUpdated(tabId, change, tab) {
      if (!handed.has(tabId) || !change || change.status !== 'complete') return;
      const url = (tab && tab.url) || '';
      if (!url || !(await canUse(url))) { await releaseLocal(tabId, 'left_allowlist'); return; }
      const r = await post('/navigated', { tabId, url });
      if (!r.ok && r.code !== 'offline') { await releaseLocal(tabId, 'left_allowlist', false); return; }
      handed.set(tabId, hostOf(url));
      await saveHanded();
      await mark(tabId, true);
    }

    async function onTabRemoved(tabId) {
      if (handed.has(tabId)) await releaseLocal(tabId, 'closed');
    }

    /** runtime messages: from the popup (no sender.tab) or the in-page Stop bar (sender.tab). */
    async function onMessage(msg, sender) {
      const self = sender && sender.id === chrome.runtime.id;
      if (!self || !msg || typeof msg !== 'object') return { ok: false };
      if (msg.type === 'stop-from-page') {
        if (sender.tab && handed.has(sender.tab.id)) await releaseLocal(sender.tab.id, 'user_in_tab');
        return { ok: true };
      }
      if (sender.tab) return { ok: false }; // everything else only from the popup
      switch (msg.type) {
        case 'state': {
          const s = await hello();
          return { ok: true, paired: Boolean(cfg), ...s, handed: [...handed.keys()] };
        }
        case 'pair': return pair(msg.code);
        case 'unpair': return unpair();
        case 'hand': return hand(Number(msg.tabId), String(msg.url || ''));
        case 'release': await releaseLocal(Number(msg.tabId), 'user_in_popup'); return { ok: true };
        case 'release-all': for (const id of [...handed.keys()]) await releaseLocal(id, 'user_in_popup'); return { ok: true };
        default: return { ok: false };
      }
    }

    return {
      loadCfg, hello, pair, unpair, hand, releaseLocal, execute, loop, onTabUpdated, onTabRemoved, onMessage,
      handed: () => [...handed.keys()],
      state: () => ({ ...lastState }),
      stop: () => { stopped = true; },
    };
  }

  root.JarvisBridge = { createBridge, parseCode };
  if (typeof module !== 'undefined' && module.exports) module.exports = { createBridge, parseCode };
}(typeof globalThis !== 'undefined' ? globalThis : self));
