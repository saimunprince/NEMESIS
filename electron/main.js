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
 * See docs/DECISIONS.md (0004).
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
// Linux and macOS cannot read .ico, so they get the same picture as a PNG.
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
// and its window is made see-through. Decided in platform/cockpit-window.js from this profile's choice; nothing on Windows or macOS,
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
const wake = { child: null, restarts: 0, timer: null, enabled: false, name: '', startedAt: 0, lastError: '', gaveUp: null, localOnlyPaused: false, paused: null };
// T-016: a listener that keeps failing quickly is not restarted for ever. After this many quick
// failures in a row it stops, says why (self-check, a notification), and waits for the switch.
const WAKE_MAX_TRIES = 6;
const WAKE_HEALTHY_MS = 5 * 60 * 1000;
/** A short fixed word for why the listener failed (never the raw text). */
function wakeReason(text) {
  const t = String(text || '');
  if (/input device|portaudio|-999[0-9]|microphone|no default input|errno -9/i.test(t)) return 'microphone';
  if (/model|onnx|sherpa|tokens\.txt|keywords/i.test(t)) return 'model';
  if (/modulenotfound|no module named|importerror|dll load failed/i.test(t)) return 'runtime';
  return 'unknown';
}
/**
 * The page's wake word line (Settings > Voice) follows a start or a stop it did not ask for: the
 * offline speech pack was installed or removed, Local-only mode was switched. Without this the line
 * stayed on "not listening yet" until Settings was opened again.
 */
