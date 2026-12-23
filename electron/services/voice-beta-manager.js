'use strict';
// ═══════════════════════════════════════════════════════════════
//  VoiceBetaManager — Jarvis Voice (Beta) ke engine ka maalik
//
//  Beta ek alag voice assistant hai (Voice Lab wali pipeline: sunna → dimagh →
//  jazbaati awaaz). Asal voice assistant aur agents se is ka koi taalluq nahi —
//  na un ka code chhuta hai, na un ki settings. User do mein se ek raasta
//  chunta hai:
//
//    Jarvis Cloud   teeno hisse hamare gateway se, user ke plan ke andar. Koi
//                   key nahi; awaaz poori jazbaati. Shuru karne se pehle gateway
//                   se poochha jata hai (plan chalta hai? kaun se models?).
//    Custom API     user ki apni keys: dimagh Claude/Gemini/Groq, awaaz Gemini
//                   Live ("Standard", muft key par bhi) ya Gemini 3.8 TTS
//                   ("Expressive", key par requests ki tang hadd).
//
//  Is file ke do kaam:
//
//  1. Beta ki settings (voice_beta.json, DPAPI se encrypted — key-store.js):
//     raasta, chabiyan, dimagh ka provider/model, soch ki satah. Chabiyan
//     renderer ko kabhi wapas nahi jatin — sirf "lagi hai" aur aakhri 4 huroof.
//
//  2. Engine (jarvis-voice/server.py, Python) ki zindagi:
//       - User Beta kholta hai → engine uthta hai (pehli dafa ~10 s: Pipecat
//         aur models load hote hain). App ke boot par KUCH nahi chalta.
//       - Settings engine ko yaad-dasht mein di jati hain (POST /beta/config),
//         disk par nahi.
//       - User Beta chhorta hai → baat-cheet foran band, chabiyan engine ki
//         yaad-dasht se saaf; engine thori der garam rehta hai (wapas aaye to
//         intezar na ho), phir band.
//       - App band = engine band. `shutdown()` poora process tree maarta hai;
//         engine khud bhi app ke marne par nikal jata hai (parent watch).
//
//  3. Screen ka kaam (dimagh Claude ho aur user ne Screen control band na kiya
//     ho): engine khud screen dekhta aur mouse / keyboard chalata hai
//     (jarvis-voice/jarvis_voice/screen.py). Engine stdout par batata hai ke
//     kaam shuru hua / qadam / khatam; yahan us par do cheezein hoti hain:
//       - Jarvis ki apni window raaste se hat-ti hai (Beta ki screen poori app
//         ke upar khulti hai — warna dimagh ko screen par Jarvis hi dikhta).
//       - Screen ke kaam ka glow + HUD (main.js ka ek hi ComputerOverlay, jo
//         teach recorder bhi istemal karta hai), aur us ka Esc kaam rokta hai.
//
//  4. Work desk (classic lane, 5 Nov 2026): likha hua PC ka kaam isi engine ke
//     Claude Agent SDK dimagh par jata hai (jarvis-voice/jarvis_voice/work.py) —
//     wohi jo New chalata hai. Yahan se `workTask` / `workStop` / `workStatus`;
//     engine ki "work" khabrein (qadam, report) renderer ko `voice-beta:work` par.
//     Raasta aur chabi wohi jo Jarvis Voice ki Settings mein hai (Cloud ya apni
//     Claude / OpenRouter key) — har kaam ke saath engine ko jati hai, New ki
//     chalti baat-cheet ki settings ko chhuye baghair.
//
//  5. Kaam ka hisaab (8 Nov 2026): New aur work desk dono ka har kaam wala turn
//     engine stdout par ek "run" deta hai (sirf ginti + tool ke naam). `_onRun`
//     use saaf kar ke, raasta (Cloud / apni key) jor kar `recordRun` ko deta hai
//     (main.js apna deta hai). User ka koi matn is raaste se nahi jata.
//
//  Engine sirf 127.0.0.1 par sunta hai aur har request par ek token maangta
//  hai jo har dafa naya banta hai. Renderer ko sirf ek placeholder milta hai;
//  asal token main process session ke onBeforeSendHeaders mein, sirf engine ke
//  port aur app ke page ki requests par, lagata hai (engine-auth.js). Page
//  WebRTC ka offer phir bhi seedha engine ko deta hai (awaaz ka raasta main
//  process se nahi guzarta).
//
//  This file keeps the engine itself: start / spawn / request / stop, its
//  state and the engine payload. The manager's other methods are in
//  voice-beta/ (19 Dec 2026, split from one 3,300-line file), one file per
//  area, copied onto the class at the end of this file:
//    config.js     settings, keys, what is missing, character / agent payloads
//    work.js       work desks and background tasks
//    visual.js     Visual Hub runs           world.js    world briefs, routines, soul
//    meeting.js    meeting notes             identity.js identity gate, speaker prints
//    bridges.js    browser, memory, connectors, Chrome, phone, approvals
//    screen.js     screen and pointer events providers.js key / server checks, web search
//    runs.js       usage and run records     files.js    attachments, forgetting a chat
//  shared.js holds the limits, ids and small cleaners they all use.
// ═══════════════════════════════════════════════════════════════

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pathKey } = require('../platform/paths');
const readline = require('readline');
const keyStore = require('./key-store');
const undoKeys = require('./undo-key');   // intelligence plan I8: the undo history outlives an engine restart
const voiceRuntime = require('./voice-runtime');
const { killProcessTree } = require('./computer-runtime');
const engineAuth = require('./engine-auth');
const { createApprovalRequests } = require('./approval-requests');
const { createSupervisor } = require('./supervisor');
// More speech languages (B8): the user's added languages beside Bangla and English.
const { cleanSpeechLanguages } = require('./speech-languages');

// Limits, ids and small cleaners, shared with the manager's parts (voice-beta/).
const {
  markFatal,
  START_TIMEOUT_MS,
  KEEP_WARM_MS,
  WORK_KEEP_WARM_MS,
  STDERR_TAIL_LINES,
  STDERR_REPORT_LINES,
  STDERR_REPORT_CHARS,
  PROVIDERS,
  AVAILABLE_PROVIDERS,
  EXTRA_PROVIDERS,
  THINKING,
  MODES,
  VOICES,
  SPEECH,
  APPROVALS,
  EARS,
  IMAGE_MODEL_ID,
  GATEWAY_TIMEOUT_MS,
  DEFAULT_MODELS,
  KEY_NAMES,
  AIMS,
  MODEL_ID,
  allowedModel,
  CHARACTER_ID,
  MAX_PROMPT_CHARS,
  cleanOllamaUrl,
  localBrainSkipLine,
  cidOf,
  RUN_CHAT,
  clean,
  LEGACY_CACHE_SWEEP_DELAY_MS,
  engineLaunch,
  startTiming,
  legacyBytecodeDir,
  cleanFallback,
  cleanKey,
} = require('./voice-beta/shared');
const { ConfigPart } = require('./voice-beta/config');
const { ScreenPart } = require('./voice-beta/screen');
const { WorkPart } = require('./voice-beta/work');
const { VisualPart } = require('./voice-beta/visual');
const { WorldPart } = require('./voice-beta/world');
const { MeetingPart } = require('./voice-beta/meeting');
const { IdentityPart, quickContext } = require('./voice-beta/identity');
const { BridgesPart } = require('./voice-beta/bridges');
const { ProvidersPart } = require('./voice-beta/providers');
const { RunsPart } = require('./voice-beta/runs');
const { GuidePart } = require('./voice-beta/guide');   // Roamies plan R4: the walkthrough's ring and switch
const { elementTablePayload } = require('./voice-beta/element-table');   // FREEFALL_AUDIT.md F11: numbered controls
const { textLanePayload } = require('./voice-beta/text-lane');   // FREEFALL_AUDIT.md F17: plain-text lane for a local brain
const { DrawPart } = require('./voice-beta/draw');     // free drawing on the screen: the brain's shapes and the switch
const { FilesPart } = require('./voice-beta/files');
const { LivePart } = require('./voice-beta/live');     // freefall F16: Live mode's switch, consent, cost estimate and sign

