'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// Owner face recognition, local to this PC. Each taught photo gives 128 numbers; they are stored
// in the Faces folder, away from the notes the AI can read, and sealed by the vault before they
// touch the disk. If the system offers no protected storage the face is simply not kept: there
// is no unencrypted fallback. Nothing here logs or returns the numbers; callers see names, counts
// and match scores only.

const path = require('path');
const fs = require('fs');
const vaults = require('./face-vault');
const notes = require('../file-memory/store');

const SELF = 'self';
const MATCH_THRESHOLD = 0.5;
const UNKNOWN_BELOW = 0.3;

const LIMIT = { vectors: 12, people: 24, frames: 4, facesPerFrame: 4, size: 128 };
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const ALBUM_NOTE = /^photo-memory\/[a-z0-9][a-z0-9-]{0,120}\.md$/;
const ABOUT = 'Jarvis face recognition on this PC: numbers from your face photo. Never uploaded. "Forget my face" in Memory → Photos deletes it.';

const facesRootFor = (appDataDir) => path.join(appDataDir, 'Jarvis', 'Faces');

// ---- small helpers ------------------------------------------------------------------------

function cleanId(raw) {
  return String(raw ?? '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 40);
}

function cleanName(raw) {
  const spaced = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ');
  return spaced.split(/\s+/).filter(Boolean).join(' ').slice(0, 60);
}

const sixPlaces = (x) => Math.round(x * 1e6) / 1e6;
const errorCode = (fault) => (fault && fault.code) || 'error';
const asNumber = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

// Unit-length copy of a valid 128-number vector, else null.
function normalise(vec) {
  if (!Array.isArray(vec) || vec.length !== LIMIT.size) return null;
  if (!vec.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  const length = Math.hypot(...vec);
  return length > 1e-6 ? vec.map((x) => x / length) : null;
}

function cosine(a, b) {
  let total = 0;
  for (let i = 0; i < LIMIT.size; i += 1) total += a[i] * b[i];
  return total;
}

function prepareTemplates(raw) {
  const badInput = { ok: false, reason: 'bad_input' };
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > LIMIT.vectors) return badInput;
  const units = raw.map(normalise);
  if (units.includes(null)) return badInput;
  const [first, ...rest] = units;
  if (rest.some((u) => cosine(first, u) < UNKNOWN_BELOW)) return { ok: false, reason: 'incoherent' };
  return { ok: true, templates: units.map((u) => u.map(sixPlaces)) };
}

// A stored person made safe, or null when it should be dropped.
function tidyPerson(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.source === 'face-lock') return null; // an old copy written by Face Lock
  const id = cleanId(entry.id);
  const vectors = [];
  for (const v of Array.isArray(entry.templates) ? entry.templates : []) {
    const u = normalise(v);
    if (u && vectors.length < LIMIT.vectors) vectors.push(u.map(sixPlaces));
  }
  if (!id || vectors.length === 0) return null;
  const fallbackRelation = id === SELF ? 'self' : 'other';
  return {
    updatedAt: asNumber(entry.updatedAt),
    createdAt: asNumber(entry.createdAt),
    memory: typeof entry.memory === 'string' && ALBUM_NOTE.test(entry.memory) ? entry.memory : '',
    photo: entry.photo === true,
    templates: vectors,
    relation: cleanName(entry.relation) || fallbackRelation,
    name: cleanName(entry.name),
    id,
  };
}

// Best match for one face: { person, score }; first person wins a tie.
function bestMatch(people, unit) {
  let winner = null;
  let high = -Infinity;
  for (const person of people) {
    const score = person.templates.reduce((m, t) => Math.max(m, cosine(unit, t)), -Infinity);
    if (score > high) {
      high = score;
      winner = person;
    }
  }
  return { person: winner, score: high };
}

// ---- the store ----------------------------------------------------------------------------

/**
 * What tells one state of the file from the next: its time AND its size. The time alone is not
 * enough: two writes inside one tick of the file system clock have the same time, and the store
 * would go on answering from what it read before the second one.
 */
function fileVersion(file) {
  const st = fs.statSync(file);
  return `${st.mtimeMs}:${st.size}`;
}

class FaceStore {
  constructor(options = {}) {
    const { vault = vaults.createFaceVault(), log, now = Date.now, ownerProvider, rootDir } = options;
    this.rootDir = rootDir;
    this.vault = vault;
    this._now = now;
    this._log = log instanceof Function ? log : function quiet() {};
    this._ownerOf = ownerProvider instanceof Function ? ownerProvider : () => '';
    this._cache = null; // what was last read or written: { file, mtimeMs, people }
    this._pending = null; // a first read in flight: { file, mtimeMs, promise }
  }

  _accountId() {
    let raw;
    try {
      raw = String(this._ownerOf() ?? '');
    } catch {
      return '';
    }
    return ACCOUNT_ID.test(raw) ? raw : '';
  }

