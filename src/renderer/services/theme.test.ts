import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { THEMES, THEME_EVENT, THEME_KEY, applyTheme, currentTheme, initTheme, setTheme, shownTheme, themedPalettes, themedRgb, type OrbPalettes, type ThemeId } from './theme';

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

// The stylesheets as written (the test run does not load CSS, so they are read from disk).
const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const sheet = (name: string) => readFileSync(`${here.slice(0, here.lastIndexOf('/services/'))}/styles/${name}`, 'utf8').replace(/\r/g, '');
const themesCss = sheet('themes.css');
const appCss = sheet('app.css');

/** The variables one `selector { … }` block sets. */
function varsOf(css: string, selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(at, css.indexOf('}', at));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** What a theme ends up with: app.css, then the new variables, then its own. */
const base = { ...varsOf(appCss, ':root'), ...varsOf(themesCss, ':root') };
const varsFor = (id: ThemeId) => (id === 'default' ? base : { ...base, ...varsOf(themesCss, `:root[data-theme='${id}']`) });

const rgbOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (hex: string) => {
  const [r, g, b] = rgbOf(hex).map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const hueOf = (hex: string) => {
  const [r, g, b] = rgbOf(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const hueGap = (a: string, b: string) => {
  const d = Math.abs(hueOf(a) - hueOf(b));
  return Math.min(d, 360 - d);
};

describe('colour themes: the choice', () => {
  it('is the default until one is chosen, and ignores a value it does not know', () => {
    expect(currentTheme()).toBe('default');
    localStorage.setItem(THEME_KEY, 'neon-pink');
    expect(currentTheme()).toBe('default');
  });

  it('keeps the choice under the classic interface\'s key and puts it on the page', () => {
    const heard = vi.fn();
    window.addEventListener(THEME_EVENT, heard);
    setTheme('hacker');
    expect(localStorage.getItem(THEME_KEY)).toBe('hacker');
    expect(document.documentElement.dataset.theme).toBe('hacker');
    expect(shownTheme()).toBe('hacker');
    expect(heard).toHaveBeenCalledTimes(1);
    // The same theme again changes nothing, so nothing is redrawn.
    applyTheme('hacker');
    expect(heard).toHaveBeenCalledTimes(1);
    // The default theme is the page with no attribute at all: app.css as it is.
    setTheme('default');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(localStorage.getItem(THEME_KEY)).toBe('default');
    window.removeEventListener(THEME_EVENT, heard);
  });

  it('shows the saved theme at start-up and follows a change made in another window', () => {
    localStorage.setItem(THEME_KEY, 'danger');
    const stop = initTheme();
    expect(shownTheme()).toBe('danger');
    localStorage.setItem(THEME_KEY, 'cyberpunk');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY, newValue: 'cyberpunk' }));
    expect(shownTheme()).toBe('cyberpunk');
    // Some other key: not ours.
    localStorage.setItem(THEME_KEY, 'hacker');
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }));
    expect(shownTheme()).toBe('cyberpunk');
    stop();
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY }));
    expect(shownTheme()).toBe('cyberpunk');
  });
});

