'use strict';
// People: quick commands (volume, media keys, a fixed list of sites and apps: services/quick-actions.js)
// are done without the brain, so the engine's question before a tool call never sees them. Main asks
// the identity service here before `quick:run` runs one (review finding voice-14).
//
//   engine agent_service.py ──stdout {"event": "identity_quick", origin, stretches, call}──> note()
//   page quick tool ──quick:run {action, id}──> check() ──answerToolAsync──> identity service
//   engine, once the page answered ──stdout {"event": "identity_quick", done: true, call}──> note()
//
// A spoken quick command is judged by the stretches of speech behind its line (the engine sends them
// just before it asks the page to run the command, and closes the note once the page answered);
// anything else (a line typed into the chat box) is judged as typed: the person at the screen.
// People off: nothing is asked and nothing changes. In the "log" stage the question is asked (so it
// is recorded) and nothing is refused.
//
// Known limit: `quick:run` does not say whether the page ran it for the engine's call or for the
// chat box (src/renderer/services/tools/quick.ts passes no id). A command typed in the same fraction
// of a second as an open engine call takes that call's note. Closing it needs the engine's call id
// passed through quick.ts to quick:run.

const { clean } = require('./shared');
const { stretchPair } = require('./identity');

// An open note counts at most this long, even if its closing note is lost (first value).
const CONTEXT_MS = 6 * 1000;
// While a voice conversation is live, a quick command with no note waits this long for one (the
// note comes on stdout, the command through the page: the note almost always wins). First value.
const NOTE_WAIT_MS = 300;
const NOTE_POLL_MS = 25;

/** Sites that open a signed-in account of the person whose PC it is (mail, chats, social, paid). */
const ACCOUNT_SITES = new Set(['gmail', 'facebook', 'whatsapp', 'github', 'chatgpt', 'netflix', 'linkedin', 'x', 'instagram']);

/** HS-06 (23 Dec 2026): quick commands that open a terminal (cmd, PowerShell, "terminal kholo"). */
function opensTerminal(input) {
  return Boolean(input && input.action === 'open_app' && String(input.id || '') === 'terminal');
}

/** The kind of action (electron/services/identity/roles.js) one quick command is. */
function quickKind(input) {
  if (input && input.action === 'open_site' && ACCOUNT_SITES.has(String(input.id || ''))) return 'personal_accounts';
  return 'everyday';
}

/** A refusal word for the page, from the identity service's answer. */
function refusalCode(answer) {
  if (answer.effect === 'prove') return 'prove_first';
  if (answer.reason === 'speaker_unclear' || answer.reason === 'store_fault') return answer.reason;
  if (answer.effect === 'confirm') return 'confirm_needed';
  return 'not_allowed';
}

/**
 * @param {object} o
 * @param {() => any} o.getService      the identity service (answerToolAsync / answerTool, gateState)
 * @param {() => boolean} [o.isTalking] a voice conversation is live
 * @param {() => number} [o.now]
 * @param {(ms: number) => Promise<void>} [o.sleep]
 * @param {(ask: { summary: string }) => Promise<boolean>} [o.askUser]  the approval banner (HS-06); none = no
 */
