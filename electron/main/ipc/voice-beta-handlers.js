'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// voice-beta:* channels of Jarvis Voice. Channels that start work or touch keys need the app's
// access (not behind Face Lock, signed in); channels that stop, read or report never do, so a
// conversation can always be ended. An approval only counts with a real user gesture.

const electron = require('electron');
const V = require('./validate');
const { voiceBetaArgs } = require('./channel-checks');
const { named } = require('../../services/assistant-name');

const NOT_READY = Object.freeze({ ok: false, code: 'not_ready', message: 'Voice Beta manager not initialised' });
const NO_ACCESS = Object.freeze({ ok: false, code: 'no_access' });

// index.js requires this file too, so it is looked up only when needed.
const identityService = () => require('./index').getIdentityService();

function mayAct(mgr) {
  try { return mgr.isAllowed() === true; } catch { return false; }
}

// R3-SEC-2: asking switched off. With "Ask first" chosen, a script in the page cannot say yes to a question
// (approval-gesture.js), but it could save `approvals: 'full-trust'` (or switch "Ask before irreversible
// actions" off) and there would be no question left to answer. Those two changes, and only those, need a
// yes in main's own question (services/own-question.js). Asking more, and every other setting, do not.
const LOOSER_WORDS = {
  en: {
    approvals_full_trust: { message: 'Let Jarvis act without asking?', detail: 'In Full trust Jarvis runs commands, changes files and uses your apps without asking first. It still asks before it sends data off this PC and after it has read outside content.', yes: 'Use Full trust' },
    approvals_irreversible_off: { message: 'Stop asking before actions that cannot be undone?', detail: 'Jarvis will no longer ask before it deletes, overwrites or sends something for good.', yes: 'Stop asking' },
    cancel: 'Cancel',
    refused: 'Not changed. Jarvis asks for a yes in its own window before it stops asking.',
  },
  bn: {
    approvals_full_trust: { message: 'Jarvis কি জিজ্ঞেস না করেই কাজ করবে?', detail: 'Full trust-এ Jarvis আগে জিজ্ঞেস না করে কমান্ড চালায়, ফাইল বদলায় আর আপনার অ্যাপ ব্যবহার করে। এই পিসি থেকে ডেটা বাইরে পাঠানোর আগে আর বাইরের লেখা পড়ার পরে সে তবুও জিজ্ঞেস করে।', yes: 'Full trust চালু করুন' },
    approvals_irreversible_off: { message: 'যে কাজ ফেরানো যায় না তার আগে জিজ্ঞেস করা বন্ধ করবেন?', detail: 'কিছু চিরতরে মোছা, ওপরে লেখা বা পাঠানোর আগে Jarvis আর জিজ্ঞেস করবে না।', yes: 'জিজ্ঞেস করা বন্ধ করুন' },
    cancel: 'বাতিল',
    refused: 'বদলানো হয়নি। জিজ্ঞেস করা বন্ধ করার আগে Jarvis নিজের উইন্ডোতে আপনার হ্যাঁ চায়।',
  },
};

/** Which of the two the save would loosen ('' = neither). What cannot be read counts as asking. */
function looserChange(mgr, args) {
  const wantsTrust = args.approvals === 'full-trust';
  const wantsNoAsk = args.askBeforeIrreversible === false;
  if (!wantsTrust && !wantsNoAsk) return '';
  let now = null;
  try { now = mgr.getConfig(); } catch { now = null; }
  const config = now && typeof now === 'object' ? now : {};
  if (wantsTrust && config.approvals !== 'full-trust') return 'approvals_full_trust';
  if (wantsNoAsk && config.askBeforeIrreversible !== false) return 'approvals_irreversible_off';
  return '';
}

async function saveSettings(mgr, args, { getOwnQuestion, getLanguage } = {}) {
  const looser = looserChange(mgr, args);
  if (looser) {
    let language = 'en';
    try { language = typeof getLanguage === 'function' && getLanguage() === 'bn' ? 'bn' : 'en'; } catch { language = 'en'; }
    const words = LOOSER_WORDS[language];
    let question = null;
    try { question = typeof getOwnQuestion === 'function' ? getOwnQuestion() : null; } catch { question = null; }
    let yes = false;
    try { yes = typeof question === 'function' && (await question({ what: looser, message: named(words[looser].message), detail: named(words[looser].detail), yes: words[looser].yes, cancel: words.cancel })) === true; } catch { yes = false; }
    if (!yes) {
      try { require('../../services/security-log').recordRisk('approval', { what: `${looser}_not_confirmed` }); } catch { /* the log is best effort */ }
      return { ok: false, code: 'not_confirmed', message: named(words.refused) };
    }
  }
  const write = async () => {
    const reply = await mgr.saveConfig(args);
    if (reply && reply.ok === false) return reply;
    if (mgr.configPath) {
      const written = await require('../../services/key-store').flush(mgr.configPath);
      if (written === false) return { ok: false, code: 'save_failed' };
    }
    return reply;
  };
  // A loosening they confirmed and that was saved is written to the security log, as a refused one is:
  // the log then shows when asking was switched off, not only the times it was turned down.
  const noted = (reply) => {
    if (looser && reply && reply.ok !== false) {
      try { require('../../services/security-log').recordRisk('approval', { what: `${looser}_confirmed` }); } catch { /* the log is best effort */ }
    }
    return reply;
  };
  const gate = require('../../services/identity/ipc-gate');
  if (!gate.touchesKeys(args)) return noted(await write());
  return noted(await gate.guardCall({ getService: identityService, action: 'credentials', name: 'voice-beta:save-config' }, write));
}

