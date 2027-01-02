import { afterEach, describe, expect, it } from 'vitest';
import { english, setLanguage, setWindowsWords, t, type MessageKey } from './index';
import { LINUX_SYSTEM, OTHER_SYSTEM, onWindows } from './otherSystems';
import { applySystemToDocument, setSystemKind, systemFrom, systemWords, windowControls } from './system';
import { keysLabel } from '../features/area-select/strings';

afterEach(() => {
  setWindowsWords(true);
  setLanguage('en');
});

describe('words for a computer that is not Windows', () => {
  it('tells Windows from the others by the browser name, and keeps Windows words with no browser', () => {
    expect(onWindows('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45')).toBe(true);
    expect(onWindows('Mozilla/5.0 (X11; Linux x86_64) Electron/45')).toBe(false);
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

describe('Linux words through the one platform helper (i18n/system.ts)', () => {
  it('takes the system main says, else the browser name; no browser is Windows', () => {
    expect(systemFrom({ os: 'linux' }, 'Mozilla/5.0 (Windows NT 10.0)')).toBe('linux');
    expect(systemFrom({ os: 'nonsense' }, 'Mozilla/5.0 (Windows NT 10.0)')).toBe('windows');
    expect(systemFrom(undefined, 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(systemFrom(undefined, undefined)).toBe('windows');
  });

  it('every Linux line is a real key, in both languages, with no Windows or Ctrl in it', () => {
    const keys = Object.keys(LINUX_SYSTEM.en);
    expect(Object.keys(LINUX_SYSTEM.bn).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      expect(english[key as MessageKey], key).toBeTruthy();
      for (const lang of ['en', 'bn'] as const) {
        expect(LINUX_SYSTEM[lang][key], key).not.toMatch(/Windows|উইন্ডোজ|Ctrl|Explorer|Recycle Bin|Task Manager/);
      }
      expect(/[ঀ-৿]/.test(LINUX_SYSTEM.bn[key]), key).toBe(true);
    }
  });

  it('t() on Linux: the file manager and the Trash; Windows keeps its own words', () => {
    setWindowsWords(false);
    expect(t('skills.folderHint')).toBe('Open the skills folder in the file manager');
    expect(t('launch.button')).toBe(english['launch.button']);
    setWindowsWords(true);
    expect(t('skills.folderHint')).toBe(english['skills.folderHint']);
    expect(t('launch.button')).toBe('Command launcher (Ctrl + K)');
  });

  it('key names and the window-button side are the same on both systems', () => {
    expect(systemWords('linux')).toEqual({ mod: 'Ctrl', alt: 'Alt' });
    expect(systemWords('windows')).toEqual({ mod: 'Ctrl', alt: 'Alt' });
    expect(keysLabel('Control+Shift+A')).toBe('Ctrl + Shift + A');
    expect(keysLabel('CommandOrControl+Alt+G')).toBe('Ctrl + Alt + G');
    setSystemKind('linux');
    expect(windowControls()).toBe('right');
    applySystemToDocument(document);
    expect(document.documentElement.dataset.os).toBe('linux');
    expect(document.documentElement.dataset.windowControls).toBe('right');
    setSystemKind('windows');
    expect(windowControls()).toBe('right');
    applySystemToDocument(document);
    expect(document.documentElement.dataset.os).toBe('windows');
    expect(document.documentElement.dataset.windowControls).toBe('right');
  });
});