function announceWake() {
  try {
    const s = wakeStatus();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wake-word:state', { enabled: Boolean(s.enabled), running: Boolean(s.running), paused: s.paused || null });
  } catch { /* no window: Settings reads the state when it opens */ }
}
/** For the self-check: on, listening, restarting, or stopped after repeated failures (and why). */
function wakeStatus() {
  const enabled = Boolean(wakeSettings().enabled);
  return { enabled, running: Boolean(wake.child), restarting: Boolean(wake.timer), gaveUp: wake.gaveUp, localOnlyPaused: Boolean(wake.localOnlyPaused), paused: wake.paused || null };
}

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
// and the overlay puts the window buttons on the right; macOS uses hiddenInset with the traffic
// lights on the left.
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
  const ses = session.defaultSession;
  // E-03: scripts only from the app itself (no remote script, no eval). 'unsafe-inline' has to
  // stay while Visual Hub pages are model-written HTML in a sandboxed srcdoc iframe, which inherits
  // this policy, and they carry their own inline <script>; with JARVIS_HUB_ORIGIN=1 they come from
  // a scheme of their own and it goes (services/hub-origin.js tighten). 'wasm-unsafe-eval' is for
  // MediaPipe and onnxruntime (Face Lock, gestures).
  // SEC-03 (29 Dec): connect-src names its schemes instead of '*'. Every http(s) and ws(s) host stays
  // open, because the user can point the app at any provider or a LAN Ollama; the map's own scheme is
  // named; data: and blob: are not, nothing in the page fetches them. style-src and font-src lost
  // 'https:': every stylesheet and font ships with the app (tests/node/app-csp.test.js looks).
  // SEC-03: frames are named, not whole schemes. The page makes two kinds of frame: the Visual Hub's
  // srcdoc one (no address, so nothing to allow) and the info panel's video player, whose address
  // is always one of the two below (features/windows/markdown.tsx, videoEmbed). A new embed needs
  // its origin added here; tests/node/app-csp.test.js checks the two against the page.
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
    "worker-src 'self' blob:",
    "connect-src 'self' https: http: ws: wss: jarvis-tiles:",
    'media-src * data: blob:',
    'img-src * data: blob: jarvis-tiles:',
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  const hubOrigin = require('./services/hub-origin');
  const pageCsp = hubOrigin.hubOriginOn() ? hubOrigin.tighten(csp) : csp;
  ses.webRequest.onHeadersReceived((details, callback) => {
    try {
      const headers = { ...(details.responseHeaders || {}) };
      if (isLocalAppUrl(details.url)) headers['Content-Security-Policy'] = [pageCsp];
      callback({ responseHeaders: headers });
    } catch (err) {
      console.error('[Main] onHeadersReceived failed:', err?.message || err);
      callback({});
    }
  });
  // E-10: a key-proxy placeholder on a provider request is swapped for the real key here, on the
  // way out, only for the provider's own host and only for the app's page.
  const keyProxy = require('./services/key-proxy');
  const realKeys = () => ({ gemini: keys.gemini(), geminiBackup: keys.geminiBackup(), openrouter: keys.openrouter() });
  const appOrigin = () => { try { return serverUrl ? new URL(serverUrl).origin : ''; } catch { return ''; } };
  // Headers only, never the URL: a redirect would show the real key to the page (Response.url).
  const refusedKeyProxy = (details) => {
    console.warn('[Main][keys] placeholder key left unswapped (not the app page):', String(details.url).split('?')[0].slice(0, 120));
    securityLog?.record('key_proxy_refused', { url: String(details.url || '').split('?')[0] });
  };
  // No site exists behind the placeholder domain: requests to it are dropped before DNS.
  ses.webRequest.onBeforeRequest((details, callback) => {
    let host = '';
    try { host = new URL(details.url).hostname; } catch { /* ignore */ }
    if (host === 'jarvis.local' || host.endsWith('.jarvis.local')) {
      // The page's own forms go to the bridge on this PC; anything else to the placeholder is dropped.
      const api = /^https:\/\/jarvis\.local\/api\/([a-z-]+)$/.exec(details.url.split('?')[0]);
      if (api && serverUrl && ['submit-feedback', 'interview', 'get-payment-config'].includes(api[1])) return callback({ redirectURL: `${serverUrl}/__api/${api[1]}` });
      return callback({ cancel: true });
    }
    if ((SMOKE || IS_DEV) && (details.resourceType === 'mainFrame' || details.url.startsWith(serverUrl || 'http://127.0.0.1'))) console.log('[Main][net]', details.method, details.resourceType, details.url.slice(0, 120));
    // Local-only mode (L01): the page and net.fetch reach only this PC and the local network.
    const localOnly = require('./services/local-only');
    if (localOnly.refuses(details.url)) { localOnly.noteRefused(details.resourceType || 'request', host); return callback({ cancel: true }); }
    callback({});
  });
  if (SMOKE || IS_DEV) {
    ses.webRequest.onErrorOccurred((details) => console.warn('[Main][net] error', details.error, details.url.slice(0, 120)));
  }
  // One listener per session: the bridge token for the
  // page's own forms. The forms reach the bridge through the jarvis.local redirect, which makes the
  // browser drop Referer and send "Origin: null"; the token (added here, by main, only to requests
  // made inside the app) is how the bridge knows the call is ours (E-16).
  // E-10: the same listener swaps the placeholder provider keys in x-goog-api-key and
  // Authorization: Bearer for requests whose Origin is the app page (a sandboxed Visual Hub page
  // sends "Origin: null" and keeps the placeholder, which the provider rejects).
  // The voice engine's token stays in main too: the page gets a placeholder from voice-beta:start
  // and the real token is put in here, only on the engine's own port and only for the app page
  // (engine-auth.js). The 127.0.0.1 filters cover every port, HTTP and the WebSocket handshake.
  const engineAuth = require('./services/engine-auth');
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://generativelanguage.googleapis.com/*', 'https://openrouter.ai/*', 'http://127.0.0.1/__api/*', ...engineAuth.ENGINE_URL_FILTERS] }, (details, callback) => {
    let requestHeaders = { ...details.requestHeaders };
    try {
      const engine = services.voiceBeta?.engineAuth?.() || {};
      if (engine.port) requestHeaders = engineAuth.injectEngineToken(details.url, requestHeaders, { ...engine, appOrigin: appOrigin() }).headers;
    } catch (err) { console.error('[Main] engine token (headers) failed:', err?.message || err); }
    if (serverUrl && details.url.startsWith(`${serverUrl}/__api/`)) {
      requestHeaders['X-Jarvis-Bridge'] = BRIDGE_TOKEN;
    }
    try {
      if (keyProxy.providerFor(details.url)) {
        const origin = keyProxy.originHeader(requestHeaders);
        const trusted = Boolean(origin) && origin === appOrigin();
        const out = keyProxy.rewriteHeaders(details.url, requestHeaders, { trusted, realKeys: realKeys() });
        requestHeaders = out.headers;
        if (!trusted && keyProxy.carriesPlaceholder(details.url, requestHeaders)) refusedKeyProxy(details);
      }
    } catch (err) { console.error('[Main] key proxy (headers) failed:', err?.message || err); }
    callback({ requestHeaders });
  });
  const own = (wc) => { try { return isLocalAppUrl(wc?.getURL?.() || ''); } catch { return false; } };
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    const allowed = own(wc) && ['media', 'camera', 'microphone', 'clipboard-sanitized-write', 'notifications', 'clipboard-read'].includes(permission);
    callback(allowed);
  });
  ses.setPermissionCheckHandler((wc, permission) => own(wc) && ['media', 'camera', 'microphone', 'clipboard-sanitized-write', 'notifications', 'clipboard-read'].includes(permission));
  // System sound for meeting notes only: own page, within 20 s of the user's Start click, once per click (meeting-notes.js displayMedia).
  ses.setDisplayMediaRequestHandler((req, callback) => {
    const m = services.meetingNotes;
    if (!m) { console.log('[Permissions] getDisplayMedia blocked.'); callback({}); return; }
    // QA-SEC-10: JARVIS_MEETING_REQUIRE_GESTURE=1 also asks for the user's gesture on the request (default off until hand-tested).
    m.displayMedia(req, callback, { isOwnUrl: isLocalAppUrl, desktopCapturer: require('electron').desktopCapturer, requireGesture: process.env.JARVIS_MEETING_REQUIRE_GESTURE === '1' });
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

// ─── wake word (wake-runtime venv → wake_word_bg.py) ─────────────────────────

const WAKE_FILE = () => settingsFile('wake_word_settings.json');
function wakeSettings() { return { enabled: false, name: '', ...readJson(WAKE_FILE(), {}) }; }
// Offline wake word: the sherpa-onnx keyword spotter in the offline speech models folder. Since the
// licence clean-up (23 Dec 2026) the installer carries neither sherpa-onnx nor the models: they are the
// offline speech pack (services/addons/offline-speech.js) in the data folder. A development tree keeps
// its repo voice-runtime/models/offline.
const WAKE_KWS_DIR = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
function wakeModelsDir() {
  if (process.env.JARVIS_OFFLINE_MODELS) return process.env.JARVIS_OFFLINE_MODELS;
  const pack = services.addons?.offlinePaths?.() || {};
  return pack.models || path.join(RES_ROOT, 'voice-runtime', 'models', 'offline');
}
/** The wake runtime's site-packages (Windows: venv/Lib/site-packages; elsewhere venv/lib/pythonX.Y/site-packages). */
function wakeSitePackages() {
  const venv = path.join(RES_ROOT, 'wake-runtime', 'venv');
  if (process.platform === 'win32') return path.join(venv, 'Lib', 'site-packages');
  try {
    const ver = fs.readdirSync(path.join(venv, 'lib')).find((d) => d.startsWith('python'));
    if (ver) return path.join(venv, 'lib', ver, 'site-packages');
  } catch { /* no wake runtime */ }
  return '';
}
/**
 * Which Python runs wake_word_bg.py, plus the extra arguments it needs: the voice runtime's Python
 * with the offline speech pack's packages (sherpa-onnx) and the wake runtime's site-packages (PyAudio,
 * the mic) on --extra-site, and the keyword-spotting model on --models-dir, always `--mode offline`.
 *
 * The online path (SpeechRecognition's Google recognizer with the library's built-in key, which is
 * meant for personal testing, and its GPL FLAC programs) has been removed from the script (licence
 * clean-up LIC-12, owner decision W-1, 24 Dec 2026): without the offline speech pack the listener
 * is not started and says why.
 */
function wakePython() {
  // Same relocation as the other engines: the venv is re-pointed at the bundled interpreter on this PC.
  const models = wakeModelsDir();
  if (!fs.existsSync(path.join(models, WAKE_KWS_DIR))) return { python: null, packMissing: true };
  const voice = venvLaunch(path.join(RES_ROOT, 'voice-runtime'), 'Voice Runtime');
  if (!voice.python) {
    if (voice.problem) console.warn('[WakeWord] voice runtime unavailable for the wake word:', voice.problem);
    return null;
  }
  const sites = [services.addons?.offlinePaths?.().site, wakeSitePackages()].filter((s) => s && fs.existsSync(s));
  return { ...voice, wakeArgs: ['--models-dir', models, ...(sites.length ? ['--extra-site', sites.join(path.delimiter)] : []), '--mode', 'offline'] };
}
function stopWakeWord({ sync = false } = {}) {
  // BL-03: the whole tree (the venv launcher and the real interpreter), through the platform layer.
  require('./services/wake-stop').stopWakeChild(wake, { killTree: require('./platform/process-tree').killProcessTree, sync });
}
function startWakeWord() {
  stopWakeWord();
  const s = wakeSettings();
  wake.paused = null;
  if (!s.enabled) return;
  const py = wakePython();
  const script = path.join(RES_ROOT, 'wake_word_bg.py');
  if (py && py.packMissing) {
    // Licence clean-up: the wake word runs only offline, from the offline speech pack (Settings > Voice).
    wake.lastError = 'Wake word paused: it needs the offline speech pack, which is not installed. Settings > Voice > Offline speech pack.';
    console.log('[WakeWord] not started: offline speech pack not installed');
    wake.paused = 'no_pack';
    return;
  }
  if (!py || !fs.existsSync(script)) { console.warn('[WakeWord] runtime missing — run "pnpm engines:setup wake"'); wake.paused = 'runtime'; return; }
  // QA-INV-01: with Local-only mode on the listener runs offline only (services/wake-local-only.js);
  // without the offline model it is not started, so no microphone audio goes to the online recognizer.
  const lo = require('./services/wake-local-only').wakeArgsForLocalOnly(py.wakeArgs, require('./services/local-only').enabled());
  if (!lo.ok) {
    wake.localOnlyPaused = true;
    wake.paused = 'local_only';
    wake.lastError = lo.message;
    console.log(`[WakeWord] not started: ${lo.code}`);
    return;
  }
  wake.localOnlyPaused = false;
  const name = String(s.name || '').replace(/[^\p{L}\p{M} ]/gu, '').trim();
  // --parent-pid: the listener holds the microphone, so it ends itself if this process dies without stopping it.
  const args = [script, ...(name ? ['--name', name] : []), ...lo.args, '--parent-pid', String(process.pid)];
  console.log('[WakeWord] starting', py.python, args.join(' '));
  const child = spawn(py.python, args, { windowsHide: true, env: { ...pythonSpawnEnv(process.env, py), PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' } });
  wake.child = child;
  wake.startedAt = Date.now();
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { console.log('[WakeWord]', line); continue; }
      if (msg.type === 'WAKE_WORD') { console.log('[WakeWord] detected'); try { mainWindow?.webContents.send('wake-word-detected', msg); } catch { /* ignore */ } if (!services.cockpitUi?.status().showing) revealMain(); }
      else {
        console.log('[WakeWord]', msg.type, msg.msg || '');
        if (/error/i.test(String(msg.type))) wake.lastError = String(msg.msg || msg.type).slice(0, 300);
      }
    }
  });
  child.stderr.on('data', (d) => {
    const text = d.toString().trim().slice(0, 500);
    console.log('[WakeWord][stderr]', text);
    if (text) wake.lastError = text.slice(-300);
  });
  // A listener that cannot start at all is treated like one that stopped.
  // spawn itself failed (ENOENT / EACCES): no 'exit' retry follows, so it is a give-up the self-check can show.
  child.on('error', (err) => {
    console.warn('[WakeWord] could not start:', err?.message || err);
    if (wake.child !== child) return;
    wake.child = null;
    if (quitting || !wakeSettings().enabled) return;
    wake.lastError = String(err?.message || err).slice(0, 300);
    wake.gaveUp = { at: Date.now(), reason: 'runtime', tries: wake.restarts };
    try {
      services.notifyCenter?.notify?.({
        key: 'wake-word-gave-up',
        title: noticeText('wake.stopped.title'),
        body: noticeText('wake.stopped.noStart'),
        priority: 'normal',
      });
    } catch { /* the log line above is enough */ }
  });
  child.on('exit', (code) => {
    if (wake.child !== child) return;
    wake.child = null;
    if (!wakeSettings().enabled || quitting) return;
    // A listener that ran a good while was healthy: its failure starts the count again.
    if (Date.now() - wake.startedAt > WAKE_HEALTHY_MS) wake.restarts = 0;
    if (wake.restarts >= WAKE_MAX_TRIES) {
      const reason = wakeReason(wake.lastError);
      wake.gaveUp = { at: Date.now(), reason, tries: wake.restarts };
      console.warn(`[WakeWord] gave up after ${wake.restarts} quick failures in a row (${reason}); switch it off and on to try again`);
      try {
        services.notifyCenter?.notify?.({
          key: 'wake-word-gave-up',
          // The words are in notice-strings.js ('wake.stopped.*', English and Bangla); the name goes in through named().
          title: noticeText('wake.stopped.title'),
          body: named(noticeText(reason === 'microphone' ? 'wake.stopped.microphone' : 'wake.stopped.other')),
          priority: 'normal',
        });
      } catch { /* the log line above is enough */ }
      return;
    }
    const delay = Math.min(60000, 2000 * 2 ** Math.min(wake.restarts++, 5));
    console.warn(`[WakeWord] exited (${code}); restart in ${delay}ms`);
    wake.timer = setTimeout(startWakeWord, delay);
  });
}

// ─── Clipboard quick actions (W10) ───────────────────────────────────────────

function registerClipboardActions() {
  const clipActions = require('./services/clipboard-actions');
  const windowVisible = () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized());
  // Electron 45's clipboard.readText() is async; the watcher polls synchronously, so it reads the
  // value fetched on the previous poll (its two-poll debounce absorbs the one-poll delay).
  const watcher = clipActions.createWatcher({
    readText: require('./services/clipboard-compat').lastText(clipboard),
    isActive: () => windowVisible() && !services.faceLock?.isLocked?.(),
    onText: (text) => { try { if (windowVisible()) mainWindow.webContents.send('clipboard-actions:offer', { text }); } catch { /* window gone */ } },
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
      const ask = require('./services/own-question').createOwnQuestion({
        dialog,
        getWindow: () => (from && !from.isDestroyed() ? from : mainWindow),
        syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null),
        record: (fields) => securityLog?.record('risky_action', fields),
      });
      const one = (q) => { if (writtenLinkOpen) return Promise.resolve(false); writtenLinkOpen = true; return ask(q).finally(() => { writtenLinkOpen = false; }); };
      const opened = await openWrittenLink({ shell, ask: one, language: readLanguage() }, checked.href, arg.text.slice(0, 2000), { mailto: true });
      if (!opened.ok && opened.code === 'declined') { try { securityLog?.record('risky_action', { what: 'written_link_not_opened' }); } catch { /* the log is best effort */ } }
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
    const { imageUrls, fetchPanelImages } = require('./services/panel-media');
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
    if (enabled && !safeMode) startWakeWord(); else if (!enabled) stopWakeWord();
    // Saved, but the listener could not start (no offline speech pack, Local-only without the offline model,
    // runtime missing): the page says so beside the switch instead of a bare "Saved".
    return { success: true, enabled, paused: enabled ? wake.paused || null : null };
  });
  // QA-INV-01: Local-only switched on or off: a running (or Local-only-paused) listener starts again in
  // the mode it may now use, so an online listener never keeps sending audio after the switch goes on.
  require('./services/local-only').onChange(() => {
    if (quitting || safeMode || !wakeSettings().enabled || wake.gaveUp) return;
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
    if (before.enabled && !safeMode && !wake.gaveUp && (before.name !== name || !wake.child)) startWakeWord();
    return OK;
  }));

  // provider keys (BYOK always allowed in this build)
  // E-10: the page never reads a saved key back through these channels; saving one of the
  // key-proxy placeholders (services/key-proxy.js) keeps the stored key.
  const keyProxy = require('./services/key-proxy');
  const keyArg = (k) => checks.keyText(k);
  // A real save or removal is a credential: People's rules are asked (identity/ipc-gate.js); an echoed placeholder is not.
  const saveUnlessPlaceholder = (file, field, k) => (keyProxy.isPlaceholder(keyArg(k)) ? OK : require('./services/identity/ipc-gate').guardCall({ getService: () => services.identity, action: 'credentials', name: field === 'geminiKey' ? 'save-gemini-token' : 'save-openrouter-token' }, () => saveKey(file, field, keyArg(k)), 'success'));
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
  handle('cloud-account:status', () => require('./services/signin-gate').statusForPage(services.account.status(), { smoke: SMOKE, env: process.env }));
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
      if (result.code !== 'wrong_target' && result.code !== 'bad_request') securityLog?.record('device_refused', { code: result.code, kind: result.kind || '' });
      return result;
    }
    const about = { deviceId: result.deviceId, kind: result.kind };
    // S05 rule table (services/safety): written down beside today's answer; in 'enforce' a request it refuses more strictly is refused.
    const ruled = require('./services/safety').checkDeviceRequest({ kind: result.kind, body: result.body, today: result.kind === 'computer' ? 'deny' : 'allow', device: { verified: true, permissions: result.permissions } });
    if (!ruled.ok) { securityLog?.record('device_refused', { code: ruled.code, kind: result.kind || '' }); return { ok: false, code: ruled.code, ...about }; }
    // approve: answered here, once, only for a question the engine is still waiting on (its own
    // time limit applies, approval-requests.js), never while locked. computer: reserved in v1.
    if (result.kind === 'approve') {
      if (services.faceLock?.isLocked?.()) return { ok: false, code: 'locked', ...about };
      const id = typeof result.body.approvalId === 'string' && /^[0-9a-f]{32}$/.test(result.body.approvalId) ? result.body.approvalId : '';
      if (!id || typeof result.body.approved !== 'boolean') return { ok: false, code: 'bad_request', ...about };
      const answer = services.voiceBeta?.answerApproval ? await services.voiceBeta.answerApproval({ id, approved: result.body.approved }).catch(() => ({ ok: false, code: 'engine_unreachable' })) : { ok: false, code: 'not_ready' };
      securityLog?.record('device_approve', { ok: Boolean(answer?.ok), approved: result.body.approved });
      return { ok: true, ...about, approvalId: id, answer: { ok: Boolean(answer?.ok), code: answer?.code || '' } };
    }
    if (result.kind === 'computer') return { ok: false, code: 'not_supported', ...about };
    // A to-do or note changed on the phone: only the one change the request names, checked for shape.
    if (result.kind === 'todo' || result.kind === 'note') {
      const change = require('./services/devices').parseDataChange(result.kind, result.body);
      if (!change) return { ok: false, code: 'bad_request', ...about };
      return { ok: true, ...about, permissions: result.permissions, change };
    }
    return result;
  });
  // What this PC tells a phone is signed with this PC's own key (services/devices/pc-key.js).
  handle('devices:sign', (args) => services.devices?.sign(args) ?? notReady);
  handle('notify:recent', () => ({ ok: true, items: services.notifyCenter?.recent?.() || [] }));
  // Self-check (services/doctor.js): fixed check ids, plain facts only; nothing is repaired or changed.
  doctor = require('./services/doctor').createDoctor({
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
    lastCrash: () => crashRecords?.last() || null,
    wakeStatus,
    toolStats: () => services.toolStats?.summary({ days: 7, limit: 200 }) || null,
    // The rest of the app, A to Z. Each source only reads: no setting is saved, no runtime is
    // repaired, no model is called, nothing goes to a cloud service and no key value is read.
    engineHealth: () => services.voiceBeta?.health?.() ?? null,
    runtimes: () => {
      const has = (...p) => { try { return fs.existsSync(path.join(RES_ROOT, ...p)); } catch { return false; } };
      return { voice: has('voice-runtime', 'venv'), python: has('python-runtime', 'python'), computer: has('computer-runtime', 'venv'), wake: has('wake-runtime', 'venv') };
    },
    speechModels: () => require('./services/doctor').missingSpeechParts(wakeModelsDir()),
    voiceConfig: () => services.voiceBeta?.getConfig?.() || null,
    localOnly: () => require('./services/local-only').status(),
    probeOllama: (url) => require('./services/doctor').probeOllama(url, { fetchImpl: fetch, isLocalUrl: require('./services/local-only').isLocalUrl }),
    // Plain settings files only (the same list the diagnostics export reads). Never the key file.
    settingsFiles: () => ['app-config.json', 'wake_word_settings.json', 'push-to-talk.json', 'desktop-presence.json']
      .map((name) => ({ state: require('./services/doctor').readJsonState(settingsFile(name)).state })),
    secretStore: () => keyStore.status(),
    people: () => services.identity?.status?.() || null,
    routines: () => ({ running: Boolean(services.routines), file: require('./services/doctor').readJsonState(settingsFile('routines.json')) }),
    reminders: () => {
      const { remindersFile, parseReminders } = require('./services/voice-reminders');
      const file = require('./services/doctor').readJsonState(remindersFile());
      return file.state === 'ok' ? { state: 'ok', count: parseReminders(JSON.stringify(file.data)).length } : { state: file.state };
    },
    connectors: () => ({ running: Boolean(services.connectors), file: require('./services/doctor').readJsonState(settingsFile('connectors.json')) }),
    emergencyStop: () => services.emergencyStop?.status?.() || null,
    account: () => services.account?.status?.() || null,
    faceLock: () => services.faceLock?.status?.() || null,
    releaseKeys: () => [...require('./services/update-signature').RELEASE_KEYS],
    startup: () => services.launchAtLogin?.getState?.() || null,
    notifications: () => ({ supported: Boolean(require('electron').Notification?.isSupported?.()) }),
    logsSize: () => require('./services/doctor').folderSize(LOG_DIR),
    problems: (since) => problems.summary({ since }),
    licenses: async () => {
      try { return { files: (await fs.promises.readdir(path.join(RES_ROOT, 'licenses'), { withFileTypes: true })).filter((e) => e.isFile()).length }; } catch { return null; }
    },
  });
  handle('doctor:run', () => doctor.run());
  handle('safe-mode:status', () => ({ ok: true, on: safeMode, crashes: crashRecords?.recent() || 0 }));
  // "Start normally": earlier crashes stop counting toward a loop, and the app starts again.
  handle('safe-mode:leave', () => {
    if (!safeMode) return { ok: false, code: 'not_in_safe_mode' };
    try { crashRecords?.resetLoop(); } catch { /* ignore */ }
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
  const systemMetrics = require('./services/system-metrics').createSystemMetrics({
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
  handle('security:recent', (n) => ({ ok: true, entries: securityLog?.recent(Math.max(1, Math.min(Number(n) || 50, 500))) || [] }));
  handle('phone-link:info', async (arg) => {
    const state = services.account.status();
    if (!state.signedIn) return { signedIn: false, urls: [], qr: '' };
    // Starting the phone link is control from another device: People's rules are asked (identity/ipc-gate.js).
    const may = require('./services/identity/ipc-gate').mayRun({ getService: () => services.identity, action: 'remote_control', name: 'phone-link:info' });
    if (!may.ok) return require('./services/identity/ipc-gate').refusal(may.reason);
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
    if (result?.ok && !result.needsConfirmation) setTimeout(() => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); } catch { /* window gone */ } }, 900);
    return result;
  };
  handle('cloud-account:sign-in', async (args) => {
    const result = await services.account.signIn(args || {});
    securityLog?.record('sign_in', { ok: Boolean(result?.ok) });
    if (result?.ok && services.localData) {
      const sent = await services.account.uploadLocal({ notes: services.localData.rows('notes'), tasks: services.localData.rows('tasks') });
      if (sent?.sent) console.log('[Account] carried local notes and to-dos into the account:', JSON.stringify(sent.sent));
    }
    return afterAccountChange(result);
  });
  handle('cloud-account:sign-up', async (args) => afterAccountChange(await services.account.signUp(args || {})));
  handle('cloud-account:sign-out', async () => { await services.billing.releaseDevice().catch(() => {}); try { services.phone?.stop(); } catch { /* closed */ } try { services.phoneTasks?.clear(); } catch { /* ignore */ } try { services.devices?.signedOut(); } catch { /* */ } try { void services.voiceBeta?.interruptWork?.(); } catch { /* */ } try { void services.keyReveal?.clearNow(); } catch { /* */ } try { services.chromeControl?.onLocked(); } catch { /* */ } securityLog?.record('sign_out', {}); const signedOutNow = await services.account.signOut(); try { services.answerCards?.closeAll(); } catch { /* */ } try { services.ask?.areaSelect?.handleLock(); services.ask?.bubble?.handleLock(); } catch { /* */ } return afterAccountChange(signedOutNow); });
  handle('cloud-account:google', async () => {
    const { loginResultPage } = require('./services/login-result-page');
    const result = await services.account.signInWithGoogle({ openBrowser: (url) => openOutsideUrlOrThrow(shell, url, { http: true }), resultPage: (o) => loginResultPage(o) });
    if (result?.ok) {
      try { if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } } catch { /* gone */ }
      if (services.localData) await services.account.uploadLocal({ notes: services.localData.rows('notes'), tasks: services.localData.rows('tasks') });
    }
    return afterAccountChange(result);
  });
  // D6: the Cancel button while the browser is open. Closes the callback server; the call above answers `cancelled`.
  handle('cloud-account:google-cancel', () => services.account.cancelGoogleSignIn());

  // Owner rule, approval before data upload: local notes and to-dos go up only after the user's Yes (a real click), once per account.
  require('./main/ipc/upload-consent-handlers').registerUploadConsent({ ipcMain, getAccount: () => services.account, getLocalData: () => services.localData, gesture: approvalGesture, syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null), isLocked: () => Boolean(services.faceLock?.isLocked?.()), log: console });

  // "Share usage statistics" (services/usage-sharing.js): off unless the user turns it on.
  registerUsageSharingHandlers({ handle, sharing: { status: () => services.usageSharing?.status() || { ok: true, on: false, chosen: false }, set: (on) => { if (!services.usageSharing) throw new Error('not ready'); return services.usageSharing.set(on); } }, isLocked: () => Boolean(services.faceLock?.isLocked?.()) });
  // REL-PRIVACY: the bundled privacy policy / terms / EULA, and "Delete all my data" (main/ipc/privacy-handlers.js).
  require('./main/ipc/privacy-handlers').registerPrivacyHandlers({
    handle,
    legalDir: app.isPackaged ? path.join(process.resourcesPath, 'legal') : path.join(REPO_ROOT, 'site', 'legal'),
    openPath: (p) => shell.openPath(p),
    dirs: () => {
      const real = USER_DATA_NAME === 'jarvis';
      if (!real) return { userDataDir: USER_DATA, appDataDir: '', documentsDir: '', homeDir: '' };
      const home = app.getPath('home');
      const token = require('./platform/wipe-extras').screenHandsTokenFile({ homeDir: home });
      return { userDataDir: USER_DATA, appDataDir: app.getPath('appData'), documentsDir: app.getPath('documents'), homeDir: home, extraFiles: token ? [token] : [], dataDirOverride: process.env.JARVIS_DATA_DIR || '', tmpDir: require('os').tmpdir() };
    },
    isLocked: () => Boolean(services.faceLock?.isLocked?.()),
    peopleGate: () => require('./services/identity/ipc-gate').mayRun({ getService: () => services.identity, action: 'manage_people', name: 'data:erase-all' }),
    confirmNative: async () => {
      if (SMOKE) return false;
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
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
  handle('payment-claim-submit', (arg) => require('./services/identity/ipc-gate').guardCall({ getService: () => services.identity, action: 'payments', name: 'payment-claim-submit' }, () => services.billing.submitClaim(arg || {}), 'success'));
  handle('app-config:get', () => services.appConfig.forPage());
  // The page's code reads a few of these values while it loads, before any invoke can answer.
  ipcMain.on('app-config:sync', (event) => {
    // os and windowControls: which system's words the page uses and which side the window buttons take (i18n/system.ts).
    try { const language = readLanguage(); event.returnValue = { ...services.appConfig.forPage(), language, languageRule: LANGUAGE_RULES[language], assistantName: assistantName().get(), os: require('./platform').current().os, windowControls: WINDOW_CHROME.controls }; } catch { event.returnValue = {}; }
  });
  handle('language:get', () => ({ mode: readLanguage() }));
  // Plan R9: the assistant's name (services/assistant-name.js). A new name reloads the page, like a new language.
  // Plan A4: the user's own "never run" phrases (services/user-blocked.js); the engine gets them with the next session.
  handle('user-blocked:get', () => ({ ok: true, phrases: userBlocked().get() }));
  handle('user-blocked:set', (arg) => {
    if (services.windowMayAct && !services.windowMayAct()) return { ok: false, code: 'locked' };
    const res = userBlocked().set(Array.isArray(arg) ? arg.slice(0, 200) : typeof arg === 'string' ? arg.slice(0, 20000) : []);
    if (res.ok) require('./services/command-policy').setUserBlocked(res.phrases);
    return res;
  });
  // Plan R5: repeating reminders the app carries on with after the harness's 7 days (reminder-watch.js).
  handle('reminders:kept', () => ({ ok: true, items: services.reminderWatch?.kept?.() || [] }));
  handle('reminders:forget', (arg) => {
    const id = typeof arg === 'string' ? arg : arg && typeof arg === 'object' ? arg.id : '';
    if (typeof id !== 'string' || !id || id.length > 64) return { ok: false, code: 'bad_request' };
    return services.reminderWatch?.forget?.(id) ? { ok: true } : { ok: false, code: 'not_found' };
  });
  handle('assistant-name:get', () => ({ ok: true, name: assistantName().get(), default: require('./services/assistant-name').DEFAULT_NAME }));
  handle('assistant-name:set', (arg) => {
    const res = assistantName().set(typeof arg === 'object' ? arg?.name : arg);
    if (res.ok && res.changed) {
      setTimeout(() => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); } catch { /* gone */ } }, 500);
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
    setTimeout(() => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); } catch { /* gone */ } }, 500);
    return { success: true, mode, changed: true };
  });

  // Clipboard quick actions (W10), opt-in: see services/clipboard-actions.js for the rules
  // (polls only while the main window is visible, never stores clipboard text, sends it to
  // the user's own model only when they click an action).
  registerClipboardActions();
}

