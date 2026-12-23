'use strict';
// Voice settings: which brain and key, cloud or own keys, what is missing, and the payloads the
// engine gets for the character, agent, fallbacks and skills.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const fs = require('fs');
const path = require('path');
const keyStore = require('../key-store');
const { validSpeechLanguages } = require('../speech-languages');
const {
  AIMS,
  CHARACTER_ID,
  EARS,
  EXTRA_PROVIDERS,
  IMAGE_MODEL_ID,
  KEY_NAMES,
  MAX_AGENT_MEMORY_CHARS,
  MAX_AGENT_TOOLS,
  MAX_AWARENESS_CHARS,
  MAX_FALLBACK,
  MAX_HISTORY_TURNS,
  MAX_HISTORY_TURN_CHARS,
  MAX_PROMPT_CHARS,
  MODES,
  PROVIDERS,
  SESSION_ID,
  SPEECH,
  APPROVALS,
  THINKING,
  TOOL_NAME,
  VOICES,
  allowedModel,
  characterTools,
  clean,
  cleanFallback,
  cleanKey,
  cleanOllamaUrl,
  hint,
  isOpenRouterClaude,
} = require('./shared');

// ── Roamies ideas plan R9 / R10 / R11 / R16: model settings, all off (or "not set") by default ──
// Lite mode is suggested below this many billion parameters. A first value, not a measurement:
// the user can change it (Settings > AI brain).
const LITE_SUGGEST_DEFAULT_B = 8;
const LITE_SUGGEST_MIN_B = 1;
const LITE_SUGGEST_MAX_B = 200;
// "Can this server's models see images?" per local server kind. Only Ollama exists in Jarvis today.
const LOCAL_SERVERS = ['ollama'];
const VISION = ['unset', 'yes', 'no'];

/** The kind of a model inside its provider (Claude's tier, Gemini's line); '' = not known. */
function modelKind(provider, model) {
  const name = String(model || '').toLowerCase();
  if (provider === 'anthropic' || provider === 'openrouter') {
    const tiers = ['haiku', 'sonnet', 'opus'].filter((tier) => new RegExp(`(^|[-/._])${tier}([-/._]|$)`).test(name));
    return name.includes('claude') && tiers.length === 1 ? tiers[0] : '';
  }
  if (provider === 'gemini') {
    for (const kind of ['flash-lite', 'flash', 'pro']) if (new RegExp(`-${kind}(-|$)`).test(name)) return kind;
  }
  return '';
}

/** The R9-R16 fields of the stored settings, cleaned (VoiceBetaManager._read). */
function modelExtras(stored = {}) {
  const suggest = Number(stored.liteSuggestB);
  const vision = {};
  for (const server of LOCAL_SERVERS) {
    const value = stored.localVision && typeof stored.localVision === 'object' ? stored.localVision[server] : undefined;
    vision[server] = VISION.includes(value) ? value : 'unset';
  }
  return {
    lite: stored.lite === true,
    liteSuggestB: Number.isFinite(suggest) && suggest >= LITE_SUGGEST_MIN_B && suggest <= LITE_SUGGEST_MAX_B ? Math.round(suggest * 10) / 10 : LITE_SUGGEST_DEFAULT_B,
    localVision: vision,
    replaceRetired: stored.replaceRetired === true,
    tokensOnHome: stored.tokensOnHome === true,
  };
}

/**
 * Plan I10 fields of the stored settings, cleaned (both off by default): the spare brain marked
 * "strong" for planning and research ('' = none), and "meeting summaries on the local brain first".
 */
function routingExtras(stored = {}) {
  return {
    strongBrain: PROVIDERS.includes(stored.strongBrain) ? stored.strongBrain : '',
    summaryLocal: stored.summaryLocal === true,
  };
}

class ConfigPart {
  /** Roamies plan R9-R16 settings from the stored file (called by VoiceBetaManager._read). */
  _modelExtras(stored) {
    // Plan I10's two routing settings ride along (same stored file, same defaults-off rule), and plan I11's
    // "read more attached files" switch (sound, tables, workbooks, slides; a PDF to a Gemini brain itself).
    return { ...modelExtras(stored), ...routingExtras(stored), attachedFiles: stored.attachedFiles === true };
  }