  filePath() {
    const who = this._accountId();
    if (!who) return '';
    return path.join(this.rootDir, `${who}.json`);
  }

  photoPath(id = SELF) {
    const who = this._accountId();
    const tag = cleanId(id);
    if (!who || !tag) return '';
    return path.join(this.rootDir, `${who}-${tag}.jpg`);
  }

  canSave() {
    try {
      return this.vault.check();
    } catch {
      return { ok: false, code: 'secure_storage_unavailable' };
    }
  }

  // ---- disk --------------------------------------------------------------------------------

  async _read() {
    const file = this.filePath();
    if (!file) return [];
    let version;
    try {
      version = fileVersion(file);
    } catch {
      this._cache = null;
      return [];
    }
    const same = (held) => held && held.file === file && held.mtimeMs === version;
    if (same(this._cache)) return this._cache.people;
    if (same(this._pending)) return this._pending.promise;
    const promise = this._decode(file, version).finally(() => {
      if (this._pending && this._pending.promise === promise) this._pending = null;
    });
    this._pending = { promise, mtimeMs: version, file };
    return promise;
  }

  async _decode(file, version) {
    let people;
    let plain = false;
    try {
      const outer = JSON.parse(fs.readFileSync(file, 'utf8'));
      plain = !this.vault.isSealed(outer);
      const doc = plain ? outer : JSON.parse(await this.vault.open(outer));
      const rows = doc && Array.isArray(doc.people) ? doc.people : [];
      people = rows.map(tidyPerson).filter(Boolean).slice(0, LIMIT.people);
    } catch {
      // Broken, or sealed by another user or PC. Say nothing: the file holds face numbers.
      people = [];
      plain = false;
      // Remembered, so the next save keeps this file aside before it replaces it (_write).
      this._unreadable = file;
    }
    this._cache = { people, mtimeMs: version, file };
    if (plain && people.length > 0 && this.canSave().ok) await this._sealInPlace(people);
    return people;
  }

  async _sealInPlace(people) {
    try {
      await this._write(people);
      this._log('info', '[Faces] the face file was encrypted');
    } catch (fault) {
      this._log('warn', `[Faces] the face file could not be encrypted: ${errorCode(fault)}`);
    }
  }

  async _write(people) {
    const file = this.filePath();
    if (!file) return;
    // The file there could not be opened, so `people` was built from nothing: it is moved beside
    // itself first (services/set-aside.js), never deleted or written over.
    if (this._unreadable === file) {
      this._unreadable = null;
      require('../set-aside').setAsideDamaged(file, { log: { warn: () => this._log('warn', '[Faces] the face file could not be opened; it was kept aside before a new one was saved') }, label: 'Faces' });
    }
    if (people.length === 0) {
      // Nobody left: no file at all (a missing one is fine).
      this._cache = null;
      return fs.rmSync(file, { force: true });
    }
    // Seal first: a refusal stops here, before anything is written.
    const envelope = await this.vault.seal(JSON.stringify({ version: 1, about: ABOUT, people }));
    fs.mkdirSync(this.rootDir, { recursive: true });
    notes.writeAtomic(file, `${envelope}\n`);
    this._cache = { people, mtimeMs: fileVersion(file), file };
  }

  _writeFailed(fault) {
    const code = errorCode(fault);
    this._log('error', `[Faces] save failed: ${code}`);
    const locked = String(code).startsWith('secure_storage_');
    return { ok: false, reason: locked ? 'not_protected' : 'save_failed' };
  }

  // ---- status ------------------------------------------------------------------------------

  _summary(people) {
    if (!this._accountId()) return { ok: false, reason: 'signed_out', people: [], self: null };
    const rows = people.map((p) => ({
      updatedAt: p.updatedAt,
      createdAt: p.createdAt,
      photo: p.photo && fs.existsSync(this.photoPath(p.id)),
      templates: p.templates.length,
      relation: p.relation,
      name: p.name,
      id: p.id,
    }));
    const self = rows.find((r) => r.id === SELF) || null;
    return { ok: true, people: rows, self };
  }

  async status() {
    const people = await this._read();
    return this._summary(people);
  }

  // Synchronous, never decrypts: shows only what is already open for the current file.
  peekStatus() {
    const file = this.filePath();
    const held = file && this._cache && this._cache.file === file ? this._cache.people : [];
    return this._summary(held);
  }

  async hasFaces() {
    const people = await this._read();
    return people.length > 0;
  }

  // ---- changes -----------------------------------------------------------------------------

