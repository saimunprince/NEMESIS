'use strict';
/**
 * Session hardening for the app's own pages: the content security policy, the placeholder domain,
 * Local-only mode, the bridge and engine tokens, the provider key swap and the permission handlers.
 * Moved out of main.js as it stood (version 1 split, no behaviour change); main.js calls it at the
 * same point of start-up.
 *
 * `ctx` is main.js's own names: the ones read as `ctx.<name>` can change while the app runs.
 */

function setupSession(ctx) {
  const {
    BRIDGE_TOKEN, IS_DEV, SMOKE, isLocalAppUrl, keys, services, session,
  } = ctx;
  const ses = session.defaultSession;
  // E-03: scripts only from the app itself (no remote script, no eval). 'unsafe-inline' has to
  // stay while Visual Hub pages are model-written HTML in a sandboxed srcdoc iframe, which inherits
  // this policy, and they carry their own inline <script>; with JARVIS_HUB_ORIGIN=1 they come from
  // a scheme of their own and it goes (services/hub-origin.js tighten). 'wasm-unsafe-eval' is for
  // MediaPipe and onnxruntime (Face Lock, gestures).
  // SEC-03 (29 Dec): connect-src names its schemes instead of '*'. Every http(s) and ws(s) host stays
  // open, because the user can point the app at any provider or a LAN Ollama; the map's own scheme is
  // named; data: and blob: are not, nothing in the page fetches them. style-src and font-src lost
  // 'https:': every stylesheet and font ships with the app (tests/node/app-csp.test.js looks).
  // SEC-03: frames are named, not whole schemes. The page makes two kinds of frame: the Visual Hub's
  // srcdoc one (no address, so nothing to allow) and the info panel's video player, whose address
  // is always one of the two below (features/windows/markdown.tsx, videoEmbed). A new embed needs
  // its origin added here; tests/node/app-csp.test.js checks the two against the page.
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
    "worker-src 'self' blob:",
    "connect-src 'self' https: http: ws: wss: jarvis-tiles:",
    'media-src * data: blob:',
    'img-src * data: blob: jarvis-tiles:',
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  const hubOrigin = require('../services/hub-origin');
  const pageCsp = hubOrigin.hubOriginOn() ? hubOrigin.tighten(csp) : csp;
  ses.webRequest.onHeadersReceived((details, callback) => {
    try {
      const headers = { ...(details.responseHeaders || {}) };
      if (isLocalAppUrl(details.url)) headers['Content-Security-Policy'] = [pageCsp];
      callback({ responseHeaders: headers });
    } catch (err) {
      console.error('[Main] onHeadersReceived failed:', err?.message || err);
      callback({});
    }
  });
  // E-10: a key-proxy placeholder on a provider request is swapped for the real key here, on the
  // way out, only for the provider's own host and only for the app's page.
  const keyProxy = require('../services/key-proxy');
  const realKeys = () => ({ gemini: keys.gemini(), geminiBackup: keys.geminiBackup(), openrouter: keys.openrouter() });
  const appOrigin = () => { try { return ctx.serverUrl ? new URL(ctx.serverUrl).origin : ''; } catch { return ''; } };
  // Headers only, never the URL: a redirect would show the real key to the page (Response.url).
  const refusedKeyProxy = (details) => {
    console.warn('[Main][keys] placeholder key left unswapped (not the app page):', String(details.url).split('?')[0].slice(0, 120));
    ctx.securityLog?.record('key_proxy_refused', { url: String(details.url || '').split('?')[0] });
  };
  // No site exists behind the placeholder domain: requests to it are dropped before DNS.
  ses.webRequest.onBeforeRequest((details, callback) => {
    let host = '';
    try { host = new URL(details.url).hostname; } catch { /* ignore */ }
    if (host === 'jarvis.local' || host.endsWith('.jarvis.local')) {
      // The page's own forms go to the bridge on this PC; anything else to the placeholder is dropped.
      const api = /^https:\/\/jarvis\.local\/api\/([a-z-]+)$/.exec(details.url.split('?')[0]);
      if (api && ctx.serverUrl && ['submit-feedback', 'interview', 'get-payment-config'].includes(api[1])) return callback({ redirectURL: `${ctx.serverUrl}/__api/${api[1]}` });
      return callback({ cancel: true });
    }
    if ((SMOKE || IS_DEV) && (details.resourceType === 'mainFrame' || details.url.startsWith(ctx.serverUrl || 'http://127.0.0.1'))) console.log('[Main][net]', details.method, details.resourceType, details.url.slice(0, 120));
    // Local-only mode (L01): the page and net.fetch reach only this PC and the local network.
    const localOnly = require('../services/local-only');
    if (localOnly.refuses(details.url)) { localOnly.noteRefused(details.resourceType || 'request', host); return callback({ cancel: true }); }
    callback({});
  });
  if (SMOKE || IS_DEV) {
    ses.webRequest.onErrorOccurred((details) => console.warn('[Main][net] error', details.error, details.url.slice(0, 120)));
  }
  // One listener per session: the bridge token for the
  // page's own forms. The forms reach the bridge through the jarvis.local redirect, which makes the
  // browser drop Referer and send "Origin: null"; the token (added here, by main, only to requests
  // made inside the app) is how the bridge knows the call is ours (E-16).
  // E-10: the same listener swaps the placeholder provider keys in x-goog-api-key and
  // Authorization: Bearer for requests whose Origin is the app page (a sandboxed Visual Hub page
  // sends "Origin: null" and keeps the placeholder, which the provider rejects).
  // The voice engine's token stays in main too: the page gets a placeholder from voice-beta:start
  // and the real token is put in here, only on the engine's own port and only for the app page
  // (engine-auth.js). The 127.0.0.1 filters cover every port, HTTP and the WebSocket handshake.
  const engineAuth = require('../services/engine-auth');
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://generativelanguage.googleapis.com/*', 'https://openrouter.ai/*', 'http://127.0.0.1/__api/*', ...engineAuth.ENGINE_URL_FILTERS] }, (details, callback) => {
    let requestHeaders = { ...details.requestHeaders };
    try {
      const engine = services.voiceBeta?.engineAuth?.() || {};
      if (engine.port) requestHeaders = engineAuth.injectEngineToken(details.url, requestHeaders, { ...engine, appOrigin: appOrigin() }).headers;
    } catch (err) { console.error('[Main] engine token (headers) failed:', err?.message || err); }
    if (ctx.serverUrl && details.url.startsWith(`${ctx.serverUrl}/__api/`)) {
      requestHeaders['X-Jarvis-Bridge'] = BRIDGE_TOKEN;
    }
    try {
      if (keyProxy.providerFor(details.url)) {
        const origin = keyProxy.originHeader(requestHeaders);
        const trusted = Boolean(origin) && origin === appOrigin();
        const out = keyProxy.rewriteHeaders(details.url, requestHeaders, { trusted, realKeys: realKeys() });
        requestHeaders = out.headers;
        if (!trusted && keyProxy.carriesPlaceholder(details.url, requestHeaders)) refusedKeyProxy(details);
      }
    } catch (err) { console.error('[Main] key proxy (headers) failed:', err?.message || err); }
    callback({ requestHeaders });
  });
  const own = (wc) => { try { return isLocalAppUrl(wc?.getURL?.() || ''); } catch { return false; } };
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    const allowed = own(wc) && ['media', 'camera', 'microphone', 'clipboard-sanitized-write', 'notifications', 'clipboard-read'].includes(permission);
    callback(allowed);
  });
  ses.setPermissionCheckHandler((wc, permission) => own(wc) && ['media', 'camera', 'microphone', 'clipboard-sanitized-write', 'notifications', 'clipboard-read'].includes(permission));
  // System sound for meeting notes only: own page, within 20 s of the user's Start click, once per click (meeting-notes.js displayMedia).
  ses.setDisplayMediaRequestHandler((req, callback) => {
    const m = services.meetingNotes;
    if (!m) { console.log('[Permissions] getDisplayMedia blocked.'); callback({}); return; }
    // QA-SEC-10: JARVIS_MEETING_REQUIRE_GESTURE=1 also asks for the user's gesture on the request (default off until hand-tested).
    m.displayMedia(req, callback, { isOwnUrl: isLocalAppUrl, desktopCapturer: require('electron').desktopCapturer, requireGesture: process.env.JARVIS_MEETING_REQUIRE_GESTURE === '1' });
  });
}

module.exports = { setupSession };
