'use strict';
// Ported from the owner's Zoya repo (backend/zoya_metrics.py, the per-tool half).
/**
 * Tool counts that survive a restart: per tool, per day, how many calls, how many failed, how long.
 *
 * The engine already sends one "run" per finished piece of work (agent.py `_run_end` → stdout →
 * voice-beta-manager `_onRun` → main.js `recordRun`) with each tool's calls, errors and time. Until
 * now those were kept only as names in the telemetry log, so "which tool keeps failing?" had no
 * answer. This adds them up by day in <userData>/tool-stats.json and gives the Status page a
 * success rate and an average time per tool.
 *
 * What changed from Zoya, on purpose:
 *   - The brain's own calls are not here: engine usage.py already keeps those on disk (per call,
 *     with ok and time), and provider_health.py has the live view.
 *   - A JSON file of day buckets instead of a database table: one small object per day, at most
 *     KEEP_DAYS of them, written atomically (tmp + rename) a moment after a change, not on every call.
 *   - Names only, cleaned to a short safe token. No arguments, no results, nothing the user said.
 *
 *   { "v": 1, "days": { "2026-12-18": { "Read": [calls, errors, ms], ... }, ... }, "runs": [ ... ] }
 *
 * Round 4 (R3-AI-7): the day counts say "Read was called 4 times and failed once", never which run failed
 * or when. `runs` keeps the last KEEP_RUNS turns that used a tool with every execution attempt on its
 * own: [n, tool, at, ms, status, kind] per attempt (when it began, how long it took, how it ended: ok,
 * failed, refused, held, cancelled, interrupted, unfinished). A failed attempt stays when the tool is run
 * again. Same rule as above: names, numbers and known words only.
 *   - A file written before this has no "runs": it loads with none, and its day counts as before. Nothing
 *     is migrated and nothing in "days" is touched.
 *   - A row or a run that is not understood is dropped on load, never the file.
 */
const fs = require('fs');
const path = require('path');

const FILE_NAME = 'tool-stats.json';
const KEEP_DAYS = 90;
const MAX_TOOLS_PER_DAY = 200;
const MAX_COUNT = 1e9;
const SAVE_DELAY_MS = 5000;
const KEEP_RUNS = 50;
const MAX_ATTEMPTS = 60;
const MAX_MS = 24 * 3600 * 1000;
const MAX_EPOCH_MS = 8.64e15;
const ATTEMPT_STATES = new Set(['ok', 'failed', 'refused', 'held', 'cancelled', 'interrupted', 'unfinished']);
const RUN_STATUSES = new Set(['completed', 'failed', 'stopped']);
const RUN_MODES = new Set(['new', 'classic']);
const KIND_RE = /^[a-z0-9_]{1,40}$/;
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_COUNT) : 0;
}

/** A stored file, cleaned: unknown shapes are dropped, never trusted. */
function clean(raw) {
  const days = {};
  if (!raw || typeof raw !== 'object' || !raw.days || typeof raw.days !== 'object') return days;
  for (const [day, tools] of Object.entries(raw.days)) {
    if (!DAY_RE.test(day) || !tools || typeof tools !== 'object') continue;
    const out = {};
    for (const [name, v] of Object.entries(tools).slice(0, MAX_TOOLS_PER_DAY)) {
      if (!NAME_RE.test(name) || !Array.isArray(v)) continue;
      out[name] = [num(v[0]), num(v[1]), num(v[2])];
    }
    days[day] = out;
  }
  return days;
}

/** One attempt as it is kept, from the engine's row or a stored one; null when it is not understood. */
function cleanAttempt(raw) {
  const r = Array.isArray(raw) ? { n: raw[0], tool: raw[1], at: raw[2], ms: raw[3], status: raw[4], kind: raw[5] } : raw;
  if (!r || typeof r !== 'object') return null;
  const n = num(r.n);
  if (!n || typeof r.tool !== 'string' || !NAME_RE.test(r.tool) || !ATTEMPT_STATES.has(r.status)) return null;
  const at = Number(r.at);
  const ms = typeof r.ms === 'number' && Number.isFinite(r.ms) && r.ms >= 0 ? Math.min(Math.floor(r.ms), MAX_MS) : null;
  return {
    n,
    tool: r.tool,
    at: Number.isFinite(at) && at > 0 && at <= MAX_EPOCH_MS ? Math.floor(at) : 0,
    ms,
    status: r.status,
    kind: r.status === 'failed' && typeof r.kind === 'string' && KIND_RE.test(r.kind) ? r.kind : '',
  };
}

/** One run with its attempts (no number twice, at most MAX_ATTEMPTS); null when nothing of it can be kept. */
function cleanRun(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !RUN_STATUSES.has(raw.status)) return null;
  const at = Number(raw.at);
  const attempts = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.attempts) ? raw.attempts : []) {
    if (attempts.length >= MAX_ATTEMPTS) break;
    const row = cleanAttempt(item);
    if (!row || seen.has(row.n)) continue;
    seen.add(row.n);
    attempts.push(row);
  }
  if (!attempts.length) return null;
  return {
    at: Number.isFinite(at) && at > 0 && at <= MAX_EPOCH_MS ? Math.floor(at) : 0,
    mode: RUN_MODES.has(raw.mode) ? raw.mode : 'new',
    status: raw.status,
    dropped: num(raw.dropped ?? raw.attemptsDropped),
    attempts,
  };
}

/** The stored runs, oldest first; a file with no "runs" (written before round 4) has none. */
function cleanRuns(raw) {
  const list = raw && typeof raw === 'object' && Array.isArray(raw.runs) ? raw.runs : [];
  return list.map(cleanRun).filter(Boolean).slice(-KEEP_RUNS);
}

