'use strict';
/**
 * User-added MCP connectors (B1, electron/services/mcp/connectors.js): Settings → Connectors.
 *
 *   connectors:list                                 → { ok, connectors, max, secureStorage }
 *   connectors:preview { draft }                    → { ok, kind, commandLine?, resolved?, found?, url?, host?, remote? }
 *   connectors:add     { draft, confirmLine? }      → { ok, connector, test }
 *   connectors:set     { id, enabled?, policy?, name? } → { ok, connector }
 *   connectors:remove  { id }                       → { ok }
 *   connectors:test    { id }                       → { ok, status, tools } | { ok:false, code:'test_failed', message, status }
 *   connectors:busy                                 → { ok, busy: [{ id, name, remote, host }] }
 *   event connectors:event  { type:'busy', id, name, remote, host, running } | { type:'changed' }
 *
 * Codes: locked (Face Lock on or signed out: nothing is shown, run or changed), bad_request, and
 * the service's own (bad_name, bad_command, refused, not_confirmed, no_secure_storage, …).
 * A draft's token and secret values go to the key store; no answer ever carries them back.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createConnectors } = require('../../services/mcp/connectors');
const { objectArg, stringArg, boolArg, enumArg, guard, ValidationError } = require('./validate');
const { named } = require('../../services/assistant-name');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const failed = () => ({ ok: false, code: 'failed', message: 'Connectors could not be read or saved.' });
const ID = /^[0-9a-f]{6}$/;
// R3-SEC-3: a program added as a connector is started at once (its test) and again whenever its tools are
// used. The page's `confirmLine` only echoes the command line back, and a script in the page can echo it
// too, so the yes is main's own question (services/own-question.js) with the whole command line in it.
// One that is too long to show whole is refused: a yes to a line shown in part is no yes.
const MAX_SHOWN_LINE = 2000;
// R3-SEC-5: the permission choice, strictest first. A looser one (tools that run with no question) is
// main's own question too, when a connector is added with it and when an added one is switched to it.
const POLICY_RANK = { ask: 0, reads: 1, all: 2 };
const rank = (policy) => POLICY_RANK[policy] ?? 0;
const PROGRAM_WORDS = {
  en: {
    message: 'Add this program as a connector?', line: 'Jarvis will start it now, and again whenever its tools are used:', at: 'Program:', vars: 'Variables set for it:', yes: 'Add and start it', cancel: 'Cancel',
    refused: 'Not added. Jarvis asks for a yes in its own window before it starts a program.',
    tooLong: 'This command line is too long to show whole in the confirmation. Shorten it (for example put the options in a file the server reads).',
    policyMessage: 'Let this connector\'s tools run without asking?',
    reads: 'Its tools that only read will run without asking you first.',
    all: 'All of its tools, also those that change or send things, will run without asking you first.',
    policyYes: 'Allow', policyRefused: 'Not changed. Jarvis asks for a yes in its own window before a connector may run without asking.',
  },
  bn: {
    message: 'এই প্রোগ্রামটি কানেক্টর হিসেবে যোগ করবেন?', line: 'Jarvis এটি এখনই চালু করবে, আর এর টুল ব্যবহার হলেই আবার চালু করবে:', at: 'প্রোগ্রাম:', vars: 'এর জন্য সেট করা ভ্যারিয়েবল:', yes: 'যোগ করে চালু করুন', cancel: 'বাতিল',
    refused: 'যোগ করা হয়নি। কোনো প্রোগ্রাম চালু করার আগে Jarvis নিজের উইন্ডোতে আপনার হ্যাঁ চায়।',
    tooLong: 'এই কমান্ড লাইনটি নিশ্চিত করার বাক্সে পুরোটা দেখানোর পক্ষে বেশি লম্বা। ছোট করুন (যেমন অপশনগুলো সার্ভার যে ফাইল পড়ে তাতে রাখুন)।',
    policyMessage: 'এই কানেক্টরের টুলগুলো না জিজ্ঞেস করে চলতে দেবেন?',
    reads: 'এর যে টুলগুলো শুধু পড়ে, সেগুলো আপনাকে আগে না জিজ্ঞেস করে চলবে।',
    all: 'এর সব টুল, যেগুলো কিছু বদলায় বা পাঠায় সেগুলোও, আপনাকে আগে না জিজ্ঞেস করে চলবে।',
    policyYes: 'অনুমতি দিন', policyRefused: 'বদলানো হয়নি। কোনো কানেক্টর না জিজ্ঞেস করে চলার আগে Jarvis নিজের উইন্ডোতে আপনার হ্যাঁ চায়।',
  },
};

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore
 * @param {() => boolean} [o.isLocked]  main's heldOrLocked
 * @param {() => import('electron').BrowserWindow | null} [o.getWindow]
 * @param {(ask: object) => Promise<boolean>} [o.ownQuestion]  main's own yes / no question (services/own-question.js);
 *        without it no program is added (R3-SEC-3)
 * @param {() => string} [o.getLanguage]  'bn' = the question in Bangla
 */