const REQUEST_TIMEOUT_MS = 20 * 1000;

class VoiceBetaManager {
  /**
   * @param {object} opts
   * @param {string} opts.userDataDir       settings aur log yahin
   * @param {() => (string|null)} [opts.getAppGeminiKey]  app ki apni Gemini key (Lifetime user ne
   *        Settings → AI Engine mein lagayi ho) — Beta mein alag key na ho to wohi chalti hai
   * @param {() => (string|null)} [opts.getAppOpenRouterKey]  app ki apni OpenRouter key (Settings → AI Engine) —
   *        Beta mein alag key na ho to screen ka nishana (UI-TARS) usi se chalta hai
   * @param {() => boolean} [opts.isAllowed]  is user ke paas app ka access hai? (main process ki apni yaad se)
   * @param {() => {signedIn: boolean, active: boolean}} [opts.getCloudState]  Jarvis Cloud ka haal, main process
   *        ki apni yaad se (koi network nahi): login hai? plan chal raha hai?
   * @param {() => Promise<{ok: true, gateway: string, token: string} | {ok: false, code: string}>} [opts.getCloudAccess]
   *        gateway ka pata aur Jarvis ka token (device key, warna taaza login token)
   * @param {typeof fetch} [opts.fetchImpl]  test ke liye
   * @param {() => {ok: boolean, python: string|null, server: string|null, missing: string[]}} [opts.describeRuntime]
   */
  constructor({ userDataDir, getAppGeminiKey, getAppOpenRouterKey, isAllowed, describeRuntime, getCloudState, getCloudAccess, fetchImpl, availableProviders, recordRun, getLanguage, phoneReady, sendToPhone, onSecurity, onTask, webAgent, chromeControl, memory } = {}) {
    this._available = availableProviders || AVAILABLE_PROVIDERS;
    // Where each finished run's counts go. main.js passes its own; without one they are dropped.
    this._recordRun = typeof recordRun === 'function' ? recordRun : () => {};
    // The app's Language switch (main.js): auto | en | bn — the engine turns it into one prompt line.
    this._language = typeof getLanguage === 'function' ? getLanguage : () => 'auto';
    // "Hear from Jarvis": signed in → the brain gets `message_phone`; its engine event "phone" goes to phone-push.js.
    this._phoneReady = typeof phoneReady === 'function' ? phoneReady : () => false;
    this._sendToPhone = typeof sendToPhone === 'function' ? sendToPhone : null;
    // Engine security events (denied tools, approvals) → security.log in main (B7).
    this._onSecurity = typeof onSecurity === 'function' ? onSecurity : null;
    this._tasks = new Map(); // latest summary of each background task (Task panel)
    this._onTaskHook = typeof onTask === 'function' ? onTask : null; // phone task card
    // Wave E2: the controlled browser (web-agent.js) the brain drives through `browse_*` tools.
    this._webAgent = webAgent && typeof webAgent.run === 'function' ? webAgent : null;
    // B9: tabs of the user's own Chrome they handed over (chrome-control.js) for the brain's `chrome_*` tools.
    this._chrome = chromeControl && typeof chromeControl.run === 'function' ? chromeControl : null;
    // The app's memory store (memory/service.js) for the work desk's memory_* tools.
    this._memory = memory && typeof memory.remember === 'function' ? memory : null;
    // Intelligence plan I1 (off by default): a change in memory during a conversation reaches the brain (bridges.js).
    if (this._memory && typeof this._memory.on === 'function') this._memory.on('changed', (info) => this._memoryCardChanged(info));
    this.userDataDir = userDataDir;
    this.configPath = path.join(userDataDir, 'voice_beta.json');
    this.logPath = path.join(userDataDir, 'logs', 'voice-beta.log');
    this._getAppGeminiKey = getAppGeminiKey || (() => null);
    this._getAppOpenRouterKey = getAppOpenRouterKey || (() => null);
    this.isAllowed = isAllowed || (() => true);
    this._describeRuntime = describeRuntime || voiceRuntime.describeRuntime;
    this._getCloudState = getCloudState || (() => ({ signedIn: false, active: false }));
    this._getCloudAccess = getCloudAccess || (async () => ({ ok: false, code: 'cloud_signin' }));
    this._fetch = fetchImpl || ((...args) => fetch(...args));
    this.mainWindow = null;
    this.child = null;
    this.state = 'stopped';         // stopped | starting | ready | error
    this.error = null;              // { code, message } — sirf state 'error' par
    this.port = null;
    this.token = null;
    this._starting = null;          // chalte hue start ka promise (do dafa na uthe)
    this._idleTimer = null;
    this._stderrTail = [];
    this._shuttingDown = false;
    this.overlay = null;            // screen ke kaam ka glow + HUD (main.js ka ComputerOverlay, setOverlay se)
    this._screen = null;            // chalta hua screen ka kaam: { id, maxSteps } — warna null
    this._screenRuns = 0;
    this._legacySweep = null;       // purane .pyc cache ki safai (ek hi dafa) — timer / chalta kaam
    this._session = null;           // chalti baat-cheet ka raasta { mode, provider } — web search usi par
    this._workTasks = new Map();    // work desk ke chalte kaam: task id -> desk (engine band ho to renderer ko "nakaam")
    this._classicLive = false;      // classic lane (work desk) chuni hui hai — engine garam rahe
    this._workCloud = null;         // { at, cloud } — kaam ke liye Cloud gateway ka taaza jawab (WORK_CLOUD_TTL_MS)
    this._visualRuns = new Set();   // Visual Hub ke chalte visuals (engine band ho to renderer ko "nakaam")
    this._soulRuns = new Set();     // Ruh ki chalti sochein (engine band ho to renderer ko "nakaam")
    this._worldRuns = new Set();    // Your world ke chalte briefs (engine band ho to renderer ko "nakaam")
    this._routineWaiters = new Map(); // routines.js: run id -> resolve(done event); these runs never reach the window
    this._approvals = createApprovalRequests(); // open "Ask before irreversible actions" questions (W9)
    // Sidecar supervision (B6): an unexpected engine exit brings it back with backoff.
    // A stop we asked for (stop / idle / sign-out / quit) never restarts it.
    this._supervisor = createSupervisor({
      name: 'voice-engine',
      start: () => this._restartEngine(),
      log: (msg) => console.warn(msg),
      // It stopped trying (a crash loop, or a start that can never work): Status → Problems says so.
      onChange: (status) => {
        if (status.state !== 'failed') return;
        this._problem({
          kind: 'failed', source: 'engine',
          title: 'The engine kept stopping, so it was not restarted again',
          detail: `Last exit: ${status.lastError || `code ${status.lastExitCode}`}. Restarts tried: ${status.restarts}. ${this._tail()}`.trim(),
          where: 'voice-beta-manager.js (engine supervisor)',
        });
      },
    });
    // The app's one notice for something the user must do (main.js wires it to the notify center).
    this.onNotice = null;
    // Freefall F16 (voice-beta/live.js): Local-only switched on mid-session hangs Live up at once.
    this._liveWatchLocalOnly();
  }

  /**
   * A running engine exited on its own: the supervisor brings it back (backoff 1 s, 2 s, 4 s … 30 s;
   * gives up on a crash loop), and Status → Problems records it.
   */
  _engineDied(code) {
    const decision = this._supervisor.exited({ code });
    if (decision?.action !== 'restart') return decision;
    this._problem({
      kind: 'failed', source: 'engine',
      title: 'The engine stopped unexpectedly and is being restarted',
      detail: `Exit code ${code}; restart in ${Math.round((decision.delayMs || 0) / 1000)} s. ${this._tail()}`.trim(),
      where: 'voice-beta-manager.js (engine process)',
    });
    return decision;
  }

  /** One entry in Status → Problems (services/problems.js). Never throws. */
  _problem(entry) {
    try { require('./problems').current()?.record(entry); } catch { /* the list never breaks the engine */ }
  }