describe('colour themes: the stylesheet', () => {
  it('has the four themes of the classic menu, each with the colours its swatch shows', () => {
    expect(THEMES.map((x) => x.id)).toEqual(['default', 'hacker', 'cyberpunk', 'danger']);
    for (const theme of THEMES) {
      const v = varsFor(theme.id);
      expect([v['--nx-bg-2'], v['--nx-accent'], v['--nx-work']], theme.id).toEqual([...theme.swatch]);
    }
  });

  it('leaves the default look alone: the new r, g, b variables are app.css\'s own colours', () => {
    const app = varsOf(appCss, ':root');
    const rgb = (hex: string) => rgbOf(hex).join(', ');
    expect(base['--nx-accent-rgb']).toBe(rgb(app['--nx-accent']));
    // app.css now draws these through the r, g, b variables, whose defaults are the old literals.
    expect(app['--nx-line']).toContain('rgba(var(--nx-line-rgb),');
    expect(base['--nx-line-rgb']).toBe('150, 205, 222');
    expect(app['--nx-accent-soft']).toContain('rgba(var(--nx-accent-rgb),');
    // No rule in themes.css restyles the page when no theme is set.
    const unscoped = themesCss.split('}').filter((rule) => /\.nx-(?!theme)/.test(rule.split('{')[0]) && !rule.includes('[data-theme'));
    expect(unscoped).toEqual([]);
  });

  it('keeps each r, g, b variable equal to its colour', () => {
    for (const { id } of THEMES) {
      const v = varsFor(id);
      for (const name of ['--nx-accent', '--nx-work', '--nx-bad', '--nx-ice']) {
        // Where a theme keeps app.css's own red and ice, the r, g, b are the shades app.css already draws with.
        if (v[name] === base[name] && (name === '--nx-bad' || name === '--nx-ice')) continue;
        expect(v[`${name}-rgb`], `${id} ${name}`).toBe(rgbOf(v[name]).join(', '));
      }
    }
  });

  it('is readable in every theme (WCAG AA, 4.5:1) on the page and on a panel', () => {
    for (const { id } of THEMES) {
      const v = varsFor(id);
      for (const ground of [v['--nx-bg'], v['--nx-bg-2']]) {
        for (const name of ['--nx-text', '--nx-dim', '--nx-accent', '--nx-label', '--nx-good', '--nx-warn', '--nx-bad']) {
          expect(contrast(v[name], ground), `${id}: ${name} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      // Words on a filled button or tag.
      expect(contrast(v['--nx-accent-ink'], v['--nx-accent']), `${id}: ink on accent`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--nx-bad-ink'], v['--nx-bad']), `${id}: ink on bad`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('never lets the accent pass for an error, a live microphone or a waiting question', () => {
    for (const { id } of THEMES) {
      const v = varsFor(id);
      expect(hueGap(v['--nx-accent'], v['--nx-bad']), `${id}: accent and bad`).toBeGreaterThanOrEqual(40);
      expect(hueGap(v['--nx-accent'], v['--nx-warn']), `${id}: accent and warn`).toBeGreaterThanOrEqual(35);
      expect(hueGap(v['--nx-bad'], v['--nx-warn']), `${id}: bad and warn`).toBeGreaterThanOrEqual(35);
    }
  });
});

describe('colour themes: what is drawn on a canvas', () => {
  const orb: OrbPalettes = {
    offline: [0x00b4d8, 0x007ca8, 0x044a66, 0x032c3c, 0x7fdcf5],
    starting: [0x5fd4f5, 0x2aa8d8, 0x125a78, 0x0a3346, 0xbfeeff],
    idle: [0x00d9ff, 0x0094c8, 0x045a7c, 0x033548, 0x8ceaff],
    listening: [0x4fdcff, 0x14aee0, 0x0a6890, 0x053c54, 0xb8f0ff],
    transcribing: [0x7ae6ff, 0x26c2f4, 0x0d7aa6, 0x064562, 0xd8f8ff],
    thinking: [0x3aa8ff, 0x0088ff, 0x0a4c9a, 0x062a5a, 0x9fe2ff],
    speaking: [0x33e4ff, 0x00b8f0, 0x05688c, 0x033a50, 0xc8f6ff],
    completed: [0x39ffb6, 0x16c98a, 0x0a6e50, 0x053d2c, 0xb8ffe4],
    memory: [0x5cffd0, 0x00c8c8, 0x06706e, 0x033f40, 0xc8fff0],
    tool: [0x4fb4ff, 0x0088ff, 0x0a52b0, 0x062c66, 0xd0ecff],
    vision: [0x7aa8ff, 0x3a6cff, 0x1a3aa8, 0x0c1f60, 0xdce6ff],
    approval: [0xffb347, 0xd88420, 0x7a4a10, 0x452808, 0xffe0b0],
    error: [0xff3b5c, 0xc8203e, 0x701426, 0x3e0a15, 0xff9aac],
  };
  const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

  it('gives the default theme the scene\'s own colours, untouched', () => {
    expect(themedPalettes(orb, 'default')).toBe(orb);
    expect(themedRgb([0, 217, 255], 'idle', 'default')).toEqual([0, 217, 255]);
  });

  it('turns the resting orb to the theme\'s accent', () => {
    for (const theme of THEMES.filter((x) => x.id !== 'default')) {
      const made = themedPalettes(orb, theme.id);
      expect(hueGap(hex(made.idle[0]), theme.swatch[1]), theme.id).toBeLessThan(8);
      expect(hueGap(hex(made.thinking[0]), theme.swatch[2]), theme.id).toBeLessThan(12);
    }
  });

  it('keeps amber for a waiting question and green for done in every theme', () => {
    for (const { id } of THEMES) {
      const made = themedPalettes(orb, id);
      expect(made.approval).toEqual(orb.approval);
      expect(made.completed).toEqual(orb.completed);
    }
  });

  it('keeps the error orb unlike the resting one, also in Danger Red', () => {
    for (const { id } of THEMES) {
      const made = themedPalettes(orb, id);
      expect(hueGap(hex(made.error[0]), hex(made.idle[0])), id).toBeGreaterThanOrEqual(40);
      expect(hueGap(hex(made.error[0]), hex(made.approval[0])), id).toBeGreaterThanOrEqual(35);
    }
  });
});
