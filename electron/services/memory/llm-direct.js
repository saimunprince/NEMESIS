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

const fail = (code) => Object.assign(new Error(`memory llm: ${code}`), { code });

async function postJson(fetchImpl, url, headers, body, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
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
    return { status: timedOut ? -1 : 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

/** HTTP result → the code the service acts on. `model` = this model is not for this key: try the next. */
function classify(status, data) {
  const msg = JSON.stringify((data && data.error) || '').toLowerCase();
  if (status === -1) return 'timeout';
  if (status === 0) return 'network';
  if (status === 429 || status === 402 || msg.includes('resource_exhausted') || msg.includes('quota')) return 'blocked';
  if (status === 401 || status === 403 || msg.includes('api key not valid') || msg.includes('api_key_invalid')) return 'auth';
  if (status === 404) return 'model';
  return 'error';
}

async function askGemini({ key, req, fetchImpl, timeoutMs }) {
  let last = 'error';
  for (const { model, thinkingConfig } of GEMINI_SEARCH_MODELS) {
    const res = await postJson(fetchImpl, `${GEMINI_BASE}/models/${model}:generateContent`, { 'x-goog-api-key': key }, {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: { maxOutputTokens: req.maxOutputTokens, thinkingConfig },
    }, timeoutMs);
    if (res.status === 200) {
      const parts = (res.data && res.data.candidates && res.data.candidates[0] && res.data.candidates[0].content && res.data.candidates[0].content.parts) || [];
      const text = parts.map((p) => (p && !p.thought ? p.text || '' : '')).join('').trim();
      return text ? { ok: true, text } : { ok: false, code: 'empty' };
    }
    last = classify(res.status, res.data);
    // Another model does not help a wrong key, a used-up key or a dead connection.
    if (last !== 'model' && last !== 'error') break;
  }
  return { ok: false, code: last === 'model' ? 'error' : last };
}

async function askOpenRouter({ key, req, fetchImpl, timeoutMs }) {
  const res = await postJson(fetchImpl, OPENROUTER_URL, { authorization: `Bearer ${key}`, 'X-Title': 'Jarvis' }, {
    model: OPENROUTER_SEARCH_MODEL,
    max_tokens: req.maxOutputTokens,
    messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
  }, timeoutMs);
  if (res.status === 200) {
    const text = String((res.data && res.data.choices && res.data.choices[0] && res.data.choices[0].message && res.data.choices[0].message.content) || '').trim();
    return text ? { ok: true, text } : { ok: false, code: 'empty' };
  }
  const code = classify(res.status, res.data);
  return { ok: false, code: code === 'model' ? 'error' : code };
}

async function askAnthropic({ key, req, fetchImpl, timeoutMs }) {
  const res = await postJson(fetchImpl, ANTHROPIC_URL, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, {
    model: ANTHROPIC_SEARCH_MODEL,
    max_tokens: req.maxOutputTokens,
    system: req.system,
    messages: [{ role: 'user', content: req.user }],
  }, timeoutMs);
  if (res.status === 200) {
    const blocks = Array.isArray(res.data && res.data.content) ? res.data.content : [];
    const text = blocks.map((b) => (b && b.type === 'text' ? b.text || '' : '')).join('').trim();
    return text ? { ok: true, text } : { ok: false, code: 'empty' };
  }
  const msg = JSON.stringify((res.data && res.data.error) || '').toLowerCase();
  // Claude answers 400 when the account has no credit left.
  if (res.status === 400 && msg.includes('credit balance')) return { ok: false, code: 'blocked' };
  const code = classify(res.status, res.data);
  return { ok: false, code: code === 'model' ? 'error' : code };
}

/**
 * @param {{ keys: { gemini?: () => string, geminiBackup?: () => string, openrouter?: () => string, anthropic?: () => string },
 *           fetchImpl?: Function, timeoutMs?: number }} opts
 * @returns {(req: { system: string, user: string, maxOutputTokens?: number }) => Promise<{ text: string }>}
 */
function createDirectLlm({ keys = {}, fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const read = (fn) => { try { return typeof fn === 'function' ? String(fn() || '').trim() : ''; } catch { return ''; } };
  return async function directLlm(input) {
    const req = {
      system: String((input && input.system) || ''),
      user: String((input && input.user) || ''),
      maxOutputTokens: Number(input && input.maxOutputTokens) > 0 ? Math.floor(Number(input.maxOutputTokens)) : DEFAULT_MAX_OUTPUT_TOKENS,
    };
    if (!req.user.trim()) throw fail('error');
    const attempts = [];
    const gemini = read(keys.gemini);
    const backup = read(keys.geminiBackup);
    const openrouter = read(keys.openrouter);
    if (gemini) attempts.push(() => askGemini({ key: gemini, req, fetchImpl, timeoutMs }));
    if (backup && backup !== gemini) attempts.push(() => askGemini({ key: backup, req, fetchImpl, timeoutMs }));
    if (openrouter) attempts.push(() => askOpenRouter({ key: openrouter, req, fetchImpl, timeoutMs }));
    const anthropic = read(keys.anthropic);
    if (anthropic) attempts.push(() => askAnthropic({ key: anthropic, req, fetchImpl, timeoutMs }));
    if (!attempts.length) throw fail('no_key');
    let last = 'error';
    for (const attempt of attempts) {
      const res = await attempt();
      if (res.ok) return { text: res.text };
      last = res.code;
    }
    throw fail(last);
  };
}

module.exports = { createDirectLlm, classify };
