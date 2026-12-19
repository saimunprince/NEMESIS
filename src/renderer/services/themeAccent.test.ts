import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCENT_KEY,
  ACCENT_MAX_MINUTES,
  THEME_EVENT,
  THEME_KEY,
  clearAccent,
  initTheme,
  parseColour,
  readableAccent,
  savedAccent,
  setAccent,
  setTheme,
  shownAccent,
  shownLook,
  themedPalettes,
  themedRgb,
  type OrbPalettes,
} from './theme';

const root = () => document.documentElement;
const hueOf = ([r, g, b]: number[]) => {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  clearAccent();
  localStorage.clear();
  delete root().dataset.theme;
  vi.useRealTimers();
});

describe('reading a colour the model wrote', () => {
  it('takes names, hex, rgb() and hsl(), and nothing else', () => {
    expect(parseColour('red')).toEqual([255, 59, 48]);
    expect(parseColour(' Crimson ')).toEqual([220, 20, 60]);
    expect(parseColour('#0f8')).toEqual([0, 255, 136]);
    expect(parseColour('#FF2D2D')).toEqual([255, 45, 45]);
    expect(parseColour('rgb(20 200 255)')).toEqual([20, 200, 255]);
    expect(parseColour('rgba(20, 200, 255, 0.5)')).toEqual([20, 200, 255]);
    expect(parseColour('hsl(120, 100%, 50%)')).toEqual([0, 255, 0]);
    for (const bad of ['', 'blurple', '#12', 'rgb(300, 0, 0)', 'url(x)', 'red; background: url(x)', null, 42]) expect(parseColour(bad), String(bad)).toBeNull();
  });

  it('a dark or washed-out colour is brought up to one that glows on the dark page, hue kept', () => {
    const navy = readableAccent([10, 20, 70]);
    expect(Math.round(hueOf(navy))).toBe(Math.round(hueOf([10, 20, 70])));
    expect(Math.max(...navy)).toBeGreaterThan(180);
    const grey = readableAccent([60, 60, 60]);
    expect(grey[0]).toBe(grey[1]);
    expect(grey[0]).toBeGreaterThan(150);
  });
});

describe('the accent over the theme', () => {
  it('shows on the page: colour variables, a data-accent, and one theme event', () => {
    const seen = vi.fn();
    window.addEventListener(THEME_EVENT, seen);
    const shown = setAccent('red', 30, Date.now());
    window.removeEventListener(THEME_EVENT, seen);
    expect(shown?.rgb).toEqual([255, 59, 48]);
    expect(root().dataset.accent).toBe('255,59,48');
    expect(root().style.getPropertyValue('--nx-accent')).toBe('#ff3b30');
    expect(root().style.getPropertyValue('--nx-accent-rgb')).toBe('255, 59, 48');
    // Red accent: errors move to magenta, so red does not mean "wrong" too.
    expect(root().style.getPropertyValue('--nx-bad')).toBe('#ff5ce1');
    expect(seen).toHaveBeenCalledTimes(1);
    expect(shownAccent()).toEqual([255, 59, 48]);
    expect(shownLook()).toBe('default|255,59,48');
  });

  it('a non-red accent leaves the error colour alone', () => {
    setAccent('teal');
    expect(root().style.getPropertyValue('--nx-bad')).toBe('');
  });

  it('an unreadable colour changes nothing', () => {
    expect(setAccent('not a colour')).toBeNull();
    expect(root().dataset.accent).toBeUndefined();
    expect(localStorage.getItem(ACCENT_KEY)).toBeNull();
  });

  it('is kept for the other windows, with its end, and the time is clamped', () => {
    const now = 1_000_000;
    setAccent('purple', 10 ** 9, now);
    const kept = JSON.parse(localStorage.getItem(ACCENT_KEY) ?? '{}');
    expect(kept.until).toBe(now + ACCENT_MAX_MINUTES * 60_000);
    expect(savedAccent(now)?.rgb).toEqual(kept.rgb);
    expect(savedAccent(kept.until)).toBeNull();
  });

  it('reset and picking a theme both end it; the theme stays', () => {
    setTheme('hacker');
    setAccent('red');
    clearAccent();
    expect(root().dataset.accent).toBeUndefined();
    expect(root().style.getPropertyValue('--nx-accent')).toBe('');
    expect(root().dataset.theme).toBe('hacker');
    setAccent('red');
    setTheme('danger');
    expect(root().dataset.accent).toBeUndefined();
    expect(localStorage.getItem(ACCENT_KEY)).toBeNull();
    expect(localStorage.getItem(THEME_KEY)).toBe('danger');
  });

  it('ends by itself when its time is up', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T10:00:00'));
    const stop = initTheme();
    setAccent('red', 5);
    expect(root().dataset.accent).toBe('255,59,48');
    vi.advanceTimersByTime(5 * 60_000 + 100);
    expect(root().dataset.accent).toBeUndefined();
    stop();
  });

  it('another window setting or ending it is followed (storage event)', () => {
    const stop = initTheme();
    localStorage.setItem(ACCENT_KEY, JSON.stringify({ rgb: [0, 200, 120], until: Date.now() + 60_000 }));
    window.dispatchEvent(new StorageEvent('storage', { key: ACCENT_KEY }));
    expect(root().dataset.accent).toBe('0,200,120');
    localStorage.removeItem(ACCENT_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: ACCENT_KEY }));
    expect(root().dataset.accent).toBeUndefined();
    stop();
  });

  it('a hand-written or broken kept value is ignored', () => {
    for (const raw of ['{', '{"rgb":[1,2],"until":9e15}', '{"rgb":[1,2,300],"until":9e15}', '{"rgb":[1,2,3]}', '"x"']) {
      localStorage.setItem(ACCENT_KEY, raw);
      expect(savedAccent(), raw).toBeNull();
    }
  });
});

describe('canvas colours follow the accent', () => {
  it('the resting and working shades turn to its hue; amber / green / memory keep their meaning', () => {
    setAccent('#ff3b30');
    const hue = hueOf([255, 59, 48]);
    expect(Math.abs(hueOf(themedRgb([0, 217, 255], 'idle')) - hue)).toBeLessThan(3);
    expect(Math.abs(hueOf(themedRgb([0, 136, 255], 'thinking')) - (hue + 22) % 360)).toBeLessThan(3);
    expect(themedRgb([52, 227, 164], 'completed')).toEqual([52, 227, 164]);
    expect(themedRgb([255, 179, 71], 'approval')).toEqual([255, 179, 71]);
  });

  it('the orb palettes are rebuilt for it even on the default theme, and not without it', () => {
    const base = { idle: [0x00d9ff, 0x0088ff, 0x00d9ff, 0x00d9ff, 0x00d9ff] } as unknown as OrbPalettes;
    expect(themedPalettes(base, 'default')).toBe(base);
    setAccent('green');
    expect(themedPalettes(base, 'default')).not.toBe(base);
  });
});
