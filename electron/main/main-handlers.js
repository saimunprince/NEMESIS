'use strict';
/**
 * The IPC channels that main.js registers itself (the rest are in main/ipc and the services), and the
 * clipboard quick actions. Moved out of main.js as they stood (version 1 split, no behaviour change);
 * main.js calls them at the same point of start-up, with its own `handle`, `checked` and `jsonPair`.
 *
 * `ctx` is main.js's own names: the ones read as `ctx.<name>` can change while the app runs.
 */

function registerClipboardActions(ctx) {
  const {
    OK, USER_DATA, clipboard, handle, keys, services,
  } = ctx;
  const clipActions = require('../services/clipboard-actions');
  const windowVisible = () => Boolean(ctx.mainWindow && !ctx.mainWindow.isDestroyed() && ctx.mainWindow.isVisible() && !ctx.mainWindow.isMinimized());
  // Electron 45's clipboard.readText() is async; the watcher polls synchronously, so it reads the
  // value fetched on the previous poll (its two-poll debounce absorbs the one-poll delay).
  const watcher = clipActions.createWatcher({
    readText: require('../services/clipboard-compat').lastText(clipboard),
    isActive: () => windowVisible() && !services.faceLock?.isLocked?.(),
    onText: (text) => { try { if (windowVisible()) ctx.mainWindow.webContents.send('clipboard-actions:offer', { text }); } catch { /* window gone */ } },
  });
  const apply = (enabled) => (enabled ? watcher.start() : watcher.stop());
  apply(clipActions.readSettings(USER_DATA).enabled);

  handle('clipboard-actions:get', () => ({ ...clipActions.readSettings(USER_DATA), actions: clipActions.ACTIONS }));
  handle('clipboard-actions:set', (arg) => {
    const raw = typeof arg === 'object' && arg !== null ? arg.enabled : arg;
    if (typeof raw !== 'boolean') return { success: false, error: 'enabled must be true or false' };
    const saved = clipActions.writeSettings(USER_DATA, { enabled: raw });
    apply(saved.enabled);
    return { success: true, ...saved };
  });
  handle('clipboard-actions:run', async (arg) => {
    if (services.windowMayAct && !services.windowMayAct()) return { ok: false, code: 'locked', message: 'Jarvis is locked or signed out.' };
    if (!clipActions.readSettings(USER_DATA).enabled) return { ok: false, code: 'off', message: 'Clipboard quick actions are turned off.' };
    // Only the action name and outcome are logged: never the text, never a key.
    const result = await clipActions.runAction({ action: arg?.action, text: arg?.text, keys });
    console.log(`[ClipboardActions] ${String(arg?.action).slice(0, 12)} → ${result.ok ? `ok via ${result.via}` : result.code}`);
    return result;
  });
  // The panel's Copy button: Jarvis's own answer must not be offered back as new clipboard text.
  handle('clipboard-actions:copy', (arg) => {
    const text = typeof arg === 'object' && arg !== null ? arg.text : arg;
    if (typeof text !== 'string' || !text || text.length > 50000) return { success: false };
    watcher.markHandled(text);
    clipboard.writeText(text).catch(() => {});
    return OK;
  });
}

