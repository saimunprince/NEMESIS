'use strict';
// Roamies idea R7 (docs/ROAMIES_IDEAS_PLAN.md): the position math of the floating window's three
// places (electron/services/presence-placement.js), over the multi-monitor arrangements of the
// other screen tests, two of them with different scaling. Pure: no Electron, no real screen.
const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../../electron/services/presence-placement');
const { ARRANGEMENTS } = require('./_monitors-fixtures');

// desktop-presence.js overlayBox('m'); roamies-presence-prefs.test.js checks they still agree.
const BOX = { width: 412, height: 650, stage: 210 };
const CARD = { width: 340, height: BOX.stage + 4 + 34 + 52 + 8 };
const SIZE = { width: BOX.width, height: BOX.height };

const inside = (win, area) => win.x >= area.x && win.y >= area.y && win.x + SIZE.width <= area.x + area.width && win.y + SIZE.height <= area.y + area.height;

/** A grid of pointer positions over every screen of an arrangement, edges and corners included. */
function pointsOn(display) {
  const b = display.bounds;
  const out = [];
  for (const fx of [0, 0.01, 0.25, 0.5, 0.75, 0.99]) {
    for (const fy of [0, 0.01, 0.25, 0.5, 0.75, 0.99]) out.push({ x: Math.floor(b.x + fx * b.width), y: Math.floor(b.y + fy * b.height) });
  }
  out.push({ x: b.x + b.width - 1, y: b.y + b.height - 1 });
  return out;
}

test('normalPlacement: the three places, the notch by default, and "beside the mouse" only where it can follow', () => {
  assert.deepEqual([...P.PLACEMENTS], ['top', 'corner', 'mouse']);
  assert.equal(P.DEFAULT_PLACEMENT, 'top');
  assert.equal(P.normalPlacement('corner'), 'corner');
  assert.equal(P.normalPlacement('mouse'), 'mouse');
  assert.equal(P.normalPlacement('mouse', { canFollow: false }), 'top');
  for (const bad of [undefined, null, '', 'Corner', 'left', 3, {}]) assert.equal(P.normalPlacement(bad), 'top', JSON.stringify(bad));
});

test('displayAt: the screen under the pointer on two screens with different scaling, and the nearest one in a gap', () => {
  const { displays } = ARRANGEMENTS.mixedDpi;
  assert.equal(P.displayAt(displays, { x: 10, y: 10 }).id, 1);
  assert.equal(P.displayAt(displays, { x: 1706, y: 500 }).id, 1);
  assert.equal(P.displayAt(displays, { x: 1707, y: 500 }).id, 2);
  // Below the 150 % panel (960 DIP tall) but beside the 1080 DIP monitor: no screen holds it.
  assert.equal(P.displayAt(displays, { x: 1700, y: 1000 }).id, 2, 'nearest is the monitor 7 DIP away, not the panel 40 DIP away');
  assert.equal(P.displayAt(displays, { x: 100, y: 1000 }).id, 1);
  const owner = ARRANGEMENTS.ownerPc.displays;
  assert.equal(P.displayAt(owner, { x: -5, y: -40 }).id, 2720137810, 'the left screen starts 48 px higher');
  assert.equal(P.displayAt(owner, { x: 5, y: 1050 }).id, 1931309731);
  assert.equal(P.displayAt([], { x: 0, y: 0 }), null);
});

for (const name of ['mixedDpi', 'ownerPc', 'portraitAbove', 'threeInRow']) {
  test(`beside the mouse (${name}): the window stays inside the pointer's screen and the open card never covers the pointer`, () => {
    for (const display of ARRANGEMENTS[name].displays) {
      for (const cursor of pointsOn(display)) {
        const at = P.besidePlace({ area: display.workArea, box: SIZE, cursor, card: CARD });
        const win = { x: at.x, y: at.y, ...SIZE };
        assert.ok(inside(at, display.workArea), `${name} ${display.id} ${JSON.stringify(cursor)}: ${JSON.stringify(at)} outside ${JSON.stringify(display.workArea)}`);
        assert.ok(Number.isInteger(at.x) && Number.isInteger(at.y));
        assert.ok(['top', 'bottom'].includes(at.anchor) && ['start', 'end'].includes(at.align));
        const open = P.cardRect(win, at, CARD);
        assert.equal(P.contains(open, cursor), false, `${name} ${JSON.stringify(cursor)}: the card covers the pointer`);
      }
    }
  });
}

