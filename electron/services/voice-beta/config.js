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

class ConfigPart {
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
   * Screen par nishana: hamesha Claude ka apna. 14 Oct 2026 se Settings mein
   * Screen control ka chunao nahi (Off / UI-TARS hata) — pehle ka save hua
   * `screen` ab nazar-andaz hota hai. Haath phir bhi sirf us dimagh ko milte
   * hain jo kaam karta hai (neeche _enginePayload).
   */
  _aim() {
    return 'claude';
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
      screen: { aim: this._aim(), chosen: false },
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
      speech: config.speech,
      offlineEars: config.offlineEars,
      imageModel: config.imageModel,
      speechLanguages: [...config.speechLanguages],
      characterId: config.characterId,
      // Not secret (a LAN address); the key-like `set` mirrors the other providers.
      ollama: { url: config.ollamaUrl, set: Boolean(config.ollamaUrl) },
      fallback: [...config.fallback],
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
    if (patch.askBeforeIrreversible !== undefined) {
      if (typeof patch.askBeforeIrreversible !== 'boolean') return { ok: false, code: 'bad_ask_before_irreversible' };
      config.askBeforeIrreversible = patch.askBeforeIrreversible;
    }
    if (patch.characterId !== undefined) {
      const id = String(patch.characterId || '');
      config.characterId = CHARACTER_ID.test(id) ? id : null;
    }
    try {
      keyStore.writeObject(this.configPath, { version: 1, updatedAt: Date.now(), ...config });
    } catch (err) {
      console.error('[VoiceBeta] settings could not be written:', err.message);
      // Remediation S01: a refusal for want of a (protected) key store keeps its own code, so the page can say why.
      return { ok: false, code: err?.code === 'secure_storage_unprotected' || err?.code === 'secure_storage_unavailable' ? err.code : 'save_failed' };
    }
    return this.getConfig();
  }

  _characterPayload(character) {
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
    // Plan S6: tools that cannot work now (mail not connected, no Home Assistant) are not offered.
    let unavailable = new Set();
    try { unavailable = this._unavailableTools?.() || new Set(); } catch { /* offer everything */ }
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
   * aur Classic ka kaam) inhein Claude Code ke plugin raaste se parhta hai. Raasta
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

module.exports = { ConfigPart };
