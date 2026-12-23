'use strict';

// ═══════════════════════════════════════════════════════════════
//  Chat history file (userData/chats.json)
//
//  The renderer saves the whole chat list whenever it changes. That list grows
//  without bound (MBs after a few weeks), so the old handler — a synchronous,
//  pretty-printed `writeFileSync` straight over the file — froze the main
//  process on every save and, if the app died mid-write, left a truncated file
//  that the next launch read as "no chats" and then overwrote for good.
//
//  This store:
//    - writes asynchronously and atomically (temp file + rename), so a crash
//      leaves either the old file or the new one, never half of one;
//    - coalesces: while a write is running only the NEWEST snapshot waits, so
//      bursts never queue up multi-MB writes;
//    - accepts the snapshot already serialized by the renderer (a string is
//      far cheaper to send over IPC than the object graph) or as an array;
//    - can flush synchronously at quit;
//    - never throws away an unreadable file: it is moved aside first.
//
//  PS-02 (23 Dec 2026):
//    - `upsert(chat)` takes ONE chat (the page's every turn). The store keeps the list in memory
//      once it has been read, puts the chat in (replaced by id, or first), and writes a moment
//      later (debounced): a burst of turns is one write, and the page no longer reads the whole
//      file back and sends the whole list for each turn;
//    - a size limit: the file keeps the newest MAX_CHATS chats and at most MAX_BYTES. Older chats
//      are not deleted: they are appended to `chats-archive.jsonl` beside it (one chat per line),
//      BEFORE the shorter file replaces the old one, so a crash in between leaves a chat in both
//      places at worst, never in neither. The file's shape is unchanged (a JSON list), so older
//      versions of the app still read it.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRIES = 4;

/** The chat file keeps at most this many chats... */
const MAX_CHATS = 500;
/** ...and at most this many characters of JSON (about 5 MB); the rest goes to the archive. */
const MAX_BYTES = 5 * 1024 * 1024;
/** A burst of turns within this time becomes one write. */
const UPSERT_DEBOUNCE_MS = 1500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when `text` looks like a serialized JSON array (cheap check, no parse). */
function looksLikeJsonArray(text) {
  if (typeof text !== 'string') return false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    // skip whitespace / BOM
    if (ch === 0x20 || ch === 0x0a || ch === 0x0d || ch === 0x09 || ch === 0xfeff) continue;
    return ch === 0x5b; // '['
  }
  return false;
}

/**
 * Parse chat file text into an array. A file holding the list as one JSON
 * string (double-encoded) is unwrapped. Returns null when it is not a list.
 */
function parseChatsText(text) {
  let value = JSON.parse(text);
  if (typeof value === 'string') value = JSON.parse(value);
  return Array.isArray(value) ? value : null;
}

