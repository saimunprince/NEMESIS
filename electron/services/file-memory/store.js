'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// One account's notes folder: Markdown notes with frontmatter plus MEMORY.md as the index. The
// SDK touches this folder with its own tools; this class serves the app's layers (Memory page,
// migration, picture memories) and guards three things: every path stays inside the folder,
// writes are whole-or-nothing and run in one queue, and a note over the size limit is refused.

const official = require('./official');
const platformPaths = require('../../platform/paths');
const nodePath = require('path');
const fs = require('fs');
const { randomInt } = require('crypto');
const { EventEmitter } = require('events');

const { VIRTUAL_ROOT, INDEX_FILE, memoryTool: says } = official;

const LIMITS = Object.freeze({
  depth: 6, // path levels inside /memories
  descriptionChars: 400,
  nameChars: 120,
  segmentChars: 120,
  fileChars: 60000, // a longer note is refused, never cut
  files: 5000, // declared for callers; not enforced here
});

const IMAGE_FILE = /\.(?:heic|gif|bmp|png|webp|jpe?g)$/i;
const PICTURE_NAME = /^[0-9A-Za-z][\w.-]{0,150}\.(?:png|webp|jpe?g)$/i;
const RESERVED_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i;
const TEMP_TAG = '.tmp-';
const STALE_TEMP_MS = 60000;
const TYPE_CHARS = 40;
const INDEX_LOWER = INDEX_FILE.toLowerCase();

const TEXT = {
  tooDeep: (p) => `Path ${p} is nested too deep (at most ${LIMITS.depth} levels inside ${VIRTUAL_ROOT}).`,
  badName: (p) => `Path ${p} is not a usable memory file name. Use letters, numbers and dashes, like /memories/sister-ayesha.md.`,
  pictureRefused: "Error: pictures in memory are saved by Jarvis itself (remember_photo). Write the story in the photo's .md note instead.",
  tooBig: (p, n) => `Error: ${p} would be ${n} characters; the limit is ${LIMITS.fileChars}. Keep each memory to one fact and move detail into separate files.`,
  indexKept: 'The index cannot be deleted from here.',
  indexIsIndex: 'MEMORY.md is the index',
  saved: (p) => `Saved ${p}.`,
};

class MemoryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MemoryError';
  }
}

const refuse = (message) => { throw new MemoryError(message); };
const lf = (value) => String(value).replace(/\r\n?/g, '\n');
const oneSpace = (value) => String(value).replace(/\s+/g, ' ').trim();
const reason = (fault) => (fault && fault.message) || String(fault);

function shorten(value, most) {
  if (value.length <= most) return value;
  return `${value.slice(0, most - 1).trimEnd()}…`;
}

function anyControl(value) {
  return Array.from(value).some((ch) => {
    const code = ch.codePointAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  });
}

