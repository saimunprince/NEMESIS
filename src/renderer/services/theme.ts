import type { CoreState } from '../state/coreState';

/**
 * Colour themes of the interface.
 *
 * The choice is kept in local storage (`jarvis_hud_theme`).
 * `html[data-theme="…"]` lets styles/themes.css swap the colour variables; the default theme sets
 * no attribute, so it is exactly the look app.css gives. Other open windows of the app (floating
 * Jarvis, info panels, wallpaper) follow through the browser's `storage` event; things drawn on a
 * canvas listen for `nx:theme`.
 */
export type ThemeId = 'default' | 'hacker' | 'cyberpunk' | 'danger';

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

/** Put a theme (the saved one when left out) on this page, with the accent Jarvis set, if any. */
// ── the character's own colour ───────────────────────────────────────────────
//
// services/orbLook.ts names the colour of the character's orb (her aura's), or none for the holo
// orb. With the default theme and no accent Jarvis set, the interface takes it, so the rings,
// labels and buttons round her orb are hers and not the holo cyan. A theme the user picked, or an
// accent Jarvis set, comes first. Nothing is saved: it follows the character.
let lookAccent: (() => Rgb | null) | null = null;

/** orbLook.ts hands over how to read the character's colour (null: none). */
export function setLookAccentSource(source: (() => Rgb | null) | null): void {
  lookAccent = source;
}

// While this window stands in the cockpit its page takes the cockpit's colour (app/App.tsx). Not saved, and gone with it.
let cockpitTint: Rgb | null = null;
export function setCockpitTint(colour: string | null): void {
  const rgb = colour ? parseColour(colour) : null;
  cockpitTint = rgb ? readableAccent(rgb) : null;
  applyTheme(currentTheme());
}

export function applyTheme(id: ThemeId = currentTheme()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const before = `${root.dataset.theme ?? 'default'}|${root.dataset.accent ?? ''}`;
  if (id === 'default') delete root.dataset.theme;
  else root.dataset.theme = id;
  showAccent(root, cockpitTint ?? savedAccent()?.rgb ?? (id === 'default' ? (lookAccent?.() ?? null) : null));
  if (before !== `${id}|${root.dataset.accent ?? ''}`) window.dispatchEvent(new Event(THEME_EVENT));
}

/** Save the choice and show it here; other windows pick it up from the storage event. Picking a
 * theme ends an accent Jarvis set: the user chose how it should look. */
export function setTheme(id: ThemeId): void {
  try {
    localStorage.setItem(THEME_KEY, id);
    localStorage.removeItem(ACCENT_KEY);
  } catch {
    /* not kept */
  }
  applyTheme(id);
}

// ── an accent Jarvis sets himself ("make it red") ───────────────────────────
//
// Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), bridge/ui.mjs `ui_theme`: the
// assistant retints its own interface when the colour means something. Here it is one colour laid
// over the chosen theme: the accent family (the resting orb, borders, labels) and the "working"
// family turn to its hue; amber, green, memory teal and grey keep their meaning, as with themes.
// It ends by itself (ACCENT_DEFAULT_MINUTES, at most ACCENT_MAX_MINUTES), so a colour that
// earned its moment does not stay up for days; "reset" or picking a theme ends it at once.

/** Where the accent is kept, so every window of the app shows it (the storage event). */
export const ACCENT_KEY = 'jarvis_hud_accent';
export const ACCENT_DEFAULT_MINUTES = 120;
export const ACCENT_MAX_MINUTES = 24 * 60;

const NAMED: Record<string, string> = {
  red: '#ff3b30', crimson: '#dc143c', scarlet: '#ff2400', orange: '#ff8c1a', amber: '#ffbf00', gold: '#ffd700',
  yellow: '#ffe600', lime: '#a6ff00', green: '#00e676', emerald: '#2ecc71', teal: '#00c9b7', cyan: '#00d9ff',
  aqua: '#00ffff', blue: '#2f7bff', azure: '#3399ff', navy: '#1f3a93', indigo: '#5b4bff', violet: '#8f5bff',
  purple: '#a64dff', magenta: '#ff2bd6', pink: '#ff5ca8', rose: '#ff4d7d', white: '#e8f4ff', silver: '#c8d3dc',
};

