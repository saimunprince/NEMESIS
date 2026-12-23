'use strict';
// Written from docs/cleanroom/pilot.md (clean-room, 23 Dec 2026).
//
// The `web_search` tool behind the new voice brain. It sits in the main process since that is
// the only place the API keys exist; the renderer only ever sees finished text.
//   - Cloud plan: the gateway's search route, authorised by the session token.
//   - Own keys: Google Search grounding on a Gemini key, and if that gives nothing, Claude's
//     server-side search on the key the brain already uses (Anthropic or OpenRouter).

const { createHash } = require('crypto');

const GEMINI_SEARCH_MODELS = [
  { thinkingConfig: { thinkingLevel: 'minimal' }, model: 'gemini-3.5-flash-lite' },
  { thinkingConfig: { thinkingBudget: 0 }, model: 'gemini-2.5-flash' },
  { thinkingConfig: { thinkingLevel: 'low' }, model: 'gemini-3.8-flash' },
];
const ANTHROPIC_SEARCH_MODEL = 'claude-haiku-5-5';
const MAX_QUERY_CHARS = 500;
const OPENROUTER_SEARCH_MODEL = 'anthropic/claude-haiku-5.5';

const WAIT = { gemini: 15e3, claude: 35e3, cloud: 35e3 };
const OUTPUT_CAP = 3000;
const SKIP_MS = 600e3;
const KEYS_REMEMBERED = 20;
const INVALID_KEY_HINTS = /leaked|API_KEY_SERVICE_BLOCKED|API key expired|API key not valid|API_KEY_INVALID/i;

const GOOGLE_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

// ── text ────────────────────────────────────────────────────────────

const oneLine = (v, max = 220) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function cleanQuery(value) {
  return value == null ? '' : oneLine(value, MAX_QUERY_CHARS);
}

function formatResult({ text, sources } = {}) {
  const answer = String(text ?? '').trim();
  const refs = [];
  for (const s of Array.isArray(sources) ? sources : []) {
    if (refs.length === 5) break;
    if (s?.uri) refs.push(`• ${s.title || s.uri}: ${s.uri}`);
  }
  const full = refs.length ? [answer, '', 'Sources:', ...refs].join('\n') : answer;
  return full.length <= OUTPUT_CAP ? full : `${full.slice(0, OUTPUT_CAP)}\n[...truncated]`;
}

const BRAIN_NOTES = {
  cloud_no_plan: () => 'Searching was skipped: this Jarvis Cloud account has no active plan. Let the user know in one short line that web search comes with an active plan (jarvis.local), then go on without it.',
  cloud_limit: () => 'Searching was skipped: the Jarvis Cloud usage limit has been used up for the moment. Say so in a few words and go on without a search.',
  cloud_signin: () => 'Searching failed: the Jarvis Cloud session has expired. Ask the user to sign in once more, in Settings.',
  search_no_key: () => 'Searching is not set up: it needs an API key. Ask the user, in one short line, to put a Gemini key (or a Claude key) into New voice Settings, then go on without a search.',
  search_unavailable: (r) => `Searching does not work with the user's own keys right now. Details: ${oneLine(r.reason, 400)}. `
    + 'In a few words, explain that Google only allows search on Gemini keys that have billing switched on (aistudio.google.com). '
    + 'Answer from what you already know where you can, and do not search again until the user asks.',
};
const NETWORK_NOTE = 'The search request never got through (a network problem). Retry once with a shorter query; if it fails again, tell the user in a few words.';

function failureText(result = {}) {
  const make = BRAIN_NOTES[result?.code];
  return make ? make(result) : NETWORK_NOTE;
}

const cite = (title, uri) => ({ title: oneLine(title || uri, 80), uri: String(uri) });

// ── transport ───────────────────────────────────────────────────────

