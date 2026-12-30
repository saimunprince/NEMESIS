'use strict';
// Written from docs/cleanroom/extras.md (clean-room, 24 Dec 2026).
//
// The model call behind the memory digest and its look-back review, made from the main process with
// a key the user saved. What leaves this PC, and to whom:
//   - the digest's system text and the user text it built go to ONE provider per attempt, in this
//     order: Gemini (main key), Gemini (spare key, if different), OpenRouter, Claude;
//   - each provider sees only its own key, sent in a request header (never in the address);
//   - with no key saved, nothing is sent at all;
//   - when the user's brain is a model on their own PC or network (`localBrain`), nothing is sent
//     either: they chose to keep their conversations there, and a key saved for speech or pictures
//     is not a yes to sending them to the cloud. A brain setting that cannot be read counts as local.
// The cheap models are the ones web search uses (web-search.js). Whether a call may happen at all
// (memory paused, daily limits) is decided by memory/service.js; this module never calls on its own.
// Nothing here logs a key or any text; the usage listener gets numbers and a model id only.

const { GEMINI_SEARCH_MODELS, OPENROUTER_SEARCH_MODEL, ANTHROPIC_SEARCH_MODEL } = require('../web-search');
const { DIGEST } = require('./config');

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_OUT = 2000;

// Pseudo-statuses for failures that never produced an HTTP reply.
const ST_NETWORK = 0;
const ST_TIMEOUT = -1;
const ST_ABORTED = -2;

function fail(code) {
  const err = new Error(`memory model call failed (${code})`);
  err.code = code;
  return err;
}

function errorText(data) {
  if (!data || data.error === undefined) return '';
  try {
    return String(JSON.stringify(data.error)).toLowerCase();
  } catch {
    return '';
  }
}

/** HTTP status (or pseudo-status) and reply body to one of the codes the digest service acts on. */
function classify(status, data) {
  if (status === ST_ABORTED) return 'aborted';
  if (status === ST_TIMEOUT) return 'timeout';
  if (status === ST_NETWORK) return 'network';
  const said = errorText(data);
  if (status === 429 || status === 402 || said.includes('resource_exhausted') || said.includes('quota')) return 'blocked';
  if (status === 401 || status === 403 || said.includes('api key not valid') || said.includes('api_key_invalid')) return 'auth';
  if (status === 404) return 'model';
  return 'error';
}

/** Money for one answer: the provider's own figure when it gave one, else the digest's price table. */
function costOf(provider, usage) {
  if (!usage) return undefined;
  if (Number.isFinite(usage.costUsd)) return usage.costUsd;
  const table = DIGEST.pricesPerMTok;
  const price = table[provider] || table.default;
  const { input, output } = usage;
  if (!Number.isFinite(input) || !Number.isFinite(output)) return undefined;
  return (input * price.input + output * price.output) / 1e6;
}

const num = (v) => (Number.isFinite(v) ? v : 0);

