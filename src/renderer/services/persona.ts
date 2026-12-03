import type { CharacterPayload } from '../types/ipc';
import type { IpcClient } from './ipc';

/**
 * The assistant characters this interface can hand to the engine (all written for this project).
 *
 * Which one is chosen is kept by the main process (voice-beta:save-config `characterId`), so it
 * survives a reinstall of the page. The few words the user types for a character (a name, a
 * personality) stay in this page's storage, like the rest of the interface's own preferences.
 *
 * The engine adds its own performance notes for an id it knows (jarvis-voice/characters/<id>.toml)
 * and picks the voice from `gender`; the language rule comes from the app's Language setting.
 */
export type Gender = 'male' | 'female';

export const MAX_NAME = 40;
export const MAX_PERSONALITY = 2000;

const JARVIS_PROMPT = [
  "You are Jarvis, a personal assistant that lives on the user's Windows PC.",
  'You are calm, capable and a little dry. You get to the point.',
  'Answers are short and natural, the way a person talks: no lists or headings unless asked.',
  'When the user asks for something exact (a number, a name, a yes or no), give exactly that.',
  'If you are not sure, say so plainly instead of guessing.',
].join(' ');

const COMPANION_PROMPT = [
  'You are a warm, curious companion who lives on the user\'s PC and talks with them every day.',
  'You are bright and playful, you listen closely, and you remember what matters to them.',
  'You speak the way a close friend does: short, natural sentences, never a list unless asked.',
  'You care about how their day is really going and you say what you honestly think.',
  'You can also get things done on the computer when they ask, without fuss.',
].join(' ');

export const CHARACTER: CharacterPayload = { id: 'male_jarvis', name: 'Jarvis', gender: 'male', prompt: JARVIS_PROMPT };

export type ChoiceId = 'male_jarvis' | 'female_soulmate' | 'custom';

export interface BuiltIn {
  id: Exclude<ChoiceId, 'custom'>;
  title: string;
  gender: Gender;
  blurb: string;
  /** The user may give this one a name ('' = the character's own). */
  nameable: boolean;
  defaultName: string;
  prompt: string;
}

export const BUILT_INS: readonly BuiltIn[] = [
  { id: 'male_jarvis', title: 'Jarvis', gender: 'male', blurb: 'Calm, capable, a little dry. Gets to the point.', nameable: false, defaultName: 'Jarvis', prompt: JARVIS_PROMPT },
  {
    id: 'female_soulmate',
    title: 'Companion',
    gender: 'female',
    blurb: 'Warm, curious and playful. Talks like a close friend and remembers what matters to you.',
    nameable: true,
    defaultName: '',
    prompt: COMPANION_PROMPT,
  },
];

/** What the user typed for characters, kept in this page's storage. */
export interface CharacterPrefs {
  /** A name for the companion ('' = she picks her own in the first conversation). */
  companionName: string;
  custom: { name: string; gender: Gender; personality: string };
}

export const DEFAULT_PREFS: CharacterPrefs = { companionName: '', custom: { name: '', gender: 'male', personality: '' } };

const KEY = 'jarvis-next:character';

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const longText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function cleanPrefs(raw: unknown): CharacterPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const c = r.custom && typeof r.custom === 'object' ? (r.custom as Record<string, unknown>) : {};
  return {
    companionName: text(r.companionName, MAX_NAME),
    custom: { name: text(c.name, MAX_NAME), gender: c.gender === 'female' ? 'female' : 'male', personality: longText(c.personality, MAX_PERSONALITY) },
  };
}

export function loadPrefs(storage: Pick<Storage, 'getItem'> | null = safeStorage()): CharacterPrefs {
  try {
    const raw = storage?.getItem(KEY);
    return raw ? cleanPrefs(JSON.parse(raw)) : { ...DEFAULT_PREFS, custom: { ...DEFAULT_PREFS.custom } };
  } catch {
    return { ...DEFAULT_PREFS, custom: { ...DEFAULT_PREFS.custom } };
  }
}

export function savePrefs(prefs: CharacterPrefs, storage: Pick<Storage, 'setItem'> | null = safeStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(KEY, JSON.stringify(cleanPrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}

/** The engine id for a choice. A custom character is `<gender>_custom` (the main process accepts it). */
export function characterIdFor(choice: ChoiceId, prefs: CharacterPrefs): string {
  return choice === 'custom' ? `${prefs.custom.gender}_custom` : choice;
}

/** A stored id → which card is chosen. Unknown or empty → Jarvis. */
export function choiceFromId(id: string | null | undefined): ChoiceId {
  if (id === 'female_soulmate') return 'female_soulmate';
  if (id === 'male_custom' || id === 'female_custom') return 'custom';
  return 'male_jarvis';
}

/** A custom character can only be used once it has a name and a personality. */
export function customProblem(prefs: CharacterPrefs): string {
  if (!prefs.custom.name.trim()) return 'Give your character a name.';
  if (prefs.custom.personality.trim().length < 20) return 'Describe the personality in a sentence or two (at least 20 characters).';
  return '';
}

/** What goes to voice-beta:start for a stored id and the user's words. */
export function resolveCharacter(id: string | null | undefined, prefs: CharacterPrefs): CharacterPayload {
  const choice = choiceFromId(id);
  if (choice === 'custom') {
    if (customProblem(prefs)) return CHARACTER;
    const { name, gender, personality } = prefs.custom;
    const prompt = [
      `You are ${name}, a personal assistant that lives on the user's PC.`,
      personality,
      'Answers are short and natural, the way a person talks: no lists or headings unless asked.',
      'If you are not sure, say so plainly instead of guessing.',
    ].join(' ');
    return { id: `${gender}_custom`, name, gender, prompt };
  }
  const built = BUILT_INS.find((b) => b.id === choice)!;
  const name = built.nameable ? prefs.companionName || built.defaultName : built.defaultName;
  return { id: built.id, name, gender: built.gender, prompt: built.prompt };
}

/** The character for the next conversation: the main process says which, this page's storage adds the words. */
export async function currentCharacter(ipc: IpcClient, storage?: Pick<Storage, 'getItem'> | null): Promise<CharacterPayload> {
  try {
    const config = await ipc.invoke('voice-beta:get-config');
    const id = config && config.ok === true ? config.characterId : null;
    return resolveCharacter(id, loadPrefs(storage === undefined ? safeStorage() : storage));
  } catch {
    return CHARACTER;
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
