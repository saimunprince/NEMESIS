'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// Local recall over memory.db, with no model and no network: a question is split into
// folded words, several full-text channels (and optionally an embedding index) propose
// memories, conversation turns and episode summaries, the proposals are fused by reciprocal
// rank, checked against privacy and time gates, scored by word coverage, and the result says
// how sure the match is: FOUND, WEAK or NONE. Recall never writes to the database.

const { queryTokens, skeleton, foldText } = require('./normalize');
const { synonymsOf } = require('./lexicon');
const { SEARCH, TURN_FLAGS } = require('./config');
const { scopesFor, parseJson, isTentative, validity } = require('./store');
const { whenText, absoluteDate, DAY } = require('./timefmt');
const { EMBED } = require('./embeddings');

const TEMPORAL = Object.freeze({ past: 0.55, pastOnHistory: 0.95, upcoming: 0.85, entitySubject: 1.35, entityMention: 1.15 });

const FILLERS = new Set(['wali', 'wala', 'wale', 'baat', 'baatein', 'cheez', 'sab', 'yaad', 'batao', 'bata', 'bataya',
  'tell', 'remember', 'recall', 'rakhna', 'sahab', 'sahib', 'abhi', 'thing', 'things', 'something']);

const HISTORY_WORDS = ['previously', 'formerly', 'before', 'earlier', 'pehle', 'pahle', 'purana', 'purani', 'purane',
  'history', 'past', 'ago', 'former', 'originally'];
const HISTORY_PHRASES = ['used to', 'use to', 'back then', 'no longer', 'any more', 'anymore', 'until', 'tak tha',
  'karta tha', 'karti thi', 'rehta tha', 'rehti thi'];

const ALL_KINDS = ['memory', 'turn', 'episode'];
const HIDDEN_TURN = TURN_FLAGS.automated | TURN_FLAGS.forgotten;

// ── small pure helpers ─────────────────────────────────────────────────────────────────────

function isHistoryQuestion(...texts) {
  for (const t of texts) {
    if (!t) continue;
    const padded = ` ${foldText(String(t))} `;
    if (HISTORY_WORDS.some((w) => padded.includes(` ${w} `))) return true;
    if (HISTORY_PHRASES.some((p) => padded.includes(` ${p} `))) return true;
  }
  return false;
}

function stemOf(fold) {
  if (typeof fold !== 'string' || fold.length < 5 || !/^[a-z]+$/.test(fold)) return null;
  const cut = fold.replace(/[aeiouy]+$/, '');
  return cut.length >= 3 && cut !== fold ? cut : null;
}

function semanticCoverage(sim) {
  if (sim === null || sim === undefined || !(sim >= EMBED.weakSim)) return 0;
  const t = (sim - EMBED.weakSim) / (EMBED.foundSim - EMBED.weakSim);
  const value = SEARCH.weakCoverage + t * (SEARCH.foundCoverage - SEARCH.weakCoverage);
  return Math.min(0.7, Math.round(value * 1e9) / 1e9);
}

const round = (n, places) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

const ftsTerm = (w) => `"${String(w).replace(/"/g, '""')}"`;

// Levenshtein distance with an early stop once it passes `limit`.
function editDistance(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > limit) return limit + 1;
    prev = cur;
  }
  return prev[b.length];
}

// Question words: tokens of one text with fillers removed (unless nothing else is left),
// each with its synonyms and stem.
function wordsOf(text) {
  if (!text || typeof text !== 'string') return [];
  const all = queryTokens(text);
  const kept = all.filter((t) => !FILLERS.has(t.fold));
  const chosen = kept.length ? kept : all;
  return chosen.map((t) => ({
    fold: t.fold,
    skel: t.skel || '',
    raw: t.raw,
    stem: stemOf(t.fold),
    syns: synonymsOf(t.fold).map((s) => ({ fold: s.fold, skel: s.skel || skeleton(s.fold) })),
  }));
}

