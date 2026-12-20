'use strict';
/**
 * Plan R6 "Teach by showing" (docs/ROAMIES_IDEAS_PLAN.md): the recorder in the main process.
 * (Idea seen in the Roamies README only; no code or assets taken. Written fresh for this project.)
 *
 * Flow
 *   start()     the user presses Start in Settings › Teach by showing. The recording sign (a red dot
 *               and a timer) goes up on the overlay FIRST (computer-overlay.js showRecording), and the
 *               recorder waits until the HUD process itself answers that the sign is on screen. When it
 *               cannot be shown, or no answer comes within SIGN_WAIT_MS (a HUD slow to start or hung),
 *               nothing is recorded. Only then does the helper (jarvis-voice/teach_watch.py) start with
 *               the engine's Python: passive input hooks + UI Automation reads, nothing else.
 *   stop()      Stop in Settings, Ctrl+Alt+Esc (the emergency stop, held while recording), the time
 *               limit, the Face Lock locking, or the sign's process going away. What was recorded is
 *               kept as a draft on this PC (<userData>/teach-recordings/<id>.json).
 *   draft(id)   the steps for the page, typed text masked (draft.js draftView); reveal(id, i) one text
 *   approve()   the user's own "Save as skill" in the page, then a confirmation in the app's own dialog
 *               (main process: the page cannot press it). The skill is written through the skills
 *               library's own save (same checks as a skill the user writes) and the recording is
 *               deleted (owner default of 19 Dec 2026: deleted once its skill is approved).
 *   discard()   deletes the recording.
 *
 * Rules
 *   - Off by default: `enabled` in <userData>/teach.json. Turning it off stops a recording.
 *   - Windows only for now (the overlay sign and the hooks): `available()` (platform supports).
 *   - Never while Face Lock is locked. One recording at a time; at most MAX_DRAFTS drafts waiting.
 *   - Recordings stay on this PC and never go to a model; the page never sees a typed text unless the
 *     user presses Show for that step. They are plain JSON in the app's data folder, not encrypted.
 *   - The skill replays only through the desktop agent's workflow path (draft.js): approvals, screen
 *     checks, the rule table and the emergency stop all apply.
 *
 * Limits are first values, not measured: MAX_RECORD_MS, MAX_DRAFTS, STOP_WAIT_MS, READY_WAIT_MS,
 * SIGN_WAIT_MS.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const draft = require('./draft');

const SETTINGS_FILE = 'teach.json';
const DIR = 'teach-recordings';
const MAX_RECORD_MS = 10 * 60 * 1000;
const MAX_DRAFTS = 5;
const STOP_WAIT_MS = 4000;
const READY_WAIT_MS = 15000;
const SIGN_WAIT_MS = 10000;   // the HUD's "the sign is on screen" answer must come within this
const ID_RE = /^[0-9a-f]{16}$/;
const VERSION = 1;

const fail = (code, extra = {}) => ({ ok: false, code, ...extra });

function readPrefs(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return { enabled: data?.enabled === true };
  } catch {
    return { enabled: false };
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** The real helper: jarvis-voice/teach_watch.py with the engine's own Python (voice-runtime.js). */
function spawnRealHelper({ appPid, maxSeconds, userDataDir }) {
  const { spawn } = require('child_process');
  const runtime = require('../voice-runtime').describeRuntime();
  if (!runtime.ok) throw Object.assign(new Error(runtime.missing.join(' ')), { code: 'runtime_missing' });
  const { engineLaunch } = require('../voice-beta/shared');
  const launch = engineLaunch({ runtime, userDataDir, baseEnv: process.env, token: '', parentPid: appPid, logPath: '' });
  const env = { ...launch.env, JARVIS_TEACH_APP_PID: String(appPid), JARVIS_TEACH_MAX_S: String(Math.ceil(maxSeconds)) };
  delete env.JARVIS_VOICE_TOKEN;
  delete env.JARVIS_VOICE_LOG;
  const script = path.join(path.dirname(runtime.server), 'teach_watch.py');
  return spawn(runtime.python, [...(launch.shipped ? ['-B'] : []), script], {
    cwd: userDataDir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => boolean} [o.available]          can this system record (Windows: overlay + hooks)
 * @param {(opts: object) => import('child_process').ChildProcess} [o.spawnHelper]
 * @param {{ showRecording: (rec: object, timeoutMs: number) => Promise<boolean>, setRecording: (rec: object|null) => boolean, onRecordingLost?: Function }} [o.overlay]
 * @param {{ hold: Function, release: Function }} [o.emergencyStop]
 * @param {() => object} [o.getLibrary]           the skills library (library.js SkillsLibrary)
 * @param {(info: object) => Promise<boolean>} [o.confirm]   the app's own dialog before a skill is saved
 * @param {() => boolean} [o.isLocked]
 * @param {(payload: object) => void} [o.notify]  'teach:event' to the page
 * @param {(fields: object) => void} [o.record]    one security-log line per start, stop, save, discard
 * @param {(pid: number) => void} [o.killTree]
 */
function createTeachRecorder({
  userDataDir, available = () => false, spawnHelper = spawnRealHelper, overlay = null, emergencyStop = null,
  getLibrary = null, confirm = async () => false, isLocked = () => false, notify = () => {}, record = null,
  killTree = null, now = () => Date.now(), log = console, maxRecordMs = MAX_RECORD_MS, appPid = process.pid,
  signWaitMs = SIGN_WAIT_MS,
} = {}) {
  const settingsFile = path.join(userDataDir || '.', SETTINGS_FILE);
  const dir = path.join(userDataDir || '.', DIR);
  let prefs = readPrefs(settingsFile);
  let active = null;   // { id, child, startedAt, steps, ready, result, fatal, timers, done: Promise }
  let pending = null;  // { startedAt, cancelled } while start() waits for the sign; nothing records yet
  const write = (fields) => {
    try { (record || ((f) => require('../security-log').recordRisk('teach', f)))(fields); } catch { /* a lost line never blocks */ }
  };
  const tell = (payload) => { try { notify(payload); } catch { /* the page is optional */ } };

  if (overlay) overlay.onRecordingLost = () => { if (active || pending) void stop('sign_lost'); };

  // ── drafts on disk ──────────────────────────────────────────────────────
  const fileOf = (id) => (ID_RE.test(String(id || '')) ? path.join(dir, `${id}.json`) : null);

  function readRecording(id) {
    const file = fileOf(id);
    if (!file) return null;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const clean = draft.cleanRecording(data);
      return clean ? { id, startedAt: Number(data.startedAt) || 0, endedAt: Number(data.endedAt) || 0, ...clean } : null;
    } catch {
      return null;
    }
  }

  function drafts() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    return names
      .filter((n) => /^[0-9a-f]{16}\.json$/.test(n))
      .map((n) => readRecording(n.slice(0, 16)))
      .filter(Boolean)
      .map((r) => ({ id: r.id, startedAt: r.startedAt, endedAt: r.endedAt, steps: r.steps.length }))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  function remove(id) {
    const file = fileOf(id);
    if (!file) return false;
    try { fs.rmSync(file, { force: true }); return !fs.existsSync(file); } catch { return false; }
  }

  // ── state ───────────────────────────────────────────────────────────────
  function state() {
    return {
      enabled: prefs.enabled,
      available: Boolean(available()),
      recording: active ? { startedAt: active.startedAt, steps: active.steps, ready: active.ready }
        : pending ? { startedAt: pending.startedAt, steps: 0, ready: false } : null,
      drafts: drafts(),
      limits: { maxMinutes: Math.round(maxRecordMs / 60000), maxDrafts: MAX_DRAFTS },
    };
  }

  function setEnabled(on) {
    if (typeof on !== 'boolean') return { ok: false, code: 'bad_request', state: state() };
    const before = prefs.enabled;
    prefs = { enabled: on };
    try {
      writeJson(settingsFile, { enabled: on });
    } catch (err) {
      prefs = { enabled: before };
      log.warn('[Teach] setting not saved:', err?.message || err);
      return { ok: false, code: 'not_saved', state: state() };
    }
    if (!on && (active || pending)) void stop('off');
    tell({ phase: 'state' });
    return { ok: true, state: state() };
  }

  // ── recording ───────────────────────────────────────────────────────────
  async function start() {
    if (!prefs.enabled) return fail('off');
    if (!available()) return fail('not_available');
    if (isLocked()) return fail('locked');
    if (active || pending) return fail('busy');
    if (drafts().length >= MAX_DRAFTS) return fail('too_many');
    const startedAt = now();
    // The sign first: a recording nobody can see never starts. The hooks wait for the HUD's own
    // answer that the sign is drawn (not just for its process to exist).
    const wait = { startedAt, cancelled: false };
    pending = wait;
    tell({ phase: 'state' });
    let shown = false;
    try {
      shown = typeof overlay?.showRecording === 'function'
        ? (await overlay.showRecording({ since: startedAt, steps: 0 }, signWaitMs)) === true
        : false;
    } catch { shown = false; }
    if (pending === wait) pending = null;
    if (wait.cancelled || !shown || !prefs.enabled || isLocked()) {
      try { overlay?.setRecording?.(null); } catch { /* */ }
      tell({ phase: 'state' });
      if (wait.cancelled) return fail('cancelled');
      return fail(!shown ? 'no_sign' : (!prefs.enabled ? 'off' : 'locked'));
    }
    let child;
    try {
      child = spawnHelper({ appPid, maxSeconds: maxRecordMs / 1000, userDataDir });
    } catch (err) {
      try { overlay.setRecording(null); } catch { /* */ }
      log.warn('[Teach] helper did not start:', err?.message || err);
      return fail(err?.code === 'runtime_missing' ? 'runtime_missing' : 'failed');
    }
    const id = crypto.randomBytes(8).toString('hex');
    const rec = { id, child, startedAt, steps: 0, ready: false, result: null, fatal: '', timers: [], exited: false };
    let exitedResolve;
    rec.exitedPromise = new Promise((resolve) => { exitedResolve = resolve; });
    active = rec;
    try { emergencyStop?.hold?.('teach'); } catch { /* the stop's other ways still work */ }

    readline.createInterface({ input: child.stdout }).on('line', (line) => onLine(rec, line));
    if (child.stderr) readline.createInterface({ input: child.stderr }).on('line', (line) => { if (line.trim()) log.log('[Teach/py]', line.slice(0, 300)); });
    child.stdin?.on?.('error', () => { /* the helper is gone; exit handles it */ });
    const onExit = () => {
      if (rec.exited) return;
      rec.exited = true;
      exitedResolve();
      if (active === rec) void stop(rec.fatal ? 'failed' : 'ended');
    };
    child.on('exit', onExit);
    child.on('error', (err) => { rec.fatal = rec.fatal || 'failed'; log.warn('[Teach] helper:', err?.message || err); onExit(); });
    const limit = setTimeout(() => { if (active === rec) void stop('time'); }, maxRecordMs);
    const ready = setTimeout(() => { if (active === rec && !rec.ready) { rec.fatal = 'not_ready'; void stop('failed'); } }, READY_WAIT_MS);
    limit.unref?.();
    ready.unref?.();
    rec.timers.push(limit, ready);
    write({ what: 'teach_start' });
    tell({ phase: 'recording', startedAt });
    return { ok: true, state: state() };
  }

  function onLine(rec, line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.event === 'ready') {
      rec.ready = true;
      tell({ phase: 'ready' });
    } else if (msg.event === 'count' && Number.isInteger(msg.steps)) {
      rec.steps = Math.min(Math.max(msg.steps, 0), draft.MAX_STEPS);
      try { overlay?.setRecording?.({ since: rec.startedAt, steps: rec.steps }); } catch { /* */ }
      tell({ phase: 'count', steps: rec.steps });
    } else if (msg.event === 'done') {
      rec.result = draft.cleanRecording(msg);
    } else if (msg.event === 'fatal') {
      rec.fatal = String(msg.code || 'failed').replace(/[^a-z_]/g, '').slice(0, 30) || 'failed';
    }
  }

  /** Ends the recording (any reason). Resolves with { ok, draftId|null, steps }. Never rejects. */
  async function stop(reason = 'user') {
    const rec = active;
    if (!rec && pending) {
      // Still waiting for the sign: nothing was recorded; start() takes the sign down and says so.
      pending.cancelled = true;
      pending = null;
      try { overlay?.setRecording?.(null); } catch { /* */ }
      write({ what: 'teach_stop', reason: String(reason).slice(0, 20), steps: 0, kept: 'no', problem: 'before_start' });
      return { ok: true, draftId: null, steps: 0 };
    }
    if (!rec) return fail('not_recording');
    if (rec.stopping) return rec.stopping;
    rec.stopping = (async () => {
      for (const t of rec.timers) clearTimeout(t);
      try { rec.child.stdin?.write?.('stop\n'); } catch { /* */ }
      let timer = null;
      await Promise.race([rec.exitedPromise, new Promise((resolve) => { timer = setTimeout(resolve, STOP_WAIT_MS); timer.unref?.(); })]);
      if (timer) clearTimeout(timer);
      if (!rec.exited) {
        try { rec.child.kill(); } catch { /* */ }
        try { if (rec.child.pid) (killTree || require('../computer-runtime').killProcessTree)(rec.child.pid); } catch { /* */ }
      }
      active = null;
      try { overlay?.setRecording?.(null); } catch { /* */ }
      try { emergencyStop?.release?.('teach'); } catch { /* */ }
      let draftId = null;
      const steps = rec.result?.steps?.length || 0;
      if (steps > 0) {
        try {
          writeJson(path.join(dir, `${rec.id}.json`), { version: VERSION, startedAt: rec.startedAt, endedAt: now(), steps: rec.result.steps, notes: rec.result.notes });
          draftId = rec.id;
        } catch (err) {
          log.warn('[Teach] recording not saved:', err?.message || err);
        }
      }
      write({ what: 'teach_stop', reason: String(reason).slice(0, 20), steps, kept: draftId ? 'yes' : 'no', problem: rec.fatal || 'none' });
      tell({ phase: 'stopped', reason, draftId, steps, problem: rec.fatal || '' });
      return { ok: !rec.fatal || steps > 0, draftId, steps, ...(rec.fatal ? { code: rec.fatal } : {}) };
    })();
    return rec.stopping;
  }

  // ── drafts ──────────────────────────────────────────────────────────────
  function getDraft(id) {
    const rec = readRecording(id);
    if (!rec) return fail('not_found');
    return { ok: true, id, startedAt: rec.startedAt, endedAt: rec.endedAt, ...draft.draftView(rec) };
  }

  function reveal(id, index) {
    const rec = readRecording(id);
    if (!rec) return fail('not_found');
    const text = draft.revealText(rec, index);
    return text === null ? fail('no_text') : { ok: true, text };
  }

  async function approve(edits = {}) {
    const rec = readRecording(edits?.id);
    if (!rec) return fail('not_found');
    const built = draft.buildSkill(rec, edits, { recordedAt: rec.startedAt });
    if (built.error) return fail(built.error, built.steps ? { steps: built.steps } : {});
    const lib = typeof getLibrary === 'function' ? getLibrary() : null;
    if (!lib) return fail('no_library');
    let yes = false;
    try {
      yes = await confirm({ name: built.name, title: built.title, kept: built.kept, textKept: built.textKept, workflows: built.workflows });
    } catch { yes = false; }
    if (!yes) return fail('cancelled');
    const saved = lib.save({ name: built.name, description: built.description, whenToUse: built.whenToUse, body: built.body });
    if (!saved?.ok) return fail('not_saved', { message: String(saved?.error || '').slice(0, 200) });
    // Owner default (19 Dec 2026): the recording goes once its skill is approved.
    const deleted = remove(rec.id);
    write({ what: 'teach_saved', steps: built.kept, text_kept: built.textKept, recording_deleted: deleted ? 'yes' : 'no' });
    tell({ phase: 'saved', skill: saved.skill?.name || built.name });
    return { ok: true, skill: saved.skill?.name || built.name, recordingDeleted: deleted };
  }

  function discard(id) {
    if (!fileOf(id)) return fail('bad_request');
    const ok = remove(id);
    if (ok) write({ what: 'teach_discard' });
    tell({ phase: 'discarded' });
    return ok ? { ok: true } : fail('not_deleted');
  }

  /** The emergency stop and the Face Lock: a running recording ends (its steps are kept as a draft). */
  function emergency(reason = 'emergency') {
    return active || pending ? stop(reason) : Promise.resolve({ ok: true, recording: false });
  }

  function registerIpc(ipcMain) {
    const bad = fail('bad_request');
    const safe = (fn) => async (_event, args) => {
      try { return await fn(args); } catch (err) { return fail('failed', { message: String(err?.message || err).slice(0, 200) }); }
    };
    ipcMain.handle('teach:get-state', safe(() => state()));
    ipcMain.handle('teach:set-enabled', safe((on) => setEnabled(on)));
    ipcMain.handle('teach:start', safe(() => start()));
    ipcMain.handle('teach:stop', safe(() => stop('user')));
    ipcMain.handle('teach:draft', safe((args) => (args && typeof args.id === 'string' ? getDraft(args.id) : bad)));
    ipcMain.handle('teach:reveal', safe((args) => (args && typeof args.id === 'string' && Number.isInteger(args.index) ? reveal(args.id, args.index) : bad)));
    ipcMain.handle('teach:approve', safe((args) => {
      if (!args || typeof args.id !== 'string' || typeof args.name !== 'string' || args.name.length > 80) return bad;
      if (args.steps !== undefined && (!Array.isArray(args.steps) || args.steps.length > draft.MAX_STEPS)) return bad;
      for (const key of ['description', 'whenToUse', 'title']) {
        if (args[key] !== undefined && (typeof args[key] !== 'string' || args[key].length > 1000)) return bad;
      }
      return approve(args);
    }));
    ipcMain.handle('teach:discard', safe((args) => (args && typeof args.id === 'string' ? discard(args.id) : bad)));
  }

  /** App quit: a running recording is ended at once (the helper is killed, nothing more is noted). */
  function shutdown() {
    if (pending) { pending.cancelled = true; pending = null; }
    const rec = active;
    if (!rec) return;
    active = null;
    for (const t of rec.timers) clearTimeout(t);
    try { rec.child.kill(); } catch { /* */ }
    try { if (rec.child.pid) (killTree || require('../computer-runtime').killProcessTree)(rec.child.pid, { sync: true }); } catch { /* */ }
  }

  return { state, setEnabled, start, stop, getDraft, reveal, approve, discard, emergency, registerIpc, shutdown, drafts };
}

module.exports = { createTeachRecorder, SETTINGS_FILE, DIR, MAX_RECORD_MS, MAX_DRAFTS, SIGN_WAIT_MS };
