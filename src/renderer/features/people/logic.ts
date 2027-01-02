import { t } from '../../i18n';
import type { IdentityEffect, IdentityMemoryInfoRaw, IdentityModality, IdentityProfileRaw, IdentityReply, IdentityRole, IdentityStateName, IdentityStatusRaw } from '../../types/ipc';
import { waitText } from '../facelock/logic';
import { pt, PEOPLE_EN, type PeopleKey } from './strings';

/**
 * People and identity as this interface sees it. The main process makes every decision
 * (electron/services/identity/service.js): this page reads the status, sends what the user typed,
 * what the camera read as numbers or one voice recording at a time, and shows the answer. It never
 * holds a face print or a recording longer than it takes to send it, and never a PIN after it is sent.
 * Of a person's memory it is told counts only, never a word of it.
 */

export const ROLES: readonly IdentityRole[] = ['owner', 'admin', 'trusted', 'family', 'custom', 'guest'];
export const EFFECTS: readonly IdentityEffect[] = ['allow', 'confirm', 'prove', 'deny'];
export const MODALITIES: readonly IdentityModality[] = ['face', 'voice', 'memory'];
const STATES: readonly IdentityStateName[] = ['unknown', 'candidate', 'ambiguous', 'recognized', 'authentication_required', 'authenticated'];
/** The states in which the main process names a person. In any other the person is nobody in particular. */
const KNOWN: readonly IdentityStateName[] = ['recognized', 'authentication_required', 'authenticated'];
const BASES = ['none', 'face', 'voice', 'proof', 'session'] as const;
export type Basis = (typeof BASES)[number];
/** Seconds between two looks of the camera watch (the shared interface: 10, 15 or 20). */
export const WATCH_EVERY = [10, 15, 20] as const;
export type WatchEvery = (typeof WATCH_EVERY)[number];

export interface IdentityState {
  state: IdentityStateName;
  profileId: string;
  name: string;
  role: IdentityRole | '';
  authenticated: boolean;
  /** How the proof was made: a PIN, or the system's own prompt. '' when there is no proof, or it does not say. */
  proofMethod: 'pin' | 'os' | '';
  conflict: boolean;
  /** What the main process went by: a face, a voice, a proof, or a proof that ran out by time (`session`). */
  basis: Basis;
  /** When the proof runs out (ms since 1970); 0 when there is none or it was not said. */
  proofUntil: number;
  faceCount: number;
  unknownFaces: number;
}

/** Who is speaking, as the main process judges a spoken request. */
export interface HeardState {
  state: IdentityStateName;
  name: string;
  conflict: boolean;
  basis: Basis;
}

/** Proof by the system's own prompt (Windows Hello, a fingerprint on Linux), as the main process last knew it. */
export interface OsProof {
  /** This system has such a prompt in Jarvis. */
  supported: boolean;
  /** The system said it can be used now. */
  available: boolean;
  /** The owner switched it on. */
  on: boolean;
  /** Why it cannot be used now; '' when it can. */
  reason: string;
}

export interface IdentityStatus {
  supported: boolean;
  /** The speaker-print model is on this PC (it does not ship). */
  speakerModel: boolean;
  available: boolean;
  enabled: boolean;
  hasOwner: boolean;
  biometrics: boolean;
  /** `log`: the rules are only noted at a tool call. `enforce`: they are followed. */
  policyMode: 'log' | 'enforce';
  /** "Each person has their own memory" is on. */
  personMemory: boolean;
  consentTextVersion: string;
  pinLength: number;
  osProof: OsProof;
  /** The keyboard and screen. */
  state: IdentityState;
  /** The voice. */
  heard: HeardState;
  /** Someone enabled has agreed to face recognition and has usable face samples. */
  faceReady: boolean;
  /** Someone enabled has agreed to voice recognition and has usable voice samples. */
  voiceReady: boolean;
  /** The camera watch, as the main process keeps it with the People set of this local account. */
  watch: { camera: boolean; everySec: WatchEvery };
  /** '' or why People's store cannot be used now (`cannot_open`). */
  fault: string;
  /** The keys that open People's sealed records are lost. */
  keysLost: boolean;
}

