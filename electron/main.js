'use strict';
/**
 * AXE — main process.
 *
 * The reference app shipped this file only as V8 bytecode. This is a rewrite of it against two
 * fixed contracts: the preload allowlist (electron/preload.js) and the readable domain handlers
 * and services (electron/main/ipc, electron/services), which are used unchanged.
 *
 * Differences from the reference, on purpose:
 *   - the reference's hosted backend is gone: the account, licence and phone remote use the owner's
 *     own Supabase project (cloud-account.js, billing.js, phone-push.js), and the model providers
 *     run on the user's own keys;
 *   - no bytecode, no obfuscation;
 *   - the renderer (src/renderer, built into dist/next) is always served by the local static server.
 *
 * See the decisions record (0004).
 *
 * Version 1: the long blocks of this file live in ./main, moved as they stood (no behaviour change):
 * wake-word.js, session-setup.js, main-handlers.js, build-services.js, notify-reminders.js and
 * status-sources.js. Each is given this file's own names as `ctx`; a name that can change while the
 * app runs is handed over as a getter, so the module reads it at the moment it uses it, as before.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const {
  app, BrowserWindow, ipcMain, session, shell, dialog, protocol, net, nativeTheme,
  powerMonitor, clipboard, nativeImage,
} = require('electron');

// E-26: `.env` and env-var provider keys are for development only (services/dev-env.js).
const devEnv = require('./services/dev-env');
devEnv.loadDevDotenv({ isPackaged: app.isPackaged });
const checks = require('./main/ipc/channel-checks');
const approvalGesture = require('./services/approval-gesture').shared;

const { isAppUrl } = require('./services/url-guard');
const { checkOutsideUrl, openOutsideUrl, openOutsideUrlOrThrow, openFixedAddress, openWrittenLink } = require('./services/outside-url');
const { createSecurityLog } = require('./services/security-log');
let securityLog = null; // security.log (B7), created once LOG_DIR is known
let writtenLinkOpen = false; // one question about a written link at a time (R4-URL-12)
let ownQuestion = null; // main's own yes / no question (services/own-question.js), made with the voice engine's manager
const pageCalls = require('./services/cockpit-link/page-calls').createPageCalls();

// ─── IPC sender gate ─────────────────────────────────────────────────────────
// Every IPC handler in the app (here and in every module) is registered through ipcMain, so both
// registration methods are wrapped once, before anything registers: a message is served only when
// it comes from the top frame of one of the app's own pages (exact origin of the local page
// server, see url-guard.js). A foreign page that somehow ends up in a window gets nothing.
{
  const trusted = (event) => {
    try {
      const frame = event?.senderFrame;
      if (!frame || (frame.parent && frame.parent !== null)) return false;
      // QA-SEC-16 (SA-16): an about:blank top frame is never one of the app's pages talking (isAppUrl lets it
      // through for navigation); only the page server's own pages may use IPC.
      if (/^about:/i.test(String(frame.url || ''))) return false;
      return isAppUrl(frame.url, serverUrl);
    } catch { return false; }
  };
  const warned = new Set();
  const refuse = (channel, event) => {
    let from = '';
    try { from = String(event?.senderFrame?.url || '').split(/[?#]/)[0].slice(0, 120); } catch { /* gone */ }
    if (!warned.has(channel)) {
      warned.add(channel);
      console.warn(`[IPC] refused '${channel}' from an untrusted page: ${from || 'unknown'}`);
    }
    securityLog?.record('ipc_refused', { channel, from: from || 'unknown' });
  };
  // QA-SEC-06: with People enforced, mail, connectors, the chat list and settings changes ask People's
  // rules first (services/identity/channel-rules.js). People off (the default): nothing changes.
  const peopleRefusal = (channel) => {
    try {
      return require('./services/identity/channel-rules').check(channel, () => require('./main/ipc/index').getIdentityService());
    } catch { return null; }
  };
  // N8: while Face Lock is closed or nobody is signed in, only what the lock screen and the sign-in
  // screen need answers (services/held-channels.js). Asked here, once, for every handler of the app.
  const heldGate = require('./services/held-channels').createHeldGate({
    isLocked: () => Boolean(services.faceLock?.isLocked?.()),
    // The same rule as the jobs main runs on its own (buildServices: signedOut, windowMayAct).
    isSignedOut: () => {
      const gate = require('./services/signin-gate');
      return gate.heldWhileSignedOut(services.account?.status?.()) && !gate.smokeSkipsSignIn({ smoke: SMOKE, env: process.env });
    },
    getLanguage: () => readLanguage(),
  });
  require('./services/ipc-sender-gate').installSenderGate({
    ipcMain, trusted, refuse,
    held: (channel) => heldGate.check(channel),
    rules: [peopleRefusal],
    // The cockpit link reads through a fixed few of these handlers, behind the same rules (services/cockpit-link/page-calls.js).
    offer: (channel, run) => pageCalls.offer(channel, run),
  });
}

// ─── identity, paths, flags ───────────────────────────────────────────────────

const APP_NAME = 'Jarvis';
// Plan R9: the assistant's chosen name in this process's notices, dialogs and tray (not in folder names).
const { named } = require('./services/assistant-name');
// Main's own words (dialogs, tray, notices), English and Bangla by the interface language (services/notice-strings.js).
const { notice } = require('./services/notice-strings');
const APP_ID = 'com.jarvis.desktop';
/**
 * `AXE_PROFILE=jarvis-smoke` gives a second, independent profile (own userData, own single-instance lock) for tests while the real app runs.
 * A smoke run (AXE_SMOKE=1) without a profile name uses `jarvis-smoke`, never the real profile (main/bootstrap/jarvis-bootstrap.js).
 */
const USER_DATA_NAME = require('./main/bootstrap/jarvis-bootstrap').profileName({ isPackaged: app.isPackaged, env: process.env });
// Neither switch works in an installed build: an environment variable must not open devtools or run test scripts there.
const IS_DEV = !app.isPackaged && process.env.NODE_ENV === 'development';
const SMOKE = !app.isPackaged && process.env.AXE_SMOKE === '1';
const REPO_ROOT = path.join(__dirname, '..');
const DIST_DIR = path.join(REPO_ROOT, 'dist');
// Engines and runtimes sit beside the app when installed (resources/), at the repo root in dev.
const RES_ROOT = app.isPackaged ? process.resourcesPath : REPO_ROOT;

