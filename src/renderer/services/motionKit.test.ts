import { afterEach, describe, expect, it, vi } from 'vitest';
import { PANEL_CUE, Spring, ease, easeOut, knock, mix, runMotion, sat, seat } from './motionKit';
import { setMotionPreference } from './motion';

describe('motion kit curves', () => {
  it('clamps and mixes', () => {
    expect(sat(-1)).toBe(0);
    expect(sat(2)).toBe(1);
    expect(mix(10, 20, 0.25)).toBe(12.5);
  });

  it('ease and easeOut run from 0 to 1 and stay inside', () => {
    for (const f of [ease, easeOut]) {
      expect(f(-1)).toBe(0);
      expect(f(0)).toBe(0);
      expect(f(1)).toBe(1);
      expect(f(3)).toBe(1);
      let last = 0;
      for (let t = 0; t <= 1; t += 0.05) {
        expect(f(t)).toBeGreaterThanOrEqual(last);
        last = f(t);
      }
    }
    expect(ease(0.5)).toBeCloseTo(0.5, 6);
    expect(easeOut(0.5)).toBeCloseTo(0.9375, 6);
  });

  it('seat is 0 before the part starts, 1 from its stop on, and still moving when it arrives', () => {
    expect(seat(0, PANEL_CUE.lock, PANEL_CUE.lock)).toBe(0);
    expect(seat(PANEL_CUE.lock, PANEL_CUE.lock, PANEL_CUE.lock)).toBeCloseTo(1, 6);
    expect(seat(5, PANEL_CUE.lock, PANEL_CUE.lock)).toBeCloseTo(1, 6);
    // Arrives at speed: the last tenth of the travel still covers real distance.
    expect(1 - seat(PANEL_CUE.lock * 0.9, PANEL_CUE.lock, PANEL_CUE.lock)).toBeGreaterThan(0.05);
  });

  it('knock rings for half a second after the hit and is silent outside it', () => {
    expect(knock(0.1, 0.28)).toBe(0);
    expect(knock(0.28, 0.28)).toBeCloseTo(0, 6);
    expect(Math.abs(knock(0.29, 0.28))).toBeGreaterThan(0.5);
    expect(Math.abs(knock(0.7, 0.28))).toBeLessThan(0.001);
    expect(knock(0.79, 0.28)).toBe(0);
  });
});

describe('Spring', () => {
  it('reaches its target and reports still', () => {
    const s = new Spring(0, 13, 0.88);
    s.to = 100;
    expect(s.still).toBe(false);
    for (let i = 0; i < 240 && !s.still; i += 1) s.step(1 / 60);
    expect(s.still).toBe(true);
    expect(s.value).toBe(100);
    expect(s.velocity).toBe(0);
  });

  it('survives one very long frame', () => {
    const s = new Spring(0, 14, 0.8);
    s.to = 1;
    s.step(0.1);
    expect(Number.isFinite(s.value)).toBe(true);
    expect(Math.abs(s.value)).toBeLessThan(2);
  });

  it('jump lands at once', () => {
    const s = new Spring(0);
    s.to = 5;
    s.step(0.016);
    s.jump(9);
    expect([s.value, s.to, s.velocity]).toEqual([9, 9, 0]);
    expect(s.still).toBe(true);
  });
});

describe('runMotion', () => {
  afterEach(() => {
    setMotionPreference(false);
    vi.unstubAllGlobals();
  });

  it('under reduced motion calls the frame once, already settled', () => {
    setMotionPreference(true);
    const frame = vi.fn(() => true);
    runMotion(frame, 7)();
    expect(frame).toHaveBeenCalledTimes(1);
    expect(frame).toHaveBeenCalledWith(7, 7);
  });

  it('runs until the frame says stop, and can be stopped from outside', () => {
    let queued: ((now: number) => void) | null = null;
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      queued = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const seen: number[] = [];
    const stop = runMotion((t) => {
      seen.push(Math.round(t * 1000));
      return seen.length < 3;
    });
    for (const now of [1000, 1016, 1032, 1048]) {
      const cb = queued as ((now: number) => void) | null;
      queued = null;
      cb?.(now);
    }
    expect(seen).toEqual([0, 16, 32]);
    stop();
    expect(cancel).not.toHaveBeenCalled();

    const stop2 = runMotion(() => true);
    stop2();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