/** POST a JSON body. Always resolves: { status, body, problem } where status 0 means no reply. */
async function send(fetcher, url, extraHeaders, payload, waitMs) {
  const abort = new AbortController();
  let expired = false;
  const timer = setTimeout(() => { expired = true; abort.abort(); }, waitMs);
  try {
    const res = await fetcher(url, {
      method: 'POST',
      headers: { ...extraHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: abort.signal,
    });
    const raw = await res.text().catch(() => '');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    return { status: res.status, body, problem: '' };
  } catch (err) {
    const slow = expired || err?.name === 'AbortError' || err?.name === 'TimeoutError';
    return { status: 0, body: null, problem: slow ? 'timed out' : String(err?.message ?? err) };
  } finally {
    clearTimeout(timer);
  }
}

const apiMessage = (body) => (typeof body?.error?.message === 'string' ? body.error.message : '');
const fetcherOf = (f) => (typeof f === 'function' ? f : globalThis.fetch);
const refusal = (code, permanent, extra) => ({ ok: false, code, permanent, ...extra });

// ── Jarvis Cloud ────────────────────────────────────────────────────

async function searchCloud({ url, token, query, fetchImpl } = {}) {
  const reply = await send(fetcherOf(fetchImpl), `${url}/v1/search`, { authorization: `Bearer ${token}` }, { query }, WAIT.cloud);
  if (reply.status === 200) {
    const data = reply.body ?? {};
    const list = Array.isArray(data.sources) ? data.sources : [];
    return {
      ok: true,
      via: 'cloud',
      text: (typeof data.text === 'string' && data.text.trim()) || 'No results found.',
      sources: list.filter((s) => s?.uri).map((s) => cite(s.title, s.uri)),
    };
  }
  const why = apiMessage(reply.body);
  if (reply.status === 402 || why === 'insufficient_balance' || why === 'plan_required') return refusal('cloud_no_plan', true);
  if (reply.status === 429) return refusal('cloud_limit', true);
  if (reply.status === 401 || reply.status === 403) return refusal('cloud_signin', true);
  return refusal('cloud_unavailable', false, { detail: reply.status ? `HTTP ${reply.status}` : reply.problem });
}

// ── Gemini ──────────────────────────────────────────────────────────

// One record per key fingerprint (never the key): { lastGood, until, why, invalid }.
const perKey = new Map();
const keyTag = (key) => createHash('sha256').update(String(key)).digest('hex').slice(0, 16);

function noteKey(tag, rec) {
  perKey.delete(tag);
  perKey.set(tag, rec);
  if (perKey.size > KEYS_REMEMBERED) perKey.delete(perKey.keys().next().value);
}

function geminiAnswer(body) {
  const first = Array.isArray(body?.candidates) ? body.candidates[0] : undefined;
  const pieces = Array.isArray(first?.content?.parts) ? first.content.parts : [];
  let text = '';
  for (const piece of pieces) {
    if (piece && piece.thought !== true && typeof piece.text === 'string') text += piece.text;
  }
  const chunks = first?.groundingMetadata?.groundingChunks;
  const sources = (Array.isArray(chunks) ? chunks : [])
    .filter((c) => c?.web?.uri)
    .map((c) => cite(c.web.title, c.web.uri));
  return { text: text.trim(), sources };
}

function keyLooksInvalid(body) {
  const e = body?.error ?? {};
  let extra = '';
  if (e.details !== undefined) {
    try { extra = JSON.stringify(e.details); } catch { extra = ''; }
  }
  return INVALID_KEY_HINTS.test([e.status, e.message, extra].filter(Boolean).join(' '));
}

async function searchGemini({ key, query, fetchImpl, now = Date.now } = {}) {
  const fetcher = fetcherOf(fetchImpl);
  const tag = keyTag(key);
  const rec = perKey.get(tag);
  if (rec && rec.until > now()) return { ok: false, skipped: true, badKey: Boolean(rec.invalid), reason: rec.why || '' };

  const lastGood = rec?.lastGood || null;
  const ordered = [...GEMINI_SEARCH_MODELS].sort((a, b) => (b.model === lastGood) - (a.model === lastGood));
  const misses = [];
  let invalid = false;

  for (const entry of ordered) {
    const payload = {
      generationConfig: { thinkingConfig: entry.thinkingConfig },
      tools: [{ googleSearch: {} }],
      contents: [{ role: 'user', parts: [{ text: query }] }],
    };
    const reply = await send(fetcher, `${GOOGLE_BASE}${entry.model}:generateContent`, { 'x-goog-api-key': key }, payload, WAIT.gemini);
    if (!reply.status) return { ok: false, network: true, reason: `Google did not answer (${reply.problem})` };
    if (reply.status !== 200) {
      misses.push(`${entry.model}: ${reply.status} ${oneLine(apiMessage(reply.body))}`.trim());
      if (keyLooksInvalid(reply.body)) { invalid = true; break; }
      continue;
    }
    const found = geminiAnswer(reply.body);
    if (!found.text) { misses.push(`${entry.model}: empty answer`); continue; }
    noteKey(tag, { lastGood: entry.model, until: 0, why: '', invalid: false });
    return { ok: true, text: found.text, sources: found.sources, via: entry.model };
  }

  const reason = misses.join(' | ');
  noteKey(tag, { lastGood, until: now() + SKIP_MS, why: reason, invalid });
  return { ok: false, badKey: invalid, reason };
}

// ── Claude ──────────────────────────────────────────────────────────

const LONG_DATE = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' };

function lookupBrief(day) {
  return `Today's date is ${day.toLocaleDateString('en-US', LONG_DATE)}. `
    + 'You are the research step of a spoken assistant. Use web search to look the question up, '
    + 'then give the essentials in two to four short sentences, keeping concrete names, figures, dates and places. '
    + 'Stick to what the results say; if they hold nothing relevant, state that plainly.';
}

function dayFrom(now) {
  const v = typeof now === 'function' ? now() : new Date();
  return v instanceof Date ? v : new Date(v);
}

function httpTrouble(label, reply) {
  const status = reply.status ? String(reply.status) : '';
  return { ok: false, network: !reply.status, reason: `${label}: ${status} ${oneLine(apiMessage(reply.body) || reply.problem)}`.trim() };
}

async function searchAnthropic({ key, query, fetchImpl, now } = {}) {
  const reply = await send(fetcherOf(fetchImpl), ANTHROPIC_URL, { 'anthropic-version': '2023-06-01', 'x-api-key': key }, {
    messages: [{ role: 'user', content: query }],
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
    system: lookupBrief(dayFrom(now)),
    output_config: { effort: 'low' },
    max_tokens: 2048,
    model: ANTHROPIC_SEARCH_MODEL,
  }, WAIT.claude);
  if (reply.status !== 200) return httpTrouble('Claude', reply);

  let text = '';
  const sources = [];
  const urls = new Set();
  const codes = [];
  for (const block of Array.isArray(reply.body?.content) ? reply.body.content : []) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      text += block.text;
      continue;
    }
    if (block?.type !== 'web_search_tool_result') continue;
    const inner = block.content;
    if (Array.isArray(inner)) {
      for (const hit of inner) {
        if (hit?.url && !urls.has(hit.url)) { urls.add(hit.url); sources.push(cite(hit.title, hit.url)); }
      }
    } else if (inner && typeof inner === 'object' && inner.error_code) {
      codes.push(inner.error_code);
    }
  }
  text = text.trim();
  const searches = reply.body?.usage?.server_tool_use?.web_search_requests;
  const didSearch = (typeof searches === 'number' && searches > 0) || sources.length > 0;
  if (!text || !didSearch) return { ok: false, reason: `Claude web search: ${codes.join(', ') || 'no search result'}` };
  return { ok: true, text, sources, via: ANTHROPIC_SEARCH_MODEL };
}

