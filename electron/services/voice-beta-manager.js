'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Owner of the voice engine process (jarvis-voice/server.py). It starts the engine only when asked,
// keeps it warm for a while, hands the conversation settings to it over local HTTP (memory only,
// never a file), stops it, and reads the JSON lines it prints on stdout. This file is the core:
// the remaining methods live in voice-beta/*.js "parts" and are copied onto the prototype below.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');

const voiceRuntime = require('./voice-runtime');
const { killProcessTree } = require('./computer-runtime');
const keyStore = require('./key-store');
const undoKeys = require('./undo-key');
const engineAuth = require('./engine-auth');
const problems = require('./problems');
const { notice } = require('./notice-strings'); // problem and notice titles, English or Bangla
const localOnly = require('./local-only');
const platform = require('../platform');
const { pathKey } = require('../platform/paths');
const { createSupervisor } = require('./supervisor');
const { createApprovalRequests } = require('./approval-requests');
const { cleanSpeechLanguages } = require('./speech-languages');

const vb = require('./voice-beta/shared');
const { quickContext } = require('./voice-beta/identity');
const { elementTablePayload } = require('./voice-beta/element-table');
const { textLanePayload } = require('./voice-beta/text-lane');

// The parts, in the order they are mixed in: [file under voice-beta/, exported class].
const PART_SOURCES = [
  ['config', 'ConfigPart'], ['screen', 'ScreenPart'], ['work', 'WorkPart'], ['visual', 'VisualPart'],
  ['world', 'WorldPart'], ['meeting', 'MeetingPart'], ['identity', 'IdentityPart'],
  ['bridges', 'BridgesPart'], ['providers', 'ProvidersPart'], ['runs', 'RunsPart'], ['files', 'FilesPart'],
  ['guide', 'GuidePart'], ['draw', 'DrawPart'], ['live', 'LivePart'],
];

const { clean } = vb;
const ENGINE_HOST = '127.0.0.1';
// Any single request to the engine (a meeting piece included) is given up after this long.
const REQUEST_TIMEOUT_MS = 20 * 1000;
const OLD_CACHE_WAIT_MS = 60 * 1000;
const WHERE_SUPERVISOR = 'voice-beta-manager.js (engine supervisor)';
const WHERE_PORTAL = 'linux_hands.py (screen sharing portal)';
const CLOUD_CODE_BY_STATUS = { 401: 'cloud_signin', 402: 'cloud_no_plan', 403: 'cloud_signin', 404: 'cloud_not_live', 429: 'cloud_limit' };

// stdout events handed as they are to a part method named _on<Event>.
const TO_PART = new Set([
  'approve', 'board', 'browser', 'chrome', 'connector', 'guide', 'live', 'memory', 'notebook', 'notes', 'phone',
  'pointer', 'run', 'screen', 'self', 'soul', 'task', 'turn', 'visual', 'work', 'world',
]);

const partMethod = (event) => `_on${event.charAt(0).toUpperCase()}${event.slice(1)}`;

function codedError(code, message, fatal = false) {
  const err = new Error(message);
  err.code = code;
  return fatal ? vb.markFatal(err) : err;
}

function addProblem(entry) {
  let list = null;
  try { list = problems.current(); } catch { list = null; }
  if (!list) return;
  try { list.record(entry); } catch { /* the Problems list never breaks the engine */ }
}

// Runs fn; a throw or a rejected promise only becomes a warning.
function safeCall(label, fn) {
  let result;
  try {
    result = fn();
  } catch (err) {
    console.warn(`[VoiceBeta] ${label}:`, err?.message || err);
    return;
  }
  if (result && typeof result.then === 'function') {
    result.catch((err) => console.warn(`[VoiceBeta] ${label}:`, err?.message || err));
  }
}

const oneOf = (allowed, value, otherwise) => (allowed.includes(value) ? value : otherwise);
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const withoutTrailingSlash = (p) => path.resolve(p).replace(/[\\/]+$/, '');
const unrefTimer = (timer) => { if (timer && typeof timer.unref === 'function') timer.unref(); return timer; };

