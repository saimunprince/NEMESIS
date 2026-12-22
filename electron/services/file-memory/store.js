// Jarvis ki yaadash — EK folder, Claude ki OFFICIAL memory ka tareeqa.
//
// ════════════════════════════════════════════════════════════════════════════
//  YE FILE KYA HAI
// ════════════════════════════════════════════════════════════════════════════
//
//   <appData>/Jarvis/Memory/<account>/
//       MEMORY.md          fehrist — har yaad ki EK line. AI KHUD likhta hai
//                          (Claude Code ki tarah); code sirf parhta hai, aur
//                          sirf tab banata hai jab ye file hai hi nahi (CLI ka
//                          "backfill", official.js).
//       <koi bhi naam>.md  ek yaad = ek file, upar frontmatter (name /
//                          description / metadata.type).
//       .old-memory-backup\  .migration.json   — chhupi, AI ki pohanch se bahar.
//
//  Kaun is folder ko kaise chhoota hai:
//    - New voice (Claude Agent SDK): SDK ki apni auto memory — Read / Write /
//      Edit / Grep seedhe isi folder par (autoMemoryDirectory). Ye file us
//      raaste mein nahi aati; sirf watcher (service.js) tabdeeli dekhta hai.
//    - Memory page, muntaqli aur tasveer wali yaadein (visual-memory/photos.js) —
//      hamari apni tahein; wo fehrist mein apni line khud jorte / hatate hain
//      (AI nahi likhta). Note par mohar CLI ki tarah (official.js).
//
//  Code ki apni teen hifazatein (official docs ki "security considerations"):
//    1. Raasta: sirf /memories ke andar; "..", junction/symlink, chhupi files
//       aur Windows ke mana naam rad.
//    2. Har likhai poori ya bilkul nahi (chhupi temp file + rename), ek qataar mein.
//    3. File ki hadd (bohat bari file rad, kat-ti nahi).
//
//  Electron is file mein nahi — folder bahar se aata hai (`node --test`).

'use strict';

const fs = require('fs');
const path = require('path');
const { pathKey } = require('../../platform/paths');
const { EventEmitter } = require('events');
const official = require('./official');

const { INDEX_FILE, VIRTUAL_ROOT, memoryTool: T } = official;

const LIMITS = Object.freeze({
  /** Ek file ki hadd (docs: "cap how large a file can grow"). IPC 64 KB tak hi laata hai. */
  fileChars: 60_000,
  /** Poore folder mein files — hifazati fuse. */
  files: 5_000,
  /** Raaste mein zyada se zyada itne hisse. */
  depth: 6,
  segmentChars: 120,
  nameChars: 120,
  descriptionChars: 400,
});

// Windows ke mana naam / huroof. Chhupi (".") cheezein bhi rad: muntaqli ka
// backup aur nishan wahin hain aur AI ko kabhi nahi chhoone.
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const BAD_CHARS = /[<>:"|?*\\]/;
// Tasveer wali yaadein (visual-memory/photos.js): tasveer SIRF app likhti hai. Memory
// page ki matn wali likhai in files ko nahi chhooti.
const IMAGE_FILE = /\.(jpe?g|png|webp|gif|bmp|heic)$/i;
/** Note ke `image:` mein sirf saada naam — usi folder ki tasveer. */
const NOTE_IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(jpe?g|png|webp)$/i;
const IMAGE_ONLY_APP = "Error: pictures in memory are saved by Jarvis itself (remember_photo). Write the story in the photo's .md note instead.";

class MemoryError extends Error {}

// ── Chhote madadgar ─────────────────────────────────────────────────────────

const oneLine = (value, max) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
};

const toLf = (text) => String(text ?? '').replace(/\r\n?/g, '\n');

const isControl = (code) => code < 32 || (code >= 127 && code <= 159);

