import { t } from '../../i18n';
import type { IdentityEffect, IdentityModality, IdentityProfileRaw, IdentityReply, IdentityRole, IdentityStateName, IdentityStatusRaw } from '../../types/ipc';
import { waitText } from '../facelock/logic';
import { pt, PEOPLE_EN, type PeopleKey } from './strings';

/**
 * People and identity as this interface sees it. The main process makes every decision
 * (electron/services/identity/service.js): this page reads the status, sends what the user typed
 * or what the camera read as numbers, and shows the answer. It never holds a face print longer
 * than it takes to send it, and never a PIN after it is sent.
 */

export const ROLES: readonly IdentityRole[] = ['owner', 'admin', 'trusted', 'family', 'custom', 'guest'];
export const EFFECTS: readonly IdentityEffect[] = ['allow', 'confirm', 'prove', 'deny'];
export const MODALITIES: readonly IdentityModality[] = ['face', 'voice', 'memory'];
const STATES: readonly IdentityStateName[] = ['unknown', 'candidate', 'ambiguous', 'recognized', 'authentication_required', 'authenticated'];

export interface IdentityState {
  state: IdentityStateName;
  profileId: string;
  name: string;
  role: IdentityRole | '';
  authenticated: boolean;
  conflict: boolean;
  faceCount: number;
  unknownFaces: number;
}

export interface IdentityStatus {
  supported: boolean;
  available: boolean;
  enabled: boolean;
  hasOwner: boolean;
  biometrics: boolean;
  consentTextVersion: string;
  pinLength: number;
  state: IdentityState;
}

const count = (v: unknown, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0;
};

/** Any answer → a full status. A missing or broken answer reads as "off": nothing is shown or sent. */
export function readIdentity(raw: IdentityStatusRaw | null | undefined): IdentityStatus {
  const r = raw && typeof raw === 'object' ? raw : {};
  const s = r.state && typeof r.state === 'object' ? r.state : {};
  const available = r.available === true;
  const enabled = available && r.enabled === true;
  const pin = Number(r.pinLength);
  const authenticated = enabled && s.authenticated === true;
  return {
    supported: r.supported === true,
    available,
    enabled,
    hasOwner: r.hasOwner === true,
    biometrics: enabled && r.biometrics === true,
    consentTextVersion: typeof r.consentTextVersion === 'string' ? r.consentTextVersion : '',
    pinLength: Number.isFinite(pin) && pin >= 4 && pin <= 12 ? Math.round(pin) : 6,
    state: {
      state: enabled && STATES.includes(s.state as IdentityStateName) ? (s.state as IdentityStateName) : 'unknown',
      profileId: enabled && typeof s.profileId === 'string' ? s.profileId : '',
      name: enabled && typeof s.name === 'string' ? s.name.trim() : '',
      role: enabled && ROLES.includes(s.role as IdentityRole) ? (s.role as IdentityRole) : '',
      authenticated,
      conflict: enabled && s.conflict === true,
      faceCount: enabled ? count(s.faceCount, 8) : 0,
      unknownFaces: enabled ? count(s.unknownFaces, 8) : 0,
    },
  };
}

export const roleText = (role: IdentityRole | '' | undefined): string => (role && ROLES.includes(role) ? pt(`people.role.${role}` as PeopleKey) : '');
export const effectText = (effect: IdentityEffect | undefined): string => (effect && EFFECTS.includes(effect) ? pt(`people.eff.${effect}` as PeopleKey) : '');
/** An action the page has no words for yet is shown by its own name, never hidden. */
export const actionText = (action: string): string => (`people.act.${action}` in PEOPLE_EN ? pt(`people.act.${action}` as PeopleKey) : action.replace(/_/g, ' '));

/**
 * Who Jarvis is dealing with, in one or two words: the person's name only when the main process
 * says they are recognised; otherwise "Not sure who", "Unknown" (a face that matches nobody) or
 * "Guest" (nobody in particular).
 */