class VoiceBetaManager {
  constructor(opts = {}) {
    const given = (name, fallback) => (typeof opts[name] === 'function' ? opts[name] : fallback);
    const dir = opts.userDataDir;

    // Files.
    this.userDataDir = dir;
    this.configPath = path.join(dir, 'voice_beta.json');
    this.logPath = path.join(dir, 'logs', 'voice-beta.log');

    // What main.js hands in.
    Object.assign(this, {
      _available: opts.availableProviders || vb.AVAILABLE_PROVIDERS,
      _describeRuntime: given('describeRuntime', voiceRuntime.describeRuntime),
      _fetch: given('fetchImpl', (...args) => fetch(...args)),
      _getAppGeminiKey: given('getAppGeminiKey', () => null),
      _getAppOpenRouterKey: given('getAppOpenRouterKey', () => null),
      _getCloudAccess: given('getCloudAccess', async () => ({ ok: false, code: 'cloud_signin' })),
      _getCloudState: given('getCloudState', () => ({ signedIn: false, active: false })),
      _language: given('getLanguage', () => 'auto'),
      _onSecurity: given('onSecurity', null),
      _onTaskHook: given('onTask', null),
      _phoneReady: given('phoneReady', () => false),
      _recordRun: given('recordRun', () => {}),
      _sendToPhone: given('sendToPhone', null),
      isAllowed: given('isAllowed', () => true),
    });
    const runner = (x) => (x && typeof x.run === 'function' ? x : null);
    this._webAgent = runner(opts.webAgent);
    this._chrome = runner(opts.chromeControl);
    this._memory = opts.memory && typeof opts.memory.remember === 'function' ? opts.memory : null;

    // The engine process.
    Object.assign(this, {
      child: null,
      port: null,
      token: null,
      state: 'stopped',
      error: null,
      mainWindow: null,
      overlay: null,
      onNotice: null,
      _starting: null,
      _startAbort: null,
      _shuttingDown: false,
      _idleTimer: null,
      _legacySweep: null,
      _stderrTail: [],
      _brainHealth: null,
      _modelResolved: null,
      _lastCharacter: null,
      _trimmed: [],
    });

    // Conversations and the work that rides on the engine.
    this._session = null;
    this._classicLive = false;
    this._screen = null;
    this._screenRuns = 0;
    this._workCloud = null;
    this._tasks = new Map();
    this._workTasks = new Map();
    this._routineWaiters = new Map();
    this._worldRuns = new Set();
    this._visualRuns = new Set();
    this._soulRuns = new Set();
    this._approvals = createApprovalRequests();

    // Set later through the setters or by main.js.
    for (const field of [
      'fileMemory', 'skills', 'connectors', 'notesFolder', 'selfAwareness', 'listenMode', 'onSpeaker',
      'onIdentityQuick', 'onEngineStart', 'meetingSpeakers', '_memoryScope', '_boards', '_addons',
      '_workspaceBridge', '_workspaceSides', '_unavailableTools',
    ]) this[field] = null;

    if (this._memory && typeof this._memory.on === 'function') {
      this._memory.on('changed', (info) => safeCall('memory card', () => this._memoryCardChanged(info)));
    }

    this._supervisor = createSupervisor({
      name: 'voice-engine',
      log: (line) => console.log(line),
      start: () => this._restartEngine(),
      onChange: (status) => {
        if (status.state === 'failed') this._noteGaveUp(status);
      },
    });

    this._liveWatchLocalOnly();
  }

  _noteGaveUp(status) {
    const lastExit = status.lastError || `code ${status.lastExitCode}`;
    addProblem({
      kind: 'failed',
      source: 'engine',
      where: WHERE_SUPERVISOR,
      title: notice('engine.gaveUp.title'),
      detail: `Last exit: ${lastExit}. Restarts tried: ${status.restarts}. ${this._tail()}`.trim(),
    });
  }

  // ── setters (main.js) ────────────────────────────────────────────────────

  setAddons(addons) { this._addons = addons ? addons : null; }

  setBoards(service) { this._boards = runnable(service) ? service : null; }

  setConnectors(service) { this.connectors = servesEngine(service) ? service : null; }

  setFileMemory(service) { this.fileMemory = service ? service : null; }

  setListenMode(getMode) { this.listenMode = typeof getMode === 'function' ? getMode : null; }

  setMemoryScope(scope) { this._memoryScope = scope && typeof scope.active === 'function' ? scope : null; }

  setNotes(service) { this.notesFolder = servesEngine(service) ? service : null; }

  setOverlay(overlay) { this.overlay = overlay ? overlay : null; }

  setSelf(service) { this.selfAwareness = servesEngine(service) ? service : null; }

  setSkills(library) { this.skills = library ? library : null; }

  setToolAvailability(fn) { this._unavailableTools = typeof fn === 'function' ? fn : null; }

  setWindow(win) { this.mainWindow = win ? win : null; }

  setWorkspaceBridge(bridge, sides) {
    this._workspaceSides = typeof sides === 'function' ? sides : null;
    this._workspaceBridge = runnable(bridge) ? bridge : null;
  }

  // ── readers ──────────────────────────────────────────────────────────────

  inConversation() {
    return Boolean(this._session || this._classicLive);
  }

  getStatus() {
    const running = this.child !== null && this.child !== undefined;
    return { ok: true, running, state: this.state, error: this.error, identityGate: this.identityGateStatus() };
  }

  getSupervisorStatus() {
    return this._supervisor.status();
  }

  // The real port and token, for main's header step only.
  engineAuth() {
    const usable = Boolean(this.child && this.port && this.token);
    if (usable) return { port: this.port, token: this.token };
    return { port: null, token: null };
  }

  brainHealth() {
    if (!this.child) return null;
    const last = this._brainHealth;
    return last ? { at: last.at, providers: last.providers } : null;
  }

  modelResolved() {
    const last = this._modelResolved;
    if (!this.child || !last || last.child !== this.child) return null;
    const { at, provider, wanted, using } = last;
    return { at, provider, wanted, using };
  }

  lastCharacter() {
    return this._lastCharacter ? this._lastCharacter : null;
  }

  _listen() {
    let mode;
    try { mode = this.listenMode ? this.listenMode() : null; } catch { mode = null; }
    return mode === 'ptt' ? 'ptt' : 'conversation';
  }

  // A notes folder reaches the engine only when it is the file-memory folder in use right now.
  _memoryDir(requested) {
    const asked = clean(requested, 1024);
    if (!asked) return '';
    const fm = this.fileMemory;
    if (!fm || typeof fm.folder !== 'function') return '';
    let inUse = '';
    try { inUse = String(fm.folder() || ''); } catch { inUse = ''; }
    if (!inUse) return '';
    const resolved = withoutTrailingSlash(asked);
    const same = pathKey(resolved) === pathKey(withoutTrailingSlash(inUse));
    return same ? `${resolved}${path.sep}` : '';
  }

