import { afterEach, describe, expect, it } from 'vitest';
import { dateFormat, dateLocale, setLanguage } from './index';

describe('dates follow the interface language', () => {
  afterEach(() => setLanguage('en'));
  const day = new Date(2026, 11, 14, 9, 5);

  it('uses the system locale in English and Bangla in a Bangla interface', () => {
    expect(dateLocale()).toBeUndefined();
    setLanguage('bn');
    expect(dateLocale()).toBe('bn-BD');
  });

  it('a formatter made once (a module constant) changes with the language', () => {
    const fmt = dateFormat({ day: 'numeric', month: 'long', year: 'numeric' });
    const english = fmt.format(day);
    expect(english).toBe(new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' }).format(day));
    setLanguage('bn');
    const bangla = fmt.format(day);
    expect(bangla).toBe(new Intl.DateTimeFormat('bn-BD', { day: 'numeric', month: 'long', year: 'numeric' }).format(day));
    expect(bangla).toMatch(/[ঀ-৿]/);
    expect(bangla).not.toMatch(/[A-Za-z]/);
    setLanguage('en');
    expect(fmt.format(day)).toBe(english);
  });

  it('takes a time in milliseconds as well as a Date', () => {
    const fmt = dateFormat({ hour: 'numeric', minute: '2-digit' });
    expect(fmt.format(day.getTime())).toBe(fmt.format(day));
  });
});
