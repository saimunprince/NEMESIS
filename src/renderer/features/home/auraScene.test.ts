import { describe, expect, it } from 'vitest';
import { AURA_POINTS, auraPointSize, sphereDirections } from './auraScene';

describe('the aura cloud', () => {
  it('spreads its points over the whole sphere, each on its surface', () => {
    const n = 2000;
    const d = sphereDirections(n);
    let top = 0;
    let sumX = 0;
    for (let i = 0; i < n; i++) {
      const [x, y, z] = [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]];
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
      if (y > 0) top++;
      sumX += x;
    }
    // As many above the equator as below, and no side heavier than another.
    expect(top).toBe(n / 2);
    expect(Math.abs(sumX / n)).toBeLessThan(0.01);
  });

  it('draws fewer points larger, so a lighter quality still reads as one surface', () => {
    expect(auraPointSize(AURA_POINTS.lightweight)).toBeGreaterThan(auraPointSize(AURA_POINTS.cinematic));
    expect(auraPointSize(AURA_POINTS.compact, true)).toBeGreaterThan(auraPointSize(AURA_POINTS.compact));
  });

  it('has fewer points for a lighter quality', () => {
    expect(AURA_POINTS.cinematic).toBeGreaterThan(AURA_POINTS.balanced);
    expect(AURA_POINTS.balanced).toBeGreaterThan(AURA_POINTS.lightweight);
  });
});