/** YAML ki qeemat: "JSON quotes" ya 'single quotes' utaar kar. */
function unquote(value) {
  const s = String(value ?? '').trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try { return String(JSON.parse(s)); } catch { /* neeche saada tareeqa */ }
  }
  return s.replace(/^(["'])(.*)\1$/, '$2');
}

/**
 * Note ka frontmatter: upar ki `key: value` aur `metadata:` ke andar ki.
 * Na ho to bhi kaam chalta hai (Memory page ke liye pehli asal line).
 *
 * @param {string} raw
 */
function parseNote(raw) {
  const text = toLf(raw).replace(/^﻿/, '');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const fields = {};
  const metadata = {};
  let body = text;
  if (match) {
    body = text.slice(match[0].length);
    let inMeta = false;
    for (const line of match[1].split('\n')) {
      const top = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
      if (top) {
        inMeta = top[1] === 'metadata' && top[2].trim() === '';
        if (!inMeta) fields[top[1].toLowerCase()] = unquote(top[2]);
        continue;
      }
      const nested = inMeta ? /^\s+["']?([\w-]+)["']?\s*:\s*(.*)$/.exec(line) : null;
      if (nested) metadata[nested[1]] = unquote(nested[2]);
    }
  }
  let description = fields.description || '';
  if (!description) {
    description = body.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) || '';
  }
  return {
    name: oneLine(fields.name || '', LIMITS.nameChars),
    description: oneLine(description, LIMITS.descriptionChars),
    type: oneLine(metadata.type || fields.type || '', 40),
    modified: metadata.modified || '',
    body,
    hasHeader: Boolean(match && fields.description),
    fields,
    metadata,
  };
}

/** Bijli jaye ya antivirus file pakar le — file phir bhi poori ya purani, aadhi kabhi nahi. */
function writeAtomic(file, text) {
  // Temp file chhupi (".") — AI ki fehrist / listing mein kabhi nahi aati.
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
  fs.writeFileSync(tmp, text, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      const busy = err && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);
      if (!busy || attempt >= 4) {
        try { fs.unlinkSync(tmp); } catch { /* pehle hi gayi */ }
        throw err;
      }
      // Antivirus / indexer ne lamhe bhar ko pakri hai — thora ruk kar dobara.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30 * (attempt + 1));
    }
  }
}

// ── Asal class ──────────────────────────────────────────────────────────────

class FileMemory extends EventEmitter {
  /**
   * @param {{ dir: string, now?: () => number, log?: (level: string, msg: string) => void }} opts
   */
  constructor(opts) {
    super();
    if (!opts || !opts.dir) throw new Error('FileMemory: dir is required');
    this.dir = path.resolve(opts.dir);
    this.now = opts.now || (() => Date.now());
    this.log = opts.log || (() => {});
    /** rel → { mtimeMs, size, name, description, type, hasHeader } — har dafa poori file dobara na parhni pare. */
    this._cache = new Map();
    this._chain = Promise.resolve();
    this._realRoot = null;
  }