/** The profile folder once it is pinned below; null when that failed (then nothing is wiped). */
let PINNED_USER_DATA = null;
try {
  const target = path.join(app.getPath('appData'), USER_DATA_NAME);
  // One-time move from the pre-rename profile ("axe") so keys and settings entered there survive.
  // INS-04: the old folder is removed only after the copy is verified (main/bootstrap/legacy-profile.js).
  if (USER_DATA_NAME === 'jarvis') {
    try { require('./main/bootstrap/legacy-profile').migrateLegacyProfile({ appDataDir: app.getPath('appData'), targetName: USER_DATA_NAME }); } catch (err) { console.warn('[Main] profile move failed:', err?.message || err); }
  }
  app.setPath('userData', target);
  PINNED_USER_DATA = target;
} catch (err) {
  console.warn('[Main] Could not pin userData directory:', err?.message || err);
}
// A smoke run keeps its "Documents" (the Jarvis Data folder, skills, usage log) inside its own
// userData, never in the person's real Documents folder (main/bootstrap/jarvis-bootstrap.js).
// Not a smoke run: nothing changes.
try { require('./main/bootstrap/jarvis-bootstrap').isolateSmokeData(app, { smoke: SMOKE }); } catch (err) { console.warn('[Main] smoke data folder:', err?.message || err); }
app.setAppUserModelId(APP_ID);
// Before its first WebRTC connection Chromium asks the GPU process which video encoders the
// graphics card has, and waits up to 3 s for each answer. On some cards no answer comes: the
// page then froze for 12 s at the first message (measured 14 Dec 2026: new RTCPeerConnection
// 6.0 s, each addTransceiver 3.0 s; 2 ms and 1 ms with this switch). The interface encodes no
// video (the call carries voice and data), so the hardware encoders are not needed.
// JARVIS_HW_VIDEO_ENCODE=1 keeps them, to compare.
if (process.env.JARVIS_HW_VIDEO_ENCODE !== '1') app.commandLine.appendSwitch('disable-accelerated-video-encode');
// The Jarvis logo on every window, the taskbar and Alt+Tab (written by tools/make-logo.py).
// Linux cannot read .ico, so it gets the same picture as a PNG.
const APP_ICON = path.join(__dirname, '..', 'dist', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
app.setName(APP_NAME);
// Linux: ties the windows to jarvis.desktop (tools/install-linux-desktop.js), so the dock and
// Alt+Tab show the Jarvis name and icon instead of a generic one.
if (process.platform === 'linux') { try { app.setDesktopName('jarvis.desktop'); } catch { /* older Electron */ } }

// Must precede app.ready.
protocol.registerSchemesAsPrivileged([
  // The map's tiles through main, so the provider key never reaches the page (services/geo/tile-protocol.js).
  require('./services/geo/tile-protocol').TILE_SCHEME_PRIVILEGES,
  // SEC-03 step 3, only with JARVIS_HUB_ORIGIN=1: Visual Hub pages from a scheme of their own (services/hub-origin.js).
  ...(require('./services/hub-origin').hubOriginOn() ? [require('./services/hub-origin').HUB_SCHEME_PRIVILEGES] : []),
]);

const USER_DATA = app.getPath('userData');
// Linux, the cockpit as the chosen interface (services/cockpit-ui.js): on a Wayland session the whole app starts as an X11 client
// (under XWayland), because a Wayland client cannot place the cockpit's window, keep it above the others or let clicks through it;
// and its window is made see-through. Decided in platform/cockpit-window.js from this profile's choice; nothing on Windows,
// nothing while the cockpit is not chosen, and never over an --ozone-platform switch the app was started with.
// Chromium has chosen X11 or Wayland before this file runs, so that one switch has to be on the command line: the app starts
// itself once more with it (never in a smoke run), and what is appended below is for the switches that are read later.
try {
  const cw = require('./platform/cockpit-window');
  const again = SMOKE ? null : cw.startAgain({ userDataDir: USER_DATA, argv: process.argv });
  if (again) { process.env[cw.AGAIN] = '1'; console.log('[Main] cockpit: starting again as an X11 client'); app.relaunch(again); app.exit(0); }
} catch (err) { console.warn('[Main] cockpit start again:', err?.message || err); }

// ─── single instance ──────────────────────────────────────────────────────────

// Taken here, before anything opens a file in the profile: a start that is refused touches nothing,
// and "Delete all my data" below runs only in the start that holds the lock (R1).
// Each refused request reaches the running app; the same launch id lets it act once (R13).
const SINGLE_INSTANCE_DATA = { launch: require('crypto').randomBytes(8).toString('hex') };
if (!app.requestSingleInstanceLock(SINGLE_INSTANCE_DATA)) {
  // A Jarvis that is still closing can hold the lock for a moment; one more try before giving up.
  const until = Date.now() + 1500;
  while (Date.now() < until) { /* brief wait, before anything else has started */ }
  if (!app.requestSingleInstanceLock(SINGLE_INSTANCE_DATA)) {
    console.log('[Instance] Another instance owns the lock; asking it to come forward.');
    app.exit(0);
  }
}

// "Delete all my data" (services/data-wipe.js): the request left a marker and restarted the app;
// the wipe runs here, before any service or log opens a file, and only by the start that holds the
// single-instance lock (main/bootstrap/wipe-gate.js): a second start while the first is still
// closing would delete against open files and take the marker away. Without the lock the marker
// stays for the start that has it. A test profile (AXE_PROFILE) wipes only its own folder, never
// the shared Documents / appData folders.
try {
  const wipeGate = require('./main/bootstrap/wipe-gate');
  const decision = PINNED_USER_DATA ? wipeGate.wipeDecision({ pending: require('./services/data-wipe').pending(PINNED_USER_DATA), holdsLock: app.hasSingleInstanceLock() }) : 'none';
  if (decision === 'run') {
    const real = USER_DATA_NAME === 'jarvis';
    const extras = require('./platform/wipe-extras');
    const home = real ? app.getPath('home') : '';
    require('./services/data-wipe').runPendingWipe({
      userDataDir: PINNED_USER_DATA,
      appDataDir: real ? app.getPath('appData') : '',
      documentsDir: real ? app.getPath('documents') : '',
      homeDir: home,
      extraFiles: real ? [extras.screenHandsTokenFile({ homeDir: home })].filter(Boolean) : [],
      dataDirOverride: real ? process.env.JARVIS_DATA_DIR || '' : '',
      tmpDir: real ? require('os').tmpdir() : '',
    }, {
      removeKey: real ? () => extras.removeSafeStorageKey({ appName: APP_NAME }) : undefined,
      removeSchedules: real ? () => extras.removeReminderSchedules({ homeDir: home }) : undefined,
      keep: wipeGate.LOCK_FILES,
    });
  } else if (decision === 'keep') console.warn('[Main] data erase not run: this start does not hold the single-instance lock. The request is kept for the next start.');
} catch (err) { console.warn('[Main] data erase failed:', err?.message || err); }
try {
  for (const [name, value] of require('./platform/cockpit-window').startSwitches({ userDataDir: USER_DATA, argv: process.argv })) {
    if (value) app.commandLine.appendSwitch(name, value); else app.commandLine.appendSwitch(name);
    console.log(`[Main] cockpit: started with --${name}${value ? `=${value}` : ''}`);
  }
} catch (err) { console.warn('[Main] cockpit start switches:', err?.message || err); }
// Local-only mode (L01, services/local-only.js): its switch and network guards, before any service starts.
require('./services/local-only').install({ userDataDir: USER_DATA, electronNet: net, ipcMain });
const LOG_DIR = path.join(USER_DATA, 'logs');
// Lower memory (plan P-memory, measured 15 Dec 2026 on the dev PC): running Chromium's network
// service inside the main process saves one helper process. The GPU service stays a separate
// process: inside the main process (in-process-gpu) it left the owner's window a blank grey
// surface on 15 Dec 2026, so it is opt-in only (JARVIS_IN_PROCESS_GPU=1, for measuring).
// After an unclean exit or a crash loop both stay separate. JARVIS_SEPARATE_GPU=1 keeps them separate.
// CA-10 (15 Dec 2026, later): Chromium's audio service runs inside the main process too. It starts
// with the first sound of any kind (a UI click tone is enough) and then stays for the whole session
// as its own process of about 95 MB working set (10 MB private); inside the main process it adds
// about 5 MB. Same rule as the network service: separate after an unclean exit or a crash loop,
// and JARVIS_SEPARATE_AUDIO=1 (or JARVIS_SEPARATE_GPU=1) keeps it separate.
{
  const { lastRunUnclean } = require('./services/crash-records');
  const separate = process.env.JARVIS_SEPARATE_GPU === '1' || lastRunUnclean(LOG_DIR);
  const gpuInMain = !separate && process.env.JARVIS_IN_PROCESS_GPU === '1';
  const audioInMain = !separate && process.env.JARVIS_SEPARATE_AUDIO !== '1';
  if (!separate) app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');
  // Added to any --disable-features given on the command line, not in place of it.
  if (audioInMain) app.commandLine.appendSwitch('disable-features', [app.commandLine.getSwitchValue('disable-features'), 'AudioServiceOutOfProcess'].filter(Boolean).join(','));
  if (gpuInMain) app.commandLine.appendSwitch('in-process-gpu');
  console.log(`[Main] network service: ${separate ? 'separate' : 'in the main process'}; audio service: ${audioInMain ? 'in the main process' : 'separate'}; GPU: ${gpuInMain ? 'in the main process' : 'separate'}`);
}
// CA-10 (15 Dec 2026, later): V8 keeps its heaps small (the flag Chrome uses on low-memory phones).
// The window's JavaScript heap otherwise grows from about 35 to 47 MB on the home screen while only
// about 20 MB is in use; with it, it stays near 20 MB. Measured: window process about 15 MB less
// private memory on average, no change in CPU with the orb moving. Nothing else changes.
// JARVIS_V8_DEFAULT_HEAP=1 leaves V8 as it is, to compare.
if (process.env.JARVIS_V8_DEFAULT_HEAP !== '1') app.commandLine.appendSwitch('js-flags', '--optimize-for-size');
securityLog = createSecurityLog({ dir: LOG_DIR });
// Status → Problems: every error, failure, warning and request Jarvis could not do, in one list (services/problems.js).
const problems = require('./services/problems').createProblems({
  dir: LOG_DIR,
  appInfo: () => ({ name: APP_NAME, version: app.getVersion(), packaged: app.isPackaged }),
});
require('./services/problems').setCurrent(problems);

// ─── file logging (console → userData/logs/axe-main.log, rotated) ────────────

// Lines are queued and written off the main thread, in order (services/log-writer.js). What is still
// queued is written at once on an uncaught error and when the process ends.
let logWriter = null;
function setupFileLogging() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const file = path.join(LOG_DIR, 'axe-main.log');
  logWriter = require('./services/log-writer').createLogWriter({ file, oldFile: path.join(LOG_DIR, 'axe-main.old.log'), maxBytes: 3 * 1024 * 1024 });
  // One line format (services/log.js, B5): ISO time, level, [component], message, key=value…, cid=….
  // Keys and tokens never reach the log file: consoleLine runs log-redact.js on every line
  // (Google, Anthropic, OpenAI, OpenRouter, Groq, JWT, Bearer, …).
  const { consoleLine } = require('./services/log');
  // Errors and warnings also go to Status → Problems; the first line is the title, the whole message the detail.
  const toProblem = (level, args) => {
    if (level !== 'ERROR' && level !== 'WARN') return;
    const text = args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'object' && a !== null ? safeJson(a) : String(a))).join(' ');
    const lines = text.split('\n');
    problems.record({ kind: level === 'ERROR' ? 'error' : 'warning', source: 'main', title: lines[0], detail: lines.length > 1 ? text : '' });
  };
  const wrap = (level, orig) => (...args) => {
    try { toProblem(level, args); } catch { /* the list never breaks logging */ }
    const line = `${consoleLine(level, args)}\n`;
    logWriter.write(line);
    try { orig.apply(console, args); } catch { /* EPIPE */ }
  };
  console.log = wrap('INFO', console.log);
  console.info = wrap('INFO', console.info);
  console.warn = wrap('WARN', console.warn);
  console.error = wrap('ERROR', console.error);
  logWriter.write(`--- ${APP_NAME} MAIN PROCESS LOG START: ${new Date().toISOString()} ---\n`);
  process.on('exit', () => logWriter.flushSync({ final: true }));
}
function safeJson(v) { try { return JSON.stringify(v); } catch { return String(v); } }
setupFileLogging();

