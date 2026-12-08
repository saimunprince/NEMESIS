import type { CoreState } from '../state/coreState';

/**
 * Colour themes of the interface.
 *
 * The choice is kept under the same local-storage key, with the same ids, as the classic
 * interface's Theme menu, so a theme picked in one interface is the theme of the other.
 * `html[data-theme="…"]` lets styles/themes.css swap the colour variables; the default theme sets
 * no attribute, so it is exactly the look app.css gives. Other open windows of the app (floating
 * Jarvis, info panels, wallpaper) follow through the browser's `storage` event; things drawn on a
 * canvas listen for `nx:theme`.
 */
export type ThemeId = 'default' | 'hacker' | 'cyberpunk' | 'danger';

/** The classic interface's key. */
export const THEME_KEY = 'jarvis_hud_theme';
export const THEME_EVENT = 'nx:theme';

export interface ThemeInfo {
  id: ThemeId;
  /** String keys of its name and one-line description. */
  label: string;
  hint: string;
  /** Panel, accent and second colour, as themes.css sets them (theme.test.ts keeps the two in step). */
  swatch: readonly [string, string, string];
}

export const THEMES: readonly ThemeInfo[] = [
  { id: 'default', label: 'theme.default', hint: 'theme.defaultHint', swatch: ['#0b1319', '#00d9ff', '#3aa8ff'] },
  { id: 'hacker', label: 'theme.hacker', hint: 'theme.hackerHint', swatch: ['#08140b', '#00ff41', '#9dff4f'] },
  { id: 'cyberpunk', label: 'theme.cyberpunk', hint: 'theme.cyberpunkHint', swatch: ['#150a1c', '#ff2bd6', '#00f0ff'] },
  { id: 'danger', label: 'theme.danger', hint: 'theme.dangerHint', swatch: ['#170b0b', '#ff3b30', '#ff5c7a'] },
];

const isTheme = (value: unknown): value is ThemeId => THEMES.some((x) => x.id === value);

/** The saved theme; anything unknown is the default. */
export function currentTheme(): ThemeId {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return isTheme(saved) ? saved : 'default';
  } catch {
    return 'default';
  }
}

/** Put a theme (the saved one when left out) on this page. */
export function applyTheme(id: ThemeId = currentTheme()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const before = root.dataset.theme ?? 'default';
  if (id === 'default') delete root.dataset.theme;
  else root.dataset.theme = id;
  if (before !== id) window.dispatchEvent(new Event(THEME_EVENT));
}

/** Save the choice and show it here; other windows pick it up from the storage event. */
export function setTheme(id: ThemeId): void {
  try {
    localStorage.setItem(THEME_KEY, id);
  } catch {
    /* not kept */
  }
  applyTheme(id);
}

/**
 * Show the saved theme and keep following it when another window (or the classic interface in
 * one) changes it. Called once per page; returns a function that stops following.
 */
export function initTheme(): () => void {
  applyTheme();
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    // key is null when the whole storage was cleared.
    if (e.key === THEME_KEY || e.key === null) applyTheme();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

/** The theme this page shows now. */
export function shownTheme(): ThemeId {
  const id = typeof document === 'undefined' ? undefined : document.documentElement.dataset.theme;
  return isTheme(id) ? id : 'default';
}

/** A colour variable of the page as it is now, e.g. cssColour('--nx-accent-rgb', '0, 217, 255'). */
export function cssColour(name: string, fallback: string): string {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  } catch {
    return fallback;
  }
}

// ── colours drawn on a canvas (the orb, the flat core) ─────────────────────

type Rgb = [number, number, number];
type Tone = 'main' | 'work' | 'error' | 'keep';

/**
 * What a state's colour means. The cyan family follows the theme's accent, the blue "working"
 * family its second colour. Amber (a question is waiting), green (done), the memory teal and the
 * grey of standby say the same thing in every theme and are left alone.
 */
const TONE: Record<CoreState, Tone> = {
  offline: 'main',
  starting: 'main',
  idle: 'main',
  listening: 'main',
  transcribing: 'main',
  speaking: 'main',
  thinking: 'work',
  tool: 'work',
  vision: 'work',
  memory: 'keep',
  completed: 'keep',
  approval: 'keep',
  error: 'error',
};

/** The hues (degrees) the default look uses for each family; a theme turns them to its own. */
const BASE_HUE: Record<Exclude<Tone, 'keep'>, number> = { main: 189, work: 208, error: 350 };

/**
 * Each theme's hues, and how much lighter its colours are drawn: red and magenta look darker than
 * cyan at the same lightness. `error` is set only where the accent is itself red or pink, so the
 * error state still looks unlike the resting one (the same hue as that theme's --nx-bad).
 */
const HUES: Record<Exclude<ThemeId, 'default'>, { main: number; work: number; error?: number; lift: number }> = {
  hacker: { main: 135, work: 95, lift: 0 },
  cyberpunk: { main: 311, work: 184, error: 0, lift: 0.04 },
  danger: { main: 3, work: 349, error: 313, lift: 0.06 },
};

function toHsl([r, g, b]: Rgb): Rgb {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function fromHsl([h, s, l]: Rgb): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** A state's colour in a theme: the same shade, turned to the theme's hue. */
export function themedRgb(rgb: Readonly<Rgb>, state: CoreState, theme: ThemeId = shownTheme()): Rgb {
  const tone = TONE[state] ?? 'main';
  if (theme === 'default' || tone === 'keep') return [rgb[0], rgb[1], rgb[2]];
  const to = HUES[theme];
  const target = to[tone];
  if (target === undefined) return [rgb[0], rgb[1], rgb[2]];
  const [h, s, l] = toHsl([rgb[0], rgb[1], rgb[2]]);
  // Greys have no hue to turn.
  if (s < 0.08) return [rgb[0], rgb[1], rgb[2]];
  // Dark shades get the larger share of the lift; near-white ones are bright enough already.
  const lifted = Math.min(0.97, l + to.lift * (1 - l));
  return fromHsl([(h + target - BASE_HUE[tone] + 360) % 360, s, lifted]);
}

export type OrbPalettes = Record<CoreState, readonly [number, number, number, number, number]>;

/** The orb's colour tiers (0xRRGGBB) for a theme, made from the default ones. */
export function themedPalettes(base: OrbPalettes, theme: ThemeId = shownTheme()): OrbPalettes {
  if (theme === 'default') return base;
  const out = {} as Record<CoreState, [number, number, number, number, number]>;
  (Object.keys(base) as CoreState[]).forEach((state) => {
    out[state] = base[state].map((hex) => {
      const [r, g, b] = themedRgb([(hex >> 16) & 255, (hex >> 8) & 255, hex & 255], state, theme);
      return (r << 16) | (g << 8) | b;
    }) as [number, number, number, number, number];
  });
  return out;
}
