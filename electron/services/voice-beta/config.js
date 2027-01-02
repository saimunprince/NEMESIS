'use strict';
// Written from docs/cleanroom/voice-beta.md section 2 (clean-room, 24 Dec 2026).
//
// The voice settings: what the Settings page reads and writes, how the brain, its key and the route
// (Jarvis Cloud or the user's own keys) are chosen, what is still missing, and the payload blocks
// that describe the character, the agent, the spare brains, the skills and the model switches.
// Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const fs = require('fs');
const path = require('path');
const keyStore = require('../key-store');
const { validSpeechLanguages } = require('../speech-languages');
const vb = require('./shared');

const { clean } = vb;
const LITE_SUGGEST_DEFAULT_B = 8;
const VISION_VALUES = ['unset', 'yes', 'no'];
const SWITCH_FIELDS = [
  'lite', 'replaceRetired', 'tokensOnHome', 'walkthrough', 'drawOnScreen', 'summaryLocal',
  'attachedFiles', 'pointerPreview', 'elementTable', 'textLane', 'windowSwitch',
];
const ENUM_FIELDS = [
  ['thinking', vb.THINKING, 'bad_thinking'],
  ['mode', vb.MODES, 'bad_mode'],
  ['voice', vb.VOICES, 'bad_voice'],
  ['screen', vb.AIMS, 'bad_screen'],
];
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function localOnlyOn() {
  try { return require('../local-only').enabled() === true; } catch { return false; }
}

// ── module helpers ─────────────────────────────────────────────────────────

/** 'haiku' | 'sonnet' | 'opus' for a Claude model, 'flash-lite' | 'flash' | 'pro' for Gemini, else ''. */
function modelKind(provider, model) {
  const name = String(model ?? '').toLowerCase();
  if (provider === 'anthropic' || provider === 'openrouter') {
    if (!name.includes('claude')) return '';
    const segments = name.split(/[-/._]/);
    const tiers = ['haiku', 'sonnet', 'opus'].filter((tier) => segments.includes(tier));
    return tiers.length === 1 ? tiers[0] : '';
  }
  if (provider === 'gemini') {
    for (const kind of ['flash-lite', 'flash', 'pro']) {
      if (new RegExp(`-${kind}(-|$)`).test(name)) return kind;
    }
  }
  return '';
}

function suggestSize(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 200) return LITE_SUGGEST_DEFAULT_B;
  return Math.round(value * 10) / 10;
}

function modelExtras(stored = {}) {
  const s = isObject(stored) ? stored : {};
  const vision = isObject(s.localVision) && VISION_VALUES.includes(s.localVision.ollama) ? s.localVision.ollama : 'unset';
  return {
    lite: s.lite === true,
    liteSuggestB: suggestSize(s.liteSuggestB),
    localVision: { ollama: vision },
    replaceRetired: s.replaceRetired === true,
    tokensOnHome: s.tokensOnHome === true,
  };
}

function routingExtras(stored = {}) {
  const s = isObject(stored) ? stored : {};
  return {
    strongBrain: vb.PROVIDERS.includes(s.strongBrain) ? s.strongBrain : '',
    summaryLocal: s.summaryLocal === true,
  };
}

// ── the part ───────────────────────────────────────────────────────────────

class ConfigPart {
  // ── what the page sees ──────────────────────────────────────────────────

