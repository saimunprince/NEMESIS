import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { english, loadLanguage, setLanguage, t } from './index';
import { bangla } from './bangla';

const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const renderer = here.slice(0, here.lastIndexOf('/i18n/'));
const read = (rel: string) => readFileSync(`${renderer}/${rel}`, 'utf8');

afterEach(() => setLanguage('en'));

describe('the Bangla strings are a file of their own', () => {
  it('the start-up code never imports a Bangla table directly', () => {
    const index = read('i18n/index.ts');
    expect(index).not.toMatch(/from '\.\/bn(-\w+)?'/);
    expect(index).not.toMatch(/^import .* from '\.\/bangla'/m);
    expect(index).toMatch(/import\('\.\/bangla'\)/);
  });

  it('the page starts with start.tsx, which loads the language and then the app', () => {
    expect(read('index.html')).toMatch(/src="\.\/start\.tsx"/);
    const start = read('start.tsx');
    expect(start).toMatch(/loadLanguage\(language\(\)\)/);
    expect(start).toMatch(/import\('\.\/main'\)/);
    expect(start).not.toMatch(/^import .* from '\.\/(main|app\/)/m);
  });

  it('loadLanguage resolves for both languages and Bangla is then shown', async () => {
    await loadLanguage('en');
    await loadLanguage('bn');
    setLanguage('bn');
    const key = (Object.keys(english) as (keyof typeof english)[]).find((k) => bangla[k] !== english[k] && !/\{/.test(bangla[k]))!;
    expect(t(key)).not.toBe(english[key]);
  });
});