  /**
   * Roamies plan R9 / R10: Lite mode and "can see images" for the engine (VoiceBetaManager._enginePayload).
   * Nothing is added while both are off / not set, so the payload stays as it was.
   */
  _modelExtrasPayload(payload, config) {
    if (!payload || typeof payload !== 'object' || !config) return payload;
    const brain = payload.brain && typeof payload.brain === 'object' ? payload.brain : null;
    if (config.lite === true && brain) {
      brain.lite = true;
      // No screen hands in Lite mode (the engine leaves the screen out on its own too).
      payload.screen = { aim: 'off' };
    }
    const vision = brain && LOCAL_SERVERS.includes(brain.provider) ? config.localVision?.[brain.provider] : 'unset';
    if (brain && (vision === 'yes' || vision === 'no')) brain.sees_images = vision === 'yes';
    // A local spare on the fallback ladder too: the engine takes the pictures out when it switches to one marked "no".
    for (const rung of Array.isArray(payload.fallback) ? payload.fallback : []) {
      const seen = rung && LOCAL_SERVERS.includes(rung.provider) ? config.localVision?.[rung.provider] : 'unset';
      if (seen === 'yes' || seen === 'no') rung.sees_images = seen === 'yes';
    }
    // Plan I10: nothing is added while both are off, so the payload stays as it was. The strong
    // brain is sent only when it really is one of this payload's spare brains (engine
    // brain_ladder.route("research")); never on Jarvis Cloud, which has no ladder.
    if (payload.mode === 'custom' && brain) {
      const strong = config.strongBrain;
      const spares = Array.isArray(payload.fallback) ? payload.fallback : [];
      if (strong && spares.some((rung) => rung && rung.provider === strong)) payload.strong_brain = strong;
      if (config.summaryLocal === true) payload.summary_local = true;
    }
    // Plan I11 (engine attached.py): nothing is added while it is off.
    if (config.attachedFiles === true) payload.attached_files = true;
    return payload;
  }

  /**
   * Roamies plan R11: the engine says the provider answered "model not found" (event `model_missing`)
   * and names the nearest model of the same provider and kind on Jarvis's own list. Saved only when
   * the user's "Replace a retired model" switch is on, never in local-only mode, never another
   * provider, never a local brain, and only while that model is still the saved one. Told once.
   */
  _onModelMissing(message = {}) {
    const provider = clean(message.provider, 20).toLowerCase();
    const from = clean(message.model, 120);
    const to = clean(message.using, 120);
    console.warn(`[VoiceBeta] ${provider} says model ${from} is not found (nearest on the list: ${to || 'none'})`);
    const config = this._read();
    if (config.replaceRetired !== true) return { ok: false, code: 'replace_off' };
    if (require('../local-only').enabled()) return { ok: false, code: 'local_only' };
    if (!PROVIDERS.includes(provider) || LOCAL_SERVERS.includes(provider)) return { ok: false, code: 'bad_provider' };
    if (!from || config.models[provider] !== from) return { ok: false, code: 'not_the_saved_model' };
    if (!to || to === from || !allowedModel(provider, to)) return { ok: false, code: 'bad_model' };
    const kind = modelKind(provider, from);
    if (!kind || modelKind(provider, to) !== kind) return { ok: false, code: 'other_kind' };
    this._toldRetired = this._toldRetired || new Set();
    const once = `${provider}:${from}`;
    if (this._toldRetired.has(once)) return { ok: false, code: 'already_told' };
    const saved = this.saveConfig({ models: { [provider]: to } });
    if (!saved || saved.ok === false) return { ok: false, code: saved?.code || 'save_failed' };
    this._toldRetired.add(once);
    const notice = { provider, from, to };
    console.warn(`[VoiceBeta] retired model replaced: ${provider} ${from} -> ${to} (saved)`);
    try { this._sendToWindow('voice-beta:model-replaced', notice); } catch { /* no window */ }
    try { if (typeof this.onModelReplaced === 'function') this.onModelReplaced(notice); } catch { /* the log line is enough */ }
    return { ok: true, ...notice };
  }

  /**
   * Roamies plan R16: today's and this month's tokens (and cost where the provider gave it) of the
   * brain in use, from the engine's usage log (services/usage-log.js). Hidden (show: false) while the
   * setting is off, for a local brain and in local-only mode. Never throws.
   */
  tokenUse() {
    let config;
    try { config = this._read(); } catch { return { ok: false, code: 'settings_unreadable' }; }
    if (config.tokensOnHome !== true) return { ok: true, show: false, reason: 'off' };
    if (require('../local-only').enabled()) return { ok: true, show: false, reason: 'local' };
    const mode = this._mode(config);
    const provider = mode === 'cloud' ? 'cloud' : this._provider(config);
    if (!provider || LOCAL_SERVERS.includes(provider)) return { ok: true, show: false, reason: 'local' };
    const documentsDir = this._documentsDir();
    if (!documentsDir && !process.env.JARVIS_DATA_DIR) return { ok: false, code: 'no_documents' };
    const totals = require('../usage-log').tokenTotals({ documentsDir, provider });
    if (!totals.ok) return totals;
    return { ok: true, show: true, provider, today: totals.today, month: totals.month };
  }