  getConfig() {
    const config = this._read();
    const mode = this._mode(config);
    const cloud = this._cloudState();
    const gemini = this._geminiKey(config);
    const openrouter = this._openRouterKey(config);
    const plain = (name) => ({ set: Boolean(config.keys[name]), hint: vb.hint(config.keys[name]) });
    const missing = this._missing(config);
    return {
      ok: true,
      mode,
      modeChosen: config.mode !== null,
      voice: config.voice,
      screen: { aim: this._aim(config), chosen: config.screen !== null },
      cloud,
      keys: {
        gemini: { set: Boolean(gemini.key), hint: vb.hint(gemini.key), source: gemini.source },
        geminiBackup: plain('geminiBackup'),
        anthropic: plain('anthropic'),
        groq: plain('groq'),
        openrouter: { set: Boolean(openrouter.key), hint: vb.hint(openrouter.key), source: openrouter.source },
      },
      provider: this._provider(config),
      availableProviders: this._available.slice(),
      models: config.models,
      thinking: config.thinking,
      captions: config.captions,
      stayQuiet: config.stayQuiet,
      askBeforeIrreversible: config.askBeforeIrreversible,
      approvals: config.approvals,
      speech: config.speech,
      offlineEars: config.offlineEars,
      imageModel: config.imageModel,
      speechLanguages: (config.speechLanguages || []).slice(),
      characterId: config.characterId,
      ollama: { url: config.ollamaUrl || '', set: Boolean(config.ollamaUrl) },
      fallback: (config.fallback || []).slice(),
      lite: config.lite === true,
      liteSuggestB: config.liteSuggestB ?? LITE_SUGGEST_DEFAULT_B,
      localVision: { ...(config.localVision || { ollama: 'unset' }) },
      replaceRetired: config.replaceRetired === true,
      tokensOnHome: config.tokensOnHome === true,
      strongBrain: config.strongBrain || '',
      summaryLocal: config.summaryLocal === true,
      attachedFiles: config.attachedFiles === true,
      walkthrough: config.walkthrough === true,
      drawOnScreen: config.drawOnScreen === true,
      pointerPreview: config.pointerPreview === true,
      elementTable: config.elementTable === true,
      textLane: config.textLane === true,
      windowSwitch: config.windowSwitch === true,
      ...this._livePublic(config),
      missing,
      ready: mode === 'cloud' ? cloud.signedIn : missing.length === 0,
    };
  }

  // ── saving ──────────────────────────────────────────────────────────────

  saveConfig(patch = {}) {
    const p = isObject(patch) ? patch : {};
    const config = this._read();
    const refusal = this._applyPatch(config, p);
    if (refusal) return { ok: false, code: refusal };
    // A settings file that is there but cannot be opened (damaged, or sealed under another keyring)
    // read as all defaults above. It is kept aside before this save replaces it: it holds the
    // saved keys and every voice setting.
    try {
      if (require('../durable-save').unreadableThere(keyStore, this.configPath)) {
        const aside = `${this.configPath}.unreadable-${Date.now()}`;
        fs.copyFileSync(this.configPath, aside);
        console.warn(`[VoiceBeta] the saved settings could not be read; they are kept as ${path.basename(aside)} and new settings are written.`);
      }
    } catch (err) {
      console.error('[VoiceBeta] the unreadable settings file could not be kept aside, so nothing was written:', err?.code || err?.message || 'error');
      return { ok: false, code: 'save_failed' };
    }
    try {
      keyStore.writeObject(this.configPath, { version: 1, updatedAt: Date.now(), ...config });
    } catch (err) {
      const own = err && (err.code === 'secure_storage_unprotected' || err.code === 'secure_storage_unavailable');
      console.error('[VoiceBeta] settings were not written:', err?.code || err?.message || 'error');
      return { ok: false, code: own ? err.code : 'save_failed' };
    }
    if (has(p, 'drawOnScreen')) this._drawSwitched(p.drawOnScreen);
    // main.js holds the emergency-stop key while the engine has screen hands: it hears every change.
    if (has(p, 'screen') && typeof this.onScreenSwitched === 'function') {
      try { this.onScreenSwitched(this.screenHandsOn()); } catch (err) { console.warn('[VoiceBeta] screen switch hook:', err?.message || err); }
    }
    return this.getConfig();
  }

