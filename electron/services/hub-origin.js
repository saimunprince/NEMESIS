'use strict';
/**
 * SEC-03, step 3 (29 Dec 2026): Visual Hub pages from an origin of their own, so the app's own page can
 * do without 'unsafe-inline' in its script-src. Off unless JARVIS_HUB_ORIGIN=1: it has not been tried
 * in the running app yet.
 *
 * Today the Hub shows a model-written page in a sandboxed `srcdoc` frame. A srcdoc document inherits
 * the policy of the page that holds it, and Hub pages carry their own inline <script>, so the app's page
 * has to allow inline script for itself too. With the switch on:
 *   - the page hands the document to main (`visual-hub:page`), which keeps the last few in memory only
 *     and answers with an address, jarvis-hub://page/<random id>;
 *   - the frame is `<iframe sandbox="allow-scripts" src="jarvis-hub://page/...">`. That document is not
 *     a srcdoc one, so it has its own policy: the response's header (PAGE_CSP below, the same words as
 *     the meta the page already carries, plus `sandbox allow-scripts` so it is opaque however it is
 *     loaded, and `frame-ancestors` naming the app's page);
 *   - the app's page gets `frame-src ... jarvis-hub:` and its script-src loses 'unsafe-inline' (tighten()).
 * Nothing is written to disk, nothing is fetched, and an address that was never given answers 404.
 */
const crypto = require('crypto');

const HUB_SCHEME = 'jarvis-hub';
const HUB_HOST = 'page';
/** The entry for protocol.registerSchemesAsPrivileged (main.js, before app.ready). No fetch, no CORS: it is only ever a frame. */
const HUB_SCHEME_PRIVILEGES = Object.freeze({ scheme: HUB_SCHEME, privileges: { standard: true, secure: true } });
/** As src/renderer/services/visual/html.ts PAGE_CSP: inline style and script only, pictures as data:/blob: only. */
const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";
const MAX_CHARS = 1_500_000; // visual-hub-capture-page's own limit (channel-checks.js)
const KEPT = 6;              // a page being written is redrawn every 600 ms: the frame only ever needs the newest

const hubOriginOn = (env = process.env) => env.JARVIS_HUB_ORIGIN === '1';

/** The app page's policy with the switch on: no inline script for the app itself, Hub frames from their own scheme. */
function tighten(csp) {
  return String(csp).split('; ').map((line) => {
    const [name, ...sources] = line.split(/\s+/);
    if (name === 'script-src') return [name, ...sources.filter((s) => s !== "'unsafe-inline'")].join(' ');
    if (name === 'frame-src') return [name, ...sources.filter((s) => s !== `${HUB_SCHEME}:`), `${HUB_SCHEME}:`].join(' ');
    return line;
  }).join('; ');
}

function createHubPages({ kept = KEPT, maxChars = MAX_CHARS, newId = () => crypto.randomBytes(16).toString('hex') } = {}) {
  const pages = new Map(); // id -> html, oldest first
  return {
    /** Keeps the document and says where the frame finds it. */
    put(html) {
      if (typeof html !== 'string' || !html || html.length > maxChars) return { ok: false, code: 'bad_request' };
      const id = newId();
      pages.set(id, html);
      while (pages.size > kept) pages.delete(pages.keys().next().value);
      return { ok: true, url: `${HUB_SCHEME}://${HUB_HOST}/${id}` };
    },
    /** What the protocol answers: `{ status, headers, body }`. `ancestor` is the app page's origin. */
    respond(url, { method = 'GET', ancestor = '' } = {}) {
      const plain = (status, body) => ({ status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, body });
      if (method !== 'GET') return plain(405, 'method');
      const m = new RegExp(`^${HUB_SCHEME}://${HUB_HOST}/([0-9a-f]{32})$`).exec(String(url || ''));
      const html = m ? pages.get(m[1]) : undefined;
      if (html === undefined) return plain(404, 'no such page');
      const from = /^https?:\/\/[a-z0-9.:[\]-]+$/i.test(ancestor) ? ancestor : "'none'";
      return {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': `${PAGE_CSP}; sandbox allow-scripts; frame-ancestors ${from}`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
        body: html,
      };
    },
    size: () => pages.size,
    clear: () => pages.clear(),
  };
}

/**
 * main.js, next to the tile protocol: the page's channel always (it answers `off` while the switch is
 * off, and the page then keeps its srcdoc frame), the scheme's handler only with the switch on.
 * `mayAct()`: not behind Face Lock, not signed out. `appOrigin()`: the app page's origin.
 */
function registerHubOrigin({ ipcMain, protocol, env = process.env, mayAct = () => true, appOrigin = () => '', pages = createHubPages(), log = console }) {
  const on = hubOriginOn(env);
  ipcMain.handle('visual-hub:page', (_event, arg) => {
    if (!on) return { ok: false, code: 'off' };
    let may = false;
    try { may = mayAct() === true; } catch { may = false; }
    if (!may) return { ok: false, code: 'locked' };
    return pages.put(arg && typeof arg === 'object' ? arg.html : undefined);
  });
  if (!on) return { on, pages };
  protocol.handle(HUB_SCHEME, (request) => {
    try {
      let ancestor = '';
      try { ancestor = String(appOrigin() || ''); } catch { ancestor = ''; }
      const out = pages.respond(request.url, { method: request.method || 'GET', ancestor });
      return new Response(out.body, { status: out.status, headers: out.headers });
    } catch (err) {
      try { log.warn?.('[Hub] page request failed:', err?.message || err); } catch { /* no log */ }
      return new Response('failed', { status: 500 });
    }
  });
  return { on, pages };
}

module.exports = { HUB_SCHEME, HUB_SCHEME_PRIVILEGES, PAGE_CSP, hubOriginOn, tighten, createHubPages, registerHubOrigin };
