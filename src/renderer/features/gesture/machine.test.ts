import { describe, expect, it } from 'vitest';
import { ARM_MS, GestureMachine, LOST_MS, WHEEL, YIELD_COOLDOWN_MS, readPose, type Cmd, type Pt } from './machine';

type Look = 'open' | 'fist' | 'two' | 'pinch' | 'pinchMiddle' | 'twoPinch';

/** A made-up hand of 21 points around (cx, cy), in a square picture, fingers pointing up. */
function hand(cx: number, cy: number, look: Look = 'open'): Pt[] {
  const p: Pt[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy }));
  p[0] = { x: cx, y: cy + 0.07 };
  const thumbTip = { x: cx - 0.1, y: cy - 0.02 };
  p[1] = { x: cx - 0.04, y: cy + 0.04 };
  p[2] = { x: cx - 0.07, y: cy + 0.02 };
  p[3] = { x: cx - 0.09, y: cy };
  p[4] = thumbTip;
  const straight: Record<Look, boolean[]> = {
    open: [true, true, true, true],
    fist: [false, false, false, false],
    two: [true, true, false, false],
    pinch: [false, true, true, true],
    pinchMiddle: [true, false, true, true],
    twoPinch: [false, true, false, false],
  };
  [-0.04, 0, 0.04, 0.08].forEach((dx, f) => {
    const base = 5 + f * 4;
    const mx = cx + dx;
    const my = cy - 0.05;
    p[base] = { x: mx, y: my };
    if (straight[look][f]) {
      p[base + 1] = { x: mx, y: my - 0.05 };
      p[base + 2] = { x: mx, y: my - 0.08 };
      p[base + 3] = { x: mx, y: my - 0.11 };
    } else {
      p[base + 1] = { x: mx, y: my - 0.04 };
      p[base + 2] = { x: mx, y: my - 0.02 };
      p[base + 3] = { x: mx, y: my + 0.01 };
    }
  });
  if (look === 'pinch' || look === 'twoPinch') p[8] = { x: thumbTip.x + 0.005, y: thumbTip.y };
  if (look === 'pinchMiddle') p[12] = { x: thumbTip.x + 0.005, y: thumbTip.y };
  return p;
}

class Rig {
  m = new GestureMachine({ reach: 'medium', naturalScroll: false }, 1, { x: 0.5, y: 0.5 });
  now = 1000;
  log: Cmd[] = [];
  /** Feeds the same frame for `ms`, 30 times a second; returns the commands of that stretch. */
  hold(h: Pt[] | null, ms: number): Cmd[] {
    const got: Cmd[] = [];
    for (let t = 0; t < ms; t += 33) {
      this.now += 33;
      got.push(...this.m.step(h, this.now, 1));
    }
    this.log.push(...got);
    return got;
  }
  /** Moves the hand in small steps from one place to another. */
  glide(from: Pt, to: Pt, look: Look, ms = 600): Cmd[] {
    const got: Cmd[] = [];
    const n = Math.ceil(ms / 33);
    for (let i = 1; i <= n; i += 1) {
      this.now += 33;
      got.push(...this.m.step(hand(from.x + ((to.x - from.x) * i) / n, from.y + ((to.y - from.y) * i) / n, look), this.now, 1));
    }
    this.log.push(...got);
    return got;
  }
  take(): void {
    this.hold(hand(0.5, 0.5), ARM_MS + 100);
  }
  get mode() {
    return this.m.snapshot(this.now).mode;
  }
}
const kinds = (cmds: Cmd[]) => cmds.map((c) => c.t);
const lastTarget = (cmds: Cmd[]) => [...cmds].reverse().find((c): c is Extract<Cmd, { t: 'target' }> => c.t === 'target');

