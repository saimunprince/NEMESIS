'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// The single way anything is written into memory.db, plus the reads the rest of the memory core
// shares. Each write masks secrets, computes the search forms (fold, skeleton, script), leaves
// an audit row and respects the limits. Nothing disappears silently; a limit refuses a write
// (with a reason) rather than shortening it; and something the user made us forget is only
// learned again when the user personally says it again.

const crypto = require('crypto');
const { redactSecrets } = require('./secrets');
const { foldText, skeleton, normalizeForSearch, queryTokens, contentHash, STOPWORDS } = require('./normalize');
const C = require('./config');

const { LIMITS, TURN_FLAGS } = C;

const EXPORT_FORMAT = 'jarvis-memory-export';
const EXPORT_VERSION = 2;
const ENTITY_KINDS = ['person', 'project', 'org', 'place', 'thing'];
const ENTITY_ROLES = ['subject', 'mention'];
const LIVE = ['active', 'candidate'];
const LIVE_SQL = "('candidate', 'active')";
const RESOLUTIONS = new Set(['open', 'expired', 'dismissed', 'done']);
const CUE_TYPES = new Set(['time', 'event', 'context']);
// Origins that mean the user (or the assistant on the user's word) said it on purpose.
const ON_PURPOSE = new Set(['assistant_tool', 'stated', 'manual']);
const ONLY_PLACEHOLDERS = /^(\[redacted [a-z_]+\]\s*)+$/;
// Small words ignored when two phrasings are compared for near-duplicates.
const SOFT_WORDS = new Set(['really', 'actually', 'very', 'just', 'also', 'now', 'the', 'an', 'a', 'hai', 'hain', 'bhi', 'ki', 'ka', 'ke']
  .map((w) => foldText(w)));
const ERASED = '[removed by user]';
const FORGOTTEN_BIT = TURN_FLAGS.forgotten;

// ── small helpers ────────────────────────────────────────────────────────────────────────────

const tidy = (x) => (x == null ? '' : String(x).replace(/\s+/g, ' ').trim());
const upTo = (s, n) => (s.length <= n ? s : s.slice(0, n));
const withDots = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const safeText = (x) => redactSecrets(tidy(x)).text;
const positiveTime = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const makeUid = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
const params = (n) => new Array(n).fill('?').join(', ');
const asList = (v) => {
  if (Array.isArray(v)) return v;
  return v == null ? [] : [v];
};
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function sessionKey(channel, sessionId) {
  return `${channel}:${sessionId}`;
}

function scopesFor(characterId) {
  return characterId ? ['user', `character:${characterId}`] : ['user'];
}

function parseJson(raw, fallback) {
  let value;
  try { value = JSON.parse(raw); } catch { return fallback; }
  return value == null ? fallback : value;
}

// Of the shorter phrase's content words, the share the other phrase has too (one-word phrases
// must match exactly).
function wordOverlap(a, b) {
  const set = (s) => [...new Set(queryTokens(String(s || '')).map((t) => t.fold))];
  const left = set(a);
  const right = set(b);
  if (left.length === 0 || right.length === 0) return 0;
  if (Math.min(left.length, right.length) < 2) {
    return left.length === right.length && left.every((w) => right.includes(w)) ? 1 : 0;
  }
  const shorter = left.length <= right.length ? left : right;
  const other = new Set(shorter === left ? right : left);
  let shared = 0;
  for (const w of shorter) if (other.has(w)) shared += 1;
  return shared / shorter.length;
}

function isTentative(m) {
  return Boolean(m) && (m.status === 'candidate' || m.source === 'inferred' || m.origin === 'inferred');
}

function isUnconfirmed(m) {
  return Boolean(m) && m.origin === 'assistant_tool' && m.status === 'active' && Number(m.confidence) < 1;
}

// The provenance column for a new memory: the caller's own (only importers may say 'legacy'),
// else derived from its origin.
const SOURCE_BY_ORIGIN = {
  stated: 'user_said', manual: 'user_said',
  assistant_tool: 'tool', agent_action: 'tool',
  imported: 'imported', inferred: 'inferred',
};
function sourceFor(input, origin) {
  const asked = input && input.source;
  const allowed = C.MEMORY_SOURCES.includes(asked) && (asked !== 'legacy' || Boolean(input && input._import));
  if (allowed) return asked;
  return SOURCE_BY_ORIGIN[origin] || 'inferred';
}

function subjectKeyOf(raw) {
  return foldText(tidy(raw)).replace(/\s+/g, '_').slice(0, 80) || null;
}

const KIND_WORDS = {
  org: ['organisation', 'organization', 'company', 'team'],
  place: ['location', 'city', 'country'],
  thing: ['other', 'object'],
};
function entityKindOf(raw, fallback = 'thing') {
  const word = tidy(raw).toLowerCase();
  if (!word) return fallback;
  if (ENTITY_KINDS.includes(word)) return word;
  for (const [kind, words] of Object.entries(KIND_WORDS)) if (words.includes(word)) return kind;
  return 'thing';
}

function validity(m, now) {
  if (!m) return 'current';
  if (m.status === 'superseded') return 'replaced';
  if (m.valid_to != null && now >= m.valid_to) return 'expired';
  if (m.valid_from != null && now < m.valid_from) return 'upcoming';
  return 'current';
}

// Who acts (default per method) and why, from a method's options.
const byWhom = (opts, dflt) => ({ actor: opts.actor === undefined ? dflt : opts.actor, cause: opts.cause });
const no = (reason) => ({ ok: false, reason });
const missing = () => no('not_found');

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// Folded words minus the soft words (order and negations stay).
function essence(text) {
  return foldText(text).split(' ').filter((w) => w !== '' && !SOFT_WORDS.has(w));
}

// Folded trigger words, unique, at most the per-memory limit.
function triggerWords(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const word = foldText(tidy(raw));
    if (word.length < 2 || out.includes(word)) continue;
    if (out.length >= LIMITS.triggerWordsPerMemory) break;
    out.push(word);
  }
  return out;
}

const auditText = (v, max) => {
  if (v == null) return null;
  return upTo(typeof v === 'string' ? v : JSON.stringify(v), max);
};

// ── the store ────────────────────────────────────────────────────────────────────────────────

class MemoryStore {
  constructor(db, { now } = {}) {
    this.db = db;
    this.now = typeof now === 'function' ? now : Date.now;
    this._statements = new Map();
  }

  // Prepared statements are cached by their SQL text.
  q(sql) {
    let prepared = this._statements.get(sql);
    if (prepared === undefined) {
      prepared = this.db.prepare(sql);
      this._statements.set(sql, prepared);
    }
    return prepared;
  }

  _tx(fn) {
    return this.db.transaction(fn)();
  }

  // One whole row by a key column, or null.
  _byKey(table, column, value) {
    const found = this.q(`SELECT * FROM ${table} WHERE ${column} = ?`).get(value);
    return found === undefined ? null : found;
  }

  // INSERT from an object (column -> value). Returns the run info.
  _insert(table, row, verb = 'INSERT') {
    const cols = Object.keys(row);
    return this.q(`${verb} INTO ${table} (${cols.join(', ')}) VALUES (${params(cols.length)})`).run(...cols.map((c) => row[c]));
  }

