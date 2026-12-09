'use strict';
// Screen arrangements for the multi-monitor tests. Each screen: Electron's DIP `bounds` and
// `workArea`, its scale factor, and `real` = the same screen in real pixels (what Windows reports).

const d = (id, bounds, scaleFactor, real, workArea) => ({ id, bounds, workArea: workArea || bounds, scaleFactor, real: real || bounds });
const r = (x, y, width, height) => ({ x, y, width, height });

const ARRANGEMENTS = {
  // The owner's PC (read from Electron on 2026-12-09): two 1920x1080 screens at 100%, the second
  // one on the LEFT and 48 px higher, taskbars standing on the left edge of each.
  ownerPc: {
    primaryId: 1931309731,
    displays: [
      d(2720137810, r(-1920, -48, 1920, 1080), 1, null, r(-1872, -48, 1872, 1080)),
      d(1931309731, r(0, 0, 1920, 1080), 1, null, r(48, 0, 1872, 1080)),
    ],
  },
  single: { primaryId: 1, displays: [d(1, r(0, 0, 1920, 1080), 1, null, r(0, 0, 1920, 1040))] },
  // A 2560x1440 laptop panel at 150% with a 1920x1080 monitor at 100% on its right. In DIP the
  // panel is 1707 wide; in real pixels it is 2560 wide, so the two units disagree on proportions.
  mixedDpi: {
    primaryId: 1,
    displays: [
      d(1, r(0, 0, 1707, 960), 1.5, r(0, 0, 2560, 1440), r(0, 0, 1707, 912)),
      d(2, r(1707, 0, 1920, 1080), 1, r(2560, 0, 1920, 1080), r(1707, 0, 1920, 1040)),
    ],
  },
  // A portrait monitor standing above-left of the primary.
  portraitAbove: {
    primaryId: 1,
    displays: [
      d(1, r(0, 0, 1920, 1080), 1, null, r(0, 0, 1920, 1040)),
      d(2, r(-1080, -1920, 1080, 1920), 1, null, r(-1080, -1920, 1080, 1880)),
    ],
  },
  // Three screens in a row with the primary in the middle (not at the top-left of the box).
  threeInRow: {
    primaryId: 2,
    displays: [
      d(1, r(-1920, 0, 1920, 1080), 1),
      d(2, r(0, 0, 2560, 1440), 1, null, r(0, 0, 2560, 1400)),
      d(3, r(2560, 200, 1280, 1024), 1),
    ],
  },
};

/** A stand-in for Electron's `screen` over one arrangement; `set(name)` swaps the arrangement. */
function fakeScreen(name) {
  let current = ARRANGEMENTS[name];
  const listeners = new Map();
  const nearest = (rect) => {
    let best = current.displays[0];
    let bestArea = -1;
    for (const one of current.displays) {
      const w = Math.min(rect.x + rect.width, one.bounds.x + one.bounds.width) - Math.max(rect.x, one.bounds.x);
      const h = Math.min(rect.y + rect.height, one.bounds.y + one.bounds.height) - Math.max(rect.y, one.bounds.y);
      const area = w > 0 && h > 0 ? w * h : 0;
      if (area > bestArea) { best = one; bestArea = area; }
    }
    return best;
  };
  return {
    set(next) { current = ARRANGEMENTS[next]; },
    emit(event) { for (const fn of listeners.get(event) || []) fn(); },
    listenerCount: (event) => (listeners.get(event) || []).length,
    on(event, fn) { listeners.set(event, [...(listeners.get(event) || []), fn]); },
    getAllDisplays: () => current.displays,
    getPrimaryDisplay: () => current.displays.find((one) => one.id === current.primaryId),
    getDisplayMatching: (rect) => nearest(rect),
    getDisplayNearestPoint: (p) => nearest({ x: p.x, y: p.y, width: 1, height: 1 }),
    getCursorScreenPoint: () => ({ x: current.displays[0].bounds.x + 100, y: current.displays[0].bounds.y + 100 }),
    // As Electron on Windows: the screen that holds the rect, its own corner and scale.
    dipToScreenRect: (_win, rect) => {
      const one = nearest(rect);
      const k = one.scaleFactor;
      const b = one.bounds;
      // A whole screen: its real rect exactly (1707 DIP at 150% is 2560 px, not 2560.5).
      if (rect.x === b.x && rect.y === b.y && rect.width === b.width && rect.height === b.height) return { ...one.real };
      return {
        x: Math.round(one.real.x + (rect.x - one.bounds.x) * k),
        y: Math.round(one.real.y + (rect.y - one.bounds.y) * k),
        width: Math.round(rect.width * k),
        height: Math.round(rect.height * k),
      };
    },
    dipToScreenPoint: (p) => {
      const one = nearest({ x: p.x, y: p.y, width: 1, height: 1 });
      return { x: Math.round(one.real.x + (p.x - one.bounds.x) * one.scaleFactor), y: Math.round(one.real.y + (p.y - one.bounds.y) * one.scaleFactor) };
    },
  };
}

/** Put a stand-in `electron` module in place for files under `fromDir`. */
function stubElectron(fromDir, stub) {
  const electronPath = require.resolve('electron', { paths: [fromDir] });
  require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: stub };
  return stub;
}

module.exports = { ARRANGEMENTS, fakeScreen, stubElectron };
