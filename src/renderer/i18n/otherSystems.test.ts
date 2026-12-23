import { afterEach, describe, expect, it } from 'vitest';
import { english, setLanguage, setWindowsWords, t, type MessageKey } from './index';
import { LINUX_SYSTEM, MAC_SYSTEM, OTHER_SYSTEM, onWindows } from './otherSystems';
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

describe('macOS and Linux words through the one platform helper (i18n/system.ts)', () => {
  it('takes the system main says, else the browser name; no browser is Windows', () => {
    expect(systemFrom({ os: 'macos' }, 'Mozilla/5.0 (Windows NT 10.0)')).toBe('macos');
    expect(systemFrom({ os: 'nonsense' }, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/45')).toBe('macos');
    expect(systemFrom(undefined, 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(systemFrom(undefined, undefined)).toBe('windows');
  });

  it('every macOS and Linux line is a real key, in both languages, with no Windows or Ctrl in it', () => {
    for (const table of [MAC_SYSTEM, LINUX_SYSTEM]) {
      const keys = Object.keys(table.en);
      expect(Object.keys(table.bn).sort()).toEqual([...keys].sort());
      for (const key of keys) {
        expect(english[key as MessageKey], key).toBeTruthy();
        for (const lang of ['en', 'bn'] as const) {
          expect(table[lang][key], key).not.toMatch(/Windows|উইন্ডোজ|Ctrl|Explorer|Recycle Bin|Task Manager/);
        }
        expect(/[ঀ-৿]/.test(table.bn[key]), key).toBe(true);
      }
    }
  });

  it('t() on a Mac: ⌘ for the launcher, Finder and the Trash, System Settings, the Login Items approval, the mic-only reason', () => {
    setWindowsWords(false, 'macos');
    expect(t('launch.button')).toBe('Command launcher (⌘ + K)');
    expect(t('skills.folderHint')).toContain('Finder');
    expect(t('skills.deleteQ', { name: 'x' })).toBe('Delete x? It goes to the Trash.');
    expect(t('error.micDeniedDetail')).toContain('Privacy & Security');
    expect(t('startup.blocked')).toContain('Login Items');
    expect(t('meet.micOnly' as MessageKey)).toContain('ScreenCaptureKit');
    // Not in the macOS table: the shared non-Windows line.
    expect(t('startup.label')).toBe('Start Jarvis when I sign in');
    setLanguage('bn');
    expect(t('launch.button')).toBe('কমান্ড লঞ্চার (⌘ + K)');
  });

  it('t() on Linux: the file manager and the Trash; Windows keeps its own words', () => {
    setWindowsWords(false, 'linux');
    expect(t('skills.folderHint')).toBe('Open the skills folder in the file manager');
    expect(t('launch.button')).toBe(english['launch.button']);
    setWindowsWords(true);
    expect(t('skills.folderHint')).toBe(english['skills.folderHint']);
    expect(t('launch.button')).toBe('Command launcher (Ctrl + K)');
  });

  it('key names and the window-button side follow the system', () => {
    expect(systemWords('macos')).toEqual({ mod: '⌘', alt: 'Option' });
    expect(systemWords('windows')).toEqual({ mod: 'Ctrl', alt: 'Alt' });
    expect(keysLabel('Control+Shift+A', false)).toBe('Ctrl + Shift + A');
    expect(keysLabel('CommandOrControl+Alt+G', false)).toBe('Ctrl + Alt + G');
    expect(keysLabel('CommandOrControl+Alt+G', true)).toBe('⌘ + Option + G');
    expect(keysLabel('Control+Alt+Escape', true)).toBe('Control + Option + Escape');
    setSystemKind('macos');
    expect(keysLabel('Control+Shift+A')).toBe('Control + Shift + A');
    expect(windowControls()).toBe('left');
    applySystemToDocument(document);
    expect(document.documentElement.dataset.os).toBe('macos');
    expect(document.documentElement.dataset.windowControls).toBe('left');
    setSystemKind('windows');
    expect(windowControls()).toBe('right');
    applySystemToDocument(document);
    expect(document.documentElement.dataset.windowControls).toBe('right');
  });
});