// ─── services ─────────────────────────────────────────────────────────────────

function buildServices() {
  const userDataDir = USER_DATA;
  const log = (level, msg) => (console[level] || console.log)(msg);
  const owner = () => localAccount().email || 'local';
  const isLocked = () => Boolean(services.faceLock?.isLocked?.());
  services.quickActions = require('./services/quick-actions').createQuickActions({
    os: () => require('./platform').current().os,
    loadRobot: () => require('./services/wayland-robot').loadRobot(),
    // Only the addresses written in quick-actions.js itself (the sites, the system's settings page).
    openExternal: (url) => openFixedAddress(shell, url, require('./services/quick-actions').FIXED_ADDRESSES),
    isLocked,
    // The desktop's own text editor, terminal, settings ... from the installed apps: the platform
    // layer's one app catalog (electron/platform/apps.js), the same one linux-desktop.js reads.
    findApp: (name) => require('./platform/apps').findApp(name),
    // macOS: no key press without the Accessibility permission (electron/platform/permissions.js).
    permissionGate: (id, what) => require('./platform/permissions').permissionGate(id, what),
  });
  // Sign-in is required (owner, 9 Dec 2026): while nobody is signed in, the jobs Jarvis runs on its
  // own (routines, situation reminders, follow-ups, mail checks) wait, as they do behind Face Lock.
  // Only when accounts exist in this build; a build without them runs on this PC alone.
  const signedOut = () => {
    try { return require('./services/signin-gate').heldWhileSignedOut(services.account?.status?.()); } catch { return false; }
  };
  // A smoke run of a dev build that skips the sign-in screen (never a packaged app) is not held, as in windowMayAct below.
  const smokeSkipsSignIn = require('./services/signin-gate').smokeSkipsSignIn({ smoke: SMOKE, env: process.env });
  const heldOrLocked = () => isLocked() || (signedOut() && !smokeSkipsSignIn);
  // What the window may start or change (a chat turn, a work-desk task, a skill, the never-run list, a
  // clipboard action): not behind Face Lock, nor while signed out. Smoke runs of a dev build that skip the
  // sign-in screen are let through (signin-gate.js).
  services.windowMayAct = () => !isLocked() && (!signedOut() || require('./services/signin-gate').smokeSkipsSignIn({ smoke: SMOKE, env: process.env }));
  require('./main/ipc/skills-handlers').setSkillsGate(services.windowMayAct);

  services.chatStore = createChatStore({ getFilePath: paths.getChatsPath });
  try { services.toolStats = createToolStats({ userDataDir, log: console }); } catch (err) { console.warn('[ToolStats] could not start:', err?.message || err); }
  services.account = createCloudAccount({ configFile: path.join(__dirname, 'cloud.json'), sessionFile: path.join(userDataDir, 'account.json'), keyStore, log: console });
  services.appConfig = createAppConfig({ cacheFile: path.join(userDataDir, 'app-config.json'), getProject: () => services.account.publicConfig(), log: console, isPackaged: app.isPackaged });
  services.appConfig.refresh().catch(() => {});
  // Usage records go out only after the user turned on "Share usage statistics" (off by default).
  services.usageSharing = createUsageSharing({ userDataDir });
  services.record = createEvents({ getProject: () => services.account.publicConfig(), getToken: () => services.account.token(), appVersion: app.getVersion(), deviceId: () => machineId, allowed: () => services.usageSharing.enabled(), log: console });
  services.billing = createBilling({ account: services.account, appConfig: services.appConfig, base: accessEnvelope, // The licence-device row carries a label that does not identify the PC ("Windows PC · 3f9a"), never its
  // hostname; slots are matched on the device id.
  device: () => ({ id: machineId, name: deviceLabel({ os: require('./platform').current().os, id: machineId }) }), log: console });
  services.phonePush = createPhonePush({ account: services.account, log: console, sign: (event, payload) => services.devices?.sign({ event, payload }) ?? null });
  // S05 / T-047: one rule table (services/safety), consulted beside People's ipc-gate, the engine's tool question and
  // phone requests. Mode in <userData>/safety-rules.json: rules_mode 'log' (default) writes disagreements to the
  // security log; 'enforce' only refuses more (phone requests). Never a key or a message in it.
  try { require('./services/safety').configure({ file: path.join(userDataDir, 'safety-rules.json'), record: (kind, fields) => securityLog?.record(kind, fields) }); } catch (err) { console.warn('[Safety] rule table:', err?.message || err); }
  // Running / needs-input background tasks shown on the phone (Supabase broadcast, batched).
  // Trusted devices (S03 / S04, docs/DEVICE_PROTOCOL.md): the encrypted list of enrolled phones,
  // enrolment and the request gate. Its events go to the page (useRemoteLink.ts tells the phone).
  let enrolNoticeAt = 0;
  services.devices = require('./services/devices').createDeviceTrust({
    file: path.join(userDataDir, 'trusted-devices.json'),
    keyStore,
    isSignedIn: () => Boolean(services.account?.status?.().signedIn),
    accountId: () => String(services.account?.status?.().userId || ''),
    isLocked,
    log: console,
    onEvent: (name, payload) => {
      try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(name, payload); } catch { /* window gone */ }
      if (name === 'devices:enrolled' || name === 'devices:revoked') securityLog?.record(name === 'devices:enrolled' ? 'device_enrolled' : 'device_revoked', {});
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
  services.phoneTasks = require('./services/phone-push').createPhoneTaskFeed({ send: (list) => (list.length && !services.devices?.anyLive('progress') ? Promise.resolve({ ok: false, code: 'no_device' }) : services.phonePush.broadcastTasks(list)) });
  // The phone page needs the account's push key to turn notifications on: make it early.
  setTimeout(() => { services.phonePush.prepare().catch(() => {}); }, 8000);
  services.apiBridge = createApiBridge({ bridgeToken: BRIDGE_TOKEN, billing: services.billing, account: services.account, appConfig: services.appConfig, appVersion: app.getVersion(), log: console });
  services.phone = createPhoneServer({
    phoneDir: path.join(__dirname, '..', 'phone'),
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
  services.emergencyStop = require('./services/emergency-stop').createEmergencyStop({
    targets: {
      engine: (reason) => services.voiceBeta?.emergencyStop?.(reason) ?? { ok: true, engine: false },
      // Chrome control (B9): every handed tab is let go, commands waiting for the extension end.
      chrome: (reason) => services.chromeControl?.emergencyStop?.(reason) ?? { ok: true, released: 0 },
      asks: () => services.voiceBeta?.declineOpenAsks?.() ?? { ok: true, declined: 0 },
      // A pin write on a board that waits for the board's answer is dropped (Arduino plan section 4).
      boards: () => services.boards?.stopAll?.() ?? { ok: true, cancelled: 0 },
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
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('emergency-stop:event', payload);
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
  services.teach = require('./services/teach/recorder').createTeachRecorder({
    userDataDir,
    available: () => require('./platform/supports').supports('computer.hud'),
    overlay: services.overlay,
    emergencyStop: services.emergencyStop,
    getLibrary: () => require('./main/ipc/skills-handlers').getSkillsLibrary(),
    isLocked,
    notify: (payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('teach:event', payload); },
    confirm: async ({ name, kept, textKept, workflows }) => {
      const { named } = require('./services/assistant-name');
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
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
      return response === 0;
    },
  });
  services.teach.registerIpc(ipcMain);

  // Smoke runs do not start Awareness (its thoughts are real model calls) unless AXE_SMOKE_AWARENESS=1.
  const { smokeHoldsAwareness } = require('./services/smoke-gates');
  services.awareness = new AwarenessManager({ userDataDir, held: () => (smokeHoldsAwareness({ smoke: SMOKE, env: process.env }) ? 'smoke run; AXE_SMOKE_AWARENESS=1 starts it' : '') });
  ipcIndex.setAwarenessManager(services.awareness);

  services.memory = new MemoryService({
    rootDir: path.join(userDataDir, 'memory'),
    ownerProvider: owner,
    enabled: process.env.JARVIS_MEMORY !== '0' && process.env.AXE_MEMORY !== '0',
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
    onUsage: (use) => { require('./services/usage-log').record({ documentsDir: app.getPath('documents'), kind: 'memory_digest', ...use }); },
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
    openSqlite: (file) => { const Sqlite = require('./services/memory/db').loadDriver(); if (!Sqlite) throw new Error('sqlite_unavailable'); return new Sqlite(file, { readonly: true, fileMustExist: true }); },
    log,
  });
  ipcIndex.setFileMemoryService(services.fileMemory);

  services.visualMemory = new VisualMemoryService({
    fileMemory: services.fileMemory, nativeImage, clipboard: require('./services/clipboard-compat').createClipboard(require('electron')),
    facesRoot: facesRootFor(app.getPath('appData')), ownerProvider: owner, log,
  });
  ipcIndex.setVisualMemoryService(services.visualMemory);

  services.faceLock = new FaceLockManager({ userDataDir });
  ipcIndex.setFaceLockManager(services.faceLock);
  try { services.faceLock.attachPowerMonitor(powerMonitor); } catch (err) { console.warn('[FaceLock] powerMonitor:', err?.message); }

  // People and identity (several people, one Jarvis): off until it is switched on in Settings.
  // Templates, PIN records and every "who is this" and "may they" answer stay in this process.
  services.identity = require('./services/identity').createIdentityService({
    userDataDir,
    ownerProvider: owner,
    isProtected: () => services.faceLock.isSupported(),
    audit: (kind, fields) => securityLog?.record(kind, fields),
    send: (event) => {
      const win = ipcIndex.getMainWindow();
      try { if (win && !win.isDestroyed()) win.webContents.send('identity:event', event); } catch { /* window gone */ }
      // The engine makes speaker prints only while People is on and somebody agreed to voice matching.
      if (event?.type === 'changed') syncSpeakerPrints();
    },
    log: console,
    // A People database that fails SQLite's quick check on open is said in Status, Problems (identity/service.js _reportDamage).
    reportProblem: (entry) => problems.record(entry),
  });
  ipcIndex.setIdentityService(services.identity);
  // Before the first Owner is made, the Face Lock PIN is asked when Face Lock is set up (CORE-14).
  services.identity.attachInstallProof({ isSetUp: () => services.faceLock.isEnabled(), check: (pin) => services.faceLock.verifyPin({ pin, purpose: 'manage' }) });
  const identityGlue = require('./services/voice-beta/identity');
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
  services.memoryScope = require('./services/identity/memory-scope').createMemoryScope({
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
  services.webSafety = require('./main/ipc/web-safety-handlers').registerWebSafety({ userDataDir, getSecurityLog: () => securityLog, isLocked });
  services.webAgent = new (require('./services/web-agent').WebAgent)({
    onSecurity: (kind, fields) => securityLog?.record(kind, fields),
    getSettings: () => services.webSafety.get(),
    askUser: (q) => (heldOrLocked() || !services.voiceBeta || typeof services.voiceBeta.askUser !== 'function' ? Promise.resolve(false) : services.voiceBeta.askUser(q)),
  });
  // Status → Problems: the list, the report for a coding agent, saving and clearing it, the page's own reports.
  require('./main/ipc/problems-handlers').registerProblems({ problems });
  // Jarvis working its own interface (operate_app): important controls wait for the user's Approve.
  require('./main/ipc/app-control-handlers').registerAppControl({
    isLocked: heldOrLocked,
    askUser: (q) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(q) : Promise.resolve(false)),
    onSecurity: (kind, fields) => securityLog?.record(kind, fields),
  });
  // Chrome control (B9): the user's own signed-in Chrome, tabs they hand over, sites they allow; off until switched on.
  try {
    services.chromeControl = require('./main/ipc/chrome-control-handlers').registerChromeControl({
      userDataDir,
      isLocked: heldOrLocked,
      askUser: (q) => (heldOrLocked() || !services.voiceBeta?.askUser ? Promise.resolve(false) : services.voiceBeta.askUser(q)),
      getWindow: () => mainWindow,
      log: console,
    });
    if (!safeMode) void services.chromeControl.start();
  } catch (err) { console.warn('[ChromeControl] could not start:', err?.message || err); }
  services.voiceBeta = new VoiceBetaManager({
    chromeControl: services.chromeControl,
    webAgent: services.webAgent,
    // The work desk's memory_* tools (engine app_memory.py) save to the same memory store.
    memory: services.memory,
    userDataDir,
    // Self-awareness (services/self): a refused tool or an answered approval may become a decision record. Nothing happens while it is off.
    onSecurity: (kind, fields) => { securityLog?.record(kind, fields); try { services.self?.onSecurity?.(kind, fields); } catch { /* self-awareness is optional */ } },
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
  try { services.voiceBeta.setToolAvailability(() => require('./services/answer-cards').withCardTools(require('./services/tool-availability').unavailableTools({ mail: services.mailCalendar, home: services.home, boards: services.boards }), services.answerCards)); } catch (err) { console.warn('[VoiceBeta] tool availability:', err?.message); }
  ipcIndex.setVoiceBetaManager(services.voiceBeta);
  // Main's own yes / no question (R3-SEC-2, R3-SEC-3): for the few things a page must not decide alone -
  // loosening the approvals, starting a program as a connector. A yes typed by the engine's screen hands is no yes.
  ownQuestion = require('./services/own-question').createOwnQuestion({
    dialog,
    getWindow: () => mainWindow,
    syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null),
    record: (fields) => securityLog?.record('risky_action', fields),
  });
  ipcIndex.setOwnQuestion(ownQuestion);
  ipcIndex.setLanguageReader(readLanguage);
  // Add-ons the installer does not carry for licence reasons (services/addons, LICENSE_AND_DISTRIBUTION_AUDIT.md):
  // the brain's Claude Code CLI and the offline speech packs, fetched only on the user's yes (Settings > Brain / Voice).
  try {
    const { Addons, publicState } = require('./services/addons');
    services.addons = new Addons({
      userDataDir,
      localOnly: () => require('./services/local-only').enabled(),
      onChange: (_id, state) => { try { mainWindow?.webContents.send('addons:changed', publicState(state)); } catch { /* window gone */ } },
      onInstalled: (id) => {
        try { services.voiceBeta?.addonsChanged?.(); } catch { /* next start picks it up */ }
        // Safe mode starts nothing on its own; the page's wake line is told either way (installed: listening; removed: why not).
        if (id === 'offline-speech') { try { if (wakeSettings().enabled && !safeMode && !quitting) startWakeWord(); } catch { /* the wake word starts with its switch */ } announceWake(); }
      },
      onBeforeRemove: (id) => { if (id === 'offline-speech') { try { stopWakeWord(); } catch { /* not running */ } } },
    });
    services.voiceBeta.setAddons(services.addons);
    require('./main/ipc/addons-handlers').registerAddons({ getAddons: () => services.addons, isLocked: heldOrLocked });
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
  { const peopleAnswer = services.voiceBeta.onIdentityAsk; services.voiceBeta.onIdentityAsk = (ask) => require('./services/safety').observeEngineAsk(ask, peopleAnswer(ask)); }
  // The stage a new engine starts in (JARVIS_IDENTITY_GATE): a store that cannot be opened answers "enforce" there.
  services.voiceBeta.identityGateSource = () => identityGlue.identityGateOf(services.identity);
  // Quick commands: the rules are asked in `quick:run`, with where the line came from (engine stdout "identity_quick").
  services.quickGate = require('./services/voice-beta/identity-quick').createQuickGate({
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
  services.voiceBeta.meetingSpeakers = require('./services/identity/meeting-speakers').createMeetingSpeakers({ identity: () => services.identity });
  syncSpeakerPrints();

  services.presence = new DesktopPresence({ userDataDir, loadPage, isLocked, openMain: revealMain });
  services.presence.registerIpc();
  // While the screen HUD shows Jarvis working the screen, the floating window lets clicks through.
  if (services.overlay) services.presence.watchScreenAgent(services.overlay);
  // Plan R5: answer cards beside the floating orb (while it is on screen) or the mouse; off by default.
  try {
    const { AnswerCards } = require('./services/answer-cards');
    services.answerCards = new AnswerCards({
      userDataDir,
      loadPage,
      isLocked: heldOrLocked,
      orbBounds: () => { const p = services.presence; const w = p?.overlay; return p?.overlayOnScreen && w && !w.isDestroyed() ? w.getBounds() : null; },
      isMainSender: (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents),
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
    services.ask = require('./services/area-select').createAskFeatures({
      userDataDir, loadPage, isLocked: heldOrLocked, ipcMain, faceLock: services.faceLock, title: named(APP_NAME), log: console,
      getMainWindow: () => mainWindow,
      otherShortcuts: () => ['Control+Alt+Escape', 'CommandOrControl+Alt+G', services.ptt?._state?.().shortcut],
    });
  } catch (err) { console.warn('[Ask] could not start:', err?.message || err); }
  // The cockpit link (services/cockpit-link): a separate interface on this PC shows Jarvis and talks to it. Off by default.
  try {
    services.cockpitLink = require('./services/cockpit-link').createCockpitLink({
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
      toPage: (channel, data) => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data); } catch { /* its page is loading */ } },
      pages: { list: require('./services/cockpit-pages').PLACES, open: (...a) => services.cockpitPages.open(...a), place: (...a) => services.cockpitPages.place(...a), close: (...a) => services.cockpitPages.close(...a) },
      openLink: (url) => { const ok = checkOutsideUrl(url).ok; if (ok) void openOutsideUrl(shell, url); return { ok }; },
      unavailable: () => services.voiceBeta.blockedTools(),
      getLanguage: readLanguage,
      record: (kind, fields) => securityLog?.record(kind, fields),
      log: console,
    });
    services.presence.setLink(services.cockpitLink.tap);
    services.voiceBeta.onApproval = (kind, ask) => services.cockpitLink.approval(kind, ask);
    require('./main/ipc/cockpit-link-handlers').registerCockpitLink({ link: services.cockpitLink, clipboard: require('./services/clipboard-compat').createClipboard(require('electron')) });
    if (!safeMode) void services.cockpitLink.begin();
    // The cockpit as Jarvis's second interface (services/cockpit-ui.js). Off by default; the present one stays as it is.
    const { screen, desktopCapturer, systemPreferences, globalShortcut, clipboard, nativeImage } = require('electron');
    services.cockpitPages = require('./services/cockpit-pages').createCockpitPages({ main: () => mainWindow, origin: () => services.cockpitUi.origin(), area: () => services.cockpitUi.area(), over: (w, seat) => services.cockpitUi.over(w, seat), gone: (w, home) => services.cockpitUi.gone(w, home), log: console });
    services.cockpitUi = require('./services/cockpit-ui').createCockpitUi({ pages: services.cockpitPages,
      userDataDir, electron: { app, BrowserWindow, clipboard, globalShortcut, nativeImage, screen, shell, desktopCapturer, systemPreferences, dialog }, getLanguage: readLanguage,
      folder: (n) => app.getPath(n), record: (kind, fields) => securityLog?.record(kind, fields), refused: () => { try { return require('./services/identity/channel-rules').check('cockpit-ui:set', () => require('./main/ipc/index').getIdentityService()); } catch { return null; } },
      syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null),
      link: services.cockpitLink,
      mayShow: () => !safeMode && services.windowMayAct(), showMain: revealMain,
      awayMain: () => { try { if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) { if (services.cockpitUi.status().cosmic) mainWindow.hide(); else mainWindow.minimize(); } } catch { /* closing */ } }, log: console,
    });
    require('./main/ipc/cockpit-link-handlers').registerCockpitUi({ ui: services.cockpitUi,
      // "Restart now" after the cockpit was chosen in a Wayland client: the app starts again as an X11 client. Never in a smoke run.
      restart: () => { if (SMOKE) return; app.relaunch(require('./platform/cockpit-window').restartOptions({ chosen: true })); app.quit(); },
      pageClosed: () => { const id = services.cockpitPages.shown(); if (id) { services.cockpitPages.release(); services.cockpitLink.pageClosed(id); } } });
    if (!safeMode && (!SMOKE || process.env.AXE_SMOKE_COCKPIT === '1')) services.cockpitUi.begin();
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
    if (!safeMode) services.contextReminders.start();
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
  const stopLockWatch = require('./services/linux-session-lock').watchSessionLock((name) => { console.log(`[SessionLock] ${name}`); powerMonitor.emit(name); });
  process.once('exit', stopLockWatch); // also after app.exit(), which skips will-quit

  buildNotifyServices(userDataDir);
  // What Jarvis does on its own: timed quiet, silenced suggestion kinds, automatic follow-ups.
  try {
    services.proactive = require('./main/ipc/proactive-handlers').registerProactive({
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
    services.commitments = require('./main/ipc/commitments-handlers').registerCommitments({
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
    services.routines = require('./main/ipc/routines-handlers').registerRoutines({
      userDataDir,
      getVoiceBeta: () => services.voiceBeta,
      notify: (alert) => (services.notifyCenter ? services.notifyCenter.notify(alert) : { ok: false, error: 'no_notify' }),
      sendToPhone: (text, opts) => services.phonePush.send(text, opts),
      phoneReady: () => Boolean(services.account && services.account.status().signedIn),
      isLocked: heldOrLocked,
      getWindow: () => mainWindow,
      dialog: require('electron').dialog,
      // Plan D1: a brief routine's calendar, mail and reminders (the user ticks them on the Routines page).
      gatherContext: (args) => require('./services/brief-context').createBriefContext({
        getMail: () => services.mailCalendar,
        readReminders: () => readVoiceReminders(),
      }).gather(args),
      // "After I wake up" routines: the learned end of quiet hours + 15 min (see learnedWake below).
      wakeTime: () => learnedWake.time,
      // Arduino plan A4: sensor routines read through the boards service (its own Off, lock and stale rules).
      getBoards: () => services.boards,
      log: console,
    });
    void refreshLearnedWake();
  } catch (err) { console.warn('[Routines] could not start:', err?.message || err); }
  // Word / Excel / PowerPoint files Jarvis made (B5): the chat's file card opens / reveals them (Documents\Jarvis only).
  try {
    services.docs = require('./main/ipc/docs-handlers').registerDocs({
      getDocumentsDir: () => app.getPath('documents'),
      openPath: (p) => shell.openPath(p),
      showItemInFolder: (p) => shell.showItemInFolder(p),
      isLocked,
      log: console,
    });
  } catch (err) { console.warn('[Docs] could not start:', err?.message || err); }
  // Mail & calendar (B2): the user's own Google / Microsoft account, off until they connect.
  try {
    services.mailCalendar = require('./main/ipc/mail-calendar-handlers').registerMailCalendar({
      userDataDir,
      keyStore,
      openBrowser: (url) => openOutsideUrlOrThrow(shell, url, { http: true }),
      isLocked: heldOrLocked,
      askUser: (q) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(q) : Promise.resolve(false)),
      getWindow: () => mainWindow,
      getNotifyCenter: () => services.notifyCenter,
      getNudges: () => services.proactive?.nudges,
      log: console,
    });
  } catch (err) { console.warn('[Mail] could not start:', err?.message || err); }
  // Windows notification reader (B10): "what did I miss?", off until switched on in Settings > Notifications.
  try {
    services.notifReader = require('./main/ipc/notification-reader-handlers').registerNotificationReader({
      userDataDir,
      isLocked: heldOrLocked,
      getWindow: () => mainWindow,
      // Linux has no notification file to read: a watch on the session bus stands in for it.
      watch: require('./platform').current().os === 'linux' ? require('./services/linux-notification-watch').createNotificationWatch() : null,
      log: console,
    });
    app.on('will-quit', () => services.notifReader?.stop?.());
  } catch (err) { console.warn('[Notifications] could not start:', err?.message || err); }
  // Smart home (B4): the user's own Home Assistant on their network, off until they connect.
  try {
    services.home = require('./main/ipc/home-handlers').registerHome({
      userDataDir,
      keyStore,
      isLocked: heldOrLocked,
      askUser: (q) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(q) : Promise.resolve(false)),
      getWindow: () => mainWindow,
      log: console,
    });
  } catch (err) { console.warn('[Home] could not start:', err?.message || err); }
  // Boards on USB (docs/ARDUINO_SENSORS_PLAN.md A2/A5/A6): Settings > Devices; off until switched on, and
  // only a port the user picked is opened. The boards service asks the user on the approval banner
  // (askUser) before EVERY pin write, whoever sent it (plan section 4, decision 2). The engine leaves that
  // question to the app (agent_gate.py _board_gate only adds its own taint question after untrusted content),
  // so it must never be switched off here; the engine's call waits 90 s (boards.py SET_TIMEOUT_SECS).
  try {
    services.boards = require('./main/ipc/boards-handlers').registerBoards({
      userDataDir,
      isLocked: heldOrLocked,
      askUser: (q) => (services.voiceBeta?.askUser ? services.voiceBeta.askUser(q) : Promise.resolve(false)),
      getWindow: () => mainWindow,
      getHome: () => services.home || null,
      record: (area, fields) => require('./services/security-log').recordRisk(area, fields),
      observe: (fields) => require('./services/safety').observeBoardSet(fields),
      log: console,
    });
    services.voiceBeta?.setBoards?.(services.boards);
  } catch (err) { console.warn('[Boards] could not start:', err?.message || err); }
  // My documents (P12): meaning search over folders the user picks in Settings → AI brain; off until switched on.
  try {
    services.docIndex = require('./main/ipc/doc-index-handlers').registerDocIndex({
      userDataDir,
      isLocked: heldOrLocked,
      getEmbedder: () => {
        let url = ''; let model = '';
        try { url = services.voiceBeta?.getConfig?.()?.ollama?.url || ''; } catch { /* not ready */ }
        try { model = services.memory?.embeddingStatus?.()?.model || ''; } catch { /* not ready */ }
        return { url, model };
      },
      getWindow: () => mainWindow,
      log: console,
    });
    if (!safeMode) services.docIndex.start();
  } catch (err) { console.warn('[DocIndex] could not start:', err?.message || err); }
  // Your own notes folder (plan R19): Settings → Memory; off until the user chooses a folder and
  // switches it on. Searched through the same document index code, in its own index folder. With
  // People on, the folder is the Owner's only. The engine gets it as `notes` in its config.
  try {
    const { look } = require('./services/identity/memory-scope');
    services.notesFolder = require('./main/ipc/notes-handlers').registerNotes({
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
      getWindow: () => mainWindow,
      // Off, Remove or a new folder reach a running conversation at once (engine POST /notes/config).
      onChanged: () => { try { void services.voiceBeta?.pushNotes?.(); } catch { /* the engine is optional */ } },
      log: console,
    });
    services.voiceBeta?.setNotes?.(services.notesFolder);
    if (!safeMode) services.notesFolder.start();
  } catch (err) { console.warn('[Notes] could not start:', err?.message || err); }
  // Lessons from failures (P13): Settings → AI brain lists / switches / clears what the engine learned.
  try {
    services.lessons = require('./main/ipc/lessons-handlers').registerLessons({ userDataDir, isLocked: heldOrLocked, log: console });
  } catch (err) { console.warn('[Lessons] could not start:', err?.message || err); }
  // User-added MCP connectors (B1): Settings > Connectors; none until the user adds one.
  try {
    services.connectors = require('./main/ipc/connectors-handlers').registerConnectors({
      userDataDir,
      keyStore,
      isLocked: heldOrLocked,
      getWindow: () => mainWindow,
      ownQuestion,
      getLanguage: readLanguage,
      log: console,
    });
    services.voiceBeta?.setConnectors?.(services.connectors);
  } catch (err) { console.warn('[Connectors] could not start:', err?.message || err); }
  // Self-awareness (docs/SELF_AWARENESS_PLAN.md, services/self): Settings > AI brain. OFF until its switch is turned
  // on (<userData>/self-awareness.json); while off no source is asked, no table is written and no timer runs. It only
  // reads what the services above already know; it changes no setting, permission, key, rule or code.
  try {
    const selfAwareness = require('./services/self');
    const selfWiring = require('./services/self/wiring');
    const localOnly = require('./services/local-only');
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
      onRecords: (what) => { if (!heldOrLocked() && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('self:event', { type: 'changed', what }); },
      log: console,
      sources: {
        // Whether the engine's lesson store kept a failure the reflection names (reflection.js `remember`).
        reflection: { lessons: () => services.lessons.list() },
        identity: {
          assistantName: () => assistantName().get(),
          // What the product is for, in its maker's words (package.json "description").
          purpose: () => require('../package.json').description,
          // The character of the last conversation; before one, only the saved id is known. Settings that
          // could not be read are "not measured" (undefined), never "no character chosen" (null).
          character: () => selfWiring.characterOf(services.voiceBeta?.lastCharacter?.(), voiceConfig()),
          language: readLanguage,
          localOnly: () => localOnly.enabled(),
          rulesMode: () => require('./services/safety').mode(),
          appVersion: () => app.getVersion(),
          platform: () => ({ ...require('./platform').current(), release: os.release() }),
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
          doctor: () => doctor.run(),
          services: {
            mail: () => services.mailCalendar.status(),
            calendar: () => services.mailCalendar.status(),
            home: () => services.home.status(),
            connectors: () => services.connectors.list(),
          },
          localOnly: () => localOnly.enabled(),
          fetch: (req, options) => require('./services/safe-fetch').safeFetch(req, options),
          // The app's own account server, the same one the self-check asks. None configured: "not_measured".
          internetUrl: () => { const url = services.account?.publicConfig?.()?.url; return url ? `${url}/auth/v1/health` : ''; },
        },
        capabilities: {
          // The registry reads the two statuses itself: one that is missing or throws is "not read", not "available".
          serviceStatus: { mail: () => services.mailCalendar?.status?.(), home: () => services.home?.status?.() },
          toolGroups: require('./services/tool-availability'),
          platformCapabilities: () => require('./platform/live').liveCapabilities(),
          rules: require('./services/safety/rules'),
          rulesMode: () => require('./services/safety').mode(),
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
          usage: () => require('./services/usage-log').tokenTotals({ documentsDir: app.getPath('documents') }),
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
    require('./main/ipc/self-handlers').registerSelf({ getSelf: () => services.self, getIdentity: () => services.identity, isLocked: heldOrLocked, log: console });
    services.voiceBeta?.setSelf?.(services.self);
    // A brain failed and the next one was taken (engine event "self_fact"): a decision record, while its switch is on.
    if (services.voiceBeta) services.voiceBeta.onSelfFact = (fact) => { try { services.self?.onFallback?.(fact); } catch { /* self-awareness is optional */ } };
  } catch (err) { console.warn('[Self] could not start:', err?.message || err); }
  // Settings > AI keys > Show / Copy saved key (owner, 9 Dec 2026): only on a confirmed request, never while locked or signed out.
  try {
    services.keyReveal = require('./main/ipc/key-reveal-handlers').registerKeyReveal({ syntheticAge: () => (services.voiceBeta ? services.voiceBeta.syntheticInputAge() : null), getVoiceBeta: () => services.voiceBeta, isLocked: heldOrLocked, getSecurityLog: () => securityLog, getWindow: () => mainWindow, getLanguage: readLanguage, log: console });
  } catch (err) { console.warn('[KeyReveal] could not start:', err?.message || err); }
  // Settings > AI keys: files saved without a keyring and session-only keys, names only (remediation S01).
  try { require('./main/ipc/key-store-status-handlers').registerKeyStoreStatus({ keyStore }); } catch (err) { console.warn('[KeyStore] status channel could not start:', err?.message || err); }
  // Meeting notes (B7): offered when a call app holds the mic, never starts by itself; stops on lock / sign-out hold.
  try {
    services.meetingNotes = require('./main/ipc/meeting-handlers').registerMeetingNotes({
      userDataDir,
      voiceBeta: services.voiceBeta,
      isLocked: heldOrLocked,
      send: (channel, payload) => { try { mainWindow?.webContents.send(channel, payload); } catch { /* window gone */ } },
      log: console,
    });
  } catch (err) { console.warn('[MeetingNotes] could not start:', err?.message || err); }
  // Workspaces (docs/JARVIS_WORKSPACE_PLAN.md Phase B): the one writer of workspace state, in <userData>/workspaces/workspaces.db (opened on first use).
  try {
    services.workspaces = require('./services/workspaces/controller').createWorkspaceController({ dir: path.join(userDataDir, 'workspaces'), log: console });
    require('./main/ipc/workspaces-handlers').registerWorkspaces({ getController: () => services.workspaces, isLocked: heldOrLocked, isSignedOut: () => !isLocked() && signedOut(), getWindow: () => mainWindow, log: console });
    // Phase H: a crash restore and a restore failure are also kept in Status → Problems.
    require('./services/workspaces/recovery').watchWorkspaceRecovery({ controller: services.workspaces, problems });
    // Task links (workspace_tasks) of finished tasks older than 30 days, or of engine tasks that are gone: dropped at start and daily.
    require('./services/workspaces/task-prune').startWorkspaceTaskPrune({ controller: services.workspaces, listEngineTasks: () => (services.voiceBeta?.tasksCommand ? services.voiceBeta.tasksCommand({ action: 'list' }) : Promise.resolve({ ok: false })), log: console });
  } catch (err) { console.warn('[Workspaces] could not start:', err?.message || err); }
  // Jarvis Browser (Phase D, services/browser/*): visible tabs in the Visual Hub, the web agent's guards, tabs/history/bookmarks in workspaces.db.
  try {
    const browserSettings = require('./services/browser/settings').createBrowserSettings({ userDataDir });
    const onSecurity = (kind, fields) => securityLog?.record(kind, fields);
    services.browser = require('./services/browser/controller').createBrowserController({
      getWindow: () => mainWindow, settings: browserSettings, onSecurity, log: console,
      data: (fn, o) => (services.workspaces ? services.workspaces.browserData(fn, o) : { ok: false, code: 'unavailable' }),
    });
    services.browserAutomation = require('./services/browser/automation').createBrowserAutomation({
      controller: services.browser, onSecurity, getSettings: () => services.webSafety?.get(),
      askUser: (q) => (heldOrLocked() || !services.voiceBeta?.askUser ? Promise.resolve(false) : services.voiceBeta.askUser(q)),
    });
    // A browser panel moved to another workspace takes its tabs along.
    services.workspaces?.on?.((ev) => { if (ev.type === 'panel-moved' && ev.panelType === 'browser' && ev.from !== ev.to) services.browser?.moveWorkspace({ from: ev.from, to: ev.to }); });
    require('./main/ipc/browser-handlers').registerBrowser({ getController: () => services.browser, settings: browserSettings, isLocked: heldOrLocked, getWindow: () => mainWindow, log: console });
  } catch (err) { console.warn('[Browser] could not start:', err?.message || err); }
  // Geographic map (docs/JARVIS_WORKSPACE_PLAN.md Phase E): provider and key in main, tiles over jarvis-tiles://.
  try {
    services.geo = require('./main/ipc/geo-handlers').registerGeo({ userDataDir, keyStore, getController: () => services.workspaces, isLocked: heldOrLocked, getWindow: () => mainWindow, log: console });
  } catch (err) { console.warn('[Geo] could not start:', err?.message || err); }
  // Phase F: the engine's workspace_* / browser_* / map_* tools act through these same services (engine-bridge.js).
  try {
    const { SEARCH_ENGINES } = require('./services/browser/settings');
    const browserSettings = require('./services/browser/settings').createBrowserSettings({ userDataDir });
    services.workspaceEngine = require('./services/workspaces/engine-bridge').createWorkspaceEngineBridge({
      getWorkspaces: () => services.workspaces, getBrowser: () => services.browser, getAutomation: () => services.browserAutomation,
      getGeo: () => services.geo, isLocked: heldOrLocked, log: console,
      searchUrl: () => SEARCH_ENGINES[browserSettings.get().searchEngine] || SEARCH_ENGINES.duckduckgo,
    });
    services.voiceBeta?.setWorkspaceBridge?.(services.workspaceEngine, () => ({ workspaces: Boolean(services.workspaces), browser: Boolean(services.browser && services.browserAutomation), geo: Boolean(services.geo) }));
  } catch (err) { console.warn('[Workspaces] engine tools could not start:', err?.message || err); }
}

/** Notification centre (quiet hours, cooldown, phone) + hardware monitor. Other services call services.notifyCenter.notify(). */
// Learned wake time for "after I wake up" routines: the end of the quiet hours the user's own messages
// show (sleep-inference.js) + 15 min, kept here and refreshed every few hours. Only a morning end
// (04:00 to 12:00) counts; otherwise null and the routine keeps its own time.
const WAKE_AFTER_MIN = 15;
const WAKE_REFRESH_MS = 3 * 60 * 60 * 1000;
const learnedWake = { time: null, timer: null };
async function refreshLearnedWake() {
  try {
    const chats = await services.chatStore?.load?.();
    const r = learnQuietHours({ chats: chats || [], now: Date.now() });
    let time = null;
    if (r.ok) {
      const [h, m] = r.end.split(':').map(Number);
      const minutes = h * 60 + m + WAKE_AFTER_MIN;
      if (h >= 4 && h < 12) time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    }
    learnedWake.time = time;
  } catch (err) {
    console.warn('[Routines] learned wake time:', err?.message || err);
  }
  if (!learnedWake.timer) {
    learnedWake.timer = setInterval(() => { void refreshLearnedWake(); }, WAKE_REFRESH_MS);
    try { learnedWake.timer.unref?.(); } catch { /* ignore */ }
  }
}

function buildNotifyServices(userDataDir) {
  try {
    const { Notification } = require('electron');
    services.notifyCenter = createNotifyCenter({
      userDataDir,
      showNotification: ({ title, body, urgent }) => {
        // An urgent alert (a reminder that is due, a critically low battery, an overheating CPU)
        // also sounds the alarm in the Jarvis window, whatever the interface-sounds switch says.
        let inWindow = false;
        if (urgent) { try { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.webContents.send('notify:urgent', { title: String(title || '').slice(0, 120) }); inWindow = true; } } catch { /* window gone */ } }
        // false: nothing was shown anywhere, so notify-center does not count it as delivered.
        if (Notification.isSupported && !Notification.isSupported()) return inWindow;
        try { services.cockpitLink?.notice({ title, body, urgent }); } catch { /* the link is optional */ }
        new Notification({ title: named(title || APP_NAME), body: named(body || ''), silent: false, ...(urgent ? { urgency: 'critical' } : null) }).show();
      },
      sendToPhone: (text) => services.phonePush?.send(text),
      now: () => Date.now(),
      log: console,
    });
    services.notifyCenter.start();
  } catch (err) {
    console.warn('[Notify] could not start:', err?.message || err);
    return;
  }

  handle('notify:get-settings', () => services.notifyCenter.getSettings());
  handle('notify:set-settings', (partial) => services.notifyCenter.setSettings(partial));
  // Learned quiet hours: a suggestion from the user's own message times, never applied by itself.
  handle('notify:learned-quiet', async () => {
    let chats;
    try { chats = await services.chatStore?.load?.(); } catch { chats = null; }
    try {
      return learnQuietHours({ chats: chats || [], now: Date.now(), current: services.notifyCenter.getSettings().quietHours });
    } catch (err) {
      return { ok: false, reason: 'failed', error: err?.message || String(err) };
    }
  });
  // Per-tool success rate and time over the last days (tool-stats.js).
  handle('tool-stats:summary', (args) => services.toolStats ? { ...services.toolStats.summary({ days: args?.days }), runs: services.toolStats.recentRuns({ limit: 10 }) } : { ok: false, error: 'not_running' });
  // "Did Jarvis understand?": how often the user had to say the same thing again (Status → AI brain).
  handle('heard:summary', async () => {
    try {
      const chats = await services.chatStore?.load?.();
      return heardSummary({ chats: chats || [], now: Date.now() });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  try {
    services.hardwareMonitor = createHardwareMonitor({
      si: () => require('systeminformation'),
      notify: (alert) => services.notifyCenter.notify(alert),
      isEnabled: () => services.notifyCenter.getSettings().hardwareAlerts,
      intervalMs: 60000,
      log: console,
    });
    if (!safeMode) services.hardwareMonitor.start();
  } catch (err) {
    console.warn('[Hardware] could not start:', err?.message || err);
  }
}

// A due reminder → the notification centre when there is one, else a desktop notification + phone push.
async function notifyReminder({ key, title, body, priority, phone }) {
  if (typeof services.notifyCenter?.notify === 'function') {
    return services.notifyCenter.notify({ key, title, body, priority, phone });
  }
  const { Notification } = require('electron');
  if (Notification.isSupported()) new Notification({ title: named(title), body: named(body), urgency: 'critical' }).show();
  if (phone && services.phonePush) services.phonePush.send(body, { title }).catch(() => {});
  return { ok: true };
}

function startReminderWatch(userDataDir, { isHeld = () => false } = {}) {
  try {
    services.reminderWatch = createReminderWatch({
      readReminders: () => readVoiceReminders(),
      isSessionLive: () => (services.voiceBeta?.conversationLive ? services.voiceBeta.conversationLive() : false),
      notify: notifyReminder,
      // Follow-ups with a time (memory "remind me", meeting notes' "Remind me"): shown like a reminder, once.
      readFollowUps: (opts) => services.memory?.dueTimedFollowUps?.(opts) ?? [],
      markFollowUpRaised: (id) => services.memory?.markFollowUpAsked?.(id),
      // A follow-up names what it is about: it waits behind Face Lock and sign-in, like the event follow-ups.
      isFollowUpHeld: isHeld,
      stateFile: path.join(userDataDir, 'reminder-watch.json'),
      log: console,
    });
    services.reminderWatch.start();
    if (LAUNCH_REMINDER_ID) services.reminderWatch.fireNow(LAUNCH_REMINDER_ID).catch(() => {});
  } catch (err) {
    console.warn('[ReminderWatch] could not start:', err?.message || err);
  }
  // Reminders that fire while Jarvis is closed: Windows scheduled tasks under \Jarvis\, systemd user
  // timers on Linux, launchd user agents on macOS (platform/reminders.js).
  // Only the installed app registers them (dev and smoke runs never touch the system scheduler).
  if (require('./platform/reminders').schedulerKind() && app.isPackaged && !SMOKE) {
    try {
      services.osReminders = createOsReminders({
        readReminders: () => readVoiceReminders(),
        // An AppImage is started through its own file, not the unpacked binary inside the mount.
        launch: { command: process.env.APPIMAGE || process.execPath, args: [] },
        stateFile: path.join(userDataDir, 'os-reminders.json'),
        watchFile: require('./services/voice-reminders').remindersFile(),
        log: console,
      });
      services.osReminders.start();
    } catch (err) { console.warn('[OsReminders] could not start:', err?.message || err); }
  }
}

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
    ['boards', () => services.boards?.shutdown()],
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
 * AppIndicator extension, which Ubuntu ships turned on). macOS: a menu-bar icon from a template
 * image. Windows: none.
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

/** Service status, side-effect free: printed by the smoke run and put in the diagnostics export. */
function statusProbes() {
  return {
    'voice-beta': () => services.voiceBeta.getStatus(),
    memory: () => services.memory.status(),
    'file-memory': () => services.fileMemory.status(),
    'visual-memory': () => services.visualMemory.status(),
    awareness: () => services.awareness.status(),
    facelock: () => services.faceLock.status(),
    ptt: () => ({ mode: services.ptt.mode(), status: services.ptt.status }),
    gesture: () => services.gesture.getState(),
    keys: () => ({ gemini: Boolean(keys.gemini()), geminiBackup: Boolean(keys.geminiBackup()), openrouter: Boolean(keys.openrouter()), anthropic: false }),
    'key-file-fields': () => {
      const o = keyStore.readObject(paths.getSecretKeyPath());
      return o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? `str(${v.length})` : typeof v])) : null;
    },
  };
}

/** Everything the diagnostics export collects (services/diagnostics.js redacts all of it). */
function diagnosticSources() {
  const engine = (() => { try { return services.voiceBeta?.engineAuth?.() || {}; } catch { return {}; } })();
  return {
    versions: {
      app: app.getVersion(), name: APP_NAME, packaged: app.isPackaged,
      electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
      os: `${os.type()} ${os.release()}`, platform: process.platform, arch: process.arch, locale: app.getLocale(),
    },
    // Plain settings files only. Never: secret_key.json, auth.json, chats, memories, contacts, notes.
    settingsFiles: Object.fromEntries(['app-config.json', 'wake_word_settings.json', 'push-to-talk.json', 'desktop-presence.json']
      .map((name) => [name, settingsFile(name)])),
    settingsLive: { 'voice-beta (config)': () => services.voiceBeta?.getConfig?.() ?? null },
    logFiles: { app: path.join(LOG_DIR, 'axe-main.log'), engine: path.join(LOG_DIR, 'voice-beta.log'), security: path.join(LOG_DIR, 'security.log') },
    engineHealth: () => services.voiceBeta?.health?.() ?? null,
    // What this machine can do, and what would fix what it cannot (electron/platform): facts only.
    probes: {
      ...statusProbes(),
      platform: () => require('./platform/live').liveCapabilities(),
      // Backend probes (portals, GI, accessibility bus, audio, keyring, input, shortcuts, capture; macOS permissions), read-only.
      'platform-backends': () => require('./platform/live').liveBackends(),
      // Times, kinds and fixed reason words only (services/crash-records.js), and the self-check's codes.
      crashes: () => ({ safeMode, recent: crashRecords?.recent() ?? null, list: crashRecords?.list() ?? [] }),
      'self-check': () => doctor?.run() ?? null,
      update: () => updateGuard?.status() ?? null,
    },
    knownSecrets: [...Object.values(keys).map((read) => { try { return read(); } catch { return null; } }), engine.token, BRIDGE_TOKEN],
    home: os.homedir(),
  };
}

app.whenReady().then(async () => {
  console.log(`[Main] ${APP_NAME} ${app.getVersion()} starting (electron ${process.versions.electron}, dev=${IS_DEV}, smoke=${SMOKE})`);
  nativeTheme.themeSource = 'dark';
  // QA-SEC-14: the profile folder is owner-only (0700) on Linux and macOS; nothing is done on Windows (its ACL).
  try { require('./platform/paths').ownerOnlyDir(USER_DATA); } catch { /* never stops the start */ }
  // QA-SEC-07 (menu part): an installed build's menu has no Toggle DevTools / Reload (services/app-menu.js).
  require('./services/app-menu').applyAppMenu({ Menu: require('electron').Menu, isPackaged: app.isPackaged, os: require('./platform').current().os, appName: named(APP_NAME), log: console });
  // Async safeStorage (Electron 45): decrypt the key files once, before anything reads a key.
  try {
    const ks = await keyStore.init(USER_DATA, { log: console, subdirs: ['identity'] });
    console.log(`[Main] key store: ${ks.ok ? `async, ${ks.loaded} file(s), encryption ${ks.available ? 'on' : 'OFF'}` : ks.reason}`);
  } catch (err) { console.warn('[Main] key store init:', err?.message || err); }
  quiet.launch = !SMOKE && (isQuietLaunch(process.argv, { simulate: process.env.JARVIS_SIMULATE_STARTUP, openedAtLogin: app.isPackaged && require('./platform/login-item').openedAtLogin({ app }) }) || Boolean(LAUNCH_REMINDER_ID));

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
  if (process.platform !== 'darwin' && !services.presence?.background) app.quit();
});
