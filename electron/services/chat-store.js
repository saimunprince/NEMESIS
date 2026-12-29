'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// The chat history file (<userData>/chats.json): one compact JSON array, as older versions wrote
// it. Writes are async and atomic (temp file, then rename), only the newest waiting snapshot is
// written, single chats can be upserted with a debounce, the list is capped (older chats move to
// an append-only archive, never deleted) and a file that cannot be read is set aside, not lost.

const fs = require('fs');
const fsp = fs.promises;
const { maskPinAnswers, maskPinAnswersInList } = require('./chat-pin-mask');

const MAX_CHATS = 500;
const MAX_BYTES = 5 * 1024 * 1024;
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_WAITS_MS = [40, 80, 120, 160];

function looksLikeJsonArray(text) {
  if (typeof text !== 'string') return false;
  for (const ch of text) {
    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\uFEFF') continue;
    return ch === '[';
  }
  return false;
}

/** Parse the file's text. A JSON string inside (double-encoded file) is parsed once more. */
function parseChatsText(text) {
  let value = JSON.parse(text);
  if (typeof value === 'string') value = JSON.parse(value);
  return Array.isArray(value) ? value : null;
}

function archivePathFor(file) {
  return `${String(file).replace(/\.json$/i, '')}-archive.jsonl`;
}