  /** Applies the patch onto `config`; answers the first refusal code, or '' when everything fits. */
  _applyPatch(config, p) {
    if (isObject(p.keys)) {
      for (const name of vb.KEY_NAMES) {
        if (typeof p.keys[name] === 'string') config.keys[name] = vb.cleanKey(p.keys[name]);
      }
    }
    if (has(p, 'provider')) {
      if (!this._selectable(p.provider)) return 'bad_provider';
      config.provider = p.provider;
    }
    if (has(p, 'ollamaUrl')) {
      const url = vb.cleanOllamaUrl(p.ollamaUrl);
      if (url === null) return 'bad_ollama_url';
      config.ollamaUrl = url;
    }
    if (has(p, 'fallback')) {
      const ladder = vb.cleanFallback(p.fallback);
      if (!ladder || !ladder.every((name) => this._selectable(name))) return 'bad_fallback';
      config.fallback = ladder;
    }
    if ((has(p, 'provider') || has(p, 'ollamaUrl')) && config.provider === 'ollama' && !config.ollamaUrl) {
      return 'ollama_url_missing';
    }
    const main = this._provider(config);
    config.fallback = (config.fallback || []).filter((name) => name !== main);

    if (has(p, 'strongBrain')) {
      if (typeof p.strongBrain !== 'string') return 'bad_strong_brain';
      const strong = p.strongBrain.trim().toLowerCase();
      if (strong && !config.fallback.includes(strong)) return 'bad_strong_brain';
      config.strongBrain = strong;
    }
    if (config.strongBrain && !config.fallback.includes(config.strongBrain)) config.strongBrain = '';

    if (isObject(p.models)) {
      for (const provider of vb.PROVIDERS) {
        if (!has(p.models, provider)) continue;
        const model = clean(p.models[provider], 120);
        if (!vb.allowedModel(provider, model)) return 'bad_model';
        config.models[provider] = model;
      }
    }
    for (const [field, allowed, code] of ENUM_FIELDS) {
      if (!has(p, field)) continue;
      if (!allowed.includes(p[field])) return code;
      config[field] = p[field];
    }
    if (has(p, 'captions')) config.captions = Boolean(p.captions);
    if (has(p, 'stayQuiet')) {
      if (typeof p.stayQuiet !== 'boolean') return 'bad_stay_quiet';
      config.stayQuiet = p.stayQuiet;
    }
    if (has(p, 'offlineEars')) {
      if (!vb.EARS.includes(p.offlineEars)) return 'bad_offline_ears';
      config.offlineEars = p.offlineEars;
    }
    if (has(p, 'speechLanguages')) {
      if (!validSpeechLanguages(p.speechLanguages)) return 'bad_speech_languages';
      config.speechLanguages = p.speechLanguages.slice();
    }
    if (has(p, 'imageModel')) {
      if (typeof p.imageModel !== 'string') return 'bad_image_model';
      const id = p.imageModel.trim().toLowerCase();
      if (id && !vb.IMAGE_MODEL_ID.test(id)) return 'bad_image_model';
      config.imageModel = id;
    }
    if (has(p, 'speech')) {
      if (!vb.SPEECH.includes(p.speech)) return 'bad_speech';
      config.speech = p.speech;
    }
    if (has(p, 'approvals')) {
      if (!vb.APPROVALS.includes(p.approvals)) return 'bad_approvals';
      config.approvals = p.approvals;
    }
    if (has(p, 'askBeforeIrreversible')) {
      if (typeof p.askBeforeIrreversible !== 'boolean') return 'bad_ask_before_irreversible';
      config.askBeforeIrreversible = p.askBeforeIrreversible;
    }
    if (has(p, 'characterId')) {
      config.characterId = vb.CHARACTER_ID.test(String(p.characterId ?? '')) ? p.characterId : null;
    }
    for (const field of SWITCH_FIELDS) {
      if (!has(p, field)) continue;
      if (typeof p[field] !== 'boolean') return `bad_${field}`;
      config[field] = p[field];
    }
    if (has(p, 'liteSuggestB')) {
      const b = p.liteSuggestB;
      if (typeof b !== 'number' || !Number.isFinite(b) || b < 1 || b > 200) return 'bad_lite_suggest';
      config.liteSuggestB = Math.round(b * 10) / 10;
    }
    if (has(p, 'localVision')) {
      if (!isObject(p.localVision)) return 'bad_local_vision';
      const entries = Object.entries(p.localVision);
      if (!entries.every(([k, v]) => k === 'ollama' && VISION_VALUES.includes(v))) return 'bad_local_vision';
      config.localVision = { ...(config.localVision || {}), ...p.localVision };
    }
    return this._liveSave(p, config) || '';
  }

