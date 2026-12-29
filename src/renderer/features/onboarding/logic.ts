import type { IpcClient } from '../../services/ipc';
import type { VoiceConfig } from '../../types/ipc';
import { announceProfileChange } from '../profile/logic';

/**
 * First run: name, language, character, memory, the AI brain, a microphone check.
 *
 * "Done" is the flag `jarvis_onboarding_seen` in this page's storage (main.js seeds it for smoke
 * runs). The name also goes into the user profile (load-user-profile / save-user-profile).
 */
export const SEEN_KEY = 'jarvis_onboarding_seen';
export const NAME_KEY = 'jarvis_onboarding_name';
/** D7: what Finish ended with, kept in the window's session storage across the reload a new language causes. */
export const AFTER_KEY = 'jarvis_onboarding_after';
export const MAX_NAME = 40;

export const STEPS = ['name', 'language', 'character', 'memory', 'brain', 'mic', 'done'] as const;
export type Step = (typeof STEPS)[number];

export type LanguageMode = 'auto' | 'en' | 'bn';
export type CharacterChoice = 'male_jarvis' | 'female_soulmate';

export interface Answers {
  name: string;
  language: LanguageMode;
  character: CharacterChoice;
  /** Setup run again while another character (not one of the two offered here) is active, and none picked: leave it. */
  keepCharacter?: boolean;
  memoryOn: boolean;
  /** `memory:status` could not be read (or memory is off for the whole app): the step showed no switch, so Finish sends nothing. */
  memoryUnknown?: boolean;
}

export interface FlowState {
  step: Step;
  answers: Answers;
}

export type FlowAction =
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'go'; step: Step }
  | { type: 'set'; patch: Partial<Answers> };

export function needsOnboarding(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(SEEN_KEY) !== 'true';
  } catch {
    return false; // no storage: never trap the user in setup
  }
}

export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

/** Can the user move on from this step? Only the name step asks for something. */
export function canContinue(state: FlowState): boolean {
  if (state.step === 'name') return cleanName(state.answers.name).length > 0;
  return true;
}

export function initialState(answers?: Partial<Answers>): FlowState {
  return { step: 'name', answers: { name: '', language: 'auto', character: 'male_jarvis', memoryOn: true, ...answers } };
}

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  const i = STEPS.indexOf(state.step);
  switch (action.type) {
    case 'next':
      if (!canContinue(state) || i >= STEPS.length - 1) return state;
      return { ...state, step: STEPS[i + 1] };
    case 'back':
      return i > 0 ? { ...state, step: STEPS[i - 1] } : state;
    case 'go':
      return STEPS.includes(action.step) ? { ...state, step: action.step } : state;
    case 'set':
      return { ...state, answers: { ...state.answers, ...action.patch } };
    default:
      return state;
  }
}

export type BrainState = { kind: 'ready'; provider: string; local: boolean } | { kind: 'missing'; missing: string[] } | { kind: 'unknown' };

/** What the brain step says: ready (with which provider), or what is missing. */
export function brainState(config: VoiceConfig | { ok: false } | null | undefined): BrainState {
  if (!config || config.ok !== true) return { kind: 'unknown' };
  if (config.ready) return { kind: 'ready', provider: config.provider || '', local: config.provider === 'ollama' };
  return { kind: 'missing', missing: Array.isArray(config.missing) ? config.missing : [] };
}

export interface FinishResult {
  ok: boolean;
  failed: ('profile' | 'character' | 'memory' | 'language')[];
  /** The language changed: main reloads the window in a moment. */
  reloading: boolean;
}

/**
 * Save everything. The language goes last: changing it makes main reload the window.
 * The "done" flag is set even when a part fails (the user can change each thing later).
 */
export async function finishOnboarding(ipc: IpcClient, answers: Answers, storage: Pick<Storage, 'setItem'> | null, currentLanguage: LanguageMode): Promise<FinishResult> {
  const failed: FinishResult['failed'] = [];
  const name = cleanName(answers.name);

  const profile = await ipc.invoke('load-user-profile');
  const base = profile && typeof profile === 'object' && (profile as { ok?: boolean }).ok !== false ? (profile as Record<string, unknown>) : {};
  const saved = await ipc.invoke('save-user-profile', { location: '', ...base, name: name || base.name || '' });
  if (!saved || saved.ok === false || saved.success === false) failed.push('profile');
  // The avatar in the top bar reads the name again.
  else announceProfileChange();

  // The active character is one this screen does not offer, and the user picked neither: it stays.
  if (!answers.keepCharacter) {
    const character = await ipc.invoke('voice-beta:save-config', { characterId: answers.character });
    if (!character || character.ok !== true) failed.push('character');
  }

  // Unknown status: the user was shown no switch, and "not paused" here would un-pause a memory that was paused on purpose.
  if (!answers.memoryUnknown) {
    const memory = await ipc.invoke('memory:set-paused', { paused: !answers.memoryOn });
    // Memory switched off for the whole app answers enabled:false; there is nothing to pause then.
    if (!memory || (memory.ok !== true && (memory as { enabled?: boolean }).enabled !== false)) failed.push('memory');
  }

  try {
    storage?.setItem(SEEN_KEY, 'true');
    if (name) storage?.setItem(NAME_KEY, name);
  } catch {
    /* storage full or blocked: the profile still has the name */
  }

  let reloading = false;
  if (answers.language !== currentLanguage) {
    const lang = await ipc.invoke('language:set', { mode: answers.language });
    if (!lang || lang.success !== true) failed.push('language');
    else reloading = lang.changed === true;
  }
  return { ok: failed.length === 0, failed, reloading };
}

export interface SetupOutcome {
  failed: FinishResult['failed'];
  /** The first run (not opened again from Settings): the tour starts once after it. */
  first: boolean;
}

const PARTS: readonly string[] = ['profile', 'character', 'memory', 'language'];

/** D7: the window is about to load again (new language): keep what Finish ended with for the page that comes next. */
export function saveSetupOutcome(storage: Pick<Storage, 'setItem'> | null | undefined, outcome: SetupOutcome): void {
  try {
    storage?.setItem(AFTER_KEY, JSON.stringify({ failed: outcome.failed, first: outcome.first }));
  } catch {
    /* no session storage: the parts are not shown after the reload */
  }
}

/** Read the kept outcome once (it is removed). Only known part names are let through. */
export function takeSetupOutcome(storage: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined): SetupOutcome | null {
  try {
    const raw = storage?.getItem(AFTER_KEY);
    if (!raw) return null;
    storage?.removeItem(AFTER_KEY);
    const got = JSON.parse(raw) as { failed?: unknown; first?: unknown } | null;
    if (!got || typeof got !== 'object') return null;
    const failed = (Array.isArray(got.failed) ? got.failed : []).filter((p): p is SetupOutcome['failed'][number] => typeof p === 'string' && PARTS.includes(p));
    return { failed, first: got.first === true };
  } catch {
    return null;
  }
}

/** Skip: mark setup as seen without changing anything. */
export function skipOnboarding(storage: Pick<Storage, 'setItem'> | null): void {
  try {
    storage?.setItem(SEEN_KEY, 'true');
  } catch {
    /* ignore */
  }
}

/** Microphone level 0..1 from time-domain samples (RMS, scaled so normal speech reads ~0.3–0.8). */
export function micLevel(samples: ArrayLike<number>): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = (samples[i] - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

export const HEARD_LEVEL = 0.12;