function readKey(getter) {
  if (typeof getter !== 'function') return '';
  try {
    const value = getter();
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

function geminiAnswer(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts)
    ? parts.filter((p) => p && !p.thought && typeof p.text === 'string').map((p) => p.text).join('').trim()
    : '';
  const meta = data?.usageMetadata;
  const usage = meta
    ? { input: num(meta.promptTokenCount), output: num(meta.candidatesTokenCount) + num(meta.thoughtsTokenCount), cacheRead: 0 }
    : null;
  return { text, usage };
}

function openRouterAnswer(data) {
  const content = data?.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content.trim() : '';
  const u = data?.usage;
  let usage = null;
  if (u) {
    usage = { input: num(u.prompt_tokens), output: num(u.completion_tokens), cacheRead: 0 };
    if (typeof u.cost === 'number' && Number.isFinite(u.cost)) usage.reported = u.cost;
  }
  return { text, usage };
}

function anthropicAnswer(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('').trim();
  const u = data?.usage;
  const usage = u
    ? {
      input: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
      output: num(u.output_tokens),
      cacheRead: num(u.cache_read_input_tokens),
    }
    : null;
  return { text, usage };
}

function createDirectLlm({ keys = {}, fetchImpl = fetch, timeoutMs = 60000, onUsage = null, localBrain = null } = {}) {
  /** The brain is a local model (or cannot be told): no conversation text goes to a cloud model. */
  function staysLocal() {
    if (typeof localBrain !== 'function') return false;
    try { return localBrain() !== false; } catch { return true; }
  }

  /** One POST. Resolves { status, data }; never rejects. */
  async function post(url, headers, body, signal) {
    const timer = new AbortController();
    let timedOut = false;
    const clock = setTimeout(() => { timedOut = true; timer.abort(); }, timeoutMs);
    const relay = () => timer.abort();
    if (signal) signal.addEventListener('abort', relay, { once: true });
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: timer.signal,
      });
      const raw = await res.text();
      let data = null;
      try { data = JSON.parse(raw); } catch { data = null; }
      return { status: res.status, data };
    } catch {
      if (signal && signal.aborted) return { status: ST_ABORTED, data: null };
      if (timedOut) return { status: ST_TIMEOUT, data: null };
      return { status: ST_NETWORK, data: null };
    } finally {
      clearTimeout(clock);
      if (signal) signal.removeEventListener('abort', relay);
    }
  }

  function report(provider, model, usage, startedAt) {
    if (typeof onUsage !== 'function') return;
    const entry = { provider, model };
    if (usage) {
      entry.inputTokens = usage.input - usage.cacheRead;
      entry.outputTokens = usage.output;
      if (usage.cacheRead > 0) entry.cacheReadTokens = usage.cacheRead;
      if (usage.reported !== undefined) entry.costUsd = usage.reported;
    }
    entry.durationMs = Date.now() - startedAt;
    try { onUsage(entry); } catch { /* the usage log must never break the digest */ }
  }

  function finish(provider, model, answer, startedAt) {
    const out = { text: answer.text };
    if (answer.usage) {
      const tally = { input: answer.usage.input, output: answer.usage.output };
      if (answer.usage.reported !== undefined) tally.costUsd = answer.usage.reported;
      const cost = costOf(provider, tally);
      if (Number.isFinite(cost)) out.costUsd = cost;
      out.usage = { provider, input: answer.usage.input, output: answer.usage.output };
    }
    report(provider, model, answer.usage, startedAt);
    return out;
  }

  const outcome = (code) => ({ code });

  async function viaGemini(key, req) {
    for (const { model, thinkingConfig } of GEMINI_SEARCH_MODELS) {
      if (req.signal?.aborted) return outcome('aborted');
      const startedAt = Date.now();
      const { status, data } = await post(`${GEMINI_BASE}${model}:generateContent`, { 'x-goog-api-key': key }, {
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts: [{ text: req.user }] }],
        generationConfig: { maxOutputTokens: req.maxOut, thinkingConfig },
      }, req.signal);
      if (status === 200) {
        const answer = geminiAnswer(data);
        if (!answer.text) return outcome('empty');
        return { result: finish('gemini', model, answer, startedAt) };
      }
      const code = classify(status, data);
      if (code !== 'model' && code !== 'error') return outcome(code);
    }
    return outcome('error'); // every model said "no such model" or failed: reported as a plain error
  }

  async function viaOpenRouter(key, req) {
    const startedAt = Date.now();
    const { status, data } = await post(OPENROUTER_URL, { authorization: `Bearer ${key}`, 'X-Title': 'Jarvis' }, {
      model: OPENROUTER_SEARCH_MODEL,
      max_tokens: req.maxOut,
      usage: { include: true },
      messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
    }, req.signal);
    if (status !== 200) {
      const code = classify(status, data);
      return outcome(code === 'model' ? 'error' : code);
    }
    const answer = openRouterAnswer(data);
    if (!answer.text) return outcome('empty');
    return { result: finish('openrouter', OPENROUTER_SEARCH_MODEL, answer, startedAt) };
  }

  async function viaAnthropic(key, req) {
    const startedAt = Date.now();
    const { status, data } = await post(ANTHROPIC_URL, { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION }, {
      model: ANTHROPIC_SEARCH_MODEL,
      max_tokens: req.maxOut,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
    }, req.signal);
    if (status !== 200) {
      if (status === 400 && errorText(data).includes('credit balance')) return outcome('blocked');
      const code = classify(status, data);
      return outcome(code === 'model' ? 'error' : code);
    }
    const answer = anthropicAnswer(data);
    if (!answer.text) return outcome('empty');
    return { result: finish('anthropic', ANTHROPIC_SEARCH_MODEL, answer, startedAt) };
  }

  return async function directLlm({ system, user, maxOutputTokens, signal } = {}) {
    const req = {
      system: system == null ? '' : String(system),
      user: user == null ? '' : String(user),
      maxOut: Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? Math.floor(maxOutputTokens) : DEFAULT_MAX_OUT,
      signal,
    };
    if (!req.user.trim()) throw fail('error');
    // Waited out by the digest service like "no_key" (it matches by the start of the code).
    if (staysLocal()) throw fail('no_key_local');

    const mainGemini = readKey(keys.gemini);
    const spareGemini = readKey(keys.geminiBackup);
    const routerKey = readKey(keys.openrouter);
    const claudeKey = readKey(keys.anthropic);

    const attempts = [];
    if (mainGemini) attempts.push(() => viaGemini(mainGemini, req));
    if (spareGemini && spareGemini !== mainGemini) attempts.push(() => viaGemini(spareGemini, req));
    if (routerKey) attempts.push(() => viaOpenRouter(routerKey, req));
    if (claudeKey) attempts.push(() => viaAnthropic(claudeKey, req));
    if (attempts.length === 0) throw fail('no_key');

    let lastCode = 'error';
    for (const attempt of attempts) {
      if (signal?.aborted) throw fail('aborted');
      const got = await attempt();
      if (got.result) return got.result;
      lastCode = got.code;
      if (lastCode === 'aborted') break;
    }
    throw fail(lastCode);
  };
}

module.exports = { createDirectLlm, classify, costOf };