  /** A saved key for key-reveal.js: the one that would really be used. Never logged. */
  savedKey(name) {
    if (!vb.KEY_NAMES.includes(name)) return '';
    const config = this._read();
    if (name === 'gemini') return this._geminiKey(config).key;
    if (name === 'openrouter') return this._openRouterKey(config).key;
    return config.keys[name] || '';
  }

  /**
   * The brain is a model on this PC or the local network (Ollama), not a cloud provider or Jarvis
   * Cloud. Settings that cannot be read count as local: the callers use this to decide whether
   * conversation text may go to a cloud model in the background. Never throws.
   */
  brainIsLocal() {
    try {
      const config = this._read();
      if (this._mode(config) === 'cloud') return false;
      return this._provider(config) === 'ollama';
    } catch {
      return true;
    }
  }

  /** Token totals for the home screen; never throws. */
  tokenUse() {
    let config;
    try { config = this._read(); } catch { return { ok: false, code: 'settings_unreadable' }; }
    try {
      if (config.tokensOnHome !== true) return { ok: true, show: false, reason: 'off' };
      if (localOnlyOn()) return { ok: true, show: false, reason: 'local' };
      const provider = this._mode(config) === 'cloud' ? 'cloud' : this._provider(config);
      if (!provider || provider === 'ollama') return { ok: true, show: false, reason: 'local' };
      const documentsDir = this._documentsDir();
      if (!documentsDir && !process.env.JARVIS_DATA_DIR) return { ok: false, code: 'no_documents' };
      const totals = require('../usage-log').tokenTotals({ documentsDir, provider });
      if (!totals || totals.ok !== true) return totals;
      return { ok: true, show: true, provider, today: totals.today, month: totals.month };
    } catch (err) {
      return { ok: false, code: 'usage_failed', message: clean(err?.message, 200) };
    }
  }

  _documentsDir() {
    if (typeof this.documentsDir === 'string') return this.documentsDir;
    try { return require('electron').app.getPath('documents') || ''; } catch { return ''; }
  }

  // ── model switches ──────────────────────────────────────────────────────

  _modelExtras(stored) {
    const s = isObject(stored) ? stored : {};
    return { ...modelExtras(s), ...routingExtras(s), attachedFiles: s.attachedFiles === true };
  }

  _modelExtrasPayload(payload, config) {
    if (!isObject(payload) || !config) return payload;
    const brain = isObject(payload.brain) ? payload.brain : null;
    if (config.lite === true && brain) {
      brain.lite = true;
      payload.screen = { aim: 'off' };
    }
    const vision = config.localVision && config.localVision.ollama;
    if (vision === 'yes' || vision === 'no') {
      const sees = vision === 'yes';
      if (brain && brain.provider === 'ollama') brain.sees_images = sees;
      for (const rung of Array.isArray(payload.fallback) ? payload.fallback : []) {
        if (isObject(rung) && rung.provider === 'ollama') rung.sees_images = sees;
      }
    }
    if (payload.mode === 'custom' && brain) {
      const rungs = Array.isArray(payload.fallback) ? payload.fallback : [];
      if (config.strongBrain && rungs.some((r) => isObject(r) && r.provider === config.strongBrain)) {
        payload.strong_brain = config.strongBrain;
      }
      if (config.summaryLocal === true) payload.summary_local = true;
    }
    if (config.attachedFiles === true) payload.attached_files = true;
    return payload;
  }

