// ═══════════════════════════════════════════════════════════════
//  Screen pictures for the brain's screenshot tool (`desktop-screenshot`)
//
//  Every screen: with no screen asked for, ONE picture shows all of them side
//  by side as they are arranged (black where there is no screen), long side
//  `maxDim`. `screen: N` gives one screen alone, sharper. The `note` says in
//  plain words which screens the picture holds, so the model never takes the
//  main screen for "the whole screen".
//
//  Screens are numbered as the computer agents number them: 1 is the main
//  screen, then left to right, top to bottom (jarvis-voice desktop.py).
//
//  Before a picture: Jarvis is locked -> no picture. A private window (private
//  browsing, a password manager) showing anywhere -> no picture: Electron has
//  the window's title but not where it is, so it cannot black out just that
//  window or that screen, and a picture of every screen would carry it.
//  The sign (look-sign.js) is taken down before the picture and shown on the
//  pictured screens right after it.
//
//  Pure parts (order, words, layout, privacy) are exported for tests; the
//  capture takes Electron's modules as arguments, so tests pass stand-ins.
// ═══════════════════════════════════════════════════════════════

const MAX_DIM = 1280;      // the size the tool has always sent
const QUALITY = 50;

// Same rule as awareness-timeline.js sanitizeFocus (and the Python agents' desktop.py).
const { PRIVATE_TITLE, PRIVATE_APPS } = require('./awareness-timeline');
const PRIVATE_APP_WORD = new RegExp(`(^|[^a-z0-9])(${[...PRIVATE_APPS].join('|')})($|[^a-z0-9])`, 'i');

const LOCKED = 'Jarvis is locked right now, so it cannot look at the screen. Ask them to unlock Jarvis first.';
const PRIVATE = 'A private window (private browsing or a password manager) is open on a screen, so no picture was taken. Ask them to close it, then try again.';

/** Real-pixel size of a display: Windows says it exactly (dipToScreenRect); elsewhere DIP x scale. */
function realSize(display, screenApi) {
  try {
    if (screenApi?.dipToScreenRect) {
      const r = screenApi.dipToScreenRect(null, display.bounds);
      if (r && r.width > 0 && r.height > 0) return { width: r.width, height: r.height };
    }
  } catch { /* not on this system */ }
  const k = Number(display.scaleFactor) || 1;
  return { width: Math.round(display.bounds.width * k), height: Math.round(display.bounds.height * k) };
}

/** [{ number, display, primary, real }]: the main screen first, then left to right, top to bottom. */
function orderDisplays(displays, primaryId, screenApi) {
  const list = (Array.isArray(displays) ? displays : []).filter((d) => d && d.bounds && d.bounds.width > 0 && d.bounds.height > 0);
  const isMain = (d) => String(d.id) === String(primaryId);
  const sorted = [...list].sort((a, b) => (isMain(b) - isMain(a)) || (a.bounds.x - b.bounds.x) || (a.bounds.y - b.bounds.y));
  return sorted.map((display, i) => ({ number: i + 1, display, primary: isMain(display), real: realSize(display, screenApi) }));
}

/** Where a screen stands beside the main one, in plain words. */
function relation(one, main) {
  const a = one.display.bounds;
  const m = main.display.bounds;
  const dx = (a.x + a.width / 2) - (m.x + m.width / 2);
  const dy = (a.y + a.height / 2) - (m.y + m.height / 2);
  const sideBySide = a.y < m.y + m.height && m.y < a.y + a.height;
  const stacked = a.x < m.x + m.width && m.x < a.x + a.width;
  if (!sideBySide && !stacked) return `${dy < 0 ? 'above' : 'below'} and ${dx < 0 ? 'left' : 'right'} of screen ${main.number}`;
  if (sideBySide || (!stacked && Math.abs(dx) >= Math.abs(dy))) return `${dx < 0 ? 'left' : 'right'} of screen ${main.number}`;
  return `${dy < 0 ? 'above' : 'below'} screen ${main.number}`;
}

