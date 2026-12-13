import { describe, expect, it } from 'vitest';
import { samePlace, type Place } from './Hud';

const base: Place = { w: 1280, h: 820, cx: 640, cy: 340, r: 200, tags: [{ x: 700, y: 300, on: 1 }] };

describe('HUD place: no re-render when the orb has not moved', () => {
  it('the same place, to the half pixel, is the same', () => {
    expect(samePlace(base, { ...base, cx: 640.3, tags: [{ x: 700.2, y: 300, on: 1 }] })).toBe(true);
  });

  it('a move, a resize, a new tag or a tag turning on is a change', () => {
    expect(samePlace(base, { ...base, cx: 641 })).toBe(false);
    expect(samePlace(base, { ...base, w: 1000 })).toBe(false);
    expect(samePlace(base, { ...base, r: 210 })).toBe(false);
    expect(samePlace(base, { ...base, tags: [] })).toBe(false);
    expect(samePlace(base, { ...base, tags: [{ x: 700, y: 300, on: 0.5 }] })).toBe(false);
  });
});
