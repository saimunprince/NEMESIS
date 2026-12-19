'use strict';
/**
 * The rule table consulted next to a gate that already decides (S05, log-only first).
 *
 *   const observer = createRulesObserver({ getMode, record });
 *   const seen = observer.consult({ point, kinds, origin, taint, workflow, risk, today, tool });
 *     → { mode, today, table, verdict, effect, refusesMore }
 *
 * `today` is the effect the existing gate gave (allow | confirm | prove | deny). The table's answer
 * (rules.decideAll) is compared with it; every disagreement is written to the security log as one
 * 'risky_action' entry with area 'safety_rules' (fields: point, action, kinds, origin, taint, today,
 * table, verdict, mode, applied, risk, dryRun, tool, repeats, and `via` when the origin was worked
 * out rather than given, e.g. 'phone_call'). Never a command, a path or a message.
 *
 *   mode 'log'      (default) `effect` is today's answer, unchanged; nothing is refused here.
 *   mode 'enforce'  `effect` is the stricter of the two; `refusesMore` says the caller should refuse
 *                   (not at a point consulted with `enforceable: false`: there it stays log-only).
 *                   It is never looser than today: a table that would allow what today refuses is
 *                   written down and today's refusal stands.
 *
 * The same disagreement (point, kinds, origin, taint, today, table, mode) is written once per
 * `dedupeMs` (60 s, a first value); the next entry carries how many were left out (`repeats`), so a
 * busy loop cannot flood the log. Never throws: a fault returns today's answer, in log mode.
 */
const rules = require('./rules');

// First values, not measured: one entry per identical disagreement per minute, at most this many
// distinct disagreements remembered for that.
const DEDUPE_MS = 60 * 1000;
const MAX_KEYS = 500;

const clip = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n) : '');

function createRulesObserver({ getMode = () => 'log', record = null, now = () => Date.now(), dedupeMs = DEDUPE_MS, maxKeys = MAX_KEYS } = {}) {
  const seen = new Map(); // key -> { at, skipped }

  const modeNow = () => {
    try { return getMode() === 'enforce' ? 'enforce' : 'log'; } catch { return 'log'; }
  };

  /** True when this disagreement should be written now; `repeats` = how many were left out before it. */
  function due(key) {
    const t = now();
    const last = seen.get(key);
    if (last && t - last.at < dedupeMs) {
      last.skipped += 1;
      return null;
    }
    const repeats = last ? last.skipped : 0;
    seen.delete(key);
    seen.set(key, { at: t, skipped: 0 });
    while (seen.size > maxKeys) seen.delete(seen.keys().next().value);
    return { repeats };
  }

  function write(fields) {
    if (typeof record !== 'function') return;
    try { record('risky_action', fields); } catch { /* a broken log never changes a decision */ }
  }

  /** `enforceable: false` = a point that only writes down, in every mode (People's ipc-gate, the engine's question). */
  function consult({ point = '', kinds = [], origin, taint, workflow = false, risk, today, tool = '', enforceable = true, via = '' } = {}) {
    const mode = modeNow();
    const acts = enforceable !== false ? mode : 'log';
    try {
      const table = rules.decideAll(kinds, { origin, taint, workflow, risk });
      const todayEffect = rules.isEffect(today) ? today : null;
      const verdict = rules.compare(todayEffect, table.effect);
      const more = rules.refusesMore(acts, todayEffect, table.effect);
      const effect = todayEffect ? rules.outcome(acts, todayEffect, table.effect) : today;
      if (verdict !== 'same') {
        const why = clip(via, 30);
        const key = [point, table.kinds.join(','), table.origin, table.taint, todayEffect || 'unknown', table.effect, acts, why].join('|');
        const go = due(key);
        if (go) {
          write({
            area: 'safety_rules',
            point: clip(point, 30),
            action: table.kind, // 'kind' is the log entry's own field
            kinds: table.kinds.join(','),
            origin: table.origin,
            taint: table.taint,
            today: todayEffect || 'unknown',
            table: table.effect,
            verdict,
            mode: acts, // 'log' at a point that only writes down, whatever the setting
            applied: more,
            risk: table.risk,
            dryRun: table.dryRun,
            tool: clip(tool, 80),
            repeats: go.repeats,
            // How the origin was worked out when it is not the caller's own word (e.g. 'phone_call').
            ...(why ? { via: why } : {}),
          });
        }
      }
      return { mode: acts, today: todayEffect, table, verdict, effect, refusesMore: more };
    } catch {
      return { mode: 'log', today: rules.isEffect(today) ? today : null, table: null, verdict: 'unknown', effect: today, refusesMore: false, error: true };
    }
  }

  /** Forget which disagreements were written (a new configuration starts afresh). */
  const reset = () => seen.clear();

  return { consult, mode: modeNow, reset };
}

module.exports = { createRulesObserver, DEDUPE_MS, MAX_KEYS };