  // ── the saved settings file (encrypted) ─────────────────────────────────

  _read() {
    const saved = keyStore.readObject(this.configPath) || {};
    const savedKeys = asObject(saved.keys);
    const savedModels = asObject(saved.models);

    const keys = Object.fromEntries(vb.KEY_NAMES.map((name) => [name, vb.cleanKey(savedKeys[name])]));
    const models = {};
    vb.PROVIDERS.forEach((provider) => {
      const chosen = clean(savedModels[provider], 120);
      models[provider] = chosen && vb.allowedModel(provider, chosen) ? chosen : vb.DEFAULT_MODELS[provider];
    });
    const legacyAsk = saved.askBeforeIrreversible === true;
    const flag = (name) => saved[name] === true;

    const config = {
      keys,
      models,
      approvals: oneOf(vb.APPROVALS, saved.approvals, legacyAsk ? 'ask' : 'full-trust'),
      askBeforeIrreversible: legacyAsk,
      captions: saved.captions !== false,
      characterId: vb.CHARACTER_ID.test(String(saved.characterId || '')) ? saved.characterId : null,
      fallback: vb.cleanFallback(saved.fallback) || [],
      imageModel: vb.IMAGE_MODEL_ID.test(String(saved.imageModel || '')) ? saved.imageModel : '',
      mode: oneOf(vb.MODES, saved.mode, null),
      offlineEars: oneOf(vb.EARS, saved.offlineEars, 'base'),
      ollamaUrl: vb.cleanOllamaUrl(saved.ollamaUrl) || '',
      provider: oneOf(vb.PROVIDERS, saved.provider, null),
      screen: oneOf(vb.AIMS, saved.screen, null),
      speech: oneOf(vb.SPEECH, saved.speech, 'cloud'),
      speechLanguages: cleanSpeechLanguages(saved.speechLanguages) || [],
      stayQuiet: flag('stayQuiet'),
      thinking: oneOf(vb.THINKING, saved.thinking, 'low'),
      voice: oneOf(vb.VOICES, saved.voice, 'live'),
    };
    Object.assign(config, this._modelExtras(saved));
    for (const name of ['walkthrough', 'drawOnScreen', 'pointerPreview']) config[name] = flag(name);
    Object.assign(config, this._liveStored(saved));
    config.elementTable = flag('elementTable');
    config.textLane = flag('textLane');
    config.windowSwitch = flag('windowSwitch');
    return config;
  }

  // ── what a conversation tells the engine ────────────────────────────────

  _clipEars(config, cloud) {
    if (this._listen() !== 'ptt') return false;
    const env = String(process.env.JARVIS_VOICE_PTT_CLIP ?? '').trim();
    if (env === '0') return false;
    return cloud ? cloud.transcribe === true : Boolean(this._geminiKey(config).key);
  }

  _enginePayloadFields(config, character, cloud, agent) {
    // Fields both kinds of session carry.
    const base = {
      approvals_mode: config.approvals,
      approve_irreversible: config.askBeforeIrreversible === true && config.approvals === 'ask',
      blocked_commands: this._blockedPhrases(),
      extra_languages: (config.speechLanguages || []).slice(),
      language: this._language(),
      listen: this._listen(),
      offline_ears: config.offlineEars || 'base',
      phone: this._phoneOn(),
      speech: config.speech || 'cloud',
      stay_quiet: config.stayQuiet === true,
      character: this._characterPayload(character),
    };
    const optional = {};
    const skills = this._skillsPayload();
    const connectors = this._connectorsPayload();
    if (agent) optional.agent = agent;
    if (skills) optional.skills = skills;
    if (connectors) optional.connectors = connectors;

    if (cloud) {
      // Jarvis Cloud: the gateway holds the brain; no provider key leaves the PC.
      const handsFor = cloud.brain_provider === 'anthropic' ? this._aim(config) : 'off';
      return Object.assign({ mode: 'cloud', cloud }, base, {
        brain: { thinking: config.thinking },
        screen: { aim: handsFor },
        clip: this._clipEars(config, cloud),
      }, optional);
    }

    const provider = this._provider(config);
    const ladder = this._fallbackPayload(config, provider);
    const brainsUsed = new Set(ladder.map((step) => step.provider).concat(provider));
    const onlyIfUsed = (name, value) => (brainsUsed.has(name) ? value : '');
    const liveKey = this._geminiKey(config).key;
    const handsOk = this._acts(config, provider) && (provider === 'ollama' ? config.textLane === true : true);

    const brain = { provider, thinking: config.thinking, model: config.models[provider] };
    if (provider === 'ollama') brain.url = config.ollamaUrl;
    const payload = Object.assign({ mode: 'custom', voice: config.voice, brain }, base, {
      // The live voice itself is Gemini, so that key goes whatever brain answers; its spare only beside it.
      keys: {
        anthropic: onlyIfUsed('anthropic', config.keys.anthropic),
        gemini: liveKey,
        gemini_backup: liveKey ? (config.keys.geminiBackup || '') : '',
        groq: onlyIfUsed('groq', config.keys.groq),
        openrouter: onlyIfUsed('openrouter', this._openRouterKey(config).key),
      },
      screen: { aim: handsOk ? this._aim(config) : 'off' },
      clip: this._clipEars(config, null),
      images: { model: config.imageModel || '' },
    }, optional);
    if (ladder.length > 0) payload.fallback = ladder;
    return payload;
  }