  _documentsDir() {
    if (typeof this.documentsDir === 'string') return this.documentsDir;
    try { return require('electron').app.getPath('documents'); } catch { return ''; }
  }

  /** Can this provider be chosen as the brain (or a fallback rung)? */
  _selectable(provider) {
    return this._available.includes(provider) || EXTRA_PROVIDERS.includes(provider);
  }

  // 6 Nov 2026: Jarvis Voice ki alag Settings khatam — sab Settings → AI Engine
  // mein. Wahan Gemini aur OpenRouter ki EK EK key hai (app ki store), is liye
  // ab app wali key PEHLE: jo key screen par dikhti hai wahi chalti hai. Beta ki
  // purani apni key sirf tab jab app mein key hi na ho (warna purana setup
  // toot jata); AI Engine se key save hote hi wo bhi mita di jati hai.

  /** Wo Gemini key jo waqai chalegi: app (AI Engine) wali, warna Beta ki purani. */
  _geminiKey(config) {
    let appKey = '';
    try { appKey = cleanKey(this._getAppGeminiKey()); } catch { appKey = ''; }
    if (appKey) return { key: appKey, source: 'jarvis' };
    return config.keys.gemini ? { key: config.keys.gemini, source: 'beta' } : { key: '', source: null };
  }

  /** Wo OpenRouter key jo waqai chalegi: app (AI Engine) wali, warna Beta ki purani. */
  _openRouterKey(config) {
    let appKey = '';
    try { appKey = cleanKey(this._getAppOpenRouterKey()); } catch { appKey = ''; }
    if (appKey) return { key: appKey, source: 'jarvis' };
    return config.keys.openrouter ? { key: config.keys.openrouter, source: 'beta' } : { key: '', source: null };
  }

  /**
   * Screen control (the brain's screen hands). QA-INV-06 (23 Dec 2026): OFF unless the user turned it on
   * (Settings > Interface > Screen control saves `screen: 'claude'`). A choice saved before keeps working:
   * 'claude', and the old 'uitars' (the aim is always Claude's own since 14 Oct 2026), stay on; 'off' and
   * never chosen (null) are off. The hands still go only to a brain that can use them (_enginePayload).
   */
  _aim(config = null) {
    let stored = null;
    try { stored = (config || this._read()).screen; } catch { stored = null; }
    return stored === 'claude' || stored === 'uitars' ? 'claude' : 'off';
  }

  /**
   * Dimagh ka provider: user ka chuna hua (agar abhi chalta ho); na chuna ho to
   * Claude ki key ho to Claude, warna Gemini (muft key — zyada tar users isi par).
   * Sirf Claude chalta ho to hamesha Claude.
   */
  _provider(config) {
    if (config.provider && this._selectable(config.provider)) return config.provider;
    if (this._available.includes('anthropic') && (config.keys.anthropic || this._available.length === 1)) return 'anthropic';
    return this._available.includes('gemini') ? 'gemini' : this._available[0];
  }

  _brainKey(config, provider) {
    if (provider === 'gemini') return this._geminiKey(config).key;
    if (provider === 'openrouter') return this._openRouterKey(config).key;
    // Ollama takes no key: what it needs is its server address.
    if (provider === 'ollama') return config.ollamaUrl || '';
    return config.keys[provider] || '';
  }

  /**
   * Ye dimagh kaam bhi karta hai (agent, screen ke haath)? Claude — apni key par,
   * ya OpenRouter par Claude ka model (engine: config.openrouter_claude) — ya Gemini
   * (wohi Claude Code harness, engine ke pul se; engine: config.uses_agent).
   */
  _acts(config, provider) {
    if (provider === 'anthropic' || provider === 'gemini' || provider === 'ollama') return true;
    return provider === 'openrouter' && isOpenRouterClaude(config.models.openrouter);
  }

