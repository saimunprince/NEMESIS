'use strict';
// Checking a brain's key or server, listing Ollama models, and web search for the engine.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const webSearch = require('../web-search');
const {
  MAX_OLLAMA_MODELS,
  MODEL_ID,
  OLLAMA_TAGS_TIMEOUT_MS,
  PROVIDERS,
  clean,
  cleanKey,
  cleanOllamaUrl,
} = require('./shared');

class ProvidersPart {
  /** Provider se models ki list — yehi chabi ki jaanch bhi hai. `key` na ho to mehfooz wali. */
  async checkProvider({ provider, key, url } = {}) {
    // The spare Gemini key is checked as a Gemini key (typed: that key; saved: the saved spare).
    if (provider === 'geminiBackup') {
      const spare = cleanKey(key) || this._read().keys.geminiBackup;
      if (!spare) return { ok: false, code: 'gemini_key_missing' };
      return this.checkProvider({ provider: 'gemini', key: spare });
    }
    if (!PROVIDERS.includes(provider)) return { ok: false, code: 'bad_provider' };
    // Local-only mode (services/local-only.js, L01): a cloud provider is not contacted, not even to check a key.
    if (provider !== 'ollama' && require('../local-only').enabled()) {
      return { ok: false, code: 'local_only_refused', message: `Local-only mode is on, so ${provider} (a cloud service) is not contacted.` };
    }
    const config = this._read();
    if (provider === 'ollama') {
      // Ollama: no key — the check is its model list (GET /api/tags) at the given or saved server.
      const draftUrl = cleanOllamaUrl(url || key);
      if (draftUrl === null) return { ok: false, code: 'ollama_bad_url' };
      const useUrl = draftUrl || config.ollamaUrl;
      if (!useUrl) return { ok: false, code: 'ollama_url_missing' };
      // Local-only mode: an Ollama outside this PC / the LAN is refused here, before the engine
      // (whose own switch follows the last config it got, maybe none yet) is asked to contact it.
      const localOnly = require('../local-only');
      if (localOnly.refuses(useUrl)) {
        return { ok: false, code: 'local_only_refused', message: 'Local-only mode is on, and that Ollama address is not on this PC or your local network, so it was not contacted.' };
      }
      this._cancelIdleStop();
      try {
        await this._ensureEngine();
        const result = await this._request('POST', '/beta/models', { provider, url: useUrl });
        return result.data && typeof result.data === 'object' ? result.data : { ok: false, code: 'engine_failed' };
      } catch (err) {
        return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
      }
    }
    const draft = cleanKey(key);
    const useKey = draft || this._brainKey(config, provider);
    if (!useKey) return { ok: false, code: `${provider}_key_missing` };
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      const result = await this._request('POST', '/beta/models', { provider, key: useKey });
      return result.data && typeof result.data === 'object' ? result.data : { ok: false, code: 'engine_failed' };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
    }
  }

  /**
   * The model names on an Ollama server (GET {url}/api/tags), straight from the main process:
   * no engine start, no key, 3 s timeout. `url` = the address being typed (LAN allowed, same
   * rules as cleanOllamaUrl); empty = the saved one. Never throws.
   *
   * @returns {Promise<{ok: true, url: string, models: string[]} | {ok: false, code: string, message?: string}>}
   */
  async ollamaModels({ url } = {}) {
    const draft = cleanOllamaUrl(url);
    if (draft === null) return { ok: false, code: 'ollama_bad_url' };
    const useUrl = draft || this._read().ollamaUrl;
    if (!useUrl) return { ok: false, code: 'ollama_url_missing' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OLLAMA_TAGS_TIMEOUT_MS);
    try {
      const response = await this._fetch(`${useUrl}/api/tags`, { method: 'GET', signal: controller.signal, redirect: 'error' });
      if (!response.ok) return { ok: false, code: 'ollama_http', message: `The server answered ${response.status}.` };
      const data = await response.json().catch(() => null);
      if (!data || !Array.isArray(data.models)) return { ok: false, code: 'ollama_not_ollama', message: 'That address did not answer like an Ollama server.' };
      const models = [];
      for (const item of data.models) {
        const name = clean(item?.name ?? item?.model, 120);
        // Embedding-only models (nomic-embed-text, mxbai-embed-large, ...) cannot chat: not offered.
        if (MODEL_ID.test(name) && !/embed/i.test(name) && !models.includes(name)) models.push(name);
        if (models.length >= MAX_OLLAMA_MODELS) break;
      }
      return { ok: true, url: useUrl, models };
    } catch (err) {
      const timedOut = err?.name === 'AbortError';
      return { ok: false, code: timedOut ? 'ollama_timeout' : 'ollama_unreachable', message: timedOut ? 'No answer within 3 seconds.' : 'Could not reach that address.' };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Dimagh ka `web_search` tool (renderer lib/beta/agent.ts se). Raasta wohi
   * jis par baat-cheet chal rahi hai: Jarvis Cloud = gateway; Custom API =
   * user ki Gemini key, phir Claude ki apni search (dimagh wali key par).
   * Tafseel web-search.js mein. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: boolean, text: string, via?: string}>}  `text` seedha dimagh ko jata hai.
   */
  async webSearch({ query } = {}) {
    const q = webSearch.cleanQuery(query);
    if (!q) return { ok: false, text: 'query parameter is required and must be a non-empty string.' };
    const result = await this._searchRaw(q);
    if (result.ok) {
      console.log(`[VoiceBeta] web search (${result.mode}) → ${result.via}`);
      return { ok: true, via: result.via, text: webSearch.formatResult(result) || 'No results found.' };
    }
    console.warn(`[VoiceBeta] web search (${result.mode}) failed: ${result.code}${result.reason ? ` — ${result.reason}` : ''}`);
    return { ok: false, code: result.code, text: webSearch.failureText(result) };
  }

  /**
   * Ek web search, kachcha natija (matn + sources alag) — `webSearch` (dimagh ka tool)
   * aur Your world ka brief dono isi se. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: boolean, mode: string, via?: string, text?: string, sources?: Array<{title: string, uri: string}>, code?: string, reason?: string}>}
   */
  async _searchRaw(q) {
    const config = this._read();
    const mode = this._session?.mode || this._mode(config);
    let result;
    try {
      if (mode === 'cloud') {
        const access = await this._getCloudAccess().catch(() => null);
        if (!access?.ok || !access.gateway || !access.token) {
          result = { ok: false, code: access?.code === 'cloud_unavailable' ? 'search_network' : 'cloud_signin' };
        } else {
          const url = String(access.gateway).replace(/^ws(s?):/, 'http$1:').replace(/\/+$/, '');
          result = await webSearch.searchCloud({ url, token: access.token, query: q, fetchImpl: this._fetch });
        }
      } else {
        const provider = this._session?.provider || this._provider(config);
        result = await webSearch.searchWithOwnKeys({
          query: q,
          fetchImpl: this._fetch,
          keys: {
            gemini: this._geminiKey(config).key,
            // Claude ki search sirf us key par jis se dimagh chalta hai (user ka apna bill).
            anthropic: provider === 'anthropic' ? config.keys.anthropic : '',
            openrouter: provider === 'openrouter' ? this._openRouterKey(config).key : '',
          },
          log: (line) => console.warn(`[VoiceBeta] web search: ${line}`),
        });
      }
    } catch (err) {
      result = { ok: false, code: 'search_network', reason: err?.message || String(err) };
    }
    return { ...result, mode };
  }
}

module.exports = { ProvidersPart };