  _enginePayload(config, character, cloud = null, agent = null) {
    let payload = this._enginePayloadFields(config, character, cloud, agent);
    if (localOnly.enabled()) payload.local_only = true;
    const notes = this._notesPayload();
    if (notes) payload.notes = notes;
    if (this._selfOn()) payload.self = true;

    const ch = payload.character;
    if (ch && typeof ch === 'object') {
      this._lastCharacter = { id: clean(ch.id, 80), name: clean(ch.name, 60), description: clean(ch.prompt, 600) };
    } else {
      this._lastCharacter = null;
    }

    // Each layer may add its own block; the first listed is applied first.
    const layers = [
      (p) => this._modelExtrasPayload(p, config),
      (p) => this._walkthroughPayload(p, config),
      (p) => this._drawPayload(p, config),
      (p) => this._pointerPreviewPayload(p, config),
      (p) => elementTablePayload(p, config),
      (p) => textLanePayload(p, config),
      // Its own permission: also while screen control is off.
      (p) => (config.windowSwitch === true ? { ...p, screen: { ...p.screen, windows: true } } : p),
      (p) => this._livePayload(p, config),
    ];
    payload = layers.reduce((acc, layer) => layer(acc), payload);
    return payload;
  }

  // ── Jarvis Cloud gateway ────────────────────────────────────────────────

  async _openCloudSession(config) {
    let access;
    try {
      access = await this._getCloudAccess();
    } catch (err) {
      return { ok: false, code: 'cloud_unavailable', message: err?.message || String(err) };
    }
    const usable = access && access.ok && access.gateway && access.token;
    if (!usable) return { ok: false, code: (access && access.code) || 'cloud_signin' };

    const httpBase = String(access.gateway).replace(/^ws(s?):/i, 'http$1:').replace(/\/+$/, '');
    const reply = await this._askGateway(httpBase, access.token);
    if (reply.error) return { ok: false, code: 'cloud_unavailable', message: reply.error };

    const body = asObject(reply.body);
    if (reply.status !== 200) {
      const code = CLOUD_CODE_BY_STATUS[reply.status] || 'cloud_unavailable';
      const resets = asObject(body.error).resets_at;
      const message = code === 'cloud_limit' && resets ? `resets_at=${resets}` : '';
      return { ok: false, code, message };
    }

    const brain = asObject(body.brain);
    const brainModel = clean(brain.model, 120);
    if (!vb.MODEL_ID.test(brainModel)) {
      return { ok: false, code: 'cloud_unavailable', message: 'the gateway did not name a model' };
    }
    const cloud = {
      url: httpBase,
      token: access.token,
      brain_model: brainModel,
      brain_provider: brain.provider === 'anthropic' ? 'anthropic' : 'openai',
      reasoning: clean(asObject(brain.reasoning)[config.thinking], 20),
      purpose: clean(brain.purpose, 40) || 'voice_beta_brain',
    };
    if (vb.MODEL_ID.test(clean(asObject(body.transcribe).model, 120))) cloud.transcribe = true;
    return { ok: true, cloud };
  }

