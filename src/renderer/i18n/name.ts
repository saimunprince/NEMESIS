/**
 * Plan R9: the assistant's name, one setting (electron/services/assistant-name.js). Factory "Jarvis".
 *
 * The strings are written with "Jarvis" (and "জার্ভিস" in Bangla); `withName` puts the chosen name in
 * their place when it is not the factory one, so no string needs a placeholder. Left alone: the
 * names of real folders and files ("Jarvis Data", "Jarvis.exe"), which do not change with it.
 */
export const DEFAULT_NAME = 'Jarvis';

const SHAPE = /^\p{L}[\p{L}\p{M}\p{N} '-]*$/u;

/** The same rule as main's `cleanName`: 2 to 24 characters, starting with a letter. */
export function cleanName(raw: unknown): string {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return name.length >= 2 && name.length <= 24 && SHAPE.test(name) ? name : '';
}

let name: string =
  cleanName(typeof window !== 'undefined' ? (window.jarvisConfig as { assistantName?: unknown } | undefined)?.assistantName : '') || DEFAULT_NAME;

export function assistantName(): string {
  return name;
}

/** Tests (main's setting reloads the page instead). */
export function setAssistantName(next: string): void {
  name = cleanName(next) || DEFAULT_NAME;
}

/** "Nova" → "N.O.V.A." (the brand in the title bar, as J.A.R.V.I.S.). */
export function brandOf(n: string): string {
  const letters = Array.from(n.toUpperCase().replace(/[\s'-]/g, ''));
  return letters.length ? `${letters.join('.')}.` : n;
}

const KEEP = /Jarvis(?=[ _-]?(?:Data|\.exe|\.json|\\|\/))/;

/** The string with the chosen name in place of the factory one. */
export function withName(text: string): string {
  if (name === DEFAULT_NAME || !text) return text;
  if (text === 'J.A.R.V.I.S.') return brandOf(name);
  return text
    .replace(/J\.A\.R\.V\.I\.S\./g, brandOf(name))
    .replace(/JARVIS/g, name.toUpperCase())
    .replace(/জার্ভিস/g, name)
    .replace(/\bJarvis\b/g, (whole, offset: number, all: string) => (KEEP.test(all.slice(offset, offset + 20)) ? whole : name));
}
