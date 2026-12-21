import { t, type MessageKey } from '../../i18n';

/**
 * The browser panel's words come from the app tables (i18n/en-browser.ts, bn-browser.ts), so the
 * Bangla interface shows them in Bangla. "Jarvis" goes through withName inside t().
 */
export type BrowserTextKey = 'takeover' | 'release' | 'automating';

export function browserText(key: BrowserTextKey): string {
  return t(`br.${key}` as MessageKey);
}

/** A refusal code in words. */
export function browserError(code?: string, fallback?: string): string {
  if (code && /^[a-z_]{1,40}$/.test(code)) {
    const key = `br.err.${code}` as MessageKey;
    const text = t(key);
    if (text !== key) return text;
  }
  return fallback || t('br.err.failed');
}
