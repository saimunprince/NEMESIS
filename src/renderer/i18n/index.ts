import { en } from './en';
import { enScreens } from './en-screens';
import { enGeo } from './en-geo';
import { enBrowser } from './en-browser';
import { LINUX_SYSTEM, OTHER_SYSTEM } from './otherSystems';
import { setSystemKind, systemKind } from './system';
import { withName } from './name';

export { assistantName } from './name';

/**
 * The string tables. English is the source; Bangla has exactly the same keys (the types make a
 * missing Bangla string a build error, and i18n.test.ts checks it again at run time).
 *
 * Which one is used follows the app's language setting (electron/main.js `language:get` /
 * `language:set`: auto | en | bn). The preload hands that setting to the page before any of its
 * code runs (`window.jarvisConfig.language`), so strings read while modules load are already right.
 * Changing the language reloads the window.
 *
 * Only English is part of the start-up script. The Bangla table (i18n/bangla.ts) is its own file,
 * loaded by `loadLanguage('bn')`: start.tsx does that before the app's modules load when the
 * interface is Bangla, and the two screens that preview a language do it before they switch.
 * Until it is loaded a Bangla interface would show English.
 */
export const english = { ...en, ...enScreens, ...enGeo, ...enBrowser };
export type MessageKey = keyof typeof english;
export type Table = Record<MessageKey, string>;
export type UiLanguage = 'en' | 'bn';

const TABLES: Partial<Record<UiLanguage, Table>> = { en: english };

/** Put a language's table in place (loadLanguage, and the tests' setup). */
export function registerTable(lang: UiLanguage, table: Table): void {
  TABLES[lang] = table;
}

let loadingBangla: Promise<void> | undefined;

/** Make sure a language's table is loaded. English always is; Bangla is fetched once, from the app's own files. */
export function loadLanguage(lang: UiLanguage): Promise<void> {
  if (TABLES[lang]) return Promise.resolve();
  if (!loadingBangla) {
    loadingBangla = import('./bangla').then(
      (m) => registerTable('bn', m.bangla),
      (err) => { loadingBangla = undefined; throw err; },
    );
  }
  return loadingBangla;
}

/** The app's language setting → the interface language. "auto" and English both show English. */
export function uiLanguageFor(mode: unknown): UiLanguage {
  return mode === 'bn' ? 'bn' : 'en';
}

declare global {
  interface Window {
    jarvisConfig?: { language?: string; [key: string]: unknown };
  }
}

let current: UiLanguage = uiLanguageFor(typeof window !== 'undefined' ? window.jarvisConfig?.language : undefined);
if (typeof document !== 'undefined') document.documentElement.lang = current;

// Linux: lines that name Windows have their own wording (otherSystems.ts); which system
// this is comes from i18n/system.ts, the page's one platform helper.
/** Tests: Windows words, or Linux's. */
export function setWindowsWords(on: boolean): void {
  setSystemKind(on ? 'windows' : 'linux');
}

/** The line for this system, when it has its own: Linux, then the shared non-Windows table. */
function systemLine(key: MessageKey): string | undefined {
  const sys = systemKind();
  if (sys === 'windows') return undefined;
  return LINUX_SYSTEM[current]?.[key] ?? OTHER_SYSTEM[current]?.[key];
}

export function language(): UiLanguage {
  return current;
}

/** Switch the table (tests, and the first-run screen's preview). Components re-render on their own. */
export function setLanguage(next: UiLanguage): void {
  current = next;
  if (typeof document !== 'undefined') document.documentElement.lang = next;
}

/** The locale for dates and times: Bangla in a Bangla interface, otherwise the system's own. */
export function dateLocale(): string | undefined {
  return current === 'bn' ? 'bn-BD' : undefined;
}

/**
 * A date formatter that follows the interface language, also when the language changes after the
 * formatter was made (formatters are often module constants).
 */
export function dateFormat(options: Intl.DateTimeFormatOptions): { format(value: Date | number): string } {
  const made: Partial<Record<UiLanguage, Intl.DateTimeFormat>> = {};
  return {
    format(value) {
      const fmt = made[current] ?? (made[current] = new Intl.DateTimeFormat(dateLocale(), options));
      return fmt.format(value);
    },
  };
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

/** ASCII digits as Bangla digits (০-৯) in a Bangla interface; unchanged in English. */
export function localDigits(text: string | number): string {
  const s = String(text);
  return current === 'bn' ? s.replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]) : s;
}

/** A number for the interface: Bangla digits in a Bangla interface ("৮ / ৪৪"), plain otherwise. */
export function formatNumber(n: number): string {
  return localDigits(String(n));
}

// Numeric placeholders that are typed or read back as they are (codes, ports, pins, ids) keep ASCII digits.
const RAW_NUMBER_VARS = new Set(['code', 'port', 'pin', 'id', 'version']);

/**
 * Fill `{name}` placeholders. Unknown placeholders stay as they are. Number values are shown in the
 * interface's digits (Bangla digits in Bangla), except codes, ports, pins and ids.
 */
export function fillVars(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    if (!(name in vars)) return whole;
    const value = vars[name];
    return typeof value === 'number' && !RAW_NUMBER_VARS.has(name) ? formatNumber(value) : String(value);
  });
}

/** Look up a string and fill `{name}` placeholders. Unknown placeholders stay as they are. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const text = withName(systemLine(key) ?? TABLES[current]?.[key] ?? english[key] ?? key);
  if (!vars) return text;
  return fillVars(text, vars);
}
