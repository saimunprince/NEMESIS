// The digest's model call, made by the main process with the user's own key.
//
// The digest (digest.js) reads a finished conversation and keeps what is worth remembering. Its
// model call used to be made by the classic page; that page is gone, so main makes it here, the
// same way clipboard quick actions and web search do: the user's Gemini key first (then the spare
// one), then OpenRouter, then the Claude key. The same cheap, fast models as web-search.js.
//
// What leaves this PC: the digest's instructions and the conversation text the digest was given
// (already stripped of secrets by the store), to the provider whose key the user saved. Nothing
// is sent when no key is saved, when memory is paused, or past the digest's own daily and monthly
// limits (service.js).
//
// Errors carry a `code` the service understands: no_key and blocked wait an hour, network, auth
// and timeout wait ten minutes (service.js `runDue`). Never logs a key or any text.

'use strict';

const { GEMINI_SEARCH_MODELS, OPENROUTER_SEARCH_MODEL, ANTHROPIC_SEARCH_MODEL } = require('../web-search');

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const REQUEST_TIMEOUT_MS = 60 * 1000;
const DEFAULT_MAX_OUTPUT_TOKENS = 2000;

const { DIGEST } = require('./config');

/** Token counts → USD with the price table in config.js. OpenRouter's own figure wins when it sends one. */
function costOf(provider, usage) {
  if (!usage) return undefined;
  if (Number.isFinite(usage.costUsd)) return usage.costUsd;
  const prices = (DIGEST.pricesPerMTok && (DIGEST.pricesPerMTok[provider] || DIGEST.pricesPerMTok.default)) || null;
  if (!prices || !Number.isFinite(usage.input) || !Number.isFinite(usage.output)) return undefined;
  return (usage.input * prices.input + usage.output * prices.output) / 1e6;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

const fail = (code) => Object.assign(new Error(`memory llm: ${code}`), { code });

/**
 * `outer`: the caller's AbortSignal (the look-back review stops when the user starts talking).
 * Status -1 = timed out, -2 = stopped by the caller, 0 = no connection.
 */
async function postJson(fetchImpl, url, headers, body, timeoutMs, outer) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const stop = () => controller.abort();
  if (outer) {
    if (outer.aborted) { clearTimeout(timer); return { status: -2, data: null }; }
    outer.addEventListener('abort', stop, { once: true });
  }
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await response.text().catch(() => '');
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
    return { status: response.status, data };
  } catch {
    if (outer && outer.aborted) return { status: -2, data: null };
    return { status: timedOut ? -1 : 0, data: null };
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', stop);
  }
}

/** HTTP result → the code the service acts on. `model` = this model is not for this key: try the next. */
function classify(status, data) {
  const msg = JSON.stringify((data && data.error) || '').toLowerCase();
  if (status === -2) return 'aborted';
  if (status === -1) return 'timeout';
  if (status === 0) return 'network';
  if (status === 429 || status === 402 || msg.includes('resource_exhausted') || msg.includes('quota')) return 'blocked';
  if (status === 401 || status === 403 || msg.includes('api key not valid') || msg.includes('api_key_invalid')) return 'auth';
  if (status === 404) return 'model';
  return 'error';
}

async function askGemini({ key, req, fetchImpl, timeoutMs, signal }) {
  let last = 'error';
  for (const { model, thinkingConfig } of GEMINI_SEARCH_MODELS) {
    const res = await postJson(fetchImpl, `${GEMINI_BASE}/models/${model}:generateContent`, { 'x-goog-api-key': key }, {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: { maxOutputTokens: req.maxOutputTokens, thinkingConfig },
    }, timeoutMs, signal);
    if (res.status === 200) {
      const parts = (res.data && res.data.candidates && res.data.candidates[0] && res.data.candidates[0].content && res.data.candidates[0].content.parts) || [];
      const text = parts.map((p) => (p && !p.thought ? p.text || '' : '')).join('').trim();
      const meta = (res.data && res.data.usageMetadata) || null;
      const usage = meta ? {
        input: num(meta.promptTokenCount),
        output: num(meta.candidatesTokenCount) + num(meta.thoughtsTokenCount),
      } : null;
      return text ? { ok: true, text, provider: 'gemini', model, usage } : { ok: false, code: 'empty' };
    }
    last = classify(res.status, res.data);
    // Another model does not help a wrong key, a used-up key or a dead connection.
    if (last !== 'model' && last !== 'error') break;
  }
  return { ok: false, code: last === 'model' ? 'error' : last };
}

async function askOpenRouter({ key, req, fetchImpl, timeoutMs, signal }) {
  const res = await postJson(fetchImpl, OPENROUTER_URL, { authorization: `Bearer ${key}`, 'X-Title': 'Jarvis' }, {
    model: OPENROUTER_SEARCH_MODEL,
    max_tokens: req.maxOutputTokens,
    usage: { include: true },
    messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
  }, timeoutMs, signal);
  if (res.status === 200) {
    const text = String((res.data && res.data.choices && res.data.choices[0] && res.data.choices[0].message && res.data.choices[0].message.content) || '').trim();
    const u = (res.data && res.data.usage) || null;
    const usage = u ? {
      input: num(u.prompt_tokens), output: num(u.completion_tokens),
      ...(Number.isFinite(Number(u.cost)) && u.cost !== null ? { costUsd: Number(u.cost) } : {}),
    } : null;
    return text ? { ok: true, text, provider: 'openrouter', model: OPENROUTER_SEARCH_MODEL, usage } : { ok: false, code: 'empty' };
  }
  const code = classify(res.status, res.data);
  return { ok: false, code: code === 'model' ? 'error' : code };
}

