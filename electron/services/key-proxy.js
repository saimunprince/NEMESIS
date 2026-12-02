'use strict';
/**
 * Provider key proxy (security review E-10).
 *
 * The prebuilt renderer asks main for the Gemini and OpenRouter keys and then calls the
 * providers itself (Gemini Live over a WebSocket, REST through the Gemini SDK, OpenRouter
 * chat). It used to receive the real keys, so any script running in the page could read them.
 *
 * Now main hands the page a fixed placeholder per key slot. The placeholder has the shape the
 * page expects ("AIza…" for Gemini, "sk-or-…" for OpenRouter) so its format checks pass. When the
 * page's request leaves the app, main's session webRequest listeners swap the placeholder for the
 * real key, only for the provider's own host and only for requests made by the app's own page.
 *
 * Everything in this file is pure: main passes in the real keys and whether the request is ours.
 */

// Gemini keys are "AIza" + 35 characters. The placeholders keep that length and alphabet.
const PLACEHOLDERS = Object.freeze({
  gemini: 'AIzaJarvisKeyProxyPrimarySlot0000000000',
  geminiBackup: 'AIzaJarvisKeyProxyBackupSlot00000000000',
  openrouter: 'sk-or-v1-0000000000000000000000000000000000000000jarvis00keyproxy00',
});

const GEMINI_HOST = 'generativelanguage.googleapis.com';
const OPENROUTER_HOST = 'openrouter.ai';

/** Which provider a URL belongs to: 'gemini', 'openrouter' or null. Exact hosts only. */
function providerFor(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (host === GEMINI_HOST && (u.protocol === 'https:' || u.protocol === 'wss:')) return 'gemini';
  if (host === OPENROUTER_HOST && u.protocol === 'https:') return 'openrouter';
  return null;
}

/** What the page gets for a slot: the placeholder when a real key is saved, '' when none is. */
function placeholderFor(slot, realKey) {
  if (!Object.prototype.hasOwnProperty.call(PLACEHOLDERS, slot)) throw new Error(`unknown key slot: ${slot}`);
  return String(realKey || '').trim() ? PLACEHOLDERS[slot] : '';
}

/** True when a value is one of our placeholders (e.g. the page saving back what it was shown). */
function isPlaceholder(value) {
  const v = String(value ?? '').trim();
  return Object.values(PLACEHOLDERS).includes(v);
}

/**
 * Gemini Live socket URL as the patched bundle builds it for a placeholder key: no `key`, and
 * `prettyPrint=false` (primary slot) or `prettyPrint=true` (backup slot). prettyPrint is one of
 * Google's standard system parameters, so the endpoint accepts it (an unknown parameter is
 * refused with "Cannot bind query parameter"); it only formats JSON, which the socket ignores.
 * Returns the slot, or null when the URL is not that shape.
 */
function liveSlotFromUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== 'wss:' || u.hostname.toLowerCase() !== GEMINI_HOST) return null;
  if (!/\/ws\/google\.ai\.generativelanguage\.[\w]+\.GenerativeService\.BidiGenerateContent$/.test(u.pathname)) return null;
  if (u.searchParams.has('key') || u.searchParams.has('access_token')) return null;
  const params = [...u.searchParams.keys()];
  if (params.length !== 1 || params[0] !== 'prettyPrint') return null;
  const v = u.searchParams.get('prettyPrint');
  return v === 'false' ? 'gemini' : v === 'true' ? 'geminiBackup' : null;
}

/** The slots a provider's placeholders may stand for. */
const SLOTS = Object.freeze({ gemini: ['gemini', 'geminiBackup'], openrouter: ['openrouter'] });

/** Real key for a placeholder seen on a request to `provider`, or '' when it does not apply. */
function realFor(provider, value, realKeys) {
  for (const slot of SLOTS[provider] || []) {
    if (value === PLACEHOLDERS[slot]) return String(realKeys?.[slot] || '').trim();
  }
  return '';
}

// No URL step on purpose: swapping a `?key=` placeholder with an onBeforeRequest redirect would
// hand the real key back to the page (fetch's Response.url is the redirected URL), and Electron
// ignores a redirect of a WebSocket upgrade anyway. The bundle sends REST keys in headers only.

/**
 * Header step (onBeforeSendHeaders). Swaps a placeholder in `x-goog-api-key` (Gemini SDK REST,
 * the Settings key check) and in `Authorization: Bearer` (OpenRouter, and Gemini's
 * OpenAI-compatible endpoint). Returns { headers, changed }; `headers` is a new object.
 */
function rewriteHeaders(url, requestHeaders, { trusted, realKeys } = {}) {
  const headers = { ...(requestHeaders || {}) };
  const provider = trusted ? providerFor(url) : null;
  if (!provider) return { headers, changed: false };
  let changed = false;
  for (const name of Object.keys(headers)) {
    const lower = name.toLowerCase();
    const value = String(headers[name] ?? '');
    if (lower === 'x-goog-api-key' && provider === 'gemini') {
      const real = realFor(provider, value.trim(), realKeys);
      if (real) { headers[name] = real; changed = true; }
    } else if (lower === 'authorization') {
      const m = /^Bearer\s+(\S+)\s*$/i.exec(value);
      const real = m ? realFor(provider, m[1], realKeys) : '';
      if (real) { headers[name] = `Bearer ${real}`; changed = true; }
    }
  }
  // Gemini Live (WebSocket): Electron ignores a redirect of the upgrade request, and Google reads a
  // `?key=` in the URL before any header, so the bundle (tools/patch-bundle.js, "key proxy")
  // leaves the key out of the URL when it holds a placeholder and names the slot instead.
  const slot = provider === 'gemini' ? liveSlotFromUrl(url) : null;
  if (slot) {
    const real = String(realKeys?.[slot] || '').trim();
    if (real) {
      for (const name of Object.keys(headers)) if (name.toLowerCase() === 'x-goog-api-key') delete headers[name];
      headers['x-goog-api-key'] = real;
      changed = true;
    }
  }
  return { headers, changed };
}

/**
 * Whether a request carries one of our placeholders anywhere we would swap it. Lets main
 * notice a placeholder that is about to go out unswapped (an untrusted sender).
 */
function carriesPlaceholder(url, requestHeaders) {
  const provider = providerFor(url);
  if (!provider) return false;
  if (provider === 'gemini') {
    if (liveSlotFromUrl(url)) return true;
    try { if (isPlaceholder(new URL(String(url)).searchParams.get('key'))) return true; } catch { /* ignore */ }
  }
  for (const [name, raw] of Object.entries(requestHeaders || {})) {
    const lower = name.toLowerCase();
    const value = String(raw ?? '').trim();
    if (lower === 'x-goog-api-key' && isPlaceholder(value)) return true;
    if (lower === 'authorization' && isPlaceholder(value.replace(/^Bearer\s+/i, ''))) return true;
  }
  return false;
}

/** Origin of a header map, case-insensitive ('' when absent). */
function originHeader(requestHeaders) {
  for (const [name, value] of Object.entries(requestHeaders || {})) {
    if (name.toLowerCase() === 'origin') return String(value ?? '');
  }
  return '';
}

module.exports = {
  PLACEHOLDERS,
  GEMINI_HOST,
  OPENROUTER_HOST,
  providerFor,
  liveSlotFromUrl,
  placeholderFor,
  isPlaceholder,
  rewriteHeaders,
  carriesPlaceholder,
  originHeader,
};
