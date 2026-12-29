import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearAccent } from '../theme';
import { changeLook } from './look';
import type { ToolContext } from './types';

const NOW = new Date('2026-12-19T10:00:00').getTime();
const ctx = { ipc: {} as ToolContext['ipc'], fetchImpl: async () => new Response(), now: () => NOW } as ToolContext;
const run = (args: Record<string, unknown>) => changeLook.run(args, ctx);
const root = () => document.documentElement;

afterEach(() => {
  clearAccent();
  localStorage.clear();
  delete root().dataset.theme;
});

describe('change_look', () => {
  it('accent: shows the colour and says until when', async () => {
    const res = await run({ action: 'accent', color: 'red', minutes: 30 });
    expect(res.ok).toBe(true);
    expect(res.text).toContain('#ff3b30');
    expect(res.text).toContain('10:30');
    expect(res.summary).toBe('Accent #ff3b30');
    expect(root().dataset.accent).toBe('255,59,48');
  });

  it('accent: an unreadable colour is refused, nothing changes', async () => {
    const res = await run({ action: 'accent', color: 'the colour of sadness' });
    expect(res.ok).toBe(false);
    expect(root().dataset.accent).toBeUndefined();
  });

  it('theme: only the four themes; it is saved', async () => {
    expect((await run({ action: 'theme', theme: 'hacker' })).ok).toBe(true);
    expect(root().dataset.theme).toBe('hacker');
    expect(localStorage.getItem('jarvis_hud_theme')).toBe('hacker');
    expect((await run({ action: 'theme', theme: 'neon' })).ok).toBe(false);
  });

  it('reset and status', async () => {
    await run({ action: 'accent', color: 'teal' });
    expect((await run({ action: 'status' })).text).toMatch(/Accent: #/);
    const reset = await run({ action: 'reset' });
    expect(reset.text).toContain('accent is gone');
    expect(root().dataset.accent).toBeUndefined();
    expect((await run({ action: 'status' })).text).toContain('No accent');
    expect((await run({ action: 'reset' })).text).toContain('There was no accent');
  });

  it('an unknown action fails', async () => {
    expect((await run({ action: 'sparkle' })).ok).toBe(false);
  });
});

describe('change_look effect', () => {
  it('plays one effect and clears it after a moment', async () => {
    vi.useFakeTimers();
    try {
      const res = await run({ action: 'effect', effect: 'glitch' });
      expect(res.ok).toBe(true);
      expect(root().dataset.fx).toBe('glitch');
      vi.advanceTimersByTime(1000);
      expect(root().dataset.fx).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an unknown effect', async () => {
    const res = await run({ action: 'effect', effect: 'explode' });
    expect(res.ok).toBe(false);
    expect(root().dataset.fx).toBeUndefined();
  });
});
