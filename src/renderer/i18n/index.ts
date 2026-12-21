import { en } from './en';
import { enScreens } from './en-screens';
import { bn } from './bn';
import { bnScreens } from './bn-screens';
import { enGeo } from './en-geo';
import { bnGeo } from './bn-geo';
import { enBrowser } from './en-browser';
import { bnBrowser } from './bn-browser';
import { OTHER_SYSTEM, onWindows } from './otherSystems';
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

// Linux and macOS: lines that name Windows have their own wording (otherSystems.ts).
let windowsWords = onWindows();
/** Tests: say which system's words to use. */
export function setWindowsWords(on: boolean): void {
  windowsWords = on;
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

/** Look up a string and fill `{name}` placeholders. Unknown placeholders stay as they are. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const text = withName((windowsWords ? undefined : OTHER_SYSTEM[current]?.[key]) ?? TABLES[current][key] ?? english[key] ?? key);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}
