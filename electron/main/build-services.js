'use strict';
/**
 * The services: every service of the app is made here, in the order main.js made them, and put on
 * main.js's `services` object. Moved out of main.js as it stood (version 1 split, no behaviour change);
 * main.js calls it at the same point of start-up.
 *
 * `ctx` is main.js's own names: the ones read as `ctx.<name>` can change while the app runs.
 */

const path = require('path');

/** The electron folder (main.js's own): paths here were written against it. */
const ELECTRON_DIR = path.join(__dirname, '..');

function buildServices(ctx) {
  const {
    APP_NAME, AwarenessManager, BRIDGE_TOKEN, BrowserWindow, ComputerOverlay, DesktopPresence, FaceLockManager,
    FileMemoryService, GestureControl, LaunchAtLogin, MemoryService, PushToTalk, SMOKE, USER_DATA, USER_DATA_NAME,
    VisualMemoryService, VoiceBetaManager, accessEnvelope, announceWake, app, approvalGesture, assistantName,
    buildNotifyServices, chatFeed, checkOutsideUrl, createApiBridge, createAppConfig, createBilling, createChatStore,
    createCloudAccount, createContextReminders, createDirectLlm, createEvents, createLocalData, createMediaBrowser,
    createPhonePush, createPhoneServer, createToolStats, createUsageSharing, dataFolderFor, destroyAuxWindows,
    deviceLabel, dialog, facesRootFor, getSkillsLibrary, ipcIndex, ipcMain, keyStore, keys, learnedWake,
    legacySources, loadPage, localAccount, memoryRootFor, named, nativeImage, notice, noticeText, notifyReminder,
    openFixedAddress, openOutsideUrl, openOutsideUrlOrThrow, os, pageCalls, path, paths, powerMonitor, problems,
    readLanguage, readVoiceReminders, refreshLearnedWake, revealMain, services, shell, startReminderWatch,
    startWakeWord, stopWakeWord, wakeModelsDir, wakeSettings,
  } = ctx;
  const userDataDir = USER_DATA;
  const log = (level, msg) => (console[level] || console.log)(msg);
  const owner = () => localAccount().email || 'local';
  const isLocked = () => Boolean(services.faceLock?.isLocked?.());
  services.quickActions = require('../services/quick-actions').createQuickActions({
    os: () => require('../platform').current().os,
    loadRobot: () => require('../services/wayland-robot').loadRobot(),
    // Only the addresses written in quick-actions.js itself (the sites, the system's settings page).
    openExternal: (url) => openFixedAddress(shell, url, require('../services/quick-actions').FIXED_ADDRESSES),
    isLocked,
    // The desktop's own text editor, terminal, settings ... from the installed apps: the platform
    // layer's one app catalog (electron/platform/apps.js), the same one linux-desktop.js reads.
    findApp: (name) => require('../platform/apps').findApp(name),
  });
  // Sign-in is required (owner, 9 Dec 2026): while nobody is signed in, the jobs Jarvis runs on its
  // own (routines, situation reminders, follow-ups, mail checks) wait, as they do behind Face Lock.
  // Only when accounts exist in this build; a build without them runs on this PC alone.
  const signedOut = () => {
    try { return require('../services/signin-gate').heldWhileSignedOut(services.account?.status?.()); } catch { return false; }
  };
  // A smoke run of a dev build that skips the sign-in screen (never a packaged app) is not held, as in windowMayAct below.
  const smokeSkipsSignIn = require('../services/signin-gate').smokeSkipsSignIn({ smoke: SMOKE, env: process.env });
  const heldOrLocked = () => isLocked() || (signedOut() && !smokeSkipsSignIn);
  // What the window may start or change (a chat turn, a work-desk task, a skill, the never-run list, a
  // clipboard action): not behind Face Lock, nor while signed out. Smoke runs of a dev build that skip the
  // sign-in screen are let through (signin-gate.js).
  services.windowMayAct = () => !isLocked() && (!signedOut() || require('../services/signin-gate').smokeSkipsSignIn({ smoke: SMOKE, env: process.env }));
  require('./ipc/skills-handlers').setSkillsGate(services.windowMayAct);

  services.chatStore = createChatStore({ getFilePath: paths.getChatsPath });
  try { services.toolStats = createToolStats({ userDataDir, log: console }); } catch (err) { console.warn('[ToolStats] could not start:', err?.message || err); }
  services.account = createCloudAccount({ configFile: path.join(ELECTRON_DIR, 'cloud.json'), sessionFile: path.join(userDataDir, 'account.json'), keyStore, log: console });
  services.appConfig = createAppConfig({ cacheFile: path.join(userDataDir, 'app-config.json'), getProject: () => services.account.publicConfig(), log: console, isPackaged: app.isPackaged });
  services.appConfig.refresh().catch(() => {});
  // Usage records go out only after the user turned on "Share usage statistics" (off by default).
  services.usageSharing = createUsageSharing({ userDataDir });
  services.record = createEvents({ getProject: () => services.account.publicConfig(), getToken: () => services.account.token(), appVersion: app.getVersion(), deviceId: () => ctx.machineId, allowed: () => services.usageSharing.enabled(), log: console });
  services.billing = createBilling({ account: services.account, appConfig: services.appConfig, base: accessEnvelope, // The licence-device row carries a label that does not identify the PC ("Windows PC · 3f9a"), never its
  // hostname; slots are matched on the device id.
  device: () => ({ id: ctx.machineId, name: deviceLabel({ os: require('../platform').current().os, id: ctx.machineId }) }), log: console });
  services.phonePush = createPhonePush({ account: services.account, log: console, sign: (event, payload) => services.devices?.sign({ event, payload }) ?? null });
  // S05 / T-047: one rule table (services/safety), consulted beside People's ipc-gate, the engine's tool question and
  // phone requests. Enforced by default: a phone request the table refuses more strictly than today is refused
  // (saving a note, changing the character). A developer can set <userData>/safety-rules.json to rules_mode 'log',
  // which only writes disagreements to the security log. Never a key or a message in it.
  try { require('../services/safety').configure({ file: path.join(userDataDir, 'safety-rules.json'), record: (kind, fields) => ctx.securityLog?.record(kind, fields) }); } catch (err) { console.warn('[Safety] rule table:', err?.message || err); }
  // Running / needs-input background tasks shown on the phone (Supabase broadcast, batched).
  // Trusted devices (S03 / S04, docs/DEVICE_PROTOCOL.md): the encrypted list of enrolled phones,
  // enrolment and the request gate. Its events go to the page (useRemoteLink.ts tells the phone).
  let enrolNoticeAt = 0;
  services.devices = require('../services/devices').createDeviceTrust({
    file: path.join(userDataDir, 'trusted-devices.json'),
    keyStore,
    isSignedIn: () => Boolean(services.account?.status?.().signedIn),
    accountId: () => String(services.account?.status?.().userId || ''),
    isLocked,
    log: console,
    onEvent: (name, payload) => {
      try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.send(name, payload); } catch { /* window gone */ }
      if (name === 'devices:enrolled' || name === 'devices:revoked') ctx.securityLog?.record(name === 'devices:enrolled' ? 'device_enrolled' : 'device_revoked', {});
      // A phone waits for the user to compare the code: say so outside the app too (at most every 30 s).
      if (name === 'devices:enrol-asked' && Date.now() - enrolNoticeAt > 30000) {
        enrolNoticeAt = Date.now();
        try {
          const { Notification } = require('electron');
          if (!Notification.isSupported || Notification.isSupported()) new Notification({ title: named(noticeText('phone.link.title')), body: named(noticeText('phone.link.body', { name: String(payload?.name || noticeText('phone.link.aPhone')).slice(0, 60) })) }).show();
        } catch { /* no notification: Settings still shows it */ }
      }
    },
  });
  // The task list goes out only while a device allowed to see progress has a live session.
  services.phoneTasks = require('../services/phone-push').createPhoneTaskFeed({ send: (list) => (list.length && !services.devices?.anyLive('progress') ? Promise.resolve({ ok: false, code: 'no_device' }) : services.phonePush.broadcastTasks(list)) });
  // The phone page needs the account's push key to turn notifications on: make it early.
  setTimeout(() => { services.phonePush.prepare().catch(() => {}); }, 8000);
  services.apiBridge = createApiBridge({ bridgeToken: BRIDGE_TOKEN, billing: services.billing, account: services.account, appConfig: services.appConfig, appVersion: app.getVersion(), log: console });
  services.phone = createPhoneServer({
    phoneDir: path.join(ELECTRON_DIR, '..', 'phone'),
    certFile: path.join(userDataDir, 'phone-cert.json'),
    // R4-DATA-1: the certificate's private key lives in the OS secure store (key-store.js), not beside the certificate.
    keyVault: {
      read: () => keyStore.readObject(path.join(userDataDir, 'phone-key.json'))?.key || '',
      write: (key) => keyStore.writeObjectDurable(path.join(userDataDir, 'phone-key.json'), { key }).then(() => keyStore.encryptionAvailable(), () => false),
    },
    // hostedUrl: the same page on the web, where the browser allows notifications (see phone/app.js `setupPush`).
    getConfig: () => { const c = services.account.publicConfig(); const hosted = services.account.status?.().phoneUrl || ''; return c ? { supabaseUrl: c.url, publishableKey: c.key, ...(/^https:\/\//i.test(hosted) ? { hostedUrl: hosted } : null) } : {}; },
    log: console,
  });
  services.localData = createLocalData({ userDataDir, log: console });
  services.localData.start().catch((err) => console.warn('[LocalData] could not start:', err?.message || err));
  services.mediaBrowser = createMediaBrowser({ isFaceLocked: isLocked, log: console });
  // play_media / media controls (voice and chat) reach the PC through these two channels.
  services.mediaBrowser.register();
  services.launchAtLogin = new LaunchAtLogin({ app, userDataDir, isPackaged: app.isPackaged, log: console });
  services.launchAtLogin.registerIpc(ipcMain);

  // The one emergency stop (services/emergency-stop.js): Ctrl+Alt+Esc, the HUD's Esc, the floating window's
  // Stop and a stop from inside the engine all reach the engine's screen work and open approval
  // questions, write one security-log entry and tell the page ('emergency-stop:event').
  services.emergencyStop = require('../services/emergency-stop').createEmergencyStop({
    targets: {
      engine: (reason) => services.voiceBeta?.emergencyStop?.(reason) ?? { ok: true, engine: false },
      // Chrome control (B9): every handed tab is let go, commands waiting for the extension end.
      chrome: (reason) => services.chromeControl?.emergencyStop?.(reason) ?? { ok: true, released: 0 },
      asks: () => services.voiceBeta?.declineOpenAsks?.() ?? { ok: true, declined: 0 },
      // Jarvis Browser automation: the running action ends, queued ones are dropped (services/browser/automation.js).
      browser: (reason) => services.browserAutomation?.stopAll?.(reason) ?? { ok: true, running: false },
      // The engine's workspace_* / browser_* / map_* calls still running in the app answer 'stopped' (workspaces/engine-bridge.js).
      workspaces: (reason) => services.workspaceEngine?.stopAll?.(reason) ?? { ok: true, stopped: 0 },
      // 'tasks': workspace tasks register their own stop with services.emergencyStop.addStopHook(name, fn) (Phase H hook point).
    },
    notify: (payload) => {
      // R6: the emergency stop also ends a teach-by-showing recording (its steps are kept as a draft).
      if (payload?.phase === 'stopping') { try { void services.teach?.emergency('emergency'); } catch { /* */ } }
      // Self-awareness (services/self): its roll-up job stops with the emergency stop. Nothing happens while it is off.
      try { services.self?.emergencyStop?.(); } catch { /* self-awareness is optional */ }
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.send('emergency-stop:event', payload);
    },
    globalShortcut: require('electron').globalShortcut,
  });
  // Workspace tasks and workflows (Phase G): stopped with everything else (voice-beta/work.js stopWorkspaceTasks).
  services.emergencyStop.addStopHook?.('workspace-tasks', () => services.voiceBeta?.stopWorkspaceTasks?.() ?? { ok: true, stopped: [] });
  services.overlay = new ComputerOverlay({
    onStop: () => { void services.emergencyStop.stopAll('overlay'); },
    // Roamies plan R4: Esc while only a walkthrough's ring shows ends that walkthrough, not everything.
    onGuideStop: () => { void services.voiceBeta?.stopWalkthrough?.(); },
    isLocked,
  });
  // Plan R6 "Teach by showing" (services/teach/recorder.js): off by default. The recording sign is the
  // overlay's (Windows only, so the recorder is too); Ctrl+Alt+Esc is held while it records; a skill is
  // saved only after the user's yes in this dialog (main process), through the skills library's save.
  services.teach = require('../services/teach/recorder').createTeachRecorder({
    userDataDir,
    available: () => require('../platform/supports').supports('computer.hud'),
    overlay: services.overlay,
    emergencyStop: services.emergencyStop,
    getLibrary: () => require('./ipc/skills-handlers').getSkillsLibrary(),
    isLocked,
    notify: (payload) => { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.send('teach:event', payload); },
    confirm: async ({ name, kept, textKept, workflows }) => {
      const { named } = require('../services/assistant-name');
      const stepsText = (n) => notice(n === 1 ? 'dialog.teach.step' : 'dialog.teach.steps', { n });
      const options = {
        type: 'question', buttons: [notice('dialog.teach.save'), notice('dialog.teach.cancel')], defaultId: 1, cancelId: 1, noLink: true,
        title: notice('dialog.teach.title'),
        // The skill's own name goes in after named(), so a name that says "Jarvis" stays as the user wrote it.
        message: named(notice('dialog.teach.message')).replace('{name}', () => String(name)),
        detail: named([
          notice('dialog.teach.kept', { steps: stepsText(kept), text: textKept ? stepsText(textKept) : notice('dialog.teach.none') }),
          notice('dialog.teach.use', { parts: workflows > 1 ? notice('dialog.teach.parts', { n: workflows }) : '' }),
          notice('dialog.teach.recording'),
        ].join('\n\n')),
      };
      const win = ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow : null;
      const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
      return response === 0;
    },
  });
  services.teach.registerIpc(ipcMain);

  // Smoke runs do not start Awareness (its thoughts are real model calls) unless AXE_SMOKE_AWARENESS=1.
  const { smokeHoldsAwareness } = require('../services/smoke-gates');
  services.awareness = new AwarenessManager({ userDataDir, held: () => (smokeHoldsAwareness({ smoke: SMOKE, env: process.env }) ? 'smoke run; AXE_SMOKE_AWARENESS=1 starts it' : '') });
  ipcIndex.setAwarenessManager(services.awareness);

  services.memory = new MemoryService({
    rootDir: path.join(userDataDir, 'memory'),
    ownerProvider: owner,
    enabled: process.env.JARVIS_MEMORY !== '0' && process.env.AXE_MEMORY !== '0',
    // A second copy of each memory backup outside the app's own folder (Memory page switch, on unless turned off),
    // so a damaged or deleted app folder does not take the backups with it. It is in the Jarvis data folder, which
    // "Delete all my data" removes whole; a smoke run's data folder is inside its own profile (dataFolderFor), and
    // any other profile than the real one gets a folder of its own, so it never prunes the real profile's copies.
    mirrorRoot: (() => { try { return path.join(dataFolderFor(app), 'memory-backups', ...(USER_DATA_NAME === 'jarvis' ? [] : [USER_DATA_NAME])); } catch { return null; } })(),
    log,
  });
  // The digest's model call is made here with the user's own key (services/memory/llm-direct.js).
  // The Claude key lives with the voice engine's settings (voice-beta-manager.js), not with the other keys.
  services.memory.setLlm(createDirectLlm({
    keys: { ...keys, anthropic: () => { try { return services.voiceBeta?.savedKey?.('anthropic') || ''; } catch { return ''; } } },
    // Round 3: with a brain on this PC or network (Ollama), conversation text never goes to a cloud
    // model for the digest, whatever keys are saved. Unreadable settings count as local.
    localBrain: () => services.voiceBeta.brainIsLocal(),
    // Plan I4: the digest's calls are in the usage log too (numbers and the model id only), so the
    // Status page's totals count them. Written next to the engine's own lines (services/usage-log.js).
    onUsage: (use) => { require('../services/usage-log').record({ documentsDir: app.getPath('documents'), kind: 'memory_digest', ...use }); },
  }));
  ipcIndex.setMemoryService(services.memory);
  // Plan D12: the digest kept something new from a conversation; tell the user where to see it.
  // The notify centre's cooldown and quiet hours apply; never sent to the phone.
  services.memory.on('learned', ({ memories } = {}) => {
    const n = Number(memories) || 0;
    if (n < 1) return;
    services.notifyCenter?.notify({
      key: 'memory-learned',
      title: noticeText('memory.learned.title'),
      body: n === 1 ? noticeText('memory.learned.one') : noticeText('memory.learned.many', { n }),
      priority: 'low',
    });
  });
  // Plan D4: the look back after a task suggested a memory note or skill; it waits for the user's
  // Approve or Dismiss on the Memory page. Same quiet rules; never sent to the phone.
  services.memory.on('drafted', () => {
    services.notifyCenter?.notify({
      key: 'memory-drafted',
      title: noticeText('memory.drafted.title'),
      body: noticeText('memory.drafted.body'),
      priority: 'low',
    });
  });

  services.fileMemory = new FileMemoryService({
    // A test profile keeps its notes inside its own folder; only the real app uses the shared memory folder.
    rootDir: USER_DATA_NAME === 'jarvis' ? memoryRootFor(app.getPath('appData')) : path.join(app.getPath('userData'), 'Memory'),
    ownerProvider: owner,
    enabled: process.env.JARVIS_FILE_MEMORY !== '0' && process.env.AXE_FILE_MEMORY !== '0',
    // The one-time move of older memory into the notes folder (file-memory/migrate.js) reads these.
    legacy: legacySources({ memoryRoot: services.memory.rootDir, dataDir: dataFolderFor(app), userDataDir }),
    openSqlite: (file) => { const Sqlite = require('../services/memory/db').loadDriver(); if (!Sqlite) throw new Error('sqlite_unavailable'); return new Sqlite(file, { readonly: true, fileMustExist: true }); },
    log,
  });
  ipcIndex.setFileMemoryService(services.fileMemory);

  services.visualMemory = new VisualMemoryService({
    fileMemory: services.fileMemory, nativeImage, clipboard: require('../services/clipboard-compat').createClipboard(require('electron')),
    facesRoot: facesRootFor(app.getPath('appData')), ownerProvider: owner, log,
  });
  ipcIndex.setVisualMemoryService(services.visualMemory);

  services.faceLock = new FaceLockManager({ userDataDir });
  ipcIndex.setFaceLockManager(services.faceLock);
  try { services.faceLock.attachPowerMonitor(powerMonitor); } catch (err) { console.warn('[FaceLock] powerMonitor:', err?.message); }

  // People and identity (several people, one Jarvis): off until it is switched on in Settings.
  // Templates, PIN records and every "who is this" and "may they" answer stay in this process.
  services.identity = require('../services/identity').createIdentityService({
    userDataDir,
    ownerProvider: owner,
    isProtected: () => services.faceLock.isSupported(),
    audit: (kind, fields) => ctx.securityLog?.record(kind, fields),
    send: (event) => {
      const win = ipcIndex.getMainWindow();
      try { if (win && !win.isDestroyed()) win.webContents.send('identity:event', event); } catch { /* window gone */ }
      // The engine makes speaker prints only while People is on and somebody agreed to voice matching.
      if (event?.type === 'changed') syncSpeakerPrints();
    },
    log: console,
    // A People database that fails SQLite's quick check on open is said in Status, Problems (identity/service.js _reportDamage).
    reportProblem: (entry) => problems.record(entry),
    // The speaker-print model does not ship. Settings shows People only when it is on this PC (or People is already on).
    speakerModelPresent: () => require('../services/addons/offline-models').speakerModelPresent(wakeModelsDir()),
  });
  ipcIndex.setIdentityService(services.identity);
  // Before the first Owner is made, the Face Lock PIN is asked when Face Lock is set up (CORE-14).
  services.identity.attachInstallProof({ isSetUp: () => services.faceLock.isEnabled(), check: (pin) => services.faceLock.verifyPin({ pin, purpose: 'manage' }) });
  const identityGlue = require('../services/voice-beta/identity');
  const syncSpeakerPrints = () => {
    try { void services.voiceBeta?.setSpeakerPrints(services.identity.wantsSpeakerPrints()); } catch { /* the engine is optional */ }
    // The engine asks "may they" before a tool call only while People is on.
    try { void services.voiceBeta?.setIdentityGate(identityGlue.identityGateOf(services.identity)); } catch { /* the engine is optional */ }
    // Who the engine is talking to and whether their memory may be used now (memory-scope.js sends
    // it on through `onSpeakerState` when it changed). People off: `{ on: false }`, once.
    try { services.memoryScope?.refresh('change'); } catch { /* the engine is optional */ }
  };
  // A locked screen, a sleeping PC or a locked app: whoever comes back proves themselves again.
  for (const name of ['lock-screen', 'suspend']) powerMonitor.on(name, () => { try { services.identity.reset(name); } catch { /* */ } });

  // People, each person's own memory (services/identity/memory-scope.js): off until its switch is
  // turned on in Settings. While it is off the memory services above are handed out untouched.
  // On: the Owner keeps the existing memory, every other person who agreed gets a folder of their
  // own under identity/<account>/people/<id>/memory, and whose memory a moment belongs to is
  // decided there, from who is speaking or at the screen. No model is handed to a person's own
  // store, so no digest runs for it in this version.
  services.memoryScope = require('../services/identity/memory-scope').createMemoryScope({
    identity: services.identity,
    ownerMemory: () => services.memory,
    ownerNotes: () => services.fileMemory,
    openMemory: (dir) => new MemoryService({ baseDir: dir, enabled: process.env.JARVIS_MEMORY !== '0' && process.env.AXE_MEMORY !== '0', log }),
    openNotes: (dir) => new FileMemoryService({ rootDir: dir, ownerProvider: () => 'notes', enabled: process.env.JARVIS_FILE_MEMORY !== '0' && process.env.AXE_FILE_MEMORY !== '0', legacy: {}, log }),
    talking: () => Boolean(services.voiceBeta?.inConversation?.()),
    onSpeakerState: (state) => { try { void services.voiceBeta?.setSpeakerState(state); } catch { /* the engine is optional */ } },
    log: console,
  });
  services.identity.attachMemoryScope(services.memoryScope);
  // A deleted person's memory folder goes with them.
  services.identity.onProfileDeleted((id) => { services.memoryScope.removePerson(id); });
  // The page's memory handlers and the chat feed ask the scope whose memory a call or a turn is.
  ipcIndex.setMemoryScope(services.memoryScope);
  chatFeed.setRouter(services.memoryScope);
  // Picture memories are kept in the notes folder: the same rule decides whose folder.
  Object.defineProperty(services.visualMemory, 'fileMemory', { configurable: true, get: () => services.memoryScope.fileMemory() });

  // Controlled browser for the brain (browse_* tools): own session, public sites only.
  // Web agent safety (P3/P4 ports): settings + security:verify; important web actions ask on the approval banner.
  services.webSafety = require('./ipc/web-safety-handlers').registerWebSafety({ userDataDir, getSecurityLog: () => ctx.securityLog, isLocked });
  services.webAgent = new (require('../services/web-agent').WebAgent)({
    onSecurity: (kind, fields) => ctx.securityLog?.record(kind, fields),
    getSettings: () => services.webSafety.get(),
    askUser: (q) => (heldOrLocked() || !services.voiceBeta || typeof services.voiceBeta.askUser !== 'function' ? Promise.resolve(false) : services.voiceBeta.askUser(q)),
  });
  // Status → Problems: the list, the report for a coding agent, saving and clearing it, the page's own reports.
  require('./ipc/problems-handlers').registerProblems({ problems });
  // Jarvis working its own interface (operate_app): important controls wait for the user's Approve.
  require('./ipc/app-control-handlers').registerAppControl({
    isLocked: heldOrLocked,
    askUser: (q) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(q) : Promise.resolve(false)),
    onSecurity: (kind, fields) => ctx.securityLog?.record(kind, fields),
  });
  // Chrome control (B9): the user's own signed-in Chrome, tabs they hand over, sites they allow; off until switched on.
  try {
    services.chromeControl = require('./ipc/chrome-control-handlers').registerChromeControl({
      userDataDir,
      isLocked: heldOrLocked,
      askUser: (q) => (heldOrLocked() || !services.voiceBeta?.askUser ? Promise.resolve(false) : services.voiceBeta.askUser(q)),
      getWindow: () => ctx.mainWindow,
      log: console,
    });
    if (!ctx.safeMode) void services.chromeControl.start();
  } catch (err) { console.warn('[ChromeControl] could not start:', err?.message || err); }
  services.voiceBeta = new VoiceBetaManager({
    chromeControl: services.chromeControl,
    webAgent: services.webAgent,
    // The work desk's memory_* tools (engine app_memory.py) save to the same memory store.
    memory: services.memory,
    userDataDir,
    // Self-awareness (services/self): a refused tool or an answered approval may become a decision record. Nothing happens while it is off.
    onSecurity: (kind, fields) => { ctx.securityLog?.record(kind, fields); try { services.self?.onSecurity?.(kind, fields); } catch { /* self-awareness is optional */ } },
    onTask: (task) => { try { services.phoneTasks?.update(task); } catch { /* phone is optional */ } try { services.self?.onTask?.(task); } catch { /* self-awareness is optional */ } try { services.self?.notify('task'); } catch { /* self-awareness is optional */ } try { if (task?.workspaceId) services.workspaces?.taskSync(task); } catch { /* the workspace link is optional */ } },
    getAppGeminiKey: () => keys.gemini() || null,
    getAppOpenRouterKey: () => keys.openrouter() || null,
    // Starting work from the window (a chat turn, a work-desk task, the Visual Hub, the world brief) is held
    // while Face Lock is on or the account is signed out, like mail, docs and routines; stopping stays open.
    // Smoke runs of a dev build that skip the sign-in screen are let through (signin-gate.js).
    isAllowed: () => services.windowMayAct(),
    getCloudState: () => ({ signedIn: false, active: false }),
    getCloudAccess: async () => ({ ok: false, code: 'cloud_signin' }),
    // Each finished piece of work (counts and kind only, never what was said) goes to `events`.
    getLanguage: readLanguage,
    phoneReady: () => Boolean(services.account && services.account.status().signedIn),
    sendToPhone: (text) => services.phonePush.send(text),
    recordRun: (run) => {
      const keep = {};
      for (const name of ['mode', 'route', 'trigger', 'origin', 'status', 'errorKind', 'steps', 'toolCalls', 'toolErrors', 'held', 'refused', 'durationMs']) if (run && run[name] != null) keep[name] = run[name];
      if (Array.isArray(run?.tools)) keep.tools = run.tools.slice(0, 20).map((t) => (typeof t === 'string' ? t.slice(0, 40) : t?.name ? String(t.name).slice(0, 40) : null)).filter(Boolean);
      services.record?.('agent_run', keep);
      // Per tool, per day: calls, failures and time, for Status → AI brain (tool-stats.js).
      services.toolStats?.record?.(run?.tools);
      // ...and the last runs' execution attempts, each on its own (R3-AI-7). Kept on this PC only.
      services.toolStats?.recordRun?.(run);
      // Plan D4: a finished task with several tool calls may be looked back on (off unless the user turned it on).
      try { services.memory?.noteRun?.(run); } catch { /* memory is optional */ }
      // A turn that read a web page, mail, a file or the screen: its conversation is marked in memory (store.js `external`).
      try { (services.memoryScope || services.memory)?.noteOutside?.(run); } catch { /* memory is optional */ }
      // Self-awareness (services/self): a turn in which something went wrong gets one reflection (rules only), and a
      // finished run may start the daily roll-up. Nothing happens while its switch is off.
      try { services.self?.onRun?.(run); } catch { /* self-awareness is optional */ }
      try { services.self?.notify('run'); } catch { /* self-awareness is optional */ }
    },
  });
  // Memory meaning search (D3): embeddings from the user's own Ollama, when one is set.
  try {
    services.memory?.setEmbeddings?.({ getBaseUrl: () => { try { return services.voiceBeta?.getConfig?.()?.ollama?.url || ''; } catch { return ''; } } });
  } catch (err) { console.warn('[Main] memory embeddings:', err?.message || err); }
  services.voiceBeta.setOverlay(services.overlay);
  // Emergency stop: one that began in the engine (its stop_all.py) is followed by the app's parts; Ctrl+Alt+Esc
  // is held while the engine has screen hands (Windows or a Wayland portal desktop, screen setting on). Taken by another app: status says so.
  services.voiceBeta.onEmergencyStop = () => { void services.emergencyStop.stopAll('voice', { skip: ['engine'] }); };
  try { services.emergencyStop.setHeld('engine-screen', services.voiceBeta.screenHandsOn()); } catch (err) { console.warn('[EmergencyStop] shortcut:', err?.message || err); }
  // Switched on or off in Settings later: the key follows at once, not at the next start.
  services.voiceBeta.onScreenSwitched = (on) => { try { services.emergencyStop.setHeld('engine-screen', on); } catch (err) { console.warn('[EmergencyStop] shortcut:', err?.message || err); } };
  services.voiceBeta.setFileMemory(services.fileMemory);
  // People, each person's own memory: the work desk's memory tools and notes folder follow the person at the screen.
  services.voiceBeta.setMemoryScope(services.memoryScope);
  try { services.voiceBeta.setSkills(getSkillsLibrary()); } catch (err) { console.warn('[VoiceBeta] skills:', err?.message); }
  // Plan S6: mail / calendar / smart-home tools only when they can work (asked when a conversation starts).
  // Plan R5: show_card only while answer cards are on.
  try { services.voiceBeta.setToolAvailability(() => require('../services/answer-cards').withCardTools(require('../services/tool-availability').unavailableTools({ mail: services.mailCalendar, home: services.home }), services.answerCards)); } catch (err) { console.warn('[VoiceBeta] tool availability:', err?.message); }
  ipcIndex.setVoiceBetaManager(services.voiceBeta);
  // Main's own yes / no question (R3-SEC-2, R3-SEC-3): for the few things a page must not decide alone -
  // loosening the approvals, starting a program as a connector. A yes typed by the engine's screen hands is no yes.
  ctx.ownQuestion = require('../services/own-question').createOwnQuestion({
    dialog,
    getWindow: () => ctx.mainWindow,
    syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null),
    record: (fields) => ctx.securityLog?.record('risky_action', fields),
  });
  ipcIndex.setOwnQuestion(ctx.ownQuestion);
  ipcIndex.setLanguageReader(readLanguage);
  // Add-ons the installer does not carry for licence reasons (services/addons, LICENSE_AND_DISTRIBUTION_AUDIT.md):
  // the brain's Claude Code CLI and the offline speech packs, fetched only on the user's yes (Settings > Brain / Voice).
  try {
    const { Addons, publicState } = require('../services/addons');
    services.addons = new Addons({
      userDataDir,
      localOnly: () => require('../services/local-only').enabled(),
      onChange: (_id, state) => { try { ctx.mainWindow?.webContents.send('addons:changed', publicState(state)); } catch { /* window gone */ } },
      onInstalled: (id) => {
        try { services.voiceBeta?.addonsChanged?.(); } catch { /* next start picks it up */ }
        // Safe mode starts nothing on its own; the page's wake line is told either way (installed: listening; removed: why not).
        if (id === 'offline-speech') { try { if (wakeSettings().enabled && !ctx.safeMode && !ctx.quitting) startWakeWord(); } catch { /* the wake word starts with its switch */ } announceWake(); }
      },
      onBeforeRemove: (id) => { if (id === 'offline-speech') { try { stopWakeWord(); } catch { /* not running */ } } },
    });
    services.voiceBeta.setAddons(services.addons);
    require('./ipc/addons-handlers').registerAddons({ getAddons: () => services.addons, isLocked: heldOrLocked });
  } catch (err) { console.warn('[Addons] could not start:', err?.message || err); }
  // Roamies plan R11: a retired model was replaced (switch on): the user is told once.
  services.voiceBeta.onModelReplaced = ({ provider, from, to }) => {
    try { services.notifyCenter?.notify?.({ key: `model-replaced-${provider}`, title: notice('model.replaced.title'), body: notice('model.replaced.body', { provider, from, to }), priority: 'normal' }); } catch { /* the log line is enough */ }
  };
  // Something the user must do (the desktop's screen sharing was stopped): told once, by the notify center.
  services.voiceBeta.onNotice = ({ key, title, body }) => {
    try { services.notifyCenter?.notify?.({ key, title, body, priority: 'normal' }); } catch { /* the Problems entry is enough */ }
  };
  // People: the engine's speaker prints go to the identity service, which answers "who is speaking".
  // Every stretch goes (CORE-01): one too short or too quiet to print names nobody, and the service
  // judges a spoken request by all the stretches behind it.
  services.voiceBeta.onSpeaker = (message) => { services.identity?.observeVoice(identityGlue.voiceEvidence(message)); };
  services.voiceBeta.onIdentityAsk = (ask) => (typeof services.identity.answerToolAsync === 'function' ? services.identity.answerToolAsync(ask) : services.identity.answerTool(ask));
  // S05: the rule table is written down beside People's answer (services/safety, log-only here); the answer goes back untouched.
  { const peopleAnswer = services.voiceBeta.onIdentityAsk; services.voiceBeta.onIdentityAsk = (ask) => require('../services/safety').observeEngineAsk(ask, peopleAnswer(ask)); }
  // The stage a new engine starts in (JARVIS_IDENTITY_GATE): a store that cannot be opened answers "enforce" there.
  services.voiceBeta.identityGateSource = () => identityGlue.identityGateOf(services.identity);
  // Quick commands: the rules are asked in `quick:run`, with where the line came from (engine stdout "identity_quick").
  services.quickGate = require('../services/voice-beta/identity-quick').createQuickGate({
    getService: () => services.identity,
    isTalking: () => Boolean(services.voiceBeta?.inConversation?.()),
    log: console,
    // HS-06: a People member who is not the Owner opens a terminal only after a yes on the approval banner.
    askUser: (ask) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(ask) : Promise.resolve(false)),
  });
  services.voiceBeta.onIdentityQuick = (context) => services.quickGate.note(context);
  // A new engine run numbers its stretches from 1 again: nothing heard in the old run is used (D1).
  services.voiceBeta.onEngineStart = () => {
    try { services.identity?.voiceEngineStarted?.(); } catch (err) { console.warn('[Identity] new engine run:', err?.message || err); }
    services.quickGate.reset();
  };
  // People: who said what in meeting notes. The speakers of a meeting are linked and named in this process only.
  services.voiceBeta.meetingSpeakers = require('../services/identity/meeting-speakers').createMeetingSpeakers({ identity: () => services.identity });
  syncSpeakerPrints();

  services.presence = new DesktopPresence({ userDataDir, loadPage, isLocked, openMain: revealMain });
  services.presence.registerIpc();
  // While the screen HUD shows Jarvis working the screen, the floating window lets clicks through.
  if (services.overlay) services.presence.watchScreenAgent(services.overlay);
  // Plan R5: answer cards beside the floating orb (while it is on screen) or the mouse; off by default.
  try {
    const { AnswerCards } = require('../services/answer-cards');
    services.answerCards = new AnswerCards({
      userDataDir,
      loadPage,
      isLocked: heldOrLocked,
      orbBounds: () => { const p = services.presence; const w = p?.overlay; return p?.overlayOnScreen && w && !w.isDestroyed() ? w.getBounds() : null; },
      isMainSender: (event) => Boolean(ctx.mainWindow && !ctx.mainWindow.isDestroyed() && event?.sender === ctx.mainWindow.webContents),
    });
    services.answerCards.registerIpc();
    services.answerCards.watchLock({ faceLock: services.faceLock, powerMonitor });
  } catch (err) { console.warn('[AnswerCards] could not start:', err?.message || err); }
  // The floating window's Stop is also the emergency stop (only from that window; presence forwards it to the page too).
  ipcMain.on('presence:command', (event, command) => {
    const floating = services.presence?.overlay;
    if (command?.type === 'stop-work' && floating && !floating.isDestroyed() && event.sender === floating.webContents) void services.emergencyStop.stopAll('floating');
  });
  services.gesture = new GestureControl({ userDataDir, loadPage, isLocked, onSummon: revealMain });
  services.gesture.registerIpc();
  services.ptt = new PushToTalk({ userDataDir, isLocked });
  services.ptt.registerIpc();
  // Plans R2 and R8 (docs/ROAMIES_IDEAS_PLAN.md): ask about an area of the screen (Ctrl+Shift+A, the orb's
  // button) and ask beside the mouse (Ctrl+Shift+Space). Both off by default; each hotkey is held only while on.
  try {
    services.ask = require('../services/area-select').createAskFeatures({
      userDataDir, loadPage, isLocked: heldOrLocked, ipcMain, faceLock: services.faceLock, title: named(APP_NAME), log: console,
      getMainWindow: () => ctx.mainWindow,
      otherShortcuts: () => ['Control+Alt+Escape', 'CommandOrControl+Alt+G', services.ptt?._state?.().shortcut],
    });
  } catch (err) { console.warn('[Ask] could not start:', err?.message || err); }
  // The cockpit link (services/cockpit-link): a separate interface on this PC shows Jarvis and talks to it. Off by default.
  try {
    services.cockpitLink = require('../services/cockpit-link').createCockpitLink({
      userDataDir,
      calls: pageCalls,
      relay: () => services.ask?.relay ?? null,
      presence: () => services.presence,
      mayAct: () => services.windowMayAct(),
      decline: (id) => { try { approvalGesture.forget(id); } catch { /* nothing shown */ } return services.voiceBeta.answerApproval({ id, approved: false }); },
      stopAll: () => services.emergencyStop.stopAll('floating'),
      revealMain: () => { if (services.cockpitUi?.status().showing) services.cockpitPages.front(); else revealMain(); },
      answered: () => services.cockpitPages?.answered(),
      leaveCockpit: () => { void services.cockpitUi?.leave(); },
      toPage: (channel, data) => { try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.send(channel, data); } catch { /* its page is loading */ } },
      pages: { list: require('../services/cockpit-pages').PLACES, open: (...a) => services.cockpitPages.open(...a), place: (...a) => services.cockpitPages.place(...a), close: (...a) => services.cockpitPages.close(...a) },
      openLink: (url) => { const ok = checkOutsideUrl(url).ok; if (ok) void openOutsideUrl(shell, url); return { ok }; },
      unavailable: () => services.voiceBeta.blockedTools(),
      getLanguage: readLanguage,
      record: (kind, fields) => ctx.securityLog?.record(kind, fields),
      log: console,
    });
    services.presence.setLink(services.cockpitLink.tap);
    services.voiceBeta.onApproval = (kind, ask) => services.cockpitLink.approval(kind, ask);
    require('./ipc/cockpit-link-handlers').registerCockpitLink({ link: services.cockpitLink, clipboard: require('../services/clipboard-compat').createClipboard(require('electron')) });
    if (!ctx.safeMode) void services.cockpitLink.begin();
    // The cockpit as Jarvis's second interface (services/cockpit-ui.js). Off by default; the present one stays as it is.
    const { screen, desktopCapturer, systemPreferences, globalShortcut, clipboard, nativeImage } = require('electron');
    services.cockpitPages = require('../services/cockpit-pages').createCockpitPages({ main: () => ctx.mainWindow, origin: () => services.cockpitUi.origin(), area: () => services.cockpitUi.area(), over: (w, seat) => services.cockpitUi.over(w, seat), gone: (w, home) => services.cockpitUi.gone(w, home), log: console });
    services.cockpitUi = require('../services/cockpit-ui').createCockpitUi({ pages: services.cockpitPages,
      userDataDir, electron: { app, BrowserWindow, clipboard, globalShortcut, nativeImage, screen, shell, desktopCapturer, systemPreferences, dialog }, getLanguage: readLanguage,
      folder: (n) => app.getPath(n), record: (kind, fields) => ctx.securityLog?.record(kind, fields), refused: () => { try { return require('../services/identity/channel-rules').check('cockpit-ui:set', () => require('./ipc/index').getIdentityService()); } catch { return null; } },
      syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null),
      link: services.cockpitLink,
      mayShow: () => !ctx.safeMode && services.windowMayAct(), showMain: revealMain,
      awayMain: () => { try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed() && ctx.mainWindow.isVisible()) { if (services.cockpitUi.status().cosmic) ctx.mainWindow.hide(); else ctx.mainWindow.minimize(); } } catch { /* closing */ } }, log: console,
    });
    require('./ipc/cockpit-link-handlers').registerCockpitUi({ ui: services.cockpitUi,
      // "Restart now" after the cockpit was chosen in a Wayland client: the app starts again as an X11 client. Never in a smoke run.
      restart: () => { if (SMOKE) return; app.relaunch(require('../platform/cockpit-window').restartOptions({ chosen: true })); app.quit(); },
      pageClosed: () => { const id = services.cockpitPages.shown(); if (id) { services.cockpitPages.release(); services.cockpitLink.pageClosed(id); } } });
    if (!ctx.safeMode && (!SMOKE || process.env.AXE_SMOKE_COCKPIT === '1')) services.cockpitUi.begin();
  } catch (err) { console.warn('[Cockpit] could not start:', err?.message || err); }
  try { services.voiceBeta.setListenMode(() => services.ptt.mode()); } catch { /* optional */ }

  // Reminders the voice brain set: shown here when they come due and no voice conversation is live.
  startReminderWatch(userDataDir, { isHeld: heldOrLocked });
  // Reminders tied to a situation (an app opened, back at the PC, a call ended).
  try {
    services.contextReminders = createContextReminders({
      file: path.join(userDataDir, 'context-reminders.json'),
      getAwareness: () => services.awareness,
      powerMonitor,
      notify: notifyReminder,
      isLocked: heldOrLocked,
      ownActivity: () => Boolean(services.voiceBeta?._screen),
      log: console,
    });
    services.contextReminders.registerIpc(ipcMain);
    if (!ctx.safeMode) services.contextReminders.start();
  } catch (err) {
    console.warn('[ContextReminders] could not start:', err?.message || err);
  }

  // Face Lock changes: keep sub-windows and voice in step.
  try {
    services.faceLock.onChange((state) => {
      if (state?.type === 'locked') { try { services.identity?.reset('app_locked'); } catch { /* */ } }
      // R6: no recording behind the lock (what was recorded is kept as a draft).
      if (state?.type === 'locked') { try { void services.teach?.emergency('locked'); } catch { /* */ } }
      if (state?.type === 'locked') { destroyAuxWindows(); try { services.devices?.locked(); } catch { /* */ } try { services.presence.handleLock(); } catch { /* */ } try { services.gesture.handleLock(); } catch { /* */ } try { void services.voiceBeta?.interruptWork?.(); } catch { /* */ } try { services.overlay?.clearPointer(); } catch { /* */ } try { services.overlay?.clearDrawing?.(); } catch { /* */ } try { void services.keyReveal?.clearNow(); } catch { /* */ } try { services.chromeControl?.onLocked(); } catch { /* */ } try { services.boards?.stopAll(); } catch { /* */ } }
      // Plan R19: the lock switches the engine's notes off at once, and unlocking brings them back.
      if (state?.type === 'locked' || state?.type === 'unlocked') { try { void services.voiceBeta?.pushNotes?.(); } catch { /* */ } try { services.geo?.lockChanged?.(); } catch { /* */ } }
      if (state?.type === 'unlocked') { try { services.routines?.onUnlock(); } catch { /* */ } try { services.contextReminders?.unlocked(); } catch { /* */ } try { services.proactive?.onUnlock(); } catch { /* */ } try { services.commitments?.onUnlock(); } catch { /* */ } }
    });
  } catch { /* optional */ }
  powerMonitor.on('lock-screen', () => { try { services.presence.handleLock(); } catch { /* */ } });
  // Freefall F16: Live mode stops when Windows locks (sign-out and Face Lock stop it through interruptWork).
  powerMonitor.on('lock-screen', () => { try { void services.voiceBeta?.stopLive?.('lock'); } catch { /* */ } });
  // Linux: Electron sends no lock events there; the desktop's screen saver is watched and re-sent on powerMonitor.
  const stopLockWatch = require('../services/linux-session-lock').watchSessionLock((name) => { console.log(`[SessionLock] ${name}`); powerMonitor.emit(name); });
  process.once('exit', stopLockWatch); // also after app.exit(), which skips will-quit

  buildNotifyServices(userDataDir);
  // What Jarvis does on its own: timed quiet, silenced suggestion kinds, automatic follow-ups.
  try {
    services.proactive = require('./ipc/proactive-handlers').registerProactive({
      userDataDir,
      getNotifyCenter: () => services.notifyCenter,
      getMemory: () => services.memory,
      isLocked: heldOrLocked,
      log: console,
    });
  } catch (err) {
    console.warn('[Proactive] could not start:', err?.message || err);
  }
  // Plan R3 (Roamies ideas): commitments on the Memory page and a nudge when one is due. Off by default.
  try {
    services.commitments = require('./ipc/commitments-handlers').registerCommitments({
      userDataDir,
      getPageMemory: () => (services.memoryScope ? services.memoryScope.memory() : services.memory),
      getOwnerMemory: () => services.memory,
      // Only the memory of the person at the screen, with nobody else there; no words while People keeps one memory each.
      getNudgeSource: () => {
        const scope = services.memoryScope;
        if (scope && scope.active()) {
          const work = scope.workMemory();
          return work && work.ok ? { memory: work.store, shared: true } : null;
        }
        return services.memory ? { memory: services.memory, shared: false } : null;
      },
      notify: (alert) => (services.notifyCenter ? services.notifyCenter.notify(alert) : { ok: false, error: 'no_notify' }),
      isLocked: heldOrLocked,
      isQuiet: () => Boolean(services.notifyCenter?.isQuiet?.()),
      isSuppressed: (kind) => Boolean(services.proactive?.nudges?.isSuppressed?.(kind)),
      log: console,
    });
  } catch (err) { console.warn('[Commitments] could not start:', err?.message || err); }

  // Routines (A1/A2): scheduled jobs on the brief's brain and page watches.
  try {
    services.routines = require('./ipc/routines-handlers').registerRoutines({
      userDataDir,
      getVoiceBeta: () => services.voiceBeta,
      notify: (alert) => (services.notifyCenter ? services.notifyCenter.notify(alert) : { ok: false, error: 'no_notify' }),
      sendToPhone: (text, opts) => services.phonePush.send(text, opts),
      phoneReady: () => Boolean(services.account && services.account.status().signedIn),
      isLocked: heldOrLocked,
      getWindow: () => ctx.mainWindow,
      dialog: require('electron').dialog,
      // Plan D1: a brief routine's calendar, mail and reminders (the user ticks them on the Routines page).
      gatherContext: (args) => require('../services/brief-context').createBriefContext({
        getMail: () => services.mailCalendar,
        readReminders: () => readVoiceReminders(),
      }).gather(args),
      // "After I wake up" routines: the learned end of quiet hours + 15 min (see learnedWake below).
      wakeTime: () => learnedWake.time,
      log: console,
    });
    void refreshLearnedWake();
  } catch (err) { console.warn('[Routines] could not start:', err?.message || err); }
  // Word / Excel / PowerPoint files Jarvis made (B5): the chat's file card opens / reveals them (Documents\Jarvis only).
  try {
    services.docs = require('./ipc/docs-handlers').registerDocs({
      getDocumentsDir: () => app.getPath('documents'),
      openPath: (p) => shell.openPath(p),
      showItemInFolder: (p) => shell.showItemInFolder(p),
      isLocked,
      log: console,
    });
  } catch (err) { console.warn('[Docs] could not start:', err?.message || err); }
  // Mail & calendar (B2): the user's own Google / Microsoft account, off until they connect.
  try {
    services.mailCalendar = require('./ipc/mail-calendar-handlers').registerMailCalendar({
      userDataDir,
      keyStore,
      openBrowser: (url) => openOutsideUrlOrThrow(shell, url, { http: true }),
      isLocked: heldOrLocked,
      askUser: (q) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(q) : Promise.resolve(false)),
      getWindow: () => ctx.mainWindow,
      getNotifyCenter: () => services.notifyCenter,
      getNudges: () => services.proactive?.nudges,
      log: console,
    });
  } catch (err) { console.warn('[Mail] could not start:', err?.message || err); }
  // Windows notification reader (B10): "what did I miss?", off until switched on in Settings > Notifications.
  try {
    services.notifReader = require('./ipc/notification-reader-handlers').registerNotificationReader({
      userDataDir,
      isLocked: heldOrLocked,
      getWindow: () => ctx.mainWindow,
      // Linux has no notification file to read: a watch on the session bus stands in for it.
      watch: require('../platform').current().os === 'linux' ? require('../services/linux-notification-watch').createNotificationWatch() : null,
      log: console,
    });
    app.on('will-quit', () => services.notifReader?.stop?.());
  } catch (err) { console.warn('[Notifications] could not start:', err?.message || err); }
  // Smart home (B4): the user's own Home Assistant on their network, off until they connect.
  try {
    services.home = require('./ipc/home-handlers').registerHome({
      userDataDir,
      keyStore,
      isLocked: heldOrLocked,
      askUser: (q) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(q) : Promise.resolve(false)),
      getWindow: () => ctx.mainWindow,
      log: console,
    });
  } catch (err) { console.warn('[Home] could not start:', err?.message || err); }
  // My documents (P12): meaning search over folders the user picks in Settings → AI brain; off until switched on.
  try {
    services.docIndex = require('./ipc/doc-index-handlers').registerDocIndex({
      userDataDir,
      isLocked: heldOrLocked,
      getEmbedder: () => {
        let url = ''; let model = '';
        try { url = services.voiceBeta?.getConfig?.()?.ollama?.url || ''; } catch { /* not ready */ }
        try { model = services.memory?.embeddingStatus?.()?.model || ''; } catch { /* not ready */ }
        return { url, model };
      },
      getWindow: () => ctx.mainWindow,
      log: console,
    });
    if (!ctx.safeMode) services.docIndex.start();
  } catch (err) { console.warn('[DocIndex] could not start:', err?.message || err); }
  // Your own notes folder (plan R19): Settings → Memory; off until the user chooses a folder and
  // switches it on. Searched through the same document index code, in its own index folder. With
  // People on, the folder is the Owner's only. The engine gets it as `notes` in its config.
  try {
    const { look } = require('../services/identity/memory-scope');
    services.notesFolder = require('./ipc/notes-handlers').registerNotes({
      userDataDir,
      isLocked: heldOrLocked,
      peopleOn: () => Boolean(services.identity?.isEnabled?.()),
      isOwner: (channel) => {
        const seen = look(services.identity, channel === 'voice' ? 'voice' : 'typed');
        return Boolean(seen.known && seen.profile && seen.profile.role === 'owner');
      },
      getEmbedder: () => {
        let url = ''; let model = '';
        try { url = services.voiceBeta?.getConfig?.()?.ollama?.url || ''; } catch { /* not ready */ }
        try { model = services.memory?.embeddingStatus?.()?.model || ''; } catch { /* not ready */ }
        return { url, model };
      },
      getWindow: () => ctx.mainWindow,
      // Off, Remove or a new folder reach a running conversation at once (engine POST /notes/config).
      onChanged: () => { try { void services.voiceBeta?.pushNotes?.(); } catch { /* the engine is optional */ } },
      log: console,
    });
    services.voiceBeta?.setNotes?.(services.notesFolder);
    if (!ctx.safeMode) services.notesFolder.start();
  } catch (err) { console.warn('[Notes] could not start:', err?.message || err); }
  // Lessons from failures (P13): Settings → AI brain lists / switches / clears what the engine learned.
  try {
    services.lessons = require('./ipc/lessons-handlers').registerLessons({ userDataDir, isLocked: heldOrLocked, log: console });
  } catch (err) { console.warn('[Lessons] could not start:', err?.message || err); }
  // User-added MCP connectors (B1): Settings > Connectors; none until the user adds one.
  try {
    services.connectors = require('./ipc/connectors-handlers').registerConnectors({
      userDataDir,
      keyStore,
      isLocked: heldOrLocked,
      getWindow: () => ctx.mainWindow,
      ownQuestion: ctx.ownQuestion,
      getLanguage: readLanguage,
      log: console,
    });
    services.voiceBeta?.setConnectors?.(services.connectors);
  } catch (err) { console.warn('[Connectors] could not start:', err?.message || err); }
  // Self-awareness (docs/SELF_AWARENESS_PLAN.md, services/self): Settings > AI brain. OFF until its switch is turned
  // on (<userData>/self-awareness.json); while off no source is asked, no table is written and no timer runs. It only
  // reads what the services above already know; it changes no setting, permission, key, rule or code.
  try {
    const selfAwareness = require('../services/self');
    const selfWiring = require('../services/self/wiring');
    const localOnly = require('../services/local-only');
    const voiceConfig = () => services.voiceBeta?.getConfig?.() || null;
    const taskList = () => services.voiceBeta.tasksCommand({ action: 'list' });
    // The memory of the person who asks (typed: at the screen, voice: speaking), never simply the screen's.
    const memoryList = (channel, call) => selfWiring.fromMemory(services.memoryScope, services.memory, channel, call);
    const engines = () => [services.voiceBeta?.getSupervisorStatus?.()].filter(Boolean);
    services.self = selfAwareness.createSelf({
      config: selfAwareness.createSelfConfig({ file: path.join(userDataDir, 'self-awareness.json'), log: console }),
      identity: () => services.identity,
      getDb: () => { const m = services.memory; return m && typeof m.ensure === 'function' && m.ensure() ? m.store.db : null; },
      isLocked: heldOrLocked,
      // A proposal's words in the interface language (services/notice-strings.js 'self.*'); the Self service itself reads no setting.
      words: (key, vars) => notice(key, vars),
      // The switch reaches a conversation that is already open (engine POST /self/config).
      onChanged: () => { try { void services.voiceBeta?.pushSelf?.(); } catch { /* the engine is optional */ } },
      // A record was written or a proposal decided: the Self page reads again. Only the kind is sent, never while locked.
      onRecords: (what) => { if (!heldOrLocked() && ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.send('self:event', { type: 'changed', what }); },
      log: console,
      sources: {
        // Whether the engine's lesson store kept a failure the reflection names (reflection.js `remember`).
        reflection: { lessons: () => services.lessons.list() },
        identity: {
          assistantName: () => assistantName().get(),
          // What the product is for, in its maker's words (package.json "description").
          purpose: () => require('../../package.json').description,
          // The character of the last conversation; before one, only the saved id is known. Settings that
          // could not be read are "not measured" (undefined), never "no character chosen" (null).
          character: () => selfWiring.characterOf(services.voiceBeta?.lastCharacter?.(), voiceConfig()),
          language: readLanguage,
          localOnly: () => localOnly.enabled(),
          rulesMode: () => require('../services/safety').mode(),
          appVersion: () => app.getVersion(),
          platform: () => ({ ...require('../platform').current(), release: os.release() }),
          // The saved setting (`basis: 'config'`), or the model the running engine said it uses in its place
          // (a retired model swapped: `basis: 'engine'`).
          brain: () => selfWiring.brainOf(voiceConfig(), services.voiceBeta?.modelResolved?.() || null),
          voiceLane: () => voiceConfig()?.voice,
          engines,
        },
        environment: {
          metrics: () => services.systemMetrics.sample(),
          engines,
          providerHealth: () => services.voiceBeta?.brainHealth?.() || null,
          database: () => services.memory?.status?.() || null,
          doctor: () => ctx.doctor.run(),
          services: {
            mail: () => services.mailCalendar.status(),
            calendar: () => services.mailCalendar.status(),
            home: () => services.home.status(),
            connectors: () => services.connectors.list(),
          },
          localOnly: () => localOnly.enabled(),
          fetch: (req, options) => require('../services/safe-fetch').safeFetch(req, options),
          // The app's own account server, the same one the self-check asks. None configured: "not_measured".
          internetUrl: () => { const url = services.account?.publicConfig?.()?.url; return url ? `${url}/auth/v1/health` : ''; },
        },
        capabilities: {
          // The registry reads the two statuses itself: one that is missing or throws is "not read", not "available".
          serviceStatus: { mail: () => services.mailCalendar?.status?.(), home: () => services.home?.status?.() },
          toolGroups: require('../services/tool-availability'),
          platformCapabilities: () => require('../platform/live').liveCapabilities(),
          rules: require('../services/safety/rules'),
          rulesMode: () => require('../services/safety').mode(),
          // R9 Lite mode; R10 "can see images" is a setting only for the user's own Ollama brain, so it is unknown (null) elsewhere.
          // In cloud mode the saved provider is not the brain in use, so its setting says nothing there.
          modelLimits: () => selfWiring.modelLimitsOf(voiceConfig()),
          localOnly: () => localOnly.enabled(),
        },
        memory: {
          getMemory: (channel) => selfWiring.memoryFor(services.memoryScope, services.memory, channel),
        },
        behaviour: {
          tasks: taskList,
          toolStats: services.toolStats,
          usage: () => require('../services/usage-log').tokenTotals({ documentsDir: app.getPath('documents') }),
          lessons: () => services.lessons.list(),
          dismissals: (from, to) => services.proactive.nudges.dismissalsBetween(from, to),
          suppressions: () => services.proactive.nudges.list(),
          // honesty, runs and corrections have no reader in the app yet: their rows say "not_measured".
        },
        goals: {
          tasks: taskList,
          // Signed in, the to-dos live in the account and this process cannot read them: said as not measured.
          todos: () => (services.account?.status?.().signedIn ? { ok: false, reason: 'not_measured' } : services.localData.rows('tasks')),
          commitments: ({ channel } = {}) => memoryList(channel, (m) => m.listCommitments()),
          followUps: ({ channel } = {}) => memoryList(channel, (m) => m.listIntentions({ status: 'open' })),
          routines: () => services.routines.list(),
          reminders: async () => { const set = await readVoiceReminders(); return { ok: true, items: [...(set.items || []), ...(services.reminderWatch?.kept?.() || [])] }; },
          contextReminders: () => services.contextReminders.list(),
        },
      },
    });
    require('./ipc/self-handlers').registerSelf({ getSelf: () => services.self, getIdentity: () => services.identity, isLocked: heldOrLocked, log: console });
    services.voiceBeta?.setSelf?.(services.self);
    // A brain failed and the next one was taken (engine event "self_fact"): a decision record, while its switch is on.
    if (services.voiceBeta) services.voiceBeta.onSelfFact = (fact) => { try { services.self?.onFallback?.(fact); } catch { /* self-awareness is optional */ } };
  } catch (err) { console.warn('[Self] could not start:', err?.message || err); }
  // Settings > AI keys > Show / Copy saved key (owner, 9 Dec 2026): only on a confirmed request, never while locked or signed out.
  try {
    services.keyReveal = require('./ipc/key-reveal-handlers').registerKeyReveal({ syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null), getVoiceBeta: () => services.voiceBeta, isLocked: heldOrLocked, getSecurityLog: () => ctx.securityLog, getWindow: () => ctx.mainWindow, getLanguage: readLanguage, log: console });
  } catch (err) { console.warn('[KeyReveal] could not start:', err?.message || err); }
  // Settings > AI keys: files saved without a keyring and session-only keys, names only (remediation S01).
  try { require('./ipc/key-store-status-handlers').registerKeyStoreStatus({ keyStore }); } catch (err) { console.warn('[KeyStore] status channel could not start:', err?.message || err); }
  // Meeting notes (B7): offered when a call app holds the mic, never starts by itself; stops on lock / sign-out hold.
  try {
    services.meetingNotes = require('./ipc/meeting-handlers').registerMeetingNotes({
      userDataDir,
      voiceBeta: services.voiceBeta,
      isLocked: heldOrLocked,
      send: (channel, payload) => { try { ctx.mainWindow?.webContents.send(channel, payload); } catch { /* window gone */ } },
      log: console,
    });
  } catch (err) { console.warn('[MeetingNotes] could not start:', err?.message || err); }
  // Workspaces (docs/JARVIS_WORKSPACE_PLAN.md Phase B): the one writer of workspace state, in <userData>/workspaces/workspaces.db (opened on first use).
  try {
    services.workspaces = require('../services/workspaces/controller').createWorkspaceController({ dir: path.join(userDataDir, 'workspaces'), log: console });
    require('./ipc/workspaces-handlers').registerWorkspaces({ getController: () => services.workspaces, isLocked: heldOrLocked, isSignedOut: () => !isLocked() && signedOut(), getWindow: () => ctx.mainWindow, log: console });
    // Phase H: a crash restore and a restore failure are also kept in Status → Problems.
    require('../services/workspaces/recovery').watchWorkspaceRecovery({ controller: services.workspaces, problems });
    // Task links (workspace_tasks) of finished tasks older than 30 days, or of engine tasks that are gone: dropped at start and daily.
    require('../services/workspaces/task-prune').startWorkspaceTaskPrune({ controller: services.workspaces, listEngineTasks: () => (services.voiceBeta?.tasksCommand ? services.voiceBeta.tasksCommand({ action: 'list' }) : Promise.resolve({ ok: false })), log: console });
  } catch (err) { console.warn('[Workspaces] could not start:', err?.message || err); }
  // Jarvis Browser (Phase D, services/browser/*): visible tabs in the Visual Hub, the web agent's guards, tabs/history/bookmarks in workspaces.db.
  try {
    const browserSettings = require('../services/browser/settings').createBrowserSettings({ userDataDir });
    const onSecurity = (kind, fields) => ctx.securityLog?.record(kind, fields);
    services.browser = require('../services/browser/controller').createBrowserController({
      getWindow: () => ctx.mainWindow, settings: browserSettings, onSecurity, log: console,
      data: (fn, o) => (services.workspaces ? services.workspaces.browserData(fn, o) : { ok: false, code: 'unavailable' }),
    });
    services.browserAutomation = require('../services/browser/automation').createBrowserAutomation({
      controller: services.browser, onSecurity, getSettings: () => services.webSafety?.get(),
      askUser: (q) => (heldOrLocked() || !services.voiceBeta?.askUser ? Promise.resolve(false) : services.voiceBeta.askUser(q)),
    });
    // A browser panel moved to another workspace takes its tabs along.
    services.workspaces?.on?.((ev) => { if (ev.type === 'panel-moved' && ev.panelType === 'browser' && ev.from !== ev.to) services.browser?.moveWorkspace({ from: ev.from, to: ev.to }); });
    require('./ipc/browser-handlers').registerBrowser({ getController: () => services.browser, settings: browserSettings, isLocked: heldOrLocked, getWindow: () => ctx.mainWindow, log: console });
  } catch (err) { console.warn('[Browser] could not start:', err?.message || err); }
  // Geographic map (docs/JARVIS_WORKSPACE_PLAN.md Phase E): provider and key in main, tiles over jarvis-tiles://.
  try {
    services.geo = require('./ipc/geo-handlers').registerGeo({ userDataDir, keyStore, getController: () => services.workspaces, isLocked: heldOrLocked, getWindow: () => ctx.mainWindow, log: console });
  } catch (err) { console.warn('[Geo] could not start:', err?.message || err); }
  // Phase F: the engine's workspace_* / browser_* / map_* tools act through these same services (engine-bridge.js).
  try {
    const { SEARCH_ENGINES } = require('../services/browser/settings');
    const browserSettings = require('../services/browser/settings').createBrowserSettings({ userDataDir });
    services.workspaceEngine = require('../services/workspaces/engine-bridge').createWorkspaceEngineBridge({
      getWorkspaces: () => services.workspaces, getBrowser: () => services.browser, getAutomation: () => services.browserAutomation,
      getGeo: () => services.geo, isLocked: heldOrLocked, log: console,
      searchUrl: () => SEARCH_ENGINES[browserSettings.get().searchEngine] || SEARCH_ENGINES.duckduckgo,
    });
    services.voiceBeta?.setWorkspaceBridge?.(services.workspaceEngine, () => ({ workspaces: Boolean(services.workspaces), browser: Boolean(services.browser && services.browserAutomation), geo: Boolean(services.geo) }));
  } catch (err) { console.warn('[Workspaces] engine tools could not start:', err?.message || err); }
}

module.exports = { buildServices };
