'use strict';
// Ported from the owner's Zoya repo (backend/zoya_nudge_learning.py + backend/zoya_nudge_feedback.py).
/**
 * Learning from dismissed suggestions.
 *
 * When the user turns down something Jarvis brought up on its own ("Not helpful" on a thought, or
 * "stop suggesting that" by voice), that is a signal. One dismissal may be bad timing; three of the
 * SAME kind inside 7 days is the user saying "stop suggesting this". That kind is then silenced for
 * 14 days, after which Jarvis may carefully try again. The user can lift it early ("Allow again").
 *
 * Kinds are short strings, e.g. 'awareness:break', 'follow_up', 'clipboard'. A broader family
 * silences every kind under it: 'awareness' silenced means every 'awareness:*' kind is silent too.
 *
 * Rules carried over from Zoya, including the fixes it learned the hard way:
 *   - a silence has a real end: an expired record is deleted when it is read, never kept invisible;
 *   - a record with no readable end is garbage and is deleted (it could never lapse on its own);
 *   - only dismissals made AFTER a silence opened may extend it (clearing a backlog is not new
 *     evidence), and no extension goes past 60 days from when it first opened;
 *   - a broken store never silences Jarvis: on any read failure the answer is "not silenced".
 *
 * Ignored-vs-welcome scoring (zoya_nudge_feedback): each kind keeps a small running score
 * (EWMA, 0..1, neutral 0.5). A dismissal pulls it down, a welcome pulls it up; `cooldownFactor`
 * turns it into a 0.5x..3x multiplier on that kind's own gap, so ignored nudges wait longer before
 * repeating. It can never silence a kind by itself.
 *
 * Stored in <userData>/nudge-learning.json (atomic write).
 */
const fs = require('fs');
const path = require('path');

const FILE_NAME = 'nudge-learning.json';
const DAY_MS = 24 * 60 * 60 * 1000;
const THRESHOLD = 3;
const ROLLING_WINDOW_DAYS = 7;
const SUPPRESS_DAYS_DEFAULT = 14;
const MAX_SUPPRESS_DAYS = 60;
const MAX_DISMISSALS = 500;
const KIND_RE = /^[a-z][a-z0-9_]{0,30}(?::[a-z0-9_]{1,30})?$/;
const ALPHA = 0.3;
const NEUTRAL = 0.5;

/** A clean kind ('awareness:break'), or '' when it is not one. */
function cleanKind(kind) {
  const k = String(kind ?? '').trim().toLowerCase();
  return KIND_RE.test(k) ? k : '';
}

/** 'awareness:break' → ['awareness:break', 'awareness']; 'follow_up' → ['follow_up']. */
function familiesOf(kind) {
  const i = kind.indexOf(':');
  return i > 0 ? [kind, kind.slice(0, i)] : [kind];
}

