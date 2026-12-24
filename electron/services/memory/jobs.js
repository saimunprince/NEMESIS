'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// A durable queue for background work (digest and review jobs), kept in the `jobs` table of
// memory.db so it survives restarts and crashes. One job per idempotency key for ever, a
// five-minute lease so a crashed worker's job is handed out again, and an attempt counter
// that turns a job that keeps failing into a dead one.

const { JOBS } = require('./config');

const STATES = ['queued', 'running', 'done', 'dead'];
const ERROR_CHARS = 500;

const money = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function payloadOf(text) {
  let value = null;
  try { value = JSON.parse(text); } catch { /* broken JSON is treated as an empty payload */ }
  return value && typeof value === 'object' ? value : {};
}

class JobQueue {
  constructor(store) {
    this.store = store;
  }

  _now() {
    return this.store.now();
  }

  // Writes the given columns of one job. `raw` holds SQL expressions (no parameters).
  _set(id, values, raw = {}) {
    const parts = [];
    const args = [];
    for (const [col, v] of Object.entries(values)) { parts.push(`${col} = ?`); args.push(v); }
    for (const [col, expr] of Object.entries(raw)) parts.push(`${col} = ${expr}`);
    this.store.q(`UPDATE jobs SET ${parts.join(', ')} WHERE id = ?`).run(...args, id);
  }

  enqueue(kind, payload, idempotencyKey, { runAfter = 0 } = {}) {
    const known = this.store.q('SELECT id, run_after, state FROM jobs WHERE idempotency_key = ?').get(idempotencyKey);
    if (known) {
      // A repeat may only push a waiting job later, never earlier.
      if (known.state === 'queued' && runAfter > known.run_after) this._set(known.id, { run_after: runAfter });
      return { id: known.id, created: false, state: known.state };
    }
    const body = JSON.stringify(payload == null ? {} : payload);
    const res = this.store.q('INSERT INTO jobs (idempotency_key, kind, payload, created_at, run_after, state) VALUES (?, ?, ?, ?, ?, ?)')
      .run(idempotencyKey, kind, body, this._now(), runAfter || 0, 'queued');
    return { id: Number(res.lastInsertRowid), created: true, state: 'queued' };
  }

  claim(kinds = null) {
    const at = this._now();
    const wanted = Array.isArray(kinds) && kinds.length ? kinds : [];
    const kindClause = wanted.length ? `AND kind IN (${wanted.map(() => '?').join(', ')})` : '';
    // Ready = waiting and due, or "running" with a lease that ran out (its worker died).
    const sql = `SELECT * FROM jobs
      WHERE ((state = 'running' AND leased_until <= ?) OR (state = 'queued' AND run_after <= ?)) ${kindClause}
      ORDER BY run_after ASC, id ASC LIMIT 1`;
    const take = this.store.db.transaction(() => {
      const job = this.store.db.prepare(sql).get(at, at, ...wanted);
      if (job) this._set(job.id, { state: 'running', leased_until: at + JOBS.leaseMs }, { attempts: 'attempts + 1' });
      return job;
    });
    const job = take();
    if (!job) return null;
    return { id: job.id, kind: job.kind, payload: payloadOf(job.payload), attempts: job.attempts + 1 };
  }

  complete(id, { costUsd = 0 } = {}) {
    this._set(id, { state: 'done', error: null, leased_until: 0, finished_at: this._now() },
      { cost_usd: `cost_usd + ${money(costUsd)}` });
  }

  fail(id, error, { maxAttempts = 3, costUsd = 0, retryInMs = null } = {}) {
    const job = this.store.q('SELECT attempts FROM jobs WHERE id = ?').get(id);
    if (!job) return 'dead';
    const at = this._now();
    const giveUp = job.attempts >= maxAttempts;
    // Back-off doubles per attempt: 2, 4, 8 ... minutes unless the caller names a wait.
    const delay = retryInMs != null ? retryInMs : JOBS.retryBaseMs * (2 ** Math.max(0, job.attempts - 1));
    const next = giveUp ? 'dead' : 'queued';
    this._set(id, {
      state: next,
      error: String(error == null ? '' : error).slice(0, ERROR_CHARS),
      run_after: at + delay,
      leased_until: 0,
      finished_at: giveUp ? at : null,
    }, { cost_usd: `cost_usd + ${money(costUsd)}` });
    return next;
  }

  // Puts a claimed job back without counting the try (budget waits, not failures).
  defer(id, waitMs) {
    this._set(id, { state: 'queued', leased_until: 0, run_after: this._now() + money(waitMs) },
      { attempts: 'MAX(0, attempts - 1)' });
  }

  spentSince(since) {
    const r = this.store.q('SELECT TOTAL(cost_usd) AS spent FROM jobs WHERE created_at >= ?').get(since);
    return money(r && r.spent);
  }

  ranSince(since, kind) {
    const r = this.store.q('SELECT COUNT(1) AS c FROM jobs WHERE created_at >= ? AND kind = ? AND attempts > 0').get(since, kind);
    return r ? r.c : 0;
  }

  counts() {
    const tally = Object.fromEntries(STATES.map((s) => [s, 0]));
    const rows = this.store.q('SELECT state AS s, COUNT(1) AS c FROM jobs GROUP BY state').all();
    for (const { s, c } of rows) if (Object.prototype.hasOwnProperty.call(tally, s)) tally[s] = c;
    return tally;
  }

  // Removes finished jobs (done or dead) that ended before `olderThan`.
  prune(olderThan) {
    const res = this.store.q("DELETE FROM jobs WHERE finished_at IS NOT NULL AND finished_at < ? AND state IN ('dead', 'done')").run(olderThan);
    return money(res.changes);
  }
}

module.exports = { JobQueue };