// A9: an uncaught exception is logged, recorded, offered a restart once; a burst relaunches once,
// never in a loop (services/main-faults.js). crashRecords and dialog are looked up when needed.
const faultPolicy = require('./services/main-faults').createFaultPolicy({
  record: (kind, reason) => crashRecords?.record(kind, reason),
  prompt: () => dialog.showMessageBox({
    type: 'error',
    title: named(APP_NAME),
    message: named(notice('dialog.fault.message')),
    detail: notice('dialog.fault.detail'),
    buttons: [notice('dialog.fault.restart'), notice('dialog.fault.keep')],
    defaultId: 0,
    cancelId: 1,
  }).then(({ response }) => (response === 0 ? 'restart' : 'keep')),
  // A normal quit first (services and child processes are stopped); a quit that hangs is cut after 10 s.
  relaunch: (args) => { app.relaunch({ args }); setTimeout(() => app.exit(0), 10000).unref(); app.quit(); },
  isReady: () => app.isReady(),
  smoke: SMOKE,
  log: console,
});
process.on('uncaughtException', (err) => faultPolicy.onUncaught(err));
process.on('unhandledRejection', (err) => faultPolicy.onRejection(err));
// After the policy has logged it: the queued log lines are written at once, the process may not live long.
for (const fault of ['uncaughtException', 'unhandledRejection']) process.on(fault, () => logWriter?.flushSync());

// ─── ported modules (after the userData pin) ─────────────────────────────────

const ipcIndex = require('./main/ipc');
const { ensureJarvisDirectories, dataFolderFor } = require('./main/bootstrap/jarvis-bootstrap');
const { createPaths } = require('./main/shared/paths');
const keyStore = require('./services/key-store');
const { createCloudAccount } = require('./services/cloud-account');
const { createPhoneServer } = require('./services/phone-server');
const { createApiBridge } = require('./services/api-bridge');
const BRIDGE_TOKEN = require('crypto').randomBytes(24).toString('hex');
const { createAppConfig } = require('./services/app-config');
const { createEvents } = require('./services/events');
const { createUsageSharing, registerUsageSharingHandlers } = require('./services/usage-sharing');
const { deviceLabel } = require('./services/device-label');
const { createBilling } = require('./services/billing');
const { createPhonePush } = require('./services/phone-push');
const { createReminderWatch } = require('./services/reminder-watch');
const { readReminders: readVoiceReminders } = require('./services/voice-reminders');
const { createOsReminders, reminderIdFromArgv } = require('./services/os-reminders');
// Started by a Windows scheduled task for a reminder (os-reminders.js): `--reminder=<id>`.
const LAUNCH_REMINDER_ID = reminderIdFromArgv(process.argv);
const { shouldBlockFrameNavigation } = require('./services/frame-guard');
const { getMachineId } = require('./services/machine-id');
const { createStaticHandler } = require('./services/static-server');
const { createChatStore } = require('./services/chat-store');
const { createLocalData } = require('./services/local-data');
const { venvLaunch, pythonSpawnEnv } = require('./services/python-runtime');
const { createMediaBrowser } = require('./services/media-browser');
const { registerDesktopHandlers } = require('./services/desktop-manager');
const { LaunchAtLogin, isQuietLaunch, waitForQuietMoment } = require('./services/launch-at-login');
const { restoreWindowState, trackWindowState, besideWindow } = require('./services/window-state');
const { createContextReminders } = require('./services/context-reminders');
const { ComputerOverlay } = require('./services/computer-overlay');
const { AwarenessManager } = require('./services/awareness-manager');
const { MemoryService } = require('./services/memory/service');
const { createDirectLlm } = require('./services/memory/llm-direct');
const { createChatFeed } = require('./services/memory/chat-feed');
const { FileMemoryService, memoryRootFor, legacySources } = require('./services/file-memory/service');
const { VisualMemoryService } = require('./services/visual-memory/service');
const { facesRootFor } = require('./services/visual-memory/faces');
const { FaceLockManager } = require('./services/facelock-manager');
const { VoiceBetaManager } = require('./services/voice-beta-manager');
const { DesktopPresence } = require('./services/desktop-presence');
const { GestureControl } = require('./services/gesture-control');
const { PushToTalk } = require('./services/push-to-talk');
const { getSkillsLibrary } = require('./main/ipc/skills-handlers');
const { createNotifyCenter } = require('./services/notify-center');
const { learnQuietHours } = require('./services/sleep-inference');
const { heardSummary } = require('./services/heard');
const { createToolStats } = require('./services/tool-stats');
const { createHardwareMonitor } = require('./services/hardware-monitor');

const paths = createPaths(app);
const settingsFile = (name) => path.join(USER_DATA, name);

// ─── small JSON store ─────────────────────────────────────────────────────────

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // A file that is there but is not JSON read as the fallback (readJson): keep it, never save over it.
  require('./services/set-aside').setAsideUnlessJson(file, { label: 'Settings' });
  require('./services/atomic-write').writeAtomic(file, JSON.stringify(data, null, 2));
  return true;
}
const OK = { success: true };

// ─── state ────────────────────────────────────────────────────────────────────

let mainWindow = null;
let serverUrl = null;          // http://127.0.0.1:<port>
let quitting = false;
let shutdownDone = false; // set once shutdownServices() ended: only then may the quit go through
let crashRecords = null; // services/crash-records.js, made at start
// Safe mode (plan R4): after 3 crashes in 5 minutes the window still opens, but optional background
// services do not start, so the user can see what happened and choose to start normally.
let safeMode = false;
const RUN_STARTED_AT = Date.now();
let updateGuard = null; // services/update-guard.js: a data copy before a new version opens it (plan R3)
let doctor = null; // services/doctor.js, made with the IPC handlers
const infoPanels = new Map();  // panelId → { win, data }
let machineId = null;
const quiet = { launch: false };
let quietWait = null; // waitForQuietMoment() while a quiet start waits to load the page

const services = {
  chatStore: null, toolStats: null, mediaBrowser: null, launchAtLogin: null,
  overlay: null, awareness: null, memory: null, fileMemory: null, visualMemory: null,
  faceLock: null, voiceBeta: null, presence: null, gesture: null, ptt: null,
  notifyCenter: null, hardwareMonitor: null,
};
// The wake word listener: its state, settings and start / stop (main/wake-word.js).
const {
  wake, announceWake, wakeStatus, WAKE_FILE, wakeSettings, wakeModelsDir, stopWakeWord, startWakeWord,
} = require('./main/wake-word').createWakeWord({
  RES_ROOT, fs, named, path, pythonSpawnEnv, readJson, revealMain, services, settingsFile, spawn, venvLaunch,
  get mainWindow() { return mainWindow; },
  get noticeText() { return noticeText; },
  get quitting() { return quitting; },
});

// ─── keys (reference key-store envelope) ─────────────────────────────────────

function readKeyValue(file, fields, envName) {
  const { saved, value } = keyStore.readKey(file, fields);
  if (value) return value;
  if (saved) return '';                      // user cleared it on purpose
  return devEnv.envKeyFallback(envName, { isPackaged: app.isPackaged });
}
// Chats saved by the interface are handed to the memory store (see the save-chats handler).
const chatFeed = createChatFeed({ appendTurns: (input) => services.memory?.appendTurns?.(input) });
const keys = {
  gemini: () => readKeyValue(paths.getSecretKeyPath(), ['geminiKey', 'apiKey', 'key'], 'GEMINI_API_KEY'),
  geminiBackup: () => readKeyValue(paths.getSecretKeyPath(), ['geminiKeyBackup'], 'GEMINI_API_KEY_BACKUP'),
  groq: () => readKeyValue(paths.getGroqKeyPath(), ['apiKey', 'key', 'groqKey'], 'GROQ_API_KEY'),
  openai: () => readKeyValue(paths.getOpenAIKeyPath(), ['apiKey', 'key', 'openaiKey'], 'OPENAI_API_KEY'),
  openrouter: () => readKeyValue(paths.getOpenRouterKeyPath(), ['apiKey', 'key', 'openRouterKey'], 'OPENROUTER_API_KEY'),
};
async function saveKey(file, field, value) {
  // Remediation S02 / S01: success only once the encrypted file is on disk; a refusal or failure
  // comes back coded (secure_storage_unprotected, encrypt_failed, ...) and the earlier key stays.
  // With no keyring the key is kept for this run only (sessionOnly), never written to disk.
  try {
    await keyStore.writeKeysDurable(file, { [field]: String(value ?? '') }, { sessionOnlyWhenUnprotected: true });
  } catch (err) {
    return { success: false, code: err?.code || 'write_failed', error: err?.message || 'The key was not saved.', ...(err?.sessionOnly ? { sessionOnly: true } : {}) };
  }
  securityLog?.record('key_saved', { field, cleared: !String(value ?? '').trim() }); // never the value
  return OK;
}

// ─── local account + access envelope (replaces sign-in / licence server) ─────