  // One POST to the gateway's session route. Never throws: { status, body } or { error }.
  async _askGateway(httpBase, bearer) {
    const controller = new AbortController();
    const timer = unrefTimer(setTimeout(() => controller.abort(), vb.GATEWAY_TIMEOUT_MS));
    try {
      const res = await this._fetch(`${httpBase}/v1/voice-beta/session`, {
        method: 'POST',
        signal: controller.signal,
        // The edge refuses a POST with no body, so an empty JSON object is sent.
        body: '{}',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      });
      let body;
      try { body = await res.json(); } catch { body = {}; }
      return { status: res.status, body };
    } catch (err) {
      return { error: err?.message || String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  // ── the engine process ──────────────────────────────────────────────────

  _ensureEngine() {
    if (this.state === 'ready' && this.child) return Promise.resolve();
    if (this._starting) return this._starting;
    const pending = this._spawn();
    this._starting = pending;
    const forget = () => { if (this._starting === pending) this._starting = null; };
    pending.then(forget, forget);
    return pending;
  }

  // The engine's environment: launch env plus PATH, folders, feature flags, add-ons, People stage, undo key.
  _engineEnv(launchEnv) {
    let env = Object.assign({}, launchEnv);
    if (platform.current().os !== 'windows') {
      try { env = Object.assign(env, require('../platform/shell-env').loginEnv(env)); } catch { /* the PATH we have */ }
    }
    const memoryRoot = this.fileMemory ? this.fileMemory.rootDir : null;
    if (typeof memoryRoot === 'string' && path.isAbsolute(memoryRoot)) env.JARVIS_VOICE_MEMORY_ROOT = memoryRoot;
    require('./download-folders').addDownloadFolders(env, { userDataDir: this.userDataDir });

    let boards = false;
    try { boards = Boolean(this._boards && typeof this._boards.isEnabled === 'function' && this._boards.isEnabled()); } catch { boards = false; }
    let sides = {};
    if (this._workspaceBridge && this._workspaceSides) {
      try { sides = asObject(this._workspaceSides()); } catch { sides = {}; }
    }
    const switches = {
      JARVIS_VOICE_MEMORY: Boolean(this._memory),
      JARVIS_VOICE_BOARDS: boards,
      JARVIS_VOICE_CHROME: Boolean(this._chrome),
      JARVIS_VOICE_BROWSER: Boolean(this._webAgent),
      JARVIS_VOICE_WORKSPACES: Boolean(sides.workspaces),
      JARVIS_VOICE_JBROWSER: Boolean(sides.workspaces && sides.browser),
      JARVIS_VOICE_GEOMAP: Boolean(sides.workspaces && sides.geo),
    };
    for (const [name, on] of Object.entries(switches)) if (on) env[name] = '1';

    const addons = this._addons;
    if (addons && typeof addons.engineEnv === 'function') {
      try {
        Object.assign(env, addons.engineEnv(env));
      } catch (err) {
        console.warn('[VoiceBeta] add-ons:', err?.message || err);
      }
    }
    env.JARVIS_IDENTITY_GATE = this.identityStartStage();
    const undoKey = undoKeys.undoKey(this.userDataDir);
    if (undoKey) env[undoKeys.ENV] = undoKey;
    return env;
  }

  _spawn() {
    const runtime = this._describeRuntime() || {};
    if (!runtime.ok) {
      const missing = Array.isArray(runtime.missing) ? runtime.missing : [];
      console.warn(`[VoiceBeta] runtime not found: ${missing.join(' | ')}`);
      const err = codedError('runtime_missing', missing.join(' '), true);
      this._setState('error', { code: err.code, message: err.message });
      return Promise.reject(err);
    }

    try { fs.mkdirSync(path.dirname(this.logPath), { recursive: true }); } catch { /* the engine logs to stderr too */ }
    // A new secret every start; the engine checks it on every request.
    const token = crypto.randomBytes(32).toString('hex');
    const launch = vb.engineLaunch({
      token,
      runtime,
      logPath: this.logPath,
      parentPid: process.pid,
      baseEnv: process.env,
      userDataDir: this.userDataDir,
    });
    const env = this._engineEnv(launch.env);
    this._identityEngineStarts();

    this.token = token;
    this.port = null;
    this._stderrTail = [];
    this._setState('starting');
    const bytecode = launch.shipped ? "installer's .pyc" : '.pyc in the data folder';
    const launcherNote = runtime.launchMode === 'launcher' ? ', venv straight from the bundled Python' : '';
    console.log(`[VoiceBeta] engine starting (${bytecode}${launcherNote}): ${runtime.python}`);

    return new Promise((resolve, reject) => {
      const run = { child: null, done: false, ready: false, timer: null };

      const finish = () => {
        run.done = true;
        clearTimeout(run.timer);
        if (this._startAbort === fail) this._startAbort = null;
      };
      const fail = (code, message, fatal = false) => {
        if (run.done) return;
        finish();
        const ownsState = !run.child || this.child === run.child;
        if (ownsState) {
          if (run.child) {
            const gone = run.child;
            this.child = null;
            this.port = null;
            this.token = null;
            killProcessTree(gone.pid);
          }
          this._setState('error', { code, message });
        }
        reject(codedError(code, message, fatal));
      };
      this._startAbort = fail;

      let child;
      try {
        child = spawn(runtime.python, launch.args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          // The data folder, never the install folder (an update renames that one).
          cwd: this.userDataDir,
          env,
        });
      } catch (err) {
        fail('engine_failed', `Engine could not start: ${err?.message || err}`);
        return;
      }
      run.child = child;
      this.child = child;
      run.timer = unrefTimer(setTimeout(() => {
        const secs = Math.round(vb.START_TIMEOUT_MS / 1000);
        fail('engine_timeout', `Engine was not ready in ${secs} s. ${this._tail()}`.trim());
      }, vb.START_TIMEOUT_MS));

      const lines = readline.createInterface({ input: child.stdout });
      lines.on('line', (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (!message || typeof message !== 'object' || typeof message.event !== 'string') return;
        if (message.event === 'ready' && Number.isInteger(message.port)) {
          if (run.done || this.child !== child) return;
          finish();
          run.ready = true;
          this.port = message.port;
          console.log(`[VoiceBeta] engine ready — port ${message.port}, pipecat ${message.pipecat}`);
          this._setState('ready');
          this._supervisor.started();
          if (launch.shipped) this._scheduleLegacyCacheSweep(runtime);
          // A fresh engine knows none of the People settings: they go to it again.
          if (this._speakerWanted) void this._pushSpeakerSwitch();
          if (this._identityGate) void this._syncIdentityGate();
          if (this._speakerState?.on) void this._pushSpeakerState();
          resolve();
          return;
        }
        if (message.event === 'fatal') {
          fail('engine_failed', message.message || message.code || 'engine fatal', true);
          return;
        }
        if (this.child !== child) return;
        if (message.event === 'draw') {
          safeCall('draw', () => this._onDraw(message));
          return;
        }
        if (message.event === 'self_fact') {
          // A fact about the app itself goes to the self-awareness reader (only while this run is current).
          if (this.child === child) this._onSelfFact(message);
          return;
        }
        if (message.event === 'workspace') {
          safeCall('workspace', () => this._bridgeEvent('workspace', '_onWorkspace', message));
          return;
        }
        this._engineLine(message, child);
      });

      const readError = problems.createEngineLineReader(addProblem);
      readline.createInterface({ input: child.stderr }).on('line', (line) => {
        readError(line);
        if (!line.trim()) return;
        const tail = this._stderrTail;
        tail.push(line);
        while (tail.length > vb.STDERR_TAIL_LINES) tail.shift();
      });

      child.on('error', (err) => fail('engine_failed', err?.message || String(err)));
      child.on('exit', (code, signal) => this._childExited(child, run, fail, code, signal));
    });
  }

  _childExited(child, run, fail, code, signal) {
    const wasCurrent = this.child === child;
    const label = code ?? signal;
    if (!run.ready) {
      fail('engine_failed', `Engine stopped right after starting (code ${label}). ${this._tail()}`.trim());
      if (wasCurrent) this._engineGone();
      return;
    }
    if (!wasCurrent) return;
    this.child = null;
    this.port = null;
    this.token = null;
    this._engineGone();
    if (this._shuttingDown) return;
    const message = `Engine stopped (code ${label}). ${this._tail()}`.trim();
    console.warn(`[VoiceBeta] ${message}`);
    this._setState('error', { code: 'engine_exited', message });
    this._engineDied(code);
  }

  // stdout events other than ready / fatal / draw / self_fact / workspace, from the current engine.
  _engineLine(message, child) {
    const kind = message.event;
    if (TO_PART.has(kind)) {
      safeCall(kind, () => this._bridgeEvent(kind, partMethod(kind), message));
      return;
    }
    if (kind === 'identity_ask') {
      safeCall('identity', () => this._answerIdentity(message));
    } else if (message.event === 'identity_quick') {
      if (typeof this.onIdentityQuick === 'function') {
        try { this.onIdentityQuick(quickContext(message)); } catch { /* the quick gate is optional */ }
      }
    } else if (kind === 'speaker') {
      // A voice print stays in main: not logged, not sent to any window.
      if (typeof this.onSpeaker === 'function') {
        try { this.onSpeaker(message); } catch { /* optional hook */ }
      }
    } else if (kind === 'model_resolved') {
      this._noteModelResolved(message, child);
    } else if (kind === 'model_missing') {
      safeCall('model_missing', () => this._onModelMissing(message));
    } else if (kind === 'screen_share') {
      safeCall('screen_share', () => this._onScreenShare(message));
    } else if (kind === 'brain_health') {
      const providers = asObject(message.providers);
      this._brainHealth = { at: Date.now(), providers };
      this._sendToWindow('voice-beta:brain-health', { changed: clean(message.changed, 80), state: clean(message.state, 20), providers });
    } else if (kind === 'security') {
      this._auditLine(message);
    }
  }

  _noteModelResolved(message, child) {
    const provider = clean(message.provider, 20);
    const wanted = clean(message.wanted, 120);
    const using = clean(message.using, 120);
    console.warn(`[VoiceBeta] model ${wanted} -> ${using} (${provider})`);
    this._modelResolved = { at: Date.now(), child, provider, wanted, using };
    this._sendToWindow('voice-beta:model-resolved', { provider, wanted, using });
  }

  _auditLine(message) {
    const known = ['tool_denied', 'command_blocked', 'approval', 'workspace_tool'].includes(message.kind);
    if (!known || typeof this._onSecurity !== 'function') return;
    const { event, kind, ...fields } = message;
    void event;
    if (Object.prototype.hasOwnProperty.call(fields, 'cid')) fields.cid = vb.cidOf(message);
    let line = `[VoiceBeta] security ${kind}`;
    if (fields.tool) line += ` tool=${clean(fields.tool, 64)}`;
    if (fields.cid) line += ` cid=${fields.cid}`;
    console.warn(line);
    try { this._onSecurity(kind, { source: 'engine', ...fields }); } catch { /* the audit hook is optional */ }
  }

  // An engine that went away takes its open work, questions and screen signs with it.
  _engineGone() {
    // Live first: the screen task of a Live run is ended by Live itself.
    this._windDown([
      ['_liveEnded', 'engine_stopped'],
      ['_endScreen', 'stopped'],
      ['_overlayEvent', { event: 'pointer_clear' }],
      ['_failOpenWork', 'The engine stopped before the work finished.'],
      ['_failOpenVisuals'], ['_failOpenWorlds'], ['_failOpenSouls'], ['_endOpenTasks'],
      ['_closeBrowser', 'engine_stopped'],
    ]);
    safeCall('approvals', () => {
      this._approvals.clear();
      this._sendApprovalClosed(null);
    });
    const waiting = this._localAsks ? Array.from(this._localAsks.values()) : [];
    for (const answer of waiting) safeCall('approvals', () => answer(false));
  }

  // Calls [method, ...args] pairs in turn; one failing never skips the rest.
  _windDown(calls) {
    for (const [method, ...args] of calls) safeCall(method, () => this[method](...args));
  }

  _engineDied(code) {
    const decision = this._supervisor.exited({ code });
    if (decision && decision.action === 'restart') {
      const wait = Math.round(decision.delayMs / 1000);
      addProblem({
        kind: 'failed',
        source: 'engine',
        where: WHERE_SUPERVISOR,
        title: notice('engine.restarting.title'),
        detail: `Exit code ${code}; restart in ${wait} s. ${this._tail()}`.trim(),
      });
    }
    return decision;
  }

  async _restartEngine() {
    if (this._shuttingDown) return;
    await this._ensureEngine();
    if (!this._session) this._scheduleIdleStop();
  }

  _onScreenShare(message = {}) {
    const body = clean(message.message, 300) || notice('screenShare.stopped.default');
    const reason = clean(message.reason, 80) || 'unknown';
    const desktopSaid = clean(message.detail, 200);
    console.warn(`[VoiceBeta] screen sharing ${clean(message.state, 20) || 'stopped'} (${reason})`);
    let detail = `reason: ${reason}`;
    if (desktopSaid) detail += `; the desktop said: ${desktopSaid}`;
    addProblem({ kind: 'failed', source: 'tool', where: WHERE_PORTAL, title: notice('screenShare.stopped.problem', { body }), detail });
    // Only a notice: the desktop's own question is for the user to answer, never this code.
    if (typeof this.onNotice !== 'function') return;
    try { this.onNotice({ key: 'screen-share-stopped', title: notice('screenShare.stopped.title'), body }); } catch { /* optional */ }
  }

  _tail() {
    const recent = this._stderrTail.slice(-vb.STDERR_REPORT_LINES).join('\n');
    const text = recent.length > vb.STDERR_REPORT_CHARS ? recent.slice(-vb.STDERR_REPORT_CHARS) : recent;
    return text ? `Last lines:\n${text}` : '';
  }

  _setState(state, error = null) {
    Object.assign(this, { state, error });
    this._sendToWindow('voice-beta:state', { state, error });
  }

  _sendToWindow(channel, payload) {
    const win = this.mainWindow;
    if (!win) return;
    try {
      if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
      win.webContents.send(channel, payload);
    } catch { /* the window is closing */ }
  }

  // ── HTTP to the engine (loopback only; the token header on every call) ──

  async _request(method, route, body, timeoutMs = REQUEST_TIMEOUT_MS) {
    const { child, port, token } = this;
    if (!child || !port || !token) throw codedError('engine_stopped', 'Engine is not running.');
    const controller = new AbortController();
    const timer = unrefTimer(setTimeout(() => controller.abort(), timeoutMs));
    const init = { method, signal: controller.signal, headers: { 'content-type': 'application/json' } };
    init.headers[engineAuth.TOKEN_HEADER] = token;
    if (body !== undefined) init.body = JSON.stringify(body);
    try {
      const res = await this._fetch(`http://${ENGINE_HOST}:${port}${route}`, init);
      const raw = await res.text();
      let data = {};
      try { data = asObject(JSON.parse(raw)); } catch { data = {}; }
      return { status: res.status, data };
    } catch (err) {
      throw codedError('engine_unreachable', err?.message || String(err));
    } finally {
      clearTimeout(timer);
    }
  }

  // ── conversation lifecycle ──────────────────────────────────────────────

  async start({ character, agent, startedAt } = {}) {
    this._memoryUserActive();
    this._cancelIdleStop();
    const config = this._read();
    const missing = this._missing(config);
    try {
      const t0 = Date.now();
      await this._ensureEngine();
      const engineWaitMs = Date.now() - t0;
      const hasPrompt = Boolean(clean(character && character.prompt, vb.MAX_PROMPT_CHARS));
      // No prompt: the page only warmed the engine up (the user began to type).
      if (!hasPrompt && !this.inConversation()) this._scheduleIdleStop(vb.WORK_KEEP_WARM_MS);

      let cloud = null;
      let gatewayMs;
      if (hasPrompt && this._mode(config) === 'cloud') {
        const t1 = Date.now();
        const opened = await this._openCloudSession(config);
        gatewayMs = Date.now() - t1;
        if (!opened.ok) return { ok: false, code: opened.code, message: opened.message || '', missing };
        cloud = opened.cloud;
      }

      const payload = this._enginePayload(config, character, cloud, this._agentPayload(agent));
      let agentOn = false;
      if (hasPrompt) {
        payload.timing = vb.startTiming({ startedAt, engineWaitMs, gatewayMs });
        this._memoryBusy(true);
        const answer = await this._request('POST', '/beta/config', payload);
        const data = asObject(answer && answer.data);
        if (answer.status !== 200) return { ok: false, code: data.code || 'config_rejected', message: data.message || '' };
        agentOn = asObject(asObject(data.config).agent).on === true;
        if (this.notesFolder) safeCall('notes', () => this.pushNotes());
        this._session = this._newSession(cloud, config, agent);
      }

      const reply = {
        ok: true,
        missing,
        agent: agentOn,
        clip: hasPrompt && payload.clip === true,
        url: `http://${ENGINE_HOST}:${this.port}`,
        token: engineAuth.pageToken(this.token),
      };
      if (Array.isArray(this._trimmed) && this._trimmed.length > 0) reply.trimmed = this._trimmed.slice();
      return reply;
    } catch (err) {
      return { ok: false, code: (err && err.code) || 'engine_failed', message: err?.message || String(err), missing };
    }
  }

  _newSession(cloud, config, agent) {
    const session = cloud ? { mode: 'cloud', provider: null } : { mode: 'custom', provider: this._provider(config) };
    const chatId = String((agent && agent.chat) ?? '').trim();
    if (chatId && vb.RUN_CHAT.test(chatId)) session.chat = chatId;
    return session;
  }

  async hangup() {
    this._memoryBusy(false);
    if (this._session && Object.prototype.hasOwnProperty.call(this._session, 'chat')) {
      const kept = { ...this._session };
      delete kept.chat;
      this._session = kept;
    }
    this._endScreen('stopped');
    if (this.state === 'ready' && this.child) {
      try { await this._request('POST', '/beta/hangup'); } catch { /* the engine closes it anyway */ }
    }
    return { ok: true };
  }

  async leave() {
    this._memoryBusy(false);
    this._endScreen('stopped');
    this._session = null;
    if (!this.child) return { ok: true };
    // The engine drops the keys it held in memory for the conversation.
    if (this.state === 'ready') {
      try { await this._request('POST', '/beta/forget'); } catch { /* they go with the process */ }
    }
    this._scheduleIdleStop();
    return { ok: true };
  }

  _runsOpen() {
    return this._workTasks.size + this._visualRuns.size + this._worldRuns.size + this._soulRuns.size > 0;
  }

  _scheduleIdleStop(ms = vb.KEEP_WARM_MS) {
    this._cancelIdleStop();
    const timer = setTimeout(() => {
      if (this._idleTimer === timer) this._idleTimer = null;
      if (this.inConversation()) return;
      if (this._runsOpen()) this._scheduleIdleStop(ms);
      else this.stop();
    }, ms);
    this._idleTimer = unrefTimer(timer);
  }

  _cancelIdleStop() {
    const timer = this._idleTimer;
    this._idleTimer = null;
    if (timer) clearTimeout(timer);
  }

  addonsChanged() {
    const idle = this.child && !this.inConversation() && !this._runsOpen();
    if (!idle) return { restarted: false };
    this.stop();
    return { restarted: true };
  }

  async health() {
    const report = { state: this.state, running: Boolean(this.child), error: this.error };
    if (this.state !== 'ready' || !this.child) return report;
    try {
      const res = await this._request('GET', '/beta/health');
      report.httpStatus = res.status;
      report.health = res.data;
    } catch (err) {
      report.health = { error: err?.message || String(err) };
    }
    return report;
  }

  async conversationLive() {
    if (this.state !== 'ready' || !this.child) return false;
    const { status, data } = await this._request('GET', '/beta/health');
    if (status !== 200) throw new Error(`engine health ${status}`);
    return Number(data && data.sessions) > 0;
  }

  stop() {
    this._supervisor.stop();
    this._cancelIdleStop();
    this._windDown([
      ['_liveEnded', 'engine_stopped'],
      ['_endScreen', 'stopped'],
      ['_failOpenWork', 'The engine was stopped before the work finished.'],
      ['_failOpenVisuals'], ['_failOpenWorlds'], ['_failOpenSouls'], ['_endOpenTasks'],
      ['_closeBrowser', 'engine_stopped'],
      ['_memoryBusy', false],
    ]);
    this._workCloud = null;
    this._session = null;
    const old = this._dropChild();
    if (this._startAbort) this._startAbort('engine_stopped', 'The engine was stopped while it was starting.');
    if (old) killProcessTree(old.pid);
    if (this.state !== 'stopped') this._setState('stopped');
    return { ok: true };
  }

  shutdown() {
    this._shuttingDown = true;
    this._supervisor.dispose();
    this._cancelIdleStop();
    if (this._legacySweep && this._legacySweep !== true) clearTimeout(this._legacySweep);
    const old = this._dropChild();
    if (this._startAbort) this._startAbort('engine_stopped', 'The app is quitting.');
    // Quit path: async work never runs, so the tree is killed synchronously.
    if (old) killProcessTree(old.pid, { sync: true });
    this.state = 'stopped';
  }

  _dropChild() {
    const old = this.child;
    this.child = null;
    this.port = null;
    this.token = null;
    return old;
  }

  // Builds before the installer shipped bytecode wrote .pyc files under the data folder. When this
  // engine runs on the installer's bytecode, this install's part of that old cache goes, once, a
  // minute after start (away from the engine's own start-up disk work).
  _scheduleLegacyCacheSweep(runtime) {
    if (this._legacySweep || !runtime || !runtime.root) return;
    const spot = vb.legacyBytecodeDir(this.userDataDir, path.dirname(runtime.root));
    if (!spot) return;
    this._legacySweep = unrefTimer(setTimeout(() => {
      this._legacySweep = true;
      try {
        fs.rmSync(spot.target, { recursive: true, force: true });
        removeEmptyUpTo(path.dirname(path.resolve(spot.target)), path.resolve(spot.prefix));
        console.log('[VoiceBeta] old .pyc cache cleared (the engine now uses the installer .pyc):', spot.target);
      } catch (err) {
        console.warn('[VoiceBeta] the old .pyc cache could not be cleared:', err?.message || err);
      }
    }, OLD_CACHE_WAIT_MS));
  }
}

function runnable(x) { return Boolean(x && typeof x.run === 'function'); }
function servesEngine(x) { return Boolean(x && typeof x.forEngine === 'function'); }

// Removes `dir` and its parents while they are empty, stopping after `top` (inclusive).
function removeEmptyUpTo(dir, top) {
  let at = dir;
  const inside = (p) => p === top || p.startsWith(top + path.sep);
  while (inside(at)) {
    try { fs.rmdirSync(at); } catch { return; }
    if (at === top) return;
    at = path.dirname(at);
  }
}

// Mix the parts in: same `this`, original descriptors, and a name may exist only once.
for (const [file, exportName] of PART_SOURCES) {
  const source = require(`./voice-beta/${file}`)[exportName].prototype;
  for (const name of Object.getOwnPropertyNames(source)) {
    if (name === 'constructor') continue;
    if (Object.prototype.hasOwnProperty.call(VoiceBetaManager.prototype, name)) {
      throw new Error(`VoiceBetaManager.${name} is defined twice`);
    }
    Object.defineProperty(VoiceBetaManager.prototype, name, Object.getOwnPropertyDescriptor(source, name));
  }
}

const REEXPORTED = [
  'AIMS', 'AVAILABLE_PROVIDERS', 'DEFAULT_MODELS', 'EXTRA_PROVIDERS', 'MODES', 'PROVIDERS', 'THINKING', 'VOICES',
  'cleanFallback', 'cleanOllamaUrl', 'engineLaunch', 'legacyBytecodeDir', 'localBrainSkipLine', 'startTiming',
];
module.exports = { VoiceBetaManager };
for (const name of REEXPORTED) module.exports[name] = vb[name];
