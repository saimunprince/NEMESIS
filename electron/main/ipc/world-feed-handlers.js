'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// Two channels for the news tiles: one hands out the feed (and remembers which windows want its
// updates), the other opens a story in the browser, but only a story that is in the feed itself.
// makeThumbnail turns a downloaded picture into the small JPEG a tile shows.

const path = require('path');
const electron = require('electron');
const { createWorldFeed } = require('../../services/world-feed');
const V = require('./validate');
const { openOutsideUrlOrThrow } = require('../../services/outside-url');

const REFUSED_LINK = 'Link is not in the current feed';
const TILE = Object.freeze({ w: 260, h: 180, jpegQuality: 72 });

function shortReason(err) {
  return String((err && err.message) || err || '').slice(0, 200) || 'unknown error';
}

// Electron's own network stack when there is one (proxy settings, Local-only guard); plain fetch otherwise.
function fetchThroughNet(url, init) {
  const viaElectron = electron.net && electron.net.fetch;
  if (typeof viaElectron === 'function') {
    try { return electron.net.fetch(url, init); } catch { /* use the global one */ }
  }
  return globalThis.fetch(url, init);
}

// The centre of the picture, cut to the tile's 13:9 shape.
function centreCut(size) {
  const want = TILE.w / TILE.h;
  const w = size.width / size.height > want ? Math.max(1, Math.round(size.height * want)) : size.width;
  const h = size.width / size.height > want ? size.height : Math.max(1, Math.round(size.width / want));
  return { width: w, height: h, x: Math.floor((size.width - w) / 2), y: Math.floor((size.height - h) / 2) };
}

function usable(img) {
  return Boolean(img) && !img.isEmpty();
}

function makeThumbnail(buffer) {
  const source = electron.nativeImage.createFromBuffer(buffer);
  if (!usable(source)) return null;
  const size = source.getSize();
  if (!size.width || !size.height) return null;
  const middle = source.crop(centreCut(size));
  if (!usable(middle)) return null;
  const tile = middle.resize({ quality: 'good', height: TILE.h, width: TILE.w });
  if (!usable(tile)) return null;
  const bytes = tile.toJPEG(TILE.jpegQuality);
  return bytes && bytes.length ? 'data:image/jpeg;base64,' + bytes.toString('base64') : null;
}

// Windows that asked for the feed get its later updates, until they close.
const watchers = new Set();

function tellWatchers(payload) {
  watchers.forEach((wc) => {
    let gone = true;
    try {
      gone = wc.isDestroyed();
      if (!gone) wc.send('world-feed:updated', payload);
    } catch { gone = true; }
    if (gone) watchers.delete(wc);
  });
}

function watch(wc) {
  if (!wc || watchers.has(wc)) return;
  if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return;
  watchers.add(wc);
  if (typeof wc.once === 'function') wc.once('destroyed', () => watchers.delete(wc));
}

let service = null;

function feedService() {
  if (!service) {
    service = createWorldFeed({
      logger: console,
      makeThumbnail,
      fetchImpl: fetchThroughNet,
      cacheFile: path.join(electron.app.getPath('userData'), 'world-feed.json'),
    });
    service.onUpdate(tellWatchers);
  }
  return service;
}

function registerWorldFeedHandlers() {
  const { ipcMain } = electron;

  ipcMain.handle('world-feed:get', async (event, raw) => {
    let options;
    try {
      options = V.objectArg(raw, { depth: 1 });
    } catch (err) {
      return { ok: false, error: err instanceof V.ValidationError ? 'Invalid request' : shortReason(err) };
    }
    try {
      watch(event && event.sender);
      return await feedService().get({ force: Boolean(options.force) });
    } catch (err) {
      console.warn('[WorldFeed] could not get the feed:', shortReason(err));
      return { ok: false, error: shortReason(err) };
    }
  });

  ipcMain.handle('world-feed:open', async (_event, url) => {
    let link = null;
    try {
      link = V.urlArg(url, { field: 'url', max: 2048, httpsOnly: true });
    } catch { /* refused below */ }
    let listed = false;
    if (link) {
      try { listed = feedService().open(link) === true; } catch { listed = false; }
    }
    if (!listed) return { ok: false, error: REFUSED_LINK };
    try {
      await openOutsideUrlOrThrow(electron.shell, link);
    } catch (err) {
      console.warn('[WorldFeed] could not open the story:', shortReason(err));
      return { ok: false, error: shortReason(err) };
    }
    return { ok: true };
  });
}

module.exports = { registerWorldFeedHandlers, makeThumbnail };