  /** Jarvis Cloud ka haal (login? plan?). Poochhne mein ghalti ho to "nahi". */
  _cloudState() {
    try {
      const state = this._getCloudState() || {};
      return { signedIn: Boolean(state.signedIn), active: Boolean(state.signedIn && state.active) };
    } catch {
      return { signedIn: false, active: false };
    }
  }

  /**
   * Wo raasta jo waqai chalega: user ka chuna hua; na chuna ho to plan chalta
   * ho to Jarvis Cloud, warna apni keys.
   */
  _mode(config) {
    // Local-only mode (services/local-only.js, L01): never Jarvis Cloud, whatever was chosen.
    if (require('../local-only').enabled()) return 'custom';
    if (config.mode) return config.mode;
    return this._cloudState().active ? 'cloud' : 'custom';
  }

  _missing(config) {
    // Local-only mode: no keys at all; the brain is the user's own Ollama (its address), speech is offline.
    if (require('../local-only').enabled()) return this._provider(config) === 'ollama' && config.ollamaUrl ? [] : ['ollama'];
    // Jarvis Cloud par koi key nahi lagti (login aur plan start() par poochhe jate hain).
    if (this._mode(config) === 'cloud') return [];
    const provider = this._provider(config);
    const missing = [];
    // Offline / auto speech does not need the Gemini key for ears and voice (engine decides).
    if ((config.speech || 'cloud') === 'cloud' && !this._geminiKey(config).key) missing.push('gemini');
    if (!this._brainKey(config, provider) && !missing.includes(provider)) missing.push(provider);
    return missing;
  }

  /** Renderer ke liye settings — is mein koi chabi nahi. */
  /**
   * The saved key a Settings › AI keys row stands for (the same one `getConfig().keys[name]` says
   * is set), or '' when there is none. Only for "Show saved key" (electron/services/key-reveal.js),
   * which asks for it on the user's explicit, confirmed request. Never logged.
   */
  savedKey(name) {
    if (!KEY_NAMES.includes(name)) return '';
    const config = this._read();
    if (name === 'gemini') return this._geminiKey(config).key || '';
    if (name === 'openrouter') return this._openRouterKey(config).key || '';
    return config.keys[name] || '';
  }

  getConfig() {
    const config = this._read();
    const gemini = this._geminiKey(config);
    const missing = this._missing(config);
    const mode = this._mode(config);
    const cloud = this._cloudState();
    const openrouter = this._openRouterKey(config);
    return {
      ok: true,
      mode,
      modeChosen: config.mode !== null,
      voice: config.voice,
      // Screen control: sirf tab kaam aata hai jab dimagh Claude ho (wohi kaam karta hai).
      screen: { aim: this._aim(config), chosen: config.screen !== null },
      cloud,
      keys: {
        gemini: { set: Boolean(gemini.key), hint: hint(gemini.key), source: gemini.source },
        geminiBackup: { set: Boolean(config.keys.geminiBackup), hint: hint(config.keys.geminiBackup) },
        anthropic: { set: Boolean(config.keys.anthropic), hint: hint(config.keys.anthropic) },
        groq: { set: Boolean(config.keys.groq), hint: hint(config.keys.groq) },
        openrouter: { set: Boolean(openrouter.key), hint: hint(openrouter.key), source: openrouter.source },
      },
      provider: this._provider(config),
      // Jo dimagh abhi chalte hain — baqi Settings mein "Coming soon".
      availableProviders: [...this._available],
      models: config.models,
      thinking: config.thinking,
      captions: config.captions,
      stayQuiet: config.stayQuiet,
      askBeforeIrreversible: config.askBeforeIrreversible,
      approvals: config.approvals,
      speech: config.speech,
      offlineEars: config.offlineEars,
      imageModel: config.imageModel,
      speechLanguages: [...config.speechLanguages],
      characterId: config.characterId,
      // Not secret (a LAN address); the key-like `set` mirrors the other providers.
      ollama: { url: config.ollamaUrl, set: Boolean(config.ollamaUrl) },
      fallback: [...config.fallback],
      // Roamies plan R9 / R10 / R11 / R16 (all off / not set by default).
      lite: config.lite === true,
      liteSuggestB: config.liteSuggestB ?? LITE_SUGGEST_DEFAULT_B,
      localVision: { ...(config.localVision || { ollama: 'unset' }) },
      replaceRetired: config.replaceRetired === true,
      tokensOnHome: config.tokensOnHome === true,
      // Plan I10: the strong brain ('' = none) and "meeting summaries on the local brain first".
      strongBrain: config.strongBrain || '',
      summaryLocal: config.summaryLocal === true,
      // Plan I11: read sound files, tables, workbooks and slides attached in the chat box (off by default).
      attachedFiles: config.attachedFiles === true,
      // Roamies plan R4 "Show me how" walkthrough (voice-beta/guide.js): off by default.
      walkthrough: config.walkthrough === true,
      // Free drawing on the screen (voice-beta/draw.js): off by default.
      drawOnScreen: config.drawOnScreen === true,
      // Pointer preview (FREEFALL_AUDIT.md F15, voice-beta/screen.js): off by default.
      pointerPreview: config.pointerPreview === true,
      // Numbered control table (FREEFALL_AUDIT.md F11, voice-beta/element-table.js): off by default.
      elementTable: config.elementTable === true,
      // Plain-text screen lane for a local brain (FREEFALL_AUDIT.md F17, voice-beta/text-lane.js): off by default.
      textLane: config.textLane === true,
      // Freefall F16 Live mode (voice-beta/live.js): the switch, the consent given, and the per-hour estimate.
      ...this._livePublic(config),
      missing,
      // Cloud par "tayyar" = login hai. Plan na ho to screen khud batati hai
      // (cloud.active) aur gateway start() par pakka jawab deta hai.
      ready: mode === 'cloud' ? cloud.signedIn : missing.length === 0,
    };
  }

