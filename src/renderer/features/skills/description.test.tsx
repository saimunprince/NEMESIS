import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { displayDescription } from './logic';

// UTF-8 bytes of a string read back as Windows-1252, the way a mis-saved SKILL.md shows them.
const asCp1252 = (s: string) => {
  const map: Record<number, string> = { 0x80: '\u20ac', 0x93: '\u201c', 0x94: '\u201d', 0x99: '\u2122', 0x98: '\u02dc', 0x9c: '\u0153', 0x9d: '\u009d', 0xa6: '\u00a6' };
  return [...new TextEncoder().encode(s)].map((b) => map[b] ?? String.fromCharCode(b)).join('');
};

describe('skill descriptions as shown (display only)', () => {
  it('drops leading "** " and bold markers', () => {
    expect(displayDescription('** Summarise a web page in three lines')).toBe('Summarise a web page in three lines');
    expect(displayDescription('Use **only** when asked')).toBe('Use only when asked');
    expect(displayDescription('**Daily brief** for the morning')).toBe('Daily brief for the morning');
    expect(displayDescription(undefined)).toBe('');
  });

  it('puts common mojibake right: dashes, apostrophes and quotes', () => {
    expect(asCp1252('a — b')).toBe('a \u00e2\u20ac\u201d b');
    expect(displayDescription(asCp1252('Plan the day — fast'))).toBe('Plan the day — fast');
    expect(displayDescription(asCp1252('It’s “quoted” – ok…'))).toBe('It’s “quoted” – ok…');
    expect(displayDescription('Say \u00e2\u20achi\u00e2\u20ac')).toBe('Say \u201dhi\u201d');
  });

  it('leaves correct text alone, Bangla included', () => {
    for (const s of ['Plain words.', 'বাংলা বর্ণনা — ঠিক আছে', 'C:\\Work and 2*3']) expect(displayDescription(s)).toBe(s);
  });

  it("the skills page's editor actions have room under them", () => {
    const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
    const css = readFileSync(`${here.slice(0, here.lastIndexOf('/features/'))}/styles/app.css`, 'utf8');
    expect(css).toMatch(/\.nx-page-body\.nx-skills > \.nx-skills-editor > \.nx-skill-form \{\s*padding-bottom: 2\dpx/);
  });
});