async function answerApproval(mgr, args, event) {
  const { shared } = require('../../services/approval-gesture');
  const id = String(args.id || '');
  if (args.approved !== true) {
    try { shared.forget(id); } catch { /* nothing to forget */ }
    return mgr.answerApproval({ id, approved: false });
  }
  // A real click or key, and not one the engine's own screen hands made (approval-gesture.js).
  let taken = { ok: false, code: 'no_gesture' };
  try { taken = await shared.takeHumanApproval(id, event?.sender, () => mgr.syntheticInputAge()); } catch { taken = { ok: false, code: 'no_gesture' }; }
  if (taken && taken.ok === true) return mgr.answerApproval({ id, approved: true });

  const synthetic = Boolean(taken) && taken.code === 'synthetic_input';
  console.warn(synthetic ? '[VoiceBeta] approval during screen-hands input was turned into No' : '[VoiceBeta] approval without a user gesture was turned into No');
  try {
    require('../../services/security-log').recordRisk('approval', { what: synthetic ? 'approve_during_synthetic_input' : 'approve_without_gesture' });
  } catch { /* the log is best effort */ }
  const answer = await mgr.answerApproval({ id, approved: false });
  return { ...(answer && typeof answer === 'object' ? answer : {}), ok: false, code: synthetic ? 'synthetic_input' : 'no_gesture' };
}

function registerVoiceBetaHandlers({ getVoiceBetaManager, getOwnQuestion, getLanguage } = {}) {
  const manager = () => (typeof getVoiceBetaManager === 'function' ? getVoiceBetaManager() : null);

  // `channel` is the name the check table knows; `gated` asks for the app's access first.
  const route = (channel, gated, run) => async (event, raw) => {
    let args;
    try {
      args = voiceBetaArgs(channel, raw) || {};
    } catch (err) {
      if (err instanceof V.ValidationError) {
        return { ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` };
      }
      throw err;
    }
    const mgr = manager();
    if (!mgr) return { ...NOT_READY };
    if (gated && !mayAct(mgr)) return { ...NO_ACCESS };
    return run(mgr, args, event);
  };

  const { ipcMain } = electron;
  ipcMain.handle('voice-beta:get-config', route('voice-beta:get-config', false, (m) => m.getConfig()));
  ipcMain.handle('voice-beta:status', route('voice-beta:status', false, (m) => m.getStatus()));
  ipcMain.handle('voice-beta:save-config', route('voice-beta:save-config', true, (m, a) => saveSettings(m, a, { getOwnQuestion, getLanguage })));
  ipcMain.handle('voice-beta:check-provider', route('voice-beta:check-provider', true, (m, a) => m.checkProvider(a)));
  ipcMain.handle('voice-beta:ollama-models', route('voice-beta:ollama-models', true, (m, a) => m.ollamaModels(a)));
  ipcMain.handle('voice-beta:start', route('voice-beta:start', true, (m, a) => m.start(a)));
  ipcMain.handle('voice-beta:web-search', route('voice-beta:web-search', true, (m, a) => m.webSearch(a)));
  ipcMain.handle('voice-beta:stage-files', route('voice-beta:stage-files', true, (m, a) => m.stageFiles(a)));
  ipcMain.handle('voice-beta:hangup', route('voice-beta:hangup', false, (m) => m.hangup()));
  ipcMain.handle('voice-beta:live', route('voice-beta:live', false, (m, a) => m.setLive(a)));
  ipcMain.handle('voice-beta:work-task', route('voice-beta:work-task', true, (m, a) => m.workTask(a)));
  ipcMain.handle('voice-beta:work-warm', route('voice-beta:work-warm', true, (m) => m.workWarm()));
  ipcMain.handle('voice-beta:work-idle', route('voice-beta:work-idle', false, (m) => m.workIdle()));
  ipcMain.handle('voice-beta:work-stop', route('voice-beta:work-stop', false, (m, a) => m.workStop(a)));
  ipcMain.handle('voice-beta:work-status', route('voice-beta:work-status', false, (m, a) => m.workStatus(a)));
  ipcMain.handle('voice-beta:tasks', route('voice-beta:tasks', false, (m, a) => m.tasksCommand(a)));
  ipcMain.handle('voice-beta:usage', route('voice-beta:usage', false, (m, a) => m.usage(a)));
  ipcMain.handle('voice-beta:token-use', route('voice-beta:token-use', false, (m) => m.tokenUse()));
  ipcMain.handle('voice-beta:visual-run', route('voice-beta:visual-run', true, (m, a) => m.visualRun(a)));
  ipcMain.handle('voice-beta:visual-stop', route('voice-beta:visual-stop', false, (m, a) => m.visualStop(a)));
  ipcMain.handle('voice-beta:world-run', route('voice-beta:world-run', true, (m, a) => m.worldRun(a)));
  ipcMain.handle('voice-beta:world-stop', route('voice-beta:world-stop', false, (m, a) => m.worldStop(a)));
  ipcMain.handle('voice-beta:soul-think', route('voice-beta:soul-think', true, (m, a) => m.soulThink(a)));
  ipcMain.handle('voice-beta:soul-stop', route('voice-beta:soul-stop', false, (m, a) => m.soulStop(a)));
  // An ordinary Stop: the questions asked for the tools the page runs are answered no (never held, never gated).
  ipcMain.handle('voice-beta:turn-stop', route('voice-beta:turn-stop', false, (m, a) => m.stopPageTurn({ phase: a.phase })));
  ipcMain.handle('voice-beta:approve-answer', route('voice-beta:approve-answer', false, answerApproval));
  ipcMain.handle('voice-beta:reminders', async () => {
    const found = await require('../../services/voice-reminders').readReminders();
    if (found && found.ok === false) return { ok: false, code: found.code || 'unreadable' };
    return { ok: true, items: Array.isArray(found?.items) ? found.items : [] };
  });
}

module.exports = { registerVoiceBetaHandlers };