/** A colour the model wrote: a name above, #rgb / #rrggbb, rgb(…) or hsl(…). Null when unreadable. */
export function parseColour(value: unknown): Rgb | null {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  const named = NAMED[text.replace(/[\s_-]+/g, '')];
  if (named) return parseColour(named);
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (m) {
    const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
  }
  m = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/.exec(text);
  if (m) {
    const rgb = [m[1], m[2], m[3]].map(Number);
    return rgb.every((c) => c <= 255) ? (rgb as Rgb) : null;
  }
  m = /^hsla?\(\s*(-?\d+(?:\.\d+)?)(?:deg)?[\s,]+(\d+(?:\.\d+)?)%[\s,]+(\d+(?:\.\d+)?)%/.exec(text);
  if (m) {
    const [h, s, l] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (s > 100 || l > 100) return null;
    return fromHsl([((h % 360) + 360) % 360, s / 100, l / 100]);
  }
  return null;
}

/** The same hue, bright and strong enough to glow on the dark page (a navy accent would vanish). */
export function readableAccent(rgb: Readonly<Rgb>): Rgb {
  const [h, s, l] = toHsl([rgb[0], rgb[1], rgb[2]]);
  // A grey has no hue: keep it grey, only lift it.
  if (s < 0.08) return fromHsl([h, s, Math.min(0.82, Math.max(0.62, l))]);
  return fromHsl([h, Math.max(0.7, s), Math.min(0.68, Math.max(0.5, l))]);
}

interface SavedAccent {
  rgb: Rgb;
  until: number;
}

/** The accent in force (kept for all windows), or null when there is none or it has ended. */
export function savedAccent(now: number = Date.now()): SavedAccent | null {
  try {
    const raw = JSON.parse(localStorage.getItem(ACCENT_KEY) ?? 'null') as Partial<SavedAccent> | null;
    const rgb = raw?.rgb;
    if (!Array.isArray(rgb) || rgb.length !== 3 || !rgb.every((c) => Number.isInteger(c) && c >= 0 && c <= 255)) return null;
    if (typeof raw?.until !== 'number' || raw.until <= now) return null;
    return { rgb: [rgb[0], rgb[1], rgb[2]], until: raw.until };
  } catch {
    return null;
  }
}

/** Lay an accent over the theme for `minutes` (clamped). Returns the colour shown, or null when
 * the colour could not be read (nothing changes then). */
export function setAccent(colour: unknown, minutes: number = ACCENT_DEFAULT_MINUTES, now: number = Date.now()): { rgb: Rgb; until: number } | null {
  const parsed = parseColour(colour);
  if (!parsed) return null;
  const rgb = readableAccent(parsed);
  const span = Math.min(ACCENT_MAX_MINUTES, Math.max(1, Number.isFinite(minutes) ? minutes : ACCENT_DEFAULT_MINUTES));
  const until = now + Math.round(span * 60_000);
  try {
    localStorage.setItem(ACCENT_KEY, JSON.stringify({ rgb, until }));
  } catch {
    /* shown here only */
  }
  applyTheme(currentTheme());
  // Not kept (storage refused): still show it on this page.
  if (!document.documentElement.dataset.accent) {
    showAccent(document.documentElement, rgb);
    window.dispatchEvent(new Event(THEME_EVENT));
  }
  return { rgb, until };
}

/** End the accent: the theme's own colours again, in every window. */
export function clearAccent(): void {
  try {
    localStorage.removeItem(ACCENT_KEY);
  } catch {
    /* nothing kept */
  }
  applyTheme(currentTheme());
}

/** The accent this page shows now, or null. */
export function shownAccent(): Rgb | null {
  const text = typeof document === 'undefined' ? '' : document.documentElement.dataset.accent ?? '';
  const parts = text.split(',').map(Number);
  return parts.length === 3 && parts.every((c) => Number.isInteger(c) && c >= 0 && c <= 255) ? (parts as Rgb) : null;
}

/** Theme and accent as one value: what a canvas is drawn for (it is rebuilt when this changes). */
export function shownLook(): string {
  return `${shownTheme()}|${document.documentElement.dataset.accent ?? ''}`;
}

const ACCENT_VARS = ['--nx-accent', '--nx-accent-rgb', '--nx-ice', '--nx-ice-rgb', '--nx-accent-soft', '--nx-accent-ink', '--nx-label', '--nx-electric', '--nx-work', '--nx-work-rgb', '--nx-bad', '--nx-bad-rgb', '--nx-err-rgb', '--nx-bad-line'];
const hex = ([r, g, b]: Rgb) => `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
/** Red and pink accents: an error must still look unlike the resting colour (as the danger theme does). */
const isReddish = (hue: number) => hue >= 330 || hue <= 20;

function accentHues(rgb: Readonly<Rgb>): { main: number; work: number; error?: number; lift: number } {
  const [h] = toHsl([rgb[0], rgb[1], rgb[2]]);
  return { main: h, work: (h + 22) % 360, ...(isReddish(h) ? { error: 313 } : {}), lift: isReddish(h) || (h > 280 && h < 330) ? 0.05 : 0 };
}

/** Set (or remove) the colour variables of an accent on the root element; inline beats the sheets. */
function showAccent(root: HTMLElement, rgb: Rgb | null): void {
  if (!rgb) {
    delete root.dataset.accent;
    ACCENT_VARS.forEach((name) => root.style.removeProperty(name));
    return;
  }
  const [h, s, l] = toHsl(rgb);
  const work = fromHsl([(h + 22) % 360, s, Math.min(0.72, l + 0.04)]);
  const label = fromHsl([h, s, Math.min(0.78, l + 0.08)]);
  const ink = fromHsl([h, Math.min(1, s), 0.09]);
  // The light tint (listening, hover): the accent's hue, much lighter.
  const ice = fromHsl([h, Math.min(1, s), Math.min(0.86, l + 0.24)]);
  root.dataset.accent = rgb.join(',');
  root.style.setProperty('--nx-accent', hex(rgb));
  root.style.setProperty('--nx-accent-rgb', rgb.join(', '));
  root.style.setProperty('--nx-accent-soft', `rgba(${rgb.join(', ')}, 0.1)`);
  root.style.setProperty('--nx-accent-ink', hex(ink));
  root.style.setProperty('--nx-label', hex(label));
  root.style.setProperty('--nx-ice', hex(ice));
  root.style.setProperty('--nx-ice-rgb', ice.join(', '));
  root.style.setProperty('--nx-electric', hex(work));
  root.style.setProperty('--nx-work', hex(work));
  root.style.setProperty('--nx-work-rgb', work.join(', '));
  if (isReddish(h)) {
    // Everything is red now, so red cannot mean "wrong": errors turn magenta, as in the danger theme.
    root.style.setProperty('--nx-bad', '#ff5ce1');
    root.style.setProperty('--nx-bad-rgb', '255, 92, 225');
    root.style.setProperty('--nx-err-rgb', '255, 92, 225');
    root.style.setProperty('--nx-bad-line', 'rgba(255, 92, 225, 0.5)');
  } else {
    ['--nx-bad', '--nx-bad-rgb', '--nx-err-rgb', '--nx-bad-line'].forEach((name) => root.style.removeProperty(name));
  }
}

/**
 * Show the saved theme and keep following it when another window changes it. Called once per page; returns a function that stops following.
 */
export function initTheme(): () => void {
  applyTheme();
  if (typeof window === 'undefined') return () => {};
  // An accent ends by itself: show the theme's own colours again when its time is up.
  let ends: ReturnType<typeof setTimeout> | undefined;
  const watchEnd = () => {
    clearTimeout(ends);
    const accent = savedAccent();
    if (accent) ends = setTimeout(() => { applyTheme(); watchEnd(); }, Math.min(accent.until - Date.now() + 50, 2 ** 31 - 1));
  };
  const onStorage = (e: StorageEvent) => {
    // key is null when the whole storage was cleared.
    if (e.key === THEME_KEY || e.key === ACCENT_KEY || e.key === null) {
      applyTheme();
      watchEnd();
    }
  };
  const onLocal = () => watchEnd();
  watchEnd();
  window.addEventListener('storage', onStorage);
  window.addEventListener(THEME_EVENT, onLocal);
  return () => {
    clearTimeout(ends);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(THEME_EVENT, onLocal);
  };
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
export function themedRgb(rgb: Readonly<Rgb>, state: CoreState, theme: ThemeId = shownTheme(), accent: Rgb | null = shownAccent()): Rgb {
  const tone = TONE[state] ?? 'main';
  if ((theme === 'default' && !accent) || tone === 'keep') return [rgb[0], rgb[1], rgb[2]];
  const to = accent ? accentHues(accent) : HUES[theme as Exclude<ThemeId, 'default'>];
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
  if (theme === 'default' && !shownAccent()) return base;
  const out = {} as Record<CoreState, [number, number, number, number, number]>;
  (Object.keys(base) as CoreState[]).forEach((state) => {
    out[state] = base[state].map((hex) => {
      const [r, g, b] = themedRgb([(hex >> 16) & 255, (hex >> 8) & 255, hex & 255], state, theme);
      return (r << 16) | (g << 8) | b;
    }) as [number, number, number, number, number];
  });
  return out;
}