const authFile = () => settingsFile('auth.json');
function readAuth() { return keyStore.readObject(authFile()); }

// ─── Language switch: which language Jarvis answers in ──────────────────────────────────────
// auto = English, and Bangla while the user speaks Bangla · en = always English · bn = always Bangla.
const LANGUAGES = ['auto', 'en', 'bn'];
const LANGUAGE_RULES = {
  auto: 'LANGUAGE: Speak English by default, from your very first line. When the user speaks Bangla to you, answer in Bangla; when they go back to English, so do you. Never Hindi or Urdu.',
  en: 'LANGUAGE: Always answer in English, even when the user speaks Bangla to you. Never Hindi or Urdu.',
  bn: 'LANGUAGE: Always answer in Bangla, even when the user speaks English to you; keep only names and technical words in English. Never Hindi or Urdu.',
};
const languageFile = () => path.join(USER_DATA, 'language.json');
let assistantNameStore = null;
let userBlockedStore = null;
function userBlocked() {
  if (!userBlockedStore) userBlockedStore = require('./services/user-blocked').createUserBlocked({ userDataDir: USER_DATA });
  return userBlockedStore;
}
function assistantName() {
  if (!assistantNameStore) assistantNameStore = require('./services/assistant-name').createAssistantName({ userDataDir: USER_DATA });
  return assistantNameStore;
}
function readLanguage() {
  try { const mode = JSON.parse(fs.readFileSync(languageFile(), 'utf8')).mode; if (LANGUAGES.includes(mode)) return mode; } catch { /* default */ }
  return 'auto';
}
// The main process's own notices in the interface language (services/notice-strings.js).
require('./services/notice-strings').setLanguageReader(() => readLanguage());
const noticeText = (key, vars) => require('./services/notice-strings').notice(key, vars);
function writeAuth(obj) { keyStore.writeObject(authFile(), obj); return obj; }
function localAccount() {
  const cur = readAuth();
  if (cur && cur.email) return cur;
  const email = String((!app.isPackaged && process.env.AXE_LOCAL_EMAIL) || `${os.userInfo().username}@local`).toLowerCase();
  return writeAuth({ email, approved: true, authenticatedAt: Date.now(), local: true });
}
function accessEnvelope() {
  const a = localAccount();
  return {
    success: true,
    approved: true,
    authoritative: false,
    source: 'local',
    email: a.email,
    license: { byok: true, lifetime: true, kind: 'lifetime' },
    cloud: { active: false, includedWithLifetime: false, lastPlan: null },
    plan: null,
    plans: [],
    limits: null,
    models: null,
    device: { id: machineId, name: deviceLabel({ os: require('./platform').current().os, id: machineId }) },
    caps: ['lifetime_byok'],
    periodEnd: null,
    reason: null,
    update_required: false,
    pcClockOffsetMs: 0,
    checkedAt: Date.now(),
  };
}
const CLOUD_OFF = (error = 'not_logged_in') => ({ success: false, error });

// ─── windows ──────────────────────────────────────────────────────────────────

function baseWebPreferences() {
  return require('./services/app-window-prefs').appWebPreferences({}, { devTools: IS_DEV });
}
// The interface is the one built from src/renderer into dist/next (pnpm ui:build; pnpm dist builds it).
// Every window of the app is a page of it: the main window, and by `?mode=` the info panel, the
// floating window, the living wallpaper and the gesture ring.
function pageUrl(query = '') {
  return `${serverUrl}/next/index.html${query}`;
}
// Exact origin of the local page server (url-guard.js); a prefix test let "http://127.0.0.1:port@evil.com" through.
function isLocalAppUrl(url) {
  return isAppUrl(url, serverUrl);
}
const isPlaceholderTarget = (u) => /(^|.)jarvis.local$/i.test(u.hostname) || /@jarvis.local/i.test(u.pathname);
function openOutside(url) {
  try {
    const u = new URL(String(url));
    if (isPlaceholderTarget(u)) return; // no site behind the placeholder domain
  } catch { return; }
  // outside-url.js: https and mailto only, no credentials, hidden characters or disguised hosts.
  void openOutsideUrl(shell, String(url), { mailto: true });
}
/** The services (presence, gesture) load their own pages through this. */
function loadPage(win, query, label) {
  win.loadURL(pageUrl(query || '')).catch((err) => console.warn(`[Main] ${label || 'page'} load failed:`, err?.message || err));
}

// The frame per system (platform/window-chrome.js, UI-10): Windows and Linux hide the title bar
// and the overlay puts the window buttons on the right.
const WINDOW_CHROME = require('./platform/window-chrome').windowChrome();

function createMainWindow() {
  // Smoke runs can ask for a window size (AXE_SMOKE_SIZE=1872x1080) to check a layout at that size.
  const smokeSize = SMOKE && /^\d{3,4}x\d{3,4}$/.test(process.env.AXE_SMOKE_SIZE || '') ? process.env.AXE_SMOKE_SIZE.split('x').map(Number) : null;
  // The window's last place, checked against the screens that exist now (services/window-state.js). Smoke runs keep their fixed size.
  const stateFile = path.join(USER_DATA, 'window-state.json');
  const placed = SMOKE ? null : restoreWindowState({ file: stateFile, screen: require('electron').screen, defaults: { width: 1280, height: 820, minWidth: 1100, minHeight: 640 } });
  const win = new BrowserWindow({
    ...(placed ? placed.bounds : { width: smokeSize ? smokeSize[0] : 1280, height: smokeSize ? smokeSize[1] : 820 }),
    minWidth: 1100,
    minHeight: 640,
    show: !quiet.launch,
    icon: APP_ICON,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    title: APP_NAME,
    // Windows and Linux: no system title bar, the page draws the top strip and the overlay gives the window buttons.
    ...WINDOW_CHROME.windowOptions,
    webPreferences: baseWebPreferences(),
  });
  // Not when the cockpit has just put it away: showing it would open it again behind the cockpit.
  win.once('ready-to-show', () => { if (!quiet.launch && !win.isMinimized()) win.show(); });
  if (placed) trackWindowState(win, { file: stateFile, maximized: placed.maximized, lent: () => services.cockpitPages?.lent() === true });
  if (SMOKE || IS_DEV) {
    for (const ev of ['did-start-loading', 'did-start-navigation', 'did-navigate', 'did-stop-loading', 'did-frame-finish-load']) {
      win.webContents.on(ev, (...a) => console.log(`[Main][wc] ${ev}`, typeof a[1] === 'string' ? a[1] : ''));
    }
    win.webContents.on('preload-error', (_e, p, err) => console.error('[Main][wc] preload-error', p, err?.message || err));
    win.webContents.on('unresponsive', () => console.error('[Main][wc] unresponsive'));
  }
  win.webContents.on('dom-ready', () => console.log('[Main] Renderer dom-ready:', win.webContents.getURL()));
  // Hang guard: when the page stops answering for a while, ask what to do instead of leaving a
  // frozen window. If it comes back by itself, the question just goes unanswered.
  let asking = false;
  win.on('unresponsive', async () => {
    if (asking || SMOKE || win.isDestroyed()) return;
    asking = true;
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', title: named(APP_NAME), noLink: true, defaultId: 0, cancelId: 0,
        message: named(notice('dialog.unresponsive.message')),
        detail: notice('dialog.unresponsive.detail'),
        buttons: [notice('dialog.unresponsive.wait'), notice('dialog.reload'), notice('dialog.quit')],
      });
      if (win.isDestroyed()) return;
      if (response === 1) win.webContents.reloadIgnoringCache();
      else if (response === 2) app.quit();
    } catch { /* window gone */ } finally { asking = false; }
  });
  // A page that fails to load (the local server was slow to start) is tried again a few times.
  let loadTries = 0;
  win.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || loadTries >= 3) return;
    loadTries += 1;
    console.warn(`[Main] page failed to load (${description}); trying again (${loadTries}/3)`);
    setTimeout(() => { if (!win.isDestroyed()) win.webContents.loadURL(url).catch(() => {}); }, 800 * loadTries);
  });
  win.webContents.on('did-finish-load', () => { loadTries = 0; });
  if (SMOKE && process.env.AXE_SMOKE_SKIP_ONBOARDING === '1') {
    let seeded = false;
    win.webContents.on('dom-ready', () => {
      if (seeded) return;
      seeded = true;
      let extra = {};
      try { extra = JSON.parse(process.env.AXE_SMOKE_SEED || '{}'); } catch { console.warn('[Smoke] AXE_SMOKE_SEED is not JSON'); }
      const seed = JSON.stringify({ jarvis_onboarding_seen: 'true', ...extra });
      win.webContents.executeJavaScript(
        `(() => { const seed = ${seed}; let changed = false;
          for (const [k, v] of Object.entries(seed)) { if (localStorage.getItem(k) !== String(v)) { localStorage.setItem(k, String(v)); changed = true; } }
          if (changed) { location.reload(); return 'seeded ' + Object.keys(seed).join(','); } return 'already'; })()`,
      ).then((r) => console.log('[Smoke] localStorage seed:', r)).catch((err) => console.warn('[Smoke] seed failed:', err?.message));
    });
  }
  win.webContents.on('did-finish-load', () => console.log('[Main] Renderer loaded:', win.webContents.getURL()));
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame) console.error(`[Main] Renderer load failed: ${code} ${desc} ${url}`);
  });
  // Renderer console → main log (warnings and errors always; everything in dev/smoke).
  // Electron 35+: one event object with level as a word (positional args are deprecated).
  const LEVELS = { debug: 0, info: 1, warning: 2, error: 3 };
  win.webContents.on('console-message', (e) => {
    const level = LEVELS[e?.level] ?? 1;
    const message = e?.message;
    const line = e?.lineNumber;
    const sourceId = e?.sourceId;
    if (level >= 2 || IS_DEV || SMOKE) {
      const src = sourceId ? ` (${path.basename(String(sourceId).split('?')[0])}:${line})` : '';
      (level >= 3 ? console.error : level === 2 ? console.warn : console.log)(`[Renderer]${src} ${String(message).slice(0, 600)}`);
    }
  });
  // The Jarvis Browser's overlay ids and panel rectangle belong to this page: a reload (did-navigate
  // is main-frame only) or a dead renderer drops them, so the browser page never stays hidden or
  // stuck over the window (services/browser/controller.js resetWindow).
  win.webContents.on('did-navigate', () => { try { services.browser?.resetWindow?.('reload'); } catch { /* browser optional */ } });
  win.webContents.on('render-process-gone', (_e, d) => {
    try { services.browser?.resetWindow?.('renderer-gone'); } catch { /* browser optional */ }
    console.error('[Main] Renderer gone:', d?.reason);
    if (d?.reason !== 'clean-exit' && !quitting) crashRecords?.record('window', String(d?.reason || '').replace(/[^a-z0-9_-]/gi, '_').toLowerCase());
    if (d?.reason !== 'clean-exit' && !quitting) {
      dialog.showMessageBox(win, { type: 'error', title: named(APP_NAME), message: named(notice('dialog.gone.message')), buttons: [notice('dialog.reload'), notice('dialog.quit')] })
        .then(({ response }) => (response === 0 ? win.webContents.reload() : app.quit()));
    }
  });
  // Windows shutdown or sign-out: Electron ends the app without before-quit.
  win.on('session-end', () => flushOnSessionEnd());
  win.on('closed', () => {
    mainWindow = null;
    // Nothing of the session outlives its window: the gesture camera stops and the side windows close, so the app can quit.
    try { services.gesture?.stop?.(); } catch { /* ignore */ }
    try { destroyAuxWindows(); } catch { /* ignore */ }
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (!IS_DEV && input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toUpperCase() === 'I'))) event.preventDefault();
    // QA-SEC-08: Enter / Space from the real keyboard may answer an approval (services/approval-gesture.js).
    try { approvalGesture.noteKey(input); } catch { /* */ }
  });
  // QA-SEC-08: a real left click or tap in this window may answer an approval; only this page may answer.
  try { approvalGesture.setMainContents(win.webContents); } catch { /* */ }
  win.webContents.on('input-event', (_event, input) => { try { approvalGesture.noteInput(input); } catch { /* */ } });
  return win;
}

