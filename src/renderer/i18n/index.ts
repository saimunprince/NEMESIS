import { en } from './en';
import { enScreens } from './en-screens';
import { bn } from './bn';
import { bnScreens } from './bn-screens';
import { enGeo } from './en-geo';
import { bnGeo } from './bn-geo';
import { enBrowser } from './en-browser';
import { bnBrowser } from './bn-browser';
import { LINUX_SYSTEM, MAC_SYSTEM, OTHER_SYSTEM } from './otherSystems';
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
 */
export const english = { ...en, ...enScreens, ...enGeo, ...enBrowser };
export type MessageKey = keyof typeof english;
export type Table = Record<MessageKey, string>;
export type UiLanguage = 'en' | 'bn';

export const bangla: Table = { ...bn, ...bnScreens, ...bnGeo, ...bnBrowser };

const TABLES: Record<UiLanguage, Table> = { en: english, bn: bangla };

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

// Linux and macOS: lines that name Windows have their own wording (otherSystems.ts); which system
// this is comes from i18n/system.ts, the page's one platform helper.
/** Tests: Windows words, or another system's (Linux unless a system is named). */
export function setWindowsWords(on: boolean, other: 'linux' | 'macos' = 'linux'): void {
  setSystemKind(on ? 'windows' : other);
}

/** The line for this system, when it has its own: macOS, then Linux, then the shared non-Windows table. */
function systemLine(key: MessageKey): string | undefined {
  const sys = systemKind();
  if (sys === 'windows') return undefined;
  const own = sys === 'macos' ? MAC_SYSTEM[current]?.[key] : LINUX_SYSTEM[current]?.[key];
  return own ?? OTHER_SYSTEM[current]?.[key];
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
  const text = withName(systemLine(key) ?? TABLES[current][key] ?? english[key] ?? key);
  if (!vars) return text;
  return fillVars(text, vars);
}