function unusablePart(part) {
  if (part[0] === '.' || part.length > LIMITS.segmentChars) return true;
  if (/[<>:"|?*\\]/.test(part) || /[. ]$/.test(part)) return true;
  return RESERVED_DEVICE.test(part) || anyControl(part);
}

function inside(child, parent) {
  if (child === parent) return true;
  const withSep = parent.endsWith(nodePath.sep) ? parent : parent + nodePath.sep;
  return child.startsWith(withSep);
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

function writeAtomic(file, data) {
  const suffix = Date.now().toString(36) + randomInt(36 ** 4).toString(36).padStart(4, '0');
  const scratch = nodePath.join(nodePath.dirname(file), `.${nodePath.basename(file)}${TEMP_TAG}${process.pid}-${suffix}`);
  fs.writeFileSync(scratch, data);
  let tries = 0;
  for (;;) {
    try {
      fs.renameSync(scratch, file);
      return;
    } catch (fault) {
      tries += 1;
      if (fault && RETRYABLE.has(fault.code) && tries <= 4) {
        pause(30 * tries); // an indexer or virus scanner may hold the file for a moment
        continue;
      }
      try { fs.unlinkSync(scratch); } catch { /* nothing to remove */ }
      throw fault;
    }
  }
}

// --- reading a note --------------------------------------------------------------------------

const HEADER = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;

function unwrap(raw) {
  const value = raw.trim();
  const first = value[0];
  if (value.length < 2 || value[value.length - 1] !== first) return value;
  if (first === '"') {
    try {
      const parsed = JSON.parse(value);
      return typeof parsed === 'string' ? parsed : String(parsed);
    } catch {
      return value.slice(1, -1);
    }
  }
  return first === "'" ? value.slice(1, -1) : value;
}

function parseNote(raw) {
  const text = lf(raw ?? '').replace(/^\ufeff/, '');
  const found = HEADER.exec(text);
  const fields = {};
  const metadata = {};
  const body = found ? text.slice(found[0].length) : text;
  if (found) {
    let nested = false;
    for (const row of found[1].split('\n')) {
      const top = /^([A-Za-z][\w-]*)[ \t]*:(.*)$/.exec(row);
      if (top) {
        const key = top[1].toLowerCase();
        fields[key] = unwrap(top[2]);
        nested = key === 'metadata' && fields[key] === '';
      } else if (nested && /^[ \t]/.test(row)) {
        const sub = /^[ \t]+(["']?)([^"':]+?)\1[ \t]*:(.*)$/.exec(row);
        if (sub) metadata[sub[2]] = unwrap(sub[3]);
      } else if (row.trim()) {
        nested = false;
      }
    }
  }
  let summary = oneSpace(fields.description || '');
  if (!summary) {
    const firstLine = body.split('\n').find((row) => row.trim()) || '';
    summary = oneSpace(firstLine.replace(/^[#>*\-\s]+/, ''));
  }
  return {
    body,
    fields,
    metadata,
    hasHeader: Boolean(found) && String(fields.description || '').trim() !== '',
    modified: metadata.modified || '',
    type: shorten(oneSpace(metadata.type || fields.type || ''), TYPE_CHARS),
    name: shorten(oneSpace(fields.name || ''), LIMITS.nameChars),
    description: shorten(summary, LIMITS.descriptionChars),
  };
}

const pictureField = (fields) => {
  const value = String((fields && fields.image) || '').trim();
  return PICTURE_NAME.test(value) ? value : '';
};

// --- index lines -------------------------------------------------------------------------------

// Every link target in a line, normalised for comparison.
function targetsIn(line) {
  const out = [];
  for (const hit of String(line).matchAll(/\]\(([^)]*)\)/g)) {
    let t = hit[1].trim();
    if (t[0] === '<' && t.endsWith('>')) t = t.slice(1, -1).trim();
    t = t.replace(/^\.?\//, '').replace(/^memories\//i, '');
    out.push(t.toLowerCase());
  }
  return out;
}

const pointsAt = (line, rel) => targetsIn(line).includes(String(rel).toLowerCase());

// --- the store -----------------------------------------------------------------------------------

class FileMemory extends EventEmitter {
  constructor({ dir, now, log } = {}) {
    super();
    if (!dir) throw new Error('FileMemory: dir is required');
    this.dir = nodePath.resolve(dir);
    this.indexPath = nodePath.join(this.dir, INDEX_FILE);
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.log = typeof log === 'function' ? log : () => {};
    this._real = '';
    this._tail = Promise.resolve();
    this._seen = new Map(); // absolute path → { mtimeMs, size, note }
  }

  ensure() {
    fs.mkdirSync(this.dir, { recursive: true });
    this._real = fs.realpathSync(this.dir);
    const tooOld = this.now() - STALE_TEMP_MS;
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { names = []; }
    for (const name of names.filter((n) => n.includes(TEMP_TAG))) {
      const leftover = nodePath.join(this.dir, name);
      try {
        if (fs.statSync(leftover).mtimeMs < tooOld) fs.rmSync(leftover, { force: true });
      } catch { /* leave it for next time */ }
    }
    return this;
  }

  // Runs `job` after every job queued before it; a failure does not block the next one.
  _serial(job) {
    const run = this._tail.then(() => job());
    this._tail = run.then(() => undefined, () => undefined);
    return run;
  }

  resolve(input) {
    const asGiven = String(input ?? '').trim();
    let plain;
    try { plain = decodeURIComponent(asGiven); } catch { plain = asGiven; }
    plain = plain.split('\\').join('/');
    const rooted = plain === VIRTUAL_ROOT || plain.startsWith(`${VIRTUAL_ROOT}/`);
    if (!rooted) refuse(says.mustStartWithRoot(asGiven));
    const parts = plain.slice(VIRTUAL_ROOT.length).split('/').filter(Boolean);
    if (parts.length > LIMITS.depth) refuse(TEXT.tooDeep(asGiven));
    if (parts.includes('.') || parts.includes('..')) refuse(says.escapes(asGiven));
    if (parts.some(unusablePart)) refuse(TEXT.badName(asGiven));

    const rel = parts.join('/');
    const abs = rel ? nodePath.join(this.dir, ...parts) : this.dir;
    if (!inside(abs, this.dir)) refuse(says.escapes(asGiven));

    // A junction or link inside the folder must never lead out of it.
    if (!this._real) this.ensure();
    let probe = abs;
    while (probe !== this.dir && !fs.existsSync(probe)) probe = nodePath.dirname(probe);
    let real = '';
    try { real = fs.realpathSync(probe); } catch { refuse(says.escapes(asGiven)); }
    if (!inside(platformPaths.pathKey(real), platformPaths.pathKey(this._real))) refuse(says.escapes(asGiven));

    return {
      virtual: rel ? `${VIRTUAL_ROOT}/${rel}` : VIRTUAL_ROOT,
      isIndex: parts.length === 1 && parts[0].toLowerCase() === INDEX_LOWER,
      isRoot: !rel,
      abs,
      rel,
    };
  }

  read(where) {
    let spot;
    try { spot = this.resolve(where); } catch (fault) { return { ok: false, text: fault.message }; }
    if (spot.isRoot) return { ok: false, text: says.fileMissing(VIRTUAL_ROOT) };
    let isFile = false;
    try { isFile = fs.statSync(spot.abs).isFile(); } catch { isFile = false; }
    if (!isFile) return { ok: false, text: says.notFound(spot.virtual) };
    try {
      return { text: fs.readFileSync(spot.abs, 'utf8'), ok: true };
    } catch {
      return { ok: false, text: says.notFound(spot.virtual) };
    }
  }

  _checkSize(virtual, content) {
    if (content.length > LIMITS.fileChars) refuse(TEXT.tooBig(virtual, content.length));
  }

  writeNote(where, text, ctx = {}) {
    return this._serial(async () => {
      try {
        const spot = this.resolve(where);
        if (spot.isRoot) refuse(says.fileMissing(VIRTUAL_ROOT));
        if (IMAGE_FILE.test(nodePath.basename(spot.abs))) refuse(TEXT.pictureRefused);
        const content = lf(text ?? '');
        this._checkSize(spot.virtual, content);
        const isNew = !fs.existsSync(spot.abs);
        fs.mkdirSync(nodePath.dirname(spot.abs), { recursive: true });
        const session = ctx ? ctx.sessionId : undefined;
        writeAtomic(spot.abs, spot.isIndex ? content : official.stampNote(content, { sessionId: session, now: this.now() }));
        if (isNew && !spot.isIndex) this.addPointers([{ rel: spot.rel, description: parseNote(content).description }]);
        require('../injection-scan').scanAndLog('memory_write', content, { path: spot.virtual });
        this.emit('changed', { path: spot.virtual, op: isNew ? 'create' : 'update' });
        return { changed: spot.virtual, text: TEXT.saved(spot.virtual), ok: true };
      } catch (fault) {
        return { ok: false, text: reason(fault) };
      }
    });
  }

  deleteNote(where) {
    return this._serial(async () => {
      try {
        const spot = this.resolve(where);
        if (spot.isRoot) return { ok: false, text: says.fileMissing(VIRTUAL_ROOT) };
        if (spot.isIndex) return { ok: false, text: TEXT.indexKept };
        let present = false;
        try { present = fs.statSync(spot.abs).isFile(); } catch { present = false; }
        if (!present) return { ok: false, text: says.pathMissing(spot.virtual) };
        if (/\.md$/i.test(spot.rel)) this._dropPicture(spot);
        fs.unlinkSync(spot.abs);
        this.removePointers(spot.rel);
        this.emit('changed', { path: spot.virtual, op: 'delete' });
        return { changed: spot.virtual, text: says.deleted(spot.virtual), ok: true };
      } catch (fault) {
        return { ok: false, text: reason(fault) };
      }
    });
  }

  // The picture a note names (a plain name, never a path) goes with the note.
  _dropPicture(spot) {
    try {
      const picture = pictureField(parseNote(fs.readFileSync(spot.abs, 'utf8')).fields);
      if (!picture) return;
      const folder = nodePath.posix.dirname(spot.rel);
      const next = this.resolve([VIRTUAL_ROOT, folder === '.' ? '' : folder, picture].filter(Boolean).join('/'));
      if (fs.existsSync(next.abs)) fs.unlinkSync(next.abs);
    } catch { /* the note is deleted anyway */ }
  }

  scan() {
    const results = [];
    const visited = new Set();
    const visit = (folder, prefix, level) => {
      let items;
      try { items = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
      for (const item of items) {
        if (item.name[0] === '.' || item.isSymbolicLink()) continue;
        const full = nodePath.join(folder, item.name);
        const rel = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.isDirectory()) {
          if (item.name !== 'node_modules' && level + 1 < LIMITS.depth) visit(full, rel, level + 1);
        } else if (item.isFile() && /\.md$/i.test(item.name) && !(level === 0 && item.name.toLowerCase() === INDEX_LOWER)) {
          const entry = this._entry(full, rel);
          if (entry) {
            visited.add(full);
            results.push(entry);
          }
        }
      }
    };
    visit(this.dir, '', 0);
    for (const known of [...this._seen.keys()]) if (!visited.has(known)) this._seen.delete(known);
    return results.sort((x, y) => (y.mtimeMs - x.mtimeMs) || x.rel.localeCompare(y.rel));
  }

  _entry(full, rel) {
    let info;
    try { info = fs.statSync(full); } catch { return null; }
    let memo = this._seen.get(full);
    if (!memo || memo.mtimeMs !== info.mtimeMs || memo.size !== info.size) {
      try {
        memo = { mtimeMs: info.mtimeMs, size: info.size, note: parseNote(fs.readFileSync(full, 'utf8')) };
      } catch { return null; }
      this._seen.set(full, memo);
    }
    const n = memo.note;
    return {
      path: `${VIRTUAL_ROOT}/${rel}`,
      rel,
      size: info.size,
      mtimeMs: info.mtimeMs,
      image: pictureField(n.fields),
      hasHeader: n.hasHeader,
      type: n.type,
      description: n.description,
      name: n.name,
    };
  }

  list() {
    return this.scan().map((entry) => {
      const out = {
        updatedAt: entry.mtimeMs,
        size: entry.size,
        type: entry.type,
        path: entry.path,
        description: entry.description,
        name: entry.name || entry.rel.replace(/\.md$/i, ''),
      };
      if (entry.image) out.image = entry.image;
      return out;
    });
  }

  stats() {
    let bytes = 0;
    const all = this.scan();
    for (const entry of all) bytes += entry.size;
    return { bytes, notes: all.length };
  }

  // --- MEMORY.md -------------------------------------------------------------------------------

  readIndex() {
    try { return fs.readFileSync(this.indexPath, 'utf8'); } catch { return ''; }
  }

  _appendLines(before, lines) {
    if (lines.length === 0) return 0;
    const joiner = before && !before.endsWith('\n') ? '\n' : '';
    writeAtomic(this.indexPath, before + joiner + lines.join('\n') + '\n');
    return lines.length;
  }

  addPointers(notes) {
    const before = this.readIndex();
    const rows = before.split('\n');
    const added = [];
    for (const note of notes || []) {
      if (!note || !note.rel) continue;
      const rel = String(note.rel);
      const known = rows.some((row) => pointsAt(row, rel)) || added.some((row) => row.includes(`](${rel})`));
      if (known) continue;
      const line = official.backfillLine(note);
      if (line) added.push(line);
    }
    return this._appendLines(before, added);
  }

  appendIndexLines(lines) {
    const before = this.readIndex();
    const taken = new Set(before.split('\n').flatMap(targetsIn));
    const fresh = [];
    for (const raw of lines || []) {
      const line = String(raw ?? '').replace(/[\r\n]+/g, ' ').trim();
      if (line && !targetsIn(line).some((t) => taken.has(t))) fresh.push(line);
    }
    return this._appendLines(before, fresh);
  }

  removePointers(rel) {
    const before = rel ? this.readIndex() : '';
    if (!before) return 0;
    const rows = before.split('\n');
    const kept = rows.filter((row) => !pointsAt(row, rel));
    const gone = rows.length - kept.length;
    if (gone > 0) writeAtomic(this.indexPath, kept.join('\n'));
    return gone;
  }

  ensureIndex() {
    if (fs.existsSync(this.indexPath)) return false;
    const entries = this.scan();
    if (entries.length === 0) return false;
    const built = official.backfillIndex(entries.map(({ rel, description }) => ({ rel, description }))).content;
    if (!built) return false;
    try {
      // Exclusive create: if the SDK made one meanwhile, theirs stays.
      fs.writeFileSync(this.indexPath, built, { flag: 'wx' });
    } catch (fault) {
      if (!fault || fault.code !== 'EEXIST') this.log('warn', `[FileMemory] MEMORY.md was not created: ${reason(fault)}`);
      return false;
    }
    this.emit('changed', { path: `${VIRTUAL_ROOT}/${INDEX_FILE}`, op: 'index' });
    return true;
  }

  bulkWrite(notes) {
    return this._serial(async () => {
      const done = [];
      const failed = [];
      for (const note of notes || []) {
        const asGiven = note && note.rel;
        try {
          const spot = this.resolve(`${VIRTUAL_ROOT}/${asGiven}`);
          if (spot.isRoot) refuse(says.fileMissing(VIRTUAL_ROOT));
          if (spot.isIndex) refuse(TEXT.indexIsIndex);
          const content = lf(note.text ?? '');
          this._checkSize(spot.virtual, content);
          fs.mkdirSync(nodePath.dirname(spot.abs), { recursive: true });
          writeAtomic(spot.abs, content);
          const stamp = note.mtimeMs;
          if (typeof stamp === 'number' && Number.isFinite(stamp) && stamp > 0) {
            const when = new Date(stamp);
            try { fs.utimesSync(spot.abs, when, when); } catch { /* the content is what matters */ }
          }
          done.push({ rel: spot.rel, description: parseNote(content).description });
        } catch (fault) {
          failed.push({ rel: asGiven, error: reason(fault) });
        }
      }
      if (done.length) {
        try {
          if (!this.ensureIndex()) this.addPointers(done);
        } catch (fault) {
          this.log('warn', `[FileMemory] the index was not built after the migration: ${reason(fault)}`);
        }
        this.emit('changed', { count: done.length, op: 'import' });
      }
      return { failed, written: done.length };
    });
  }
}

module.exports = {
  FileMemory,
  MemoryError,
  writeAtomic,
  parseNote,
  IMAGE_FILE,
  INDEX_FILE,
  VIRTUAL_ROOT,
  LIMITS,
};