// How well one question word appears in an item's folded text (0..1).
function wordScore(w, item) {
  const { words, skels, padded, fold } = item;
  if (words.has(w.fold)) return 1;
  let best = 0;
  const bump = (v) => { if (v > best) best = v; };
  if (w.fold.length >= 4) {
    for (const x of words) if (x.length > w.fold.length && x.startsWith(w.fold)) { bump(0.9); break; }
  }
  if (best < 0.8 && w.stem) {
    for (const x of words) if (x.startsWith(w.stem)) { bump(0.8); break; }
  }
  if (best < 0.8 && w.fold.length >= 4 && fold.includes(w.fold)) bump(0.8);
  for (const s of w.syns) {
    if (s.fold.includes(' ') ? padded.includes(` ${s.fold} `) : words.has(s.fold)) bump(0.9);
    else if (s.skel && s.skel.length >= 4 && skels.has(s.skel)) bump(0.75);
  }
  const k = w.skel;
  if (k && k.length >= 2 && skels.has(k)) {
    bump(k.length >= 4 ? 0.85 : k.length === 3 ? 0.7 : 0.4);
    // Same consonant frame and nearly the same spelling (osama / usama): a name written two ways.
    if (best < 0.85) {
      const limit = w.fold.length >= 7 ? 2 : 1;
      for (const x of words) {
        if (x.length >= 3 && editDistance(w.fold, x, limit) <= limit) { bump(0.85); break; }
      }
    }
  }
  return best;
}

function itemTextForms(fold, skel) {
  const f = fold || '';
  return {
    fold: f,
    padded: ` ${f} `,
    words: new Set(f.split(' ').filter(Boolean)),
    skels: new Set(String(skel || '').split(' ').filter(Boolean)),
  };
}

// ACT-R style base level from the moments something was touched; 0.5 for one touch today.
function activationOf(times, now) {
  let sum = 0;
  for (const t of times) {
    if (!Number.isFinite(t)) continue;
    const days = Math.max(1, (now - t) / DAY);
    sum += days ** -SEARCH.activationDecay;
  }
  if (sum <= 0) return 0;
  return 1 / (1 + Math.exp(-Math.log(sum)));
}

// ── the search ─────────────────────────────────────────────────────────────────────────────

class MemorySearch {
  constructor(store) {
    this.store = store;
    this.vectors = null;
    this._vocabReady = null;
  }

  // Temporary fts5vocab tables (connection-local; the main file is never changed).
  _vocab() {
    if (this._vocabReady !== null) return this._vocabReady;
    try {
      for (const t of ['turns_uni', 'turns_skel', 'memories_uni', 'memories_skel']) {
        this.store.db.exec(`create virtual table if not exists temp.jv_${t} using fts5vocab(main, ${t}, 'row')`);
      }
      this._vocabReady = true;
    } catch {
      this._vocabReady = false;
    }
    return this._vocabReady;
  }

  _docCount(tables, term, prefix = false) {
    let n = 0;
    for (const t of tables) {
      const sql = prefix
        ? `select coalesce(sum(doc), 0) as n from temp.jv_${t} where term >= ? and term < ?`
        : `select coalesce(sum(doc), 0) as n from temp.jv_${t} where term = ?`;
      const row = prefix ? this.store.db.prepare(sql).get(term, `${term}\uffff`) : this.store.db.prepare(sql).get(term);
      n += Number(row && row.n) || 0;
    }
    return n;
  }

  // Word weights from how common each word is in the record.
  _weigh(words) {
    const out = new Map();
    let usable = this._vocab();
    let total = 0;
    if (usable) {
      try {
        total = this.store.q('select count(*) as n from turns').get().n + this.store.q('select count(*) as n from memories').get().n;
      } catch { usable = false; }
    }
    const rareLimit = Math.max(3, total * SEARCH.rareShare);
    for (const w of words) {
      if (out.has(w.fold)) continue;
      if (!usable) { out.set(w.fold, { df: null, present: true, rare: false, raw: 1 }); continue; }
      let df = 0;
      try {
        df = this._docCount(['turns_uni', 'memories_uni'], w.fold, w.fold.length >= 5);
        for (const s of w.syns) if (!s.fold.includes(' ')) df += this._docCount(['turns_uni', 'memories_uni'], s.fold);
        if (!df && w.skel) df = this._docCount(['turns_skel', 'memories_skel'], w.skel);
      } catch {
        out.set(w.fold, { df: null, present: true, rare: false, raw: 1 });
        continue;
      }
      const present = df > 0;
      const raw = total < SEARCH.idfMinDocs ? 1 : Math.log(1 + total / (1 + df));
      out.set(w.fold, { df, present, rare: present && df <= rareLimit, raw });
    }
    let top = 0;
    for (const v of out.values()) if (v.present && v.raw > top) top = v.raw;
    if (!top) top = 1;
    for (const v of out.values()) v.weight = v.present ? v.raw : SEARCH.absentWeight * top;
    return out;
  }

