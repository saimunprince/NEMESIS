'use strict';
/**
 * The remote wire: MCP "Streamable HTTP". Each JSON-RPC message is one POST to the server's URL;
 * the answer is either a JSON body or a short server-sent-event stream that carries it. The server
 * may hand out a session id (Mcp-Session-Id) at `initialize`; it goes back on every later request.
 *
 * Rules: no redirects are followed (a token must never be carried to another address), every
 * request has a deadline, and an answer larger than MAX_BODY_BYTES is cut off as an error. The
 * token header is set here and nowhere else; it is never logged and never part of an error text.
 */
const { request, notification, parseResult, isResponse } = require('./protocol');

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

function httpError(message, code, status) {
  return Object.assign(new Error(message), { code, ...(status ? { status } : null) });
}

/** Read a fetch body as text, refusing more than `max` bytes. */
async function readCapped(res, max = MAX_BODY_BYTES) {
  const body = res.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = typeof res.text === 'function' ? await res.text() : '';
    if (Buffer.byteLength(text) > max) throw httpError('The server sent an answer that is too large.', 'too_large');
    return text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      try { await reader.cancel(); } catch { /* gone */ }
      throw httpError('The server sent an answer that is too large.', 'too_large');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** The JSON-RPC messages in a server-sent-event body (each event's `data:` lines joined). */
function sseMessages(text) {
  const out = [];
  for (const block of String(text || '').split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (!data.trim()) continue;
    try { out.push(JSON.parse(data)); } catch { /* not JSON: skip */ }
  }
  return out;
}

class HttpTransport {
  /**
   * @param {object} o
   * @param {string} o.url
   * @param {Record<string,string>} [o.headers]  e.g. { Authorization: 'Bearer …' } (from the key store)
   * @param {number} [o.timeoutMs]
   * @param {typeof fetch} [o.fetchImpl]
   */
  constructor({ url, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl } = {}) {
    this._url = String(url || '');
    this._headers = { ...headers };
    this._timeoutMs = timeoutMs;
    this._fetch = fetchImpl || ((...a) => fetch(...a));
    this._session = '';
    this._protocol = '';
    this._id = 0;
    this._closed = false;
  }

  setProtocolVersion(v) { this._protocol = String(v || ''); }

  _requestHeaders() {
    const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...this._headers };
    if (this._session) h['Mcp-Session-Id'] = this._session;
    if (this._protocol) h['MCP-Protocol-Version'] = this._protocol;
    return h;
  }

  async _post(body, timeoutMs) {
    if (this._closed) throw httpError('The connection is closed.', 'closed');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || this._timeoutMs);
    try {
      let res;
      try {
        res = await this._fetch(this._url, { method: 'POST', headers: this._requestHeaders(), body: JSON.stringify(body), redirect: 'manual', signal: controller.signal });
      } catch (err) {
        if (controller.signal.aborted) throw httpError(`The server did not answer in ${Math.round((timeoutMs || this._timeoutMs) / 1000)} s.`, 'timeout');
        throw httpError(`The server could not be reached (${String(err?.cause?.code || err?.code || 'network error').slice(0, 40)}).`, 'network');
      }
      const sid = res.headers?.get?.('mcp-session-id');
      if (sid && /^[\x21-\x7e]{1,256}$/.test(sid)) this._session = sid;
      if (res.status >= 300 && res.status < 400) throw httpError('The server tried to send Jarvis to another address. Redirects are not followed; use the final address.', 'redirect', res.status);
      if (res.status === 401 || res.status === 403) throw httpError('The server refused the token (not signed in or not allowed).', 'auth', res.status);
      if (res.status === 404 && this._session) throw httpError('The server ended the session.', 'session_ended', res.status);
      if (res.status >= 400) throw httpError(`The server answered with an error (HTTP ${res.status}).`, 'http_error', res.status);
      const type = String(res.headers?.get?.('content-type') || '').toLowerCase();
      const text = res.status === 202 || res.status === 204 ? '' : await readCapped(res);
      return { type, text, status: res.status };
    } finally {
      clearTimeout(timer);
    }
  }

  async rpc(method, params, { timeoutMs } = {}) {
    this._id += 1;
    const id = this._id;
    const { type, text } = await this._post(request(id, method, params), timeoutMs);
    let messages;
    if (type.includes('text/event-stream')) messages = sseMessages(text);
    else {
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw httpError('The server answered with something that is not MCP.', 'bad_answer'); }
      messages = Array.isArray(parsed) ? parsed : [parsed];
    }
    const mine = messages.find((m) => isResponse(m) && m.id === id);
    if (!mine) throw httpError('The server did not answer this request.', 'bad_answer');
    return parseResult(mine);
  }

  async notify(method, params) {
    await this._post(notification(method, params));
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    if (!this._session) return;
    // Best effort: tell the server the session is over. Never waits, never throws.
    try {
      const p = this._fetch(this._url, { method: 'DELETE', headers: { ...this._headers, 'Mcp-Session-Id': this._session }, redirect: 'manual', signal: AbortSignal.timeout?.(5000) });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* nothing */ }
  }
}

module.exports = { HttpTransport, sseMessages, readCapped, MAX_BODY_BYTES };