  async enroll(input = {}) {
    const { relation = SELF, id = SELF, photo = null, name, templates } = input || {};
    if (!this._accountId()) return { ok: false, reason: 'signed_out' };
    const checked = prepareTemplates(templates);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    if (!this.canSave().ok) return { ok: false, reason: 'not_protected' };

    const key = cleanId(id) || SELF;
    const all = await this._read();
    const rest = all.filter((p) => p.id !== key);
    if (rest.length >= LIMIT.people) return { ok: false, reason: 'full' };
    const before = all.find((p) => p.id === key) || null;
    const hasPhoto = Buffer.isBuffer(photo) && photo.length > 0;
    try {
      if (hasPhoto) {
        fs.mkdirSync(this.rootDir, { recursive: true });
        notes.writeAtomic(this.photoPath(key), photo);
      }
      const stamp = this._now();
      const kept = before || { name: '', photo: false, memory: '' };
      const person = { id: key, createdAt: stamp, updatedAt: stamp, templates: checked.templates };
      person.name = cleanName(name) || kept.name || '';
      person.relation = cleanName(relation) || 'self';
      person.photo = hasPhoto || kept.photo === true;
      person.memory = kept.memory || '';
      await this._write([person].concat(rest));
    } catch (fault) {
      return this._writeFailed(fault);
    }
    return { ok: true, status: await this.status() };
  }

  async memoryOf(id = SELF) {
    const all = await this._read();
    for (const p of all) if (p.id === id) return p.memory || '';
    return '';
  }

  async setMemory(id, rel) {
    const all = await this._read();
    if (!all.some((p) => p.id === id)) return false;
    const memory = typeof rel === 'string' && ALBUM_NOTE.test(rel) ? rel : '';
    const next = all.map((p) => (p.id !== id ? p : Object.assign({}, p, { memory })));
    try {
      await this._write(next);
    } catch {
      return false;
    }
    return true;
  }

  async rename(id, name) {
    const all = await this._read();
    if (!all.some((p) => p.id === id)) return { ok: false, reason: 'not_found' };
    const updatedAt = this._now();
    const label = cleanName(name);
    const next = all.map((p) => (p.id !== id ? p : Object.assign({}, p, { name: label, updatedAt })));
    try {
      await this._write(next);
    } catch (fault) {
      return this._writeFailed(fault);
    }
    return { ok: true, status: await this.status() };
  }

  async forget(id) {
    try {
      const all = await this._read();
      const everyone = id === undefined || id === null;
      const leaving = everyone ? all : all.filter((p) => p.id === id);
      await this._write(everyone ? [] : all.filter((p) => p.id !== id));
      const files = new Set(leaving.map((p) => this.photoPath(p.id)));
      files.add(this.photoPath(everyone ? SELF : id));
      files.forEach((file) => {
        if (file) fs.rmSync(file, { force: true });
      });
      return { ok: true, status: await this.status() };
    } catch (fault) {
      this._log('error', `[Faces] forget failed: ${errorCode(fault)}`);
      return { ok: false, reason: 'save_failed' };
    }
  }

  // ---- recognition -------------------------------------------------------------------------

  async identify(frames) {
    const people = await this._read();
    if (people.length === 0 || !Array.isArray(frames)) {
      return { ok: true, enrolled: people.length > 0, known: [], unknown: 0, unclear: 0, faces: 0 };
    }

    const seen = new Map(); // person id → highest score over all frames
    const perFrame = frames.slice(0, LIMIT.frames).map((frame) => {
      const counts = { faces: 0, unknown: 0, unclear: 0 };
      const list = Array.isArray(frame) ? frame.slice(0, LIMIT.facesPerFrame) : [];
      for (const face of list) {
        const unit = face ? normalise(face.embedding) : null;
        if (!unit) continue;
        counts.faces += 1;
        const { person, score } = bestMatch(people, unit);
        if (score >= MATCH_THRESHOLD) {
          const kept = seen.has(person.id) ? seen.get(person.id) : -Infinity;
          seen.set(person.id, Math.max(kept, score));
        } else if (face.clear === true && score < UNKNOWN_BELOW) {
          counts.unknown += 1;
        } else {
          counts.unclear += 1;
        }
      }
      return counts;
    });

    // A known person looking away in one frame must not count as a stranger there.
    const totals = { faces: 0, unknown: 0, unclear: 0 };
    for (const c of perFrame) {
      const spare = Math.max(0, c.faces - seen.size);
      const strangers = Math.min(c.unknown, spare);
      const fuzzy = Math.min(c.unclear, Math.max(0, spare - strangers));
      totals.faces = Math.max(totals.faces, c.faces);
      totals.unknown = Math.max(totals.unknown, strangers);
      totals.unclear = Math.max(totals.unclear, fuzzy);
    }

    const isSelf = (r) => (r.relation === 'self' ? 1 : 0);
    const known = people
      .filter((p) => seen.has(p.id))
      .map(({ relation, name, id }) => ({ relation, name, id, score: Number(seen.get(id).toFixed(3)) }))
      .sort((a, b) => isSelf(b) - isSelf(a) || b.score - a.score);
    return { ok: true, enrolled: true, known, unknown: totals.unknown, unclear: totals.unclear, faces: totals.faces };
  }
}

module.exports = {
  UNKNOWN_BELOW,
  MATCH_THRESHOLD,
  SELF,
  prepareTemplates,
  facesRootFor,
  FaceStore,
};