export function whoText(s: IdentityState): string {
  if ((s.state === 'recognized' || s.state === 'authenticated' || s.state === 'authentication_required') && s.name) return s.name;
  if (s.state === 'candidate' || s.state === 'ambiguous' || s.conflict) return pt('people.who.unsure');
  if (s.unknownFaces > 0) return pt('people.who.unknown');
  return pt('people.who.guest');
}

export const unknownFacesText = (n: number): string => (n <= 0 ? '' : n === 1 ? pt('people.unknownFace') : pt('people.unknownFaces', { n }));

export interface ChipView {
  text: string;
  proven: boolean;
  /** A conflict, or a face nobody knows: drawn as a warning. */
  warn: boolean;
  title: string;
}

/** The identity chip, or `null` when People is off (then there is no chip at all). */
export function chipView(status: IdentityStatus | null): ChipView | null {
  if (!status || !status.enabled) return null;
  const s = status.state;
  const text = whoText(s);
  const parts = [pt('people.chip', { who: text }), roleText(s.role), pt(`people.st.${s.state}` as PeopleKey), s.authenticated ? pt('people.proven') : pt('people.notProven'), unknownFacesText(s.unknownFaces), s.conflict ? pt('people.conflict') : '', pt('people.chipOpen')];
  return { text, proven: s.authenticated, warn: s.conflict || s.unknownFaces > 0, title: parts.filter(Boolean).join(' · ') };
}

/** Every refusal the main process can give, in plain words. */
export const REASONS = [
  'prove_first', 'weak_pin', 'wrong_pin', 'locked_out', 'consent_needed', 'already_enrolled', 'incoherent', 'bad_input', 'owner_only', 'one_owner', 'owner_stays', 'unsupported',
  'disabled', 'not_found', 'too_many', 'name_needed', 'old_consent_text', 'not_saved', 'unavailable', 'forbidden', 'error', 'profile_disabled', 'no_pin',
] as const;
export type Reason = (typeof REASONS)[number];

/** Refusals about a malformed request share one sentence. */
const SAME_AS: Record<string, Reason> = { bad_role: 'bad_input', bad_action: 'bad_input', bad_effect: 'bad_input', bad_modality: 'bad_input' };

export function reasonText(reason: string | null | undefined): string {
  const r = String(reason || '');
  const known = (REASONS as readonly string[]).includes(r) ? (r as Reason) : (SAME_AS[r] ?? 'error');
  return pt(`people.r.${known}` as PeopleKey);
}

/** A failed answer → what to tell the user: the reason, then tries left or how long to wait. */
export function replyText(reply: (Partial<IdentityReply> & { code?: string }) | null | undefined): string {
  const said = reasonText(reply?.reason);
  const wait = Number(reply?.lockoutMs) || 0;
  // "Too many wrong tries. Wait 30 seconds." already says why.
  if (wait > 0) return reply?.reason === 'locked_out' ? t('lock.wait', { time: waitText(wait) }) : `${said} ${t('lock.wait', { time: waitText(wait) })}`;
  if (reply?.reason === 'wrong_pin' && typeof reply.attemptsLeft === 'number') {
    return `${said} ${reply.attemptsLeft === 1 ? t('lock.oneTryLeft') : t('lock.triesLeft', { n: reply.attemptsLeft })}`;
  }
  return said;
}

export const granted = (profile: IdentityProfileRaw, modality: IdentityModality): boolean => profile.consent?.[modality]?.granted === true;

/** "Consent: face, memory" / "Consent: none". */
export function consentLine(profile: IdentityProfileRaw): string {
  const list = MODALITIES.filter((m) => granted(profile, m)).map((m) => pt(`people.mod.${m}` as PeopleKey));
  return list.length ? pt('people.consentLine', { list: list.join(', ') }) : pt('people.consentNone');
}

export const shownName = (profile: IdentityProfileRaw): string => profile.nickname || profile.name || '';
