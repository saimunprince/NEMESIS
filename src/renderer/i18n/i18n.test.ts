import { afterEach, describe, expect, it } from 'vitest';
import { bangla, english, language, setLanguage, t, uiLanguageFor, type MessageKey } from './index';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('i18n', () => {
  afterEach(() => setLanguage('en'));

  it('every English key has a Bangla string', () => {
    const missing = (Object.keys(english) as MessageKey[]).filter((k) => typeof bangla[k] !== 'string' || !bangla[k].trim());
    expect(missing).toEqual([]);
  });

  it('Bangla has no keys English does not', () => {
    const extra = Object.keys(bangla).filter((k) => !(k in english));
    expect(extra).toEqual([]);
  });

  it('placeholders match between the two languages', () => {
    const wrong = (Object.keys(english) as MessageKey[]).filter((k) => placeholders(english[k]).join() !== placeholders(bangla[k]).join());
    expect(wrong).toEqual([]);
  });

  it('Bangla strings are written in Bengali script (only names and technical words stay English)', () => {
    const latinOnly = (Object.keys(english) as MessageKey[]).filter((k) => {
      const text = bangla[k].replace(/\{\w+\}/g, '');
      return /[A-Za-z]/.test(text) && !/[ঀ-৿]/.test(text) && text === english[k] && text.split(/\s+/).length > 3;
    });
    expect(latinOnly).toEqual([]);
  });

  it('the language setting picks the table: bn → Bangla, auto and en → English', () => {
    expect(uiLanguageFor('bn')).toBe('bn');
    expect(uiLanguageFor('auto')).toBe('en');
    expect(uiLanguageFor('en')).toBe('en');
    expect(uiLanguageFor(undefined)).toBe('en');
    setLanguage('bn');
    expect(language()).toBe('bn');
    expect(document.documentElement.lang).toBe('bn');
    expect(t('lock.unlock')).toBe(bangla['lock.unlock']);
    setLanguage('en');
    expect(t('lock.unlock')).toBe('Unlock');
  });

  it('fills placeholders and leaves unknown ones', () => {
    expect(t('lock.seconds', { n: 5 })).toBe('5 seconds');
    expect(t('lock.seconds')).toBe('{n} seconds');
  });
});