  /**
   * Settings ka kuch hissa badlo. Jo field na bheji jaye wo waisi rehti hai;
   * chabi ke liye khali string = "hata do".
   */
  saveConfig(patch = {}) {
    const config = this._read();
    if (patch.keys && typeof patch.keys === 'object') {
      for (const name of KEY_NAMES) {
        if (typeof patch.keys[name] === 'string') config.keys[name] = cleanKey(patch.keys[name]);
      }
    }
    if (patch.provider !== undefined) {
      if (!this._selectable(patch.provider)) return { ok: false, code: 'bad_provider' };
      config.provider = patch.provider;
    }
    if (patch.ollamaUrl !== undefined) {
      const url = cleanOllamaUrl(patch.ollamaUrl);
      if (url === null) return { ok: false, code: 'bad_ollama_url' };
      config.ollamaUrl = url;
    }
    if (patch.fallback !== undefined) {
      const fallback = cleanFallback(patch.fallback);
      if (!fallback || fallback.some((provider) => !this._selectable(provider))) return { ok: false, code: 'bad_fallback' };
      config.fallback = fallback;
    }
    // Ollama as the main brain needs its server address (it takes no key). Checked only when this
    // save touches the brain or the address, so an unrelated save never fails on an old file.
    const touchesBrain = patch.provider !== undefined || patch.ollamaUrl !== undefined;
    if (touchesBrain && config.provider === 'ollama' && !config.ollamaUrl) return { ok: false, code: 'ollama_url_missing' };
    // The main brain is never its own spare: drop it from the ladder.
    if (config.provider) config.fallback = config.fallback.filter((name) => name !== config.provider);
    // Plan I10: the strong brain is one of the spare brains, or nothing ('' turns it off).
    if (patch.strongBrain !== undefined) {
      const name = typeof patch.strongBrain === 'string' ? patch.strongBrain.trim().toLowerCase() : null;
      if (name === null || (name && !config.fallback.includes(name))) return { ok: false, code: 'bad_strong_brain' };
      config.strongBrain = name;
    }
    // A brain taken off the ladder (or made the main brain) is no longer the strong one.
    if (config.strongBrain && !config.fallback.includes(config.strongBrain)) config.strongBrain = '';
    if (patch.models && typeof patch.models === 'object') {
      for (const provider of PROVIDERS) {
        if (patch.models[provider] === undefined) continue;
        const model = clean(patch.models[provider], 120);
        if (!allowedModel(provider, model)) return { ok: false, code: 'bad_model' };
        config.models[provider] = model;
      }
    }
    if (patch.thinking !== undefined) {
      if (!THINKING.includes(patch.thinking)) return { ok: false, code: 'bad_thinking' };
      config.thinking = patch.thinking;
    }
    if (patch.mode !== undefined) {
      if (!MODES.includes(patch.mode)) return { ok: false, code: 'bad_mode' };
      config.mode = patch.mode;
    }
    if (patch.voice !== undefined) {
      if (!VOICES.includes(patch.voice)) return { ok: false, code: 'bad_voice' };
      config.voice = patch.voice;
    }
    if (patch.screen !== undefined) {
      if (!AIMS.includes(patch.screen)) return { ok: false, code: 'bad_screen' };
      config.screen = patch.screen;
    }
    if (patch.captions !== undefined) config.captions = Boolean(patch.captions);
    if (patch.stayQuiet !== undefined) {
      if (typeof patch.stayQuiet !== 'boolean') return { ok: false, code: 'bad_stay_quiet' };
      config.stayQuiet = patch.stayQuiet;
    }
    if (patch.offlineEars !== undefined) {
      if (!EARS.includes(patch.offlineEars)) return { ok: false, code: 'bad_offline_ears' };
      config.offlineEars = patch.offlineEars;
    }
    if (patch.speechLanguages !== undefined) {
      if (!validSpeechLanguages(patch.speechLanguages)) return { ok: false, code: 'bad_speech_languages' };
      config.speechLanguages = [...patch.speechLanguages];
    }
    if (patch.imageModel !== undefined) {
      const model = typeof patch.imageModel === 'string' ? patch.imageModel.trim().toLowerCase() : null;
      if (model === null || (model && !IMAGE_MODEL_ID.test(model))) return { ok: false, code: 'bad_image_model' };
      config.imageModel = model;
    }
    if (patch.speech !== undefined) {
      if (!SPEECH.includes(patch.speech)) return { ok: false, code: 'bad_speech' };
      config.speech = patch.speech;
    }
    if (patch.approvals !== undefined) {
      if (!APPROVALS.includes(patch.approvals)) return { ok: false, code: 'bad_approvals' };
      config.approvals = patch.approvals;
    }
    if (patch.askBeforeIrreversible !== undefined) {
      if (typeof patch.askBeforeIrreversible !== 'boolean') return { ok: false, code: 'bad_ask_before_irreversible' };
      config.askBeforeIrreversible = patch.askBeforeIrreversible;
    }
    if (patch.characterId !== undefined) {
      const id = String(patch.characterId || '');
      config.characterId = CHARACTER_ID.test(id) ? id : null;
    }
    // Roamies plan R9 / R10 / R11 / R16, R4 (walkthrough), free drawing on the screen (drawOnScreen), I10 (summaryLocal)
    // and I11 (attachedFiles).
    // Pointer preview (FREEFALL_AUDIT.md F15): pointerPreview. Numbered control table (F11): elementTable.
    // Plain-text screen lane (F17): textLane.
    for (const name of ['lite', 'replaceRetired', 'tokensOnHome', 'walkthrough', 'drawOnScreen', 'summaryLocal', 'attachedFiles', 'pointerPreview', 'elementTable', 'textLane']) {
      if (patch[name] === undefined) continue;
      if (typeof patch[name] !== 'boolean') return { ok: false, code: `bad_${name}` };
      config[name] = patch[name];
    }
    if (patch.liteSuggestB !== undefined) {
      const size = Number(patch.liteSuggestB);
      if (typeof patch.liteSuggestB !== 'number' || !Number.isFinite(size) || size < LITE_SUGGEST_MIN_B || size > LITE_SUGGEST_MAX_B) return { ok: false, code: 'bad_lite_suggest' };
      config.liteSuggestB = Math.round(size * 10) / 10;
    }
    if (patch.localVision !== undefined) {
      if (!patch.localVision || typeof patch.localVision !== 'object') return { ok: false, code: 'bad_local_vision' };
      const vision = { ...(config.localVision || {}) };
      for (const [server, value] of Object.entries(patch.localVision)) {
        if (!LOCAL_SERVERS.includes(server) || !VISION.includes(value)) return { ok: false, code: 'bad_local_vision' };
        vision[server] = value;
      }
      config.localVision = vision;
    }
    // Freefall F16 Live mode (voice-beta/live.js): on only with the consent screen's answer.
    const liveCode = this._liveSave(patch, config);
    if (liveCode) return { ok: false, code: liveCode };
    try {
      keyStore.writeObject(this.configPath, { version: 1, updatedAt: Date.now(), ...config });
    } catch (err) {
      console.error('[VoiceBeta] settings could not be written:', err.message);
      // Remediation S01: a refusal for want of a (protected) key store keeps its own code, so the page can say why.
      return { ok: false, code: err?.code === 'secure_storage_unprotected' || err?.code === 'secure_storage_unavailable' ? err.code : 'save_failed' };
    }
    // Free drawing (voice-beta/draw.js): turned off, a drawing that is up goes now.
    if (patch.drawOnScreen !== undefined) this._drawSwitched(patch.drawOnScreen);
    return this.getConfig();
  }

