import { withName } from '../../i18n/name';

/** The browser panel's words. "Jarvis" goes through withName (the user may have renamed it). */
const TEXT = {
  address_refused: 'That address is on a private or local network, so Jarvis Browser does not open it.',
  protocol_refused: 'Only http and https pages can be opened.',
  credentials_refused: 'Addresses with a user name or password are not allowed.',
  dns_failed: 'That site could not be found.',
  invalid_url: 'That is not a valid address.',
  load_failed: 'The page did not load.',
  limit: 'Too many tabs are open.',
  locked: 'Jarvis is locked.',
  too_many_popups: 'This page tried to open too many pop-ups; they were refused.',
  takeover: 'You are using this tab, so Jarvis has paused here.',
  release: 'Let Jarvis continue',
  automating: 'Jarvis is working in this tab. Click or type in it to take over.',
} as const;

export type BrowserTextKey = keyof typeof TEXT;

export function browserText(key: BrowserTextKey): string {
  return withName(TEXT[key]);
}

/** A refusal code in words. */
export function browserError(code?: string, fallback?: string): string {
  if (code && Object.prototype.hasOwnProperty.call(TEXT, code)) return browserText(code as BrowserTextKey);
  return fallback || 'That did not work.';
}