function stampOf(chat) {
  const t = chat ? Number(chat.timestamp) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** Cut a list to the limits: oldest chats leave first, the newest one always stays. */
function splitForLimit(list, { maxChats, maxBytes }) {
  const text = JSON.stringify(list);
  if (list.length <= maxChats && text.length <= maxBytes) return { keep: list, archive: [], text };

  // Oldest first; equal stamps: the one further down the list counts as older.
  const order = list.map((chat, index) => ({ index, stamp: stampOf(chat) }));
  order.sort((a, b) => (a.stamp - b.stamp) || (b.index - a.index));

  const leaving = new Set();
  let count = list.length;
  let size = text.length;
  for (const { index } of order) {
    if (count <= 1) break;
    if (count <= maxChats && size <= maxBytes) break;
    leaving.add(index);
    count -= 1;
    size -= JSON.stringify(list[index]).length + 1;
  }

  const keep = list.filter((_, i) => !leaving.has(i));
  const archive = order.filter((o) => leaving.has(o.index)).map((o) => list[o.index]);
  return { keep, archive, text: JSON.stringify(keep) };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createChatStore({
  getFilePath,
  logger = console,
  maxChats = MAX_CHATS,
  maxBytes = MAX_BYTES,
  debounceMs = 1500,
  getArchivePath = null,
} = {}) {
  if (typeof getFilePath !== 'function') throw new Error('createChatStore: getFilePath is required');

  const warn = (...args) => { if (logger && typeof logger.warn === 'function') logger.warn(...args); };
  const refused = (why) => {
    warn(`[Chats] Refusing to save: ${why}.`);
    return false;
  };
  const currentArchive = () => (getArchivePath ? getArchivePath() : archivePathFor(getFilePath()));

  let memory = null;          // { file, list } for the file the list came from
  let pending = null;         // newest snapshot not yet written: { file, text, seq, settles }
  let lastSeq = 0;
  let flushedSeq = 0;         // highest snapshot written by flushSync
  let writer = null;          // the running drain
  let timer = null;           // upsert debounce
  let waiters = [];           // resolvers of upserts waiting for the debounce
  let reading = null;         // { file, promise } shared by concurrent reads

  const settleAll = (list, value) => { for (const fn of list) fn(value); };

  function takeWaiters() {
    if (timer) { clearTimeout(timer); timer = null; }
    const out = waiters;
    waiters = [];
    return out;
  }

  // Prepare a snapshot of `list`: archive what is over the limit, keep the rest as the newest
  // pending text. Returns false when nothing could be prepared.
  function stage(list, settles) {
    const file = getFilePath();
    let parts;
    try {
      parts = splitForLimit(list, { maxChats, maxBytes });
    } catch (err) {
      warn('[Chats] Could not serialize chats:', err);
      settleAll(settles, false);
      return false;
    }

    let { keep, text } = parts;
    if (parts.archive.length) {
      const target = currentArchive();
      try {
        fs.appendFileSync(target, parts.archive.map((c) => `${JSON.stringify(c)}\n`).join(''), 'utf8');
        warn(`[Chats] ${parts.archive.length} older chats moved to ${target} (limit ${maxChats} chats / ${maxBytes} bytes).`);
      } catch (err) {
        warn('[Chats] Could not write the chat archive; the file keeps every chat:', err);
        keep = list;
        text = JSON.stringify(list);
      }
    }

    memory = { file, list: keep };
    const carried = pending ? pending.settles : [];
    lastSeq += 1;
    pending = { file, text, seq: lastSeq, settles: carried.concat(settles) };
    return true;
  }

  async function renameWithRetry(from, to) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fsp.rename(from, to);
        return;
      } catch (err) {
        if (!RENAME_RETRY_CODES.has(err.code) || attempt >= RENAME_WAITS_MS.length) throw err;
        await pause(RENAME_WAITS_MS[attempt]);
      }
    }
  }

  async function writeSnapshot(snap) {
    const temp = `${snap.file}.tmp`;
    try {
      let staged = true;
      try {
        await fsp.writeFile(temp, snap.text, 'utf8');
      } catch {
        staged = false;
      }
      if (staged && snap.seq <= flushedSeq) {
        await fsp.unlink(temp).catch(() => {});
        return true;
      }
      if (staged) {
        try {
          await renameWithRetry(temp, snap.file);
          return true;
        } catch (err) {
          warn(`[Chats] Atomic replace failed (${err.code || err.message}); writing in place.`);
        }
      }
      await fsp.writeFile(snap.file, snap.text, 'utf8');
      if (staged) await fsp.unlink(temp).catch(() => {});
      return true;
    } catch (err) {
      warn('[Chats] Could not save chats:', err);
      return false;
    }
  }

  function drain() {
    if (writer) return writer;
    writer = (async () => {
      while (pending) {
        const snap = pending;
        pending = null;
        const ok = await writeSnapshot(snap);
        settleAll(snap.settles, ok);
      }
      writer = null;
    })();
    return writer;
  }

  function commit(list, extra = []) {
    return new Promise((resolve) => {
      if (stage(list, extra.concat(resolve))) drain();
    });
  }

  // Read the list behind `file` (null when there is no file). Damaged contents are set aside.
  async function readFromDisk(file) {
    let text;
    try {
      text = await fsp.readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }

    let list = null;
    let reason = 'not a list';
    try {
      list = parseChatsText(text);
    } catch (err) {
      reason = err.message;
    }

    if (!list) {
      const aside = `${file}.corrupt-${Date.now()}`;
      try {
        await fsp.rename(file, aside);
        warn(`[Chats] chats.json unreadable (${reason}); keeping it as ${aside}.`);
      } catch (err) {
        warn(`[Chats] chats.json unreadable (${reason}); could not move it aside:`, err);
      }
      list = [];
      for (const candidate of [`${file}.tmp`, `${file}.quit.tmp`]) {
        try {
          const found = parseChatsText(await fsp.readFile(candidate, 'utf8'));
          if (found) {
            warn(`[Chats] Recovered ${found.length} chats from ${candidate}.`);
            list = found;
            break;
          }
        } catch { /* try the next one */ }
      }
    }

    if (getFilePath() === file) memory = { file, list };
    return list;
  }

  function readShared(file) {
    if (reading && reading.file === file) return reading.promise;
    const promise = readFromDisk(file).finally(() => {
      if (reading && reading.promise === promise) reading = null;
    });
    reading = { file, promise };
    return promise;
  }

  async function load() {
    const file = getFilePath();
    if (memory && memory.file === file) return memory.list.slice();
    const list = await readShared(file);
    return list ? list.slice() : null;
  }

  function save(chats) {
    let list = chats;
    if (typeof chats === 'string') {
      if (!looksLikeJsonArray(chats)) return Promise.resolve(refused('payload is not a JSON list'));
      try {
        list = parseChatsText(chats);
      } catch {
        list = null;
      }
      if (!list) return Promise.resolve(refused('payload is not valid JSON'));
    } else if (!Array.isArray(chats)) {
      return Promise.resolve(refused('payload is not a list'));
    }
    // SEC-15: a PIN typed in answer to a PIN prompt is masked before it is kept (chat-pin-mask.js).
    return commit(maskPinAnswersInList(list), takeWaiters());
  }

  // The list this store works on, read from the file once. False when the file cannot be read.
  async function ready(what) {
    const file = getFilePath();
    if (memory && memory.file === file) return true;
    let list;
    try {
      list = await readShared(file);
    } catch (err) {
      warn(`[Chats] Could not read chats before ${what}:`, err);
      return false;
    }
    if (getFilePath() !== file) return ready(what);
    if (!memory || memory.file !== file) memory = { file, list: list || [] };
    return true;
  }

  // BL-07: one change to the stored list, made on the list this store holds (which already has
  // every chat handed to upsert, written or not) and written through the same queue as every
  // other save. `change(list)` answers the new list, or null when there is nothing to write.
  // Nothing is read by the page in between, so a save of the live chat cannot be lost to it.
  async function edit(what, change) {
    if (!(await ready(what))) return { ok: false, code: 'read_failed' };
    const next = change(memory.list);
    if (!next) return { ok: true, changed: false };
    // An upsert still waiting for its debounce rides on this write.
    const ok = await commit(next, takeWaiters());
    return ok ? { ok: true, changed: true } : { ok: false, code: 'write_failed' };
  }

  /** Takes one chat out of the stored list. `{ ok, removed, chat }`; a chat that is not there is not an error. */
  async function remove(id) {
    if (!(typeof id === 'number' || (typeof id === 'string' && id !== ''))) return { ok: false, code: 'bad_id' };
    let gone = null;
    const done = await edit('deleting one', (list) => {
      const at = list.findIndex((c) => c && c.id === id);
      if (at < 0) return null;
      gone = list[at];
      return list.filter((_, i) => i !== at);
    });
    if (!done.ok) return done;
    return { ok: true, removed: Boolean(gone), chat: gone };
  }

  /** Gives one stored chat a title the user chose (titleSet: later turns keep it). Every other field stays. */
  async function rename(id, title) {
    if (!(typeof id === 'number' || (typeof id === 'string' && id !== ''))) return { ok: false, code: 'bad_id' };
    const clean = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    if (!clean) return { ok: false, code: 'bad_title' };
    let found = false;
    const done = await edit('renaming one', (list) => {
      const at = list.findIndex((c) => c && c.id === id);
      if (at < 0) return null;
      found = true;
      const next = list.slice();
      next[at] = { ...list[at], title: clean, titleSet: true };
      return next;
    });
    if (!done.ok) return done;
    if (!found) return { ok: false, code: 'not_found' };
    return { ok: true, title: clean };
  }

  async function upsert(incoming) {
    const usableId = incoming && (typeof incoming.id === 'number' || (typeof incoming.id === 'string' && incoming.id !== ''));
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming) || !usableId) return refused('not a chat');
    // SEC-15: a PIN typed in answer to a PIN prompt is masked before it is kept (chat-pin-mask.js).
    const chat = maskPinAnswers(incoming);

    if (!(await ready('saving one'))) return false;
    const file = memory.file;

    const list = memory.list.slice();
    const at = list.findIndex((c) => c && c.id === chat.id);
    // A title the user gave in Earlier (titleSet) outlives the automatic title each turn carries.
    if (at >= 0) list[at] = list[at].titleSet === true ? { ...list[at], ...chat, title: list[at].title, titleSet: true } : { ...list[at], ...chat };
    else list.unshift(chat);
    memory = { file, list };

    return new Promise((resolve) => {
      waiters.push(resolve);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const group = waiters;
        waiters = [];
        if (!memory) { settleAll(group, false); return; }
        if (stage(memory.list, group)) drain();
      }, debounceMs);
      if (timer.unref) timer.unref();
    });
  }

  function flushSync() {
    if (timer) {
      const group = takeWaiters();
      if (memory) stage(memory.list, group);
      else settleAll(group, false);
    }
    if (!pending) return false;

    const snap = pending;
    pending = null;
    const temp = `${snap.file}.quit.tmp`;
    try {
      try {
        fs.writeFileSync(temp, snap.text, 'utf8');
        fs.renameSync(temp, snap.file);
      } catch {
        fs.writeFileSync(snap.file, snap.text, 'utf8');
        try { fs.unlinkSync(temp); } catch { /* not there */ }
      }
      flushedSeq = Math.max(flushedSeq, snap.seq);
      settleAll(snap.settles, true);
      return true;
    } catch (err) {
      warn('[Chats] Final save failed:', err);
      settleAll(snap.settles, false);
      return false;
    }
  }

  function forget() {
    settleAll(takeWaiters(), false);
    if (pending) settleAll(pending.settles, false);
    pending = null;
    memory = null;
  }

  function idle() {
    return writer ? writer.then(() => undefined) : Promise.resolve();
  }

  return { load, save, upsert, remove, rename, idle, forget, flushSync, archivePath: currentArchive };
}

module.exports = {
  MAX_BYTES,
  MAX_CHATS,
  archivePathFor,
  createChatStore,
  looksLikeJsonArray,
  parseChatsText,
  splitForLimit,
};
