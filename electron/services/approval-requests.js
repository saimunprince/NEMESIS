'use strict';

// "Ask before irreversible actions" (W9) — the app's side of the engine's question.
//
// The engine prints {"event":"approve","id","summary","timeout"} on stdout. The main process keeps
// the ids it was given, shows a banner (preload.js), and forwards only answers for those ids to
// the engine's token-protected POST /beta/approve. An id is good once and only until its timeout.

const ID = /^[0-9a-f]{32}$/;
const MAX_SUMMARY_CHARS = 400;
// The app's own questions (askUser: an email to send, an event to add) show the whole thing below.
const MAX_DETAIL_CHARS = 4000;
const DEFAULT_TIMEOUT_SECS = 90;
const MAX_TIMEOUT_SECS = 300;

/** The engine's event, checked. null = not a usable question. */
function parseAsk(message) {
  if (!message || typeof message !== 'object') return null;
  const id = typeof message.id === 'string' ? message.id : '';
  if (!ID.test(id)) return null;
  const summary = String(message.summary || '').replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_CHARS);
  if (!summary) return null;
  const secs = Number(message.timeout);
  const timeoutSecs = Number.isFinite(secs) && secs > 0 ? Math.min(Math.floor(secs), MAX_TIMEOUT_SECS) : DEFAULT_TIMEOUT_SECS;
  const rawDetail = typeof message.detail === 'string' ? message.detail.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
  const detail = rawDetail.length > MAX_DETAIL_CHARS ? `${rawDetail.slice(0, MAX_DETAIL_CHARS)}…` : rawDetail;
  return detail ? { id, summary, timeoutSecs, detail } : { id, summary, timeoutSecs };
}

/** Open questions. `now` is injectable for tests. */
function createApprovalRequests({ now = () => Date.now() } = {}) {
  const open = new Map(); // id -> expiresAt (ms)

  const sweep = () => {
    const t = now();
    for (const [id, expiresAt] of open) if (expiresAt <= t) open.delete(id);
  };

  return {
    /** Remember an engine question. Returns what the banner needs, or null. */
    add(message) {
      const ask = parseAsk(message);
      if (!ask) return null;
      sweep();
      open.set(ask.id, now() + ask.timeoutSecs * 1000);
      return ask;
    },
    /** True once per known, unexpired id (then forgotten). */
    take(id) {
      sweep();
      if (typeof id !== 'string' || !open.has(id)) return false;
      open.delete(id);
      return true;
    },
    clear() { open.clear(); },
    size() { sweep(); return open.size; },
  };
}

/** The renderer's answer: only an explicit `true` approves. */
function answerBody(args) {
  return { id: String(args?.id || ''), approved: args?.approved === true };
}

module.exports = { parseAsk, createApprovalRequests, answerBody, DEFAULT_TIMEOUT_SECS };
