'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// The page's `desktop-screenshot` channel. Pictures are sent on to an AI model, so they are
// scaled down (at most 1280 px wide) and compressed to JPEG first. Face Lock, the screen
// permission and private windows are checked before anything is read. No mouse or keyboard here.

const { ipcMain, nativeImage, desktopCapturer, screen } = require('electron');
const platform = require('../platform');
const linuxDesktop = require('./linux-desktop');
const screenShots = require('./screen-shots');
const lookSignModule = require('./look-sign');
const permissions = require('../platform/permissions');

const ON_LINUX = platform.current().os === 'linux';
const WIDTH_CAP = 1280;
const JPEG_QUALITY = 50;
const ONE_SCREEN_NOTE = 'It shows only one screen; the other screens could not be read this time.';

function sign() {
  return lookSignModule.getLookSign();
}

function appLocked() {
  try {
    const registry = require('../main/ipc/index');
    const lock = registry.getFaceLockManager && registry.getFaceLockManager();
    return Boolean(lock && typeof lock.isLocked === 'function' && lock.isLocked());
  } catch {
    return false;
  }
}

function focusedWindow() {
  try {
    const registry = require('../main/ipc/index');
    const awareness = registry.getAwarenessManager && registry.getAwarenessManager();
    return awareness && typeof awareness.currentFocus === 'function' ? awareness.currentFocus() : null;
  } catch {
    return null;
  }
}

/**
 * Which desktopCapturer source to use: a valid index wins, then the primary display's source,
 * then the first. Not a list -> undefined.
 */
function pickScreenSource(sources, displayId, primaryId) {
  if (!Array.isArray(sources)) return undefined;
  if (Number.isInteger(displayId) && displayId >= 0 && displayId < sources.length) return sources[displayId];
  if (primaryId) {
    const wanted = String(primaryId);
    const hit = sources.find((s) => s && String(s.display_id) === wanted);
    if (hit) return hit;
  }
  return sources[0];
}

function oneScreenAsked(opts) {
  const s = opts.screen;
  const named = s !== undefined && s !== null && s !== '' && String(s).toLowerCase() !== 'all';
  return named || Number.isInteger(opts.displayId);
}

function allDisplays() {
  try { return screen.getAllDisplays() || []; } catch { return []; }
}

function primaryDisplay() {
  try { return screen.getPrimaryDisplay() || null; } catch { return null; }
}

// Linux: the desktop portal pictures the whole desktop; one asked screen is cut out of it.
async function viaPortal(opts) {
  await sign().beforeCapture();
  const png = await linuxDesktop.screenshotPng();
  let image = nativeImage.createFromBuffer(png);
  const shot = { image, whole: true, crop: null };
  if (!oneScreenAsked(opts)) return shot;
  const displays = allDisplays();
  const primary = primaryDisplay();
  const ordered = screenShots.orderDisplays(displays, primary && primary.id, screen);
  const picked = screenShots.pickTargets(ordered, { screen: opts.screen, displayId: opts.displayId });
  if (picked.error) return { refusal: { success: false, error: picked.error } };
  if (ordered.length > 1 && picked.targets.length === 1) {
    const target = picked.targets[0];
    const box = screenShots.cropForScreen(ordered, target, image.getSize());
    if (box) {
      image = image.crop(box);
      return { image, whole: false, crop: { ordered, target } };
    }
  }
  return shot;
}

async function viaPackage(args) {
  let grab;
  try {
    grab = require('screenshot-desktop');
  } catch (err) {
    console.log('[DesktopManager] screenshot-desktop is not available:', err.message);
    throw err;
  }
  const options = { format: 'png' };
  if (args.displayId !== undefined && args.displayId !== null) {
    const list = await grab.listDisplays();
    const entry = Array.isArray(list) ? list[args.displayId] : undefined;
    if (entry) options.screen = entry.id;
  }
  await sign().beforeCapture();
  const png = await grab(options);
  return { image: nativeImage.createFromBuffer(png), whole: false, crop: null };
}

