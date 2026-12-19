'use strict';
// Where the floating window stands (Roamies idea R7, docs/ROAMIES_IDEAS_PLAN.md). Pure functions
// over plain rects in Electron's DIP units, so every case is testable without Electron:
//
//   'top'     the notch at the top centre of the screen, as before R7 (the default). Its screen is
//             the one the main window was on, as before.
//   'corner'  the bottom-right corner of the screen the mouse is on, above the taskbar.
//   'mouse'   beside the mouse pointer, following it gently at a distance (Windows and macOS only:
//             electron/platform/floating-windows.js canFollowPointer()).
//
// The window is larger than what shows in it: a see-through box (desktop-presence.js overlayBox)
// with the card at one edge and room for its menu beside it. `place` tells the page where the card
// sits in the box: `anchor` 'top' (card at the top, menu below) or 'bottom' (card at the bottom,
// menu above), `align` 'center', 'start' (left) or 'end' (right). The page lays out by it
// (presence-place.css), with PAD of room on the aligned side.
//
// The window lies inside one screen's work area: a window across two screens with different
// scaling is drawn at one screen's scale and looks wrong on the other. The one exception is a
// screen smaller than the window (clampToArea): then the card still lies inside the work area.
//
// Every distance below is a first value, chosen at the desk, not measured with users.

const PLACEMENTS = Object.freeze(['top', 'corner', 'mouse']);
const DEFAULT_PLACEMENT = 'top';

/** Gap between the pointer and the nearest edge of the card (DIP). */
const OFFSET = 24;
/** Room between the window's edge and the card on the aligned side (CSS padding of the page). */
const PAD = 12;
/** Gap between the card and the screen's edges in the corner. */
const CORNER_MARGIN = 16;
/** The card stays put while the pointer is this close to it: the user may be reaching for it. */
const REACH = 140;
/** The slim card's height (the tab that shows at rest), as presence-place.css draws it. */
const SLIM = 34;
/** Easing time constant of the follow: about two thirds of the way in this many ms. */
const TAU_MS = 160;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * A box of size `box` at (x, y), moved inside `area` (whole DIP). When the box is larger than the
 * area on an axis (a short laptop screen at high scaling: 768 px at 125 % leaves about 574 DIP for
 * a 650 DIP box), it cannot lie inside, so it lines up with the edge the card sits at (`place`):
 * the card stays on this screen and only the window's empty part spills over.
 */
function clampToArea(x, y, box, area, place = { anchor: 'top', align: 'center' }) {
  const axis = (v, start, size, room, edge) => {
    if (size <= room) return clamp(v, start, start + room - size);
    if (edge === 'end') return start + room - size;
    if (edge === 'center') return start + (room - size) / 2;
    return start;
  };
  const yEdge = place.anchor === 'bottom' ? 'end' : 'start';
  return {
    x: Math.round(axis(x, area.x, box.width, area.width, place.align || 'center')),
    y: Math.round(axis(y, area.y, box.height, area.height, yEdge)),
  };
}

const contains = (r, p) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** Distance from a point to a rect (0 inside). */
function rectDistance(r, p) {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height));
  return Math.hypot(dx, dy);
}

/** A placement read from a file or a patch; anything else is the default. 'mouse' only where it can follow. */
function normalPlacement(value, { canFollow = true } = {}) {
  if (!PLACEMENTS.includes(value)) return DEFAULT_PLACEMENT;
  if (value === 'mouse' && !canFollow) return DEFAULT_PLACEMENT;
  return value;
}

/**
 * The screen a point is on: the one whose bounds hold it, else the nearest one. With mixed
 * scaling Electron's DIP rects can leave gaps between screens; a point in a gap goes to the nearest.
 * @param {Array<{ id, bounds, workArea }>} displays
 */
function displayAt(displays, point) {
  const list = Array.isArray(displays) ? displays.filter((d) => d && d.bounds) : [];
  if (list.length === 0) return null;
  const inside = list.find((d) => contains(d.bounds, point));
  if (inside) return inside;
  let best = list[0];
  let bestDistance = Infinity;
  for (const d of list) {
    const distance = rectDistance(d.bounds, point);
    if (distance < bestDistance) { best = d; bestDistance = distance; }
  }
  return best;
}

