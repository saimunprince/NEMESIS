'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// One main-process entry point for two features: the photo album and face recognition of the
// owner. Album pictures are written through the notes service, so they follow the same account,
// path rules and atomic writes as every note. Face numbers live apart, in the Faces folder.
// Accepted picture sources: raw bytes or base64 from the renderer, a file on this PC, the clipboard.

const path = require('path');
const fs = require('fs');
const codec = require('./photo-codec');
const album = require('./photos');
const faceFile = require('./faces');

const PICTURE_TYPES = /\.(?:bmp|gif|webp|png|jpe?g)$/i;
const SAY = {
  noMemory: 'Memory is not available.',
  signIn: 'Memory is not available until they sign in to Jarvis.',
  tooLarge: 'That picture is too large to keep (over 40 MB).',
  noData: 'There was no picture to save.',
  emptyClipboard: 'There is no picture on the clipboard. Copy a picture first.',
  badPath: 'That picture path is not usable.',
  wrongType: 'That file is not a picture Jarvis can keep (JPG or PNG).',
  forbidden: 'That file cannot be used.',
  notFound: 'That picture was not found on this PC.',
  notFile: 'That is not a picture file.',
  cannotOpen: 'That picture could not be opened.',
  noFacePhoto: 'No face photo.',
  badFacePhoto: 'The face photo could not be read.',
};

// Buffer stays as it is; a base64 string (optionally a data: URL) becomes its bytes; else null.
function bytesFrom(data) {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data !== 'string') return null;
  const comma = data.startsWith('data:') ? data.indexOf(',') : -1;
  const payload = comma >= 0 ? data.slice(comma + 1) : data;
  if (/[^A-Za-z0-9+/=\s]/.test(payload.slice(0, 200))) return null;
  const decoded = Buffer.from(payload, 'base64');
  return decoded.length > 0 ? decoded : null;
}

// A refusal carries a sentence for the user; anything else is a real fault.
class Refusal extends Error {}
const refuse = (sentence) => { throw new Refusal(sentence); };

function insideFolder(file, folder) {
  const a = path.resolve(file).toLowerCase();
  const b = path.resolve(folder).toLowerCase();
  if (a === b) return true;
  return a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}

const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');

class VisualMemoryService {
  constructor(options = {}) {
    const { log, now = Date.now, clipboard = null, nativeImage, ownerProvider, facesRoot, fileMemory } = options;
    // main.js swaps this for a getter (People switch), so it is read again on every call.
    this.fileMemory = fileMemory;
    this._log = log instanceof Function ? log : function quiet() {};
    this._facesRoot = facesRoot;
    this._clipboard = clipboard;
    this._nativeImage = nativeImage;
    this.faces = new faceFile.FaceStore({ log: this._log, now, ownerProvider, rootDir: facesRoot });
    const shrink = (buf, side) => codec.thumbnailDataUrl(buf, side ? { side, nativeImage } : { nativeImage });
    this.photos = new album.PhotoMemory({
      log: this._log,
      now,
      codec: { thumbnail: shrink, encode: (buf) => codec.encodeMemoryPhoto(buf, { nativeImage }) },
    });
  }

  _notes() {
    const service = this.fileMemory;
    return service && service.enabled !== false ? service : null;
  }

  // The current account's notes store, or null; never waits.
  _liveNotes() {
    const service = this._notes();
    if (!service) return null;
    try {
      return service.current() || null;
    } catch {
      return null;
    }
  }

  // Same, but first lets an import of older memories finish (or time out).
  async _settledNotes() {
    const service = this._notes();
    if (!service) return null;
    await Promise.resolve().then(() => service.whenReady()).catch(() => {});
    return this._liveNotes();
  }

  // Runs one album call against the current store, or answers that memory is not there.
  _onNotes(call) {
    const live = this._liveNotes();
    return live ? call(live) : { ok: false, text: SAY.noMemory };
  }

  status() {
    const live = this._liveNotes();
    let count = 0;
    try {
      if (live) count = this.photos.count(live);
    } catch { count = 0; }
    let face = { known: false };
    try {
      const me = this.faces.peekStatus().self;
      if (me) face = { known: true, name: me.name, photo: me.photo, since: me.createdAt };
    } catch { /* unknown face */ }
    let reason;
    if (!live) {
      const service = this.fileMemory;
      reason = service && service.enabled === false ? 'disabled' : 'signed_out';
    }
    return { ok: live !== null, reason, photos: count, face };
  }

  // ---- picture sources ---------------------------------------------------------------------

  async _fromClipboard() {
    let img = null;
    if (this._clipboard) {
      try { img = await this._clipboard.readImage(); } catch { img = null; }
    }
    if (!img || img.isEmpty()) refuse(SAY.emptyClipboard);
    return img.toPNG();
  }

  _fromFile(file) {
    if (file.includes('\0') || !path.isAbsolute(file)) refuse(SAY.badPath);
    if (!PICTURE_TYPES.test(file)) refuse(SAY.wrongType);
    if (this._facesRoot && insideFolder(file, this._facesRoot)) refuse(SAY.forbidden);
    let info = null;
    try { info = fs.statSync(file); } catch { refuse(SAY.notFound); }
    if (!info.isFile()) refuse(SAY.notFile);
    if (info.size > codec.MAX_INPUT_BYTES) refuse(SAY.tooLarge);
    try {
      return fs.readFileSync(file);
    } catch {
      return refuse(SAY.cannotOpen);
    }
  }