const count = (v: unknown, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0;
};

/** Any answer → a full status. A missing or broken answer reads as "off": nothing is shown or sent. */
/**
 * Version 1: is People shown at all (its Settings section)? Only when the speaker-print model is on this
 * PC, or People is already on: a feature that is on always has its switch. Not yet read is "no".
 */
export function peopleShown(status: IdentityStatus | null): boolean {
  return Boolean(status && (status.speakerModel || status.enabled));
}

export function readIdentity(raw: IdentityStatusRaw | null | undefined): IdentityStatus {
  const r = raw && typeof raw === 'object' ? raw : {};
  const s = r.state && typeof r.state === 'object' ? r.state : {};
  const available = r.available === true;
  const enabled = available && r.enabled === true;
  const pin = Number(r.pinLength);
  const authenticated = enabled && s.authenticated === true;
  const os = r.osProof && typeof r.osProof === 'object' ? r.osProof : {};
  const osSupported = os.supported === true;
  const h = r.heard && typeof r.heard === 'object' ? r.heard : {};
  const w = r.watch && typeof r.watch === 'object' ? r.watch : {};
  const until = Number(s.proofUntil);
  const ready = (v: unknown) => enabled && (v === true || (typeof v === 'number' && v > 0));
  return {
    supported: r.supported === true,
    speakerModel: r.speakerModel === true,
    available,
    enabled,
    hasOwner: r.hasOwner === true,
    biometrics: enabled && r.biometrics === true,
    policyMode: enabled && r.policyMode === 'enforce' ? 'enforce' : 'log',
    personMemory: enabled && r.personMemory === true,
    consentTextVersion: typeof r.consentTextVersion === 'string' ? r.consentTextVersion : '',
    pinLength: Number.isFinite(pin) && pin >= 4 && pin <= 12 ? Math.round(pin) : 6,
    osProof: {
      supported: osSupported,
      // "Can be used" is believed only together with "this system has one" and People being on.
      available: enabled && osSupported && os.available === true,
      on: enabled && os.on === true,
      reason: typeof os.reason === 'string' ? os.reason : '',
    },
    state: {
      state: enabled && STATES.includes(s.state as IdentityStateName) ? (s.state as IdentityStateName) : 'unknown',
      profileId: enabled && typeof s.profileId === 'string' ? s.profileId : '',
      name: enabled && typeof s.name === 'string' ? s.name.trim() : '',
      role: enabled && ROLES.includes(s.role as IdentityRole) ? (s.role as IdentityRole) : '',
      authenticated,
      proofMethod: authenticated && (s.proofMethod === 'pin' || s.proofMethod === 'os') ? s.proofMethod : '',
      conflict: enabled && s.conflict === true,
      basis: basisOf(enabled, s.basis),
      proofUntil: authenticated && Number.isFinite(until) && until > 0 ? until : 0,
      faceCount: enabled ? count(s.faceCount, 8) : 0,
      unknownFaces: enabled ? count(s.unknownFaces, 8) : 0,
    },
    heard: {
      state: enabled && STATES.includes(h.state as IdentityStateName) ? (h.state as IdentityStateName) : 'unknown',
      name: enabled && typeof h.name === 'string' ? h.name.trim() : '',
      conflict: enabled && h.conflict === true,
      basis: basisOf(enabled, h.basis),
    },
    faceReady: ready(r.faceReady),
    voiceReady: ready(r.voiceReady),
    // The camera is believed on only while People is on; a pace this page does not offer reads as the first one.
    watch: { camera: enabled && w.camera === true, everySec: (WATCH_EVERY as readonly number[]).includes(Number(w.everySec)) ? (Number(w.everySec) as WatchEvery) : WATCH_EVERY[WATCH_EVERY.length - 1] },
    // A fault and lost keys are said whether People reads as on or not: they are why it may not.
    fault: typeof r.fault === 'string' ? r.fault : '',
    keysLost: r.keysLost === true,
  };
}