test('beside the mouse: right of and below the pointer where there is room, at the set distance', () => {
  const display = ARRANGEMENTS.mixedDpi.displays[1]; // the 100 % monitor, DIP 1707..3627
  const cursor = { x: 1900, y: 100 };
  const at = P.besidePlace({ area: display.workArea, box: SIZE, cursor, card: CARD });
  assert.deepEqual({ anchor: at.anchor, align: at.align }, { anchor: 'top', align: 'start' });
  const slim = P.cardRect({ ...at, ...SIZE }, at, CARD, P.SLIM);
  assert.equal(slim.x, cursor.x + P.OFFSET);
  assert.equal(slim.y, cursor.y + P.OFFSET);
});

test('beside the mouse: flips to the left near the right edge and above near the bottom, on the 150 % panel too', () => {
  const panel = ARRANGEMENTS.mixedDpi.displays[0]; // DIP 0..1707 x 0..912 (work area)
  const nearRight = P.besidePlace({ area: panel.workArea, box: SIZE, cursor: { x: 1650, y: 100 }, card: CARD });
  assert.equal(nearRight.align, 'end');
  assert.ok(nearRight.x + SIZE.width <= 1707, 'never reaches over to the next screen');
  const nearBottom = P.besidePlace({ area: panel.workArea, box: SIZE, cursor: { x: 300, y: 880 }, card: CARD });
  assert.equal(nearBottom.anchor, 'bottom');
  const slim = P.cardRect({ ...nearBottom, ...SIZE }, nearBottom, CARD, P.SLIM);
  assert.equal(slim.y + slim.height, 880 - P.OFFSET, 'the slim card ends OFFSET above the pointer');
});

test('corner: bottom-right of the work area, CORNER_MARGIN from both edges, on each screen', () => {
  for (const name of ['mixedDpi', 'ownerPc', 'threeInRow']) {
    for (const display of ARRANGEMENTS[name].displays) {
      const area = display.workArea;
      const at = P.cornerPlace(area, SIZE);
      assert.ok(inside(at, area), `${name} ${display.id}`);
      assert.deepEqual({ anchor: at.anchor, align: at.align }, { anchor: 'bottom', align: 'end' });
      const card = P.cardRect({ ...at, ...SIZE }, at, CARD);
      assert.equal(card.x + card.width, area.x + area.width - P.CORNER_MARGIN, `${name} ${display.id} right edge`);
      assert.equal(card.y + card.height, area.y + area.height - P.CORNER_MARGIN, `${name} ${display.id} bottom edge`);
    }
  }
});

test('top: the notch at the top centre of the work area (as before R7)', () => {
  const area = ARRANGEMENTS.ownerPc.displays[1].workArea; // x 48..1920 (taskbar on the left)
  const at = P.topPlace(area, SIZE);
  assert.deepEqual(at, { x: Math.round(48 + (1872 - SIZE.width) / 2), y: 0, anchor: 'top', align: 'center' });
});

// A 1366x768 laptop at 125 % (1093x614 DIP, taskbar 40 DIP: work area 574 DIP, shorter than the
// 650 DIP window) beside a 1920x1080 monitor at 100 %. Built here, not measured on a real laptop.
const SHORT = [
  { id: 11, scaleFactor: 1.25, bounds: { x: 0, y: 0, width: 1093, height: 614 }, workArea: { x: 0, y: 0, width: 1093, height: 574 } },
  { id: 12, scaleFactor: 1, bounds: { x: 1093, y: 0, width: 1920, height: 1080 }, workArea: { x: 1093, y: 0, width: 1920, height: 1040 } },
];
const rectInside = (r, area) => r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height;