  _fromData(data) {
    const raw = bytesFrom(data);
    if (!raw) refuse(SAY.noData);
    if (raw.length > codec.MAX_INPUT_BYTES) refuse(SAY.tooLarge);
    return raw;
  }

  _source(image) {
    const from = image !== null && typeof image === 'object' ? image : {};
    if (from.clipboard === true) return this._fromClipboard();
    const file = trimmed(from.path);
    return file ? this._fromFile(file) : this._fromData(from.data);
  }

  // ---- album -------------------------------------------------------------------------------

  async savePhoto(input = {}) {
    const { source, feeling, people, story, title, image } = input || {};
    const target = await this._settledNotes();
    if (!target) return { ok: false, text: SAY.signIn };
    let picture;
    try {
      picture = await this._source(image);
    } catch (fault) {
      if (!(fault instanceof Refusal)) throw fault;
      return { ok: false, text: fault.message };
    }
    const fields = { source, feeling, people, story, title };
    return this.photos.save(target, Object.assign({ image: picture }, fields));
  }

  listPhotos() {
    const where = this._liveNotes();
    try {
      if (where) return { ok: true, photos: this.photos.list(where) };
    } catch (fault) {
      this._log('warn', `[PhotoMemory] list failed: ${fault && fault.message}`);
      return { ok: false, reason: 'error', photos: [] };
    }
    return { ok: false, reason: 'signed_out', photos: [] };
  }

  thumbnail(rel, side) {
    return this._onNotes((live) => this.photos.thumbnail(live, rel, side));
  }

  openPhoto(rel) {
    return this._onNotes((live) => this.photos.open(live, rel));
  }

  async updatePhoto(rel, patch = {}) {
    return this._onNotes((live) => this.photos.update(live, rel, patch || {}));
  }

  async forgetPhoto(rel) {
    return this._onNotes((live) => this.photos.forget(live, rel));
  }

  // ---- face --------------------------------------------------------------------------------

  async faceStatus() {
    const { ok, reason, self } = await this.faces.status();
    return { ok, reason, self };
  }

  async enrollFace(input = {}) {
    const { memory = null, photo, name, templates } = input || {};
    const original = bytesFrom(photo);
    let stored = null;
    if (original) {
      const resized = codec.encodeMemoryPhoto(original, { maxSide: 1024, nativeImage: this._nativeImage });
      if (!resized.ok) return { ok: false, reason: 'bad_photo' };
      stored = resized.jpeg;
    }
    const earlier = await this.faces.memoryOf('self');
    const result = await this.faces.enroll({ photo: stored, name, templates });
    if (!original || !result.ok) return result;

    let entry = '';
    try {
      entry = await this._albumCopy({ bytes: original, earlier, result, name, memory });
    } catch (fault) {
      const code = (fault && fault.code) || 'error';
      this._log('warn', `[Faces] the photo was not added to the album: ${code}`);
    }
    if (entry) await this.faces.setMemory('self', entry);
    return { ...result, album: entry !== '', status: await this.faces.status() };
  }

  // Keeps the enrolment photo in the album too: one per day, older days stay.
  async _albumCopy({ bytes, earlier, result, name, memory }) {
    const target = await this._settledNotes();
    if (!target) return '';
    const clock = new Date(this.photos.now());
    const startOfDay = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate()).getTime();
    if (earlier && album.dateFromName(earlier) === startOfDay) await this.photos.forget(target, earlier);

    const given = memory && typeof memory === 'object' ? memory : {};
    const caption = trimmed(given.title);
    const tale = trimmed(given.story);
    const mood = trimmed(given.feeling);
    const known = result.status && result.status.self;
    const who = (known && known.name) || trimmed(name) || '';
    const fallbackStory = who
      ? `${who}'s own face, taken with the webcam so Jarvis knows how ${who} looks.`
      : 'Their own face, taken with the webcam so Jarvis knows how they look.';
    let fallbackTitle = 'My face';
    if (who) fallbackTitle = `${who}'s face`;

    const saved = await this.photos.save(target, {
      source: 'camera',
      feeling: mood || undefined,
      people: caption && who ? [who] : [],
      story: tale || fallbackStory,
      title: caption || fallbackTitle,
      image: bytes,
    });
    if (!saved || !saved.ok) return '';
    return saved.path.replace(/^\/memories\//, '');
  }

  facePhoto(side) {
    const file = this.faces.photoPath('self');
    if (!file || !fs.existsSync(file)) return { ok: false, text: SAY.noFacePhoto };
    try {
      const small = codec.thumbnailDataUrl(fs.readFileSync(file), { side, nativeImage: this._nativeImage });
      if (small.ok) return { ok: true, dataUrl: small.dataUrl };
    } catch { /* answered below */ }
    return { ok: false, text: SAY.badFacePhoto };
  }

  identify(frames) {
    return this.faces.identify(frames);
  }

  renameFace(name) {
    return this.faces.rename('self', name);
  }

  forgetFace() {
    return this.faces.forget();
  }
}

module.exports = { bytesFrom, VisualMemoryService };
