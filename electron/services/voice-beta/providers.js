'use strict';
// Written from docs/cleanroom/voice-beta.md section 3 (clean-room, 24 Dec 2026).
//
// Brain providers: checking a key (or an Ollama server) through the engine's model list, reading an
// Ollama server's models straight from it, and the brain's web search along the conversation's route.
// Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const webSearch = require('../web-search');
const vb = require('./shared');

const { clean } = vb;

function localOnly() {
  try { return require('../local-only'); } catch { return null; }
}
const localOnlyOn = () => Boolean(localOnly()?.enabled());

/** "4.0B" → 4, "671M" → 0.671, "8x7B" → 56; anything else → null. */
function parameterBillions(value) {
  const match = /^\s*(?:(\d+(?:\.\d+)?)\s*x\s*)?(\d+(?:\.\d+)?)\s*([bm])\s*$/i.exec(String(value ?? ''));
  if (!match) return null;
  const times = match[1] ? Number(match[1]) : 1;
  const unit = match[3].toLowerCase() === 'm' ? 0.001 : 1;
  const billions = Math.round(times * Number(match[2]) * unit * 1000) / 1000;
  return Number.isFinite(billions) && billions > 0 ? billions : null;
}

const refusedLocally = (what) => ({
  ok: false,
  code: 'local_only_refused',
  message: `Local-only mode is on, so ${what} was not contacted.`,
});

class ProvidersPart {
  async checkProvider({ provider, key, url } = {}) {
    if (provider === 'geminiBackup') {
      let spare = vb.cleanKey(key);
      if (!spare) {
        try { spare = this._read().keys.geminiBackup || ''; } catch { spare = ''; }
      }
      if (!spare) return { ok: false, code: 'gemini_key_missing' };
      return this.checkProvider({ provider: 'gemini', key: spare });
    }
    if (!vb.PROVIDERS.includes(provider)) return { ok: false, code: 'bad_provider' };
    if (provider !== 'ollama' && localOnlyOn()) return refusedLocally('this cloud provider');

    let body;
    if (provider === 'ollama') {
      let server = vb.cleanOllamaUrl(url || key);
      if (server === null) return { ok: false, code: 'ollama_bad_url' };
      if (!server) server = this._savedOllamaUrl();
      if (!server) return { ok: false, code: 'ollama_url_missing' };
      if (localOnlyOn() && localOnly().refuses(server)) return refusedLocally('that server (it is not on this PC or the local network)');
      body = { provider: 'ollama', url: server };
    } else {
      let secret = vb.cleanKey(key);
      if (!secret) {
        try { secret = this._brainKey(this._read(), provider); } catch { secret = ''; }
      }
      if (!secret) return { ok: false, code: `${provider}_key_missing` };
      body = { provider, key: secret };
    }

    try {
      this._cancelIdleStop();
      await this._ensureEngine();
      const res = await this._request('POST', '/beta/models', body);
      const data = res ? res.data : null;
      if (!data || typeof data !== 'object') return { ok: false, code: 'engine_failed' };
      return data;
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
    }
  }

  _savedOllamaUrl() {
    try { return this._read().ollamaUrl || ''; } catch { return ''; }
  }

  /** The models an Ollama server offers, asked of it directly (no engine, no key). Never throws. */
  async ollamaModels({ url } = {}) {
    let server = vb.cleanOllamaUrl(url);
    if (server === null) return { ok: false, code: 'ollama_bad_url' };
    if (!server) server = this._savedOllamaUrl();
    if (!server) return { ok: false, code: 'ollama_url_missing' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), vb.OLLAMA_TAGS_TIMEOUT_MS);
    try {
      const res = await this._fetch(`${server}/api/tags`, { method: 'GET', signal: controller.signal, redirect: 'error' });
      if (!res || !res.ok) {
        return { ok: false, code: 'ollama_http', message: `The server answered HTTP ${res ? res.status : '?'}.` };
      }
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      if (!body || !Array.isArray(body.models)) {
        return { ok: false, code: 'ollama_not_ollama', message: 'That address did not answer like an Ollama server.' };
      }
      const models = [];
      const sizes = {};
      for (const item of body.models) {
        if (models.length >= vb.MAX_OLLAMA_MODELS) break;
        if (!item || typeof item !== 'object') continue;
        const name = clean(item.name || item.model, 120);
        if (!vb.MODEL_ID.test(name) || /embed/i.test(name) || models.includes(name)) continue;
        models.push(name);
        const size = parameterBillions(item.details && item.details.parameter_size);
        if (size !== null) sizes[name] = size;
      }
      const out = { ok: true, url: server, models };
      if (Object.keys(sizes).length > 0) out.sizes = sizes;
      return out;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, code: 'ollama_timeout', message: 'The server did not answer in time.' };
      }
      return { ok: false, code: 'ollama_unreachable', message: clean(err?.message || 'The server could not be reached.', 200) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** The brain's web_search tool. Never throws. */
  async webSearch({ query } = {}) {
    const asked = webSearch.cleanQuery(query);
    if (!asked) return { ok: false, text: 'Nothing to look up: call web_search again with the words to search for.' };
    const found = await this._searchRaw(asked);
    if (!found.ok) {
      console.warn(`[VoiceBeta] search for the brain failed on ${found.mode}: ${found.code}`);
      return { ok: false, text: webSearch.failureText(found), code: found.code };
    }
    console.log(`[VoiceBeta] search for the brain answered on ${found.mode} by ${found.via || '?'}`);
    const shown = webSearch.formatResult(found);
    return { ok: true, text: shown || 'No results came back for that search.', via: found.via };
  }

  /** One search on the route of the current conversation (or the saved one). Never throws; names the mode. */
  async _searchRaw(q) {
    let mode = 'custom';
    let answer;
    try {
      const settings = this._read();
      mode = this._session?.mode || this._mode(settings);
      answer = mode === 'cloud' ? await this._searchOnCloud(q) : await this._searchOnOwnKeys(q, settings);
    } catch (problem) {
      answer = { ok: false, code: 'search_network', reason: problem?.message || String(problem) };
    }
    return Object.assign({}, answer || { ok: false, code: 'search_network' }, { mode });
  }

  async _searchOnCloud(q) {
    let pass = null;
    try { pass = await this._getCloudAccess(); } catch { pass = null; }
    const usable = pass && pass.ok && pass.gateway && pass.token;
    if (!usable) return { ok: false, code: pass?.code === 'cloud_unavailable' ? 'search_network' : 'cloud_signin' };
    const base = String(pass.gateway).replace(/\/+$/, '').replace(/^ws(s?):/i, 'http$1:');
    return webSearch.searchCloud({ query: q, url: base, token: pass.token, fetchImpl: this._fetch });
  }

  _searchOnOwnKeys(q, settings) {
    const brain = this._session?.provider || this._provider(settings);
    // Claude's or OpenRouter's search runs only on the key that already runs the brain; Gemini's on its key.
    const keys = { gemini: this._geminiKey(settings).key, anthropic: '', openrouter: '' };
    if (brain === 'anthropic') keys.anthropic = settings.keys.anthropic;
    if (brain === 'openrouter') keys.openrouter = this._openRouterKey(settings).key;
    const log = (line) => console.log('[VoiceBeta] search: ' + line);
    return webSearch.searchWithOwnKeys({ keys, log, query: q, fetchImpl: this._fetch });
  }
}

module.exports = { ProvidersPart, parameterBillions };
