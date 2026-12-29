// The interface language. Every word table (the cockpit's S, the settings window's S) is one live object: switching the
// language copies the other table into it in place, so code that reads S.x at draw time simply shows the new words.
// Bangla is set in Anek Bangla (the Bangla member of the bundled Anek family, OFL), loaded only when Bangla is chosen.
import banglaUrl from './fonts/AnekBangla.ttf?url';

export type Lang = 'en' | 'bn';
export const LANGS: Lang[] = ['en', 'bn'];

/** Turns string literal types into string, so a translation is checked for having every key without having the same words. */
export type Widen<T> = T extends string ? string : T extends (...a: infer A) => infer R ? (...a: A) => Widen<R> : T extends object ? { [K in keyof T]: Widen<T[K]> } : T;

let lang: Lang = 'en';
const tables: { target: Record<string, unknown>; en: unknown; bn: unknown }[] = [];
const listeners = new Set<(l: Lang) => void>();

export const getLang = (): Lang => lang;
export const isBangla = () => lang === 'bn';

/** The assistant's name, everywhere it is written. A core may bring its own (PROTOCOL.md, hello). */
const Own = 'Jarvis', NameKey = 'cockpit.name';
const cleanName = (v: unknown) => typeof v === 'string' ? v.replace(/[^\p{L}\p{M}\p{N} .\-]/gu, '').trim().slice(0, 24) : '';
let name = Own; try { name = cleanName(localStorage.getItem(NameKey)) || Own; } catch { /* no storage */ }
export const getName = () => name;
/** The word table with the assistant's name in it. Where the name stands alone it is a sign, in capitals. */
const branded = (v: unknown): unknown => typeof v === 'string' ? v === Own ? name.toLocaleUpperCase() : v.replaceAll(Own, name) : typeof v === 'function' ? (...a: unknown[]) => branded(v(...a)) : Array.isArray(v) ? v.map(branded) : plain(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, branded(x)])) : v;
const table = (t: { en: unknown; bn: unknown }) => { const v = lang === 'bn' ? t.bn : t.en; return (name === Own ? v : branded(v)) as Record<string, unknown>; };
/** Changes the name in every word table at once. An empty name brings the first one back. */
export function setName(v: string) {
  const next = cleanName(v) || Own; if (next === name) return; name = next; try { if (next === Own) localStorage.removeItem(NameKey); else localStorage.setItem(NameKey, next); } catch { /* no storage */ }
  for (const t of tables) assign(t.target, table(t)); for (const f of listeners) { try { f(lang); } catch (e) { console.error('name listener', e); } }
}

function plain(v: unknown): v is Record<string, unknown> { return v != null && typeof v === 'object' && !Array.isArray(v); }
function assign(target: Record<string, unknown>, src: Record<string, unknown>) {
  for (const k of Object.keys(src)) { const v = src[k], t = target[k]; if (plain(v) && plain(t)) assign(t, v); else target[k] = plain(v) ? clone(v) : v; }
  for (const k of Object.keys(target)) if (!(k in src)) delete target[k];   // a map (e.g. sound names) only has the keys this language gives
}
/** A deep copy of a word table (objects copied, arrays and functions shared): the live object starts as this. */
export function clone<T>(v: T): T { if (!plain(v)) return v; const o: Record<string, unknown> = {}; for (const k of Object.keys(v)) o[k] = clone(v[k]); return o as T; }

/** Adds a word table: `target` is the live object, `en` and `bn` the two languages. */
export function registerStrings<T>(target: T, en: T, bn: T) { tables.push({ target: target as Record<string, unknown>, en, bn }); if (lang !== 'en' || name !== Own) assign(target as Record<string, unknown>, table({ en, bn })); }

let banglaFont: Promise<void> | null = null;
/** Loads Anek Bangla once. Resolves even if it fails (the system's Bangla face is used then). */
export function loadBanglaFont(): Promise<void> {
  if (!banglaFont) banglaFont = (async () => {
    try { const f = new FontFace('Anek Bangla', `url(${banglaUrl})`, { weight: '100 800', stretch: '75% 125%' }); document.fonts.add(await f.load()); } catch (e) { console.warn('bangla font', e); }
  })();
  return banglaFont;
}
/** The font's address, for CSS @font-face (the settings page). */
export const banglaFontUrl = banglaUrl;

/** Switches every word table. Bangla waits for its font first, so nothing is ever set in a stand-in face and cached. */
export async function setLanguage(l: string): Promise<void> {
  const next: Lang = l === 'bn' ? 'bn' : 'en'; if (next === lang) return;
  if (next === 'bn') await loadBanglaFont();
  lang = next;
  for (const t of tables) assign(t.target, table(t));
  try { document.documentElement.lang = next; } catch { /* no document */ }
  for (const f of listeners) { try { f(next); } catch (e) { console.error('language listener', e); } }
}
/** Calls `f` after every switch. Returns the function that stops it. */
export function onLanguage(f: (l: Lang) => void): () => void { listeners.add(f); return () => listeners.delete(f); }

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const Mark = '\u2060';
/** A name that must be shown letter for letter (a file, a window, something copied): its digits stay as they are. */
export const exact = (s: string) => Mark + s.replaceAll(Mark, '') + Mark;
export const unmark = (s: string) => s.includes(Mark) ? s.replaceAll(Mark, '') : s;
/** song.mp3, plan2, https://… : a digit that belongs to a word in Latin letters is part of its spelling. */
const Spelt = /[A-Za-z_@#][0-9]|[0-9]\.[A-Za-z]|:\/\//;
/** Bangla digits in place of 0-9, except in exact names and Latin spellings. */
export const bnDigits = (s: string) => s.split(Mark).map((part, i) => i % 2 ? part : part.replace(/\S*[0-9]\S*/g, w => Spelt.test(w) ? w : w.replace(/[0-9]/g, d => BN_DIGITS[d.charCodeAt(0) - 48]))).join('');
/** Bangla digits while Bangla is on; the text unchanged otherwise. */
export const digits = (s: string) => (lang === 'bn' ? bnDigits(s) : unmark(s));