function createQuickGate({ getService, isTalking = () => false, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console, askUser = null } = {}) {
  let pending = null;

  // The engine's note counts only while its page call is open: it is sent just before the engine
  // asks the page (`quick_command`) and closed by `{ done: true }` once the page answered, whether
  // the line was a quick command or not. A spoken line that was no quick command therefore leaves
  // nothing behind for a command typed into the chat box afterwards (D3).
  function note(context) {
    if (context && context.done === true) {
      if (pending && (!context.call || !pending.call || pending.call === context.call)) pending = null;
      return;
    }
    const origin = context && ['spoken', 'typed', 'scheduled'].includes(context.origin) ? context.origin : 'spoken';
    const call = context && typeof context.call === 'string' ? context.call : '';
    pending = { origin, stretches: origin === 'spoken' ? stretchPair(context && context.stretches) : null, call, at: now() };
  }

  /** A new engine run: a note of the old one is never used. */
  function reset() { pending = null; }

  function take() {
    const got = pending;
    pending = null;
    return got && now() - got.at <= CONTEXT_MS ? got : null;
  }

  async function waitForNote() {
    let got = take();
    if (got) return got;
    let talking = false;
    try { talking = Boolean(isTalking()); } catch { talking = false; }
    if (!talking) return null;
    for (let waited = 0; waited < NOTE_WAIT_MS && !got; waited += NOTE_POLL_MS) {
      await sleep(NOTE_POLL_MS);
      got = take();
    }
    return got;
  }

  /** Resolves { ok: true } or { ok: false, code }. Never throws. */
  async function check(input) {
    let svc = null;
    try { svc = typeof getService === 'function' ? getService() : null; } catch { svc = null; }
    if (!svc) return { ok: true };
    let stage = null;
    try { stage = typeof svc.gateState === 'function' ? svc.gateState() : null; } catch { stage = null; }
    if (!stage || typeof stage.enabled !== 'boolean') {
      try { stage = { enabled: svc.isEnabled() === true, mode: svc.policyMode() }; } catch { stage = null; }
    }
    if (!stage) {
      // Nothing can say whether People is on: a broken service never makes People-off refuse.
      try { log?.warn?.('[Identity] quick command: the rules stage could not be read; let through'); } catch { /* */ }
      return { ok: true };
    }
    if (!stage.enabled) return { ok: true }; // People off: no question at all
    const enforced = stage.mode === 'enforce';
    const context = await waitForNote();
    const kind = quickKind(input);
    const spoken = Boolean(context && context.origin === 'spoken');
    const ask = {
      action: kind,
      actions: [kind],
      channel: spoken ? 'voice' : 'typed',
      origin: spoken ? 'spoken' : 'typed',
      tool: `quick_command:${clean(input && input.action, 12)}:${clean(input && input.id, 24)}`.slice(0, 80),
      stretches: spoken ? context.stretches : null,
      who: '',
    };
    let answer = null;
    try {
      answer = typeof svc.answerToolAsync === 'function' ? await svc.answerToolAsync(ask) : svc.answerTool(ask);
    } catch (err) {
      try { log?.warn?.('[Identity] quick command: the rules could not be asked:', err?.message || err); } catch { /* */ }
      return enforced ? { ok: false, code: 'store_fault' } : { ok: true };
    }
    if (!answer || typeof answer !== 'object' || typeof answer.effect !== 'string') return enforced ? { ok: false, code: 'store_fault' } : { ok: true };
    // Binding when the answer says so or the stage read above is "enforce" (the stricter of the two).
    const binding = answer.mode === 'enforce' || enforced;
    if (binding && answer.effect !== 'allow') return { ok: false, code: refusalCode(answer) };
    // HS-06: a terminal runs any command. With the rules enforced, only the Owner opens one at once; any
    // other person may after a yes on the approval banner; a guest was refused just above (talk only).
    if (binding && opensTerminal(input)) return terminalCheck(svc, answer);
    return { ok: true };
  }

  async function terminalCheck(svc, answer) {
    let role = '';
    try { role = typeof svc.roleOf === 'function' ? String(svc.roleOf(answer.who) || '') : ''; } catch { role = ''; }
    if (role === 'owner') return { ok: true };
    if (!role || role === 'guest') return { ok: false, code: answer.who ? 'not_allowed' : 'prove_first' };
    if (typeof askUser !== 'function') return { ok: false, code: 'confirm_needed' };
    let yes = false;
    try { yes = (await askUser({ summary: 'Open a terminal window? Commands typed there run on this PC.', timeoutSecs: 60 })) === true; } catch { yes = false; }
    return yes ? { ok: true } : { ok: false, code: 'declined' };
  }

  return { note, reset, check, quickKind };
}

module.exports = { createQuickGate, quickKind, opensTerminal, ACCOUNT_SITES, CONTEXT_MS, NOTE_WAIT_MS };