async function searchOpenRouter({ key, query, fetchImpl, now } = {}) {
  const reply = await send(fetcherOf(fetchImpl), OPENROUTER_URL, {
    'X-Title': 'Jarvis',
    'HTTP-Referer': 'https://jarvis.local',
    authorization: `Bearer ${key}`,
  }, {
    messages: [{ role: 'system', content: lookupBrief(dayFrom(now)) }, { role: 'user', content: query }],
    plugins: [{ id: 'web', max_results: 5 }],
    max_tokens: 2048,
    model: OPENROUTER_SEARCH_MODEL,
  }, WAIT.claude);
  if (reply.status !== 200) return httpTrouble('OpenRouter', reply);

  const msg = Array.isArray(reply.body?.choices) ? reply.body.choices[0]?.message ?? {} : {};
  const text = typeof msg.content === 'string' ? msg.content.trim() : '';
  const sources = [];
  const urls = new Set();
  for (const a of Array.isArray(msg.annotations) ? msg.annotations : []) {
    const c = a?.type === 'url_citation' ? a.url_citation : null;
    if (c?.url && !urls.has(c.url)) { urls.add(c.url); sources.push(cite(c.title, c.url)); }
  }
  if (!text) return { ok: false, reason: 'OpenRouter web search: empty answer' };
  return { ok: true, text, sources, via: OPENROUTER_SEARCH_MODEL };
}

// ── own keys ────────────────────────────────────────────────────────

async function searchWithOwnKeys({ keys = {}, query, fetchImpl, log } = {}) {
  const say = (line) => { try { if (typeof log === 'function') log(line); } catch { /* ignore */ } };
  const { gemini, anthropic, openrouter } = keys || {};
  const trail = [];
  let offline = false;

  if (gemini) {
    const g = await searchGemini({ key: gemini, query, fetchImpl });
    if (g.ok) return g;
    offline = Boolean(g.network);
    trail.push(`Gemini key — ${g.reason}`);
    say(`Gemini search failed${g.skipped ? ' (remembered)' : ''}: ${g.reason}`);
  }

  let claude = null;
  if (anthropic) claude = () => searchAnthropic({ key: anthropic, query, fetchImpl });
  else if (openrouter) claude = () => searchOpenRouter({ key: openrouter, query, fetchImpl });

  if (claude && !offline) {
    const c = await claude();
    if (c.ok) return c;
    offline = Boolean(c.network);
    trail.push(c.reason);
    say(`Claude search failed too: ${c.reason}`);
  }

  if (offline) return refusal('search_network', false, { reason: trail.join(' | ') });
  if (!gemini && !claude) return refusal('search_no_key', true, { reason: 'no Gemini or Claude key' });
  return refusal('search_unavailable', true, { reason: trail.join(' | ') });
}

module.exports = {
  ANTHROPIC_SEARCH_MODEL,
  GEMINI_SEARCH_MODELS,
  MAX_QUERY_CHARS,
  OPENROUTER_SEARCH_MODEL,
  cleanQuery,
  failureText,
  formatResult,
  searchAnthropic,
  searchCloud,
  searchGemini,
  searchOpenRouter,
  searchWithOwnKeys,
};