  _characterPayload(character) {
    // The memory labels each character's conversations with its name (memory/character-names.js).
    try { require('../memory/character-names').noteCharacterName(character?.id, character?.name); } catch { /* labels only */ }
    return {
      id: CHARACTER_ID.test(String(character?.id || '')) ? String(character.id).toLowerCase() : 'custom',
      name: clean(character?.name, 60),
      gender: character?.gender === 'female' ? 'female' : 'male',
      prompt: clean(character?.prompt, MAX_PROMPT_CHARS),
      // Plan R9: the app's own name (Settings > Interface > Assistant name); the engine's prompts use it.
      app_name: this._appName(),
      // Plan A4: what an own character may use (engine skill_perms words); none = no limit.
      ...(characterTools(character?.tools).length ? { tools: characterTools(character.tools) } : {}),
    };
  }

  /** Plan A4: the user's own "never run" phrases (Settings > Safety); the engine refuses them. */
  _blockedPhrases() {
    try {
      return require('../user-blocked').createUserBlocked({ userDataDir: this.userDataDir }).get();
    } catch {
      return [];
    }
  }

  _appName() {
    try {
      return require('../assistant-name').createAssistantName({ userDataDir: this.userDataDir }).get();
    } catch {
      return 'Jarvis';
    }
  }

