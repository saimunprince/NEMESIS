'use strict';
// Clean-room module, built from docs/cleanroom/stores.md (24 Dec 2026).
//
// Photo album storage. Each saved picture leaves three traces in the signed-in account's notes
// folder: a freshly encoded JPEG in photo-memory/, a note beside it that names the JPEG, and a
// single MEMORY.md line ending in "(photo)". File names come from the date plus a slug of the
// title, a name already in use is never taken twice, and a save that fails partway deletes the
// files it had written.

const path = require('path');
const fs = require('fs');
const notes = require('../file-memory/store');
const official = require('../file-memory/official');

const FOLDER = 'photo-memory';
const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(jpe?g|png|webp)$/i;
const CALLER_REL = /^photo-memory\/[a-z0-9][a-z0-9-]{0,120}\.(md|jpg)$/;
const HEADER_BLOCK = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
const LONGEST_LINE = 150;
const MARK = ' (photo)';
const THUMB_LIMIT = 400;
const ORIGIN = {
  panel: 'via the Memory panel',
  clipboard: 'from the clipboard',
  attachment: 'from a picture shared in chat',
  camera: 'with the camera',
};
const TEXT = {
  needTitle: 'Give the photo memory a short title saying what it shows.',
  tooBig: 'That picture is too large to keep (over 40 MB).',
  nothing: 'No picture came with the request, so nothing was saved.',
  unreadable: 'Reading that picture failed. Use a JPG or PNG.',
  crowded: 'Today already has too many photos under that name. Choose another title.',
  saveFailed: 'Saving the photo memory failed just now. Nothing was changed.',
  notPhoto: 'That item is not a photo memory.',
  gone: 'This photo memory no longer exists.',
  noPicture: 'No picture belongs to this memory.',
  badPicture: 'Reading the picture failed.',
  openFailed: 'Opening this photo memory failed.',
  headless: 'This photo memory lacks a header, so it cannot be edited here.',
  notSaved: 'Nothing was saved.',
  notDeleted: 'Nothing was deleted.',
};

class PhotoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PhotoError';
  }
}

const shown = (fault, fallback) => (fault instanceof PhotoError ? fault.message : fallback);

// ---- text tidying -------------------------------------------------------------------------

const unixLines = (s) => String(s ?? '').replace(/\r\n?/g, '\n');

// Control characters other than tab (9) and newline (10) count as spaces.
const isControl = (code) => code === 127 || (code < 32 && code !== 9 && code !== 10);

function clean(value, max) {
  let out = '';
  for (const ch of String(value ?? '')) out += isControl(ch.charCodeAt(0)) ? ' ' : ch;
  return out.replace(/[ \t]+/g, ' ').trim().slice(0, max);
}

function oneLine(value, max) {
  return clean(value, 2 * max).split(/\s+/).filter(Boolean).join(' ').slice(0, max);
}

function tidyFields(raw) {
  const given = raw && typeof raw === 'object' ? raw : {};
  const title = oneLine(given.title, 90);
  if (!title) throw new PhotoError(TEXT.needTitle);
  const list = Array.isArray(given.people) ? given.people : String(given.people ?? '').split(',');
  const people = Array.from(new Set(list.map((who) => oneLine(who, 60)).filter(Boolean).slice(0, 12)));
  return {
    source: Object.keys(ORIGIN).includes(given.source) ? given.source : 'panel',
    feeling: oneLine(given.feeling, 80),
    story: clean(unixLines(given.story), 4000).replace(/\n{3,}/g, '\n\n'),
    people,
    title,
  };
}

// ---- exported pure helpers ----------------------------------------------------------------

const MARKS = /[\u0300-\u036f]/g;