const packAttempt = (a) => [a.n, a.tool, a.at, a.ms, a.status, ...(a.kind ? [a.kind] : [])];
const packRun = (r) => ({ at: r.at, mode: r.mode, status: r.status, ...(r.dropped ? { dropped: r.dropped } : null), attempts: r.attempts.map(packAttempt) });

function createToolStats({ userDataDir, now = () => Date.now(), log = console, timers = { setTimeout, clearTimeout } } = {}) {
  if (!userDataDir) throw new Error('tool-stats: userDataDir is required');
  const file = path.join(userDataDir, FILE_NAME);
  let runs = [];
  let days = load();
  let saveTimer = null;

  function warn(msg) {
    try { (log.warn || log.log || (() => {})).call(log, `[ToolStats] ${msg}`); } catch { /* ignore */ }
  }

  function load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return {};
    }
    // The attempts are read on their own: a damaged "runs" never costs the day counts, and the other way round.
    try { runs = cleanRuns(raw); } catch { runs = []; }
    try { return clean(raw); } catch { return {}; }
  }

  function prune() {
    const keep = new Set();
    for (let i = 0; i < KEEP_DAYS; i += 1) keep.add(dayKey(now() - i * 24 * 3600 * 1000));
    for (const day of Object.keys(days)) if (!keep.has(day)) delete days[day];
  }

  function saveNow() {
    if (saveTimer) { try { timers.clearTimeout(saveTimer); } catch { /* ignore */ } saveTimer = null; }
    try {
      prune();
      fs.mkdirSync(userDataDir, { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, days, runs: runs.map(packRun) }), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (err) {
      warn(`could not save: ${err?.message || err}`);
      return false;
    }
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = timers.setTimeout(() => { saveTimer = null; saveNow(); }, SAVE_DELAY_MS);
    try { saveTimer?.unref?.(); } catch { /* ignore */ }
  }

  /**
   * Add one run's tools ([{ name, calls, errors, ms }], as `recordRun` gets them). Never throws.
   * @returns {number} how many tools were counted
   */
  function record(tools) {
    try {
      if (!Array.isArray(tools)) return 0;
      const day = dayKey(now());
      const bucket = days[day] || (days[day] = {});
      let n = 0;
      for (const t of tools) {
        const name = typeof t?.name === 'string' ? t.name : '';
        const calls = num(t?.calls);
        if (!NAME_RE.test(name) || !calls) continue;
        if (!bucket[name] && Object.keys(bucket).length >= MAX_TOOLS_PER_DAY) continue;
        const v = bucket[name] || (bucket[name] = [0, 0, 0]);
        v[0] = Math.min(v[0] + calls, MAX_COUNT);
        v[1] = Math.min(v[1] + Math.min(num(t.errors), calls), MAX_COUNT);
        v[2] = Math.min(v[2] + num(t.ms), MAX_COUNT);
        n += 1;
      }
      if (n) scheduleSave();
      return n;
    } catch (err) {
      warn(`record failed: ${err?.message || err}`);
      return 0;
    }
  }

  /**
   * Keep one finished run's execution attempts (voice-beta runs.js `_onRun`: `{ mode, status, attempts,
   * attemptsDropped }`). A run with no attempt is not kept. Never throws.
   * @returns {number} how many attempts were kept
   */
  function recordRun(run) {
    try {
      const kept = cleanRun({ ...(run && typeof run === 'object' ? run : null), at: now() });
      if (!kept) return 0;
      runs.push(kept);
      if (runs.length > KEEP_RUNS) runs = runs.slice(-KEEP_RUNS);
      scheduleSave();
      return kept.attempts.length;
    } catch (err) {
      warn(`run not kept: ${err?.message || err}`);
      return 0;
    }
  }

  /**
   * The last runs that used a tool, newest first, each with its attempts in the order they began.
   * @returns {{ at: number, mode: string, status: string, dropped: number,
   *   attempts: { n: number, tool: string, at: number, ms: number | null, status: string, kind: string }[] }[]}
   */
  function recentRuns({ limit = 10 } = {}) {
    const n = Math.max(1, Math.min(KEEP_RUNS, Math.round(Number(limit)) || 10));
    return runs.slice(-n).reverse().map((r) => ({ ...r, attempts: r.attempts.map((a) => ({ ...a })) }));
  }

  /**
   * Per tool over the last `days` days, most used first.
   * @returns {{ ok: true, days: number, calls: number, errors: number,
   *   tools: { name: string, calls: number, errors: number, okRate: number, avgMs: number | null }[] }}
   */
  function summary({ days: span = 7, limit = 30 } = {}) {
    const d = Math.max(1, Math.min(KEEP_DAYS, Math.round(Number(span)) || 7));
    const totals = new Map();
    for (let i = 0; i < d; i += 1) {
      const bucket = days[dayKey(now() - i * 24 * 3600 * 1000)];
      if (!bucket) continue;
      for (const [name, [c, e, ms]] of Object.entries(bucket)) {
        const v = totals.get(name) || [0, 0, 0];
        totals.set(name, [v[0] + c, v[1] + e, v[2] + ms]);
      }
    }
    let calls = 0;
    let errors = 0;
    const tools = [...totals.entries()].map(([name, [c, e, ms]]) => {
      calls += c;
      errors += e;
      return { name, calls: c, errors: e, okRate: c ? Math.round((1000 * (c - e)) / c) / 10 : 0, avgMs: c && ms ? Math.round(ms / c) : null };
    });
    tools.sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
    return { ok: true, days: d, calls, errors, tools: tools.slice(0, Math.max(1, Math.min(200, Number(limit) || 30))) };
  }

  return { record, recordRun, recentRuns, summary, flush: saveNow };
}

module.exports = { createToolStats, dayKey, KEEP_DAYS, KEEP_RUNS, MAX_ATTEMPTS };