/** Where the card is, in screen DIP, for a window at `win` ({ x, y, width, height }) laid out by `place`. */
function cardRect(win, place, card, height = card.height) {
  const width = Math.min(card.width, win.width);
  let x = win.x + (win.width - width) / 2;
  if (place.align === 'start') x = win.x + PAD;
  if (place.align === 'end') x = win.x + win.width - PAD - width;
  const y = place.anchor === 'bottom' ? win.y + win.height - height : win.y;
  return { x, y, width, height };
}

/** The notch: top centre of the work area (as before R7). */
function topPlace(area, box) {
  const place = { anchor: 'top', align: 'center' };
  return { ...clampToArea(area.x + (area.width - box.width) / 2, area.y, box, area, place), ...place };
}

/** The bottom-right corner of the work area, card CORNER_MARGIN from both edges. */
function cornerPlace(area, box) {
  const x = area.x + area.width - CORNER_MARGIN + PAD - box.width;
  const y = area.y + area.height - CORNER_MARGIN - box.height;
  const place = { anchor: 'bottom', align: 'end' };
  const at = clampToArea(x, y, box, area, place);
  // On a screen shorter than the window the card still keeps its margin above the taskbar: only
  // the window's empty top spills over (the card is at its bottom).
  if (box.height > area.height) at.y = Math.round(y);
  return { ...at, ...place };
}

/**
 * Beside the pointer: the card's near edge OFFSET from it, right of and below it where there is
 * room, else left of or above it. Of the four, the one whose slim card is nearest the pointer
 * wins, but never one whose open card would lie over the pointer.
 * @param {{ area, box: { width, height }, cursor: { x, y }, card: { width, height } }} o
 */
function besidePlace({ area, box, cursor, card }) {
  const options = [];
  for (const align of ['start', 'end']) {
    for (const anchor of ['top', 'bottom']) {
      const x = align === 'start' ? cursor.x + OFFSET - PAD : cursor.x - OFFSET + PAD - box.width;
      const y = anchor === 'top' ? cursor.y + OFFSET : cursor.y - OFFSET - box.height;
      const place = { anchor, align };
      const at = clampToArea(x, y, box, area, place);
      const win = { ...at, ...box };
      const open = cardRect(win, place, card);
      const slim = cardRect(win, place, card, SLIM);
      // Pushed sideways by the screen's edge, the card is no longer beside the pointer but under or
      // over it: such a side is taken only when the other one is pushed too.
      const pushed = at.x !== Math.round(x) ? 100000 : 0;
      options.push({ ...at, ...place, covers: contains(open, cursor), score: rectDistance(slim, cursor) + pushed });
    }
  }
  const clear = options.filter((o) => !o.covers);
  const pool = clear.length ? clear : options;
  let best = pool[0];
  for (const o of pool) if (o.score < best.score - 0.5) best = o;
  return { x: best.x, y: best.y, anchor: best.anchor, align: best.align };
}

/** Should the card set off after the pointer? Only once the pointer is more than REACH away from it. */
function shouldFollow({ win, place, card, cursor }) {
  return rectDistance(cardRect(win, place, card), cursor) > REACH;
}

/** One step of the gentle follow: from `from` towards `to` after `dtMs`. Lands exactly when within a pixel. */
function easeToward(from, to, dtMs, tauMs = TAU_MS) {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / Math.max(1, tauMs));
  // Each axis moves at least one whole pixel per step, so rounding can never hold it short of `to`.
  const axis = (a, b) => {
    const delta = b - a;
    if (Math.abs(delta) <= 1) return b;
    const step = delta * k;
    return Math.round(a + (Math.abs(step) < 1 ? Math.sign(delta) : step));
  };
  return { x: axis(from.x, to.x), y: axis(from.y, to.y) };
}

module.exports = {
  PLACEMENTS,
  DEFAULT_PLACEMENT,
  OFFSET,
  PAD,
  CORNER_MARGIN,
  REACH,
  SLIM,
  TAU_MS,
  normalPlacement,
  displayAt,
  cardRect,
  topPlace,
  cornerPlace,
  besidePlace,
  shouldFollow,
  easeToward,
  rectDistance,
  contains,
  clampToArea,
};
