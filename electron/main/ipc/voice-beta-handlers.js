const { ipcMain: electronIpcMain } = require('electron');
const { readReminders } = require('../../services/voice-reminders');
const { voiceBetaArgs } = require('./channel-checks');
const { ValidationError } = require('./validate');

// Every voice-beta channel is registered through this wrapper: the argument must be a plain
// object (or nothing) without prototype keys, and the risky channels get type / size checks
// first (channel-checks.js VOICE_BETA). A refused call answers { ok:false, code:'bad_request' }.
const ipcMain = {
  handle: (channel, fn) => electronIpcMain.handle(channel, (event, raw) => {
    let args;
    try {
      args = voiceBetaArgs(channel, raw);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return { ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` };
    }
    return fn(event, args);
  }),
};

// IPC surface for Jarvis Voice (Beta) — the second, separate voice assistant
// that runs on the user's own API keys (VoiceBetaManager). The Beta screen in
// the renderer talks to this; engine state comes back on `voice-beta:state`.
//
// Jo cheez chabi likhti ya engine chalati hai wo sirf us user ke liye hai jis
// ke paas app ka access hai. Faisla main process ki apni yaad se hota hai
// (`mgr.isAllowed`, main.js deta hai), renderer ke kehne se nahi — UI ka band
// hona kaafi nahi, IPC channel har renderer code ke liye khula rehta hai.
function registerVoiceBetaHandlers({ getVoiceBetaManager }) {
  const withManager = (fn, { needsAccess = false } = {}) => (_event, args = {}) => {
    const mgr = getVoiceBetaManager();
    if (!mgr) return { ok: false, code: 'not_ready', message: 'Voice Beta manager not initialised' };
    if (needsAccess && !mgr.isAllowed()) return { ok: false, code: 'no_access' };
    return fn(mgr, args || {});
  };

  ipcMain.handle('voice-beta:get-config', withManager((mgr) => mgr.getConfig()));
  ipcMain.handle('voice-beta:status', withManager((mgr) => mgr.getStatus()));
  // Saving or removing a provider key is a credential: People's rules are asked (identity/ipc-gate.js); other settings are not.
  // Remediation S02: the settings (with the provider keys) are written encrypted in the background;
  // "saved" is answered only once that write reached the disk.
  ipcMain.handle('voice-beta:save-config', withManager(async (mgr, args) => {
    const save = async () => {
      const out = mgr.saveConfig(args);
      if (out && out.ok !== false && mgr.configPath && await require('../../services/key-store').flush(mgr.configPath) === false) return { ok: false, code: 'save_failed' };
      return out;
    };
    const gate = require('../../services/identity/ipc-gate');
    return gate.touchesKeys(args) ? gate.guardCall({ getService: () => require('./index').getIdentityService(), action: 'credentials', name: 'voice-beta:save-config' }, save) : save();
  }, { needsAccess: true }));
  ipcMain.handle('voice-beta:check-provider', withManager((mgr, args) => mgr.checkProvider(args), { needsAccess: true }));
  // "AI brain" card (preload.js): the model list of an Ollama server, GET /api/tags from main (no engine).
  ipcMain.handle('voice-beta:ollama-models', withManager((mgr, args) => mgr.ollamaModels(args), { needsAccess: true }));
  ipcMain.handle('voice-beta:start', withManager((mgr, args) => mgr.start(args), { needsAccess: true }));
  // Dimagh ka web_search: chabiyan main process mein hi rehti hain (Cloud = gateway, Custom = user ki keys).
  ipcMain.handle('voice-beta:web-search', withManager((mgr, args) => mgr.webSearch(args), { needsAccess: true }));
  // Chat box mein paste ki gayi tasveer (disk par koi file nahi): dimagh ke kholne ke liye PC par rakho.
  ipcMain.handle('voice-beta:stage-files', withManager((mgr, args) => mgr.stageFiles(args), { needsAccess: true }));
  // Band karne wale hamesha khule: access jate hi chalti baat-cheet rukni chahiye.
  ipcMain.handle('voice-beta:hangup', withManager((mgr) => mgr.hangup()));
  // Freefall F16 Live mode (voice-beta/live.js): `{ on }`. Open like hangup, so it can always be stopped; starting
  // needs the app's access (checked in setLive, so off stays open), a running conversation, the saved switch with
  // its consent, and Local-only off.
  ipcMain.handle('voice-beta:live', withManager((mgr, args) => mgr.setLive(args)));
  // "Ask before irreversible actions" banner (preload.js): the user's Approve / Deny. Only ids the
  // engine itself asked about are forwarded (VoiceBetaManager.answerApproval).
  // QA-SEC-08 / SA-05: the page cannot approve by itself. An Approve counts only right after a real click
  // or Enter / Space in the main window, after the question was shown (services/approval-gesture.js);
  // otherwise it is answered as a No. Deny needs no gesture. A paired device's signed answer
  // (devices:verify in main.js) goes to answerApproval directly, not through this channel.
  ipcMain.handle('voice-beta:approve-answer', (event, raw) => {
    const mgr = getVoiceBetaManager();
    if (!mgr) return { ok: false, code: 'not_ready', message: 'Voice Beta manager not initialised' };
    let args;
    try { args = voiceBetaArgs('voice-beta:approve-answer', raw) || {}; } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return { ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` };
    }
    const id = String(args.id || '');
    if (args.approved !== true) {
      try { require('../../services/approval-gesture').shared.forget(id); } catch { /* */ }
      return mgr.answerApproval({ id, approved: false });
    }
    let real = false;
    try { real = require('../../services/approval-gesture').shared.takeApproval(id, event?.sender); } catch { real = false; }
    if (real) return mgr.answerApproval({ id, approved: true });
    console.warn('[VoiceBeta] an Approve came with no click or key press from the user: answered as No');
    try { require('../../services/security-log').recordRisk('approval', { what: 'approve_without_gesture' }); } catch { /* */ }
    return Promise.resolve(mgr.answerApproval({ id, approved: false })).then((r) => ({ ...(r || {}), ok: false, code: 'no_gesture' }));
  });

  // Work desk (classic lane: likha hua kaam peeche chalta hai): wohi engine, wohi Claude Agent SDK
  // dimagh. Shuru karna access maangta hai; rokna / band karna / haal hamesha khula.
  ipcMain.handle('voice-beta:work-task', withManager((mgr, args) => mgr.workTask(args), { needsAccess: true }));
  // Classic lane chuni gayi: engine pehle se garam (pehla kaam foran) — engine chalata hai, is liye access chahiye.
  ipcMain.handle('voice-beta:work-warm', withManager((mgr) => mgr.workWarm(), { needsAccess: true }));
  ipcMain.handle('voice-beta:work-idle', withManager((mgr) => mgr.workIdle()));
  ipcMain.handle('voice-beta:work-stop', withManager((mgr, args) => mgr.workStop(args)));
  ipcMain.handle('voice-beta:work-status', withManager((mgr, args) => mgr.workStatus(args)));
  // Task panel (preload.js): list and steer background tasks. Always open, like work-status.
  ipcMain.handle('voice-beta:tasks', withManager((mgr, args) => mgr.tasksCommand(args)));
  ipcMain.handle('voice-beta:usage', withManager((mgr, args) => mgr.usage(args)));
  // Roamies plan R16: today's and this month's token use for Home, read from the usage log (no engine needed).
  ipcMain.handle('voice-beta:token-use', withManager((mgr) => mgr.tokenUse()));

  // Visual Hub ka HTML page user ke apne dimagh par — wohi engine, bina tools ke drawer.
  // Shuru karna access maangta hai (engine aur chabi chalti hai); rokna hamesha khula.
  ipcMain.handle('voice-beta:visual-run', withManager((mgr, args) => mgr.visualRun(args), { needsAccess: true }));
  ipcMain.handle('voice-beta:visual-stop', withManager((mgr, args) => mgr.visualStop(args)));

  // Your world ka brief: user ka apna dimagh yaadein parhta, web par dhoondta, brief likhta hai.
  // Shuru karna access maangta hai (engine, chabi aur search chalti hai); rokna hamesha khula.
  ipcMain.handle('voice-beta:world-run', withManager((mgr, args) => mgr.worldRun(args), { needsAccess: true }));
  ipcMain.handle('voice-beta:world-stop', withManager((mgr, args) => mgr.worldStop(args)));

  // Jarvis ki Ruh: awareness ki soch Claude Agent SDK par (yaadash parhti / likhti hai).
  // Shuru karna access maangta hai (engine aur chabi chalti hai); rokna hamesha khula.
  ipcMain.handle('voice-beta:soul-think', withManager((mgr, args) => mgr.soulThink(args), { needsAccess: true }));
  ipcMain.handle('voice-beta:soul-stop', withManager((mgr, args) => mgr.soulStop(args)));

  // Settings ki "Reminders" fehrist: Claude Code harness ki apni file, sirf PARHNA
  // (services/voice-reminders.js). Engine chal raha ho ya nahi — file disk par hai.
  ipcMain.handle('voice-beta:reminders', () => readReminders());
}

module.exports = { registerVoiceBetaHandlers };
