import { afterEach, describe, expect, it } from 'vitest';
import { bangla } from './bangla';
import { english, fillVars, formatNumber, language, localDigits, setLanguage, t, uiLanguageFor, type MessageKey } from './index';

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

  it('the Memory page speaks formally in Bangla (আপনি, not তুমি), like the rest of the app', () => {
    const informal = Object.entries(bangla).filter(([k, v]) => /^(memory|commit|shelf)\./.test(k) && /তুমি|তোমা|(মনে রাখো|ভুলে যাও|বাদ দাও|খোলো|দেখে নাও)(?=["\s।(]|$)/.test(v));
    expect(informal.map(([k]) => k)).toEqual([]);
  });

  it('numbers in a Bangla interface use Bangla digits; English keeps 0-9; codes, ports and pins stay as typed', () => {
    expect(formatNumber(8)).toBe('8');
    expect(fillVars('{a} / {b}', { a: 8, b: 44 })).toBe('8 / 44');
    setLanguage('bn');
    expect(formatNumber(8)).toBe('৮');
    expect(formatNumber(1234567890)).toBe('১২৩৪৫৬৭৮৯০');
    expect(localDigits('8 / 44')).toBe('৮ / ৪৪');
    expect(fillVars('{a} / {b}', { a: 8, b: 44 })).toBe('৮ / ৪৪');
    expect(t('lock.seconds', { n: 5 })).toMatch(/^৫/);
    // Text values are never changed, and numeric codes/ports/pins stay in ASCII digits.
    expect(fillVars('{s} {code} {port} {pin}', { s: 'v2.10', code: 429, port: 8080, pin: 13 })).toBe('v2.10 429 8080 13');
  });
});