const basisOf = (enabled: boolean, v: unknown): Basis => (enabled && (BASES as readonly string[]).includes(String(v)) ? (v as Basis) : 'none');

/** The main process names a person in this state (recognised, proof needed, proven). */
export const known = (state: IdentityStateName): boolean => KNOWN.includes(state);

export const roleText = (role: IdentityRole | '' | undefined): string => (role && ROLES.includes(role) ? pt(`people.role.${role}` as PeopleKey) : '');
export const effectText = (effect: IdentityEffect | undefined): string => (effect && EFFECTS.includes(effect) ? pt(`people.eff.${effect}` as PeopleKey) : '');
/** An action the page has no words for yet is shown by its own name, never hidden. */
export const actionText = (action: string): string => (`people.act.${action}` in PEOPLE_EN ? pt(`people.act.${action}` as PeopleKey) : action.replace(/_/g, ' '));
/** One line on what a kind of action covers; '' for a kind this page has no words for. */
export const actionHint = (action: string): string => (`people.actHint.${action}` in PEOPLE_EN ? pt(`people.actHint.${action}` as PeopleKey) : '');

/** "Allow", or "Allow, after proof" when the main process says this holds only once the person proved who they are. */
export function effectLine(effect: IdentityEffect | undefined, needsProof: boolean): string {
  const said = effectText(effect);
  if (!said) return '';
  return needsProof && effect !== 'deny' && effect !== 'prove' ? pt('people.afterProof', { effect: said }) : said;
}

/** A row of the list as someone not proven is shown it: name and role only. */
export const isReduced = (profile: IdentityProfileRaw): boolean => profile.reduced === true;

/** What a refusal leads to on the page: the proof form, or only the sentence. */
export const leadsToProof = (reason: string | undefined): boolean => reason === 'prove_first' || reason === 'pin_needed';

/**
 * Who Jarvis is dealing with, in one or two words: the person's name only when the main process
 * says they are recognised; otherwise "Not sure who", "Unknown" (a face that matches nobody) or
 * "Guest" (nobody in particular).
 */
export function whoText(s: IdentityState): string {
  if (known(s.state) && s.name) return s.name;
  if (s.state === 'candidate' || s.state === 'ambiguous' || s.conflict) return pt('people.who.unsure');
  if (s.unknownFaces > 0) return pt('people.who.unknown');
  return pt('people.who.guest');
}

/**
 * The role is shown only for someone the main process names. A guess ("maybe", "cannot tell") is
 * treated as a guest by the rules, so no role of the person guessed at is shown for it.
 */
export const shownRole = (s: { state: IdentityStateName; name: string; role?: IdentityRole | '' }): string => (known(s.state) && s.name ? roleText(s.role) : roleText('guest'));

/** "Recognised from an earlier proof": the proof ran out by time and the person is still known from it. */
export const basisText = (basis: Basis): string => (basis === 'session' ? pt('people.basis.session') : '');

/** Who is speaking, in one or two words: a name only when the main process names them. */
export function heardText(h: HeardState): string {
  if (known(h.state) && h.name) return h.name;
  if (h.state === 'candidate' || h.state === 'ambiguous' || h.conflict) return pt('people.who.unsure');
  return pt('people.heard.nobody');
}

/** The line about the voice: "Speaking: Mitu · recognised", "Speaking: not sure who · cannot tell who". */
export function heardLine(h: HeardState): string {
  const parts = [pt('people.heard', { who: heardText(h) })];
  if (known(h.state) || h.state === 'candidate' || h.state === 'ambiguous') parts.push(pt(`people.st.${h.state}` as PeopleKey));
  const why = basisText(h.basis);
  if (why) parts.push(why);
  return parts.join(' · ');
}