  // UPDATE one row by id: `values` are bound, `raw` holds SQL expressions.
  _patch(table, id, values, raw = {}) {
    const sets = [];
    const args = [];
    for (const [col, v] of Object.entries(values)) { sets.push(`${col} = ?`); args.push(v); }
    for (const [col, expr] of Object.entries(raw)) sets.push(`${col} = ${expr}`);
    return this.q(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
  }

  // ── meta, pause, audit ─────────────────────────────────────────────────────────────────────

  getMeta(key, fallback = null) {
    const hit = this.q('SELECT value AS v FROM meta WHERE key = ?').get(key);
    return hit ? hit.v : fallback;
  }

  setMeta(key, value) {
    this._insert('meta', { value: String(value), key }, 'INSERT OR REPLACE');
  }

  isPaused() {
    return String(this.getMeta('paused')) === '1';
  }

  setPaused(paused, by) {
    const flag = paused ? 1 : 0;
    this.setMeta('paused', flag);
    this.audit(by === undefined ? 'user' : by, flag ? 'pause' : 'resume', 'store');
  }

  // Positional: who, what was done, the kind and id of the thing, its before/after, and why.
  audit(who, op, kind, target, before, after, why) {
    this._insert('memory_events', {
      op,
      actor: String(who || 'system'),
      target_kind: kind,
      target_id: target == null ? null : String(target),
      cause: why ? upTo(String(why), 500) : null,
      before: auditText(before, 2000),
      after: auditText(after, 2000),
      ts: this.now(),
    });
  }

  listAudit(opts = {}) {
    const { targetId, targetKind } = opts;
    const limit = opts.limit === undefined ? 100 : opts.limit;
    const one = Boolean(targetKind) && targetId != null;
    const filter = one ? 'WHERE target_kind = ? AND target_id = ?' : '';
    const newestFirst = this.q(`SELECT * FROM memory_events ${filter} ORDER BY rowid DESC LIMIT ?`);
    return one ? newestFirst.all(targetKind, String(targetId), limit) : newestFirst.all(limit);
  }

  // ── sessions and turns ─────────────────────────────────────────────────────────────────────

  // Flags and stored text for one incoming turn (secrets masked, length capped, markers set).
  _prepareTurn(t, external) {
    let flags = Number(t.flags) || 0;
    const cleaned = redactSecrets(String(t.text).trim());
    let text = cleaned.text;
    if (cleaned.found.length > 0) flags |= TURN_FLAGS.redacted;
    const cap = LIMITS.turnMaxChars;
    if (text.length > cap) {
      flags |= TURN_FLAGS.truncated;
      text = text.slice(0, cap);
    }
    const machineMade = C.AUTOMATED_PREFIXES.some((prefix) => text.startsWith(prefix));
    if (machineMade) flags |= TURN_FLAGS.automated;
    if (external) flags |= TURN_FLAGS.external;
    return { text, flags, secrets: cleaned.found.length };
  }

  appendTurns({ channel, sessionId, characterId, title, external, turns } = {}) {
    const sid = tidy(sessionId);
    const zero = { turnIds: [], added: 0, redacted: 0, updated: 0, skipped: 0 };
    if (!sid || !C.CHANNELS.includes(channel)) return { ok: false, sessionKey: '', ...zero };
    const key = sessionKey(channel, sid);
    if (this.isPaused()) return { ok: true, paused: true, sessionKey: key, ...zero };

    const who = characterId ? upTo(tidy(characterId), 80) : null;
    const out = { ok: true, sessionKey: key, ...zero };
    let latest = 0;
    this._tx(() => {
      for (const t of Array.isArray(turns) ? turns : []) {
        const usable = t && C.SPEAKERS.includes(t.speaker) && String(t.text || '').trim();
        if (!usable) { out.skipped += 1; continue; }
        const { text, flags, secrets } = this._prepareTurn(t, external);
        out.redacted += secrets;
        const ts = positiveTime(Number(t.ts)) || this.now();
        const ref = (t.sourceRef && upTo(tidy(t.sourceRef), 200)) || null;

        if (!this.getSession(key)) {
          this._insert('sessions', {
            id: key, channel, character_id: who, title: title ? upTo(tidy(title), 200) : null, started_at: ts, last_turn_at: ts,
          });
        }
        const forms = normalizeForSearch(text);
        if (ref) {
          // The same source line again: keep the longer text (a transcript that grew), never a copy.
          const prior = this.q('SELECT id, flags, text FROM turns WHERE source_ref = ? AND channel = ?').get(ref, channel);
          if (prior) {
            if (text.length > prior.text.length && text !== prior.text) {
              this._patch('turns', prior.id, { flags: prior.flags | flags, script: forms.script, skel: forms.skel, fold: forms.fold, text });
              out.turnIds.push(prior.id);
              out.updated++;
            } else out.skipped++;
            continue;
          }
        }
        const info = this._insert('turns', {
          session_id: key, channel, speaker: t.speaker, character_id: who, ts,
          text, fold: forms.fold, skel: forms.skel, script: forms.script,
          flags, source_ref: ref, created_at: this.now(),
        });
        out.turnIds.push(Number(info.lastInsertRowid));
        out.added++;
        latest = Math.max(latest, ts);
      }
      if (out.added > 0) {
        this.q(`UPDATE sessions SET ended_at = NULL, character_id = COALESCE(?, character_id),
          external_content = MAX(?, external_content), last_turn_at = MAX(?, last_turn_at), turn_count = ? + turn_count WHERE id = ?`)
          .run(who, external ? 1 : 0, latest, out.added, key);
      }
    });
    return out;
  }

  /** The assistant read outside content during this conversation; false when there is no such session yet. */
  markExternal(key) {
    return Number(this.q('UPDATE sessions SET external_content = 1 WHERE id = ?').run(key).changes) > 0;
  }

  endSession(channel, sessionId) {
    const key = sessionKey(channel, tidy(sessionId));
    this._patch('sessions', key, { ended_at: this.now() });
    return key;
  }

  getSession(key) {
    return this._byKey('sessions', 'id', key);
  }

  listSessions(opts = {}) {
    const { channel } = opts;
    const offset = opts.offset === undefined ? 0 : opts.offset;
    const limit = opts.limit === undefined ? 50 : opts.limit;
    const page = [limit, offset];
    if (!channel) return this.q('SELECT * FROM sessions ORDER BY last_turn_at DESC LIMIT ? OFFSET ?').all(...page);
    return this.q('SELECT * FROM sessions WHERE channel = ? ORDER BY last_turn_at DESC LIMIT ? OFFSET ?').all(channel, ...page);
  }

  getTurns(key, opts = {}) {
    const limit = opts.limit === undefined ? 2000 : opts.limit;
    const afterId = opts.afterId === undefined ? 0 : opts.afterId;
    const sql = 'SELECT * FROM turns WHERE session_id = ? AND rowid > ? ORDER BY rowid LIMIT ?';
    return this.q(sql).all(key, afterId, limit);
  }

  getTurn(id) {
    return this._byKey('turns', 'rowid', id);
  }

  // The turn with up to `radius` neighbours on each side within its session.
  getTurnWindow(turnId, radius = 1) {
    const centre = this.getTurn(turnId);
    if (!centre) return [];
    const near = (cmp, dir) => this.q(`SELECT * FROM turns WHERE rowid ${cmp} ? AND session_id = ? ORDER BY rowid ${dir} LIMIT ?`)
      .all(centre.id, centre.session_id, radius);
    const earlier = near('<', 'DESC').reverse();
    return [...earlier, centre, ...near('>', 'ASC')];
  }

  sessionsNeedingDigest(now = this.now(), quietMs = C.DIGEST.quietMs) {
    const quietSince = now - quietMs;
    const owed = this.q(`SELECT ses.* FROM sessions AS ses
      WHERE ses.last_turn_at <= ? AND ses.digest_attempts < ?
      AND (SELECT MAX(tn.rowid) FROM turns AS tn WHERE tn.session_id = ses.id) > ses.digested_upto
      ORDER BY ses.last_turn_at`);
    return owed.all(quietSince, C.DIGEST.maxAttempts);
  }

  markDigested(key, uptoTurnId) {
    this._patch('sessions', key, { digest_attempts: 0 }, { digested_upto: `MAX(digested_upto, ${Number(uptoTurnId) || 0})` });
  }

  bumpDigestAttempt(key) {
    this._patch('sessions', key, {}, { digest_attempts: 'digest_attempts + 1' });
  }

  // Conversation list for the "what did we talk about" view: optional word filter (all words,
  // LIKE on folded text), newest first, at most 20.
  conversations({ sinceTs = 0, untilTs = this.now(), query = '', limit = 8 } = {}) {
    const words = foldText(String(query || '')).split(' ').filter((w) => w.length >= 2).slice(0, 6);
    let max = Number(limit);
    if (!Number.isFinite(max)) max = 8;
    max = Math.max(1, Math.min(20, Math.floor(max)));
    const patterns = words.map((w) => `%${escapeLike(w)}%`);
    const wordSql = words.map(() => "x.fold LIKE ? ESCAPE '\\'").join(' AND ');
    const shown = `(x.flags & ${FORGOTTEN_BIT}) = 0 AND x.speaker <> 'awareness'`;
    const extra = words.length ? ` AND ${wordSql}` : '';
    const found = this.q(`SELECT s.* FROM sessions AS s
      WHERE s.started_at <= ? AND s.last_turn_at >= ?
        AND EXISTS (SELECT 1 FROM turns AS x WHERE x.session_id = s.id AND ${shown}${extra})
      ORDER BY s.last_turn_at DESC LIMIT ?`).all(untilTs, sinceTs, ...patterns, max);
    return found.map((s) => {
      const first = this.q(`SELECT text FROM turns AS x WHERE x.session_id = ? AND (x.flags & ${FORGOTTEN_BIT}) = 0 AND x.speaker = 'user' ORDER BY x.rowid LIMIT 1`).get(s.id);
      const topics = this.q('SELECT title FROM episodes WHERE session_id = ? ORDER BY start_ts LIMIT 4').all(s.id).map((r) => r.title);
      let matches = [];
      if (words.length) {
        matches = this.q(`SELECT text, speaker FROM turns AS x WHERE x.session_id = ? AND ${shown} AND ${wordSql} ORDER BY x.rowid LIMIT 2`)
          .all(s.id, ...patterns).map((r) => ({ speaker: r.speaker, text: withDots(r.text, 200) }));
      }
      return {
        id: s.id,
        title: s.title || '',
        channel: s.channel,
        turns: s.turn_count,
        startedAt: s.started_at,
        lastTurnAt: s.last_turn_at,
        opening: first ? withDots(tidy(first.text), 160) : '',
        topics,
        matches,
      };
    });
  }

  // ── memories ───────────────────────────────────────────────────────────────────────────────

  // Search forms of a memory: its texts, triggers and the names of linked entities.
  _searchFormsFor(memoryId, text, textEn, triggers) {
    const parts = [text, textEn, ...triggers];
    if (memoryId) for (const link of this.entityNames(memoryId)) parts.push(link.name, link.alias);
    return normalizeForSearch(parts.filter(Boolean).join(' '));
  }

  _refreshSearch(memoryId) {
    const row = this.q('SELECT triggers, text_en, text_original FROM memories WHERE rowid = ?').get(memoryId);
    if (!row) return;
    const forms = this._searchFormsFor(memoryId, row.text_original, row.text_en, parseJson(row.triggers, []));
    this._patch('memories', memoryId, { skel: forms.skel, fold: forms.fold });
  }

  _pinRoom(extraChars) {
    const used = this.pinnedUsage();
    if (used.count >= LIMITS.pinnedMax) return `pin_limit_count:${LIMITS.pinnedMax}`;
    return used.chars + extraChars > LIMITS.pinnedMaxChars ? `pin_limit_chars:${LIMITS.pinnedMaxChars}` : null;
  }

  // The live memory this text repeats: same content hash, or (for live writes) the same words
  // apart from soft words, same type and scope.
  _findDuplicate(text, hash, type, scope, statusLive) {
    const same = this.q(`SELECT id FROM memories WHERE NOT deleted AND scope = ? AND content_hash = ? AND status IN ${LIVE_SQL}
      ORDER BY rowid LIMIT 1`).get(scope, hash);
    if (same) return { id: same.id, near: false };
    if (!statusLive) return null;
    const words = essence(text);
    if (words.length < 2) return null;
    const ftsQuery = [...new Set(words)].map((w) => `"${w.split('"').join('""')}"`).join(' ');
    let candidates;
    try {
      candidates = this.q(`SELECT mem.id AS id, mem.text_original AS t FROM memories_uni JOIN memories AS mem ON mem.rowid = memories_uni.rowid
        WHERE memories_uni MATCH ? AND NOT mem.deleted AND mem.scope = ? AND mem.type = ? AND mem.status IN ${LIVE_SQL}
        ORDER BY mem.rowid`).all(ftsQuery, scope, type);
    } catch {
      return null;
    }
    const target = words.join(' ');
    const hit = candidates.find((c) => essence(c.t).join(' ') === target);
    return hit ? { id: hit.id, near: true } : null;
  }

  // Links named entities (given ones, then names already known that appear in the text).
  _linkEntities(memoryId, entities, text) {
    let changed = false;
    for (const e of Array.isArray(entities) ? entities : []) {
      if (!e || typeof e !== 'object') continue;
      const eid = this.upsertEntity({ name: e.name, kind: e.kind || e.type, aliases: e.aliases });
      if (eid && this.linkEntity(memoryId, eid, e.role || 'mention')) changed = true;
    }
    for (const eid of this.entitiesNamedIn(text)) if (this.linkEntity(memoryId, eid, 'mention')) changed = true;
    return changed;
  }

  // A repeat of a live memory: count it as more evidence, upgrade a guess the user now states.
  _absorbDuplicate(dup, input, ctx) {
    this._tx(() => {
      this.reinforce(dup.id, {
        promote: ctx.status === 'active' && ctx.source !== 'inferred',
        sourceSession: input.sourceSession || null,
        evidence: input.evidence || [],
      });
      const before = this.getMemory(dup.id);
      if (before && before.source !== 'user_said' && ctx.source === 'user_said' && ctx.status === 'active') {
        this._patch('memories', dup.id, { updated_at: ctx.now, status: 'active', confidence: 1, origin: ctx.origin, source: 'user_said' });
        this.audit(ctx.actor, 'confirm', 'memory', dup.id, { source: before.source, status: before.status },
          { source: 'user_said', status: 'active' }, input.cause);
      }
      if (input.pinned) this.setPinned(dup.id, true, { actor: ctx.actor });
      if (!input._import && this._linkEntities(dup.id, input.entities, `${ctx.text} ${ctx.textEn}`)) this._refreshSearch(dup.id);
    });
  }

  addMemory(input = {}) {
    const actor = input.actor || 'system';
    const text = safeText(input.text);
    if (!text) return no('empty');
    if (text.length > LIMITS.memoryMaxChars) return no('too_long');
    if (ONLY_PLACEHOLDERS.test(text)) return no('secret_only');

    const now = this.now();
    const textEn = upTo(safeText(input.textEn), LIMITS.memoryMaxChars);
    const type = C.MEMORY_TYPES.includes(input.type) ? input.type : 'other';
    const origin = C.ORIGINS.includes(input.origin) ? input.origin : 'inferred';
    const source = sourceFor(input, origin);
    const scope = tidy(input.scope) || 'user';
    const guess = source === 'inferred';
    let status = guess ? 'candidate' : 'active';
    if (C.MEMORY_STATUSES.includes(input.status)) status = input.status;
    const hash = contentHash(text);

    // A forgotten text comes back only when the user deliberately says it again.
    if (this.isTombstoned(hash)) {
      if (!(ON_PURPOSE.has(origin) && input.userRequested)) return no('forgotten');
      this.q('DELETE FROM tombstones WHERE content_hash = ?').run(hash);
    }

    const live = LIVE.includes(status);
    const dup = this._findDuplicate(text, hash, type, scope, live);
    if (dup) {
      if (input.onDuplicate === 'skip') return { ok: true, id: dup.id, duplicateOf: dup.id, near: dup.near, skipped: true };
      this._absorbDuplicate(dup, input, { actor, now, status, source, origin, text, textEn });
      return { ok: true, id: dup.id, duplicateOf: dup.id, near: dup.near };
    }

    // Validity window. A given start after the end is pulled back to the end; a derived one is dropped.
    const validTo = positiveTime(input.validTo);
    const givenFrom = positiveTime(input.validFrom);
    const mentionedAt = positiveTime(input.mentionedAt);
    let validFrom = givenFrom !== null ? givenFrom : (mentionedAt || now);
    if (validTo !== null && validTo < validFrom) validFrom = givenFrom !== null ? validTo : null;
    const alreadyOver = validTo !== null && validTo <= now;

    // Same subject: a stated fact replaces the old one; a guess only stands beside stated facts.
    const subjectKey = subjectKeyOf(input.subjectKey);
    const replaced = [];
    const rivals = [];
    if (subjectKey && live && !alreadyOver) {
      const sameSubject = this.q(`SELECT * FROM memories WHERE NOT deleted AND scope = ? AND subject_key = ? AND content_hash <> ?
        AND status IN ${LIVE_SQL} ORDER BY rowid`).all(scope, subjectKey, hash);
      const weak = guess || status === 'candidate';
      for (const row of sameSubject) {
        if (input._import || (weak && !isTentative(row))) rivals.push(row);
        else replaced.push(row);
      }
      if (rivals.length > 0 && status === 'active') status = 'candidate';
    }

    let confidence = Number(input.confidence);
    if (Number.isFinite(confidence)) confidence = clamp01(confidence);
    else confidence = guess ? 0.6 : 1;
    if (guess) confidence = Math.min(C.INFERRED_MAX_CONFIDENCE, confidence);

    let uid = null;
    const offered = input._import && typeof input.uid === 'string' && /^m_[a-z0-9]{6,40}$/i.test(input.uid);
    if (offered && !this.q('SELECT 1 FROM memories WHERE uid = ?').get(input.uid)) uid = input.uid;
    if (uid === null) uid = makeUid('m');

    if (input.pinned) {
      const noRoom = this._pinRoom(text.length);
      if (noRoom) return no(noRoom);
    }

    const triggers = triggerWords(input.triggers);
    const sal = input.salience || {};
    const num = (v, dflt = 0) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
    const trust = Number.isFinite(Number(input.trustTier)) && input.trustTier ? Number(input.trustTier) : (guess ? 2 : 1);

    let id;
    this._tx(() => {
      const forms = this._searchFormsFor(null, text, textEn, triggers);
      const info = this._insert('memories', {
        uid,
        text_original: text,
        text_en: textEn,
        type,
        scope,
        status,
        origin,
        source,
        confidence,
        trust_tier: trust,
        sensitivity: input.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
        pinned: input.pinned && status === 'active' ? 1 : 0,
        triggers: JSON.stringify(triggers),
        fold: forms.fold,
        skel: forms.skel,
        content_hash: hash,
        subject_key: subjectKey,
        source_ref: input.sourceRef ? upTo(tidy(input.sourceRef), 300) || null : null,
        source_session: input.sourceSession || null,
        evidence_count: 1,
        session_count: 1,
        event_start: positiveTime(input.eventStart),
        event_end: positiveTime(input.eventEnd),
        mentioned_at: mentionedAt || now,
        recorded_at: now,
        valid_from: validFrom,
        valid_to: validTo,
        sal_explicit: num(sal.explicit, ON_PURPOSE.has(origin) ? 1 : 0),
        sal_future: num(sal.future),
        sal_emotion: num(sal.emotion),
        sal_surprise: num(sal.surprise),
        created_by: input.createdBy || actor,
        prompt_version: input.promptVersion || null,
        updated_at: now,
      });
      id = Number(info.lastInsertRowid);

      const endsAt = givenFrom !== null && validFrom <= now ? validFrom : now;
      for (const old of replaced) {
        this._retire(old.id, id, endsAt, now);
        if (old.pinned && status === 'active') this._patch('memories', id, { pinned: 1 });
        this.audit(actor, 'supersede', 'memory', old.id, { text: old.text_original }, { by: id }, 'contradiction');
      }
      for (const other of rivals) this.audit(actor, 'contradiction', 'memory', id, null, { conflictsWith: other.id }, 'subject_key');
      for (const ev of Array.isArray(input.evidence) ? input.evidence : []) this._addEvidence(id, ev);
      if (this._linkEntities(id, input.entities, `${text} ${textEn}`)) this._refreshSearch(id);
      this.audit(actor, 'add', 'memory', id, null, { text, type, status, source }, input.cause);
    });

    const result = { ok: true, id, uid };
    if (replaced.length > 0) result.superseded = replaced.map((r) => r.id);
    if (rivals.length > 0) result.contradicts = rivals.map((r) => r.id);
    return result;
  }

  // Marks a memory replaced by `byId`, its validity ending at `endsAt` (or earlier if already set).
  _retire(oldId, byId, endsAt, now) {
    this._patch('memories', oldId, { superseded_by: byId, pinned: 0, updated_at: now, status: 'superseded' },
      { valid_to: `MIN(COALESCE(valid_to, ${endsAt}), ${endsAt})` });
  }

  _addEvidence(memoryId, ev) {
    if (!ev || typeof ev !== 'object') return;
    const turnId = Number(ev.turnId) > 0 ? Number(ev.turnId) : null;
    const turn = turnId ? this.getTurn(turnId) : null;
    this._insert('memory_evidence', {
      memory_id: memoryId,
      quote: upTo(tidy(ev.quote), 400),
      turn_id: turnId,
      session_id: turn ? turn.session_id : (ev.sessionId || null),
      created_at: this.now(),
    });
  }

  // More evidence for a memory: session count, confidence for guesses, promotion of candidates.
  reinforce(id, opts = {}) {
    const m = this.getMemory(id);
    const promote = opts.promote === undefined ? false : opts.promote;
    const sourceSession = opts.sourceSession === undefined ? null : opts.sourceSession;
    const evidence = opts.evidence === undefined ? [] : opts.evidence;
    if (!m) return false;
    const now = this.now();
    this._tx(() => {
      for (const ev of Array.isArray(evidence) ? evidence : []) this._addEvidence(id, ev);
      const seen = new Set(this.q('SELECT DISTINCT session_id AS s FROM memory_evidence WHERE session_id IS NOT NULL AND memory_id = ?')
        .all(id).map((r) => r.s));
      for (const extra of [m.source_session, sourceSession]) if (extra) seen.add(extra);
      const sessions = Math.max(seen.size, m.session_count);
      const promoted = m.status === 'candidate' && (promote || sessions >= C.DIGEST.promoteAfterSessions);
      let confidence = m.confidence;
      if (m.source === 'inferred' || m.origin === 'inferred') {
        const raised = promoted ? Math.max(0.9, m.confidence) : Math.min(0.9, m.confidence + 0.1);
        confidence = Math.min(raised, C.INFERRED_MAX_CONFIDENCE);
      }
      this._patch('memories', id, {
        status: promoted ? 'active' : m.status, confidence, session_count: sessions, mentioned_at: now, updated_at: now,
      }, { evidence_count: 'evidence_count + 1' });
      if (promoted) this.audit('system', 'promote', 'memory', id, { status: 'candidate' }, { status: 'active' }, 'evidence');
    });
    return true;
  }

  getMemory(id) {
    return this.q('SELECT * FROM memories WHERE rowid = ? AND NOT deleted').get(id) || null;
  }

  getMemoryByUid(uid) {
    return this.q('SELECT * FROM memories WHERE uid = ? AND NOT deleted').get(uid) || null;
  }

  // Exactly one row whose uid starts with the (prefixed) short id, else null.
  _byShortId(table, prefix, short) {
    let wanted = String(short || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (wanted.length < 6) return null;
    if (!wanted.startsWith(`${prefix}_`)) wanted = `${prefix}_${wanted}`;
    const alive = table === 'memories' ? ' AND NOT deleted' : '';
    const rows = this.q(`SELECT * FROM ${table} WHERE uid LIKE ? ESCAPE '\\'${alive} LIMIT 2`).all(`${escapeLike(wanted)}%`);
    return rows.length === 1 ? rows[0] : null;
  }

  findMemoryByShortId(short) {
    return this._byShortId('memories', 'm', short);
  }

  getEvidence(memoryId) {
    return this.q(`SELECT ev.*, tu.ts AS turn_ts, tu.speaker AS turn_speaker, tu.text AS turn_text
      FROM memory_evidence AS ev LEFT JOIN turns AS tu ON tu.rowid = ev.turn_id
      WHERE ev.memory_id = ? ORDER BY ev.rowid`).all(memoryId);
  }

  listMemories({ status = LIVE, type, scopes, pinned, limit = 200, offset = 0, order } = {}) {
    const conds = ['NOT deleted'];
    const args = [];
    const add = (sql, ...values) => { conds.push(sql); args.push(...values); };
    const wanted = asList(status);
    if (wanted.length) add(`status IN (${params(wanted.length)})`, ...wanted);
    if (type) add('type = ?', type);
    if (Array.isArray(scopes) && scopes.length) add(`scope IN (${params(scopes.length)})`, ...scopes);
    if (typeof pinned === 'boolean') add('pinned = ?', pinned ? 1 : 0);
    const base = 'pinned DESC, mentioned_at DESC, rowid DESC';
    const sort = order === 'type' ? `type, ${base}` : base;
    const count = Math.max(1, Math.min(1000, Number(limit) || 200));
    const skip = Math.max(0, Number(offset) || 0);
    return this.db.prepare(`SELECT * FROM memories WHERE ${conds.join(' AND ')} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(...args, count, skip);
  }

  updateMemory(id, patch = {}, opts = {}) {
    const { actor, cause } = byWhom(opts, 'user');
    const m = this.getMemory(id);
    if (m === null) return missing();
    const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);
    let text = m.text_original;
    if (has('text')) {
      text = safeText(patch.text);
      if (!text) return no('empty');
      if (text.length > LIMITS.memoryMaxChars) return no('too_long');
    }
    const textEn = has('textEn') ? upTo(safeText(patch.textEn), LIMITS.memoryMaxChars) : m.text_en;
    const oldTriggers = parseJson(m.triggers, []);
    const triggers = Array.isArray(patch.triggers) ? triggerWords(patch.triggers) : oldTriggers;
    const type = C.MEMORY_TYPES.includes(patch.type) ? patch.type : m.type;
    const sensitivity = ['sensitive', 'normal'].includes(patch.sensitivity) ? patch.sensitivity : m.sensitivity;
    const scope = has('scope') && tidy(patch.scope) ? tidy(patch.scope) : m.scope;
    // null clears a time; an invalid value keeps the old one.
    const timeField = (k, old) => {
      if (!has(k)) return old;
      if (patch[k] === null) return null;
      return positiveTime(patch[k]) === null ? old : patch[k];
    };
    const validFrom = timeField('validFrom', m.valid_from);
    const validTo = timeField('validTo', m.valid_to);
    // An edit by the user makes the memory theirs: stated, confirmed, active.
    const byUser = actor === 'user';
    const origin = byUser ? 'manual' : m.origin;
    const source = byUser ? 'user_said' : m.source;
    const status = byUser && m.status === 'candidate' ? 'active' : m.status;
    const confidence = byUser ? 1 : m.confidence;
    const now = this.now();
    this._tx(() => {
      this._patch('memories', id, {
        content_hash: contentHash(text),
        text_original: text,
        text_en: textEn,
        triggers: JSON.stringify(triggers),
        type,
        scope,
        sensitivity,
        valid_to: validTo,
        valid_from: validFrom,
        source,
        origin,
        status,
        confidence,
        updated_at: now,
      });
      if (text !== m.text_original) for (const eid of this.entitiesNamedIn(`${text} ${textEn}`)) this.linkEntity(id, eid, 'mention');
      this._refreshSearch(id);
      const before = { text: m.text_original, type: m.type, triggers: oldTriggers, valid_to: m.valid_to };
      this.audit(actor, 'update', 'memory', id, before, { text, type, triggers, valid_to: validTo }, cause);
    });
    return { ok: true, id };
  }

  setPinned(id, pinned, opts = {}) {
    const { actor } = byWhom(opts, 'user');
    const m = this.getMemory(id);
    if (m === null) return missing();
    const flag = pinned ? 1 : 0;
    if (m.pinned === flag) return { ok: true };
    if (flag === 1) {
      if (m.status !== 'active') return no('not_active');
      const noRoom = this._pinRoom(m.text_original.length);
      if (noRoom) return no(noRoom);
    }
    this._patch('memories', id, { updated_at: this.now(), pinned: flag });
    this.audit(actor, flag ? 'pin' : 'unpin', 'memory', id, null, null, null);
    return { ok: true };
  }

  pinnedUsage() {
    const row = this.q(`SELECT TOTAL(LENGTH(text_original)) AS used, COUNT(1) AS n FROM memories
      WHERE NOT deleted AND pinned = 1 AND status = 'active'`).get();
    return { count: row.n, chars: Number(row.used) || 0, max: LIMITS.pinnedMax, maxChars: LIMITS.pinnedMaxChars };
  }

  // A new version of a memory: the old one ends (and hands over its pin when the new one is active).
  supersede(oldId, input = {}, opts = {}) {
    const { actor, cause } = byWhom(opts, 'system');
    const old = this.getMemory(oldId);
    if (!old) return this.addMemory({ ...input, actor, cause });
    const inherited = { type: old.type, scope: old.scope, sensitivity: old.sensitivity, triggers: parseJson(old.triggers, []) };
    const res = this.addMemory({ ...inherited, ...input, pinned: false, actor, cause });
    if (!res.ok || res.id === oldId) return res;
    const now = this.now();
    const start = positiveTime(input.validFrom);
    const endsAt = start !== null && start <= now ? start : now;
    this._tx(() => {
      this._retire(oldId, res.id, endsAt, now);
      if (old.pinned) this.q("UPDATE memories SET pinned = 1 WHERE status = 'active' AND id = ?").run(res.id);
      this.audit(actor, 'supersede', 'memory', oldId, { text: old.text_original }, { by: res.id }, cause);
    });
    return res;
  }

  weaken(id, amount = 0.2, opts = {}) {
    const { actor, cause } = byWhom(opts, 'system');
    const m = this.getMemory(id);
    if (!m) return false;
    const lowered = Math.max(0.1, m.confidence - amount);
    this._patch('memories', id, { updated_at: this.now(), confidence: lowered });
    this.audit(actor, 'weaken', 'memory', id, { confidence: m.confidence }, { confidence: lowered }, cause);
    return true;
  }

  // Soft: retracted, tombstoned, its evidence turns hidden. Hard: the row and the quoted words in
  // the turns are erased, and the audit rows lose their text.
  forgetMemory(id, opts = {}) {
    const { actor, cause } = byWhom(opts, 'user');
    const hard = opts.hard === undefined ? false : opts.hard;
    const m = this.getMemory(id);
    if (m === null) return missing();
    const now = this.now();
    this._tx(() => {
      this._insert('tombstones', { note: hard ? 'hard' : 'soft', content_hash: m.content_hash, created_at: now }, 'INSERT OR IGNORE');
      const proofs = this.q('SELECT quote, turn_id FROM memory_evidence WHERE turn_id IS NOT NULL AND memory_id = ?').all(id);
      if (!hard) {
        this.hideTurns(proofs.map((p) => p.turn_id));
        this._patch('memories', id, { status: 'retracted', valid_to: now, updated_at: now, pinned: 0 });
        this.audit(actor, 'forget', 'memory', id, { text: m.text_original }, null, cause);
        return;
      }
      for (const p of proofs) {
        if (!p.quote) continue;
        const turn = this.getTurn(p.turn_id);
        if (!turn) continue;
        const pos = turn.text.toLowerCase().indexOf(p.quote.toLowerCase());
        const rest = pos < 0 ? ERASED : `${turn.text.slice(0, pos)}${ERASED}${turn.text.slice(pos + p.quote.length)}`;
        const forms = normalizeForSearch(rest);
        this._patch('turns', turn.id, { text: rest, fold: forms.fold, skel: forms.skel, script: forms.script },
          { flags: `flags | ${TURN_FLAGS.redacted}` });
      }
      this.q('UPDATE memories SET superseded_by = NULL WHERE superseded_by = ?').run(id);
      this.q('DELETE FROM memories WHERE rowid = ?').run(id);
      this.q("UPDATE memory_events SET after = NULL, before = NULL WHERE target_id = ? AND target_kind = 'memory'").run(String(id));
      this.audit(actor, 'hard_forget', 'memory', id, null, null, cause);
    });
    return { ok: true, hard: Boolean(hard) };
  }

  // Clears before/after of audit rows written before a hard forget of the same memory.
  scrubForgottenAudit() {
    const res = this.q(`UPDATE memory_events SET after = NULL, before = NULL
      WHERE target_kind = 'memory' AND op <> 'hard_forget' AND (after IS NOT NULL OR before IS NOT NULL)
        AND EXISTS (SELECT 1 FROM memory_events AS gone
          WHERE gone.op = 'hard_forget' AND gone.target_kind = 'memory'
            AND gone.target_id = memory_events.target_id AND gone.rowid > memory_events.rowid)`).run();
    return Number(res.changes) || 0;
  }

  hideTurns(ids) {
    const list = Array.isArray(ids) ? ids : [];
    const hide = this.q(`UPDATE turns SET flags = flags | ${FORGOTTEN_BIT} WHERE rowid = ?`);
    list.forEach((tid) => hide.run(tid));
    return list.length;
  }

  isTombstoned(hash) {
    return this.q('SELECT 1 FROM tombstones WHERE content_hash = ?').get(hash) !== undefined;
  }

  markUsed(ids, mind, useful = false) {
    const at = this.now();
    for (const memId of Array.isArray(ids) ? ids : []) {
      this._insert('access_log', { mind: String(mind || 'voice'), useful: useful ? 1 : 0, memory_id: memId, ts: at });
      if (useful) this._patch('memories', memId, { last_used_at: at }, { useful_count: 'useful_count + 1' });
    }
  }

  // Times a memory proved useful, newest first (for the activation score).
  activationTimes(memoryId, limit = 12) {
    return this.q('SELECT ts FROM access_log WHERE useful = 1 AND memory_id = ? ORDER BY ts DESC LIMIT ?')
      .all(memoryId, limit).map((r) => r.ts);
  }

  // ── entities ───────────────────────────────────────────────────────────────────────────────

  // Finds an entity by any of its names (folded) or creates it; adds missing aliases.
  upsertEntity({ name, kind, type, aliases } = {}) {
    const main = upTo(tidy(name), 80);
    if (!main) return null;
    const spelled = [main, ...asList(aliases).map((a) => upTo(tidy(a), 80))].filter(Boolean);
    const forms = spelled.map((s) => ({ fold: foldText(s), skel: skeleton(s) })).filter((f) => f.fold);
    if (forms.length === 0) return null;
    const lookup = this.q('SELECT entity_id AS e FROM entity_aliases WHERE alias_fold = ? LIMIT 1');
    let eid = null;
    for (const f of forms) {
      const hit = lookup.get(f.fold);
      if (hit) { eid = hit.e; break; }
    }
    if (eid === null) {
      eid = Number(this._insert('entities', {
        canonical_name: main, type: entityKindOf(kind || type), uid: makeUid('e'), created_at: this.now(),
      }).lastInsertRowid);
    }
    for (const f of forms) this._insert('entity_aliases', { alias_skel: f.skel, alias_fold: f.fold, entity_id: eid }, 'INSERT OR IGNORE');
    return eid;
  }

  entityNames(memoryId) {
    return this.q(`SELECT ent.canonical_name AS name, al.alias_fold AS alias
      FROM memory_entities AS link
      JOIN entities AS ent ON ent.rowid = link.entity_id
      JOIN entity_aliases AS al ON al.entity_id = ent.rowid
      WHERE link.memory_id = ? ORDER BY ent.rowid, al.alias_fold`).all(memoryId);
  }

  entitiesByAliases(folds, skels = []) {
    const byFold = [...new Set(asList(folds).filter(Boolean))];
    const bySkel = [...new Set(asList(skels).filter((s) => s && s.length >= 3))];
    if (byFold.length + bySkel.length === 0) return [];
    const ors = [];
    if (byFold.length) ors.push(`alias_fold IN (${params(byFold.length)})`);
    if (bySkel.length) ors.push(`alias_skel IN (${params(bySkel.length)})`);
    return this.db.prepare(`SELECT DISTINCT entity_id AS e FROM entity_aliases WHERE ${ors.join(' OR ')} ORDER BY entity_id`)
      .all(...byFold, ...bySkel).map((r) => r.e);
  }

  // Memories linked to the entities: subject links first, then newest mention.
  entityHits(entityIds, limit = 30) {
    const ids = [...new Set(asList(entityIds))];
    if (ids.length === 0) return [];
    const rows = this.db.prepare(`SELECT mem.id AS id, MAX(mem.mentioned_at) AS latest,
        MAX(CASE link.role WHEN 'subject' THEN 1 ELSE 0 END) AS subj
      FROM memory_entities AS link JOIN memories AS mem ON mem.rowid = link.memory_id
      WHERE NOT mem.deleted AND mem.status <> 'retracted' AND link.entity_id IN (${params(ids.length)})
      GROUP BY mem.id ORDER BY subj DESC, latest DESC, mem.id DESC LIMIT ?`).all(...ids, limit);
    return rows.map((r) => ({ id: r.id, role: r.subj === 1 ? 'subject' : 'mention' }));
  }

  memoriesForEntities(ids, limit) {
    return this.entityHits(ids, limit).map((h) => h.id);
  }

  // Adds a link (or upgrades a mention to subject). True when something changed.
  linkEntity(memoryId, entityId, role = 'mention') {
    const wanted = ENTITY_ROLES.includes(role) ? role : 'mention';
    const current = this.q('SELECT role FROM memory_entities WHERE entity_id = ? AND memory_id = ?').get(entityId, memoryId);
    if (current === undefined) {
      this._insert('memory_entities', { role: wanted, entity_id: entityId, memory_id: memoryId });
      return true;
    }
    if (wanted !== 'subject' || current.role === 'subject') return false;
    this.q("UPDATE memory_entities SET role = 'subject' WHERE entity_id = ? AND memory_id = ?").run(entityId, memoryId);
    return true;
  }

  // Known entities whose alias appears in the text as a 1- to 4-word run.
  entitiesNamedIn(text) {
    const words = foldText(String(text || '')).split(' ').filter(Boolean);
    const runs = new Set();
    words.forEach((_, start) => {
      for (let len = 1; len <= 4 && start + len <= words.length; len++) {
        const run = words.slice(start, start + len).join(' ');
        if (run.length >= 3 && !(len === 1 && STOPWORDS.has(run))) runs.add(run);
      }
    });
    const all = [...runs];
    const hits = new Set();
    for (let at = 0; at < all.length; at += 400) {
      const batch = all.slice(at, at + 400);
      const rows = this.db.prepare(`SELECT DISTINCT entity_id AS e FROM entity_aliases WHERE alias_fold IN (${params(batch.length)})`).all(...batch);
      for (const r of rows) hits.add(r.e);
    }
    return [...hits].sort((x, y) => x - y);
  }

  _aliasesOf(entityId) {
    return this.q('SELECT alias_fold AS a FROM entity_aliases WHERE entity_id = ? ORDER BY alias_fold').all(entityId).map((r) => r.a);
  }

  _entityRow(e) {
    return { id: e.id, uid: e.uid, name: e.canonical_name, kind: e.type, aliases: this._aliasesOf(e.id), created_at: e.created_at };
  }

  getEntity(id) {
    const row = this.q('SELECT * FROM entities WHERE rowid = ?').get(id);
    return row ? this._entityRow(row) : null;
  }

  findEntity(name) {
    const fold = foldText(tidy(name));
    if (!fold) return null;
    const hit = this.q('SELECT entity_id AS e FROM entity_aliases WHERE alias_fold = ? LIMIT 1').get(fold);
    return hit ? this.getEntity(hit.e) : null;
  }

  listEntities({ kind, limit = 500 } = {}) {
    const count = Math.max(1, Math.min(2000, Number(limit) || 500));
    const byKind = kind ? 'WHERE ent.type = ?' : '';
    const rows = this.db.prepare(`SELECT ent.*,
        (SELECT COUNT(1) FROM memory_entities AS link JOIN memories AS mem ON mem.rowid = link.memory_id
          WHERE link.entity_id = ent.rowid AND NOT mem.deleted AND mem.status IN ${LIVE_SQL}) AS memoryCount
      FROM entities AS ent ${byKind} ORDER BY memoryCount DESC, LOWER(ent.canonical_name) LIMIT ?`)
      .all(...(kind ? [kind] : []), count);
    return rows.map((e) => ({ ...this._entityRow(e), memoryCount: e.memoryCount }));
  }

  entityMemories(entityId, { includePast = false, limit = 200 } = {}) {
    const statuses = includePast ? ['active', 'candidate', 'superseded'] : LIVE;
    const count = Math.max(1, Math.min(1000, Number(limit) || 200));
    const now = this.now();
    const rows = this.db.prepare(`SELECT mem.*, COALESCE(link.role, 'mention') AS link_role
      FROM memory_entities AS link JOIN memories AS mem ON mem.rowid = link.memory_id
      WHERE link.entity_id = ? AND NOT mem.deleted AND mem.status IN (${params(statuses.length)})
      ORDER BY mem.mentioned_at DESC, mem.rowid DESC LIMIT ?`).all(entityId, ...statuses, count);
    const withState = rows.map((m) => ({ ...m, validity: validity(m, now) }));
    return includePast ? withState : withState.filter((m) => m.validity !== 'expired');
  }

  // ── intentions ─────────────────────────────────────────────────────────────────────────────

  addIntention(input = {}) {
    const what = upTo(safeText(input.what), 300);
    if (!what) return no('empty');
    const hash = contentHash(what);
    if (input.createdBy === 'digest' && this.isTombstoned(`i:${hash}`)) return no('forgotten');
    const same = this.q("SELECT id FROM intentions WHERE content_hash = ? AND status = 'open' ORDER BY rowid LIMIT 1").get(hash);
    if (same) return { ok: true, id: same.id, duplicateOf: same.id };
    const conf = Number(input.confidence);
    const info = this._insert('intentions', {
      uid: makeUid('i'),
      content_hash: hash,
      what,
      what_en: upTo(safeText(input.whatEn), 300),
      quote: upTo(safeText(input.quote), 400),
      who_for: input.whoFor ? upTo(tidy(input.whoFor), 80) : null,
      cue_type: CUE_TYPES.has(input.cueType) ? input.cueType : 'time',
      cue_text: input.cueText ? upTo(tidy(input.cueText), 200) : null,
      due_ts: positiveTime(input.dueTs),
      expiry_ts: positiveTime(input.expiryTs),
      confidence: Number.isFinite(conf) ? clamp01(conf) : 1,
      scope: tidy(input.scope) || 'user',
      character_id: input.characterId || null,
      source_turn: Number(input.sourceTurn) > 0 ? Number(input.sourceTurn) : null,
      source_session: input.sourceSession || null,
      created_by: input.createdBy || 'system',
      created_at: this.now(),
    });
    const id = Number(info.lastInsertRowid);
    this.audit(input.actor || input.createdBy || 'system', 'add', 'intention', id, null, { what }, input.cause);
    return { ok: true, id };
  }

  getIntention(id) {
    return this._byKey('intentions', 'rowid', id);
  }

  findIntentionByShortId(short) {
    return this._byShortId('intentions', 'i', short);
  }

  intentionsFromSession(key, createdBy) {
    if (!createdBy) return this.q('SELECT * FROM intentions WHERE source_session = ? ORDER BY rowid').all(key);
    return this.q('SELECT * FROM intentions WHERE created_by = ? AND source_session = ? ORDER BY rowid').all(createdBy, key);
  }

  // By due time (or creation time when undated), then id.
  listIntentions({ status = 'open', limit = 100 } = {}) {
    const wanted = asList(status);
    const count = Math.max(1, Number(limit) || 100);
    const where = wanted.length ? `WHERE status IN (${params(wanted.length)})` : '';
    return this.db.prepare(`SELECT * FROM intentions ${where} ORDER BY COALESCE(due_ts, created_at), rowid LIMIT ?`).all(...wanted, count);
  }

  dueIntentions({ now = this.now(), aheadMs = 0, scopes = ['user'] } = {}) {
    const visible = Array.isArray(scopes) && scopes.length ? scopes : ['user'];
    const horizon = now + (Number(aheadMs) || 0);
    return this.db.prepare(`SELECT * FROM intentions
      WHERE scope IN (${params(visible.length)}) AND status = 'open'
        AND due_ts IS NOT NULL AND due_ts <= ? AND NOT (expiry_ts IS NOT NULL AND expiry_ts <= ?)
      ORDER BY due_ts, rowid`).all(...visible, horizon, now);
  }

  resolveIntention(id, status = 'done', opts = {}) {
    const { actor, cause } = byWhom(opts, 'user');
    if (!RESOLUTIONS.has(status)) return no('bad_status');
    const row = this.getIntention(id);
    if (row === null) return missing();
    this._patch('intentions', id, { resolved_at: status === 'open' ? null : this.now(), status });
    this.audit(actor, status, 'intention', id, { status: row.status }, { status }, cause);
    return { ok: true };
  }

  markIntentionSurfaced(id) {
    this._patch('intentions', id, { last_surfaced_at: this.now() }, { surfaced_count: 'surfaced_count + 1' });
  }

  expireIntentions(now = this.now()) {
    const res = this.q("UPDATE intentions SET resolved_at = ?, status = 'expired' WHERE expiry_ts IS NOT NULL AND expiry_ts <= ? AND status = 'open'")
      .run(now, now);
    return Number(res.changes) || 0;
  }

  // ── character events and episodes ──────────────────────────────────────────────────────────

  addCharacterEvent({ characterId, kind, text, meta, screenDerived, sessionId, sourceRef, ts } = {}) {
    const who = upTo(tidy(characterId), 80);
    const what = upTo(tidy(kind), 40);
    if (!who || !what || this.isPaused()) return { ok: false };
    const metaText = meta == null ? '{}' : upTo(typeof meta === 'string' ? meta : JSON.stringify(meta), 2000);
    const info = this._insert('character_events', {
      character_id: who,
      kind: what,
      text: upTo(redactSecrets(String(text || '')).text, 2000),
      meta: metaText,
      screen_derived: screenDerived ? 1 : 0,
      session_id: sessionId || null,
      source_ref: sourceRef ? upTo(tidy(sourceRef), 200) || null : null,
      ts: Number(ts) > 0 ? Number(ts) : this.now(),
    }, 'INSERT OR IGNORE');
    return { ok: true, added: Number(info.changes) > 0 };
  }

  listCharacterEvents({ characterId, since = 0, limit = 200, kinds } = {}) {
    const conds = ['ts >= ?'];
    const args = [since];
    if (characterId) { conds.push('character_id = ?'); args.push(characterId); }
    if (Array.isArray(kinds) && kinds.length) { conds.push(`kind IN (${params(kinds.length)})`); args.push(...kinds); }
    return this.db.prepare(`SELECT * FROM character_events WHERE ${conds.join(' AND ')} ORDER BY ts DESC, rowid DESC LIMIT ?`).all(...args, limit);
  }

  addEpisode({ sessionKey: key, channel, characterId, firstTurn, lastTurn, startTs, endTs, title, summaryEn, mood, salience, digestVersion } = {}) {
    const name = upTo(tidy(title), 160) || 'Conversation';
    const summary = upTo(tidy(summaryEn), 1200);
    const weight = Number(salience);
    const forms = normalizeForSearch(`${name} ${summary}`);
    const info = this._insert('episodes', {
      uid: makeUid('ep'),
      title: name,
      summary_en: summary,
      fold: forms.fold,
      skel: forms.skel,
      session_id: key,
      channel,
      character_id: characterId || null,
      start_ts: startTs,
      end_ts: endTs,
      first_turn: firstTurn,
      last_turn: lastTurn,
      mood: mood ? upTo(tidy(mood), 40) : null,
      salience: Number.isFinite(weight) ? clamp01(weight) : 0,
      digest_version: digestVersion || null,
      created_at: this.now(),
    });
    return Number(info.lastInsertRowid);
  }

  getEpisode(id) {
    return this._byKey('episodes', 'rowid', id);
  }

  recentEpisodes({ limit = 5, characterId, channel } = {}) {
    const conds = [];
    const args = [];
    if (channel) { conds.push('channel = ?'); args.push(channel); }
    if (characterId) { conds.push('character_id = ?'); args.push(characterId); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM episodes ${where} ORDER BY end_ts DESC, rowid DESC LIMIT ?`).all(...args, limit);
  }

  // ── stats, export, import ──────────────────────────────────────────────────────────────────

  stats() {
    const count = (table, where = '') => this.q(`SELECT COUNT(1) AS c FROM ${table}${where ? ` WHERE ${where}` : ''}`).get().c;
    const range = this.q('SELECT MAX(ts) AS hi, MIN(ts) AS lo FROM turns').get();
    return {
      paused: this.isPaused(),
      sessions: count('sessions'),
      turns: count('turns'),
      episodes: count('episodes'),
      characterEvents: count('character_events'),
      memories: count('memories', "NOT deleted AND status = 'active'"),
      pinned: count('memories', "NOT deleted AND pinned = 1 AND status = 'active'"),
      candidates: count('memories', "NOT deleted AND status = 'candidate'"),
      openIntentions: count('intentions', "status = 'open'"),
      firstTurnAt: range && range.lo != null ? range.lo : null,
      lastTurnAt: range && range.hi != null ? range.hi : null,
    };
  }

  exportAll() {
    const uids = new Map(this.q('SELECT uid, id FROM memories').all().map((r) => [r.id, r.uid]));
    // Field order is part of the export format.
    const MEMORY_FIELDS = [
      'uid', 'type', // identity
      'text_original', 'text_en', // wording
      'origin', 'source', 'source_ref', 'subject_key', // provenance
      'status', 'scope', 'sensitivity', 'pinned', // state
      'triggers', 'confidence', 'evidence_count', // recall
      'event_start', 'event_end', 'mentioned_at', // time
      'valid_from', 'valid_to', // validity
    ];
    const memories = this.q('SELECT * FROM memories WHERE NOT deleted ORDER BY rowid').all().map((m) => {
      const row = {};
      for (const f of MEMORY_FIELDS) row[f] = m[f];
      row.superseded_by_uid = m.superseded_by ? uids.get(m.superseded_by) || null : null;
      return row;
    });
    const pick = (cols, table, order) => this.q(`SELECT ${cols.join(', ')} FROM ${table} ORDER BY ${order}`).all();
    const intentions = pick(['uid', 'status', 'scope', 'character_id', 'what', 'what_en', 'who_for', 'cue_type', 'cue_text', 'due_ts',
      'expiry_ts', 'confidence', 'created_at'], 'intentions', 'rowid');
    const episodes = pick(['uid', 'session_id', 'start_ts', 'end_ts', 'title', 'summary_en'], 'episodes', 'rowid');
    const sessions = pick(['id', 'channel', 'character_id', 'turn_count', 'started_at', 'last_turn_at'], 'sessions', 'started_at');
    const turns = pick(['session_id', 'speaker', 'character_id', 'ts', 'text'], 'turns', 'rowid');
    const linksOf = this.q(`SELECT mem.uid AS memory_uid, COALESCE(link.role, 'mention') AS role
      FROM memory_entities AS link JOIN memories AS mem ON mem.rowid = link.memory_id
      WHERE NOT mem.deleted AND link.entity_id = ? ORDER BY mem.rowid`);
    const entities = this.q('SELECT * FROM entities ORDER BY rowid').all().map((e) => ({
      uid: e.uid, kind: e.type, name: e.canonical_name, aliases: this._aliasesOf(e.id), links: linksOf.all(e.id),
    }));
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exported_at: new Date(this.now()).toISOString(),
      schema_version: Number(this.db.pragma('user_version', { simple: true })) || 0,
      stats: this.stats(),
      memories,
      intentions,
      episodes,
      sessions,
      turns,
      entities,
    };
  }

  // One exported memory row as addMemory input.
  _importInput(m, scope, actor) {
    const triggers = parseJson(m.triggers, []);
    return {
      _import: true,
      onDuplicate: 'skip',
      actor,
      cause: 'import',
      createdBy: 'import',
      uid: m.uid,
      text: m.text_original,
      textEn: m.text_en,
      type: m.type,
      scope,
      origin: C.ORIGINS.includes(m.origin) ? m.origin : 'imported',
      source: C.MEMORY_SOURCES.includes(m.source) ? m.source : 'imported',
      status: C.MEMORY_STATUSES.includes(m.status) ? m.status : 'active',
      sensitivity: m.sensitivity,
      pinned: Boolean(Number(m.pinned)),
      triggers: Array.isArray(triggers) ? triggers : [],
      confidence: m.confidence,
      eventStart: m.event_start,
      eventEnd: m.event_end,
      mentionedAt: m.mentioned_at,
      validFrom: m.valid_from,
      validTo: m.valid_to,
      subjectKey: m.subject_key,
      sourceRef: m.source_ref,
    };
  }

  importAll(data, opts = {}) {
    const { actor } = byWhom(opts, 'user');
    const shaped = data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.memories);
    if (!shaped) return { ok: false, reason: 'bad_format' };
    if (data.format !== undefined && data.format !== EXPORT_FORMAT) return { ok: false, reason: 'bad_format' };
    const version = data.version === undefined ? 1 : Number(data.version);
    if (version > EXPORT_VERSION) return { ok: false, reason: 'too_new' };
    const out = { ok: true, added: 0, skipped: 0, rejected: 0, intentionsAdded: 0, intentionsSkipped: 0 };
    this._tx(() => {
      const replacedBy = [];
      for (const m of data.memories) {
        const usable = m && typeof m === 'object' && typeof m.text_original === 'string' && m.text_original.trim();
        if (!usable) { out.rejected += 1; continue; }
        if (m.status === 'retracted') { out.skipped += 1; continue; }
        const scope = tidy(m.scope) || 'user';
        if (typeof m.uid === 'string' && this.q('SELECT 1 FROM memories WHERE uid = ?').get(m.uid)) { out.skipped += 1; continue; }
        const hash = contentHash(safeText(m.text_original));
        const known = this.q("SELECT 1 FROM memories WHERE NOT deleted AND status <> 'retracted' AND scope = ? AND content_hash = ?").get(scope, hash);
        if (known) { out.skipped += 1; continue; }
        const input = this._importInput(m, scope, actor);
        let res = this.addMemory(input);
        // A full pin list does not lose the memory: it comes in unpinned.
        if (!res.ok && String(res.reason || '').startsWith('pin_limit')) res = this.addMemory({ ...input, pinned: false });
        if (!res.ok) { out.rejected += 1; continue; }
        if (res.skipped) { out.skipped += 1; continue; }
        out.added += 1;
        if (m.superseded_by_uid) replacedBy.push([res.id, m.superseded_by_uid]);
      }
      for (const [memId, newerUid] of replacedBy) {
        const newer = this.getMemoryByUid(newerUid);
        if (newer) this._patch('memories', memId, { superseded_by: newer.id });
      }
      for (const e of Array.isArray(data.entities) ? data.entities : []) {
        if (!e || typeof e !== 'object') continue;
        const eid = this.upsertEntity({ name: e.name, kind: e.kind, aliases: e.aliases });
        if (!eid) continue;
        for (const link of Array.isArray(e.links) ? e.links : []) {
          const mem = link && typeof link.memory_uid === 'string' ? this.getMemoryByUid(link.memory_uid) : null;
          if (mem) this.linkEntity(mem.id, eid, link.role);
        }
      }
      for (const it of Array.isArray(data.intentions) ? data.intentions : []) {
        if (!it || typeof it !== 'object' || it.status !== 'open' || !tidy(it.what)) continue;
        const res = this.addIntention({
          actor,
          cause: 'import',
          createdBy: 'import',
          what: it.what,
          whatEn: it.what_en,
          whoFor: it.who_for,
          cueType: it.cue_type,
          cueText: it.cue_text,
          dueTs: it.due_ts,
          expiryTs: it.expiry_ts,
          confidence: it.confidence,
          scope: it.scope,
          characterId: it.character_id,
        });
        if (res.ok && !res.duplicateOf) out.intentionsAdded += 1;
        else out.intentionsSkipped += 1;
      }
      this.audit(actor, 'import', 'store', null, null, { added: out.added, skipped: out.skipped, rejected: out.rejected }, 'import');
    });
    return out;
  }
}

module.exports = {
  MemoryStore, sessionKey, scopesFor, parseJson, wordOverlap, isTentative, isUnconfirmed, sourceFor, subjectKeyOf,
  EXPORT_FORMAT, EXPORT_VERSION, ENTITY_KINDS, ENTITY_ROLES, entityKindOf, validity,
};
