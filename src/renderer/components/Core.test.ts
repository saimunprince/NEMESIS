import { describe, expect, it } from 'vitest';
import { CALM_FPS, UNFOCUSED_ACTIVE_FPS, UNFOCUSED_CALM_FPS, frameInterval } from './Core';
import type { Presence } from '../state/chatMachine';

describe('core frame rate', () => {
  const active: Presence[] = ['listening', 'hearing', 'thinking', 'working', 'speaking', 'connecting'];
  const calm: Presence[] = ['ready', 'offline', 'error'];

  it('draws every frame while something is happening and the window is in front', () => {
    for (const p of active) expect(frameInterval(p, true)).toBe(0);
  });

  it('slows down when nothing is happening', () => {
    for (const p of calm) expect(frameInterval(p, true)).toBeCloseTo(1000 / CALM_FPS);
  });

  it('slows down further when the window is not in front, and never stops an active state', () => {
    for (const p of calm) expect(frameInterval(p, false)).toBeCloseTo(1000 / UNFOCUSED_CALM_FPS);
    for (const p of active) expect(frameInterval(p, false)).toBeCloseTo(1000 / UNFOCUSED_ACTIVE_FPS);
    expect(UNFOCUSED_CALM_FPS).toBeLessThan(CALM_FPS);
  });
});