  /** Renderer ka bheja hua agent wala hissa, saaf kiya hua. Kuch na ho to null. */
  _agentPayload(agent) {
    if (!agent || typeof agent !== 'object') return null;
    // People, each person's own memory: the speaker can change during a conversation, so it starts
    // with nobody's memory text and nobody's notes folder. Memory then comes per turn, from the tools.
    if (this._memoryScope?.active?.()) agent = { ...agent, memory: '', memory_dir: '' };
    // Intelligence plan I1 (off by default): the page sends no memory text, so the memory store's own
    // state card goes in its place (bridges.js `_memoryCard`: '' while its switch is off, and while
    // People is on).
    if (!(typeof agent.memory === 'string' && agent.memory.trim()) && !agent.memory_dir) {
      const card = this._memoryCard(agent);
      if (card) agent = { ...agent, memory: card };
    } else {
      this._card = null; // this conversation has its own memory text: no card, so no notes about one
    }
    // The card is in use (also when it is still empty): what the brain saves now is read by every later
    // conversation, so the engine asks before a save made after outside content (taint.py).
    const cardInUse = Boolean(this._card);
    // Plan S6: tools that cannot work now (mail not connected, no Home Assistant) are not offered.
    let unavailable = new Set();
    try { unavailable = this._unavailableTools?.() || new Set(); } catch { /* offer everything */ }
    // Intelligence plan I2 (off by default): `correct_memory` only while the Memory page's switch is on.
    // People, each person's own memory: the call lands in the store of the person at the screen or of
    // the speaker, and each store has its own switch. The tool is offered only when every one of those
    // that can be told now has it on; with nobody known it is not offered. (The speaker can still change
    // later: the store then refuses in words, as before.)
    let correcting = this._memory;
    if (this._memoryScope?.active?.()) {
      const stores = ['typed', 'voice'].map((channel) => {
        try { const mine = this._memoryScope.workMemory(channel); return mine && mine.ok === true ? mine.store : null; } catch { return null; }
      }).filter(Boolean);
      const on = (store) => { try { return typeof store.correctionsEnabled === 'function' && store.correctionsEnabled() === true; } catch { return false; } };
      correcting = stores.length > 0 && stores.every(on) ? stores[0] : null;
    }
    unavailable = require('../tool-availability').withMemoryTools(unavailable, correcting);
    const tools = (Array.isArray(agent.tools) ? agent.tools : [])
      .filter((tool) => tool && typeof tool === 'object' && TOOL_NAME.test(String(tool.name || '')) && clean(tool.description, 2000))
      .filter((tool) => !unavailable.has(String(tool.name)))
      .slice(0, MAX_AGENT_TOOLS)
      .map((tool) => ({
        name: String(tool.name),
        description: clean(tool.description, 2000),
        parameters: tool.parameters && typeof tool.parameters === 'object' ? tool.parameters : {},
      }));
    const history = (Array.isArray(agent.history) ? agent.history : [])
      .filter((turn) => turn && (turn.role === 'user' || turn.role === 'assistant') && clean(turn.text, MAX_HISTORY_TURN_CHARS))
      .slice(-MAX_HISTORY_TURNS)
      .map((turn) => ({ role: turn.role, text: clean(turn.text, MAX_HISTORY_TURN_CHARS) }));
    const awareness = clean(agent.awareness, MAX_AWARENESS_CHARS);
    // Plan F8: the trims stay, but they are no longer silent: logged, and the page is told.
    const trimmed = [];
    if (typeof agent.memory === 'string' && agent.memory.trim().length > MAX_AGENT_MEMORY_CHARS) trimmed.push('memory');
    if (typeof agent.awareness === 'string' && agent.awareness.trim().length > MAX_AWARENESS_CHARS) trimmed.push('awareness');
    if (trimmed.length) console.warn(`[VoiceBeta] trimmed for this conversation: ${trimmed.map((k) => `${k} (${String(agent[k]).length} > ${k === 'memory' ? MAX_AGENT_MEMORY_CHARS : MAX_AWARENESS_CHARS} chars)`).join(', ')}`);
    this._trimmed = trimmed;
    // Nayi yaadash: SDK ki auto memory ka folder — sirf jab FileMemoryService
    // ka asal folder ho. Na mile to field hi nahi (engine yaadash band rakhta hai).
    const memoryDir = this._memoryDir(agent.memory_dir);
    // Plan F4 (log-only): what is loaded into this conversation's prompt is scanned again, since
    // the brain's own file tools can write memory notes without passing the store.
    try {
      const scan = require('../injection-scan');
      if (typeof agent.memory === 'string') scan.scanAndLog('memory_load', agent.memory);
      if (memoryDir) scan.scanAndLog('memory_index_load', fs.readFileSync(path.join(memoryDir, 'MEMORY.md'), 'utf8').slice(0, 200000), { path: 'MEMORY.md' });
    } catch { /* no index yet */ }
    return {
      tools,
      memory: clean(agent.memory, MAX_AGENT_MEMORY_CHARS),
      ...(cardInUse ? { memory_card: true } : null),
      ...(memoryDir ? { memory_dir: memoryDir } : null),
      user_name: clean(agent.user_name, 60),
      // Awareness band ho to field hi nahi jati (prompt pehle jaisa).
      ...(awareness ? { awareness } : null),
      // Baat-cheet Awareness ne kholi: salaam nahi (engine config.py `greet`).
      ...(agent.greet === false ? { greet: false } : null),
      // Nayi chat par field hi nahi jati (config pehle jaisa).
      ...(history.length > 0 ? { history } : null),
      ...(SESSION_ID.test(String(agent.session || '').toLowerCase()) ? { session: String(agent.session).toLowerCase() } : null),
    };
  }

