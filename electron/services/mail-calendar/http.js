'use strict';
/**
 * The only way the mail and calendar service talks to the network.
 *
 * - https only, and only to the fixed hosts of Google's and Microsoft's sign-in and APIs
 *   (ALLOWED_HOSTS). A URL built from anything else is refused before a request is made.
 * - No redirects are followed (an API answer that redirects is an error).
 * - A total time-out and a cap on the answer's size (counted while it is read).
 * - Never throws: the answer is { ok, status, data, text } or { ok:false, code, message }.
 *
 * `fetchImpl` is injected so the tests can stand in for Google and Microsoft without any network.
 */

const ALLOWED_HOSTS = new Set([
  'accounts.google.com',
  'oauth2.googleapis.com',
  'gmail.googleapis.com',
  'www.googleapis.com',
  'login.microsoftonline.com',
  'graph.microsoft.com',
]);

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

function allowedUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (!ALLOWED_HOSTS.has(u.hostname.toLowerCase())) return null;
  return u;
}

async function readCapped(res, maxBytes) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw Object.assign(new Error('too_large'), { code: 'too_large' });
  const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw Object.assign(new Error('too_large'), { code: 'too_large' });
    return text;
  }
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try { await reader.cancel(); } catch { /* gone */ }
      throw Object.assign(new Error('too_large'), { code: 'too_large' });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * One request. `form` → application/x-www-form-urlencoded body; `json` → JSON body.
 * @returns {Promise<{ok:boolean,status?:number,data?:any,text?:string,code?:string,message?:string}>}
 */
async function apiRequest({ fetchImpl, url, method = 'GET', headers = {}, form, json, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES }) {
  const target = allowedUrl(url);
  if (!target) return { ok: false, code: 'host_refused', message: 'That address is not one this feature may call.' };
  if (typeof fetchImpl !== 'function') return { ok: false, code: 'no_network', message: 'No network is available here.' };
  const sendHeaders = { Accept: 'application/json', ...headers };
  let body;
  if (form) {
    body = new URLSearchParams(form).toString();
    sendHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
  } else if (json !== undefined) {
    body = JSON.stringify(json);
    sendHeaders['Content-Type'] = 'application/json';
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(target.href, { method, headers: sendHeaders, body, redirect: 'manual', signal: controller.signal });
    const status = Number(res.status) || 0;
    if (status >= 300 && status < 400) return { ok: false, status, code: 'redirect', message: 'The server answered with a redirect, which is not followed.' };
    const text = await readCapped(res, maxBytes);
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    return { ok: status >= 200 && status < 300, status, data, text };
  } catch (err) {
    if (err?.code === 'too_large') return { ok: false, code: 'too_large', message: 'The answer was too large.' };
    if (err?.name === 'AbortError') return { ok: false, code: 'timeout', message: 'The server did not answer in time.' };
    return { ok: false, code: 'network', message: 'Could not reach the server. Check the internet connection.' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { apiRequest, allowedUrl, ALLOWED_HOSTS };
