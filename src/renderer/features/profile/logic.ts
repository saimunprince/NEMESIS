/** Pure helpers for the profile button in the top bar (no I/O, tested in profileMenu.test.tsx). */

/** Fired on `window` after the profile file is saved, so the avatar shows the new name at once. */
export const PROFILE_EVENT = 'jarvis:profile';

export function announceProfileChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PROFILE_EVENT));
}

/** The saved name out of whatever `load-user-profile` answered; '' when there is none. */
export function savedName(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const o = raw as { name?: unknown; ok?: unknown };
  if (o.ok === false) return '';
  return typeof o.name === 'string' ? o.name.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

/** Did the profile read fail? ("No profile file yet" is an empty profile, not a failure.) */
export function profileFailed(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return true;
  const o = raw as { ok?: unknown; code?: unknown };
  return o.ok === false && o.code !== 'empty';
}

type Segmenter = new (locale?: string, options?: { granularity: 'grapheme' }) => { segment(text: string): Iterable<{ segment: string }> };

/** The first letter of a name for the avatar: one whole character (Bangla too), upper case. '' for no name. */
export function initialOf(name: string): string {
  const text = String(name ?? '').trim();
  if (!text) return '';
  let first = Array.from(text)[0];
  const Seg = (Intl as unknown as { Segmenter?: Segmenter }).Segmenter;
  if (Seg) {
    for (const part of new Seg(undefined, { granularity: 'grapheme' }).segment(text)) {
      first = part.segment;
      break;
    }
  }
  return first.toLocaleUpperCase();
}

/**
 * The account picture out of `auth-get-profile` (the signed-in Jarvis account's picture; the main
 * process only passes on https addresses). '' when there is none: the initial or the icon is drawn.
 */
export function photoUrl(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const url = (raw as { avatarUrl?: unknown }).avatarUrl;
  return typeof url === 'string' && /^https:\/\//i.test(url) && url.length <= 2048 ? url : '';
}

export type Approval = 'approved' | 'not-approved';

/** The access state out of `auth-get-stored` (its `approved` flag); null when the answer does not say. */
export function approvedState(raw: unknown): Approval | null {
  if (!raw || typeof raw !== 'object') return null;
  const flag = (raw as { approved?: unknown }).approved;
  return flag === true ? 'approved' : flag === false ? 'not-approved' : null;
}

/** What the panel's header says about the Jarvis account (`cloud-account:status`). */
export type AccountLine = { kind: 'in'; email: string } | { kind: 'out' } | { kind: 'local' };

/** in = signed in, out = signed out, local = accounts are not set up in this copy; null when the answer does not say. */
export function accountLine(raw: unknown): AccountLine | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { configured?: unknown; signedIn?: unknown; email?: unknown };
  if (typeof r.signedIn !== 'boolean') return null;
  if (r.configured === false) return { kind: 'local' };
  return r.signedIn ? { kind: 'in', email: typeof r.email === 'string' ? r.email : '' } : { kind: 'out' };
}