  /**
   * The fallback ladder for the engine: the saved spare providers that can actually run
   * now (agent brain, key / server set, not the main brain), each with its saved model.
   */
  _fallbackPayload(config, provider) {
    return (config.fallback || [])
      .filter((name) => name !== provider && this._selectable(name) && this._acts(config, name) && this._brainKey(config, name))
      .slice(0, MAX_FALLBACK)
      .map((name) => ({
        provider: name,
        model: config.models[name],
        ...(name === 'ollama' ? { url: config.ollamaUrl } : null),
      }));
  }

  /**
   * User ki skills (Skills card) — dono voices ka Claude dimagh (New ki baat-cheet
   * aur work desk ka kaam) inhein Claude Code ke plugin raaste se parhta hai. Raasta
   * yahin main process mein banta hai (services/skills/library.js), renderer se
   * kabhi nahi. Kuch na ho / ghalti ho to field hi nahi (engine pehle jaisa).
   */
  _skillsPayload() {
    if (!this.skills || typeof this.skills.forEngine !== 'function') return null;
    try {
      const payload = this.skills.forEngine() || null;
      // Plan F5 (flag, off by default): the brain saves skills through the app's checked save and its dialog.
      if (payload && process.env.JARVIS_SKILLS_VIA_APP === '1') payload.saveViaApp = true;
      return payload;
    } catch (err) {
      console.warn('[VoiceBeta] skills could not be prepared:', err?.message || err);
      return null;
    }
  }
}

module.exports = { ConfigPart, modelExtras, routingExtras, modelKind, LITE_SUGGEST_DEFAULT_B };
