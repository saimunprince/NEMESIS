// Looks and reach: the owner's choices of accent, language, text size, contrast and motion, kept in the settings store
// (so the settings page, the Controls panel and the command ids all change the same thing) and applied from one place.
import { Inside } from './inside';
import { settingsStore } from './settings/store';
import { setAccent, setContrast, setNext, setThemeStill, ACCENT_CHOICES } from './theme/theme';
import { setLanguage, getLang } from './i18n';

export const Keys = { accent: 'ui.accent', lang: 'ui.language', size: 'ui.textSize', contrast: 'ui.contrast', still: 'motion.reduced', centre: 'ui.centre', era: 'ui.era' } as const;
export const SIZES = [100, 115, 130];

/** Inside a core the cockpit wears the core's colour until the owner picks another. */
export const FirstAccent = Inside ? 'core' : 'blue';
const osStill = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
/** Text size in percent: 100, 115 or 130. */
export function textSize(): number { const n = Number(settingsStore.get(Keys.size, '100')); return SIZES.includes(n) ? n : 100; }
/** Less motion: the in-app switch when it has been set, Windows' (the OS's) setting until then. */
export function lessMotion(): boolean { const v = settingsStore.get(Keys.still, ''); return v === '' ? osStill() : v === 'true' || v === '1' || v === 'on'; }
/** Jarvis's orb stands in the middle; 'eye' brings the cockpit's own eye back. */
export const holoCentre = () => true;
/** The look of 2077, unless the owner has gone back to the first one. */
export const era2077 = () => settingsStore.get(Keys.era, '2077') !== 'first';
export const highContrast = () => settingsStore.on(Keys.contrast);

/** Applies every look-and-reach choice in the store. Safe to call on every change: each part does nothing when unchanged. */
export function applyLook(): Promise<void> {
  setThemeStill(lessMotion()); setAccent(settingsStore.get(Keys.accent, FirstAccent)); setContrast(highContrast()); setNext(era2077());
  return setLanguage(settingsStore.get(Keys.lang, 'en'));
}

/** The command ids for these choices (Controls buttons, cockpitAct, a command palette). Returns true when `id` was one. */
export function actLook(id: string): boolean {
  if (id.startsWith('theme.')) { const a = id.slice(6); if (!(ACCENT_CHOICES as string[]).includes(a)) return false; settingsStore.set(Keys.accent, a); return true; }
  if (id === 'lang.toggle') { settingsStore.set(Keys.lang, getLang() === 'bn' ? 'en' : 'bn'); return true; }
  if (id === 'lang.bn' || id === 'lang.en') { settingsStore.set(Keys.lang, id.slice(5)); return true; }
  if (id === 'size.next') { settingsStore.set(Keys.size, String(SIZES[(SIZES.indexOf(textSize()) + 1) % SIZES.length])); return true; }
  if (/^size\.(100|115|130)$/.test(id)) { settingsStore.set(Keys.size, id.slice(5)); return true; }
  if (id === 'holo') { settingsStore.set(Keys.centre, holoCentre() ? 'eye' : 'holo'); return true; }
  if (id === 'era') { settingsStore.set(Keys.era, era2077() ? 'first' : '2077'); return true; }
  if (id === 'contrast') { settingsStore.set(Keys.contrast, highContrast() ? 'false' : 'true'); return true; }
  return false;
}
/** Whether a look control is lit; null when `id` isn't one. */
export function litLook(id: string): boolean | null {
  if (id.startsWith('theme.')) return settingsStore.get(Keys.accent, FirstAccent) === id.slice(6);
  if (id === 'era') return era2077();
  if (id === 'contrast') return highContrast();
  if (id === 'holo') return holoCentre();
  if (id === 'lang.bn' || id === 'lang.en') return false;
  if (id === 'size.next') return textSize() !== 100;
  return null;
}

/** The look commands a command palette can list: [id, words]. Words come from the caller's strings. */
export const LOOK_COMMANDS = [...ACCENT_CHOICES.map(a => 'theme.' + a), 'lang.en', 'lang.bn', 'size.100', 'size.115', 'size.130', 'contrast', 'era'];

if (typeof window !== 'undefined') {
  const w = window as unknown as Record<string, unknown>;
  /** setLanguage for the console, tests and anything outside the cockpit: kept, like a choice in settings. */
  w.cockpitSetLanguage = (l: string) => { settingsStore.set(Keys.lang, l === 'bn' ? 'bn' : 'en'); };
  w.cockpitSetAccent = (a: string) => actLook('theme.' + a);
}