function registerMainHandlers(ctx) {
  const {
    APP_NAME, BrowserWindow, CLOUD_OFF, LANGUAGES, LANGUAGE_RULES, LOG_DIR, OK, REPO_ROOT, RES_ROOT, SMOKE,
    USER_DATA, USER_DATA_NAME, WAKE_FILE, WINDOW_CHROME, announceWake, app, approvalGesture, assistantName, chatFeed,
    checkOutsideUrl, checked, checks, dialog, fs, getSkillsLibrary, handle, infoPanelWindow, infoPanels, ipcMain,
    isPlaceholderTarget, jsonPair, keyStore, languageFile, localAccount, named, notice, openOutsideUrl,
    openOutsideUrlOrThrow, openWrittenLink, os, path, paths, problems, readLanguage, registerClipboardActions,
    registerUsageSharingHandlers, saveKey, services, settingsFile, shell, startWakeWord, stopWakeWord, userBlocked,
    wake, wakeModelsDir, wakeSettings, wakeStatus, writeJson,
  } = ctx;
  // app / window / navigation
  handle('get-app-version', () => app.getVersion());
  handle('open-external-link', async (arg, event) => {
    const url = typeof arg === 'string' ? arg : arg?.url;
    // outside-url.js is the one reading of the address; what it read is what is opened.
    const checked = checkOutsideUrl(url, { mailto: true });
    if (!checked.ok) return { success: false, error: checked.code === 'scheme' ? 'protocol_not_allowed' : 'invalid_url' };
    try { if (isPlaceholderTarget(new URL(checked.href))) return { success: false, error: 'unavailable' }; } catch { return { success: false, error: 'invalid_url' }; }
    // R4-URL-12: a link a model wrote (a chat answer, an info panel) comes with its visible text. Main asks
    // in its own dialog, on the window the click came from, when the text names another site, the host is a
    // look-alike name, or the address carries a lot of data. The app's own links come as plain text and open.
    if (arg && typeof arg === 'object' && typeof arg.text === 'string') {
      const from = BrowserWindow.fromWebContents(event.sender);
      const ask = require('../services/own-question').createOwnQuestion({
        dialog,
        getWindow: () => (from && !from.isDestroyed() ? from : ctx.mainWindow),
        syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null),
        record: (fields) => ctx.securityLog?.record('risky_action', fields),
      });
      const one = (q) => { if (ctx.writtenLinkOpen) return Promise.resolve(false); ctx.writtenLinkOpen = true; return ask(q).finally(() => { ctx.writtenLinkOpen = false; }); };
      const opened = await openWrittenLink({ shell, ask: one, language: readLanguage() }, checked.href, arg.text.slice(0, 2000), { mailto: true });
      if (!opened.ok && opened.code === 'declined') { try { ctx.securityLog?.record('risky_action', { what: 'written_link_not_opened' }); } catch { /* the log is best effort */ } }
      return opened.ok ? OK : { success: false, error: opened.code === 'declined' ? 'declined' : 'invalid_url' };
    }
    void openOutsideUrl(shell, checked.href, { mailto: true });
    return OK;
  });
  handle('close-window', (_a, event) => { BrowserWindow.fromWebContents(event.sender)?.close(); return OK; });
  handle('minimize-window', (_a, event) => { BrowserWindow.fromWebContents(event.sender)?.minimize(); return OK; });
  handle('open-info-panel', checked((arg) => {
    const { data, panelId } = checks.infoPanelArgs(arg);
    // The model picks the ids: a limit keeps a loop from opening windows without end.
    if (!infoPanels.has(panelId) && infoPanels.size >= 8) return { success: false, error: 'too_many_panels' };
    const entry = infoPanelWindow(panelId);
    entry.data = { theme: 'cyan', ...data, panelId, updatedAt: Date.now() };
    delete entry.data.media;
    try { entry.win.webContents.send('info-panel-updated', entry.data); } catch { /* not loaded yet; it will ask */ }
    // Pictures (`![caption](https://…)` lines) are fetched here, never by the panel page
    // (services/panel-media.js); the text shows at once and the pictures follow.
    const { imageUrls, fetchPanelImages } = require('../services/panel-media');
    if (imageUrls(entry.data.content).length) {
      const shown = entry.data;
      void fetchPanelImages(shown.content).then((media) => {
        // The panel was updated or closed meanwhile: these pictures belong to text no longer shown.
        if (entry.data !== shown || entry.win.isDestroyed()) return;
        entry.data = { ...shown, media };
        try { entry.win.webContents.send('info-panel-updated', entry.data); } catch { /* it will ask */ }
      });
    }
    return OK;
  }));
  handle('get-info-panel-data', (arg) => {
    const panelId = typeof arg === 'string' ? arg : arg?.panelId;
    return infoPanels.get(String(panelId))?.data || null;
  });
  handle('close-info-panel', (arg) => {
    const panelId = typeof arg === 'string' ? arg : arg?.panelId;
    if (!panelId || panelId === 'all') { for (const [, e] of infoPanels) e.win.close(); }
    else infoPanels.get(String(panelId))?.win.close();
    return OK;
  });

  // local JSON settings
  jsonPair('load-user-profile', 'save-user-profile', paths.getUserProfilePath, null);
  handle('load-chats', () => services.chatStore.load());
  handle('save-chats', async (chats) => {
    // Anything that is not a chat list is refused, never saved as an empty history.
    if (!Array.isArray(chats) && typeof chats !== 'string') return { success: false, error: 'bad_chats' };
    let before = null;
    try { before = await services.chatStore.load(); } catch { before = null; }
    const saved = await services.chatStore.save(chats);
    if (saved === false) return { success: false, error: 'write_failed' };
    let list = null;
    try { list = typeof chats === 'string' ? JSON.parse(chats) : chats; } catch { list = null; }
    // The chats that changed go on to the memory store as turns (services/memory/chat-feed.js).
    try { if (list) chatFeed.feed(list); } catch { /* memory never fails a save */ }
    // A deleted chat takes its voice agent notebook with it (voice-beta/files.js forgetDeletedChats).
    try { if (Array.isArray(before) && Array.isArray(list)) services.voiceBeta?.forgetDeletedChats?.(before, list); } catch { /* the save already succeeded */ }
    return OK;
  });
  // PS-02: one chat per turn. The store keeps the list and writes a moment later (chat-store.js upsert).
  handle('chats:upsert', async (chat) => {
    if (!chat || typeof chat !== 'object' || Array.isArray(chat)) return { success: false, error: 'bad_chats' };
    const saved = await services.chatStore.upsert(chat);
    if (saved === false) return { success: false, error: 'write_failed' };
    try { chatFeed.feed([chat]); } catch { /* memory never fails a save */ }
    return OK;
  });
  // BL-07: delete and rename change the stored list in main, under the store's own write queue
  // (chat-store.js remove / rename), so a save of the live chat that is on its way is not lost.
  handle('chats:delete', async (arg) => {
    const id = arg && typeof arg === 'object' ? arg.id : arg;
    const done = await services.chatStore.remove(id);
    if (!done.ok) return { success: false, error: done.code };
    // A deleted chat takes its voice agent notebook with it (voice-beta/files.js forgetDeletedChats).
    try { if (done.removed) services.voiceBeta?.forgetDeletedChats?.([done.chat], []); } catch { /* the delete already succeeded */ }
    return { success: true, removed: done.removed };
  });
  handle('chats:rename', async (arg) => {
    const done = await services.chatStore.rename(arg?.id, arg?.title);
    if (!done.ok) return { success: false, error: done.code };
    return { success: true, title: done.title };
  });
  handle('get-wake-word-enabled', () => Boolean(wakeSettings().enabled));
  handle('set-wake-word-enabled', (v) => {
    const enabled = Boolean(typeof v === 'object' ? v?.enabled : v);
    writeJson(WAKE_FILE(), { ...wakeSettings(), enabled });
    wake.restarts = 0;
    wake.gaveUp = null;
    // Safe mode starts nothing on its own: the choice is saved and the listener starts with the next normal start.
    if (enabled && !ctx.safeMode) startWakeWord(); else if (!enabled) stopWakeWord();
    // Saved, but the listener could not start (no offline speech pack, Local-only without the offline model,
    // runtime missing): the page says so beside the switch instead of a bare "Saved".
    return { success: true, enabled, paused: enabled ? wake.paused || null : null };
  });
  // QA-INV-01: Local-only switched on or off: a running (or Local-only-paused) listener starts again in
  // the mode it may now use, so an online listener never keeps sending audio after the switch goes on.
  require('../services/local-only').onChange(() => {
    if (ctx.quitting || ctx.safeMode || !wakeSettings().enabled || wake.gaveUp) return;
    if (wake.child || wake.timer || wake.localOnlyPaused) { wake.restarts = 0; startWakeWord(); } else return;
    // Started again, or now paused by Local-only: the Settings line follows.
    announceWake();
  });
  handle('set-wake-word-name', checked((v) => {
    const name = checks.wakeName(v);
    const before = wakeSettings();
    writeJson(WAKE_FILE(), { ...before, name });
    // The page sends the name on every load: only a new name restarts a running listener.
    // Never in safe mode, nor after it gave up (only the on/off switch starts it again).
    if (before.enabled && !ctx.safeMode && !wake.gaveUp && (before.name !== name || !wake.child)) startWakeWord();
    return OK;
  }));

  // provider keys (BYOK always allowed in this build)
  // E-10: the page never reads a saved key back through these channels; saving one of the
  // key-proxy placeholders (services/key-proxy.js) keeps the stored key.
  const keyProxy = require('../services/key-proxy');
  const keyArg = (k) => checks.keyText(k);
  // A real save or removal is a credential: People's rules are asked (identity/ipc-gate.js); an echoed placeholder is not.
  const saveUnlessPlaceholder = (file, field, k) => (keyProxy.isPlaceholder(keyArg(k)) ? OK : require('../services/identity/ipc-gate').guardCall({ getService: () => services.identity, action: 'credentials', name: field === 'geminiKey' ? 'save-gemini-token' : 'save-openrouter-token' }, () => saveKey(file, field, keyArg(k)), 'success'));
  handle('save-gemini-token', checked((k) => saveUnlessPlaceholder(paths.getSecretKeyPath(), 'geminiKey', k)));
  handle('save-openrouter-token', checked((k) => saveUnlessPlaceholder(paths.getOpenRouterKeyPath(), 'apiKey', k)));

  // account / access (local envelope)
  handle('auth-get-profile', () => {
    // Signed in to a Jarvis account (Google fills the name and picture); otherwise this PC's user.
    const p = services.account && services.account.profile();
    if (p) return { email: p.email, name: p.name || p.email.split('@')[0], avatar: p.avatarUrl, avatarUrl: p.avatarUrl };
    return { email: localAccount().email, name: os.userInfo().username, avatar: null };
  });
  // Licence (services/billing.js): free unless the owner requires one; a bought licence shows either way.
  handle('access-check', () => services.billing.access());

  // Account (services/cloud-account.js). Signed in: the page talks to the project's Supabase with
  // the account's session — notes and to-dos sync, and the phone can find this PC. Signed out:
  // the local store (services/local-data.js) answers, and the token only carries the local user id.
  handle('jarvis-cloud-token', async () => {
    const token = await services.account?.token();
    if (token) return { success: true, token };
    return services.localData ? { success: true, token: services.localData.token(), local: true } : CLOUD_OFF('not_logged_in');
  });
  handle('jarvis-cloud-supabase-config', () => services.account?.config() || (services.localData ? services.localData.config() : { url: null, anonKey: null }));
  handle('cloud-account:status', () => require('../services/signin-gate').statusForPage(services.account.status(), { smoke: SMOKE, env: process.env }));
  // Where the phone opens Jarvis: the hosted page when one is set, and this PC's own page for
  // phones on the same Wi-Fi. The QR code is drawn here so nothing is asked of an outside service.
  handle('phone:devices', () => services.phonePush?.devices() ?? { ok: false, code: 'signed_out' });
  handle('phone:revoke', checked((id) => services.phonePush?.revoke(checks.phoneId(id)) ?? { ok: false, code: 'signed_out' }, () => ({ ok: false, code: 'bad_request' })));
  // Trusted devices (S03 / S04, docs/DEVICE_PROTOCOL.md): a phone is enrolled from this PC with a
  // code the user compares; every remote request is checked here before the page acts on it.
  // Arguments are checked inside services/devices (shape, sizes, ids).
  const notReady = { ok: false, code: 'not_ready' };
  handle('devices:list', () => services.devices?.list() ?? notReady);
  handle('devices:enrol-begin', (args) => services.devices?.enrolBegin(args) ?? notReady);
  handle('devices:enrol-confirm', (id) => services.devices?.enrolConfirm(id) ?? notReady);
  handle('devices:enrol-reject', (id) => services.devices?.enrolReject(id) ?? notReady);
  handle('devices:revoke', (id) => services.devices?.revoke(id) ?? notReady);
  handle('devices:set-permissions', (args) => services.devices?.setPermissions(args) ?? notReady);
  handle('devices:verify', async (args) => {
    if (!services.devices) return notReady;
    const result = await services.devices.verify(args);
    if (!result.ok) {
      if (result.code !== 'wrong_target' && result.code !== 'bad_request') ctx.securityLog?.record('device_refused', { code: result.code, kind: result.kind || '' });
      return result;
    }
    const about = { deviceId: result.deviceId, kind: result.kind };
    // S05 rule table (services/safety): written down beside today's answer; in 'enforce' a request it refuses more strictly is refused.
    const ruled = require('../services/safety').checkDeviceRequest({ kind: result.kind, body: result.body, today: result.kind === 'computer' ? 'deny' : 'allow', device: { verified: true, permissions: result.permissions } });
    if (!ruled.ok) { ctx.securityLog?.record('device_refused', { code: ruled.code, kind: result.kind || '' }); return { ok: false, code: ruled.code, ...about }; }
    // approve: answered here, once, only for a question the engine is still waiting on (its own
    // time limit applies, approval-requests.js), never while locked. computer: reserved in v1.
    if (result.kind === 'approve') {
      if (services.faceLock?.isLocked?.()) return { ok: false, code: 'locked', ...about };
      const id = typeof result.body.approvalId === 'string' && /^[0-9a-f]{32}$/.test(result.body.approvalId) ? result.body.approvalId : '';
      if (!id || typeof result.body.approved !== 'boolean') return { ok: false, code: 'bad_request', ...about };
      const answer = services.voiceBeta?.answerApproval ? await services.voiceBeta.answerApproval({ id, approved: result.body.approved }).catch(() => ({ ok: false, code: 'engine_unreachable' })) : { ok: false, code: 'not_ready' };
      ctx.securityLog?.record('device_approve', { ok: Boolean(answer?.ok), approved: result.body.approved });
      return { ok: true, ...about, approvalId: id, answer: { ok: Boolean(answer?.ok), code: answer?.code || '' } };
    }
    if (result.kind === 'computer') return { ok: false, code: 'not_supported', ...about };
    // A to-do or note changed on the phone: only the one change the request names, checked for shape.
    if (result.kind === 'todo' || result.kind === 'note') {
      const change = require('../services/devices').parseDataChange(result.kind, result.body);
      if (!change) return { ok: false, code: 'bad_request', ...about };
      return { ok: true, ...about, permissions: result.permissions, change };
    }
    return result;
  });
  // What this PC tells a phone is signed with this PC's own key (services/devices/pc-key.js).
  handle('devices:sign', (args) => services.devices?.sign(args) ?? notReady);
  handle('notify:recent', () => ({ ok: true, items: services.notifyCenter?.recent?.() || [] }));
  // Self-check (services/doctor.js): fixed check ids, plain facts only; nothing is repaired or changed.
  ctx.doctor = require('../services/doctor').createDoctor({
    hasKey: () => Object.values(services.voiceBeta?.getConfig?.()?.keys || {}).some((k) => k?.set),
    engineStatus: () => services.voiceBeta?.getSupervisorStatus?.() || null,
    databaseStatus: () => services.memory?.status?.() || null,
    statfs: () => fs.promises.statfs(USER_DATA),
    skillCounts: () => {
      const lib = getSkillsLibrary();
      const folders = fs.readdirSync(lib.skillsDir(), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).length;
      return { folders, loaded: lib.list().length };
    },
    probeServer: async () => {
      const url = services.account?.publicConfig?.()?.url;
      if (!url) return null;
      const res = await fetch(`${url}/auth/v1/health`, { method: 'GET', signal: AbortSignal.timeout(5000) }).catch(() => null);
      return res ? { ok: true, date: res.headers.get('date') || '' } : { ok: false };
    },
    phoneCert: () => { try { return JSON.parse(fs.readFileSync(path.join(USER_DATA, 'phone-cert.json'), 'utf8')).cert || null; } catch { return null; } },
    lastCrash: () => ctx.crashRecords?.last() || null,
    wakeStatus,
    toolStats: () => services.toolStats?.summary({ days: 7, limit: 200 }) || null,
    // The rest of the app, A to Z. Each source only reads: no setting is saved, no runtime is
    // repaired, no model is called, nothing goes to a cloud service and no key value is read.
    engineHealth: () => services.voiceBeta?.health?.() ?? null,
    runtimes: () => {
      const has = (...p) => { try { return fs.existsSync(path.join(RES_ROOT, ...p)); } catch { return false; } };
      return { voice: has('voice-runtime', 'venv'), python: has('python-runtime', 'python'), computer: has('computer-runtime', 'venv'), wake: has('wake-runtime', 'venv') };
    },
    speechModels: () => require('../services/doctor').missingSpeechParts(wakeModelsDir()),
    voiceConfig: () => services.voiceBeta?.getConfig?.() || null,
    localOnly: () => require('../services/local-only').status(),
    probeOllama: (url) => require('../services/doctor').probeOllama(url, { fetchImpl: fetch, isLocalUrl: require('../services/local-only').isLocalUrl }),
    // Plain settings files only (the same list the diagnostics export reads). Never the key file.
    settingsFiles: () => ['app-config.json', 'wake_word_settings.json', 'push-to-talk.json', 'desktop-presence.json']
      .map((name) => ({ state: require('../services/doctor').readJsonState(settingsFile(name)).state })),
    secretStore: () => keyStore.status(),
    people: () => services.identity?.status?.() || null,
    routines: () => ({ running: Boolean(services.routines), file: require('../services/doctor').readJsonState(settingsFile('routines.json')) }),
    reminders: () => {
      const { remindersFile, parseReminders } = require('../services/voice-reminders');
      const file = require('../services/doctor').readJsonState(remindersFile());
      return file.state === 'ok' ? { state: 'ok', count: parseReminders(JSON.stringify(file.data)).length } : { state: file.state };
    },
    connectors: () => ({ running: Boolean(services.connectors), file: require('../services/doctor').readJsonState(settingsFile('connectors.json')) }),
    emergencyStop: () => services.emergencyStop?.status?.() || null,
    account: () => services.account?.status?.() || null,
    faceLock: () => services.faceLock?.status?.() || null,
    releaseKeys: () => [...require('../services/update-signature').RELEASE_KEYS],
    startup: () => services.launchAtLogin?.getState?.() || null,
    notifications: () => ({ supported: Boolean(require('electron').Notification?.isSupported?.()) }),
    logsSize: () => require('../services/doctor').folderSize(LOG_DIR),
    problems: (since) => problems.summary({ since }),
    licenses: async () => {
      try { return { files: (await fs.promises.readdir(path.join(RES_ROOT, 'licenses'), { withFileTypes: true })).filter((e) => e.isFile()).length }; } catch { return null; }
    },
  });
  handle('doctor:run', () => ctx.doctor.run());
  handle('safe-mode:status', () => ({ ok: true, on: ctx.safeMode, crashes: ctx.crashRecords?.recent() || 0 }));
  // "Start normally": earlier crashes stop counting toward a loop, and the app starts again.
  handle('safe-mode:leave', () => {
    if (!ctx.safeMode) return { ok: false, code: 'not_in_safe_mode' };
    try { ctx.crashRecords?.resetLoop(); } catch { /* ignore */ }
    if (!SMOKE) { app.relaunch(); setTimeout(() => app.quit(), 200); }
    return { ok: true };
  });
  handle('sidecars:status', () => ({
    ok: true,
    sidecars: [services.voiceBeta?.getSupervisorStatus?.()].filter(Boolean),
    // Ctrl+Alt+Esc: held, registered, or taken by another app (services/emergency-stop.js).
    emergencyStop: services.emergencyStop?.status?.() || null,
  }));
  // Command centre telemetry: measured in this process, nothing estimated (services/system-metrics.js).
  const systemMetrics = require('../services/system-metrics').createSystemMetrics({
    os: require('os'),
    statfs: (p) => fs.promises.statfs(p),
    appMetrics: () => app.getAppMetrics(),
    battery: () => require('systeminformation').battery(),
    gpu: () => require('systeminformation').graphics(),
    online: () => require('electron').net.isOnline(),
    focus: () => services.awareness?.currentFocus?.() || null,
  });
  handle('system:metrics', () => systemMetrics.sample());
  services.systemMetrics = systemMetrics; // self-awareness (services/self) reads the same sample; nothing is measured twice
  // Quick commands (volume, media keys, a fixed list of sites and apps): no AI, see services/quick-actions.js.
  // People on: the rules are asked first, as the person who said or typed it (voice-beta/identity-quick.js).
  handle('quick:run', async (arg) => {
    if (!services.quickActions) return { ok: false, code: 'not_ready' };
    const input = arg && typeof arg === 'object' ? { action: String(arg.action || ''), id: String(arg.id || '').slice(0, 40), amount: String(arg.amount || '').slice(0, 8) } : null;
    const may = services.quickGate ? await services.quickGate.check(input) : { ok: true };
    return may.ok ? services.quickActions.run(input) : { ok: false, code: may.code };
  });
  handle('security:recent', (n) => ({ ok: true, entries: ctx.securityLog?.recent(Math.max(1, Math.min(Number(n) || 50, 500))) || [] }));
  handle('phone-link:info', async (arg) => {
    const state = services.account.status();
    if (!state.signedIn) return { signedIn: false, urls: [], qr: '' };
    // Starting the phone link is control from another device: People's rules are asked (identity/ipc-gate.js).
    const may = require('../services/identity/ipc-gate').mayRun({ getService: () => services.identity, action: 'remote_control', name: 'phone-link:info' });
    if (!may.ok) return require('../services/identity/ipc-gate').refusal(may.reason);
    // UI-04: opening Settings > Phone only reads. The page for phones on this Wi-Fi (a LAN listener) starts
    // only when the user presses the start button there (`{ start: true }`).
    const startLan = Boolean(arg && typeof arg === 'object' && arg.start === true);
    if (startLan) await services.phone.start();
    const lan = services.phone.urls();
    const urls = [...(state.phoneUrl ? [state.phoneUrl] : []), ...lan];
    let qr = '';
    if (urls[0]) { try { qr = await require('qrcode').toDataURL(urls[0], { margin: 1, width: 220, color: { dark: '#04121a', light: '#e6f6ff' } }); } catch { /* no picture, the address is still shown */ } }
    return { signedIn: true, urls, hosted: Boolean(state.phoneUrl), qr, lanRunning: lan.length > 0 };
  });
  // The page is loaded again after a change of account: its data client is built once, for one account.
  const afterAccountChange = (result) => {
    // Another account has its own people; nobody's proof carries over.
    try { services.identity?.accountChanged(); } catch { /* */ }
    if (result?.ok && !result.needsConfirmation) services.phonePush.prepare().catch(() => {});
    // Signed in again: the jobs held while signed out pick up, as after Face Lock opens.
    if (result?.ok && !result.needsConfirmation && services.account?.status?.().signedIn) {
      try { services.routines?.onUnlock(); } catch { /* */ }
      try { services.contextReminders?.unlocked(); } catch { /* */ }
      try { services.proactive?.onUnlock(); } catch { /* */ }
      try { services.commitments?.onUnlock(); } catch { /* */ }
    }
    if (result?.ok && !result.needsConfirmation) setTimeout(() => { try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.reload(); } catch { /* window gone */ } }, 900);
    return result;
  };
  handle('cloud-account:sign-in', async (args) => {
    const result = await services.account.signIn(args || {});
    ctx.securityLog?.record('sign_in', { ok: Boolean(result?.ok) });
    if (result?.ok && services.localData) {
      const sent = await services.account.uploadLocal({ notes: services.localData.rows('notes'), tasks: services.localData.rows('tasks') });
      if (sent?.sent) console.log('[Account] carried local notes and to-dos into the account:', JSON.stringify(sent.sent));
    }
    return afterAccountChange(result);
  });
  handle('cloud-account:sign-up', async (args) => afterAccountChange(await services.account.signUp(args || {})));
  handle('cloud-account:sign-out', async () => { await services.billing.releaseDevice().catch(() => {}); try { services.phone?.stop(); } catch { /* closed */ } try { services.phoneTasks?.clear(); } catch { /* ignore */ } try { services.devices?.signedOut(); } catch { /* */ } try { void services.voiceBeta?.interruptWork?.(); } catch { /* */ } try { void services.keyReveal?.clearNow(); } catch { /* */ } try { services.chromeControl?.onLocked(); } catch { /* */ } ctx.securityLog?.record('sign_out', {}); const signedOutNow = await services.account.signOut(); try { services.answerCards?.closeAll(); } catch { /* */ } try { services.ask?.areaSelect?.handleLock(); services.ask?.bubble?.handleLock(); } catch { /* */ } return afterAccountChange(signedOutNow); });
  handle('cloud-account:google', async () => {
    const { loginResultPage } = require('../services/login-result-page');
    const result = await services.account.signInWithGoogle({ openBrowser: (url) => openOutsideUrlOrThrow(shell, url, { http: true }), resultPage: (o) => loginResultPage(o) });
    if (result?.ok) {
      try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) { if (ctx.mainWindow.isMinimized()) ctx.mainWindow.restore(); ctx.mainWindow.focus(); } } catch { /* gone */ }
      if (services.localData) await services.account.uploadLocal({ notes: services.localData.rows('notes'), tasks: services.localData.rows('tasks') });
    }
    return afterAccountChange(result);
  });
  // D6: the Cancel button while the browser is open. Closes the callback server; the call above answers `cancelled`.
  handle('cloud-account:google-cancel', () => services.account.cancelGoogleSignIn());

  // Owner rule, approval before data upload: local notes and to-dos go up only after the user's Yes (a real click), once per account.
  require('./ipc/upload-consent-handlers').registerUploadConsent({ ipcMain, getAccount: () => services.account, getLocalData: () => services.localData, gesture: approvalGesture, syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null), isLocked: () => Boolean(services.faceLock?.isLocked?.()), log: console });

  // "Share usage statistics" (services/usage-sharing.js): off unless the user turns it on.
  registerUsageSharingHandlers({ handle, sharing: { status: () => services.usageSharing?.status() || { ok: true, on: false, chosen: false }, set: (on) => { if (!services.usageSharing) throw new Error('not ready'); return services.usageSharing.set(on); } }, isLocked: () => Boolean(services.faceLock?.isLocked?.()) });
  // REL-PRIVACY: the bundled privacy policy / terms / EULA, and "Delete all my data" (main/ipc/privacy-handlers.js).
  require('./ipc/privacy-handlers').registerPrivacyHandlers({
    handle,
    legalDir: app.isPackaged ? path.join(process.resourcesPath, 'legal') : path.join(REPO_ROOT, 'site', 'legal'),
    openPath: (p) => shell.openPath(p),
    dirs: () => {
      const real = USER_DATA_NAME === 'jarvis';
      if (!real) return { userDataDir: USER_DATA, appDataDir: '', documentsDir: '', homeDir: '' };
      const home = app.getPath('home');
      const token = require('../platform/wipe-extras').screenHandsTokenFile({ homeDir: home });
      return { userDataDir: USER_DATA, appDataDir: app.getPath('appData'), documentsDir: app.getPath('documents'), homeDir: home, extraFiles: token ? [token] : [], dataDirOverride: process.env.JARVIS_DATA_DIR || '', tmpDir: require('os').tmpdir() };
    },
    isLocked: () => Boolean(services.faceLock?.isLocked?.()),
    peopleGate: () => require('../services/identity/ipc-gate').mayRun({ getService: () => services.identity, action: 'manage_people', name: 'data:erase-all' }),
    confirmNative: async () => {
      if (SMOKE) return false;
      const parent = ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow : undefined;
      const { response } = await dialog.showMessageBox(parent, {
        type: 'warning',
        buttons: [notice('dialog.erase.cancel'), notice('dialog.erase.confirm')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: named(APP_NAME),
        message: notice('dialog.erase.message'),
        detail: named(notice('dialog.erase.detail')),
      });
      return response === 1;
    },
    beforeErase: async () => {
      try { await services.osReminders?.removeAll?.(); } catch { /* the uninstaller and expiry still cover them */ }
      try { if (services.launchAtLogin?.getState?.()?.enabled) services.launchAtLogin.setEnabled(false); } catch { /* ignore */ }
      try { services.chatStore?.forget?.(); } catch { /* ignore */ }
      try { await services.billing?.releaseDevice?.(); } catch { /* ignore */ }
      try { services.phone?.stop(); } catch { /* ignore */ }
      try { await services.account?.signOut?.(); } catch { /* ignore */ }
    },
    restart: () => { if (!SMOKE) { app.relaunch(); app.quit(); } },
  });

  // commerce / growth (none)
  handle('payment-claim-status', () => services.billing.claimStatus());
  handle('payment-claim-submit', (arg) => require('../services/identity/ipc-gate').guardCall({ getService: () => services.identity, action: 'payments', name: 'payment-claim-submit' }, () => services.billing.submitClaim(arg || {}), 'success'));
  handle('app-config:get', () => services.appConfig.forPage());
  // The page's code reads a few of these values while it loads, before any invoke can answer.
  ipcMain.on('app-config:sync', (event) => {
    // os and windowControls: which system's words the page uses and which side the window buttons take (i18n/system.ts).
    try { const language = readLanguage(); event.returnValue = { ...services.appConfig.forPage(), language, languageRule: LANGUAGE_RULES[language], assistantName: assistantName().get(), os: require('../platform').current().os, windowControls: WINDOW_CHROME.controls }; } catch { event.returnValue = {}; }
  });
  handle('language:get', () => ({ mode: readLanguage() }));
  // Plan R9: the assistant's name (services/assistant-name.js). A new name reloads the page, like a new language.
  // Plan A4: the user's own "never run" phrases (services/user-blocked.js); the engine gets them with the next session.
  handle('user-blocked:get', () => ({ ok: true, phrases: userBlocked().get() }));
  handle('user-blocked:set', (arg) => {
    if (services.windowMayAct && !services.windowMayAct()) return { ok: false, code: 'locked' };
    const res = userBlocked().set(Array.isArray(arg) ? arg.slice(0, 200) : typeof arg === 'string' ? arg.slice(0, 20000) : []);
    if (res.ok) require('../services/command-policy').setUserBlocked(res.phrases);
    return res;
  });
  // Plan R5: repeating reminders the app carries on with after the harness's 7 days (reminder-watch.js).
  handle('reminders:kept', () => ({ ok: true, items: services.reminderWatch?.kept?.() || [] }));
  handle('reminders:forget', (arg) => {
    const id = typeof arg === 'string' ? arg : arg && typeof arg === 'object' ? arg.id : '';
    if (typeof id !== 'string' || !id || id.length > 64) return { ok: false, code: 'bad_request' };
    return services.reminderWatch?.forget?.(id) ? { ok: true } : { ok: false, code: 'not_found' };
  });
  handle('assistant-name:get', () => ({ ok: true, name: assistantName().get(), default: require('../services/assistant-name').DEFAULT_NAME }));
  handle('assistant-name:set', (arg) => {
    const res = assistantName().set(typeof arg === 'object' ? arg?.name : arg);
    if (res.ok && res.changed) {
      setTimeout(() => { try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.reload(); } catch { /* gone */ } }, 500);
    }
    return res;
  });
  // A new language starts a new conversation: the page reloads so the page and the engine
  // both pick it up from the next session.
  handle('language:set', (arg) => {
    const mode = typeof arg === 'object' ? arg?.mode : arg;
    if (!LANGUAGES.includes(mode)) return { success: false, error: 'unknown language' };
    if (mode === readLanguage()) return { success: true, mode, changed: false };
    try { writeJson(languageFile(), { mode }); } catch (err) { return { success: false, error: err?.message || 'not saved' }; }
    try { services.voiceBeta?.hangup?.(); } catch { /* no session */ }
    setTimeout(() => { try { if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.reload(); } catch { /* gone */ } }, 500);
    return { success: true, mode, changed: true };
  });

  // Clipboard quick actions (W10), opt-in: see services/clipboard-actions.js for the rules
  // (polls only while the main window is visible, never stores clipboard text, sends it to
  // the user's own model only when they click an action).
  registerClipboardActions();
}

module.exports = { registerClipboardActions, registerMainHandlers };