const chatTime = (c) => {
  const n = Number(c && typeof c === 'object' ? c.timestamp : NaN);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Split a chat list into what stays in the file and what goes to the archive (the oldest by
 * timestamp). The order of the kept chats is not changed. Cheap when under the limits: one length
 * check of the text already serialized.
 * @returns {{ keep: unknown[], archive: unknown[], text: string }}
 */
function splitForLimit(list, { maxChats = MAX_CHATS, maxBytes = MAX_BYTES } = {}) {
  const text = JSON.stringify(list);
  if (list.length <= maxChats && text.length <= maxBytes) return { keep: list, archive: [], text };
  const sizes = list.map((c) => { try { return JSON.stringify(c).length + 1; } catch { return 0; } });
  const order = list.map((_, i) => i).sort((a, b) => chatTime(list[a]) - chatTime(list[b]) || b - a);
  let count = list.length;
  let bytes = text.length;
  const out = new Set();
  for (const i of order) {
    // The newest chat always stays, whatever its size.
    if (count <= 1) break;
    if (count <= maxChats && bytes <= maxBytes) break;
    out.add(i);
    count -= 1;
    bytes -= sizes[i];
  }
  const keep = [];
  const archive = [];
  list.forEach((c, i) => (out.has(i) ? archive : keep).push(c));
  archive.sort((a, b) => chatTime(a) - chatTime(b));
  return { keep, archive, text: JSON.stringify(keep) };
}

/** `<dir>/chats-archive.jsonl` beside `<dir>/chats.json`. */
const archivePathFor = (file) => file.replace(/\.json$/i, '') + '-archive.jsonl';

function createChatStore({ getFilePath, logger = console, maxChats = MAX_CHATS, maxBytes = MAX_BYTES, debounceMs = UPSERT_DEBOUNCE_MS, getArchivePath = null } = {}) {
  if (typeof getFilePath !== 'function') throw new Error('createChatStore: getFilePath is required');
  const archiveFile = () => (typeof getArchivePath === 'function' ? getArchivePath() : archivePathFor(getFilePath()));

  // The list as it is (or is about to be) on disk, once read; tied to the file it came from.
  let cache = null;
  let cacheFile = null;
  let upsertTimer = null;
  let upsertWaiters = [];

  let pending = null;   // newest serialized snapshot not yet on disk
  let pendingGen = 0;   // its sequence number
  let nextGen = 0;
  // flushSync wrote everything up to this sequence number; an async write of
  // an older snapshot that finishes later must not replace it.
  let syncFlushedGen = 0;
  let writing = null;   // promise of the drain loop, while it runs
  let lastOk = true;    // did the newest write reach the disk (save() resolves with it)

  async function renameWithRetry(from, to) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.promises.rename(from, to);
        return;
      } catch (err) {
        // Windows: antivirus / the search indexer can hold the target for a moment.
        if (attempt >= RENAME_RETRIES || !RENAME_RETRY_CODES.has(err && err.code)) throw err;
        await sleep(40 * (attempt + 1));
      }
    }
  }

  async function writeAtomic(file, text, gen) {
    const tmp = `${file}.tmp`;
    await fs.promises.writeFile(tmp, text, 'utf8');
    if (gen <= syncFlushedGen) {
      // A newer snapshot was written synchronously meanwhile (quit path).
      try { await fs.promises.rm(tmp, { force: true }); } catch { /* best effort */ }
      return;
    }
    try {
      await renameWithRetry(tmp, file);
    } catch (err) {
      // Rename kept failing: a direct write still beats losing the save.
      logger.warn(`[Chats] Atomic replace failed (${err.code || err.message}); writing in place.`);
      await fs.promises.writeFile(file, text, 'utf8');
      try { await fs.promises.rm(tmp, { force: true }); } catch { /* best effort */ }
    }
  }

  function drain() {
    if (writing) return writing;
    writing = (async () => {
      try {
        while (pending !== null) {
          const text = pending;
          const gen = pendingGen;
          pending = null;
          try {
            await writeAtomic(getFilePath(), text, gen);
            lastOk = true;
          } catch (err) {
            lastOk = false;
            logger.warn('[Chats] Could not save chats:', err && err.message);
          }
        }
      } finally {
        writing = null;
      }
    })();
    return writing;
  }

  /**
   * Queue a snapshot for saving. `chats` is the array or its JSON text.
   * Resolves true once the newest snapshot is on disk (false if rejected, or its write failed).
   */
  function save(chats) {
    let list;
    if (typeof chats === 'string') {
      if (!looksLikeJsonArray(chats)) {
        logger.warn('[Chats] Refusing to save: payload is not a JSON list.');
        return Promise.resolve(false);
      }
      try {
        list = parseChatsText(chats);
      } catch { list = null; }
      if (!list) {
        logger.warn('[Chats] Refusing to save: payload is not valid JSON.');
        return Promise.resolve(false);
      }
    } else if (Array.isArray(chats)) {
      list = chats;
    } else {
      logger.warn('[Chats] Refusing to save: payload is not a list.');
      return Promise.resolve(false);
    }
    // A whole list replaces whatever upserts were waiting (it was built from the newest read).
    cancelUpsertTimer();
    return commit(list);
  }

  /** Archive what is over the limit, then queue the rest for the file. */
  function commit(list, { now = true } = {}) {
    let split;
    try {
      split = splitForLimit(list, { maxChats, maxBytes });
    } catch (err) {
      logger.warn('[Chats] Could not serialize chats:', err && err.message);
      settleUpserts(false);
      return Promise.resolve(false);
    }
    if (split.archive.length) {
      try {
        const lines = split.archive.map((c) => JSON.stringify(c)).join('\n') + '\n';
        fs.appendFileSync(archiveFile(), lines, 'utf8');
        logger.warn(`[Chats] ${split.archive.length} older chats moved to ${archiveFile()} (limit ${maxChats} chats / ${maxBytes} bytes).`);
      } catch (err) {
        // The archive could not be written: keep everything in the file rather than lose a chat.
        logger.warn('[Chats] Could not write the chat archive; the file keeps every chat:', err && err.message);
        split = { keep: list, archive: [], text: JSON.stringify(list) };
      }
    }
    cache = split.keep.slice();
    cacheFile = getFilePath();
    nextGen += 1;
    pending = split.text;
    pendingGen = nextGen;
    // flushSync writes it itself, synchronously.
    if (!now) return Promise.resolve(true);
    const done = drain().then(() => lastOk, () => false);
    const waiters = upsertWaiters;
    upsertWaiters = [];
    void done.then((ok) => { for (const w of waiters) w(ok); });
    return done;
  }

  function cancelUpsertTimer() {
    if (upsertTimer) clearTimeout(upsertTimer);
    upsertTimer = null;
  }

  function settleUpserts(ok) {
    const waiters = upsertWaiters;
    upsertWaiters = [];
    for (const w of waiters) w(ok);
  }

  /** The cached list for the current file, reading it first when needed. */
  let reading = null;
  async function current() {
    if (cache && cacheFile === getFilePath()) return cache;
    // Upserts that arrive together share one read (each must see the others' chats).
    if (!reading) {
      reading = (async () => {
        try {
          const loaded = await readFile();
          if (!(cache && cacheFile === getFilePath())) {
            cache = Array.isArray(loaded) ? loaded.slice() : [];
            cacheFile = getFilePath();
          }
          return cache;
        } finally {
          reading = null;
        }
      })();
    }
    return reading;
  }

  /**
   * PS-02: put ONE chat in (replaced by id, its other fields kept, or added first) and write a
   * moment later. Resolves true once that write reached the disk.
   */
  async function upsert(chat) {
    if (!chat || typeof chat !== 'object' || Array.isArray(chat) || (typeof chat.id !== 'string' && typeof chat.id !== 'number') || chat.id === '') {
      logger.warn('[Chats] Refusing to save: not a chat.');
      return false;
    }
    let list;
    try {
      list = await current();
    } catch (err) {
      // Unreadable for a reason other than "missing" or "damaged" (moved aside): nothing is written.
      logger.warn('[Chats] Could not read chats before saving one:', err && err.message);
      return false;
    }
    const at = list.findIndex((c) => c !== null && typeof c === 'object' && c.id === chat.id);
    if (at < 0) list.unshift(chat);
    else list[at] = { ...list[at], ...chat };
    return new Promise((resolve) => {
      upsertWaiters.push(resolve);
      cancelUpsertTimer();
      upsertTimer = setTimeout(() => { upsertTimer = null; void commit(cache || []); }, debounceMs);
      if (typeof upsertTimer.unref === 'function') upsertTimer.unref();
    });
  }

  /** Write whatever is still waiting, synchronously. For quit / session end. */
  function flushSync() {
    let waiters = [];
    if (upsertTimer && cache) {
      cancelUpsertTimer();
      waiters = upsertWaiters;
      upsertWaiters = [];
      void commit(cache, { now: false });
    }
    if (pending === null) return false;
    const text = pending;
    syncFlushedGen = pendingGen;
    pending = null;
    const file = getFilePath();
    const tmp = `${file}.quit.tmp`;
    try {
      fs.writeFileSync(tmp, text, 'utf8');
      try {
        fs.renameSync(tmp, file);
      } catch {
        fs.writeFileSync(file, text, 'utf8');
        try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
      }
      for (const w of waiters) w(true);
      return true;
    } catch (err) {
      logger.warn('[Chats] Final save failed:', err && err.message);
      for (const w of waiters) w(false);
      return false;
    }
  }

  /**
   * Read the saved chats. Returns an array, or null when there is no file.
   * An unreadable file is moved aside (never deleted) and an interrupted
   * write's temp file is tried before giving up.
   */
  async function load() {
    if (cache && cacheFile === getFilePath()) return cache.slice();
    const list = await readFile();
    if (Array.isArray(list)) {
      cache = list.slice();
      cacheFile = getFilePath();
    }
    return list;
  }

  async function readFile() {
    const file = getFilePath();
    let text;
    try {
      text = await fs.promises.readFile(file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
    try {
      const chats = parseChatsText(text);
      if (chats) return chats;
      throw new Error('chat file does not contain a list');
    } catch (err) {
      const aside = `${file}.corrupt-${Date.now()}`;
      logger.warn(`[Chats] chats.json unreadable (${err.message}); keeping it as ${aside}.`);
      try { await fs.promises.rename(file, aside); } catch { /* leave it where it is */ }
      for (const candidate of [`${file}.tmp`, `${file}.quit.tmp`]) {
        try {
          const recovered = parseChatsText(await fs.promises.readFile(candidate, 'utf8'));
          if (recovered) {
            logger.warn(`[Chats] Recovered ${recovered.length} chats from ${candidate}.`);
            return recovered;
          }
        } catch { /* not there or not valid */ }
      }
      return [];
    }
  }

  return {
    save,
    upsert,
    load,
    flushSync,
    archivePath: archiveFile,
    /** Delete-my-data and tests: forget the list kept in memory (the next read goes to the file). */
    forget: () => { cancelUpsertTimer(); settleUpserts(false); cache = null; cacheFile = null; pending = null; },
    /** Resolves when no write is running (tests / shutdown diagnostics). */
    idle: () => (writing ? writing.then(() => undefined) : Promise.resolve()),
  };
}

module.exports = { createChatStore, looksLikeJsonArray, parseChatsText, splitForLimit, archivePathFor, MAX_CHATS, MAX_BYTES };