  /**
   * The engine's screen hands lost the desktop's screen sharing (engine linux_hands.py, event "screen_share"):
   * it was stopped or not allowed again. The engine already rate-limits this to one notice per stop; here it
   * becomes a Problems entry and one notification. Nothing ever answers the desktop's question for the user.
   */
  _onScreenShare(message) {
    const text = clean(message.message, 300) || 'Screen sharing was stopped. Ask again and allow it when the desktop asks.';
    const reason = clean(message.reason, 40);
    console.warn(`[VoiceBeta] screen sharing ${clean(message.state, 20) || 'stopped'} (${reason || 'unknown'})`);
    this._problem({
      kind: 'failed', source: 'tool',
      title: `Screen sharing stopped: ${text}`,
      detail: `reason: ${reason || 'unknown'}${message.detail ? `; the desktop said: ${clean(message.detail, 200)}` : ''}`,
      where: 'linux_hands.py (screen sharing portal)',
    });
    if (typeof this.onNotice === 'function') {
      try { this.onNotice({ key: 'screen-share-stopped', title: 'Screen sharing stopped', body: text }); } catch { /* the Problems entry is enough */ }
    }
  }

  /** Supervisor status of the engine process (for `sidecars:status`). */
  getSupervisorStatus() { return this._supervisor.status(); }

  /** Supervisor's restart: bring the engine back, then let it cool down like any idle start. */
  async _restartEngine() {
    if (this._shuttingDown) return;
    await this._ensureEngine();
    if (this.child && !this._session) this._scheduleIdleStop();
  }

  setWindow(win) { this.mainWindow = win; }

  /** Screen ke kaam ka HUD. Us ka Esc (aur koi bhi "stop") `interruptWork()` tak aata hai. */
  setOverlay(overlay) { this.overlay = overlay || null; }

  /**
   * Nayi yaadash (file-memory/service.js). Engine Claude Agent SDK ki auto
   * memory sirf ISI service ke us waqt ke account folder par chalata hai —
   * renderer ka bheja raasta isi se milaya jata hai (`_memoryDir`).
   */
  setFileMemory(service) { this.fileMemory = service || null; }

  /**
   * People, each person's own memory (identity/memory-scope.js). Not set, or its switch off:
   * nothing here changes. On: the work desk's memory tools and the notes folder are those of the
   * person at the screen, and a conversation starts with no memory text and no notes folder.
   */
  setMemoryScope(scope) { this._memoryScope = scope && typeof scope.active === 'function' ? scope : null; }
  /** A conversation is open (the New lane's, or the classic lane's work desk): its memory tools belong to whoever is speaking. */
  inConversation() { return Boolean(this._session || this._classicLive); }

  /** User ki skills (services/skills/library.js) — engine ko har session / kaam par taaza. */
  setSkills(library) { this.skills = library || null; }
  /** Plan S6: `() => Set<toolName>` of the app tools that cannot work now (tool-availability.js). */
  setToolAvailability(fn) { this._unavailableTools = typeof fn === 'function' ? fn : null; }
  /** User-added MCP connectors (electron/services/mcp/connectors.js, B1): main.js hands the service in. */
  setConnectors(service) { this.connectors = service && typeof service.forEngine === 'function' ? service : null; }
  /** The user's own notes folder (electron/services/notes-folder.js, plan R19): main.js hands the service in. */
  setNotes(service) { this.notesFolder = service && typeof service.forEngine === 'function' ? service : null; }
  /** Self-awareness (electron/services/self, docs/SELF_AWARENESS_PLAN.md): main.js hands the service in. Off by default. */
  setSelf(service) { this.selfAwareness = service && typeof service.forEngine === 'function' ? service : null; }
  /** The brain providers' health as the running engine last reported it (event "brain_health"); null until it did, and while no engine runs. */
  brainHealth() { return this.child && this._brainHealth ? { at: this._brainHealth.at, providers: this._brainHealth.providers } : null; }
  /** The last model swap the running engine reported (event "model_resolved"): { at, provider, wanted, using }; null until it did, and while no engine runs. */
  modelResolved() { const r = this._modelResolved; return this.child && r && r.child === this.child ? { at: r.at, provider: r.provider, wanted: r.wanted, using: r.using } : null; }
  /** The character of the last conversation config sent to the engine: { id, name, description } or null. */
  lastCharacter() { return this._lastCharacter || null; }
  /** Boards on USB (electron/services/boards/service.js, Arduino plan A2/A3): main.js hands the service in. */
  setBoards(service) { this._boards = service && typeof service.run === 'function' ? service : null; }
  /**
   * Phase F (docs/JARVIS_WORKSPACE_PLAN.md): the engine's workspace_* / browser_* / map_* tools
   * (services/workspaces/engine-bridge.js). `sides()` says which of workspaces / browser / geo are running;
   * the engine offers only those tools (read at its next start).
   */
  setWorkspaceBridge(bridge, sides) {
    this._workspaceBridge = bridge && typeof bridge.run === 'function' ? bridge : null;
    this._workspaceSides = typeof sides === 'function' ? sides : null;
  }

  /** Push-to-talk (services/push-to-talk.js): 'ptt' par engine baari khud nahi kaat-ta, app batati hai. */
  setListenMode(getMode) { this.listenMode = typeof getMode === 'function' ? getMode : null; }

  _listen() {
    try {
      return this.listenMode && this.listenMode() === 'ptt' ? 'ptt' : 'conversation';
    } catch {
      return 'conversation';
    }
  }