  /** The engine says a saved model is gone and names the nearest one (event `model_missing`). */
  _onModelMissing(message = {}) {
    const m = isObject(message) ? message : {};
    const provider = clean(m.provider, 20).toLowerCase();
    const model = clean(m.model, 120);
    const using = clean(m.using, 120);
    console.warn(`[VoiceBeta] saved model not found: ${provider} ${model} (nearest: ${using || 'none'})`);
    let config;
    try { config = this._read(); } catch { return { ok: false, code: 'save_failed' }; }
    if (config.replaceRetired !== true) return { ok: false, code: 'replace_off' };
    if (localOnlyOn()) return { ok: false, code: 'local_only' };
    if (!vb.PROVIDERS.includes(provider) || provider === 'ollama') return { ok: false, code: 'bad_provider' };
    if (!model || config.models[provider] !== model) return { ok: false, code: 'not_the_saved_model' };
    if (!using || using === model || !vb.allowedModel(provider, using)) return { ok: false, code: 'bad_model' };
    const was = modelKind(provider, model);
    if (!was || was !== modelKind(provider, using)) return { ok: false, code: 'other_kind' };
    if (!this._replacedModels) this._replacedModels = new Set();
    const pair = `${provider}:${model}`;
    if (this._replacedModels.has(pair)) return { ok: false, code: 'already_told' };
    const saved = this.saveConfig({ models: { [provider]: using } });
    if (!saved || saved.ok !== true) return { ok: false, code: (saved && saved.code) || 'save_failed' };
    this._replacedModels.add(pair);
    console.warn(`[VoiceBeta] model ${model} replaced by ${using} (${provider})`);
    const notice = { provider, from: model, to: using };
    this._sendToWindow('voice-beta:model-replaced', notice);
    if (typeof this.onModelReplaced === 'function') {
      try { this.onModelReplaced({ ...notice }); } catch { /* the notice is optional */ }
    }
    return { ok: true, ...notice };
  }

  // ── brain, key and route ────────────────────────────────────────────────

  _selectable(provider) {
    return this._available.includes(provider) || vb.EXTRA_PROVIDERS.includes(provider);
  }

  _appKey(getter, stored) {
    let app = '';
    try { app = vb.cleanKey(getter()); } catch { app = ''; }
    if (app) return { key: app, source: 'jarvis' };
    if (stored) return { key: stored, source: 'beta' };
    return { key: '', source: null };
  }

  _geminiKey(config) {
    return this._appKey(() => this._getAppGeminiKey(), config && config.keys ? config.keys.gemini : '');
  }

  _openRouterKey(config) {
    return this._appKey(() => this._getAppOpenRouterKey(), config && config.keys ? config.keys.openrouter : '');
  }

  _aim(config = null) {
    let screen = null;
    try { screen = (config || this._read()).screen; } catch { screen = null; }
    return screen === 'claude' || screen === 'uitars' ? 'claude' : 'off';
  }

  _provider(config) {
    if (config.provider && this._selectable(config.provider)) return config.provider;
    const available = this._available;
    if (available.includes('anthropic') && (config.keys.anthropic || available.length === 1)) return 'anthropic';
    if (available.includes('gemini')) return 'gemini';
    return available[0];
  }

  _brainKey(config, provider) {
    if (provider === 'gemini') return this._geminiKey(config).key;
    if (provider === 'openrouter') return this._openRouterKey(config).key;
    if (provider === 'ollama') return config.ollamaUrl || '';
    return config.keys[provider] || '';
  }

  _acts(config, provider) {
    if (provider === 'anthropic' || provider === 'gemini' || provider === 'ollama') return true;
    if (provider === 'openrouter') return vb.isOpenRouterClaude(config.models.openrouter);
    return false;
  }