test('short screen: the card stays on the work area in every place, though the window is taller than it', () => {
  const [laptop, monitor] = SHORT;
  const area = laptop.workArea;
  for (const cursor of pointsOn(laptop)) {
    assert.equal(P.displayAt(SHORT, cursor).id, 11);
    const at = P.besidePlace({ area, box: SIZE, cursor, card: CARD });
    const win = { x: at.x, y: at.y, ...SIZE };
    const slim = P.cardRect(win, at, CARD, P.SLIM);
    const open = P.cardRect(win, at, CARD);
    assert.ok(rectInside(slim, area), `${JSON.stringify(cursor)}: slim card ${JSON.stringify(slim)} off the work area`);
    assert.ok(rectInside(open, area), `${JSON.stringify(cursor)}: open card ${JSON.stringify(open)} off the work area`);
    assert.equal(P.contains(open, cursor), false, `${JSON.stringify(cursor)}: the card covers the pointer`);
    assert.ok(win.x >= area.x && win.x + win.width <= area.x + area.width, 'sideways it still fits the screen');
  }
  const top = P.topPlace(area, SIZE);
  assert.deepEqual({ y: top.y, anchor: top.anchor }, { y: 0, anchor: 'top' }, 'the notch stays at the top edge, not 76 DIP above it');
  assert.ok(rectInside(P.cardRect({ ...top, ...SIZE }, top, CARD, P.SLIM), area));
  assert.ok(rectInside(P.cardRect({ ...top, ...SIZE }, top, CARD), area));
  const corner = P.cornerPlace(area, SIZE);
  const cornerCard = P.cardRect({ ...corner, ...SIZE }, corner, CARD);
  assert.ok(rectInside(cornerCard, area));
  assert.equal(cornerCard.y + cornerCard.height, area.y + area.height - P.CORNER_MARGIN, 'the corner card keeps its margin');
  // The tall monitor next to it is unchanged: the window still lies wholly inside it.
  const onMonitor = P.cornerPlace(monitor.workArea, SIZE);
  assert.ok(inside(onMonitor, monitor.workArea));
});

test('clampToArea: a box that fits is moved inside; a box larger than the area lines up with the card\'s edge', () => {
  const area = { x: 100, y: 50, width: 500, height: 400 };
  assert.deepEqual(P.clampToArea(-20, 900, { width: 200, height: 100 }, area), { x: 100, y: 350 });
  const tall = { width: 200, height: 480 };
  assert.deepEqual(P.clampToArea(300, 200, tall, area, { anchor: 'top', align: 'start' }), { x: 300, y: 50 });
  assert.deepEqual(P.clampToArea(300, -300, tall, area, { anchor: 'bottom', align: 'start' }), { x: 300, y: 50 + 400 - 480 });
  const wide = { width: 600, height: 100 };
  assert.deepEqual(P.clampToArea(0, 60, wide, area, { anchor: 'top', align: 'start' }), { x: 100, y: 60 });
  assert.deepEqual(P.clampToArea(0, 60, wide, area, { anchor: 'top', align: 'end' }), { x: 0, y: 60 });
  assert.deepEqual(P.clampToArea(0, 60, wide, area, { anchor: 'top', align: 'center' }), { x: 50, y: 60 });
});

test('follow: the card stays while the pointer is within REACH of it, and sets off beyond', () => {
  const win = { x: 1000, y: 300, ...SIZE };
  const place = { anchor: 'top', align: 'start' };
  const card = P.cardRect(win, place, CARD);
  assert.equal(P.shouldFollow({ win, place, card: CARD, cursor: { x: card.x - 20, y: card.y - 20 } }), false);
  assert.equal(P.shouldFollow({ win, place, card: CARD, cursor: { x: card.x + 10, y: card.y + 10 } }), false, 'on the card');
  assert.equal(P.shouldFollow({ win, place, card: CARD, cursor: { x: card.x - P.REACH + 1, y: card.y } }), false, 'reaching for it');
  assert.equal(P.shouldFollow({ win, place, card: CARD, cursor: { x: card.x - P.REACH - 1, y: card.y } }), true);
  assert.equal(P.shouldFollow({ win, place, card: CARD, cursor: { x: card.x + card.width + 300, y: card.y } }), true);
});

test('easeToward: moves part of the way each step, lands exactly, never overshoots, and never stalls', () => {
  const to = { x: 1200, y: 80 };
  let at = { x: 100, y: 700 };
  const first = P.easeToward(at, to, 33);
  assert.ok(first.x > at.x && first.x < to.x && first.y < at.y && first.y > to.y, 'part of the way');
  let steps = 0;
  while ((at.x !== to.x || at.y !== to.y) && steps < 400) {
    const next = P.easeToward(at, to, 33);
    assert.ok(next.x >= at.x && next.x <= to.x && next.y <= at.y && next.y >= to.y, 'no overshoot');
    assert.ok(next.x !== at.x || next.y !== at.y, 'no stall');
    at = next;
    steps += 1;
  }
  assert.deepEqual(at, to);
  assert.ok(steps < 80, `${steps} steps of 33 ms`);
  assert.deepEqual(P.easeToward({ x: 5, y: 5 }, { x: 6, y: 4 }, 33), { x: 6, y: 4 });
  assert.deepEqual(P.easeToward({ x: 5, y: 5 }, { x: 9, y: 5 }, 0), { x: 6, y: 5 }, 'a zero step still moves a pixel');
});