// Earlier builds let the browser keep the page's files "forever", and the bundle keeps its name
// when it changes. When the files on disk differ from the last launch, the browser's copy goes.
async function dropStalePageCache() {
  try {
    const stat = (rel) => { try { const s = fs.statSync(path.join(DIST_DIR, rel)); return `${s.size}-${Math.floor(s.mtimeMs)}`; } catch { return '-'; } };
    // The server's own file too: a new file type there (.mjs, 23 Dec 2026) must not meet an old cached answer.
    let server = '-';
    try { const s = fs.statSync(path.join(__dirname, 'services', 'static-server.js')); server = `${s.size}-${Math.floor(s.mtimeMs)}`; } catch { /* inside a package it may not stat */ }
    const stamp = [app.getVersion(), `server:${server}`, stat('next/index.html'), ...fs.readdirSync(path.join(DIST_DIR, 'next', 'assets')).sort().map((f) => `${f}:${stat(`next/assets/${f}`)}`)].join('|');
    const file = path.join(USER_DATA, 'page-files.stamp');
    let last = '';
    try { last = fs.readFileSync(file, 'utf8'); } catch { /* first launch */ }
    if (last === stamp) return;
    await session.defaultSession.clearCache();
    fs.writeFileSync(file, stamp);
    console.log('[Main] page files changed since last launch: browser cache cleared');
  } catch (err) { console.warn('[Main] cache check failed:', err?.message || err); }
}

async function loadMainWindow() {
  if (!mainWindow) return;
  await dropStalePageCache();
  if (quiet.launch) {
    // Wait for the PC to settle after sign-in (CPU calm and online, 4-90 s). Opening Jarvis meanwhile
    // (revealMain) releases the wait: the page loads at once.
    quietWait = waitForQuietMoment({ log: console });
    const r = await quietWait.promise;
    quietWait = null;
    console.log('[Startup] Quiet start: loading now', r);
  }
  mainWindow.loadURL(pageUrl()).catch((err) => console.error('[Main] main load failed:', err?.message || err));
}

function revealMain() {
  // A page of it that stands in the cockpit gives the window back first.
  if (services.cockpitPages?.lent()) services.cockpitPages.release(false);
  // The main window is in front from now on: the quiet start's background (floating only) ends.
  try { services.presence?.setBackground(false); } catch { /* ignore */ }
  quietWait?.release();
  // A window made again here is shown: the quiet start was for the first one only.
  if (!mainWindow || mainWindow.isDestroyed()) { quiet.launch = false; mainWindow = createMainWindow(); ipcIndex.setMainWindow(mainWindow); attachWindowToServices(mainWindow); loadMainWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function infoPanelWindow(panelId) {
  const existing = infoPanels.get(panelId);
  if (existing && !existing.win.isDestroyed()) return existing;
  const win = new BrowserWindow({
    width: 560, height: 720, ...besideWindow(mainWindow, require('electron').screen, { width: 560, height: 720 }), minWidth: 380, minHeight: 320,
    backgroundColor: '#000000', autoHideMenuBar: true, title: APP_NAME, icon: APP_ICON, frame: false, alwaysOnTop: false, show: false,
    webPreferences: baseWebPreferences(),
  });
  const entry = { win, data: null };
  infoPanels.set(panelId, entry);
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => infoPanels.delete(panelId));
  win.loadURL(pageUrl(`?mode=info&panelId=${encodeURIComponent(panelId)}`)).catch(() => {});
  return entry;
}

function destroyAuxWindows() {
  for (const [id, { win }] of infoPanels) { try { win.destroy(); } catch { /* ignore */ } infoPanels.delete(id); }
}

// ─── static server ────────────────────────────────────────────────────────────

// The page keeps what the user set (profile, chosen character, theme, tour progress) in the browser's
// storage, and that storage belongs to the page's address. A new port on every launch was a new
// address, so everything set was gone the next day. Each profile now has its own fixed port; only
// if another program holds it do the next few get tried, and a free one as the last resort.
const STATIC_PORT_BASE = 47821;
function preferredStaticPorts() {
  let offset = 0;
  if (USER_DATA_NAME !== 'jarvis') {
    let hash = 0;
    for (const ch of USER_DATA_NAME) hash = (hash * 31 + ch.charCodeAt(0)) % 400;
    offset = 10 + hash * 5;
  }
  const first = STATIC_PORT_BASE + offset;
  return [first, first + 1, first + 2, first + 3, first + 4, 0];
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const pages = createStaticHandler({ distPath: DIST_DIR });
    // "/__api/<name>": the page's forms, answered from the project's own server (services/api-bridge.js).
    const handler = (req, res) => { if (!(services.apiBridge && services.apiBridge(req, res))) pages(req, res); };
    const server = http.createServer(handler);
    const ports = preferredStaticPorts();
    server.on('error', (err) => {
      // Taken by another program, or inside a range Windows reserves (Hyper-V / WSL): try the next.
      if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES') && ports.length) { server.listen(ports.shift(), '127.0.0.1'); return; }
      reject(err);
    });
    server.listen(ports.shift(), '127.0.0.1', () => {
      const { port } = server.address();
      serverUrl = `http://127.0.0.1:${port}`;
      console.log('[Main] Static server on', serverUrl);
      resolve(server);
    });
  });
}
// ─── session hardening (same shape as the reference; the renderer was built against it) ──

function setupSession() {
  return require('./main/session-setup').setupSession({
    BRIDGE_TOKEN, IS_DEV, SMOKE, isLocalAppUrl, keys, services, session,
    get securityLog() { return securityLog; },
    get serverUrl() { return serverUrl; },
  });
}

app.on('web-contents-created', (_e, contents) => {
  // App windows stay on the app's pages; the web agent's and the Jarvis Browser's pages follow
  // their own guards instead (main/nav-guard.js, services/browser/guards.js).
  require('./main/nav-guard').installAppNavigationGuard(contents, {
    isLocalAppUrl, openOutside, shouldBlockFrameNavigation, isGuarded: require('./services/browser/guards').isGuarded, getSecurityLog: () => securityLog,
  });
  contents.on('context-menu', (_ev, params) => {
    if (!params.isEditable) return;
    const { Menu } = require('electron');
    Menu.buildFromTemplate([{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }]).popup();
  });
});

// ─── Clipboard quick actions (W10) ───────────────────────────────────────────

function registerClipboardActions() {
  return require('./main/main-handlers').registerClipboardActions({
    OK, USER_DATA, clipboard, handle, keys, services,
    get mainWindow() { return mainWindow; },
  });
}

