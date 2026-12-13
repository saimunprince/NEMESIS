import { describe, expect, it } from 'vitest';
import { stepPace } from './orbScene';

function run(from: number, to: number, fps: number, seconds: number) {
  let pace = from;
  const seen: number[] = [];
  for (let i = 0; i < fps * seconds; i++) {
    pace = stepPace(pace, to, 1 / fps);
    seen.push(pace);
  }
  return seen;
}

describe('the orb eases to rest, it never stops at once', () => {
  it('slows step by step and reaches a full standstill within a few seconds, at 12 and at 30 frames a second', () => {
    for (const fps of [12, 30]) {
      const seen = run(1, 0, fps, 5);
      // No single frame takes away more than a fifth of the motion.
      let prev = 1;
      for (const p of seen) {
        expect(prev - p).toBeLessThanOrEqual(0.2);
        expect(p).toBeLessThanOrEqual(prev);
        prev = p;
      }
      expect(seen[Math.round(fps * 0.5)]).toBeGreaterThan(0.3);
      expect(seen.at(-1)).toBe(0);
    }
  });

  it('wakes the same way, and lands exactly on full speed', () => {
    const seen = run(0, 1, 30, 5);
    expect(seen[0]).toBeLessThan(0.1);
    expect(seen.at(-1)).toBe(1);
  });

  it('a long gap between two frames cannot overshoot', () => {
    expect(stepPace(1, 0, 10)).toBe(0);
    expect(stepPace(0.4, 1, 10)).toBe(1);
    expect(stepPace(0.5, 0.5, 1)).toBe(0.5);
  });
});
