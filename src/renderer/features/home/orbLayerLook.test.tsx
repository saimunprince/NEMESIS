import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { THEME_EVENT } from '../../services/theme';
import { ACTIVE_KEY, CHARACTER_EVENT } from '../../services/persona';
import { OrbLayer } from './OrbLayer';

// The 3D scene needs a graphics card: a stand-in records which orbs the home asks for.
const factory = vi.hoisted(() => ({ made: [] as { assemble: unknown; style: string }[] }));
vi.mock('./orbFactory', () => ({
  makeOrb: (_el: HTMLElement, options: Record<string, unknown>) => {
    const style = localStorage.getItem('JARVIS_ACTIVE_CHARACTER_ID')?.startsWith('female_') ? 'aura' : 'holo';
    factory.made.push({ assemble: options.assemble, style });
    const noop = () => undefined;
    return {
      setState: noop,
      setAgents: noop,
      setMemories: noop,
      setOrbit: noop,
      setFrame: noop,
      setAssemble: noop,
      setRest: noop,
      asleep: () => false,
      dispose: noop,
      screenInfo: () => ({ x: 0, y: 0, r: 1 }),
      agentPoints: () => [],
    };
  },
}));

const quiet = () => ({ mic: 0, bot: 0 });
const built = (count: number) =>
  act(async () => {
    await vi.waitFor(() => expect(factory.made).toHaveLength(count));
  });

beforeEach(() => {
  factory.made.length = 0;
  localStorage.clear();
  delete document.documentElement.dataset.accent;
  // jsdom has no WebGL: a context stand-in lets the home choose the 3D orb.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.accent;
});

describe('the home orb and the look', () => {
  it('a new character gathers its orb anew; a new theme rebuilds it whole', async () => {
    render(<OrbLayer state="idle" levels={quiet} agents={0} memories={0} label="Idle" />);
    await built(1);
    expect(factory.made[0]).toEqual({ assemble: 1, style: 'holo' });

    act(() => {
      localStorage.setItem(ACTIVE_KEY, 'female_soulmate');
      window.dispatchEvent(new CustomEvent(CHARACTER_EVENT));
    });
    await built(2);
    expect(factory.made[1]).toEqual({ assemble: 0, style: 'aura' });

    act(() => {
      document.documentElement.dataset.accent = '255,120,40';
      window.dispatchEvent(new Event(THEME_EVENT));
    });
    await act(async () => {
      await vi.waitFor(() => expect(factory.made.length).toBeGreaterThanOrEqual(3));
    });
    // Every orb the theme change made is whole: no scatter for a new colour.
    for (const orb of factory.made.slice(2)) expect(orb).toEqual({ assemble: 1, style: 'aura' });
  });
});