  // One FTS channel: matching rowids in rank order, or nothing on any error.
  _fts(table, terms) {
    const list = [...new Set(terms.filter(Boolean))];
    if (!list.length) return [];
    try {
      return this.store.db.prepare(`select rowid as id from ${table} where ${table} match ? order by rank limit ?`)
        .all(list.join(' OR '), SEARCH.perChannel).map((r) => r.id);
    } catch {
      return [];
    }
  }

  _channels(words, plan) {
    const uniTerms = [];
    const triTerms = [];
    const skelTerms = [];
    for (const w of words) {
      uniTerms.push(w.fold.length >= 5 ? `${ftsTerm(w.fold)}*` : ftsTerm(w.fold));
      for (const s of w.syns) uniTerms.push(ftsTerm(s.fold));
      if (w.fold.length >= 3) triTerms.push(ftsTerm(w.fold));
      if (w.stem && w.stem.length >= 3) triTerms.push(ftsTerm(w.stem));
      if (w.skel && w.skel.length >= 2) skelTerms.push(ftsTerm(w.skel));
      for (const s of w.syns) if (s.skel && s.skel.length >= 3) skelTerms.push(ftsTerm(s.skel));
    }
    const W = SEARCH.weights;
    const lists = [];
    if (plan.kinds.has('memory')) {
      lists.push({ kind: 'memory', name: 'uni', weight: W.memUni, ids: this._fts('memories_uni', uniTerms) });
      lists.push({ kind: 'memory', name: 'tri', weight: W.memTri, ids: this._fts('memories_tri', triTerms) });
      lists.push({ kind: 'memory', name: 'skel', weight: W.memSkel, ids: this._fts('memories_skel', skelTerms) });
      const ent = this._entityChannel(words, plan);
      lists.push({ kind: 'memory', name: 'entity', weight: W.memEntity, ids: ent.map((h) => h.id), roles: ent });
      lists.push({ kind: 'memory', name: 'trigger', weight: W.memTrigger, ids: this._triggerChannel(words, plan) });
      const vec = this._vectorChannel(plan);
      if (vec.length) lists.push({ kind: 'memory', name: 'vec', weight: EMBED.rrfWeight, ids: vec.map((v) => v.id), sims: vec });
    }
    if (plan.kinds.has('turn')) {
      lists.push({ kind: 'turn', name: 'uni', weight: W.turnUni, ids: this._fts('turns_uni', uniTerms) });
      lists.push({ kind: 'turn', name: 'tri', weight: W.turnTri, ids: this._fts('turns_tri', triTerms) });
      lists.push({ kind: 'turn', name: 'skel', weight: W.turnSkel, ids: this._fts('turns_skel', skelTerms) });
    }
    if (plan.kinds.has('episode')) {
      lists.push({ kind: 'episode', name: 'uni', weight: W.episodeUni, ids: this._fts('episodes_uni', uniTerms) });
      lists.push({ kind: 'episode', name: 'skel', weight: W.episodeSkel, ids: this._fts('episodes_skel', skelTerms) });
    }
    return lists;
  }

  _entityChannel(words, plan) {
    try {
      const folds = words.map((w) => w.fold);
      for (const raw of plan.rawTexts) {
        for (let size = 2; size <= 4; size += 1) {
          for (let i = 0; i + size <= raw.length; i += 1) folds.push(raw.slice(i, i + size).join(' '));
        }
      }
      const ids = this.store.entitiesByAliases(folds, words.map((w) => w.skel));
      if (!ids.length) return [];
      return this.store.entityHits(ids, SEARCH.perChannel);
    } catch {
      return [];
    }
  }

