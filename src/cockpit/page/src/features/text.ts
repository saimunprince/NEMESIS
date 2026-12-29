// Jarvis's own words (words.ts, made by tools/nemesis-words.mjs), in the language of the interface.
import { getLang } from '../i18n';
import { WORDS } from './words';
import { NX } from './strings';

/** Marks a key of Jarvis's string tables: tools/nemesis-words.mjs collects these and fails when one is gone. */
export const w = (key: string) => key;
/** Every key that starts so (the tool takes them all along). */
export const all = (start: string) => Object.keys(WORDS).filter(k => k.startsWith(start));
/** The words of a key; anything else (a product's name, a number) is shown as it is. */
export function tx(key: string | undefined): string {
  if (key?.startsWith('nx.')) { const own = (NX.f as Record<string, unknown>)[key.slice(3)]; return typeof own === 'string' ? own : key; }   // this interface's own words
  const v = key ? WORDS[key] : undefined; return v ? v[getLang() === 'bn' ? 1 : 0].replace(/\{\w+\}/g, '…') : key ?? ''; }