// ─── IPC: the channels that were inside main.jsc ─────────────────────────────

/** Handlers are written as `fn(firstArg, event)`; the first argument is `undefined` when the renderer sent none. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try { return await fn(args[0], event, ...args.slice(1)); } catch (err) { console.warn(`[IPC] ${channel} failed:`, err?.message || err); throw err; }
  });
}
/** Wraps a handler body that runs argument checks (main/ipc/channel-checks.js): a ValidationError becomes `onInvalid(err)`. */
function checked(fn, onInvalid = checks.invalidReply) {
  return require('./main/ipc/validate').guard(fn, (err) => {
    console.warn(`[IPC] refused input: ${err.field} ${err.code}`);
    return onInvalid(err);
  });
}
function jsonPair(loadChannel, saveChannel, file, fallback, saved = OK) {
  handle(loadChannel, () => readJson(file(), fallback));
  handle(saveChannel, checked((data) => {
    const next = checks.checkJsonStore(saveChannel, data) ?? fallback;
    writeJson(file(), next);
    return saved;
  }));
}

function registerMainHandlers() {
  return require('./main/main-handlers').registerMainHandlers({
    APP_NAME, BrowserWindow, CLOUD_OFF, LANGUAGES, LANGUAGE_RULES, LOG_DIR, OK, REPO_ROOT, RES_ROOT, SMOKE,
    USER_DATA, USER_DATA_NAME, WAKE_FILE, WINDOW_CHROME, announceWake, app, approvalGesture, assistantName, chatFeed,
    checkOutsideUrl, checked, checks, dialog, fs, getSkillsLibrary, handle, infoPanelWindow, infoPanels, ipcMain,
    isPlaceholderTarget, jsonPair, keyStore, languageFile, localAccount, named, notice, openOutsideUrl,
    openOutsideUrlOrThrow, openWrittenLink, os, path, paths, problems, readLanguage, registerClipboardActions,
    registerUsageSharingHandlers, saveKey, services, settingsFile, shell, startWakeWord, stopWakeWord, userBlocked,
    wake, wakeModelsDir, wakeSettings, wakeStatus, writeJson,
    get crashRecords() { return crashRecords; },
    get doctor() { return doctor; }, set doctor(value) { doctor = value; },
    get mainWindow() { return mainWindow; },
    get quitting() { return quitting; },
    get safeMode() { return safeMode; },
    get securityLog() { return securityLog; },
    get writtenLinkOpen() { return writtenLinkOpen; }, set writtenLinkOpen(value) { writtenLinkOpen = value; },
  });
}

// ─── services ─────────────────────────────────────────────────────────────────

function buildServices() {
  return require('./main/build-services').buildServices({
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
    get doctor() { return doctor; },
    get machineId() { return machineId; },
    get mainWindow() { return mainWindow; },
    get ownQuestion() { return ownQuestion; }, set ownQuestion(value) { ownQuestion = value; },
    get quitting() { return quitting; },
    get safeMode() { return safeMode; },
    get securityLog() { return securityLog; },
  });
}

// The notification centre, the hardware monitor, due reminders and the learned wake time (main/notify-reminders.js).
const {
  learnedWake, refreshLearnedWake, buildNotifyServices, notifyReminder, startReminderWatch,
} = require('./main/notify-reminders').createNotifyReminders({
  APP_NAME, LAUNCH_REMINDER_ID, SMOKE, app, createHardwareMonitor, createNotifyCenter, createOsReminders,
  createReminderWatch, handle, heardSummary, learnQuietHours, named, path, readVoiceReminders, services,
  get mainWindow() { return mainWindow; },
  get safeMode() { return safeMode; },
});

function attachWindowToServices(win) {
  ipcIndex.setMainWindow(win);
  for (const s of [services.awareness, services.faceLock, services.voiceBeta, services.gesture, services.ptt]) {
    try { s?.setWindow?.(win); } catch (err) { console.warn('[Main] setWindow failed:', err?.message); }
  }
  if (safeMode) return; // no floating window or wallpaper in safe mode
  try { services.presence?.attachMainWindow(win); } catch (err) { console.warn('[Main] presence attach failed:', err?.message); }
}

function afterFirstPaint() {
  if (safeMode) { console.log('[Main] First paint — safe mode: background work stays off.'); return; }
  console.log('[Main] First paint — background work may start.');
  try { services.memory.ensure(); } catch (err) { console.warn('[Memory] ensure:', err?.message); }
  setInterval(() => { try { services.memory.tick(); } catch { /* */ } }, 10 * 60 * 1000).unref();
  // People: the upkeep (health check, backup) of each person's own open store. No digest runs there.
  setInterval(() => { try { void services.memoryScope?.tick().catch(() => {}); } catch { /* */ } }, 10 * 60 * 1000).unref();
  // The page may already have started it (set-wake-word-name on load): one listener only.
  if (!wake.child && !wake.timer && !wake.gaveUp) startWakeWord();
  // Plan R3: two minutes up with no crash ends a new version's trial.
  setTimeout(() => {
    // Only crashes of this run count (a helper that died, a fault in main); an unclean end of the run before does not.
    const sinceStart = require('./services/crash-records').crashesThisRun(crashRecords?.list() || [], RUN_STARTED_AT);
    if (!safeMode && sinceStart === 0) updateGuard?.confirm();
  }, SMOKE && Number(process.env.AXE_SMOKE_TRIAL_MS) > 0 ? Number(process.env.AXE_SMOKE_TRIAL_MS) : 2 * 60 * 1000).unref();
}

async function shutdownServices() {
  // Order (electron/main/shutdown-runner.js): the saves first, so they are done before anything can
  // use up the quit's time; then the steps that only stop a service (skipped past the overall cap);
  // last the stores are closed and everything is saved once more, for what the stopping wrote.
  const steps = [
    ['chats:save', async () => { try { await services.chatStore?.idle?.(); } catch { /* ignore */ } services.chatStore?.flushSync?.(); }, 'data'],
    ['tool-stats:save', () => { services.toolStats?.flush?.(); }, 'data'],
    ['devices:save', () => services.devices?.flush(), 'data'],
    ['keys:save', () => keyStore.flush(), 'data'],
    ['wake', () => stopWakeWord({ sync: true })],
    ['learnedWake', () => { if (learnedWake.timer) { clearInterval(learnedWake.timer); learnedWake.timer = null; } }],
    // A meeting still recording: the kept WAV gets its real header and the Linux pw-loopback child is ended.
    ['meetingNotes', () => services.meetingNotes?.dispose?.()],
    ['osReminders', async () => { services.osReminders?.stop(); await services.osReminders?.sync(); }],
    ['hardwareMonitor', () => services.hardwareMonitor?.stop()],
    ['notifyCenter', () => services.notifyCenter?.stop()],
    ['cockpitUi', () => services.cockpitUi?.stop()],
    ['cockpitLink', () => services.cockpitLink?.stop()],
    ['phone', () => services.phone?.stop()],
    ['phoneTasks', () => services.phoneTasks?.stop()],
    ['reminderWatch', () => services.reminderWatch?.stop()],
    ['webAgent', () => services.webAgent?.shutdown()],
    ['voiceBeta', () => services.voiceBeta?.shutdown()],
    ['emergencyStop', () => services.emergencyStop?.shutdown()],
    ['teach', () => services.teach?.shutdown()],
    ['awareness', () => services.awareness?.stop()],
    ['presence', () => services.presence?.shutdown()],
    ['answerCards', () => services.answerCards?.shutdown()],
    ['commitments', () => services.commitments?.stop()],
    ['gesture', () => services.gesture?.shutdown()],
    ['routines', () => services.routines?.stop()],
    ['self', () => services.self?.stop()],
    ['contextReminders', () => services.contextReminders?.stop()],
    ['mailCalendar', () => services.mailCalendar?.stop()],
    ['docIndex', () => services.docIndex?.stop()],
    ['notesFolder', () => services.notesFolder?.stop()],
    ['proactive', () => services.proactive?.stop()],
    ['ptt', () => services.ptt?.shutdown()],
    ['overlay', () => services.overlay?.destroy()],
    ['browser', () => services.browser?.shutdown()],
    ['workspaces', () => services.workspaces?.shutdown()],
    ['geo', () => services.geo?.stop()],
    // People: each person's own open stores are closed, and no chat waits for a speaker any more.
    ['memoryScope', () => { try { chatFeed.close(); } catch { /* */ } services.memoryScope?.shutdown(); }, 'data'],
    ['memory', () => services.memory?.shutdown(), 'data'],
    ['fileMemory', () => services.fileMemory?.close(), 'data'],
    ['chats', async () => { try { await services.chatStore?.idle?.(); } catch { /* ignore */ } services.chatStore?.flushSync?.(); }, 'data'],
    ['tool-stats', () => { services.toolStats?.flush?.(); }, 'data'],
    // Key files are encrypted and written in the background (async safeStorage): wait for them.
    ['chromeControl', () => services.chromeControl?.shutdown(), 'data'],
    ['connectors', () => services.connectors?.shutdown(), 'data'],
    ['devices', () => services.devices?.flush(), 'data'],
    ['keys', () => keyStore.flush(), 'data'],
  ];
  await require('./main/shutdown-runner').runShutdownSteps(steps);
}