  _cloudState() {
    try {
      const state = this._getCloudState() || {};
      const signedIn = Boolean(state.signedIn);
      return { signedIn, active: signedIn && Boolean(state.active) };
    } catch {
      return { signedIn: false, active: false };
    }
  }

  _mode(config) {
    // Never Jarvis Cloud while Local-only is on.
    if (localOnlyOn()) return 'custom';
    if (config.mode) return config.mode;
    return this._cloudState().active ? 'cloud' : 'custom';
  }

  _missing(config) {
    if (localOnlyOn()) {
      return this._provider(config) === 'ollama' && config.ollamaUrl ? [] : ['ollama'];
    }
    if (this._mode(config) === 'cloud') return [];
    const out = [];
    const speech = config.speech || 'cloud';
    if (speech === 'cloud' && !this._geminiKey(config).key) out.push('gemini');
    const provider = this._provider(config);
    if (!this._brainKey(config, provider) && !out.includes(provider)) out.push(provider);
    return out;
  }

  // ── payload blocks ──────────────────────────────────────────────────────

  _characterPayload(character) {
    const c = isObject(character) ? character : {};
    const rawId = String(c.id ?? '');
    const id = vb.CHARACTER_ID.test(rawId) ? rawId.toLowerCase() : 'custom';
    const name = clean(c.name, 60);
    try { require('../memory/character-names').noteCharacterName(id, name); } catch { /* labels only */ }
    const out = {
      id,
      name,
      gender: c.gender === 'female' ? 'female' : 'male',
      prompt: clean(c.prompt, vb.MAX_PROMPT_CHARS),
      app_name: this._appName(),
    };
    const tools = vb.characterTools(c.tools);
    if (tools.length > 0) out.tools = tools;
    return out;
  }

  _blockedPhrases() {
    try { return require('../user-blocked').createUserBlocked({ userDataDir: this.userDataDir }).get(); } catch { return []; }
  }

  _appName() {
    const names = require('../assistant-name');
    try { return names.createAssistantName({ userDataDir: this.userDataDir }).get(); } catch { return names.DEFAULT_NAME; }
  }

  _peopleMode() {
    try { return Boolean(this._memoryScope && this._memoryScope.active() === true); } catch { return false; }
  }

  /** The store whose correction switch decides whether `correct_memory` is offered. */
  _correctingStore(people) {
    if (!people) return this._memory;
    const stores = [];
    for (const channel of ['typed', 'voice']) {
      let answer = null;
      try { answer = this._memoryScope.workMemory(channel); } catch { answer = null; }
      if (answer && answer.ok && answer.store) stores.push(answer.store);
    }
    if (stores.length === 0) return null;
    const allOn = stores.every((s) => {
      try { return typeof s.correctionsEnabled === 'function' && s.correctionsEnabled() === true; } catch { return false; }
    });
    return allOn ? stores[0] : null;
  }

  /** The app tools that cannot work now: left out of a conversation, and shown as such in the cockpit's Abilities. */
  blockedTools(people = this._peopleMode()) {
    let unavailable;
    try { unavailable = this._unavailableTools ? this._unavailableTools() : undefined; } catch { unavailable = undefined; }
    return require('../tool-availability').withMemoryTools(unavailable, this._correctingStore(people));
  }