function slugify(title) {
  let slug = String(title ?? '').normalize('NFKD');
  slug = slug.replace(MARKS, '').toLowerCase();
  slug = slug.replace(/[`'’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').replace(/-+$/, '');
  slug = slug.slice(0, 48).replace(/-+$/, '');
  return slug === '' ? 'photo' : slug;
}

function describe(fields = {}) {
  const { feeling = '', people = [], title } = fields;
  const parts = [`Photo of ${title}`];
  if (people && people.length > 0) parts.push(` with ${people.join(', ')}`);
  if (feeling) parts.push(` — ${feeling}`);
  return oneLine(parts.join(''), 300);
}

function pickHook({ hook = '', story = '', feeling = '', people = [] }) {
  if (hook) return hook;
  const said = [];
  if (people && people.length > 0) said.push(`with ${people.join(', ')}`);
  if (feeling) said.push(feeling);
  if (said.length) return said.join(' — ');
  return String(story || '').split(/(?<=[.!?])\s+/)[0] || '';
}

function indexLine(rel, fields = {}) {
  const label = oneLine(fields.title, 90).replace(/[[\]()]/g, '').trim();
  const link = `- [${label || 'Photo'}](${rel})`;
  let tail = oneLine(pickHook(fields), 200);
  const space = LONGEST_LINE - link.length - MARK.length - 3;
  if (tail === '' || space < 8) return `${link}${MARK}`;
  if (tail.length > space) tail = `${tail.slice(0, space - 1).trimEnd()}…`;
  return `${link} — ${tail}${MARK}`;
}

function hookFromDescription(description, title) {
  let left = oneLine(description, 300).replace(/^photo of\s*/i, '');
  const name = oneLine(title, 90);
  const lowered = left.toLowerCase();
  if (name !== '' && lowered.startsWith(name.toLowerCase())) {
    const after = left.slice(name.length);
    const wordEnds = after.length === 0 || /^[\s,.:;—–-]/.test(after);
    if (wordEnds) left = after.replace(/^[\s,.:;—–-]+/, '');
  }
  return left.trim();
}

function dayLabel(ms) {
  const when = new Date(ms);
  const month = when.toLocaleString('en-US', { month: 'short' });
  return [when.getDate(), month, when.getFullYear()].join(' ');
}

function noteText(base, imageFile, fields, savedAt) {
  const { story = '', source = 'panel', people = [], feeling = '', title } = fields;
  const where = ORIGIN[source] || ORIGIN.panel;
  const out = [];
  out.push('---', `name: ${slugify(title)}`);
  out.push(`description: ${JSON.stringify(describe({ title, people, feeling }))}`);
  out.push(`image: ${imageFile}`, 'metadata:', '  type: user', '---', '');
  out.push(`Photo memory from ${dayLabel(savedAt)}, saved ${where}. Its picture, \`${imageFile}\`, sits next to this note.`);
  out.push('', `- What: ${title}`);
  if (people.length) out.push(`- Who: ${people.join(', ')}`);
  if (feeling) out.push(`- Feeling: ${feeling}`);
  if (story) out.push('', story);
  return `${out.join('\n')}\n`;
}

function splitNote(raw) {
  const text = unixLines(raw).replace(/^\ufeff/, '');
  const found = text.match(HEADER_BLOCK);
  if (!found) return { head: '', body: text };
  return { head: found[0], body: text.slice(found[0].length) };
}

function dateFromName(rel) {
  const hit = String(rel ?? '').match(/(?:^|\/)(\d{4})-(\d{2})-(\d{2})-/);
  if (!hit) return 0;
  const [, y, m, d] = hit.map(Number);
  return new Date(y, m - 1, d).getTime();
}

// ---- small private helpers ----------------------------------------------------------------

function ymd(ms) {
  const when = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`;
}

function checkRel(rel) {
  const r = String(rel ?? '').replace(/\\/g, '/').replace(/^\/?memories\//, '');
  if (CALLER_REL.test(r) && r.endsWith('.md')) return r;
  throw new PhotoError(TEXT.notPhoto);
}

function unlinkIfThere(abs) {
  try {
    fs.unlinkSync(abs);
  } catch (fault) {
    if (!fault || fault.code !== 'ENOENT') throw fault;
  }
}

const place = (store, rel) => store.resolve(`${notes.VIRTUAL_ROOT}/${rel}`);

function encodeError(result) {
  const why = result && result.reason;
  if (why === 'too_big') return new PhotoError(TEXT.tooBig);
  if (why === 'empty') return new PhotoError(TEXT.nothing);
  return new PhotoError(TEXT.unreadable);
}

function setDescription(head, value) {
  const rows = head.split('\n');
  const fresh = `description: ${JSON.stringify(value)}`;
  const current = rows.findIndex((row) => /^description\s*:/.test(row));
  if (current >= 0) {
    rows[current] = fresh;
  } else {
    const before = rows.findIndex((row) => /^metadata\s*:/.test(row));
    if (before >= 0) rows.splice(before, 0, fresh);
  }
  return rows.join('\n');
}

// One row of list(): the picture is looked up in photo-memory/ itself.
function albumEntry(store, entry) {
  const row = {
    missing: true,
    createdAt: dateFromName(entry.rel) || entry.mtimeMs,
    updatedAt: entry.mtimeMs,
    description: entry.description,
    title: entry.name,
    image: '',
    rel: entry.rel,
    path: entry.path,
  };
  try {
    const pic = place(store, `${FOLDER}/${entry.image}`);
    row.image = pic.rel;
    row.missing = !fs.existsSync(pic.abs);
  } catch { /* stays '' and missing */ }
  return row;
}

// ---- the album ----------------------------------------------------------------------------

class PhotoMemory {
  constructor(options = {}) {
    const { log, now = Date.now, codec } = options;
    this.now = now;
    this.codec = codec;
    this._thumbs = new Map();
    this.log = log instanceof Function ? log : function quiet() {};
  }

  // Reads one note: where it lives, its raw text, the parsed fields and its picture (or null).
  _read(store, rel) {
    const where = place(store, rel);
    let raw;
    try {
      raw = fs.readFileSync(where.abs, 'utf8'); // a folder or a missing file both throw here
    } catch {
      throw new PhotoError(TEXT.gone);
    }
    const parsed = notes.parseNote(raw);
    const named = String(parsed.fields.image || '').trim();
    let pic = null;
    if (IMAGE_NAME.test(named)) {
      const picRel = path.posix.join(path.posix.dirname(rel), named);
      pic = { rel: picRel, abs: place(store, picRel).abs };
    }
    return { where, raw, parsed, pic };
  }

  _shrink(abs, side) {
    const bytes = fs.readFileSync(abs);
    return this.codec.thumbnail(bytes, side);
  }

  _freeBase(store, stem) {
    for (let n = 1; n <= 999; n += 1) {
      const name = n > 1 ? `${stem}-${n}` : stem;
      const used = fs.existsSync(place(store, `${FOLDER}/${name}.md`).abs)
        || fs.existsSync(place(store, `${FOLDER}/${name}.jpg`).abs);
      if (!used) return name;
    }
    throw new PhotoError(TEXT.crowded);
  }

  _dropThumbs(pictureRel) {
    const prefix = `${pictureRel}|`;
    for (const key of Array.from(this._thumbs.keys())) {
      if (key.startsWith(prefix)) this._thumbs.delete(key);
    }
  }

  save(store, input) {
    return store._serial(async () => {
      const written = [];
      const put = (rel, data) => {
        const abs = place(store, rel).abs;
        notes.writeAtomic(abs, data);
        written.unshift(abs); // newest first, for the rollback below
      };
      try {
        return this._saveNow(store, input, put);
      } catch (fault) {
        for (const abs of written) {
          try { fs.rmSync(abs, { force: true }); } catch { /* keep going */ }
        }
        if (fault instanceof notes.MemoryError || fault instanceof PhotoError) return { ok: false, text: fault.message };
        this.log('error', `[PhotoMemory] save failed: ${(fault && (fault.code || fault.message)) || 'error'}`);
        return { ok: false, text: TEXT.saveFailed };
      }
    });
  }

  _saveNow(store, input, put) {
    const fields = tidyFields(input);
    const encoded = this.codec.encode(input.image);
    if (!encoded || !encoded.ok) throw encodeError(encoded);
    const savedAt = this.now();
    const base = this._freeBase(store, `${ymd(savedAt)}-${slugify(fields.title)}`);
    const files = { note: `${FOLDER}/${base}.md`, jpeg: `${FOLDER}/${base}.jpg` };

    fs.mkdirSync(place(store, FOLDER).abs, { recursive: true });
    put(files.jpeg, encoded.jpeg);
    put(files.note, official.stampNote(noteText(base, `${base}.jpg`, fields, savedAt), { now: savedAt }));
    store.appendIndexLines([indexLine(files.note, fields)]);

    const virtualNote = `${notes.VIRTUAL_ROOT}/${files.note}`;
    store.emit('changed', { op: 'create', path: virtualNote });
    this.log('info', `[PhotoMemory] saved ${files.note} (${encoded.width}×${encoded.height})`);
    return {
      ok: true,
      title: fields.title,
      path: virtualNote,
      image: `${notes.VIRTUAL_ROOT}/${files.jpeg}`,
      text: `Saved the photo memory "${fields.title}" (${virtualNote}).`,
    };
  }

  // Album entries: scanned notes that carry an image and live in photo-memory/.
  list(store) {
    const prefix = `${FOLDER}/`;
    const entries = [];
    for (const entry of store.scan()) {
      if (entry.image && entry.rel.startsWith(prefix)) entries.push(albumEntry(store, entry));
    }
    return entries;
  }

  count(store) {
    try {
      return this.list(store).length;
    } catch {
      return 0;
    }
  }

  thumbnail(store, rel, side) {
    let pic;
    try {
      ({ pic } = this._read(store, checkRel(rel)));
      if (!pic) throw new PhotoError(TEXT.noPicture);
    } catch (fault) {
      return { ok: false, text: shown(fault, TEXT.badPicture) };
    }
    try {
      const stamp = fs.statSync(pic.abs).mtimeMs;
      const key = [pic.rel, side || 0].join('|');
      const kept = this._thumbs.get(key);
      if (kept && kept.mtime === stamp) return { ok: true, dataUrl: kept.dataUrl };
      const small = this._shrink(pic.abs, side);
      if (!small || !small.ok) return { ok: false, text: TEXT.badPicture };
      if (this._thumbs.size >= THUMB_LIMIT) this._thumbs.clear();
      this._thumbs.set(key, { dataUrl: small.dataUrl, mtime: stamp });
      return { ok: true, dataUrl: small.dataUrl };
    } catch {
      return { ok: false, text: TEXT.badPicture };
    }
  }

  open(store, rel) {
    try {
      const target = checkRel(rel);
      const { raw, parsed, pic } = this._read(store, target);
      let dataUrl = '';
      if (pic && fs.existsSync(pic.abs)) {
        const big = this._shrink(pic.abs, 1600);
        if (big && big.ok) dataUrl = big.dataUrl;
      }
      const body = splitNote(raw).body.replace(/^\n+/, '');
      return {
        ok: true,
        missing: dataUrl === '',
        dataUrl,
        body,
        description: parsed.description,
        title: parsed.name,
        path: `${notes.VIRTUAL_ROOT}/${target}`,
      };
    } catch (fault) {
      return { ok: false, text: shown(fault, TEXT.openFailed) };
    }
  }

  // Runs work in the store's write queue; a PhotoError becomes its own text, others the fallback.
  _queued(store, fallback, work) {
    return store._serial(async () => {
      try {
        return await work();
      } catch (fault) {
        return { ok: false, text: shown(fault, fallback) };
      }
    });
  }

  update(store, rel, { description, body } = {}) {
    return this._queued(store, TEXT.notSaved, async () => {
      const target = checkRel(rel);
      const { where, raw, parsed } = this._read(store, target);
      const pieces = splitNote(raw);
      if (pieces.head === '') throw new PhotoError(TEXT.headless);
      const summary = description !== undefined ? oneLine(description, 300) : '';
      const text = body !== undefined
        ? `\n${clean(unixLines(body), 12000).replace(/^\n+/, '')}\n`
        : pieces.body;
      const head = summary ? setDescription(pieces.head, summary) : pieces.head;
      notes.writeAtomic(where.abs, official.stampNote(head + text, { now: this.now() }));

      if (summary && summary !== parsed.description) {
        const whatRow = text.match(/^- What:[ \t]*(.+)$/m);
        const title = (whatRow && whatRow[1].trim()) || parsed.name;
        const hook = hookFromDescription(summary, title);
        store.removePointers(target);
        store.appendIndexLines([indexLine(target, { hook, title })]);
      }
      store.emit('changed', { op: 'update', path: where.virtual });
      return { ok: true, text: 'Saved.' };
    });
  }

  forget(store, rel) {
    return this._queued(store, TEXT.notDeleted, async () => {
      const target = checkRel(rel);
      const where = place(store, target);
      const pictures = [];
      if (fs.existsSync(where.abs)) {
        const own = this._read(store, target).pic;
        if (own) pictures.push(own);
      }
      const twin = target.replace(/\.md$/, '.jpg');
      pictures.push({ rel: twin, abs: place(store, twin).abs });
      pictures.forEach((pic) => unlinkIfThere(pic.abs));
      unlinkIfThere(where.abs);
      store.removePointers(target);
      pictures.forEach((pic) => this._dropThumbs(pic.rel));
      store.emit('changed', { op: 'delete', path: where.virtual });
      return { ok: true, text: 'Forgotten.' };
    });
  }
}

module.exports = {
  splitNote,
  dateFromName,
  noteText,
  hookFromDescription,
  indexLine,
  describe,
  slugify,
  IMAGE_NAME,
  FOLDER,
  PhotoError,
  PhotoMemory,
  TEXT,
};