/** "screen 1 (main, 1920x1080) and screen 2 (1920x1080, left of screen 1)". */
function describe(ordered, only) {
  const main = ordered.find((s) => s.primary) || ordered[0];
  const parts = (only || ordered).map((s) => {
    const { width, height } = s.real || realSize(s.display);
    const bits = [s.primary ? 'main' : '', `${width}x${height}`, main && s !== main && !s.primary ? relation(s, main) : ''].filter(Boolean);
    return `screen ${s.number} (${bits.join(', ')})`;
  });
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * Which screens to picture. `screen` (1-based, as numbered above) wins; the old
 * `displayId` (0-based) still works; neither = every screen.
 */
function pickTargets(ordered, { screen, displayId } = {}) {
  if (screen !== undefined && screen !== null && screen !== '' && String(screen).toLowerCase() !== 'all') {
    const n = Number(screen);
    const hit = Number.isInteger(n) ? ordered.find((s) => s.number === n) : null;
    if (!hit) return { error: `There is no screen ${screen}. This PC has ${describe(ordered) || 'one screen'}.` };
    return { targets: [hit] };
  }
  if (Number.isInteger(displayId) && displayId >= 0 && displayId < ordered.length) return { targets: [ordered[displayId]] };
  return { targets: ordered };
}

/**
 * Linux: the desktop portal gives one picture of the whole desktop. Where one screen is inside
 * that picture, in the picture's own pixels: { x, y, width, height }, or null when it cannot be
 * told (the picture's shape does not match the screens' layout, as with screens at different
 * scales), so the caller keeps the whole picture instead of cutting the wrong part.
 */
function cropForScreen(ordered, target, image) {
  if (!target || !image || !(image.width > 0) || !(image.height > 0) || ordered.length < 2) return null;
  const boxes = ordered.map((s) => s.display.bounds);
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const width = Math.max(...boxes.map((b) => b.x + b.width)) - left;
  const height = Math.max(...boxes.map((b) => b.y + b.height)) - top;
  if (!(width > 0) || !(height > 0)) return null;
  const kx = image.width / width;
  const ky = image.height / height;
  if (Math.abs(kx - ky) / Math.max(kx, ky) > 0.02) return null;
  const b = target.display.bounds;
  const x = Math.max(0, Math.round((b.x - left) * kx));
  const y = Math.max(0, Math.round((b.y - top) * ky));
  const w = Math.min(image.width - x, Math.round(b.width * kx));
  const h = Math.min(image.height - y, Math.round(b.height * ky));
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
}

/** Where each screen goes in one picture (DIP layout scaled so the long side is `maxDim`). */
function layoutPicture(targets, maxDim = MAX_DIM) {
  const left = Math.min(...targets.map((s) => s.display.bounds.x));
  const top = Math.min(...targets.map((s) => s.display.bounds.y));
  const right = Math.max(...targets.map((s) => s.display.bounds.x + s.display.bounds.width));
  const bottom = Math.max(...targets.map((s) => s.display.bounds.y + s.display.bounds.height));
  const k = Math.min(1, maxDim / Math.max(right - left, bottom - top, 1));
  const width = Math.max(1, Math.round((right - left) * k));
  const height = Math.max(1, Math.round((bottom - top) * k));
  const rects = targets.map((s) => {
    const b = s.display.bounds;
    const x = Math.round((b.x - left) * k);
    const y = Math.round((b.y - top) * k);
    return { screen: s, x, y, width: Math.max(1, Math.min(width - x, Math.round(b.width * k))), height: Math.max(1, Math.min(height - y, Math.round(b.height * k))) };
  });
  return { width, height, rects };
}

/** Titles of windows that must never be in a picture. */
function privateTitles(titles) {
  return (Array.isArray(titles) ? titles : []).filter((t) => typeof t === 'string' && (PRIVATE_TITLE.test(t) || PRIVATE_APP_WORD.test(t)));
}

/** Copy each part's BGRA bitmap into one picture; screens with no part stay black. */
function composite(nativeImage, width, height, parts) {
  const out = Buffer.alloc(width * height * 4);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  for (const part of parts) {
    const bitmap = part.image.toBitmap();
    const size = part.image.getSize();
    const w = Math.min(size.width, part.width, width - part.x);
    const h = Math.min(size.height, part.height, height - part.y);
    for (let row = 0; row < h; row += 1) {
      const from = row * size.width * 4;
      bitmap.copy(out, ((part.y + row) * width + part.x) * 4, from, from + w * 4);
    }
  }
  return nativeImage.createFromBitmap(out, { width, height });
}

/** The words that go with the picture (empty on a PC with one screen). */
function noteFor(ordered, targets, missing) {
  const lost = missing.length ? ` ${describe(ordered, missing)} could not be read and ${missing.length > 1 ? 'are' : 'is'} black.` : '';
  if (ordered.length <= 1) return lost.trim();
  if (targets.length === 1) {
    return `It shows only ${describe(ordered, targets)}, one of ${ordered.length} screens. Call take_screenshot without a screen number to see them all.${lost}`;
  }
  return `It shows all ${targets.length} screens in one picture, side by side as they stand: ${describe(ordered, targets)}. `
    + `Black areas belong to no screen. For a sharper look at one screen, call take_screenshot again with its screen number.${lost}`;
}

/**
 * A private window focused (Awareness knows) or open anywhere (its title): the refusal, else null.
 * Its place on the desktop is unknown here, so the whole picture is refused (see the top of the file).
 */
async function privacyRefusal(deps) {
  const focus = deps.focus?.();
  if (focus && focus.private) return { success: false, code: 'PRIVATE_WINDOW', error: PRIVATE };
  const windows = await deps.desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
  if (privateTitles((windows || []).map((w) => w.name)).length) return { success: false, code: 'PRIVATE_WINDOW', error: PRIVATE };
  return null;
}

/**
 * Take the picture. `deps`: { desktopCapturer, screen, nativeImage, lookSign, isLocked, focus }.
 * Returns the tool's IPC result: { success, data, mimeType, resolution, screens, note } or { success: false, code, error }.
 */
async function captureScreens(deps, args = {}) {
  const { desktopCapturer, screen, nativeImage, lookSign } = deps;
  if (deps.isLocked?.()) return { success: false, code: 'LOCKED', error: LOCKED };

  const ordered = orderDisplays(screen.getAllDisplays(), screen.getPrimaryDisplay()?.id, screen);
  if (!ordered.length) return { success: false, error: 'No screen was found.' };
  const picked = pickTargets(ordered, args);
  if (picked.error) return { success: false, code: 'NO_SUCH_SCREEN', error: picked.error };
  const { targets } = picked;

  const refused = await privacyRefusal(deps);
  if (refused) return refused;

  const layout = layoutPicture(targets, MAX_DIM);
  const box = {
    width: Math.max(...layout.rects.map((r) => r.width)),
    height: Math.max(...layout.rects.map((r) => r.height)),
  };
  await lookSign?.beforeCapture();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: box });
  if (deps.isLocked?.()) return { success: false, code: 'LOCKED', error: LOCKED };
  const parts = [];
  const missing = [];
  for (const rect of layout.rects) {
    const src = sources.find((s) => String(s.display_id) === String(rect.screen.display.id))
      // One screen and one source with no display id (some systems): that is the one.
      || (sources.length === 1 && ordered.length === 1 ? sources[0] : null);
    if (!src || !src.thumbnail || src.thumbnail.isEmpty()) { missing.push(rect.screen); continue; }
    parts.push({ ...rect, image: src.thumbnail.resize({ width: rect.width, height: rect.height, quality: 'good' }) });
  }
  if (!parts.length) return { success: false, error: 'The screen could not be read.' };
  const picture = parts.length === 1 && layout.rects.length === 1 ? parts[0].image : composite(nativeImage, layout.width, layout.height, parts);
  const jpeg = picture.toJPEG(QUALITY);
  const size = picture.getSize();
  lookSign?.flash(parts.map((p) => p.screen.display.id));
  return {
    success: true,
    data: jpeg.toString('base64'),
    mimeType: 'image/jpeg',
    resolution: { width: size.width, height: size.height },
    screens: targets.map((s) => ({ number: s.number, primary: s.primary, ...s.real })),
    note: noteFor(ordered, targets, missing),
  };
}

module.exports = {
  captureScreens, privacyRefusal, orderDisplays, describe, relation, pickTargets, layoutPicture, cropForScreen, privateTitles, composite, noteFor, realSize,
  MAX_DIM, LOCKED, PRIVATE,
};