  /** Folder bana do (pehli dafa) aur purani adhoori temp files saaf karo. MEMORY.md NAHI banti. */
  ensure() {
    fs.mkdirSync(this.dir, { recursive: true });
    this._realRoot = fs.realpathSync(this.dir);
    try {
      const cutoff = this.now() - 60_000;
      for (const name of fs.readdirSync(this.dir)) {
        if (!/\.tmp-/.test(name)) continue;
        const file = path.join(this.dir, name);
        try { if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file); } catch { /* koi aur dekh raha hai */ }
      }
    } catch { /* safai zaroori nahi */ }
    return this;
  }

  get indexPath() {
    return path.join(this.dir, INDEX_FILE);
  }

  // ── Raaste ────────────────────────────────────────────────────────────────

  /**
   * Model ka raasta ("/memories/ammi.md") → folder ke andar ki asal jagah.
   * Official handler ki tarah: har raasta `/memories` se shuru, bahar jane wala rad.
   *
   * @param {unknown} input
   */
  resolve(input) {
    const raw = String(input ?? '').trim();
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { /* "%" wala naam — jaisa hai */ }
    const unified = decoded.replace(/\\/g, '/');
    if (!unified.startsWith(VIRTUAL_ROOT) || (unified.length > VIRTUAL_ROOT.length && unified[VIRTUAL_ROOT.length] !== '/')) {
      throw new MemoryError(T.mustStartWithRoot(raw));
    }
    const parts = unified.slice(VIRTUAL_ROOT.length).split('/').filter(Boolean);
    if (parts.length > LIMITS.depth) throw new MemoryError(`Path ${raw} is nested too deep (at most ${LIMITS.depth} levels inside ${VIRTUAL_ROOT}).`);
    for (const seg of parts) {
      if (seg === '.' || seg === '..') throw new MemoryError(T.escapes(raw));
      const bad = seg.startsWith('.') || BAD_CHARS.test(seg) || /[. ]$/.test(seg) || RESERVED_NAME.test(seg)
        || seg.length > LIMITS.segmentChars || [...seg].some((ch) => isControl(ch.codePointAt(0)));
      if (bad) throw new MemoryError(`Path ${raw} is not a usable memory file name. Use letters, numbers and dashes, like ${VIRTUAL_ROOT}/sister-ayesha.md.`);
    }
    const rel = parts.join('/');
    const abs = parts.length ? path.join(this.dir, ...parts) : this.dir;
    if (abs !== this.dir && !abs.startsWith(this.dir + path.sep)) throw new MemoryError(T.escapes(raw));
    this._assertRealInside(abs, raw);
    return {
      rel,
      abs,
      isRoot: parts.length === 0,
      isIndex: parts.length === 1 && parts[0].toLowerCase() === INDEX_FILE.toLowerCase(),
      virtual: rel ? `${VIRTUAL_ROOT}/${rel}` : VIRTUAL_ROOT,
    };
  }

  /** Folder ke andar koi junction/symlink bahar le jaye — wo bhi rad. */
  _assertRealInside(abs, raw) {
    if (!this._realRoot) this.ensure();
    let probe = abs;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) return;
      probe = parent;
    }
    const real = fs.realpathSync(probe);
    const root = this._realRoot;
    const same = pathKey(real) === pathKey(root);
    const under = pathKey(real).startsWith(pathKey(root) + path.sep);
    if (!same && !under) throw new MemoryError(T.escapes(raw));
  }

  // ── Notes ki fehrist (Memory page, backfill) ─────────────────────────────

  /** Sab notes (MEMORY.md ke siwa), naye pehle. Badli hui file hi dobara parhi jati hai. */
  scan() {
    if (!this._realRoot) this.ensure();
    const rels = [];
    this._walk(this.dir, '', 0, rels, (name) => /\.md$/i.test(name));
    const seen = new Set();
    const notes = [];
    for (const rel of rels) {
      if (!rel.includes('/') && rel.toLowerCase() === INDEX_FILE.toLowerCase()) continue;
      seen.add(rel);
      const abs = path.join(this.dir, ...rel.split('/'));
      let stat;
      try { stat = fs.statSync(abs); } catch { continue; }
      let meta = this._cache.get(rel);
      if (!meta || meta.mtimeMs !== stat.mtimeMs || meta.size !== stat.size) {
        let raw = '';
        try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
        const parsed = parseNote(raw);
        meta = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          name: parsed.name,
          description: parsed.description,
          type: parsed.type,
          hasHeader: parsed.hasHeader,
          image: NOTE_IMAGE_NAME.test(String(parsed.fields.image || '').trim()) ? String(parsed.fields.image).trim() : '',
        };
        this._cache.set(rel, meta);
      }
      notes.push({ rel, path: `${VIRTUAL_ROOT}/${rel}`, ...meta });
    }
    for (const rel of [...this._cache.keys()]) if (!seen.has(rel)) this._cache.delete(rel);
    notes.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
    return notes;
  }

  /** Chhupi cheezein, symlink aur node_modules chhor kar har file (`accept` ke mutabiq). */
  _walk(dirAbs, relPrefix, depth, out, accept = () => true) {
    let entries;
    try { entries = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || entry.name === 'node_modules') continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth + 1 < LIMITS.depth) this._walk(path.join(dirAbs, entry.name), rel, depth + 1, out, accept);
        continue;
      }
      if (entry.isFile() && accept(entry.name)) out.push(rel);
    }
  }

  // ── Fehrist (MEMORY.md) ───────────────────────────────────────────────────

  /** Disk wali MEMORY.md jaisi hai ('' = nahi hai). */
  readIndex() {
    try { return fs.readFileSync(this.indexPath, 'utf8'); } catch { return ''; }
  }

  /**
   * CLI ki tarah: MEMORY.md na ho magar notes hon to notes se fehrist bana do
   * (backfill — official.js). Pehle se ho to kuch nahi.
   * @returns {boolean} nayi bani?
   */
  ensureIndex() {
    if (fs.existsSync(this.indexPath)) return false;
    const notes = this.scan();
    if (notes.length === 0) return false;
    const { content } = official.backfillIndex(notes.map((n) => ({ rel: n.rel, description: n.description })));
    if (!content) return false;
    try {
      // "wx": beech mein kisi aur (SDK) ne bana di ho to us ki rehne do.
      fs.writeFileSync(this.indexPath, content, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if (err && err.code !== 'EEXIST') this.log('warn', `[FileMemory] MEMORY.md was not created: ${err.message}`);
      return false;
    }
    this.emit('changed', { op: 'index', path: `${VIRTUAL_ROOT}/${INDEX_FILE}` });
    return true;
  }

  /**
   * Hamari tahon (muntaqli, Memory page) ke liye: in notes ki line
   * fehrist ke aakhir mein jor do — jo pehle se kahin likhe hon wo chhor kar.
   * Line wohi shakl jo CLI ke backfill ki hai.
   * @param {Array<{ rel: string, description?: string }>} notes
   */
  addPointers(notes) {
    const current = this.readIndex();
    const lines = [];
    for (const note of notes || []) {
      if (this._indexMentions(current, note.rel) || lines.some((l) => l.includes(`](${note.rel})`))) continue;
      const line = official.backfillLine(note);
      if (line) lines.push(line);
    }
    if (lines.length === 0) return 0;
    const base = current && !current.endsWith('\n') ? `${current}\n` : current;
    writeAtomic(this.indexPath, `${base}${lines.join('\n')}\n`);
    return lines.length;
  }

  /** Fehrist se wo lines hata do jo is note ki taraf ishara karti hain. */
  removePointers(rel) {
    const current = this.readIndex();
    if (!current) return 0;
    const kept = [];
    let removed = 0;
    for (const line of current.split('\n')) {
      if (this._lineLinks(line, rel)) { removed += 1; continue; }
      kept.push(line);
    }
    if (removed > 0) writeAtomic(this.indexPath, kept.join('\n'));
    return removed;
  }

  /**
   * Taiyar lines fehrist ke aakhir mein (tasveer wali yaad apni line khud banati
   * hai — "(photo)" ke saath). Jis note ki line pehle se ho wo dobara nahi.
   * @param {string[]} lines
   */
  appendIndexLines(lines) {
    const current = this.readIndex();
    const fresh = [];
    for (const line of lines || []) {
      const text = String(line || '').replace(/[\r\n]+/g, ' ').trim();
      if (!text) continue;
      const links = [...text.matchAll(/\]\(\s*<?([^)>]+?)>?\s*\)/g)].map((m) => m[1]);
      if (links.some((rel) => this._indexMentions(current, rel))) continue;
      fresh.push(text);
    }
    if (fresh.length === 0) return 0;
    const base = current && !current.endsWith('\n') ? `${current}\n` : current;
    writeAtomic(this.indexPath, `${base}${fresh.join('\n')}\n`);
    return fresh.length;
  }

  /** Note ke `image:` wali tasveer (usi folder mein) — note mitane par saath mit-ti hai. */
  _noteImage(target) {
    if (!/\.md$/i.test(target.abs)) return null;
    let raw = '';
    try { raw = fs.readFileSync(target.abs, 'utf8'); } catch { return null; }
    const name = String(parseNote(raw).fields.image || '').trim();
    if (!NOTE_IMAGE_NAME.test(name)) return null;
    const rel = target.rel.includes('/') ? `${target.rel.slice(0, target.rel.lastIndexOf('/'))}/${name}` : name;
    try {
      const image = this.resolve(`${VIRTUAL_ROOT}/${rel}`);
      return fs.existsSync(image.abs) ? image : null;
    } catch {
      return null;
    }
  }

  _lineLinks(line, rel) {
    const target = String(rel || '');
    if (!target) return false;
    const links = [...line.matchAll(/\]\(\s*<?([^)>]+?)>?\s*\)/g)].map((m) => m[1].replace(/^\.?\//, '').replace(/^memories\//i, ''));
    const lower = target.toLowerCase();
    return links.some((link) => link.toLowerCase() === lower);
  }

  _indexMentions(indexText, rel) {
    return String(indexText || '').split('\n').some((line) => this._lineLinks(line, rel));
  }

  // ── Likhai ke madadgar ────────────────────────────────────────────────────

  _serial(fn) {
    const job = this._chain.then(fn, fn);
    this._chain = job.catch(() => {});
    return job;
  }

  _stat(abs) {
    try { return fs.statSync(abs); } catch { return null; }
  }

  /** Likhne layak file ka raasta (folder ya root nahi). */
  _fileTarget(pathArg) {
    const target = this.resolve(pathArg);
    if (target.isRoot) throw new MemoryError(T.fileMissing(target.virtual));
    return target;
  }

  /** Matn wali likhai ka nishana: tasveer ki file nahi. */
  _textTarget(pathArg) {
    const target = this._fileTarget(pathArg);
    if (IMAGE_FILE.test(target.abs)) throw new MemoryError(IMAGE_ONLY_APP);
    return target;
  }

  _checkSize(text, virtual) {
    if (text.length > LIMITS.fileChars) {
      throw new MemoryError(`Error: ${virtual} would be ${text.length} characters; the limit is ${LIMITS.fileChars}. Keep each memory to one fact and move detail into separate files.`);
    }
  }

  /** CLI jo likhai par karta hai: note par mohar (MEMORY.md par nahi). */
  _prepare(target, text, ctx) {
    return target.isIndex ? text : official.stampNote(text, { sessionId: ctx && ctx.sessionId, now: this.now() });
  }

  // ── Hamari tahein: muntaqli, Memory page ─────────────────────────────────

  /**
   * Ek saath kai notes (sirf muntaqli). Har note wohi hifazati jaanch se
   * guzarta hai; `mtimeMs` diya ho to file ka waqt wohi rakha jata hai. Aakhir
   * mein fehrist: na ho to CLI wala backfill, ho to naye notes ki lines.
   *
   * @param {Array<{ rel: string, text: string, mtimeMs?: number }>} notes
   * @returns {Promise<{ written: number, failed: Array<{ rel: string, error: string }> }>}
   */
  bulkWrite(notes) {
    return this._serial(() => {
      let written = 0;
      const failed = [];
      const done = [];
      for (const note of notes) {
        try {
          const target = this._fileTarget(`${VIRTUAL_ROOT}/${note.rel}`);
          if (target.isIndex) throw new MemoryError('MEMORY.md is the index');
          const text = toLf(note.text);
          this._checkSize(text, target.virtual);
          fs.mkdirSync(path.dirname(target.abs), { recursive: true });
          writeAtomic(target.abs, text);
          if (Number.isFinite(note.mtimeMs) && note.mtimeMs > 0) {
            const at = new Date(note.mtimeMs);
            try { fs.utimesSync(target.abs, at, at); } catch { /* waqt na badla to bhi note salamat */ }
          }
          written += 1;
          done.push({ rel: target.rel, description: parseNote(text).description });
        } catch (err) {
          failed.push({ rel: note.rel, error: err.message });
        }
      }
      if (written > 0) {
        try {
          if (!this.ensureIndex()) this.addPointers(done);
        } catch (err) {
          this.log('warn', `[FileMemory] the index was not built after the migration: ${err.message}`);
        }
        this.emit('changed', { op: 'import', count: written });
      }
      return { written, failed };
    });
  }

  list() {
    return this.scan().map((n) => ({
      path: n.path,
      name: n.name || n.rel.replace(/\.md$/i, ''),
      description: n.description,
      type: n.type,
      updatedAt: n.mtimeMs,
      size: n.size,
      ...(n.image ? { image: n.image } : {}),
    }));
  }

  /** Memory page: note ka poora matn (MEMORY.md bhi). */
  read(pathArg) {
    try {
      const target = this._fileTarget(pathArg);
      const stat = this._stat(target.abs);
      if (!stat || !stat.isFile()) return { ok: false, text: T.notFound(target.virtual) };
      return { ok: true, text: fs.readFileSync(target.abs, 'utf8') };
    } catch (err) {
      return { ok: false, text: err.message };
    }
  }

  /**
   * Memory page se user ne note badla (poora likh kar). CLI ki tarah mohar;
   * naya note ho to fehrist mein us ki line.
   */
  writeNote(pathArg, text, ctx = {}) {
    return this._serial(() => {
      try {
        const target = this._textTarget(pathArg);
        const body = toLf(text);
        this._checkSize(body, target.virtual);
        const existed = fs.existsSync(target.abs);
        fs.mkdirSync(path.dirname(target.abs), { recursive: true });
        writeAtomic(target.abs, this._prepare(target, body, ctx));
        if (!existed && !target.isIndex) this.addPointers([{ rel: target.rel, description: parseNote(body).description }]);
        // Plan F4 (log-only): notes reach the brain's prompt; note override or exfiltration text.
        require('../injection-scan').scanAndLog('memory_write', body, { path: target.virtual });
        this.emit('changed', { op: existed ? 'update' : 'create', path: target.virtual });
        return { ok: true, text: `Saved ${target.virtual}.`, changed: target.virtual };
      } catch (err) {
        return { ok: false, text: err.message };
      }
    });
  }

  /** Memory page se user ne note mitaya — fehrist se us ki line bhi. */
  deleteNote(pathArg) {
    return this._serial(() => {
      try {
        const target = this._fileTarget(pathArg);
        if (target.isIndex) return { ok: false, text: 'The index cannot be deleted from here.' };
        const stat = this._stat(target.abs);
        if (!stat || !stat.isFile()) return { ok: false, text: T.pathMissing(target.virtual) };
        const image = this._noteImage(target);
        fs.unlinkSync(target.abs);
        if (image) { try { fs.unlinkSync(image.abs); } catch { /* pehle hi gayi */ } }
        this.removePointers(target.rel);
        this.emit('changed', { op: 'delete', path: target.virtual });
        return { ok: true, text: T.deleted(target.virtual), changed: target.virtual };
      } catch (err) {
        return { ok: false, text: err.message };
      }
    });
  }

  stats() {
    const notes = this.scan();
    return { notes: notes.length, bytes: notes.reduce((sum, n) => sum + n.size, 0) };
  }
}

module.exports = {
  FileMemory,
  MemoryError,
  parseNote,
  writeAtomic,
  LIMITS,
  INDEX_FILE,
  VIRTUAL_ROOT,
  IMAGE_FILE,
};