async function askAnthropic({ key, req, fetchImpl, timeoutMs, signal }) {
  const res = await postJson(fetchImpl, ANTHROPIC_URL, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, {
    model: ANTHROPIC_SEARCH_MODEL,
    max_tokens: req.maxOutputTokens,
    system: req.system,
    messages: [{ role: 'user', content: req.user }],
  }, timeoutMs, signal);
  if (res.status === 200) {
    const blocks = Array.isArray(res.data && res.data.content) ? res.data.content : [];
    const text = blocks.map((b) => (b && b.type === 'text' ? b.text || '' : '')).join('').trim();
    const u = (res.data && res.data.usage) || null;
    const usage = u ? {
      input: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
      output: num(u.output_tokens),
      // Plan I4: the part of `input` that came from the prompt cache, for the usage log only.
      cacheRead: num(u.cache_read_input_tokens),
    } : null;
    return text ? { ok: true, text, provider: 'anthropic', model: ANTHROPIC_SEARCH_MODEL, usage } : { ok: false, code: 'empty' };
  }
  const msg = JSON.stringify((res.data && res.data.error) || '').toLowerCase();
  // Claude answers 400 when the account has no credit left.
  if (res.status === 400 && msg.includes('credit balance')) return { ok: false, code: 'blocked' };
  const code = classify(res.status, res.data);
  return { ok: false, code: code === 'model' ? 'error' : code };
}

/**
 * @param {{ keys: { gemini?: () => string, geminiBackup?: () => string, openrouter?: () => string, anthropic?: () => string },
 *           fetchImpl?: Function, timeoutMs?: number,
 *           onUsage?: (use: { provider: string, model: string, inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, costUsd?: number, durationMs: number }) => void }} opts
 *   `onUsage` (plan I4) is told about every call that got an answer: numbers and the model's id
 *   only, never any text. `costUsd` there is only a cost the provider itself reported (OpenRouter).
 * @returns {(req: { system: string, user: string, maxOutputTokens?: number, signal?: AbortSignal }) => Promise<{ text: string, costUsd?: number,
 *           usage?: { provider: string, input: number, output: number } }>}
 */
function createDirectLlm({ keys = {}, fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS, onUsage = null } = {}) {
  const read = (fn) => { try { return typeof fn === 'function' ? String(fn() || '').trim() : ''; } catch { return ''; } };
  return async function directLlm(input) {
    const req = {
      system: String((input && input.system) || ''),
      user: String((input && input.user) || ''),
      maxOutputTokens: Number(input && input.maxOutputTokens) > 0 ? Math.floor(Number(input.maxOutputTokens)) : DEFAULT_MAX_OUTPUT_TOKENS,
    };
    if (!req.user.trim()) throw fail('error');
    // An AbortSignal stops the call at once (error code 'aborted'); no further provider is tried.
    const signal = input && input.signal && typeof input.signal.addEventListener === 'function' ? input.signal : undefined;
    const attempts = [];
    const gemini = read(keys.gemini);
    const backup = read(keys.geminiBackup);
    const openrouter = read(keys.openrouter);
    if (gemini) attempts.push(() => askGemini({ key: gemini, req, fetchImpl, timeoutMs, signal }));
    if (backup && backup !== gemini) attempts.push(() => askGemini({ key: backup, req, fetchImpl, timeoutMs, signal }));
    if (openrouter) attempts.push(() => askOpenRouter({ key: openrouter, req, fetchImpl, timeoutMs, signal }));
    const anthropic = read(keys.anthropic);
    if (anthropic) attempts.push(() => askAnthropic({ key: anthropic, req, fetchImpl, timeoutMs, signal }));
    if (!attempts.length) throw fail('no_key');
    let last = 'error';
    for (const attempt of attempts) {
      if (signal && signal.aborted) throw fail('aborted');
      const startedAt = Date.now();
      const res = await attempt();
      if (res.ok) {
        const costUsd = costOf(res.provider, res.usage);
        if (typeof onUsage === 'function') {
          try {
            onUsage({
              provider: res.provider,
              model: res.model,
              ...(res.usage ? {
                inputTokens: Math.max(0, res.usage.input - num(res.usage.cacheRead)),
                outputTokens: res.usage.output,
                ...(num(res.usage.cacheRead) > 0 ? { cacheReadTokens: num(res.usage.cacheRead) } : {}),
              } : {}),
              ...(res.usage && Number.isFinite(res.usage.costUsd) ? { costUsd: res.usage.costUsd } : {}),
              durationMs: Date.now() - startedAt,
            });
          } catch { /* the usage log never breaks the digest */ }
        }
        return {
          text: res.text,
          ...(Number.isFinite(costUsd) ? { costUsd } : {}),
          ...(res.usage ? { usage: { provider: res.provider, input: res.usage.input, output: res.usage.output } } : {}),
        };
      }
      last = res.code;
      if (last === 'aborted') break;
    }
    throw fail(last);
  };
}

module.exports = { createDirectLlm, classify, costOf };
