import { afterEach, describe, expect, it } from 'vitest';
import { english, setLanguage, setWindowsWords, t, type MessageKey } from './index';
import { OTHER_SYSTEM, onWindows } from './otherSystems';

afterEach(() => {
  setWindowsWords(true);
  setLanguage('en');
});

describe('words for a computer that is not Windows', () => {
  it('tells Windows from the others by the browser name, and keeps Windows words with no browser', () => {
    expect(onWindows('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45')).toBe(true);
    expect(onWindows('Mozilla/5.0 (X11; Linux x86_64) Electron/45')).toBe(false);
    expect(onWindows('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/45')).toBe(false);
    expect(onWindows(undefined)).toBe(true);
  });

  it('every line is a real key, names Windows in the main table and not here, in both languages', () => {
    const keys = Object.keys(OTHER_SYSTEM.en);
    expect(Object.keys(OTHER_SYSTEM.bn).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      expect(english[key as MessageKey], key).toMatch(/Windows|Word, Excel|Remove-Item|PowerShell/);
      expect(OTHER_SYSTEM.en[key], key).not.toMatch(/Windows|Task Manager/);
      expect(OTHER_SYSTEM.bn[key], key).not.toMatch(/Windows|উইন্ডোজ/);
      expect(/[ঀ-৿]/.test(OTHER_SYSTEM.bn[key]), key).toBe(true);
    }
  });

  it('t() uses them only off Windows', () => {
    expect(t('startup.label')).toBe('Start Jarvis with Windows');
    setWindowsWords(false);
    expect(t('startup.label')).toBe('Start Jarvis when I sign in');
    expect(t('nr.title' as MessageKey)).toBe('Windows notifications');
    setLanguage('bn');
    expect(t('startup.label')).toBe('সাইন ইন করলেই Jarvis চালু করো');
  });
});