  /**
   * Renderer ka bheja folder tab hi engine tak jata hai jab wo bilkul wohi ho
   * jo FileMemoryService abhi chala rahi hai (sign out / account badla / koi
   * aur raasta = khali). Wapsi CLI ki shakl mein: aakhir mein separator.
   */
  _memoryDir(requested) {
    const asked = clean(requested, 1024);
    if (!asked || !this.fileMemory || typeof this.fileMemory.folder !== 'function') return '';
    let actual = '';
    try { actual = String(this.fileMemory.folder() || ''); } catch { return ''; }
    if (!actual) return '';
    const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '');
    const same = pathKey(norm(asked)) === pathKey(norm(actual));
    return same ? `${norm(actual)}${path.sep}` : '';
  }

  // ── Settings ──────────────────────────────────────────────────────────────

  _read() {
    const stored = keyStore.readObject(this.configPath) || {};
    const keys = {};
    for (const name of KEY_NAMES) keys[name] = cleanKey(stored.keys?.[name]);
    const models = {};
    for (const provider of PROVIDERS) {
      const model = clean(stored.models?.[provider], 120);
      // Pehle (sab models khule the) OpenRouter par GPT waghera save hua ho to wapas Claude Haiku.
      models[provider] = allowedModel(provider, model) ? model : DEFAULT_MODELS[provider];
    }
    return {
      keys,
      provider: PROVIDERS.includes(stored.provider) ? stored.provider : null,
      models,
      thinking: THINKING.includes(stored.thinking) ? stored.thinking : 'low',
      // null = user ne abhi chuna nahi (neeche _mode tay karta hai).
      mode: MODES.includes(stored.mode) ? stored.mode : null,
      voice: VOICES.includes(stored.voice) ? stored.voice : 'live',
      // null = user ne abhi chuna nahi (neeche _aim tay karta hai).
      screen: AIMS.includes(stored.screen) ? stored.screen : null,
      captions: stored.captions !== false,
      // "Stay quiet" (baat kisi aur se ho to chup): default BAND — sirf user ke chalu karne par.
      stayQuiet: stored.stayQuiet === true,
      // "Ask before irreversible actions" (W9): OFF unless the user turned it on.
      askBeforeIrreversible: stored.askBeforeIrreversible === true,
      // Approvals mode: full trust unless the user chose "ask" (or turned the irreversible question on before it existed).
      approvals: APPROVALS.includes(stored.approvals) ? stored.approvals : (stored.askBeforeIrreversible === true ? 'ask' : 'full-trust'),
      speech: SPEECH.includes(stored.speech) ? stored.speech : 'cloud',
      offlineEars: EARS.includes(stored.offlineEars) ? stored.offlineEars : 'base',
      imageModel: IMAGE_MODEL_ID.test(String(stored.imageModel || '')) ? stored.imageModel : '',
      // More speech languages (Settings > Voice): none until the user adds one.
      speechLanguages: cleanSpeechLanguages(stored.speechLanguages) || [],
      characterId: CHARACTER_ID.test(String(stored.characterId || '')) ? stored.characterId : null,
      // Ollama server ('' = not set) and the fallback ladder (provider names, in order).
      ollamaUrl: cleanOllamaUrl(stored.ollamaUrl) || '',
      fallback: cleanFallback(stored.fallback) || [],
      // Roamies plan R9 / R10 / R11 / R16 (voice-beta/config.js modelExtras): off / not set by default.
      ...this._modelExtras(stored),
      // Roamies plan R4 "Show me how" walkthrough (voice-beta/guide.js): off by default.
      walkthrough: stored.walkthrough === true,
      // Free drawing on the screen (voice-beta/draw.js): off by default.
      drawOnScreen: stored.drawOnScreen === true,
      // Pointer preview (FREEFALL_AUDIT.md F15, voice-beta/screen.js): off by default.
      pointerPreview: stored.pointerPreview === true,
      // Freefall F16 Live mode (voice-beta/live.js): off by default; on only with the consent of this version.
      ...this._liveStored(stored),
      // Numbered control table (FREEFALL_AUDIT.md F11, voice-beta/element-table.js): off by default.
      elementTable: stored.elementTable === true,
      // Plain-text screen lane for a local brain (FREEFALL_AUDIT.md F17, voice-beta/text-lane.js): off by default.
      textLane: stored.textLane === true,
    };
  }

  /**
   * Engine ke liye poora config. Sirf wohi cheezein jo is session ko chahiyen:
   * Custom API par user ki chabiyan, Jarvis Cloud par gateway ka pata + token
   * (`cloud` — _openCloudSession ka jawab) aur koi provider key nahi.
   */
  _enginePayload(config, character, cloud = null, agent = null) {
    const payload = this._enginePayloadFields(config, character, cloud, agent);
    // Local-only mode (services/local-only.js, L01): the engine keeps the brain, speech, connectors and
    // web tools local and guards its own network. The field goes only while it is on (payload unchanged otherwise).
    if (require('./local-only').enabled()) payload.local_only = true;
    // The user's own notes folder (plan R19, services/notes-folder.js): { enabled, folder, readOnly, writeFolder },
    // only while it is switched on and usable (and, People on, the Owner is here). Left out otherwise.
    const notes = this._notesPayload();
    if (notes) payload.notes = notes;
    // Self-awareness (services/self): the engine gives the brain its read-only self_state / my_work tools and
    // the short prompt block only on an explicit `self: true`. Left out while the switch is off.
    if (this._selfOn()) payload.self = true;
    try { this._lastCharacter = payload.character && typeof payload.character === 'object' ? { id: clean(payload.character.id, 80), name: clean(payload.character.name, 60), description: clean(payload.character.prompt, 600) } : null; } catch { /* identity then says the character was not read */ }
    // Roamies plan R9 / R10: Lite mode and "can see images" (voice-beta/config.js); nothing added while off.
    // Roamies plan R4: the walkthrough switch (voice-beta/guide.js), after Lite mode (which turns the screen off).
    // Free drawing on the screen: its switch (voice-beta/draw.js), the same way.
    // FREEFALL_AUDIT.md F11: the numbered control table's switch (voice-beta/element-table.js), the same way.
    // Freefall F16 Live mode (voice-beta/live.js): only with the switch, its consent and Local-only off.
    // FREEFALL_AUDIT.md F17: the plain-text lane's switch (voice-beta/text-lane.js), only for an Ollama brain.
    return this._livePayload(textLanePayload(elementTablePayload(this._pointerPreviewPayload(this._drawPayload(this._walkthroughPayload(this._modelExtrasPayload(payload, config), config), config), config), config), config), config);
  }

  _enginePayloadFields(config, character, cloud = null, agent = null) {
    const extra = this._agentPayload(agent);
    const skills = this._skillsPayload();
    const connectors = this._connectorsPayload();
    if (cloud) {
      // Cloud par haath sirf tab jab gateway dimagh Claude de (wohi kaam karta
      // hai). Nishana Claude ka apna: UI-TARS user ki OpenRouter key maangta hai.
      const cloudAim = cloud.brain_provider === 'anthropic' ? this._aim(config) : 'off';
      return {
        mode: 'cloud',
        cloud,
        brain: { thinking: config.thinking },
        character: this._characterPayload(character),
        screen: { aim: cloudAim },
        stay_quiet: config.stayQuiet,
        blocked_commands: this._blockedPhrases(),
        language: this._language(),
        phone: this._phoneOn(),
        // Approvals mode (engine approval.py) and the optional irreversible question, which only counts while asking.
        approvals_mode: config.approvals,
        approve_irreversible: config.approvals === 'ask' && config.askBeforeIrreversible === true,
        speech: config.speech || 'cloud',
        offline_ears: config.offlineEars || 'base',
        // More speech languages (engine speech_languages.py): hearing hints, unheard guard, the prompt.
        extra_languages: [...(config.speechLanguages || [])],
        listen: this._listen(),
        clip: this._clipEars(config, cloud),
        ...(extra ? { agent: extra } : null),
        ...(skills ? { skills } : null),
        ...(connectors ? { connectors } : null),
      };
    }
    const provider = this._provider(config);
    const gemini = this._geminiKey(config).key;
    // Screen ke haath sirf us dimagh ko jo kaam karta hai (Claude, OpenRouter par bhi).
    // Not on Ollama: local text models cannot see the screenshots the hands work from. The one exception is the
    // plain-text screen lane's switch (FREEFALL_AUDIT.md F17, voice-beta/text-lane.js): the engine then gives that
    // brain the lane alone, which works from the window's control names, never from pictures.
    const laneOnly = provider === 'ollama' && config.textLane === true;
    const aim = this._acts(config, provider) && (provider !== 'ollama' || laneOnly) ? this._aim(config) : 'off';
    const fallback = this._fallbackPayload(config, provider);
    // A key goes to the engine only for a brain this session may use (main or a fallback rung).
    const uses = new Set([provider, ...fallback.map((rung) => rung.provider)]);
    return {
      mode: 'custom',
      voice: config.voice,
      keys: {
        gemini,
        // The user's own spare Gemini key (Settings > AI keys > Gemini (backup)): the live voice moves to it when the
        // main key hits its limit (engine live_keys.py). Only beside a main key.
        gemini_backup: gemini ? config.keys.geminiBackup : '',
        anthropic: uses.has('anthropic') ? config.keys.anthropic : '',
        groq: uses.has('groq') ? config.keys.groq : '',
        openrouter: uses.has('openrouter') ? this._openRouterKey(config).key : '',
      },
      brain: {
        provider,
        model: config.models[provider],
        thinking: config.thinking,
        ...(provider === 'ollama' ? { url: config.ollamaUrl } : null),
      },
      // Spare brains, tried in order when the main one fails before answering (engine brain_ladder.py).
      ...(fallback.length > 0 ? { fallback } : null),
      character: this._characterPayload(character),
      screen: { aim },
      // User ki "Stay quiet" setting — engine (config.py `uses_floor`) sirf `true` par chalu karta hai.
      stay_quiet: config.stayQuiet,
      blocked_commands: this._blockedPhrases(),
      language: this._language(),
      phone: this._phoneOn(),
      approvals_mode: config.approvals,
      approve_irreversible: config.approvals === 'ask' && config.askBeforeIrreversible === true,
      speech: config.speech || 'cloud',
      offline_ears: config.offlineEars || 'base',
      // More speech languages (engine speech_languages.py): hearing hints, unheard guard, the prompt.
      extra_languages: [...(config.speechLanguages || [])],
      // Push-to-talk: engine (config.py `listen`) baari app ke "shuru / khatam" par kaat-ta hai.
      listen: this._listen(),
      // Push-to-talk ki baari clip se likhi jaye (engine clip_ears.py) — `_clipEars`.
      clip: this._clipEars(config, null),
      // Pictures (engine images.py) on the Gemini key above: the model chosen in Settings ('' = catalogue default).
      images: { model: config.imageModel || '' },
      ...(extra ? { agent: extra } : null),
      ...(skills ? { skills } : null),
      // User-added MCP connectors (engine connectors.py): switched on and tested in Settings → Connectors.
      ...(connectors ? { connectors } : null),
    };
  }

  // ── Jarvis Cloud ──────────────────────────────────────────────────────────

  /**
   * Gateway se poochho: is user ka plan chalta hai, aur dimagh ka kaun sa
   * model? Baat shuru hone se PEHLE — taake "plan nahi" ya "hadd bhar gayi"
   * ka saaf paigham dikhe, beech guftagu mein khamoshi nahi.
   *
   * @returns {Promise<{ok: true, cloud: object} | {ok: false, code: string, message?: string}>}
   */
  async _openCloudSession(config) {
    let access;
    try {
      access = await this._getCloudAccess();
    } catch (err) {
      return { ok: false, code: 'cloud_unavailable', message: err?.message || String(err) };
    }
    if (!access?.ok || !access.gateway || !access.token) {
      return { ok: false, code: access?.code || 'cloud_signin' };
    }

    const url = String(access.gateway).replace(/^ws(s?):/, 'http$1:').replace(/\/+$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GATEWAY_TIMEOUT_MS);
    let response;
    let body = {};
    try {
      response = await this._fetch(`${url}/v1/voice-beta/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${access.token}` },
        // Body lazmi: Google ka edge bina body ke POST par 411 deta hai.
        body: '{}',
        signal: controller.signal,
      });
      body = await response.json().catch(() => ({}));
    } catch (err) {
      return { ok: false, code: 'cloud_unavailable', message: err?.message || String(err) };
    } finally {
      clearTimeout(timer);
    }

    if (response.status !== 200) {
      const error = body?.error && typeof body.error === 'object' ? body.error : {};
      // 404 = gateway par ye raasta abhi laga hi nahi (purana revision).
      const code =
        response.status === 401 || response.status === 403 ? 'cloud_signin' :
        response.status === 402 ? 'cloud_no_plan' :
        response.status === 429 ? 'cloud_limit' :
        response.status === 404 ? 'cloud_not_live' :
        'cloud_unavailable';
      return { ok: false, code, message: code === 'cloud_limit' && error.resets_at ? `resets_at=${error.resets_at}` : '' };
    }

    const model = clean(body?.brain?.model, 120);
    if (!MODEL_ID.test(model)) return { ok: false, code: 'cloud_unavailable', message: 'the gateway did not name a model' };
    return {
      ok: true,
      cloud: {
        url,
        token: access.token,
        brain_model: model,
        // 'anthropic' = gateway Claude deta hai (dimagh kaam bhi karta hai);
        // purana gateway ye batata hi nahi = 'openai' (sirf baat, jaisa pehle).
        brain_provider: body?.brain?.provider === 'anthropic' ? 'anthropic' : 'openai',
        reasoning: clean(body?.brain?.reasoning?.[config.thinking], 20),
        purpose: clean(body?.brain?.purpose, 40) || 'voice_beta_brain',
        // Gateway push-to-talk ki clip likhta hai (/v1/voice-beta/transcribe). Purana = field hi nahi.
        ...(MODEL_ID.test(clean(body?.transcribe?.model, 120)) ? { transcribe: true } : null),
      },
    };
  }

  /**
   * Push-to-talk ke kaan clip wale hon (engine clip_ears.py): har baari ki poori clip
   * ek dafa — koi Live line nahi, is liye baat-cheet "tayyar" khadi reh sakti hai
   * (renderer ka standby) aur key dabate hi sunti hai. Sirf push-to-talk mein, aur
   * jab raasta ho: Cloud par gateway ne bataya ho, apni key par Gemini key ho.
   * `JARVIS_VOICE_PTT_CLIP=0` (sirf dev) = purane Live kaan.
   */
  _clipEars(config, cloud) {
    if (this._listen() !== 'ptt') return false;
    if (String(process.env.JARVIS_VOICE_PTT_CLIP || '').trim() === '0') return false;
    if (cloud) return cloud.transcribe === true;
    return Boolean(this._geminiKey(config).key);
  }

  // ── Engine ────────────────────────────────────────────────────────────────

  getStatus() {
    // `identityGate`: People's rules stage as last set, and whether the running engine confirmed it
    // (`failing`: enforced and still unconfirmed after several tries; the engine keeps its start stage).
    return { ok: true, state: this.state, error: this.error, running: Boolean(this.child), identityGate: this.identityGateStatus() };
  }

  /**
   * Port and token of the running engine, for main's header step only (engine-auth.js).
   * Never sent to the page. Both null while no engine is up.
   */
  engineAuth() {
    if (!this.child || !this.port || !this.token) return { port: null, token: null };
    return { port: this.port, token: this.token };
  }

  /** Engine health for the diagnostics export: state plus GET /beta/health when it is up. Never throws. */
  async health() {
    const base = { state: this.state, running: Boolean(this.child), error: this.error || null };
    if (!this.child || this.state !== 'ready') return base;
    try {
      const res = await this._request('GET', '/beta/health');
      return { ...base, httpStatus: res.status, health: res.data };
    } catch (err) {
      return { ...base, health: { error: err?.code || err?.message || String(err) } };
    }
  }

  /**
   * Is a voice conversation (the brain's harness, which fires reminders) live right now?
   * Engine not running → false. Engine running but not answering → throws (state unknown).
   */
  async conversationLive() {
    if (!this.child || this.state !== 'ready') return false;
    const res = await this._request('GET', '/beta/health');
    if (res.status !== 200) throw new Error(`engine health ${res.status}`);
    return Number(res.data?.sessions) > 0;
  }

  /**
   * Installer ki .pyc par engine chal raha hai: purane builds ka banaya cache
   * (user ke data folder mein, ~50 MB) ab kabhi nahi parha jata. Sirf is install
   * ka hissa mitao — dev ya kisi aur install ka nahi — ek dafa, thori der baad,
   * peeche. Na mit sake to bhi kuch nahi tootta (agli dafa phir koshish).
   */
  _scheduleLegacyCacheSweep(runtime) {
    if (this._legacySweep || !runtime || !runtime.root) return;
    const dirs = legacyBytecodeDir(this.userDataDir, path.dirname(runtime.root));
    if (!dirs) return;
    this._legacySweep = setTimeout(() => {
      this._legacySweep = this._sweepLegacyCache(dirs).catch((err) => {
        console.warn('[VoiceBeta] the old .pyc cache could not be cleared:', err?.message || err);
      });
    }, LEGACY_CACHE_SWEEP_DELAY_MS);
    if (typeof this._legacySweep.unref === 'function') this._legacySweep.unref();
  }

  async _sweepLegacyCache({ prefix, target }) {
    if (!fs.existsSync(target)) return false;
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 2 });
    // Upar ke khali folder bhi (prefix samet) — jo kisi aur ke kaam ke hon wo khali nahi, is liye bach jate hain.
    let dir = path.dirname(target);
    while (dir.length >= prefix.length && path.relative(prefix, dir).split(path.sep)[0] !== '..') {
      try {
        if (fs.readdirSync(dir).length > 0) break;
        fs.rmdirSync(dir);
      } catch {
        break;
      }
      if (dir === prefix) break;
      dir = path.dirname(dir);
    }
    console.log('[VoiceBeta] old .pyc cache cleared (the engine now uses the installer .pyc):', target);
    return true;
  }

  _setState(state, error = null) {
    this.state = state;
    this.error = error;
    this._broadcast({ state, error });
  }

  _broadcast(payload) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:state', payload);
    } catch { /* window ja chuki */ }
  }

  /** Engine ko uthao (agar utha na ho) aur us ke tayyar hone tak ruko. */
  _ensureEngine() {
    if (this.child && this.state === 'ready') return Promise.resolve();
    if (this._starting) return this._starting;
    this._starting = this._spawn().finally(() => { this._starting = null; });
    return this._starting;
  }

  _spawn() {
    return new Promise((resolve, reject) => {
      const runtime = this._describeRuntime();
      if (!runtime.ok) {
        console.warn('[VoiceBeta] runtime not found:', runtime.missing.join(' | '));
        const error = { code: 'runtime_missing', message: runtime.missing.join(' ') };
        markFatal(error);
        this._setState('error', error);
        reject(error);
        return;
      }

      try { fs.mkdirSync(path.dirname(this.logPath), { recursive: true }); } catch { /* log ke baghair bhi chalta hai */ }
      const token = crypto.randomBytes(32).toString('hex');
      const launch = engineLaunch({
        runtime,
        userDataDir: this.userDataDir,
        baseEnv: process.env,
        token,
        parentPid: process.pid,
        logPath: this.logPath,
      });
      const { env } = launch;
      // EL-16: on Linux and macOS the brain's own shell commands find the user's tools (Homebrew, nvm,
      // ~/.local/bin): the login-shell PATH goes first. Windows: unchanged.
      try { const login = require('../platform/shell-env').loginEnv(env); if (login.PATH && login.PATH !== env.PATH) env.PATH = login.PATH; } catch { /* keep the app's PATH */ }
      // Where the account memory folders really are. The engine used to derive it from its own home
      // (<userData>/Memory), but the shipped profile keeps memory in <appData>/Jarvis/Memory: the same
      // folder on Windows, a different one on Linux ("Jarvis" vs "jarvis"), so the world brief refused it.
      const memoryRoot = this.fileMemory && typeof this.fileMemory.rootDir === 'string' ? this.fileMemory.rootDir : '';
      if (memoryRoot && path.isAbsolute(memoryRoot)) env.JARVIS_VOICE_MEMORY_ROOT = memoryRoot;
      // QA-SEC-02: the download folders (system Downloads where it really is, the Jarvis Browser's own):
      // a file read from them counts as outside content for the taint gate (engine taint.py).
      try { require('./download-folders').addDownloadFolders(env, { userDataDir: this.userDataDir }); } catch { /* the engine still knows Downloads by name */ }
      // The engine offers the brain `browse_*` tools only when the app has a browser to run them.
      if (this._webAgent) env.JARVIS_VOICE_BROWSER = '1';
      if (this._chrome) env.JARVIS_VOICE_CHROME = '1';
      // Boards on USB (Arduino plan A3): the board_* tools only while the user has Boards switched on
      // (Settings > Devices, off by default). A change reaches the engine at its next start.
      try { if (this._boards?.isEnabled?.()) env.JARVIS_VOICE_BOARDS = '1'; } catch { /* off */ }
      // Phase F: workspace_* / browser_* (the visible Jarvis Browser) / map_* only for the sides that are running.
      try {
        const sides = this._workspaceBridge && this._workspaceSides ? this._workspaceSides() || {} : {};
        if (sides.workspaces) env.JARVIS_VOICE_WORKSPACES = '1';
        if (sides.workspaces && sides.browser) env.JARVIS_VOICE_JBROWSER = '1';
        if (sides.workspaces && sides.geo) env.JARVIS_VOICE_GEOMAP = '1';
      } catch { /* off */ }
      // The work desk gets memory_remember / memory_recall / memory_forget only when there is a memory store.
      if (this._memory) env.JARVIS_VOICE_MEMORY = '1';
      // Add-ons the installer does not carry (services/addons): the brain's Claude Code CLI first on PATH,
      // the offline speech pack's packages and models. Without them the engine uses its own defaults.
      try { if (this._addons) Object.assign(env, this._addons.engineEnv(env)); } catch (err) { console.warn('[VoiceBeta] add-ons:', err?.message || err); }
      // People: the rules stage the engine starts in (off | log | enforce), so it never runs open
      // while they are on here; the stage is pushed again once it is ready (voice-07).
      env.JARVIS_IDENTITY_GATE = this.identityStartStage();
      // Plan I8: the undo store's signing key, from the key store (undo-key.js). The engine takes it out
      // of its environment as it starts; without one it uses a random key for this run, as before.
      const undoKey = undoKeys.undoKey(this.userDataDir);
      if (undoKey) env[undoKeys.ENV] = undoKey;
      // People: a new engine run numbers its stretches of speech from 1 again; main drops the old
      // run's evidence before anything of this one is read (D1, voice-beta/identity.js).
      this._identityEngineStarts();

      this._stderrTail = [];
      this.token = token;
      this.port = null;
      this._setState('starting');
      console.log(`[VoiceBeta] engine starting (${launch.shipped ? "installer's .pyc" : '.pyc in the data folder'}${runtime.launchMode === 'launcher' ? ', venv straight from the bundled Python' : ''}):`, runtime.python);

      let settled = false;
      let timer = null;
      let child = null;

      // `fatal` = a configuration problem (engine said "fatal") — the supervisor must not retry it.
      const fail = (code, message, fatal = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const error = { code, message };
        if (fatal) markFatal(error);
        if (this.child === child) {
          this.child = null;
          if (child && child.pid) killProcessTree(child.pid);
          this._setState('error', error);
        }
        reject(error);
      };

      try {
        child = spawn(runtime.python, launch.args, {
          // Install folder ke bahar: engine us folder ko "pakar" kar na baithe
          // jise update ke waqt naam badalna hota hai.
          cwd: this.userDataDir,
          env,
          windowsHide: true,
          // stdin 'ignore': engine stdin nahi parhta (Windows par pipe wali
          // stdin + DLL load ka purana jam yahan ho hi nahi sakta).
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        this.child = null;
        fail('engine_failed', `Engine could not start: ${err.message}`);
        return;
      }
      this.child = child;

      timer = setTimeout(() => {
        fail('engine_timeout', `Engine was not ready in ${Math.round(START_TIMEOUT_MS / 1000)} s. ${this._tail()}`);
      }, START_TIMEOUT_MS);

      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.event === 'ready' && Number.isInteger(message.port)) {
          if (settled || this.child !== child) return;
          settled = true;
          clearTimeout(timer);
          this.port = message.port;
          console.log(`[VoiceBeta] engine ready — port ${message.port}, pipecat ${message.pipecat}`);
          this._setState('ready');
          this._supervisor.started();
          if (launch.shipped) this._scheduleLegacyCacheSweep(runtime);
          // People: a new engine starts with speaker prints off; the app's switch is sent again.
          if (this._speakerWanted) void this._pushSpeakerSwitch();
          // The rules stage is confirmed with this engine (retried until it is).
          if (this._identityGate) void this._syncIdentityGate();
          // A new engine knows nobody: while People is on, who it is talking to is sent again.
          if (this._speakerState?.on) void this._pushSpeakerState();
          resolve();
        } else if (message.event === 'fatal') {
          fail('engine_failed', String(message.message || message.code || 'engine fatal'), true);
        } else if (message.event === 'identity_ask') {
          // People: "may the person Jarvis is dealing with do this?" (engine identity_gate.py).
          // The identity service answers; the engine waits a few seconds, then falls back by itself.
          if (this.child === child) void this._answerIdentity(message);
        } else if (message.event === 'identity_quick') {
          // People: where the next quick command's line came from (engine agent_service.py), for main's rules check.
          if (this.child === child && typeof this.onIdentityQuick === 'function') { try { this.onIdentityQuick(quickContext(message)); } catch { /* never break the reader */ } }
        } else if (message.event === 'speaker') {
          // Who is speaking (engine speaker.py): prints of one stretch of speech, for the identity
          // service only. Never logged, never sent to a window.
          if (this.child === child && typeof this.onSpeaker === 'function') { try { this.onSpeaker(message); } catch { /* never break the reader */ } }
        } else if (message.event === 'screen') {
          if (this.child === child) this._onScreen(message);
        } else if (message.event === 'pointer') {
          if (this.child === child) this._onPointer(message);
        } else if (message.event === 'live') {
          // Freefall F16: Live mode started or stopped (engine live_eye.py; voice-beta/live.js shows the sign).
          if (this.child === child) this._onLive(message);
        } else if (message.event === 'guide') {
          // Roamies plan R4: a walkthrough step's ring (engine walkthrough.py; voice-beta/guide.js).
          if (this.child === child) this._onGuide(message);
        } else if (message.event === 'draw') {
          // Free drawing: the brain's shapes for the overlay (engine draw.py; voice-beta/draw.js). Draw-only.
          if (this.child === child) this._onDraw(message);
        } else if (message.event === 'work') {
          if (this.child === child) this._onWork(message);
        } else if (message.event === 'visual') {
          if (this.child === child) this._onVisual(message);
        } else if (message.event === 'world') {
          if (this.child === child) this._onWorld(message);
        } else if (message.event === 'soul') {
          if (this.child === child) this._onSoul(message);
        } else if (message.event === 'run') {
          if (this.child === child) this._onRun(message);
        } else if (message.event === 'phone') {
          if (this.child === child) this._onPhone(message);
        } else if (message.event === 'approve') {
          if (this.child === child) this._onApprove(message);
        } else if (message.event === 'task') {
          if (this.child === child) this._onTask(message);
        } else if (message.event === 'browser') {
          if (this.child === child) void this._onBrowser(message);
        } else if (message.event === 'workspace') {
          if (this.child === child) void this._onWorkspace(message);
        } else if (message.event === 'chrome') {
          if (this.child === child) void this._onChrome(message);
        } else if (message.event === 'connector') {
          if (this.child === child) void this._onConnector(message);
        } else if (message.event === 'memory') {
          if (this.child === child) void this._onMemory(message);
        } else if (message.event === 'notes') {
          if (this.child === child) void this._onNotes(message);
        } else if (message.event === 'self') {
          // Self-awareness (engine self_state.py): a read-only question, answered by services/self.
          if (this.child === child) void this._onSelf(message);
        } else if (message.event === 'self_fact') {
          // Self-awareness (engine self_state.py `fact`): a fallback that was taken, for the decision records (voice-beta/runs.js).
          if (this.child === child) this._onSelfFact(message);
        } else if (message.event === 'board') {
          if (this.child === child) void this._onBoard(message);
        } else if (message.event === 'model_resolved') {
          // A retired model was swapped for the newest of its family (engine model_catalog.py).
          if (this.child === child) {
            console.warn(`[VoiceBeta] model ${clean(message.wanted, 120)} -> ${clean(message.using, 120)} (${clean(message.provider, 20)})`);
            // Kept for self-awareness (services/self identity: the model really in use). Read only through modelResolved().
            this._modelResolved = { at: Date.now(), child, provider: clean(message.provider, 20), wanted: clean(message.wanted, 120), using: clean(message.using, 120) };
            this._sendToWindow('voice-beta:model-resolved', { provider: clean(message.provider, 20), wanted: clean(message.wanted, 120), using: clean(message.using, 120) });
          }
        } else if (message.event === 'model_missing') {
          // Roamies plan R11: the provider said "model not found" (engine brain_ladder.note_missing).
          if (this.child === child) { try { this._onModelMissing(message); } catch (err) { console.warn('[VoiceBeta] retired model:', err?.message || err); } }
        } else if (message.event === 'screen_share') {
          if (this.child === child) this._onScreenShare(message);
        } else if (message.event === 'brain_health') {
          if (this.child === child) this._brainHealth = { at: Date.now(), providers: message.providers && typeof message.providers === 'object' ? message.providers : {} };
          if (this.child === child) this._sendToWindow('voice-beta:brain-health', { changed: clean(message.changed, 80), state: clean(message.state, 20), providers: message.providers && typeof message.providers === 'object' ? message.providers : {} });
        } else if (message.event === 'security') {
          // Only the kinds the engine may report; it cannot write sign_in and the like.
          if (this.child === child && this._onSecurity && ['tool_denied', 'command_blocked', 'approval', 'workspace_tool'].includes(message.kind)) {
            const { event: _event, kind, ...fields } = message;
            const cid = cidOf(message);
            if (fields.cid !== undefined) delete fields.cid;
            if (cid) fields.cid = cid;
            console.warn(`[VoiceBeta] security ${kind}${fields.tool ? ` tool=${clean(fields.tool, 60)}` : ''}${cid ? ` cid=${cid}` : ''}`);
            try { this._onSecurity(kind, { source: 'engine', ...fields }); } catch { /* never break the reader */ }
          }
        }
      });
      // ERROR lines and tracebacks of the engine also go to Status → Problems (services/problems.js).
      const toProblems = require('./problems').createEngineLineReader((entry) => require('./problems').current()?.record(entry));
      readline.createInterface({ input: child.stderr }).on('line', (line) => {
        try { toProblems(line); } catch { /* the list never breaks the reader */ }
        if (!line.trim()) return;
        this._stderrTail.push(line);
        if (this._stderrTail.length > STDERR_TAIL_LINES) this._stderrTail.shift();
      });

      child.on('error', (err) => fail('engine_failed', `Engine could not start: ${err.message}`));
      child.on('exit', (code, signal) => {
        const wasCurrent = this.child === child;
        if (wasCurrent) {
          this.child = null;
          this.port = null;
          this.token = null;
          this._liveEnded('engine_stopped');   // freefall F16: no engine, no Live session
          this._endScreen('stopped');
          this._overlayEvent({ event: 'pointer_clear' });
          this._failOpenWork('The engine stopped before the work finished.');
          this._failOpenVisuals();
          this._failOpenWorlds();
          this._failOpenSouls();
          this._endOpenTasks();
          this._closeBrowser('engine_stopped');
          this._approvals.clear();
          this._sendApprovalClosed(null);
          // That also closed the app's own questions (askUser) on the banner: they count as no.
          for (const settle of [...(this._localAsks?.values() || [])]) settle(false);
        }
        if (!settled) {
          fail('engine_failed', `Engine stopped right after starting (code ${code ?? signal}). ${this._tail()}`);
          return;
        }
        if (!wasCurrent || this._shuttingDown) return;
        // Hum ne khud band kiya ho to state pehle hi 'stopped' hai.
        if (this.state === 'ready') {
          console.warn(`[VoiceBeta] engine stopped unexpectedly (code ${code ?? signal}). ${this._tail()}`);
          this._setState('error', { code: 'engine_exited', message: `Engine stopped (code ${code ?? signal}). ${this._tail()}`.trim() });
          this._engineDied(code ?? signal);
        }
      });
    });
  }

  /**
   * The engine asks before an irreversible action ("Ask before irreversible actions" is on).
   * The banner is drawn by preload.js; with no window to ask in, the answer is no right away.
   */
  _sendToWindow(channel, payload) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    } catch { /* window gone */ }
  }

  /**
   * Engine ki stderr ki aakhri lines — app ke Logs panel tak jati hain. Asal
   * ghalti (Python ka "ImportError: DLL load failed …") hamesha AAKHIR mein
   * hoti hai, is liye kaatna ho to shuru se katta hai, aakhir se nahi.
   */
  _tail() {
    const lines = this._stderrTail.slice(-STDERR_REPORT_LINES).join('\n');
    return lines ? `Last lines:\n${lines.slice(-STDERR_REPORT_CHARS)}` : '';
  }

  async _request(method, route, body) {
    if (!this.child || !this.port || !this.token) throw { code: 'engine_stopped', message: 'Engine is not running.' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-jarvis-voice-token': this.token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      return { status: response.status, data };
    } catch (err) {
      throw { code: 'engine_unreachable', message: err?.message || String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async start({ character, agent, startedAt } = {}) {
    // A conversation opening, or the warm-up on the first keystroke: the user is here (plan D4).
    this._memoryUserActive();
    this._cancelIdleStop();
    const config = this._read();
    const missing = this._missing(config);
    try {
      const waitFrom = Date.now();
      await this._ensureEngine();
      const engineWaitMs = Date.now() - waitFrom;
      // Kirdar ke baghair (sirf engine garam karna ho) config nahi bheja jata —
      // aur gateway se bhi nahi poochha jata.
      const starting = Boolean(clean(character?.prompt, MAX_PROMPT_CHARS));
      // Warm-up only (the user has begun to type): the engine rests again by itself if no conversation follows.
      if (!starting && !this._session && !this._classicLive) this._scheduleIdleStop(WORK_KEEP_WARM_MS);
      let cloud = null;
      let gatewayMs = null;
      if (starting && this._mode(config) === 'cloud') {
        const gatewayFrom = Date.now();
        const opened = await this._openCloudSession(config);
        gatewayMs = Date.now() - gatewayFrom;
        if (!opened.ok) return { ok: false, code: opened.code, message: opened.message || '', missing };
        cloud = opened.cloud;
      }
      const payload = this._enginePayload(config, character, cloud, agent);
      // "Start" ka hisaab engine ke log mein (voice-beta.log) — kis qadam ne kitna waqt liya.
      if (starting) payload.timing = startTiming({ startedAt, engineWaitMs, gatewayMs });
      // Engine ka faisla: dimagh kaam bhi karega (Claude) ya sirf baat. App ki
      // chat isi se jaanti hai ke ek "baari" kab poori hui.
      let agentOn = false;
      if (starting) {
        // A conversation is opening: the memory store's background jobs wait (plan F1).
        this._memoryBusy(true);
        const pushed = await this._request('POST', '/beta/config', payload);
        if (pushed.status !== 200) {
          return { ok: false, code: pushed.data?.code || 'config_rejected', message: pushed.data?.message || '' };
        }
        agentOn = pushed.data?.config?.agent?.on === true;
        // Plan R19: the notes owner state per channel (People), which the shared config shape does not carry.
        if (this.notesFolder) await this.pushNotes();
        // Web search (aur aage koi bhi tool jo key maange) isi raaste par chale
        // jis par ye baat-cheet shuru hui — beech mein Settings badlein to bhi.
        this._session = { mode: cloud ? 'cloud' : 'custom', provider: cloud ? null : this._provider(config) };
        // The chat this conversation was opened for (the page hangs up on a chat switch): its runs name
        // it, so the memory's look back (plan D4) reads that chat. Never sent to the engine.
        const chat = typeof agent?.chat === 'string' ? agent.chat.trim() : '';
        if (RUN_CHAT.test(chat)) this._session.chat = chat;
      }
      // `clip`: is baat-cheet ke kaan clip wale hain — renderer ise "tayyar" (standby) rakh sakta hai.
      // `token` is a placeholder (engine-auth.js): main adds the real one on the way out.
      return { ok: true, url: `http://127.0.0.1:${this.port}`, token: engineAuth.pageToken(this.token), missing, agent: agentOn, clip: starting && payload.clip === true, ...(this._trimmed?.length ? { trimmed: [...this._trimmed] } : null) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err), missing };
    }
  }

  /** Chalti baat-cheet band (engine chalta rehta hai). */
  async hangup() {
    this._memoryBusy(false);
    // A run that ends after this is not tied to the chat any more (memory falls back to its own guess).
    if (this._session) delete this._session.chat;
    this._endScreen('stopped');
    if (!this.child || this.state !== 'ready') return { ok: true };
    try { await this._request('POST', '/beta/hangup'); } catch { /* engine ja chuka */ }
    return { ok: true };
  }

  /**
   * User Beta se nikla: baat-cheet band, chabiyan engine ki yaad-dasht se
   * saaf, aur thori der baad engine bhi band.
   */
  async leave() {
    this._memoryBusy(false);
    this._endScreen('stopped');
    this._session = null;
    if (!this.child) return { ok: true };
    if (this.state === 'ready') {
      try { await this._request('POST', '/beta/forget'); } catch { /* engine ja chuka */ }
    }
    this._scheduleIdleStop();
    return { ok: true };
  }

  /**
   * Thori der baad engine band — magar work desk ka koi kaam chal raha ho to us ke
   * khatam hone tak nahi, aur classic lane chuni hui ho to bilkul nahi
   * (us ka desk — pichle kaam ki yaad — aur garam engine usi ke liye hain).
   */
  _scheduleIdleStop(ms = KEEP_WARM_MS) {
    this._cancelIdleStop();
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      // A conversation that began after the timer was set (a warm-up, then the first message) is never cut by it.
      if (this._classicLive || this._session) return;
      if (this._workTasks.size > 0 || this._visualRuns.size > 0 || this._worldRuns.size > 0 || this._soulRuns.size > 0) this._scheduleIdleStop(ms);
      else this.stop();
    }, ms);
    if (typeof this._idleTimer.unref === 'function') this._idleTimer.unref();
  }

  _cancelIdleStop() {
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = null;
  }

  /** The add-ons service (services/addons): where the brain CLI and the offline speech pack are. */
  setAddons(addons) { this._addons = addons || null; }

  /**
   * An add-on was installed or removed: the engine reads where they are when it starts, so an idle
   * engine is stopped (the next conversation or task starts it again); a busy one keeps running
   * and picks the change up at its next start.
   */
  addonsChanged() {
    if (!this.child) return { restarted: false };
    if (this._classicLive || this._session || this._workTasks.size > 0 || this._visualRuns.size > 0 || this._worldRuns.size > 0 || this._soulRuns.size > 0) return { restarted: false };
    this.stop();
    return { restarted: true };
  }

  /** Engine band. */
  stop() {
    this._supervisor.stop();   // intentional: no restart
    this._cancelIdleStop();
    // Freefall F16: the child is let go before it is killed, so its exit never reaches _liveEnded: clear Live here.
    this._liveEnded('engine_stopped');
    this._endScreen('stopped');
    this._failOpenWork('The engine was stopped before the work finished.');
    this._failOpenVisuals();
    this._failOpenWorlds();
    this._failOpenSouls();
    this._endOpenTasks();
    this._closeBrowser('engine_stopped');
    this._memoryBusy(false);
    this._session = null;
    this._workCloud = null;
    const child = this.child;
    this.child = null;
    this.port = null;
    this.token = null;
    if (child && child.pid) killProcessTree(child.pid);
    if (this.state !== 'stopped') this._setState('stopped');
    return { ok: true };
  }

  /** App band ho rahi hai: poora tree, abhi (sync). */
  shutdown() {
    this._shuttingDown = true;
    this._supervisor.dispose();
    this._cancelIdleStop();
    const child = this.child;
    this.child = null;
    if (child && child.pid) killProcessTree(child.pid, { sync: true });
    this.state = 'stopped';
  }
}

// The manager's methods by area live in voice-beta/*.js. They are copied onto the class here, as if
// written in it (same `this`, not enumerable). A name defined twice is a mistake: fail at load.
for (const Part of [ConfigPart, ScreenPart, WorkPart, VisualPart, WorldPart, MeetingPart, IdentityPart, BridgesPart, ProvidersPart, RunsPart, FilesPart, GuidePart, DrawPart, LivePart]) {
  for (const name of Object.getOwnPropertyNames(Part.prototype)) {
    if (name === 'constructor') continue;
    if (Object.prototype.hasOwnProperty.call(VoiceBetaManager.prototype, name)) throw new Error(`VoiceBetaManager.${name} is defined twice`);
    Object.defineProperty(VoiceBetaManager.prototype, name, Object.getOwnPropertyDescriptor(Part.prototype, name));
  }
}

module.exports = {
  VoiceBetaManager, PROVIDERS, AVAILABLE_PROVIDERS, EXTRA_PROVIDERS, cleanOllamaUrl, cleanFallback, THINKING, MODES, VOICES, AIMS, DEFAULT_MODELS, engineLaunch, legacyBytecodeDir, startTiming,
  localBrainSkipLine,
};