function registerConnectors({ userDataDir, keyStore, isLocked, getWindow, ownQuestion = null, getLanguage, ipcMain = electronIpcMain, service = null, log = console, ...rest } = {}) {
  let recordRisk = null;
  try { ({ recordRisk } = require('../../services/security-log')); } catch { /* no log in this build */ }
  const connectors = service || createConnectors({
    userDataDir,
    keyStore,
    isLocked,
    recordRisk,
    // One command check for app and engine: the engine's own policy, the stricter verdict wins (F3).
    checkCommand: require('../../services/engine-policy').createEnginePolicy({ log }).check,
    emit: (event) => {
      const win = typeof getWindow === 'function' ? getWindow() : null;
      if (win && !win.isDestroyed?.()) win.webContents?.send?.('connectors:event', event);
    },
    log,
    ...rest,
  });

  const draftArg = (raw) => {
    const d = objectArg(raw, { field: 'draft', optional: false, depth: 3 });
    // Shapes only; the service checks the meaning (names, URL rules, command policy).
    enumArg(d.kind, ['local', 'remote'], { field: 'draft.kind' });
    stringArg(d.name, { field: 'draft.name', max: 200 });
    if (d.kind === 'local') {
      stringArg(d.command, { field: 'draft.command', max: 300 });
      if (d.args !== undefined && (!Array.isArray(d.args) || d.args.length > 60 || d.args.some((a) => typeof a !== 'string' || a.length > 2000))) throw new ValidationError('bad_args', 'draft.args');
      if (d.env !== undefined && (!Array.isArray(d.env) || d.env.length > 60)) throw new ValidationError('bad_env', 'draft.env');
    } else {
      stringArg(d.url, { field: 'draft.url', max: 2100 });
      stringArg(d.token, { field: 'draft.token', max: 8200, optional: true });
      stringArg(d.tokenHeader, { field: 'draft.tokenHeader', max: 80, optional: true });
    }
    if (d.policy !== undefined) enumArg(d.policy, ['ask', 'reads', 'all'], { field: 'draft.policy' });
    return d;
  };
  const idArg = (args) => stringArg(args.id, { field: 'id', max: 6, pattern: ID });
  const onError = (err) => { log.warn?.('[connectors] failed:', err?.code || err?.name || 'error'); return failed(); };
  const safely = (fn) => guard(fn, bad, onError);

  // Remediation S02: the token is written to the key store in the background; the answer to an
  // add or remove waits until it is on disk, and fails when it is not.
  const secretsFile = userDataDir ? require('path').join(String(userDataDir), 'connectors-secrets.json') : '';
  const durable = async (outOrPromise) => {
    const out = await outOrPromise;
    if (!out || out.ok === false || !secretsFile || typeof keyStore?.flush !== 'function') return out;
    return (await keyStore.flush(secretsFile)) === false ? failed() : out;
  };

  const wordsNow = () => {
    try { return PROGRAM_WORDS[typeof getLanguage === 'function' && getLanguage() === 'bn' ? 'bn' : 'en']; } catch { return PROGRAM_WORDS.en; }
  };
  // Main's own question; no question to ask with, or a fault in it, is a no.
  const asks = async (question) => {
    try { return typeof ownQuestion === 'function' && (await ownQuestion(question)) === true; } catch { return false; }
  };
  const refusal = (what, message) => {
    try { recordRisk?.('connector', { what }); } catch { /* the log is best effort */ }
    return { ok: false, code: 'not_confirmed', message: named(message) };
  };
  // What they confirmed in main's own question and the service then did: written down like a refusal is.
  // Only the kind of thing and the choice ('reads' / 'all'); never a name, a command line or an address.
  const confirmed = async (what, policy, doing) => {
    const out = await doing;
    if (what && out && out.ok === true) {
      try { recordRisk?.('connector', { what, ...(policy ? { policy } : null) }); } catch { /* the log is best effort */ }
    }
    return out;
  };

  ipcMain.handle('connectors:list', safely(() => connectors.list()));
  ipcMain.handle('connectors:preview', safely((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 4 });
    return connectors.preview(draftArg(args.draft));
  }));
  ipcMain.handle('connectors:add', safely(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 4 });
    const draft = draftArg(args.draft);
    const confirmLine = stringArg(args.confirmLine, { field: 'confirmLine', max: 70000, optional: true });
    const words = wordsNow();
    const loose = rank(draft.policy) > 0 ? words[draft.policy] : '';
    const asked = draft.kind === 'local' ? 'program_confirmed' : loose ? 'policy_confirmed' : '';
    if (draft.kind === 'local') {
      // The service's own look first: a locked app or a refused command answers as before, with no question.
      const shown = await connectors.preview(draft);
      if (!shown || shown.ok !== true) return shown || failed();
      const line = String(shown.commandLine || '');
      if (!line || line.length > MAX_SHOWN_LINE) return { ok: false, code: 'too_long_to_confirm', message: words.tooLong };
      // Variables can change what the program runs (a loader option, a search path): their names are shown.
      const vars = (Array.isArray(shown.envNames) ? shown.envNames : []).map((n) => String(n)).join(', ');
      if (vars.length > MAX_SHOWN_LINE) return { ok: false, code: 'too_long_to_confirm', message: words.tooLong };
      const detail = [named(words.line), line, ...(shown.resolved ? ['', `${words.at} ${shown.resolved}`] : []), ...(vars ? ['', `${words.vars} ${vars}`] : []), ...(loose ? ['', loose] : [])].join('\n');
      if (!(await asks({ what: 'connector_program', message: words.message, detail, yes: words.yes, cancel: words.cancel }))) {
        return refusal('program_not_confirmed', words.refused);
      }
    } else if (loose) {
      const shown = await connectors.preview(draft);
      if (!shown || shown.ok !== true) return shown || failed();
      const detail = [String(draft.name || '').slice(0, 200), String(shown.url || draft.url || '').slice(0, MAX_SHOWN_LINE), '', loose].join('\n');
      if (!(await asks({ what: 'connector_policy', message: words.policyMessage, detail, yes: words.policyYes, cancel: words.cancel }))) {
        return refusal('policy_not_confirmed', words.policyRefused);
      }
    }
    return confirmed(asked, loose ? draft.policy : '', durable(connectors.add(draft, { confirmLine })));
  }));
  ipcMain.handle('connectors:set', safely(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const id = idArg(args);
    const patch = {};
    if (args.enabled !== undefined) patch.enabled = boolArg(args.enabled, { field: 'enabled' });
    if (args.policy !== undefined) patch.policy = enumArg(args.policy, ['ask', 'reads', 'all'], { field: 'policy' });
    if (args.name !== undefined) patch.name = stringArg(args.name, { field: 'name', max: 200 });
    let asked = '';
    if (patch.policy !== undefined && rank(patch.policy) > 0) {
      // Looser than it is now? A list that cannot be read (locked) or has no such connector is the service's answer.
      const listed = await connectors.list();
      const now = listed && listed.ok === true && Array.isArray(listed.connectors) ? listed.connectors.find((c) => c && c.id === id) : null;
      if (now && rank(patch.policy) > rank(now.policy)) {
        const words = wordsNow();
        const detail = [String(now.name || '').slice(0, 200), String(now.kind === 'local' ? now.commandLine || '' : now.url || '').slice(0, MAX_SHOWN_LINE), '', words[patch.policy]].join('\n');
        if (!(await asks({ what: 'connector_policy', message: words.policyMessage, detail, yes: words.policyYes, cancel: words.cancel }))) {
          return refusal('policy_not_confirmed', words.policyRefused);
        }
        asked = 'policy_confirmed';
      }
    }
    return confirmed(asked, asked ? patch.policy : '', connectors.set(id, patch));
  }));
  ipcMain.handle('connectors:remove', safely((_e, raw) => durable(connectors.remove(idArg(objectArg(raw, { optional: false, depth: 1 }))))));
  ipcMain.handle('connectors:test', safely((_e, raw) => connectors.test(idArg(objectArg(raw, { optional: false, depth: 1 })))));
  ipcMain.handle('connectors:busy', safely(() => ({ ok: true, busy: connectors.busyNow() })));
  return connectors;
}

module.exports = { registerConnectors };