  _triggerChannel(words, plan) {
    const wanted = new Set(words.map((w) => w.fold));
    if (!wanted.size) return [];
    try {
      const rows = this.store.db.prepare(`select id, triggers from memories where status = 'active' and deleted = 0
        and triggers != '[]' and scope in (${plan.scopes.map(() => '?').join(', ')}) order by mentioned_at desc, id desc`)
        .all(...plan.scopes);
      const out = [];
      for (const r of rows) {
        const list = parseJson(r.triggers, []);
        if (Array.isArray(list) && list.some((t) => wanted.has(foldText(String(t))))) out.push(r.id);
        if (out.length >= SEARCH.perChannel) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  _vectorChannel(plan) {
    if (!this.vectors || !plan.queryVec) return [];
    try {
      const hits = this.vectors.nearest(plan.queryVec, { model: plan.vecModel, scopes: plan.scopes, limit: SEARCH.perChannel });
      return Array.isArray(hits) ? hits.filter((h) => h && h.id != null) : [];
    } catch {
      return [];
    }
  }

  // Load one candidate and apply its gates; null when it must not be shown.
  _load(kind, id, plan) {
    const s = this.store;
    if (kind === 'memory') {
      const m = s.getMemory(id);
      if (!m || m.deleted) return null;
      if (!plan.scopes.includes(m.scope)) return null;
      if (m.status === 'retracted') return null;
      if (m.status === 'superseded' && !plan.includePast) return null;
      if (m.status === 'candidate' && plan.purpose !== 'answer') return null;
      if (m.sensitivity === 'sensitive' && plan.purpose === 'proactive') return null;
      const when = m.event_start != null ? m.event_start : m.mentioned_at;
      if (plan.since != null && when < plan.since) return null;
      if (plan.until != null && when > plan.until) return null;
      const valid = validity(m, plan.now);
      if (plan.purpose === 'proactive' && valid !== 'current') return null;
      return { kind, id, row: m, when, valid, forms: itemTextForms(m.fold, m.skel) };
    }
    if (kind === 'turn') {
      if (plan.purpose === 'proactive') return null;
      const t = s.getTurn(id);
      if (!t || (t.flags & HIDDEN_TURN)) return null;
      if (plan.since != null && t.ts < plan.since) return null;
      if (plan.until != null && t.ts > plan.until) return null;
      return { kind, id, row: t, when: t.ts, forms: itemTextForms(t.fold, t.skel) };
    }
    if (plan.purpose === 'proactive') return null;
    const e = s.getEpisode(id);
    if (!e) return null;
    if (plan.since != null && e.end_ts < plan.since) return null;
    if (plan.until != null && e.start_ts > plan.until) return null;
    return { kind, id, row: e, when: e.end_ts, forms: itemTextForms(e.fold, e.skel) };
  }

  // Word coverage of one item for one wording of the question.
  _cover(words, weights, forms) {
    if (!words.length) return { coverage: 0, strong: false, matched: 0, rare: false, absent: false };
    let got = 0;
    let all = 0;
    let strong = false;
    let matched = 0;
    let rare = false;
    let absent = false;
    for (const w of words) {
      const info = weights.get(w.fold) || { weight: 1, present: true, rare: false };
      const v = wordScore(w, forms);
      all += info.weight;
      got += info.weight * v;
      if (v >= 0.8) strong = true;
      if (v >= 0.4) matched += 1;
      if (info.rare && v >= 0.7) rare = true;
      if (!info.present) absent = true;
    }
    return { coverage: all ? got / all : 0, strong, matched, rare, absent, count: words.length };
  }

  _salience(item) {
    if (item.kind === 'episode') return Number(item.row.salience) || 0;
    if (item.kind !== 'memory') return 0;
    const m = item.row;
    const S = SEARCH.salience;
    const u = Number(m.useful_count) || 0;
    return S.explicit * (m.sal_explicit || 0) + S.future * (m.sal_future || 0) + S.emotion * (m.sal_emotion || 0)
      + S.surprise * (m.sal_surprise || 0) + S.useful * (u / (1 + u));
  }

  _activation(item, now) {
    if (item.kind !== 'memory') return activationOf([item.when], now);
    const m = item.row;
    const times = new Set([m.mentioned_at, m.recorded_at]);
    try {
      for (const t of this.store.activationTimes(m.id)) times.add(t);
    } catch { /* no access log */ }
    return activationOf([...times], now);
  }

  _shape(item, now) {
    const r = item.row;
    if (item.kind === 'memory') {
      const ev = this.store.getEvidence(r.id)[0] || null;
      const valid = item.valid;
      return {
        kind: 'memory',
        id: r.id,
        uid: r.uid,
        type: r.type,
        text: r.text_original,
        textEn: r.text_en,
        when: item.when,
        whenText: whenText(item.when, now),
        origin: r.origin,
        source: r.source || 'legacy',
        tentative: isTentative(r),
        status: r.status,
        pinned: Boolean(r.pinned),
        sensitive: r.sensitivity === 'sensitive',
        confidence: r.confidence,
        quote: ev ? ev.quote || '' : '',
        turnId: ev ? ev.turn_id : null,
        past: r.status === 'superseded',
        validity: valid,
        expired: valid === 'replaced' || valid === 'expired',
        upcoming: valid === 'upcoming',
        validFrom: r.valid_from == null ? null : r.valid_from,
        validTo: r.valid_to == null ? null : r.valid_to,
        validFromText: r.valid_from == null ? '' : absoluteDate(r.valid_from),
        validToText: r.valid_to == null ? '' : absoluteDate(r.valid_to),
      };
    }
    if (item.kind === 'turn') {
      const context = this.store.getTurnWindow(r.id, SEARCH.turnWindow)
        .filter((t) => !(t.flags & HIDDEN_TURN))
        .map((t) => ({ id: t.id, speaker: t.speaker, text: t.text }));
      return {
        kind: 'turn',
        id: r.id,
        text: r.text,
        speaker: r.speaker,
        channel: r.channel,
        sessionKey: r.session_id,
        characterId: r.character_id,
        when: r.ts,
        whenText: whenText(r.ts, now),
        context,
        confidence: 1,
      };
    }
    return {
      kind: 'episode',
      id: r.id,
      uid: r.uid,
      text: r.title,
      summary: r.summary_en,
      sessionKey: r.session_id,
      firstTurn: r.first_turn,
      lastTurn: r.last_turn,
      when: r.end_ts,
      whenText: whenText(r.end_ts, now),
      confidence: 0.9,
    };
  }

  recall(input = {}) {
    const started = Date.now();
    const done = (out) => ({ ...out, tookMs: Date.now() - started });
    const store = this.store;
    if (store.isPaused()) return done({ status: 'NONE', items: [], tokens: [] });

    const own = wordsOf(input.query);
    const english = wordsOf(input.queryEn);
    const seen = new Set();
    const union = [];
    for (const w of [...own, ...english]) {
      if (seen.has(w.fold)) continue;
      seen.add(w.fold);
      union.push(w);
    }
    if (!union.length) return done({ status: 'NONE', items: [], tokens: [] });
    const tokens = union.map((w) => w.fold);

    const purpose = input.purpose === 'proactive' ? 'proactive' : 'answer';
    const history = purpose === 'answer' && isHistoryQuestion(input.query, input.queryEn);
    const mind = input.mind || 'voice';
    const scopes = mind === 'hermes' ? ['user'] : scopesFor(input.characterId);
    let k = Math.floor(Number(input.k));
    if (!Number.isFinite(k) || k <= 0) k = SEARCH.defaultK;
    k = Math.min(20, Math.max(1, k));
    const wantKinds = Array.isArray(input.kinds) ? input.kinds.filter((x) => ALL_KINDS.includes(x)) : [];
    const plan = {
      kinds: new Set(wantKinds.length ? wantKinds : ALL_KINDS),
      purpose,
      scopes,
      now: Number.isFinite(input.now) ? input.now : store.now(),
      since: Number.isFinite(input.since) ? input.since : null,
      until: Number.isFinite(input.until) ? input.until : null,
      includePast: Boolean(input.includePast) || history,
      queryVec: input.queryVec || null,
      vecModel: input.vecModel,
      rawTexts: [input.query, input.queryEn].filter((t) => typeof t === 'string' && t)
        .map((t) => foldText(t).split(' ').filter(Boolean)),
    };
    const now = plan.now;

    // Fuse the channels.
    const fused = new Map();
    for (const list of this._channels(union, plan)) {
      list.ids.forEach((id, i) => {
        const key = `${list.kind}:${id}`;
        let c = fused.get(key);
        if (!c) { c = { kind: list.kind, id, fused: 0, channels: [] }; fused.set(key, c); }
        c.fused += list.weight / (SEARCH.rrfK + i + 1);
        if (!c.channels.includes(list.name)) c.channels.push(list.name);
        if (list.roles) {
          const role = list.roles[i] && list.roles[i].role;
          if (role === 'subject' || !c.entity) c.entity = role;
        }
        if (list.sims) c.sim = Number(list.sims[i].sim) || 0;
      });
    }
    if (!fused.size) return done({ status: 'NONE', history, items: [], tokens });

    const weights = this._weigh(union);
    const candidates = [];
    let bestFused = 0;
    for (const c of fused.values()) {
      const item = this._load(c.kind, c.id, plan);
      if (!item) continue;
      Object.assign(item, c);
      candidates.push(item);
      if (c.fused > bestFused) bestFused = c.fused;
    }

    for (const item of candidates) {
      const a = this._cover(own, weights, item.forms);
      const b = this._cover(english, weights, item.forms);
      const best = b.coverage > a.coverage ? b : a;
      const trigger = item.channels.includes('trigger');
      const entityHit = item.channels.includes('entity');
      const hasSim = item.sim != null;
      let coverage = best.coverage;
      if (trigger) coverage = Math.max(coverage, SEARCH.foundCoverage);
      if (hasSim) coverage = Math.max(coverage, semanticCoverage(item.sim));
      const strong = best.strong || trigger || entityHit;
      item.coverage = coverage;
      item.strong = strong;
      item.found = trigger
        || (hasSim && item.sim >= EMBED.foundSim && best.matched >= 1)
        || (coverage >= SEARCH.foundCoverage && strong && !best.absent && (best.count === 1 || best.matched >= 2));
      item.weak = best.rare || coverage >= SEARCH.weakCoverage || entityHit;

      let r = bestFused ? item.fused / bestFused : 0;
      if (hasSim) r = Math.max(r, item.sim);
      let score = coverage * (0.6 + 0.4 * r);
      if (item.kind === 'turn' && item.row.speaker === 'user') score *= SEARCH.userTurnBoost;
      if (hasSim && item.sim >= EMBED.weakSim) score *= 1.1;
      if (item.kind === 'memory') {
        if (item.valid === 'replaced' || item.valid === 'expired') score *= history ? TEMPORAL.pastOnHistory : TEMPORAL.past;
        else if (item.valid === 'upcoming') score *= TEMPORAL.upcoming;
        if (item.entity === 'subject') score *= TEMPORAL.entitySubject;
        else if (item.entity === 'mention') score *= TEMPORAL.entityMention;
      }
      score *= 1 + SEARCH.activationWeight * this._activation(item, now) + SEARCH.salienceWeight * this._salience(item);
      if (item.kind === 'memory') {
        const conf = Number(item.row.confidence);
        score *= item.row.status === 'candidate' ? Math.min(0.7, conf) : conf;
      } else if (item.kind === 'episode') {
        score *= 0.9;
      }
      item.score = score;
    }
    candidates.sort((x, y) => y.score - x.score);

    // A memory and the turn it was learned from are never both shown; nor two turns that
    // share a context window.
    const shaped = new Map();
    const reserved = new Set();
    for (const item of candidates) {
      if (item.kind !== 'memory') continue;
      const out = this._shape(item, now);
      shaped.set(item, out);
      if (out.turnId != null) reserved.add(out.turnId);
    }
    const kept = [];
    for (const item of candidates) {
      if (item.kind === 'turn') {
        const out = this._shape(item, now);
        const windowIds = out.context.length ? out.context.map((t) => t.id) : [item.id];
        if (windowIds.some((id) => reserved.has(id)) || reserved.has(item.id)) continue;
        for (const id of windowIds) reserved.add(id);
        shaped.set(item, out);
      } else if (!shaped.has(item)) {
        shaped.set(item, this._shape(item, now));
      }
      kept.push(item);
    }

    const top = kept[0];
    let status = 'NONE';
    if (top) status = top.found ? 'FOUND' : top.weak ? 'WEAK' : 'NONE';
    if (purpose === 'proactive' && !(status === 'FOUND' && top.coverage >= SEARCH.proactiveCoverage)) status = 'NONE';

    let chosen = kept;
    if (!input.keepNone) {
      if (status === 'NONE') chosen = [];
      else chosen = kept.filter((i) => i.found || i.weak);
    }
    const items = chosen.slice(0, k).map((item) => {
      const out = { ...shaped.get(item), coverage: round(item.coverage, 3), strong: item.strong, channels: item.channels.slice(), score: round(item.score, 4) };
      if (item.sim != null) out.semantic = round(item.sim, 3);
      if (item.entity && item.kind === 'memory') out.entity = item.entity;
      return out;
    });
    return done({ status, history, items, tokens });
  }
}

module.exports = { MemorySearch, stemOf, semanticCoverage, isHistoryQuestion, TEMPORAL };
