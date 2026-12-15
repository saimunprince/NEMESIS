'use strict';
/**
 * Voice engine token, kept in main (security hardening).
 *
 * The local voice engine (jarvis-voice/server.py) listens on 127.0.0.1:<port> and refuses any
 * request without its per-launch `x-jarvis-voice-token`. The page used to receive that token from
 * `voice-beta:start` and send it itself, so any script in the page could read it.
 *
 * Now `voice-beta:start` hands the page a fixed placeholder instead. The page keeps sending the
 * header as before (both UIs need no change), and main's session `onBeforeSendHeaders` listener
 * puts the real token in on the way out, only when:
 *   - the request goes to http:// or ws:// 127.0.0.1 on the engine's own port, and
 *   - its Origin header is the app page's origin (a sandboxed Visual Hub page sends
 *     "Origin: null" and gets nothing; a request with no Origin gets nothing).
 * For every other engine-port request any token header the page sent is removed, so the
 * placeholder (or anything else) never reaches the engine as a credential.
 *
 * Everything in this file is pure: main passes in the engine's port and token and the app origin.
 */

const TOKEN_HEADER = 'x-jarvis-voice-token';
// Not a secret: what the page sees in `voice-beta:start` → `token`.
const ENGINE_TOKEN_PLACEHOLDER = 'jarvis-engine-token-added-by-main';
const ENGINE_HOST = '127.0.0.1';
// Plan F6: the only engine routes the app page calls (src/renderer/services/engine.ts and the
// WebRTC offer in voiceSession.ts). Everything else (config, approvals, forget, work, usage …) is
// main's alone: a page request there gets no token, so a script injected in the page cannot
// change settings or approve its own actions.
const PAGE_ROUTES = Object.freeze(new Set(['/api/offer', '/beta/interrupt', '/beta/turn', '/beta/tool-result', '/beta/cue', '/beta/interpreter']));

/** True when the page may call this engine URL (its path is one of PAGE_ROUTES). */
function pageRoute(url) {
  try { return PAGE_ROUTES.has(new URL(String(url)).pathname); } catch { return false; }
}

/** Port number of a URL when it is http:// or ws:// on 127.0.0.1, else null. */
function loopbackPort(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'ws:') return null;
  if (u.hostname !== ENGINE_HOST) return null;
  if (u.username || u.password) return null;
  const port = Number(u.port || 80);
  return Number.isInteger(port) && port > 0 ? port : null;
}

/** True when the URL is the running engine (exact 127.0.0.1 and port). */
function isEngineUrl(url, port) {
  const p = Number(port);
  if (!Number.isInteger(p) || p <= 0) return false;
  return loopbackPort(url) === p;
}

/** The Origin request header, whatever its case ('' when missing). */
function originOf(headers) {
  for (const [name, value] of Object.entries(headers || {})) {
    if (name.toLowerCase() === 'origin') return String(Array.isArray(value) ? value[0] : value ?? '').trim();
  }
  return '';
}

/**
 * Header step for one request. Returns `{ headers, applied }`:
 *   - not an engine request → the same headers, applied false;
 *   - engine request from the app page while the engine has a token → the token header set
 *     (any copy the page sent, in any case, replaced), applied true;
 *   - any other engine request (another origin, or a route the page does not use) → token
 *     header removed, applied false.
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {{ port?: number|null, token?: string|null, appOrigin?: string }} engine
 */
function injectEngineToken(url, headers, { port, token, appOrigin } = {}) {
  const input = headers || {};
  if (!isEngineUrl(url, port)) return { headers: input, applied: false };
  const out = {};
  for (const [name, value] of Object.entries(input)) {
    if (name.toLowerCase() !== TOKEN_HEADER) out[name] = value;
  }
  const origin = originOf(input);
  const trusted = Boolean(appOrigin) && origin !== '' && origin !== 'null' && origin === String(appOrigin);
  const secret = typeof token === 'string' ? token : '';
  if (trusted && secret && pageRoute(url)) {
    out[TOKEN_HEADER] = secret;
    return { headers: out, applied: true };
  }
  return { headers: out, applied: false };
}

/** What the page gets in place of the token ('' when the engine has none). */
function pageToken(realToken) {
  return realToken ? ENGINE_TOKEN_PLACEHOLDER : '';
}

/** URL filters for the session listener (Chromium match patterns ignore the port here). */
const ENGINE_URL_FILTERS = Object.freeze([`http://${ENGINE_HOST}/*`, `ws://${ENGINE_HOST}/*`]);

module.exports = {
  TOKEN_HEADER,
  ENGINE_TOKEN_PLACEHOLDER,
  ENGINE_URL_FILTERS,
  loopbackPort,
  isEngineUrl,
  originOf,
  injectEngineToken,
  pageToken,
  pageRoute,
  PAGE_ROUTES,
};