describe('reading a hand', () => {
  it('tells the shapes apart', () => {
    expect(readPose(hand(0.5, 0.5, 'open'), 1)?.shape).toBe('open');
    expect(readPose(hand(0.5, 0.5, 'fist'), 1)?.shape).toBe('fist');
    expect(readPose(hand(0.5, 0.5, 'two'), 1)?.shape).toBe('two');
    expect(readPose(hand(0.5, 0.5, 'pinch'), 1)?.shape).toBe('point');
  });

  it('measures the pinch in palm lengths, so distance from the camera does not matter', () => {
    const open = readPose(hand(0.5, 0.5, 'open'), 1);
    const pinched = readPose(hand(0.5, 0.5, 'pinch'), 1);
    expect(open && open.pinchIndex).toBeGreaterThan(1);
    expect(pinched && pinched.pinchIndex).toBeLessThan(0.1);
    expect(pinched && pinched.pinchMiddle).toBeGreaterThan(0.6);
  });

  it('answers nothing for a hand it cannot read', () => {
    expect(readPose([], 1)).toBeNull();
    expect(readPose(Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 })), 1)).toBeNull();
  });
});

describe('taking and giving back control', () => {
  it('takes control only after an open hand has been held still', () => {
    const r = new Rig();
    const early = r.hold(hand(0.5, 0.5), ARM_MS - 150);
    expect(kinds(early)).toEqual(['arm']);
    expect(r.mode).toBe('arming');
    const then = r.hold(hand(0.5, 0.5), 300);
    expect(kinds(then)).toEqual(['engage']);
    expect(then[0]).toEqual({ t: 'engage', on: true });
    expect(r.mode).toBe('hover');
  });

  it('does not take control from a moving hand, a fist or two fingers', () => {
    const r = new Rig();
    r.glide({ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }, 'open', 1500);
    r.hold(hand(0.5, 0.5, 'fist'), 1200);
    r.hold(hand(0.5, 0.5, 'two'), 1200);
    expect(r.log.some((c) => c.t === 'engage')).toBe(false);
  });

  it('lets go when the hand is lowered', () => {
    const r = new Rig();
    r.take();
    const gone = r.hold(null, LOST_MS + 100);
    expect(gone).toEqual([{ t: 'engage', on: false }]);
    expect(r.mode).toBe('none');
  });

  it('lets a held button go before it gives control back', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'pinch'), 100);
    const gone = r.hold(null, LOST_MS + 100);
    expect(gone).toEqual([{ t: 'up', button: 'left' }, { t: 'engage', on: false }]);
  });

  it('gives way to the real mouse and waits before taking control again', () => {
    const r = new Rig();
    r.take();
    r.m.yield(r.now);
    const soon = r.hold(hand(0.5, 0.5), YIELD_COOLDOWN_MS - 200);
    expect(soon).toEqual([{ t: 'engage', on: false }]);
    expect(r.mode).toBe('none');
    const later = r.hold(hand(0.5, 0.5), ARM_MS + 400);
    expect(later.some((c) => c.t === 'engage' && c.on)).toBe(true);
  });
});

describe('the pointer', () => {
  it('follows the palm, mirrored left to right', () => {
    const r = new Rig();
    r.take();
    // The hand moves left in the camera picture = to its owner's right.
    const right = lastTarget(r.glide({ x: 0.5, y: 0.5 }, { x: 0.4, y: 0.5 }, 'open'));
    expect(right && right.x).toBeGreaterThan(0.6);
    expect(right && Math.abs(right.y - 0.5)).toBeLessThan(0.02);
    const down = lastTarget(r.glide({ x: 0.4, y: 0.5 }, { x: 0.4, y: 0.6 }, 'open'));
    expect(down && down.y).toBeGreaterThan(0.6);
  });

  it('never leaves the screen', () => {
    const r = new Rig();
    r.take();
    const cmds = r.glide({ x: 0.5, y: 0.5 }, { x: 0.05, y: 0.05 }, 'open', 900);
    for (const c of cmds) if (c.t === 'target') {
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.x).toBeLessThanOrEqual(1);
      expect(c.y).toBeGreaterThanOrEqual(0);
    }
    expect(lastTarget(cmds)).toMatchObject({ x: 1, y: 0 });
  });

  it('moves farther for the same hand travel when reach is small', () => {
    const travel = (reach: 'small' | 'large') => {
      const r = new Rig();
      r.m.setPrefs({ reach, naturalScroll: false });
      r.take();
      const t = lastTarget(r.glide({ x: 0.5, y: 0.5 }, { x: 0.45, y: 0.5 }, 'open'));
      return (t?.x ?? 0.5) - 0.5;
    };
    expect(travel('small')).toBeGreaterThan(travel('large') * 1.5);
  });

  it('starts from where the main process says the pointer is', () => {
    const r = new Rig();
    r.m.setCursor(0.1, 0.9, 1);
    r.take();
    const t = lastTarget(r.glide({ x: 0.5, y: 0.5 }, { x: 0.49, y: 0.5 }, 'open', 200));
    expect(t && t.x).toBeGreaterThan(0.1);
    expect(t && t.x).toBeLessThan(0.2);
    expect(t && t.y).toBeCloseTo(0.9, 1);
  });
});

