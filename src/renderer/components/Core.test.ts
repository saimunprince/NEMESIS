import { describe, expect, it } from 'vitest';
import { REST_AFTER_BUILD_MS, UNFOCUSED_ACTIVE_FPS, UNFOCUSED_CALM_FPS, frameInterval, makeParticles, modeOf, orbShouldRest } from './Core';
import { CORE_STATES, type CoreState } from '../state/coreState';
import { BUDGETS, qualityFor } from '../services/quality';

describe('core frame rate', () => {
  const calm: CoreState[] = ['idle', 'offline', 'error', 'approval'];
  const active = CORE_STATES.filter((s) => !calm.includes(s));

  it('draws every frame while something is happening and the window is in front', () => {
    for (const s of active) expect(frameInterval(s, true, BUDGETS.balanced)).toBe(0);
  });

  it('keeps drawing every frame at rest on the upper levels, so the orb moves smoothly', () => {
    for (const s of calm) expect(frameInterval(s, true, BUDGETS.balanced)).toBe(0);
    for (const s of calm) expect(frameInterval(s, true, BUDGETS.cinematic)).toBe(0);
  });

  it('slows down further when the window is not in front, and never stops an active state', () => {
    for (const s of calm) expect(frameInterval(s, false, BUDGETS.cinematic)).toBeCloseTo(1000 / UNFOCUSED_CALM_FPS);
    for (const s of active) expect(frameInterval(s, false, BUDGETS.cinematic)).toBeCloseTo(1000 / UNFOCUSED_ACTIVE_FPS);
  });

  it('lightweight caps every state', () => {
    for (const s of active) expect(frameInterval(s, true, BUDGETS.lightweight)).toBeCloseTo(1000 / BUDGETS.lightweight.activeFps);
    for (const s of calm) expect(frameInterval(s, true, BUDGETS.lightweight)).toBeCloseTo(1000 / BUDGETS.lightweight.calmFps);
  });
});

describe('the orb rests only when it cannot be seen', () => {
  const calm: CoreState[] = ['idle', 'offline', 'error', 'approval'];
  const active = CORE_STATES.filter((s) => !calm.includes(s));
  const later = REST_AFTER_BUILD_MS + 1;

  it('a calm orb rests under a page that covers the home', () => {
    for (const state of calm) expect(orbShouldRest({ state, covered: true, sinceBuildMs: later })).toBe(true);
  });

  it('it is always in motion while it can be seen: focus plays no part', () => {
    for (const state of CORE_STATES) expect(orbShouldRest({ state, covered: false, sinceBuildMs: later * 1000 })).toBe(false);
  });

  it('an active state never rests, covered or not', () => {
    for (const state of active) expect(orbShouldRest({ state, covered: true, sinceBuildMs: later })).toBe(false);
  });

  it('not while it is still being built', () => {
    expect(orbShouldRest({ state: 'idle', covered: true, sinceBuildMs: REST_AFTER_BUILD_MS - 1 })).toBe(false);
  });
});

describe('core looks', () => {
  it('has a look for every state, and the states the user must notice differ in colour', () => {
    for (const s of CORE_STATES) expect(modeOf(s).hue).toHaveLength(3);
    const hue = (s: CoreState) => modeOf(s).hue.join(',');
    expect(new Set([hue('idle'), hue('approval'), hue('error'), hue('completed'), hue('offline'), hue('vision')]).size).toBe(6);
  });

  it('keeps the particle count inside the quality budget and the same on every start', () => {
    for (const q of ['cinematic', 'balanced', 'lightweight'] as const) expect(makeParticles(BUDGETS[q].particles)).toHaveLength(BUDGETS[q].particles);
    expect(makeParticles(5)).toEqual(makeParticles(5));
    expect(BUDGETS.lightweight.particles).toBeLessThan(BUDGETS.balanced.particles);
    expect(BUDGETS.lightweight.glow).toBe(0);
  });
});

describe('quality for a PC', () => {
  it('picks from the hardware and takes the middle when it does not know', () => {
    expect(qualityFor({ cores: 4, memoryGb: 8 })).toBe('lightweight');
    expect(qualityFor({ cores: 16, memoryGb: 4 })).toBe('lightweight');
    expect(qualityFor({ cores: 16, memoryGb: 8 })).toBe('cinematic');
    expect(qualityFor({ cores: 6, memoryGb: 8 })).toBe('balanced');
    expect(qualityFor({})).toBe('balanced');
  });
});
