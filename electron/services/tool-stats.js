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
 *   { "v": 1, "days": { "2026-12-18": { "Read": [calls, errors, ms], ... }, ... } }
 */
const fs = require('fs');
const path = require('path');

const FILE_NAME = 'tool-stats.json';
const KEEP_DAYS = 90;
const MAX_TOOLS_PER_DAY = 200;
const MAX_COUNT = 1e9;
const SAVE_DELAY_MS = 5000;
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

function createToolStats({ userDataDir, now = () => Date.now(), log = console, timers = { setTimeout, clearTimeout } } = {}) {
  if (!userDataDir) throw new Error('tool-stats: userDataDir is required');
  const file = path.join(userDataDir, FILE_NAME);
  let days = load();
  let saveTimer = null;

  function warn(msg) {
    try { (log.warn || log.log || (() => {})).call(log, `[ToolStats] ${msg}`); } catch { /* ignore */ }
  }

  function load() {
    try {
      return clean(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      return {};
    }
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
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, days }), 'utf8');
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

  return { record, summary, flush: saveNow };
}

module.exports = { createToolStats, dayKey, KEEP_DAYS };