describe('clicks', () => {
  it('thumb and index pinch = left button down, release = up', () => {
    const r = new Rig();
    r.take();
    const down = r.hold(hand(0.5, 0.5, 'pinch'), 100);
    expect(down).toEqual([{ t: 'down', button: 'left', x: 0.5, y: 0.5 }]);
    expect(r.mode).toBe('press');
    const up = r.hold(hand(0.5, 0.5), 100);
    expect(up).toEqual([{ t: 'up', button: 'left' }]);
    expect(r.mode).toBe('hover');
  });

  it('a pinch that barely moves is a click, not a drag', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'pinch'), 100);
    const held = r.glide({ x: 0.5, y: 0.5 }, { x: 0.508, y: 0.505 }, 'pinch', 300);
    expect(held).toEqual([]);
  });

  it('a pinch that travels drags', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'pinch'), 100);
    const drag = r.glide({ x: 0.5, y: 0.5 }, { x: 0.35, y: 0.5 }, 'pinch', 600);
    expect(drag.length).toBeGreaterThan(3);
    expect(drag.every((c) => c.t === 'target')).toBe(true);
    expect(r.hold(hand(0.35, 0.5), 100)[0]).toEqual({ t: 'up', button: 'left' });
  });

  it('thumb and middle pinch = right button, and the pointer stays put', () => {
    const r = new Rig();
    r.take();
    const down = r.hold(hand(0.5, 0.5, 'pinchMiddle'), 100);
    expect(down).toEqual([{ t: 'down', button: 'right', x: 0.5, y: 0.5 }]);
    expect(r.mode).toBe('right');
    expect(r.glide({ x: 0.5, y: 0.5 }, { x: 0.4, y: 0.5 }, 'pinchMiddle', 300)).toEqual([]);
    expect(r.hold(hand(0.4, 0.5), 100)[0]).toEqual({ t: 'up', button: 'right' });
  });

  it('closing the hand into a fist does not click', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'fist'), 400);
    expect(r.log.some((c) => c.t === 'down')).toBe(false);
  });
});

describe('scrolling', () => {
  const scrolled = (cmds: Cmd[]) => cmds.reduce((s, c) => (c.t === 'scroll' ? s + c.dy : s), 0);

  it('a fist moved up turns the wheel up, moved down turns it down', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'fist'), 300);
    expect(r.mode).toBe('scroll');
    expect(scrolled(r.glide({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.3 }, 'fist'))).toBeGreaterThan(3);
    expect(scrolled(r.glide({ x: 0.5, y: 0.3 }, { x: 0.5, y: 0.5 }, 'fist'))).toBeLessThan(-3);
  });

  it('natural scrolling turns the direction round', () => {
    const r = new Rig();
    r.m.setPrefs({ reach: 'medium', naturalScroll: true });
    r.take();
    r.hold(hand(0.5, 0.5, 'fist'), 300);
    expect(scrolled(r.glide({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.3 }, 'fist'))).toBeLessThan(-3);
  });

  it('the pointer does not move while scrolling, and a still fist scrolls nothing', () => {
    const r = new Rig();
    r.take();
    const cmds = [...r.hold(hand(0.5, 0.5, 'fist'), 600), ...r.glide({ x: 0.5, y: 0.5 }, { x: 0.3, y: 0.3 }, 'fist')];
    expect(cmds.some((c) => c.t === 'target')).toBe(false);
    r.hold(hand(0.3, 0.3, 'fist'), 500); // the smoothing catches up with the hand
    expect(r.hold(hand(0.3, 0.3, 'fist'), 600).filter((c) => c.t === 'scroll')).toEqual([]);
  });
});

