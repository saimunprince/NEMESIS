/**
 * The sign-in gate's decisions (no I/O; tested in signin.test.tsx).
 *
 * The owner's rule: the new interface needs a signed-in Jarvis account (electron/services/cloud-account.js).
 * `cloud-account:status` is answered from the session stored on this PC, without asking the server,
 * so a stored session lets the user in offline. Only an explicit "not signed in" shows the gate (a
 * session the server rejects is dropped by the service, after which the status says so).
 */

import { SIGNIN_EN, signinText, type SigninKey } from './strings';

/** Set by "Continue on this PC only" when this build has no account server. Read only while `configured` is false. */
export const LOCAL_ONLY_KEY = 'jarvis_signin_local_only';

export type GateView =
  /** Still asking: a neutral screen, neither the gate nor the home. */
  | 'loading'
  /** Not signed in: the sign-in screen. */
  | 'signin'
  /** Accounts are not set up in this build: the screen says so and offers "Continue on this PC only". */
  | 'not-configured'
  /** The status could not be read and there is no earlier good answer: the app stays shut, with a retry. */
  | 'unavailable'
  /** Signed in (or the gate does not apply): the app itself. */
  | 'open';

export interface StatusRead {
  /** The last answer of `cloud-account:status`; undefined while the first is on its way. */
  status: unknown;
  /** The status could not be read at all (no bridge, no handler, an error in main), after the retries. */
  failed: boolean;
  /** "Continue on this PC only" was chosen earlier on this PC. */
  localOnly: boolean;
}

type Status = { configured?: unknown; signedIn?: unknown; smoke?: unknown; ok?: unknown };

/** Is this a usable status answer (not the ipc client's failure shape)? */
export function isStatus(raw: unknown): raw is Status & { signedIn: boolean } {
  return Boolean(raw && typeof raw === 'object' && typeof (raw as Status).signedIn === 'boolean');
}

/**
 * What to show. The gate fails closed (owner rule, 2026-12-09: no app screen until signed in): a
 * status that cannot be read, with no earlier good answer, shows a retry screen, never the app.
 * An earlier good answer stays in force over a later failed read.
 */
export function gateView({ status, failed, localOnly }: StatusRead): GateView {
  if (isStatus(status)) {
    // Smoke runs (development builds only; electron/services/signin-gate.js) go straight in.
    if (status.smoke === true) return 'open';
    if (status.configured === false) return localOnly ? 'open' : 'not-configured';
    return status.signedIn ? 'open' : 'signin';
  }
  return failed ? 'unavailable' : 'loading';
}

/** The read failed in a way that asking again could fix (an answer that was not a status). */
export function worthRetry(raw: unknown): boolean {
  if (isStatus(raw)) return false;
  const code = raw && typeof raw === 'object' ? (raw as { code?: unknown }).code : undefined;
  // Only a handler that threw may answer next time. No bridge (not in the app), a channel the
  // preload does not allow, or a handler with no answer: asking again changes nothing.
  return code === 'ipc_failed';
}

export function readLocalOnly(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(LOCAL_ONLY_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveLocalOnly(storage: Pick<Storage, 'setItem'> | null | undefined): void {
  try {
    storage?.setItem(LOCAL_ONLY_KEY, 'true');
  } catch {
    /* private mode: the choice lasts for this page only */
  }
}

/**
 * The account holder's own name out of `auth-get-profile` (Google fills it; email accounts usually
 * have none). Main answers the part of the email before the @ when there is no name, and this PC's
 * user name when signed out: neither is a name the account gave, so both give ''.
 */
export function accountName(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const r = raw as { name?: unknown; email?: unknown; ok?: unknown };
  if (r.ok === false || typeof r.name !== 'string' || typeof r.email !== 'string' || !r.email.includes('@')) return '';
  const name = r.name.replace(/\s+/g, ' ').trim();
  if (!name || name.toLowerCase() === r.email.split('@')[0].toLowerCase()) return '';
  return name.slice(0, 40);
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The checks the account service makes too, so a plain typo is said at once without a round trip. */
export function formProblem(email: string, password: string): 'email' | 'password' | null {
  if (!EMAIL_RE.test(email.trim())) return 'email';
  if (password.length < 6) return 'password';
  return null;
}

/** The message to show for a failed sign-in answer: the service's own words, else a plain fallback. */
export function resultMessage(raw: unknown, fallback: string): string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { message?: unknown; error?: unknown; code?: unknown };
  // The ipc client's own failures (no answer, a thrown handler) carry technical text, not the service's words.
  if (r.code === 'ipc_failed' || r.code === 'empty' || r.code === 'no_bridge' || r.code === 'not_allowed') return fallback;
  // A code the screen knows is said in the user's language; the service's own (English) words are for the rest.
  const key = typeof r.code === 'string' && /^[a-z_]{1,40}$/.test(r.code) ? `signin.err.${r.code}` : '';
  if (key && key in SIGNIN_EN) return signinText(key as SigninKey);
  const text = typeof r.message === 'string' && r.message ? r.message : typeof r.error === 'string' ? r.error : '';
  return text ? text.slice(0, 240) : fallback;
}