export const unknownFacesText = (n: number): string => (n <= 0 ? '' : n === 1 ? pt('people.unknownFace') : pt('people.unknownFaces', { n }));

/** "Proven", and how (a PIN or the system's prompt) when the main process says so. */
export function provenText(s: IdentityState): string {
  if (!s.authenticated) return pt('people.notProven');
  return s.proofMethod === 'pin' ? pt('people.provenPin') : s.proofMethod === 'os' ? pt('people.provenOs') : pt('people.proven');
}

/** Why the system's prompt cannot be used, as os-proof.js names it. Any other word reads as "no answer that could be read". */
const OS_WHY: readonly string[] = ['not_offered', 'not_checked', 'not_set_up', 'no_device', 'policy', 'busy', 'not_ready', 'timeout', 'error'];

/** The line under the switch: can the system's prompt be used on this PC now, and when it cannot, why. */
export function osProofLine(os: OsProof, asking: boolean): string {
  if (!os.supported) return pt('people.os.why.not_offered');
  if (os.available) return pt('people.os.ready');
  // The question is on its way to the system: say so, not "not asked yet".
  if (asking && (os.reason === 'not_checked' || os.reason === '')) return pt('people.os.asking');
  return pt(`people.os.why.${OS_WHY.includes(os.reason) ? os.reason : 'error'}` as PeopleKey);
}

export interface ChipView {
  text: string;
  /** Who is speaking, when that is not the person at the screen; '' otherwise. */
  speaking: string;
  proven: boolean;
  /** A conflict, a voice nobody can tell, or a face nobody knows: drawn as a warning. */
  warn: boolean;
  title: string;
}

/** The identity chip, or `null` when People is off (then there is no chip at all). */
export function chipView(status: IdentityStatus | null): ChipView | null {
  if (!status || !status.enabled) return null;
  const s = status.state;
  const h = status.heard;
  const text = whoText(s);
  // The voice is shown only once the main process has heard something to judge.
  const heardSomething = h.state !== 'unknown' || h.conflict || h.basis !== 'none';
  const voice = heardSomething ? heardText(h) : '';
  const conflict = s.conflict || h.conflict;
  const parts = [
    pt('people.chip', { who: text }),
    shownRole(s),
    pt(`people.st.${s.state}` as PeopleKey),
    basisText(s.basis),
    provenText(s),
    unknownFacesText(s.unknownFaces),
    heardSomething ? heardLine(h) : '',
    conflict ? pt('people.conflict') : '',
    pt('people.chipOpen'),
  ];
  return {
    text,
    speaking: voice && voice !== text ? voice : '',
    proven: s.authenticated,
    warn: conflict || s.unknownFaces > 0 || h.state === 'ambiguous',
    title: parts.filter(Boolean).join(' · '),
  };
}

/** Every refusal the main process can give, in plain words. */
export const REASONS = [
  'prove_first', 'weak_pin', 'wrong_pin', 'locked_out', 'consent_needed', 'already_enrolled', 'incoherent', 'bad_input', 'owner_only', 'one_owner', 'owner_stays', 'unsupported',
  'disabled', 'not_found', 'too_many', 'name_needed', 'old_consent_text', 'not_saved', 'unavailable', 'forbidden', 'error', 'profile_disabled', 'no_pin',
  // A voice recording: the engine's sound checks, the engine itself, the recordings waiting for Finish, and a voice conversation that is on.
  'too_short', 'too_quiet', 'too_loud', 'no_print', 'no_model', 'engine_off', 'more_samples', 'enough_samples', 'no_samples', 'conversation_live',
  // Proof by the system's own prompt (os-proof.js).
  'os_proof_off', 'not_offered', 'pin_needed', 'other_person', 'busy', 'cancelled', 'timeout', 'not_proved', 'interrupted',
  // A person's own memory (memory-scope.js).
  'not_yours', 'nothing_kept', 'owner_memory', 'not_deleted',
  // The rules: this person may not (proven or not); the Owner keeps this; asked too often; who spoke
  // is not clear; the rules could not be asked.
  'not_allowed', 'owner_keeps', 'too_often', 'speaker_unclear', 'store_fault', 'keys_lost',
] as const;
export type Reason = (typeof REASONS)[number];