describe('the command wheel', () => {
  /** Opens the wheel, points the fingertip `turn` eighths clockwise from up, then pinches. */
  function pick(r: Rig, turn: number): Cmd[] {
    r.hold(hand(0.5, 0.5, 'two'), 300);
    const a = (turn * Math.PI) / 4;
    // The whole hand moves that way. Mirrored: its owner's right is left in the picture.
    const at = { x: 0.5 - Math.sin(a) * 0.09, y: 0.5 - Math.cos(a) * 0.09 };
    r.hold(hand(at.x, at.y, 'two'), 200);
    return r.hold(hand(at.x, at.y, 'twoPinch'), 150);
  }

  it('opens with two fingers up and shows what the finger points at', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'two'), 300);
    expect(r.mode).toBe('wheel');
    expect(r.m.snapshot(r.now).wheel).toBe(-1);
    r.hold(hand(0.5, 0.41, 'two'), 200);
    expect(r.m.snapshot(r.now).wheel).toBe(0);
  });

  it.each(WHEEL.map((id, i) => [i, id] as const).filter(([, id]) => id !== 'volume'))('item %i fires "%s" once', (turn, id) => {
    const r = new Rig();
    r.take();
    const fired = pick(r, turn);
    expect(fired).toEqual([{ t: 'action', id }]);
    expect(r.m.snapshot(r.now).action).toBe(id);
    // Holding the pinch does not fire it again.
    const a = (turn * Math.PI) / 4;
    expect(r.hold(hand(0.5 - Math.sin(a) * 0.09, 0.5 - Math.cos(a) * 0.09, 'twoPinch'), 500)).toEqual([]);
  });

  it('a pinch with nothing pointed at does nothing', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'two'), 300);
    expect(r.hold(hand(0.5, 0.5, 'twoPinch'), 300)).toEqual([]);
  });

  it('volume: pinch, then slide up for louder and down for quieter', () => {
    const r = new Rig();
    r.take();
    expect(pick(r, 3)).toEqual([]);
    expect(r.mode).toBe('volume');
    const from = { x: 0.5 - Math.sin((3 * Math.PI) / 4) * 0.09, y: 0.5 - Math.cos((3 * Math.PI) / 4) * 0.09 };
    const up = r.glide(from, { x: from.x, y: from.y - 0.15 }, 'twoPinch');
    expect(up.length).toBeGreaterThanOrEqual(3);
    expect(up.every((c) => c.t === 'action' && c.id === 'vol_up')).toBe(true);
    const down = r.glide({ x: from.x, y: from.y - 0.15 }, from, 'twoPinch');
    expect(down.every((c) => c.t === 'action' && c.id === 'vol_down')).toBe(true);
    expect(down.length).toBeGreaterThanOrEqual(3);
    r.hold(hand(from.x, from.y, 'two'), 100);
    expect(r.mode).toBe('wheel');
  });

  it('an open hand closes the wheel without doing anything', () => {
    const r = new Rig();
    r.take();
    r.hold(hand(0.5, 0.5, 'two'), 300);
    r.hold(hand(0.5, 0.41, 'two'), 200);
    const back = r.hold(hand(0.5, 0.5), 300);
    expect(back.some((c) => c.t === 'action' || c.t === 'down')).toBe(false);
    expect(r.mode).toBe('hover');
  });
});