// ─── lifecycle ────────────────────────────────────────────────────────────────

/**
 * A tray (menu-bar) icon with Show / Quit where the platform layer says so (platform/tray.js).
 * Linux: a Wayland app cannot pin the floating bar above other windows or place it, so the bar may
 * be hidden behind them; the tray is the way back to Jarvis that is always there (GNOME needs the
 * AppIndicator extension, which Ubuntu ships turned on). Windows: none.
 */
let appTray = null;
function createTray() {
  const plan = require('./platform/tray').trayPlan();
  if (!plan || appTray) return;
  try {
    const { Tray, Menu, nativeImage } = require('electron');
    let icon = nativeImage.createFromPath(plan.file || APP_ICON);
    if (plan.size) icon = icon.resize({ width: plan.size, height: plan.size });
    if (plan.template) icon.setTemplateImage(true);
    appTray = new Tray(icon);
    appTray.setToolTip(named('Jarvis'));
    appTray.setContextMenu(Menu.buildFromTemplate([
      { label: named(notice('tray.show')), click: () => revealMain() },
      { type: 'separator' },
      { label: notice('tray.quit'), click: () => app.quit() },
    ]));
    appTray.on('click', () => revealMain());
    if (!plan.probeHost) return;
    // Electron's tray shows only where a StatusNotifier host answers (GNOME: the AppIndicator
    // extension). Asked once; the answer reaches the capability list and the log.
    require('./platform/live').checkTrayHost().then((host) => {
      if (host && !host.success) console.warn('[Tray] the icon may not be visible:', host.errorMessage);
    }, () => { /* the question failed; the capability answer stays unprobed */ });
  } catch (err) {
    console.warn('[Tray] not available:', err?.message || err);
  }
}

// Plan R13: `jarvis --talk | --ask | --area | --show | --stop` from a second start (desktops that
// give apps no global hotkeys). Each does what its button or hotkey does; the switch is off by
// default (then a second start only shows the window), --stop always works.
const mainPageSend = (channel, payload) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  try { mainWindow.webContents.send(channel, payload); return true; } catch { return false; }
};
services.cliCommands = require('./services/cli-commands').createCliCommands({
  userDataDir: USER_DATA,
  showMain: () => revealMain(),
  // Settings writes the commands with this path; in development there is no single program to name.
  program: app.isPackaged ? process.execPath : null,
  actions: {
    show: () => revealMain(),
    // The floating window's microphone: the page starts or ends the conversation, never behind the lock.
    talk: () => { if (!mainPageSend('presence:command', { type: 'toggle' })) revealMain(); },
    // The emergency stop, as the floating window's Stop: every target, and the page's own work.
    stop: () => { mainPageSend('presence:command', { type: 'stop-work' }); return services.emergencyStop?.stopAll('app'); },
    // R8 / R2's own hotkey paths: each keeps its own switch and the lock check.
    ask: () => services.ask?.bubble?.openAtPointer?.(),
    area: () => services.ask?.areaSelect?.open?.('command'),
  },
});
services.cliCommands.registerIpc(ipcMain);

app.on('second-instance', (_e, argv, _cwd, additionalData) => {
  // A reminder task found Jarvis already running: the in-app watcher handles it (no double).
  if (reminderIdFromArgv(argv)) { services.reminderWatch?.tick?.()?.catch?.(() => {}); return; }
  services.cliCommands.handle(argv, additionalData);
});

function statusProbes() {
  return require('./main/status-sources').statusProbes({
    keyStore, keys, paths, services,
  });
}

function diagnosticSources() {
  return require('./main/status-sources').diagnosticSources({
    APP_NAME, BRIDGE_TOKEN, LOG_DIR, app, keys, os, path, services, settingsFile, statusProbes,
    get crashRecords() { return crashRecords; },
    get doctor() { return doctor; },
    get safeMode() { return safeMode; },
    get updateGuard() { return updateGuard; },
  });
}