/** Refusals about a malformed request share one sentence; so does a file that could not be written. */
const SAME_AS: Record<string, Reason> = { bad_role: 'bad_input', bad_action: 'bad_input', bad_effect: 'bad_input', bad_modality: 'bad_input', bad_file: 'not_saved' };

/**
 * The main process uses a few words for two things. Where a request is about the system's prompt
 * or about a person's memory, these sentences are the true ones for that word.
 */
const IN_PLACE = {
  os: { unavailable: 'people.os.unavailable', disabled: 'people.os.peopleOff', not_found: 'people.os.noOwner' },
  memory: { cancelled: 'people.mem.exportCancelled', unavailable: 'people.mem.unavailable' },
  // Making the first owner on a PC with Face Lock: the PIN asked for is Face Lock's (`proof: 'facelock'`).
  facelock: { pin_needed: 'people.facelockPin.needed' },
} as const satisfies Record<string, Record<string, PeopleKey>>;
export type Place = keyof typeof IN_PLACE;

export function reasonText(reason: string | null | undefined): string {
  const r = String(reason || '');
  const known = (REASONS as readonly string[]).includes(r) ? (r as Reason) : (SAME_AS[r] ?? 'error');
  return pt(`people.r.${known}` as PeopleKey);
}

/** A failed answer → what to tell the user: the reason, then tries left or how long to wait. */
export function replyText(reply: (Partial<IdentityReply> & { code?: string }) | null | undefined, place?: Place): string {
  const there = place ? (IN_PLACE[place] as Record<string, PeopleKey>)[String(reply?.reason || '')] : undefined;
  if (there) return pt(there);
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

/** What is kept in one person's memory, as numbers. This interface is never given a word of it. */
export interface MemoryInfo {
  /** A folder of the person's own (false for the owner, whose memory is the app's existing one). */
  ownStore: boolean;
  consent: boolean;
  kept: boolean;
  paused: boolean;
  memories: number;
  conversations: number;
  turns: number;
  notes: number;
}

export function readMemoryInfo(raw: IdentityMemoryInfoRaw | null | undefined): MemoryInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const n = (v: unknown) => {
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
  };
  return { ownStore: raw.ownStore === true, consent: raw.consent === true, kept: raw.kept === true, paused: raw.paused === true, memories: n(raw.memories), conversations: n(raw.conversations), turns: n(raw.turns), notes: n(raw.notes) };
}

/** "Memories: 12 · Conversations: 3 · Messages: 40 · Notes: 2", or that nothing is kept. */
export function memoryKeptText(info: MemoryInfo): string {
  return info.kept ? pt('people.mem.kept', { memories: info.memories, conversations: info.conversations, turns: info.turns, notes: info.notes }) : pt('people.mem.keptNone');
}

export type MemoryAct = 'info' | 'export' | 'pause' | 'delete';

/** A refused memory request. "Not yours" says who may do that one thing. */
export function memoryReplyText(reply: { ok?: boolean; reason?: string } | null | undefined, act: MemoryAct, name: string): string {
  const reason = String(reply?.reason || '');
  if (reason === 'not_yours') return pt(`people.mem.notYours.${act}` as PeopleKey, { name });
  // A count that could not be read changed nothing: say only that it could not be read.
  if (act === 'info' && (reason === '' || reason === 'error')) return pt('people.mem.noInfo');
  return replyText(reply, 'memory');
}

/**
 * Something about who is at the screen that decides what the main process answers about a memory:
 * who it is, how sure, and whether they proved it. When this changes, the counts are read again.
 */
export const actorKey = (s: IdentityState): string => `${s.profileId}|${s.state}|${s.authenticated ? 1 : 0}`;
