// Optional semantic search for the memory store, using the owner's own Ollama.
//
// ════════════════════════════════════════════════════════════════════════════
//  WHAT THIS FILE DOES (and what it never does)
// ════════════════════════════════════════════════════════════════════════════
//
//  Word search (FTS5, search.js) misses a memory when the question uses other
//  words: "which automobile do I drive" vs "my sedan is a Honda". An embedding
//  model turns each memory into a vector; similar meaning = similar vector.
//
//   - Vectors come from the Ollama server the user already set for the voice
//     brain (POST {base}/api/embed). Nothing leaves for any other server.
//   - Everything is OPTIONAL. No URL, model not installed, server down: recall
//     works exactly as before (word search only). A query never waits more
//     than `EMBED.queryTimeoutMs` for a vector; while the server is known to
//     be down it does not wait at all.
//   - Memories are embedded in the BACKGROUND, a small batch at a time, with
//     back-off when the server fails. Writing a memory never waits for it.
//   - Vectors live in `memory_vectors` (schema v3) as float32 blobs. Cosine
//     similarity is plain JS over a capped candidate set — fine for thousands
//     of memories. Vectors are normalised on write, so cosine = dot product.
//
//  No Electron here, like the rest of this folder: the base URL getter and
//  (in tests) the embed function come from outside.

const EMBED = {
  /** Default Ollama embedding model. The owner can pick another one. */
  defaultModel: 'nomic-embed-text',
  /** Memories embedded per request. */
  batchSize: 16,
  /** Batches per indexer run (the next run picks up the rest). */
  maxBatchesPerRun: 20,
  /** A recall waits at most this long for its query vector, then goes on with words only. */
  queryTimeoutMs: 700,
  /** One indexing request may take this long (a cold model has to load first). */
  indexTimeoutMs: 30000,
  /** At most this many stored vectors are compared per query (newest first). */
  maxScan: 5000,
  /** Vector hits per query that enter the ranking. */
  topN: 30,
  /** Below this similarity a vector hit is ignored. */
  weakSim: 0.6,
  /** At or above this the meaning match alone is strong. */
  foundSim: 0.82,
  /** Weight of the vector channel in reciprocal rank fusion (word channels are 0.3..2.0). */
  rrfWeight: 1.0,
  /** Back-off after failures: base doubles per failure, up to the cap. */
  backoffBaseMs: 30 * 1000,
  backoffMaxMs: 30 * 60 * 1000,
  /** Model not installed on the server: check again after this long. */
  modelMissingRetryMs: 60 * 60 * 1000,
  /** Largest vector we accept (guards against a broken response). */
  maxDim: 8192,
  /** Query vectors kept in memory (same question asked again = no request). */
  queryCacheSize: 32,
  maxUrlChars: 300,
  maxModelChars: 120,
};

const MODEL_NAME = /^[A-Za-z0-9._:/-]{1,120}$/;

/**
 * The Ollama base URL, cleaned — same rules as the voice brain
 * (voice-beta-manager.js `cleanOllamaUrl`): http(s) only, no credentials, no
 * query or hash; a trailing "/v1" is dropped. Any host is allowed — public or
 * LAN — because it is the owner's own server. '' = not set, null = refused.
 */
function cleanEmbedBaseUrl(value) {
  const text = String(value ?? '').trim().slice(0, EMBED.maxUrlChars).replace(/\/+$/, '');
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || text.includes('@')) return null;
  if (url.search || url.hash || !url.hostname) return null;
  const pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  return `${url.protocol}//${url.host}${pathname}`;
}

/**
 * Where the embedding server is: 'none' (not set or refused), 'local' (this PC: localhost,
 * 127.x, ::1) or 'remote' (anything else, the LAN included: text sent there leaves this PC).
 * Used by the document index (doc-index.js), which needs the user's explicit yes for 'remote'.
 * @returns {{ place: 'none'|'local'|'remote', host: string, base: string }}
 */