app.whenReady().then(async () => {
  console.log(`[Main] ${APP_NAME} ${app.getVersion()} starting (electron ${process.versions.electron}, dev=${IS_DEV}, smoke=${SMOKE})`);
  nativeTheme.themeSource = 'dark';
  // QA-SEC-14: the profile folder is owner-only (0700) on Linux; nothing is done on Windows (its ACL).
  try { require('./platform/paths').ownerOnlyDir(USER_DATA); } catch { /* never stops the start */ }
  // QA-SEC-07 (menu part): an installed build's menu has no Toggle DevTools / Reload (services/app-menu.js).
  require('./services/app-menu').applyAppMenu({ Menu: require('electron').Menu, isPackaged: app.isPackaged, log: console });
  // Async safeStorage (Electron 45): decrypt the key files once, before anything reads a key.
  try {
    const ks = await keyStore.init(USER_DATA, { log: console, subdirs: ['identity'] });
    console.log(`[Main] key store: ${ks.ok ? `async, ${ks.loaded} file(s), encryption ${ks.available ? 'on' : 'OFF'}` : ks.reason}`);
  } catch (err) { console.warn('[Main] key store init:', err?.message || err); }
  quiet.launch = !SMOKE && (isQuietLaunch(process.argv, { simulate: process.env.JARVIS_SIMULATE_STARTUP }) || Boolean(LAUNCH_REMINDER_ID));

  // Not awaited: the hardware lookup can take seconds and the window does not need it.
  getMachineId({ userDataDir: USER_DATA, si: () => require('systeminformation') }).then((id) => { machineId = id; }).catch((err) => console.warn('[Main] machine id:', err?.message));

  // Crash records (services/crash-records.js): an unclean last exit is noted now, a clean quit clears the marker.
  try {
    crashRecords = require('./services/crash-records').createCrashRecords({ dir: LOG_DIR, log: console });
    if (crashRecords.begin()) console.warn('[Crash] the last run did not close cleanly');
    safeMode = !SMOKE && crashRecords.loop() || (SMOKE && process.env.AXE_SMOKE_SAFE_MODE === '1');
    if (safeMode) console.warn(`[Crash] ${crashRecords.recent()} crashes in 5 minutes: safe mode (optional services stay off)`);
  } catch (err) { console.warn('[Crash] records:', err?.message || err); }
  // Plan R3: a new version copies the user's data before any service opens (and may migrate) it.
  try {
    updateGuard = require('./services/update-guard').createUpdateGuard({ userDataDir: USER_DATA, version: app.getVersion(), log: (m) => console.log(m) });
    const u = updateGuard.prepare();
    if (u.trial) console.log(`[Update] ${u.version} is on trial (start ${u.trial.starts})`);
  } catch (err) { console.warn('[Update] guard:', err?.message || err); }
  // Plan A4: the app's own command checks know the user's blocked phrases from the start.
  try { require('./services/command-policy').setUserBlocked(userBlocked().get()); } catch { /* none */ }
  // Plan R9: read the assistant's name once now, so the notices below use it from the start.
  try { assistantName().get(); } catch { /* the factory name stays */ }
  app.on('child-process-gone', (_e, d) => {
    if (quitting || !d || d.reason === 'clean-exit') return;
    crashRecords?.record('helper', String(d.reason || '').replace(/[^a-z0-9_-]/gi, '_').toLowerCase());
  });
  setupSession();
  try { require('./services/geo/tile-protocol').registerTileProtocol(protocol, () => services.geo || null); } catch (err) { console.warn('[Geo] tile route not registered:', err?.message || err); }
  // SEC-03 step 3: the page's channel always; the jarvis-hub: scheme only with JARVIS_HUB_ORIGIN=1 (services/hub-origin.js).
  try { require('./services/hub-origin').registerHubOrigin({ ipcMain, protocol, mayAct: () => (services.windowMayAct ? services.windowMayAct() === true : false), appOrigin: () => (serverUrl ? new URL(serverUrl).origin : ''), log: console }); } catch (err) { console.warn('[Hub] page route not registered:', err?.message || err); }
  ensureJarvisDirectories(app);

  registerMainHandlers();
  registerDesktopHandlers();
  ipcIndex.registerDomainHandlers();
  require('./main/ipc/platform-handlers').registerPlatformHandlers();
  require('./main/ipc/diagnostics-handlers').registerDiagnosticsHandlers({
    getSources: diagnosticSources, getWindow: () => mainWindow, getDownloadsDir: () => app.getPath('downloads'),
  });
  buildServices();

  await startStaticServer();
  mainWindow = createMainWindow();
  if (!SMOKE) createTray();
  attachWindowToServices(mainWindow);
  // Quiet start (Start with Windows / a reminder): the main window stays hidden and the floating
  // Jarvis is its face (services/desktop-presence.js, "Background"); closing the floating does not quit.
  if (quiet.launch) { try { services.presence?.setBackground(true); } catch (err) { console.warn('[Presence] background start failed:', err?.message || err); } }
  mainWindow.webContents.once('did-finish-load', () => setTimeout(afterFirstPaint, 1500));
  await loadMainWindow();

  if (SMOKE) {
    // Screenshots try again when the compositor drops the copy (UnknownVizError): services/smoke-capture.js.
    const { captureWindow } = require('./services/smoke-capture');
    if (process.env.AXE_SMOKE_VOICE === '1') {
      setTimeout(() => {
        console.log('[Smoke] warming the voice engine (voice-beta workWarm)');
        Promise.resolve().then(() => services.voiceBeta.workWarm()).then((r) => console.log('[Smoke] workWarm →', JSON.stringify(r)?.slice(0, 300))).catch((err) => console.error('[Smoke] workWarm failed:', err?.message || err));
      }, 4000);
    }
    if (process.env.AXE_SMOKE_TASK) {
      // PC work path: warm the engine, hand it one task, report its status at the end.
      setTimeout(async () => {
        try {
          const warm = await services.voiceBeta.workWarm();
          console.log('[Smoke] workWarm →', JSON.stringify(warm));
          const r = await services.voiceBeta.workTask({ desk: 'smoke', task: 'smoke-1', text: String(process.env.AXE_SMOKE_TASK), userName: String(process.env.AXE_SMOKE_USER || ''), intent: 'task' });
          console.log('[Smoke] workTask →', JSON.stringify(r)?.slice(0, 400));
        } catch (err) { console.error('[Smoke] workTask failed:', err?.message || err); }
      }, 6000);
      setTimeout(async () => {
        try { console.log('[Smoke] workStatus →', JSON.stringify(await services.voiceBeta.workStatus({ desk: 'smoke' }))?.slice(0, 1200)); } catch (err) { console.error('[Smoke] workStatus failed:', err?.message || err); }
      }, (Number(process.env.AXE_SMOKE_MS) || 25000) - 3000);
    }
    if (process.env.AXE_SMOKE_STEPS) {
      // Scripted UI walk: a JSON file of [{ at: ms, input: [...], js: "...", shot: "name" }] — send real input, run JS in the page and/or save a screenshot.
      let steps = [];
      try { steps = JSON.parse(fs.readFileSync(process.env.AXE_SMOKE_STEPS, 'utf8')); } catch (err) { console.warn('[Smoke] steps file unreadable:', err?.message); }
      for (const step of steps) {
        setTimeout(async () => {
          try {
            // Real input (a mouse press, a key) for what page script cannot do: [{ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }, { type: 'keyDown', keyCode: 'Escape' }].
            if (step.input) {
              mainWindow.webContents.focus();
              for (const event of [].concat(step.input)) mainWindow.webContents.sendInputEvent(event);
            }
            // Smoke runs only: the digest normally waits 15 quiet minutes; `memoryDigest: true` runs it now for the newest conversation.
            if (step.memoryDigest && services.memory) {
              const newest = (services.memory.listSessions({ limit: 1 })?.items || [])[0];
              if (newest) services.memory.jobs.enqueue('digest', { sessionKey: newest.id }, `smoke:${Date.now()}`, { runAfter: 0 });
              const ran = await services.memory.tick();
              const st = services.memory.status();
              console.log('[Smoke] memory digest →', JSON.stringify({ session: newest?.id || null, ran: ran?.ran || null, result: ran?.result || null, turns: st?.stats?.turns, memories: st?.stats?.memories, candidates: st?.stats?.candidates, digest: st?.digest }).slice(0, 900));
            }
            // Smoke runs only: the Memory page's Import and Export without the file dialog.
            if (step.memoryImport && services.memory) console.log('[Smoke] memory import →', JSON.stringify(services.memory.importFrom(String(step.memoryImport))).slice(0, 500));
            if (step.memoryExport && services.memory) console.log('[Smoke] memory export →', JSON.stringify(services.memory.exportTo(String(step.memoryExport))).slice(0, 300));
            // Smoke runs only: memory per process (working set, MB), to find what to trim.
            if (step.metrics) {
              const rows = app.getAppMetrics().map((m) => ({ type: m.type, name: m.name || m.serviceName || '', mb: Math.round((m.memory?.workingSetSize || 0) / 1024), priv: Math.round((m.memory?.privateBytes || 0) / 1024), cpu: Math.round((m.cpu?.percentCPUUsage || 0) * 10) / 10 }));
              const wins = BrowserWindow.getAllWindows().map((w) => ({ id: w.webContents.getOSProcessId(), title: w.getTitle(), url: w.webContents.getURL().slice(0, 60) }));
              console.log('[Smoke] main heap →', JSON.stringify(Object.fromEntries(Object.entries(process.memoryUsage()).map(([k, v]) => [k, Math.round(v / 1048576)]))), 'modules', Object.keys(require.cache).length);
              console.log('[Smoke] metrics →', JSON.stringify({ total: rows.reduce((a, r) => a + r.mb, 0), rows, pids: app.getAppMetrics().map((m) => m.pid), wins }));
            }
            // Smoke runs only: the diagnostics export without the save dialog.
            if (step.diagnosticsExport) {
              const dx = require('./services/diagnostics');
              const src = diagnosticSources();
              const text = dx.renderBundle(await dx.buildBundle(src), { format: 'json', home: src.home, knownSecrets: src.knownSecrets });
              fs.writeFileSync(String(step.diagnosticsExport), text, 'utf8');
              console.log('[Smoke] diagnostics export →', Buffer.byteLength(text), 'bytes');
            }
            if (step.js) console.log(`[Smoke] step ${step.shot || ''} js →`, JSON.stringify(await mainWindow.webContents.executeJavaScript(String(step.js), true))?.slice(0, 1500));
            if (step.shot) {
              mainWindow.webContents.setBackgroundThrottling(false);
              if (!mainWindow.isVisible()) mainWindow.show();
              await new Promise((r) => setTimeout(r, Number(step.settle) || 700));
              const { image: img } = await captureWindow(mainWindow.webContents, { log: (m) => console.warn(m) });
              const out = path.join(app.getPath('userData'), 'logs', `step-${String(step.shot).replace(/[^\w.-]/g, '')}.png`);
              fs.mkdirSync(path.dirname(out), { recursive: true });
              fs.writeFileSync(out, img.toPNG());
            }
          } catch (err) { console.warn('[Smoke] step failed:', step.shot || '', err?.message || err); }
        }, Number(step.at) || 0);
      }
    }
    setTimeout(async () => {
      const probe = (label, fn) => { try { const v = fn(); console.log(`[Smoke] ${label}:`, JSON.stringify(v)?.slice(0, 400)); } catch (err) { console.log(`[Smoke] ${label}: ERR ${err?.message || err}`); } };
      for (const [label, fn] of Object.entries(statusProbes())) probe(label, fn);
      const vb = (() => { try { return services.voiceBeta.getStatus(); } catch { return null; } })();
      console.log('[Smoke] renderer url:', mainWindow?.webContents.getURL(), '| voice-beta:', JSON.stringify(vb)?.slice(0, 300));
      try {
        mainWindow.webContents.setBackgroundThrottling(false);
        if (!mainWindow.isVisible()) mainWindow.show();
        mainWindow.focus();
        await new Promise((r) => setTimeout(r, 800));
        const { image: img, attempts } = await captureWindow(mainWindow.webContents, { log: (m) => console.warn(m) });
        const out = path.join(LOG_DIR, 'smoke.png');
        fs.writeFileSync(out, img.toPNG());
        console.log('[Smoke] screenshot', out, img.getSize(), attempts > 1 ? `(try ${attempts})` : '');
      } catch (err) { console.warn('[Smoke] screenshot failed:', err?.message || err); }
      app.quit();
    }, Number(process.env.AXE_SMOKE_MS) || 25000);
  }

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) revealMain(); });
}).catch((err) => {
  // A start that failed must not leave a windowless process holding the single-instance lock.
  console.error('[Main] start failed:', err);
  try { dialog.showErrorBox(named(APP_NAME), String(err?.message || err)); } catch { /* ignore */ }
  logWriter?.flushSync({ final: true });
  app.exit(1);
});

/**
 * Windows is shutting down or the user signs out: there is no time for the async shutdown steps,
 * so what can be written synchronously is written, and the exit is marked clean (it is not a crash).
 */
function flushOnSessionEnd() {
  quitting = true;
  console.log('[Shutdown] Windows session ending');
  const steps = [
    () => problems.flush(),
    () => services.localData?.stop(),
    () => services.chatStore?.flushSync?.(),
    () => services.toolStats?.flush?.(),
    () => crashRecords?.cleanExit(),
  ];
  for (const step of steps) { try { step(); } catch (err) { console.warn('[Shutdown] session end:', err?.message || err); } }
  // The system is ending the app now: the queued log lines cannot wait for a timer.
  try { logWriter?.flushSync({ final: true }); } catch { /* disk */ }
}

app.on('before-quit', (event) => {
  try { problems.flush(); } catch { /* disk */ }
  try { services.localData?.stop(); } catch { /* ignore */ }
  try { services.phone?.stop(); } catch { /* ignore */ }
  try { void services.keyReveal?.clearNow(); } catch { /* ignore */ }
  // A second quit (tray Quit again, a signal) while the services are still closing waits for them:
  // quitting now would skip the key / chat flush and the clean-exit mark (next start counts a crash).
  if (quitting && !shutdownDone) { event.preventDefault(); return; }
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  console.log('[Shutdown] Started');
  destroyAuxWindows();
  shutdownServices().finally(() => { try { crashRecords?.cleanExit(); } catch { /* ignore */ } shutdownDone = true; return logWriter?.flush(); }).finally(() => app.quit());
});
app.on('will-quit', () => logWriter?.flushSync());

app.on('window-all-closed', () => {
  if (!services.presence?.background) app.quit();
});