  _agentPayload(agent) {
    if (!isObject(agent)) return null;
    const people = this._peopleMode();
    let memoryText = people ? '' : String(agent.memory ?? '');
    const askedDir = people ? '' : agent.memory_dir;

    if (!memoryText.trim() && !askedDir) {
      const card = this._memoryCard(agent);
      if (card) memoryText = card;
    } else {
      this._card = null;
    }

    const blocked = this.blockedTools(people);

    const tools = [];
    for (const tool of Array.isArray(agent.tools) ? agent.tools : []) {
      if (tools.length >= vb.MAX_AGENT_TOOLS) break;
      if (!isObject(tool) || typeof tool.name !== 'string' || !vb.TOOL_NAME.test(tool.name)) continue;
      if (!String(tool.description ?? '').trim() || blocked.has(tool.name)) continue;
      tools.push({
        name: tool.name,
        description: clean(tool.description, 2000),
        parameters: isObject(tool.parameters) ? tool.parameters : {},
      });
    }

    const history = (Array.isArray(agent.history) ? agent.history : [])
      .filter((turn) => isObject(turn) && (turn.role === 'user' || turn.role === 'assistant') && String(turn.text ?? '').trim())
      .slice(-vb.MAX_HISTORY_TURNS)
      .map((turn) => ({ role: turn.role, text: clean(turn.text, vb.MAX_HISTORY_TURN_CHARS) }));

    const awarenessRaw = String(agent.awareness ?? '');
    const sizes = [
      ['memory', memoryText.trim().length, vb.MAX_AGENT_MEMORY_CHARS],
      ['awareness', awarenessRaw.trim().length, vb.MAX_AWARENESS_CHARS],
    ].filter(([, have, cap]) => have > cap);
    this._trimmed = sizes.map(([what]) => what);
    if (sizes.length > 0) {
      const said = sizes.map(([what, have, cap]) => `${what} (${have} > ${cap} chars)`).join(', ');
      console.warn(`[VoiceBeta] trimmed for this conversation: ${said}`);
    }

    const folder = askedDir ? this._memoryDir(askedDir) : '';
    scanForInjection(memoryText, folder);

    const out = { tools, memory: clean(memoryText, vb.MAX_AGENT_MEMORY_CHARS) };
    if (this._card) out.memory_card = true;
    if (folder) out.memory_dir = folder;
    out.user_name = clean(agent.user_name, 60);
    const awareness = clean(awarenessRaw, vb.MAX_AWARENESS_CHARS);
    if (awareness) out.awareness = awareness;
    if (agent.greet === false) out.greet = false;
    if (history.length > 0) out.history = history;
    const session = String(agent.session ?? '').trim().toLowerCase();
    if (vb.SESSION_ID.test(session)) out.session = session;
    return out;
  }

  _fallbackPayload(config, provider) {
    const ladder = [];
    for (const name of config.fallback || []) {
      if (ladder.length >= vb.MAX_FALLBACK) break;
      if (name === provider || !this._selectable(name) || !this._acts(config, name)) continue;
      if (!this._brainKey(config, name)) continue;
      const rung = { provider: name, model: config.models[name] };
      if (name === 'ollama') rung.url = config.ollamaUrl;
      ladder.push(rung);
    }
    return ladder;
  }

  _skillsPayload() {
    if (!this.skills || typeof this.skills.forEngine !== 'function') return null;
    try {
      const out = this.skills.forEngine() || null;
      // Always: the brain saves a skill with save_skill, which main checks and the person confirms in a
      // dialog, and the engine keeps it from writing into the skills folders itself (config.py Skills.via_app).
      if (out) out.saveViaApp = true;
      return out;
    } catch (err) {
      console.warn('[VoiceBeta] skills were left out:', err?.message || err);
      return null;
    }
  }
}

/** Log-only look for instructions hidden in memory text or the notes folder's index. */
function scanForInjection(text, folder) {
  try {
    const scan = require('../injection-scan');
    if (text) scan.scanAndLog('voice memory text', text);
    if (folder) {
      const index = path.join(folder, 'MEMORY.md');
      if (fs.existsSync(index)) scan.scanAndLog('voice memory folder', fs.readFileSync(index, 'utf8').slice(0, 200000), { path: index });
    }
  } catch { /* a log helper never blocks a start */ }
}

module.exports = { ConfigPart, modelExtras, routingExtras, modelKind, LITE_SUGGEST_DEFAULT_B };