async function viaCapturer(args) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } });
  if (!sources || !sources.length) throw new Error('No screen sources found from desktopCapturer');
  const primary = primaryDisplay();
  const source = pickScreenSource(sources, args.displayId, primary ? String(primary.id) : '');
  return { image: nativeImage.createFromBuffer(source.thumbnail.toPNG()), whole: false, crop: null };
}

function shrink(image) {
  const { width, height } = image.getSize();
  if (width <= WIDTH_CAP) return { image, width, height };
  const h = Math.round(height * (WIDTH_CAP / width));
  return { image: image.resize({ width: WIDTH_CAP, height: h }), width: WIDTH_CAP, height: h };
}

function flashFor(shot, opts) {
  try {
    const displays = allDisplays();
    let ids;
    if (shot.whole) ids = displays.map((d) => d.id);
    else if (shot.crop) ids = [shot.crop.target.display.id];
    else {
      const asked = Number.isInteger(opts.displayId) ? displays[opts.displayId] : null;
      const chosen = asked || primaryDisplay();
      ids = chosen ? [chosen.id] : [];
    }
    if (ids.length) sign().flash(ids);
  } catch { /* the sign is a courtesy */ }
}

function noteFor(shot) {
  if (shot.crop) return screenShots.noteFor(shot.crop.ordered, [shot.crop.target], []);
  if (shot.whole) return '';
  return allDisplays().length > 1 ? ONE_SCREEN_NOTE : '';
}

async function takeScreenshot(event, args = {}) {
  const opts = args && typeof args === 'object' ? args : {};
  try {
    if (appLocked()) return { success: false, code: 'LOCKED', error: screenShots.LOCKED };
    const denied = permissions.permissionGate('screen', 'A screen picture');
    if (denied) return { success: false, code: 'PERMISSION_DENIED', error: denied.errorMessage };
    if (opts.area !== undefined && opts.area !== null) return require('./area-select').takeArea(opts.area);

    if (!ON_LINUX) {
      try {
        return await screenShots.captureScreens({
          desktopCapturer, screen, nativeImage, lookSign: sign(), isLocked: appLocked, focus: focusedWindow,
        }, { screen: opts.screen, displayId: opts.displayId });
      } catch (err) {
        console.warn('[DesktopManager] every-screen picture failed, trying one screen:', err && err.message);
      }
      const refusal = await screenShots.privacyRefusal({ desktopCapturer, focus: focusedWindow });
      if (refusal) return refusal;
    } else {
      const focus = focusedWindow();
      if (focus && focus.private) return { success: false, code: 'PRIVATE_WINDOW', error: screenShots.PRIVATE };
    }

    const ways = [];
    if (ON_LINUX) ways.push(['portal', () => viaPortal(opts)]);
    ways.push(['screenshot-desktop', () => viaPackage(opts)]);
    ways.push(['desktopCapturer', () => viaCapturer(opts)]);

    let shot = null;
    let lastError = null;
    for (const [name, attempt] of ways) {
      try {
        shot = await attempt();
        if (shot && shot.refusal) return shot.refusal;
        if (shot && shot.image) break;
        shot = null;
      } catch (err) {
        lastError = err;
        console.warn(`[DesktopManager] ${name} capture failed:`, err && err.message);
      }
    }
    if (!shot) {
      const why = lastError && lastError.message ? lastError.message : String(lastError);
      return { success: false, error: `Screenshot failed: All capture methods exhausted. Last error: ${why}` };
    }

    const small = shrink(shot.image);
    const data = small.image.toJPEG(JPEG_QUALITY).toString('base64');
    flashFor(shot, opts);
    return {
      success: true,
      data,
      mimeType: 'image/jpeg',
      resolution: { width: small.width, height: small.height },
      note: noteFor(shot),
    };
  } catch (err) {
    return { success: false, error: `Screenshot failed: ${err && err.message ? err.message : err}` };
  }
}

function registerDesktopHandlers() {
  console.log('[DesktopManager] Registering desktop control handlers...');
  ipcMain.handle('desktop-screenshot', takeScreenshot);
  console.log('[DesktopManager] Desktop handlers registered');
}

module.exports = { registerDesktopHandlers, pickScreenSource };
