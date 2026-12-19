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

// ── Plan R2 (docs/ROAMIES_IDEAS_PLAN.md): one screen whole, and a box cut out of it ──────────
// area-select.js pictures the screen under the mouse once, shows that picture dimmed in a
// full-screen window, and cuts out the box the user drags. Only the cut-out goes to the brain.

const AREA_MAX_DIM = 1280;  // the same long side as the screenshot tool
const AREA_QUALITY = 70;    // first value: a cut-out is small, and the text in it must stay readable
const AREA_MIN_PX = 8;      // first value: a box smaller than this (in real pixels) is a click, not a box

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

/**
 * Where a box drawn over a picture of one screen lands in that picture's own pixels.
 * `rect` and `view` are in the selection window's CSS pixels (the picture is drawn to fill the
 * window exactly); `image` is the picture's size in real pixels. The box is taken as a share of
 * the window, so the screen's scale factor (100 %, 150 %...), the page zoom and the difference
 * between DIP and real pixels on monitors with different scales all cancel out: the cut-out is
 * exactly what was inside the box on the screen. A box dragged up or left (negative size) is
 * turned round; a box partly outside is clipped.
 * Returns { x, y, width, height } in image pixels, or null for a box that is too small or outside.
 */
function areaToPixels(rect, view, image, minPx = AREA_MIN_PX) {
  const vw = finite(view?.width);
  const vh = finite(view?.height);
  const iw = finite(image?.width);
  const ih = finite(image?.height);
  if (!(vw > 0 && vh > 0 && iw > 0 && ih > 0)) return null;
  let x = finite(rect?.x);
  let y = finite(rect?.y);
  let w = finite(rect?.width);
  let h = finite(rect?.height);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  const sx = iw / vw;
  const sy = ih / vh;
  // Outward rounding: every pixel the box touches is kept.
  const left = Math.max(0, Math.floor(x * sx));
  const top = Math.max(0, Math.floor(y * sy));
  const right = Math.min(Math.floor(iw), Math.ceil((x + w) * sx));
  const bottom = Math.min(Math.floor(ih), Math.ceil((y + h) * sy));
  const width = right - left;
  const height = bottom - top;
  return width >= minPx && height >= minPx ? { x: left, y: top, width, height } : null;
}

/**
 * One screen (Electron display id) as a picture at its full real size, behind the same gates as
 * captureScreens: nothing while Jarvis is locked or while a private window is open, and an
 * earlier "looking" sign taken down first. `deps.grabWhole` (Linux: the desktop portal's one
 * picture of the whole desktop, a PNG buffer) is used in place of desktopCapturer when given;
 * the screen is then cut out of it, or refused when that cannot be done exactly.
 * Returns { success: true, image, display, number } or { success: false, code, error }.
 */
async function captureScreenImage(deps, { displayId } = {}) {
  const { desktopCapturer, screen, nativeImage, lookSign } = deps;
  if (deps.isLocked?.()) return { success: false, code: 'LOCKED', error: LOCKED };
  const ordered = orderDisplays(screen.getAllDisplays(), screen.getPrimaryDisplay()?.id, screen);
  const target = ordered.find((s) => String(s.display.id) === String(displayId));
  if (!target) return { success: false, code: 'NO_SUCH_SCREEN', error: 'That screen was not found.' };
  // Linux: listing windows through desktopCapturer opens a share dialog, so only the window in
  // front is checked there (as the desktop-screenshot handler does).
  const refused = deps.grabWhole
    ? (deps.focus?.()?.private ? { success: false, code: 'PRIVATE_WINDOW', error: PRIVATE } : null)
    : await privacyRefusal(deps);
  if (refused) return refused;
  await lookSign?.beforeCapture();
  let image = null;
  if (deps.grabWhole) {
    const whole = nativeImage.createFromBuffer(await deps.grabWhole());
    if (ordered.length > 1) {
      const rect = cropForScreen(ordered, target, whole.getSize());
      if (!rect) return { success: false, code: 'SCREEN_NOT_CUT', error: 'This screen could not be cut out of the desktop picture exactly (screens at different scales).' };
      image = whole.crop(rect);
    } else {
      image = whole;
    }
  } else {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: target.real.width, height: target.real.height } });
    const src = (sources || []).find((s) => String(s.display_id) === String(target.display.id))
      || ((sources || []).length === 1 && ordered.length === 1 ? sources[0] : null);
    image = src && src.thumbnail ? src.thumbnail : null;
  }
  if (deps.isLocked?.()) return { success: false, code: 'LOCKED', error: LOCKED };
  if (!image || image.isEmpty()) return { success: false, code: 'NOT_READ', error: 'The screen could not be read.' };
  return { success: true, image, display: target.display, number: target.number };
}

/**
 * Cut `rect` (image pixels, from areaToPixels) out of a screen picture, bring its long side down
 * to `maxDim`, and give it as the screenshot tool gives a picture: { data, mimeType, resolution }.
 */
function cutArea(image, rect, { maxDim = AREA_MAX_DIM, quality = AREA_QUALITY } = {}) {
  let part = image.crop(rect);
  const { width, height } = part.getSize();
  const k = Math.min(1, maxDim / Math.max(width, height, 1));
  if (k < 1) part = part.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'good' });
  const size = part.getSize();
  return { data: part.toJPEG(quality).toString('base64'), mimeType: 'image/jpeg', resolution: { width: size.width, height: size.height } };
}

module.exports = {
  captureScreens, privacyRefusal, orderDisplays, describe, relation, pickTargets, layoutPicture, cropForScreen, privateTitles, composite, noteFor, realSize,
  areaToPixels, captureScreenImage, cutArea,
  MAX_DIM, LOCKED, PRIVATE, AREA_MAX_DIM, AREA_QUALITY, AREA_MIN_PX,
};