function embedPlace(value) {
  const base = cleanEmbedBaseUrl(value);
  if (!base) return { place: 'none', host: '', base: '' };
  const { hostname, host } = new URL(base);
  const name = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const local = name === 'localhost' || name.endsWith('.localhost') || name === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name);
  return { place: local ? 'local' : 'remote', host, base };
}

const cleanModel = (value) => {
  const text = String(value ?? '').trim().slice(0, EMBED.maxModelChars);
  return MODEL_NAME.test(text) ? text : '';
};

function embedError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

/**
 * nomic-embed-text was trained with task prefixes; it ranks much better with
 * them. Other models get the plain text.
 */
function prefixFor(model, purpose) {
  if (!/nomic-embed/i.test(model)) return '';
  return purpose === 'query' ? 'search_query: ' : 'search_document: ';
}

/**
 * Calls Ollama's /api/embed. Resolves to one vector per input text.
 * Rejects with `err.code`: no_url | bad_url | timeout | unreachable |
 * model_missing | unsupported | http_<status> | bad_response.
 *
 * @param {{ baseUrl: string, model: string, texts: string[], timeoutMs: number, fetchImpl?: Function }} req
 */
async function ollamaEmbed({ baseUrl, model, texts, timeoutMs, fetchImpl }) {
  const base = cleanEmbedBaseUrl(baseUrl);
  if (base === '') throw embedError('no_url', 'No Ollama server is set.');
  if (base === null) throw embedError('bad_url', 'The Ollama address is not a plain http(s) server address.');
  // Local-only mode (services/local-only.js, L01): text goes to no embedding server outside the PC / network.
  if (require('../local-only').refuses(base)) {
    throw embedError('local_only', `Local-only mode is on: the embedding server ${new URL(base).host} is not on this PC or your local network, so nothing was sent.`);
  }
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw embedError('unreachable', 'fetch is not available.');
  let res;
  try {
    res = await doFetch(`${base}/api/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: texts, truncate: true }),
      // Never follow a redirect to some other host.
      redirect: 'error',
      signal: AbortSignal.timeout(Math.max(50, timeoutMs)),
    });
  } catch (err) {
    const name = err && (err.name || '');
    if (name === 'TimeoutError' || name === 'AbortError') throw embedError('timeout', `Ollama did not answer within ${timeoutMs} ms.`);
    throw embedError('unreachable', `Ollama is not reachable: ${String(err && err.cause ? err.cause.code || err.cause.message : err && err.message).slice(0, 120)}`);
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    const msg = String((body && body.error) || '').slice(0, 200);
    if (res.status === 404 && /model/i.test(msg) && /not found|pull/i.test(msg)) {
      throw embedError('model_missing', `The embedding model "${model}" is not installed on the Ollama server.`);
    }
    if (res.status === 404) throw embedError('unsupported', 'This Ollama server has no /api/embed (too old?).');
    throw embedError(`http_${res.status}`, msg || `Ollama answered ${res.status}.`);
  }
  const list = body && Array.isArray(body.embeddings) ? body.embeddings : null;
  if (!list || list.length !== texts.length) throw embedError('bad_response', 'Ollama sent the wrong number of vectors.');
  return list.map((v) => {
    if (!Array.isArray(v) || v.length === 0 || v.length > EMBED.maxDim || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
      throw embedError('bad_response', 'Ollama sent a malformed vector.');
    }
    return v;
  });
}

// ── vector helpers ──────────────────────────────────────────────────────────

/** Unit-length float32 copy. A zero vector stays zero (it matches nothing). */
function normalize(values) {
  const out = Float32Array.from(values);
  let sum = 0;
  for (let i = 0; i < out.length; i += 1) sum += out[i] * out[i];
  const len = Math.sqrt(sum);
  if (len > 0) for (let i = 0; i < out.length; i += 1) out[i] /= len;
  return out;
}

/** Dot product of two unit vectors = cosine similarity. Different lengths = 0. */
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot;
}

const toBlob = (vec) => Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);

/** Works for Buffer (better-sqlite3) and Uint8Array (node:sqlite); copies so alignment is always right. */
function fromBlob(blob) {
  if (!blob) return null;
  const bytes = new Uint8Array(blob);
  return new Float32Array(bytes.buffer, 0, bytes.byteLength >> 2);
}

/** The text a memory is embedded from: its own words, plus the English line when it differs. */
function memoryText(m) {
  const own = String(m.text_original || '').trim();
  const en = String(m.text_en || '').trim();
  return en && en.toLowerCase() !== own.toLowerCase() ? `${own}\n${en}` : own;
}

// ── storage ─────────────────────────────────────────────────────────────────

/**
 * Reads and writes `memory_vectors`. Decoded vectors are cached per model so a
 * query does not re-read thousands of blobs.
 */
class MemoryVectors {
  constructor(db) {
    this.db = db;
    this._cache = { model: null, map: new Map() };
  }

  _cacheFor(model) {
    if (this._cache.model !== model) this._cache = { model, map: new Map() };
    return this._cache.map;
  }

  /** Memories that have no vector for this model yet, or whose text changed since. */
  missing(model, limit) {
    return this.db.prepare(`select m.id, m.text_original, m.text_en, m.content_hash
      from memories m left join memory_vectors v on v.memory_id = m.id and v.model = ?
      where m.deleted = 0 and m.status != 'retracted' and (v.memory_id is null or v.src_hash != m.content_hash)
      order by m.pinned desc, m.mentioned_at desc limit ?`).all(model, limit);
  }

  put(memoryId, model, values, srcHash, now) {
    const vec = normalize(values);
    this.db.prepare(`insert into memory_vectors(memory_id, model, dim, vec, src_hash, updated_at) values (?, ?, ?, ?, ?, ?)
      on conflict(memory_id, model) do update set dim = excluded.dim, vec = excluded.vec,
        src_hash = excluded.src_hash, updated_at = excluded.updated_at`)
      .run(memoryId, model, vec.length, toBlob(vec), srcHash, now);
    this._cacheFor(model).set(Number(memoryId), vec);
  }

  /** Forgotten memories keep no vector (a vector is a trace of the text). */
  prune() {
    const r = this.db.prepare(`delete from memory_vectors where memory_id in
      (select id from memories where deleted = 1 or status = 'retracted')`).run();
    if (r.changes) this._cache = { model: null, map: new Map() };
    return r.changes;
  }

  counts(model) {
    const total = Number(this.db.prepare(`select count(*) as n from memories where deleted = 0 and status != 'retracted'`).get().n) || 0;
    const indexed = Number(this.db.prepare(`select count(*) as n from memory_vectors v join memories m on m.id = v.memory_id
      where v.model = ? and v.src_hash = m.content_hash and m.deleted = 0 and m.status != 'retracted'`).get(model).n) || 0;
    return { indexed, total };
  }

  /**
   * Nearest memories to a query vector, best first.
   * @returns {Array<{ id: number, sim: number }>}
   */
  nearest(queryValues, { model, scopes, minSim = EMBED.weakSim, limit = EMBED.topN, maxScan = EMBED.maxScan }) {
    if (!queryValues || !model || !scopes || !scopes.length) return [];
    const q = queryValues instanceof Float32Array ? queryValues : normalize(queryValues);
    const marks = scopes.map(() => '?').join(',');
    const rows = this.db.prepare(`select m.id from memories m join memory_vectors v on v.memory_id = m.id and v.model = ?
      where m.deleted = 0 and m.status != 'retracted' and m.scope in (${marks})
      order by m.mentioned_at desc limit ?`).all(model, ...scopes, maxScan);
    const cache = this._cacheFor(model);
    const one = this.db.prepare('select vec from memory_vectors where memory_id = ? and model = ?');
    const hits = [];
    for (const r of rows) {
      const id = Number(r.id);
      let vec = cache.get(id);
      if (!vec) {
        const row = one.get(id, model);
        vec = row ? fromBlob(row.vec) : null;
        if (!vec) continue;
        cache.set(id, vec);
      }
      const sim = cosine(q, vec);
      if (sim >= minSim) hits.push({ id, sim });
    }
    hits.sort((a, b) => b.sim - a.sim);
    return hits.slice(0, limit);
  }
}

// ── the indexer + query vectors ─────────────────────────────────────────────

/**
 * Owns the "is semantic search usable right now" state for one open database.
 *
 * @param {{
 *   db: object, now?: () => number, log?: Function,
 *   getBaseUrl?: () => string, getModel?: () => string,
 *   embed?: (texts: string[], opts: { model: string, purpose: 'query'|'document', timeoutMs: number }) => Promise<number[][]>,
 *   fetchImpl?: Function, isBusy?: () => boolean
 * }} opts
 *   embed: replaces the Ollama call (tests). Without it, getBaseUrl must give a URL.
 */
class EmbeddingIndex {
  constructor(opts) {
    this.vectors = new MemoryVectors(opts.db);
    this.now = opts.now || (() => Date.now());
    this.log = opts.log || (() => {});
    this.getBaseUrl = opts.getBaseUrl || (() => '');
    this.getModel = opts.getModel || (() => EMBED.defaultModel);
    this.customEmbed = typeof opts.embed === 'function' ? opts.embed : null;
    this.fetchImpl = opts.fetchImpl || null;
    this.isBusy = opts.isBusy || (() => false);
    this.closed = false;
    this.running = null;
    this.failures = 0;
    this.nextTryAt = 0;
    this.lastError = '';
    this.lastErrorCode = '';
    this.lastErrorAt = null;
    this.lastIndexedAt = null;
    this.queryCache = new Map();
  }

  model() { return cleanModel(this.getModel()) || EMBED.defaultModel; }

  _baseUrl() {
    let raw = '';
    try { raw = this.getBaseUrl() || ''; } catch { raw = ''; }
    return cleanEmbedBaseUrl(raw);
  }

  /** Usable at all? (a URL is set, or a test embed function is given) */
  configured() {
    if (this.customEmbed) return true;
    return !!this._baseUrl();
  }

  /** Failing right now and still inside the back-off window. */
  backingOff() { return this.nextTryAt > this.now(); }

  async _embed(texts, purpose, timeoutMs) {
    const model = this.model();
    const prefix = prefixFor(model, purpose);
    const input = texts.map((t) => prefix + t);
    if (this.customEmbed) {
      let timer = null;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(embedError('timeout', `No vector within ${timeoutMs} ms.`)), timeoutMs);
        if (timer.unref) timer.unref();
      });
      try {
        const out = await Promise.race([this.customEmbed(input, { model, purpose, timeoutMs }), timeout]);
        if (!Array.isArray(out) || out.length !== texts.length) throw embedError('bad_response', 'Wrong number of vectors.');
        return out;
      } finally { clearTimeout(timer); }
    }
    const base = this._baseUrl();
    return ollamaEmbed({ baseUrl: base, model, texts: input, timeoutMs, fetchImpl: this.fetchImpl });
  }

  _failed(err) {
    const code = (err && err.code) || 'error';
    this.failures += 1;
    this.lastErrorCode = code;
    this.lastError = String((err && err.message) || code).slice(0, 200);
    this.lastErrorAt = this.now();
    const wait = code === 'model_missing' || code === 'unsupported' || code === 'local_only'
      ? EMBED.modelMissingRetryMs
      : Math.min(EMBED.backoffMaxMs, EMBED.backoffBaseMs * 2 ** (this.failures - 1));
    this.nextTryAt = this.now() + wait;
  }

  _ok() {
    this.failures = 0;
    this.nextTryAt = 0;
    this.lastErrorCode = '';
  }

  /**
   * Vector for a recall question, or null (not set up, server down, too slow).
   * Never throws, never waits longer than `timeoutMs`.
   */
  async queryVector(text, timeoutMs = EMBED.queryTimeoutMs) {
    const q = String(text || '').trim().slice(0, 2000);
    if (!q || this.closed || !this.configured() || this.backingOff()) return null;
    const key = `${this.model()}\n${q}`;
    const hit = this.queryCache.get(key);
    if (hit) return hit;
    try {
      const [values] = await this._embed([q], 'query', timeoutMs);
      const vec = normalize(values);
      this._ok();
      this.queryCache.set(key, vec);
      if (this.queryCache.size > EMBED.queryCacheSize) this.queryCache.delete(this.queryCache.keys().next().value);
      return vec;
    } catch (err) {
      this._failed(err);
      return null;
    }
  }

  /**
   * Embeds missing memories, a batch at a time. Only one run at a time; a
   * second call while one runs returns the same promise.
   * @returns {Promise<{ indexed: number, reason?: string }>}
   */
  run({ maxBatches = EMBED.maxBatchesPerRun, force = false } = {}) {
    if (this.running) return this.running;
    this.running = this._run(maxBatches, force).finally(() => { this.running = null; });
    return this.running;
  }

  async _run(maxBatches, force) {
    if (this.closed) return { indexed: 0, reason: 'closed' };
    if (!this.configured()) return { indexed: 0, reason: 'off' };
    if (!force && this.backingOff()) return { indexed: 0, reason: 'backoff' };
    try { this.vectors.prune(); } catch { /* database closing */ }
    let indexed = 0;
    for (let b = 0; b < maxBatches; b += 1) {
      if (this.closed) return { indexed, reason: 'closed' };
      // A voice session may be using the same Ollama server: let it have it.
      if (this.isBusy()) return { indexed, reason: 'busy' };
      const model = this.model();
      const rows = this.vectors.missing(model, EMBED.batchSize);
      if (!rows.length) break;
      let vectors;
      try {
        vectors = await this._embed(rows.map(memoryText), 'document', EMBED.indexTimeoutMs);
      } catch (err) {
        this._failed(err);
        this.log('warn', `[Memory] embeddings paused (${err.code || 'error'}): ${err.message}`);
        return { indexed, reason: err.code || 'error' };
      }
      // The database may have been closed (sign-out, quit) while we waited.
      if (this.closed) return { indexed, reason: 'closed' };
      const now = this.now();
      rows.forEach((r, i) => {
        try { this.vectors.put(r.id, model, vectors[i], r.content_hash, now); } catch { /* row gone meanwhile */ }
      });
      indexed += rows.length;
      this._ok();
      this.lastIndexedAt = now;
      // Give the event loop a breath between batches.
      await new Promise((resolve) => setImmediate(resolve));
    }
    return { indexed };
  }

  status() {
    const model = this.model();
    let counts = { indexed: 0, total: 0 };
    try { counts = this.vectors.counts(model); } catch { /* closing */ }
    let state = 'ready';
    if (!this.configured()) state = 'off';
    else if (this.running) state = 'indexing';
    else if (this.backingOff()) state = this.lastErrorCode === 'model_missing' ? 'model_missing' : 'down';
    return {
      enabled: this.configured(),
      state,
      model,
      indexed: counts.indexed,
      total: counts.total,
      lastError: this.lastError,
      lastErrorAt: this.lastErrorAt,
      nextTryAt: this.backingOff() ? this.nextTryAt : null,
      lastIndexedAt: this.lastIndexedAt,
    };
  }

  close() { this.closed = true; }
}

module.exports = {
  EMBED, EmbeddingIndex, MemoryVectors, cleanEmbedBaseUrl, cleanModel, embedPlace, ollamaEmbed,
  normalize, cosine, toBlob, fromBlob, memoryText, prefixFor,
};