function createNudgeLearning({ userDataDir, now = () => Date.now(), log = console } = {}) {
  if (!userDataDir) throw new Error('nudge-learning: userDataDir is required');
  const file = path.join(userDataDir, FILE_NAME);
  let data = null;

  function warn(msg) {
    try { (log.warn || log.log).call(log, `[NudgeLearning] ${msg}`); } catch { /* ignore */ }
  }

  function load() {
    if (data) return data;
    data = { version: 1, dismissals: [], suppressions: {}, scores: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw?.dismissals)) {
        data.dismissals = raw.dismissals
          .filter((d) => d && cleanKind(d.kind) && Number.isFinite(Number(d.at)))
          .map((d) => ({ kind: cleanKind(d.kind), at: Number(d.at) }))
          .slice(-MAX_DISMISSALS);
      }
      if (raw?.suppressions && typeof raw.suppressions === 'object') {
        for (const [k, rec] of Object.entries(raw.suppressions)) if (cleanKind(k) && rec && typeof rec === 'object') data.suppressions[cleanKind(k)] = rec;
      }
      if (raw?.scores && typeof raw.scores === 'object') {
        for (const [k, v] of Object.entries(raw.scores)) if (cleanKind(k) && Number.isFinite(Number(v))) data.scores[cleanKind(k)] = Math.max(0, Math.min(1, Number(v)));
      }
    } catch { /* missing or unreadable: start empty (fails toward speaking) */ }
    return data;
  }

  function save() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (err) {
      warn(`could not save: ${err?.message || err}`);
      return false;
    }
  }

  /** The live record for exactly `kind`, or null. Lapsed or undated records are deleted here. */
  function read(kind) {
    const rec = load().suppressions[kind];
    if (!rec) return null;
    const until = Number(rec.until);
    if (!Number.isFinite(until) || until <= now()) {
      delete data.suppressions[kind];
      save();
      return null;
    }
    return rec;
  }

  /** Dismissals of `kind` after `since` (default: the rolling 7-day window). */
  function countSince(kind, since) {
    return load().dismissals.filter((d) => d.kind === kind && d.at > since).length;
  }

  /** Is this kind (or its broader family) silenced right now? Never throws; a failure means no. */
  function isSuppressed(kind) {
    try {
      const k = cleanKind(kind);
      if (!k) return false;
      return familiesOf(k).some((f) => read(f) !== null);
    } catch (err) {
      warn(`could not check suppression: ${err?.message || err}`);
      return false;
    }
  }

  /**
   * The user turned down a suggestion of this kind. Opens a 14-day silence at the third dismissal
   * inside 7 days; extends an open one only on fresh evidence, never past 60 days in total.
   * @returns {{ ok: boolean, code?: string, suppressed?: boolean, opened?: boolean, extended?: boolean, until?: number, count?: number }}
   */
  function recordDismissal(kind, { decayDays = SUPPRESS_DAYS_DEFAULT } = {}) {
    const k = cleanKind(kind);
    if (!k) return { ok: false, code: 'bad_kind' };
    const t = now();
    load();
    data.dismissals.push({ kind: k, at: t });
    if (data.dismissals.length > MAX_DISMISSALS) data.dismissals = data.dismissals.slice(-MAX_DISMISSALS);
    // Old dismissals beyond the longest window that can matter are not kept.
    data.dismissals = data.dismissals.filter((d) => d.at > t - MAX_SUPPRESS_DAYS * DAY_MS);
    // The running score is kept for the kind and its family ('awareness'), so a family's gap can widen.
    for (const f of familiesOf(k)) feedback(f, false, { persist: false });
    const days = Math.max(1, Math.min(MAX_SUPPRESS_DAYS, Number(decayDays) || SUPPRESS_DAYS_DEFAULT));

    const existing = read(k);
    if (existing) {
      const fresh = countSince(k, Number(existing.openedAt) || t);
      if (fresh < THRESHOLD) { save(); return { ok: true, suppressed: true, until: Number(existing.until), count: fresh }; }
      const first = Number(existing.firstOpenedAt) || Number(existing.openedAt) || t;
      const ceiling = first + MAX_SUPPRESS_DAYS * DAY_MS;
      const until = Math.min(t + days * DAY_MS, ceiling);
      if (until <= Number(existing.until)) { save(); return { ok: true, suppressed: true, until: Number(existing.until), count: fresh }; }
      data.suppressions[k] = { ...existing, until, count: fresh, openedAt: t, firstOpenedAt: first };
      save();
      log.log?.(`[NudgeLearning] silence extended for ${k} (${fresh} more dismissals since it opened)`);
      return { ok: true, suppressed: true, extended: true, until, count: fresh };
    }

    const n = countSince(k, t - ROLLING_WINDOW_DAYS * DAY_MS);
    if (n >= THRESHOLD) {
      const until = t + days * DAY_MS;
      data.suppressions[k] = { kind: k, until, count: n, openedAt: t, firstOpenedAt: t };
      save();
      log.log?.(`[NudgeLearning] ${k} silenced for ${days} days (${n} dismissals in a week)`);
      return { ok: true, suppressed: true, opened: true, until, count: n };
    }
    save();
    return { ok: true, suppressed: false, count: n };
  }

  /** Active silences, soonest end first. Lapsed ones are deleted on the way past. */
  function list() {
    load();
    const t = now();
    const out = [];
    let dead = false;
    for (const [k, rec] of Object.entries(data.suppressions)) {
      const until = Number(rec?.until);
      if (Number.isFinite(until) && until > t) {
        out.push({ kind: k, until, count: Number(rec.count) || 0, openedAt: Number(rec.openedAt) || 0, expiresInDays: Math.round(((until - t) / DAY_MS) * 10) / 10 });
      } else {
        delete data.suppressions[k];
        dead = true;
      }
    }
    if (dead) save();
    return out.sort((a, b) => a.until - b.until);
  }

  /** The user forgave this kind: it may speak again now. Its dismissal count starts over. */
  function allowAgain(kind) {
    const k = cleanKind(kind);
    if (!k) return { ok: false, code: 'bad_kind' };
    load();
    const had = Boolean(data.suppressions[k]);
    delete data.suppressions[k];
    data.dismissals = data.dismissals.filter((d) => d.kind !== k);
    delete data.scores[k];
    return { ok: save(), cleared: had };
  }

  // ── ignored vs welcome (zoya_nudge_feedback) ──

  function feedback(kind, welcome, { persist = true } = {}) {
    const k = cleanKind(kind);
    if (!k) return NEUTRAL;
    load();
    const score = Number.isFinite(data.scores[k]) ? data.scores[k] : NEUTRAL;
    data.scores[k] = Math.round(((1 - ALPHA) * score + ALPHA * (welcome ? 1 : 0)) * 10000) / 10000;
    if (persist) save();
    return data.scores[k];
  }

  function score(kind) {
    const k = cleanKind(kind);
    const s = k ? load().scores[k] : undefined;
    return Number.isFinite(s) ? s : NEUTRAL;
  }

  /** score 1 → 0.5x, 0.5 → 1x, 0 → 3x: multiply the kind's own gap by this. */
  function cooldownFactor(kind) {
    return Math.max(0.5, Math.min(3, 1 + (NEUTRAL - score(kind)) * 4));
  }

  /**
   * Read only (self-awareness SW-08, the daily roll-up): the dismissals kept with `from <= at < to`,
   * in total and by kind. Only what is still in the file counts: at most MAX_DISMISSALS are kept, and
   * "Allow again" drops that kind's dismissals. Never throws; a bad range is null.
   * @returns {{ count: number, byKind: Record<string, number> } | null}
   */
  function dismissalsBetween(from, to) {
    const a = Number(from);
    const b = Number(to);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
    try {
      const byKind = {};
      let count = 0;
      for (const d of load().dismissals) {
        if (d.at < a || d.at >= b) continue;
        count += 1;
        byKind[d.kind] = (byKind[d.kind] || 0) + 1;
      }
      return { count, byKind };
    } catch (err) {
      warn(`could not count dismissals: ${err?.message || err}`);
      return null;
    }
  }

  return { isSuppressed, recordDismissal, list, allowAgain, recordWelcome: (kind) => feedback(kind, true), score, cooldownFactor, dismissalsBetween };
}

module.exports = { createNudgeLearning, cleanKind, familiesOf, THRESHOLD, ROLLING_WINDOW_DAYS, SUPPRESS_DAYS_DEFAULT, MAX_SUPPRESS_DAYS, FILE_NAME };
