'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// The photo album and the one face the assistant knows. Face numbers travel one way only, from the
// page in; a reply never echoes them, and an error reply names a short code instead of a message
// (a message might hold the numbers or a file path). Teaching, renaming and forgetting the face are
// for the main window alone.

const electron = require('electron');
const V = require('./validate');

const MAX_IMAGE_CHARS = 56 * 1024 * 1024;
const PRINT_SIZE = 128;

// The three things a page can be told about a bad request (fixed wording, see the spec).
const SAY = Object.freeze({
  path: 'That picture path is not usable. Use a picture file on this PC (not a network path).',
  big: 'That picture is too large to keep (over 40 MB).',
  other: 'That request was not valid.',
});

function side(v) {
  const n = Number(v);
  if (!(n > 0)) return undefined;
  return n > 800 ? 800 : n;
}

function imageArg(raw) {
  if (!raw || typeof raw !== 'object') return {};
  if (raw.clipboard === true) return { clipboard: true };
  const { path: file, data } = raw;
  if (typeof file === 'string' && file.length) return { path: V.localPathArg(file, { max: 1024, field: 'image.path' }) };
  if (typeof data !== 'string') return {};
  if (data.length > MAX_IMAGE_CHARS) throw new V.ValidationError('too_large', 'image.data');
  return { data };
}

const printOk = (v) => Array.isArray(v) && v.length === PRINT_SIZE;
const numbers = (v) => v.map(Number);

function cleanTemplates(raw) {
  return Array.isArray(raw) ? raw.slice(0, 12).filter(printOk).map(numbers) : [];
}

function cleanFrames(raw) {
  if (!Array.isArray(raw)) return [];
  const oneFrame = (frame) => (Array.isArray(frame) ? frame.slice(0, 4) : [])
    .filter((f) => f && typeof f === 'object' && printOk(f.embedding))
    .map((f) => ({ embedding: numbers(f.embedding), clear: f.clear === true }));
  return raw.slice(0, 4).map(oneFrame);
}

const cut = (v, n) => V.clip(v, n);

function whoIsIn(value) {
  return Array.isArray(value) ? value.slice(0, 20).map((name) => cut(name, 80)) : cut(value, 800);
}

function firstMemory(value) {
  if (value === null || typeof value !== 'object') return null;
  const { title, story, feeling } = value;
  return { title: cut(title, 120), story: cut(story, 1200), feeling: cut(feeling, 80) };
}

function badInputText(err) {
  if (err.field === 'image.path') return SAY.path;
  return err.code === 'too_large' ? SAY.big : SAY.other;
}

function errorCode(err) {
  const code = err == null ? undefined : err.code;
  return code === undefined || code === null ? 'error' : String(code).slice(0, 60) || 'error';
}

function registerVisualMemoryHandlers({ getVisualMemoryService, getMainWindow } = {}) {
  const album = () => (typeof getVisualMemoryService === 'function' ? getVisualMemoryService() : null);

  function isMainWindow(event) {
    const main = typeof getMainWindow === 'function' ? getMainWindow() : null;
    return Boolean(main) && !main.isDestroyed() && Boolean(event) && event.sender === main.webContents;
  }

  function route(run, onlyMain) {
    return async (event, raw) => {
      const svc = album();
      if (!svc) return { ok: false, reason: 'not_initialised' };
      if (onlyMain && !isMainWindow(event)) return { ok: false, reason: 'forbidden' };
      try {
        // A refusal goes out with its code, so the page can say it in the user's language (visual-memory/codes.js).
        return require('../../services/visual-memory/codes').withCode(await run(svc, V.objectArg(raw, { depth: 4 })));
      } catch (err) {
        return err instanceof V.ValidationError
          ? { ok: false, reason: 'bad_input', text: badInputText(err) }
          : { ok: false, reason: 'error', text: errorCode(err) };
      }
    };
  }

  const open = (run) => route(run, false);
  const mainOnly = (run) => route(run, true);
  const handle = (channel, fn) => electron.ipcMain.handle(channel, fn);

  handle('visual-memory:photos', open((svc) => svc.listPhotos()));
  handle('visual-memory:thumb', open((svc, q) => svc.thumbnail(cut(q.path, 512), side(q.side))));
  handle('visual-memory:open', open((svc, q) => svc.openPhoto(cut(q.path, 512))));
  handle('visual-memory:save', open((svc, q) => {
    const photo = { image: imageArg(q.image) };
    photo.title = cut(q.title, 200);
    photo.story = cut(q.story, 8000);
    photo.people = whoIsIn(q.people);
    photo.feeling = cut(q.feeling, 200);
    photo.source = cut(q.source, 20);
    return svc.savePhoto(photo);
  }));
  handle('visual-memory:forget', open((svc, q) => svc.forgetPhoto(cut(q.path, 512))));
  handle('visual-memory:face-status', open((svc) => svc.faceStatus()));
  handle('visual-memory:face-identify', open((svc, q) => svc.identify(cleanFrames(q.frames))));
  handle('visual-memory:face-photo', open((svc, q) => svc.facePhoto(side(q.side))));
  handle('visual-memory:face-enroll', mainOnly((svc, q) => {
    const fitsPhoto = typeof q.photo === 'string' && q.photo.length <= MAX_IMAGE_CHARS;
    return svc.enrollFace({
      templates: cleanTemplates(q.templates),
      name: cut(q.name, 80),
      photo: fitsPhoto ? q.photo : null,
      memory: firstMemory(q.memory),
    });
  }));
  handle('visual-memory:face-rename', mainOnly((svc, q) => svc.renameFace(cut(q.name, 80))));
  handle('visual-memory:face-forget', mainOnly((svc) => svc.forgetFace()));
}

module.exports = { registerVisualMemoryHandlers, imageArg, MAX_IMAGE_CHARS };
