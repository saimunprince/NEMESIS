import type { CharacterPayload } from '../types/ipc';
import type { IpcClient } from './ipc';
import { PRESETS } from './characterPresets';
import { assistantName, withName } from '../i18n/name';

/**
 * The assistant characters: the ready-made ones, the ones the user wrote, and which one is in use.
 *
 * Everything is kept where the classic interface keeps it, so both interfaces show the same
 * characters and the same choice:
 *   JARVIS_ACTIVE_CHARACTER_ID   the id in use
 *   JARVIS_CHARACTERS_V1         the user's own characters (at most 24)
 *   JARVIS_PERSONA_V1            per character: the name it gives, its age, what it calls the user
 *   GEMINI_VOICE_NAME            the classic lane's voice name (follows the character's gender)
 * The id in use is also saved by the main process (voice-beta:save-config `characterId`), which
 * the first-run screen writes too.
 *
 * What reaches the engine (voice-beta:start `character`): id, name, gender, prompt. The engine
 * picks the voice from `gender` and adds its own performance notes for an id it knows
 * (jarvis-voice/characters/<id>.toml). The language rule comes from the app's Language setting.
 */
export type Gender = 'male' | 'female';

export const MAX_NAME = 40;
export const MIN_NAME = 2;
export const MIN_PROMPT = 20;
export const MAX_PROMPT = 2500;
export const MAX_AWARENESS = 1200;
export const MAX_CUSTOM = 24;
export const MAX_CALLS_YOU = 24;
const MIN_AGE = 18;
const MAX_AGE = 60;

/** The ages offered for companion characters (adult ages, as in the classic interface). */
export const AGES: Record<Gender, readonly number[]> = { female: [21, 24, 27, 31], male: [24, 27, 31, 36] };

export const ACTIVE_KEY = 'JARVIS_ACTIVE_CHARACTER_ID';
export const CUSTOM_KEY = 'JARVIS_CHARACTERS_V1';
export const TOUCH_KEY = 'JARVIS_PERSONA_V1';
const VOICE_KEY = 'GEMINI_VOICE_NAME';
const VOICE_CHOSEN_KEY = 'JARVIS_VOICE_CHOICE_MADE';
/** The last `characterId` of the main process this page has followed (see `followConfig`). */
export const SEEN_KEY = 'jarvis-next:character-config-seen';
/** What an earlier version of this page kept: a companion name and one own character. Read only. */
export const LEGACY_KEY = 'jarvis-next:character';

/** Fired on `window` when the character in use changes or is edited (the classic event name). */
export const CHARACTER_EVENT = 'jarvis:character-changed';

export const DEFAULT_ID = 'male_jarvis';
export const COMPANION_ID = 'female_soulmate';

export interface CharacterEntry {
  id: string;
  /** The role or the name the user gave an own character. */
  name: string;
  gender: Gender;
  tagline: string;
  tags: readonly string[];
  prompt: string;
  awareness?: string;
  /** An own character: the ready-made one it was started from. */
  basedOn?: string;
  /** Plan A4: an own character's tool limit (permission words). Missing = no limit; ['none'] = it only talks. */
  tools?: readonly CharacterTool[];
  builtIn: boolean;
  createdAt?: number;
  updatedAt?: number;
}

/** The user's touches on one character. */
export interface Touch {
  /** The name the character gives when asked ('' = its default). */
  name: string;
  age?: number;
  /** What the character calls the user ('' = nothing set). */
  callsYou?: string;
}

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const COMPANION_PROMPT = [
  "You are a warm, curious companion who lives on the user's PC and talks with them every day.",
  'You are bright and playful, you listen closely, and you remember what matters to them.',
  'You speak the way a close friend does: short, natural sentences, never a list unless asked.',
  'You care about how their day is really going and you say what you honestly think.',
  'You can also get things done on the computer when they ask, without fuss.',
].join(' ');

/** Ready-made characters: the nine shared with the classic interface, then this interface's Companion. */
export const BUILT_INS: readonly CharacterEntry[] = [
  ...PRESETS.map((p) => ({ ...p, builtIn: true })),
  { id: COMPANION_ID, name: 'Companion', gender: 'female', tagline: 'Warm, curious and playful', tags: ['Warm', 'Curious', 'Playful'], prompt: COMPANION_PROMPT, builtIn: true },
];

const JARVIS = BUILT_INS.find((b) => b.id === DEFAULT_ID)!;

/** Characters that behave like staff (the rest are companions: they can have an age). */
const PROFESSIONAL = new Set(['female_assistant', 'female_listener', 'male_jarvis', 'male_mentor']);

export function kindOf(entry: CharacterEntry): 'professional' | 'companion' {
  return PROFESSIONAL.has(entry.builtIn ? entry.id : entry.basedOn || '') ? 'professional' : 'companion';
}

// ---------- text cleaning (the same limits the classic interface applies) ----------

const block = (v: unknown, max: number) =>
  String(v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
const line = (v: unknown, max: number) => block(v, max).replace(/\s+/g, ' ');

function cleanAge(v: unknown): number | undefined {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= MIN_AGE && n <= MAX_AGE ? n : undefined;
}

function safeStorage(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
const pick = (storage: Store | null | undefined): Store | null => (storage === undefined ? safeStorage() : storage);

function read(storage: Store | null, key: string): string | null {
  try {
    return storage ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}
function write(storage: Store | null, key: string, value: string | null): boolean {
  try {
    if (!storage) return false;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
function readJson(storage: Store | null, key: string): unknown {
  const raw = read(storage, key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ---------- the user's own characters ----------

/** Plan A4: what a character's tool limit can allow (the engine's skill permission words). */
export const CHARACTER_TOOLS = ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages'] as const;
export type CharacterTool = (typeof CHARACTER_TOOLS)[number] | 'none';

/** A tool limit as stored: known words in order; ['none'] when the limit allows nothing; undefined = no limit. */
export function cleanTools(raw: unknown): CharacterTool[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const words = CHARACTER_TOOLS.filter((word) => raw.includes(word));
  return words.length ? [...words] : raw.includes('none') ? ['none'] : undefined;
}

function cleanCustom(raw: unknown): CharacterEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = String(r.id || '');
  if (!id.startsWith('custom_') || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  const name = line(r.name, MAX_NAME);
  const prompt = block(r.prompt, MAX_PROMPT);
  if (!name || prompt.length < MIN_PROMPT) return null;
  const awareness = block(r.awareness, MAX_AWARENESS);
  const basedOn = PRESETS.find((p) => p.id === String(r.basedOn || ''))?.id;
  const createdAt = Number(r.createdAt) || Date.now();
  const tools = cleanTools(r.tools);
  return {
    id,
    name,
    gender: r.gender === 'male' ? 'male' : 'female',
    tagline: '',
    tags: [],
    prompt,
    ...(awareness ? { awareness } : {}),
    ...(basedOn ? { basedOn } : {}),
    ...(tools ? { tools } : {}),
    builtIn: false,
    createdAt,
    updatedAt: Number(r.updatedAt) || createdAt,
  };
}

export function listCustom(storage?: Store | null): CharacterEntry[] {
  const raw = readJson(pick(storage), CUSTOM_KEY);
  return Array.isArray(raw) ? raw.map(cleanCustom).filter((c): c is CharacterEntry => c !== null).slice(0, MAX_CUSTOM) : [];
}

function writeCustom(list: CharacterEntry[], storage: Store | null): boolean {
  // Only the fields the classic interface stores.
  const rows = list.map(({ id, name, gender, prompt, awareness, basedOn, tools, createdAt, updatedAt }) => ({ id, name, gender, prompt, awareness, basedOn, tools, createdAt, updatedAt }));
  return write(storage, CUSTOM_KEY, JSON.stringify(rows));
}

function newId(): string {
  try {
    return `custom_${crypto.randomUUID()}`;
  } catch {
    return `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export interface CustomInput {
  /** Set to change an existing own character. */
  id?: string;
  name: string;
  gender: Gender;
  prompt: string;
  awareness?: string;
  basedOn?: string;
  /** Plan A4: undefined = no limit; [] or ['none'] = it only talks. */
  tools?: readonly CharacterTool[];
}

export type CustomProblem = 'name' | 'prompt' | 'duplicate' | 'full' | 'storage';
export type CustomResult = { ok: true; character: CharacterEntry } | { ok: false; problem: CustomProblem };

/** What stops these words from being saved as an own character ('' = nothing). */
export function customProblem(input: CustomInput, storage?: Store | null): CustomProblem | '' {
  const name = line(input.name, MAX_NAME);
  if (name.length < MIN_NAME) return 'name';
  if (block(input.prompt, MAX_PROMPT).length < MIN_PROMPT) return 'prompt';
  const list = listCustom(storage);
  if (list.some((c) => c.id !== input.id && c.name.toLowerCase() === name.toLowerCase())) return 'duplicate';
  if (!list.some((c) => c.id === input.id) && list.length >= MAX_CUSTOM) return 'full';
  return '';
}

/** Add an own character, or change one (by `id`). */
export function saveCustom(input: CustomInput, storage?: Store | null): CustomResult {
  const store = pick(storage);
  const problem = customProblem(input, store);
  if (problem) return { ok: false, problem };
  const list = listCustom(store);
  const now = Date.now();
  const awareness = block(input.awareness, MAX_AWARENESS);
  const basedOn = PRESETS.find((p) => p.id === input.basedOn)?.id;
  const tools = input.tools === undefined ? undefined : cleanTools(input.tools.length ? input.tools : ['none']);
  const at = list.findIndex((c) => c.id === input.id);
  const character: CharacterEntry = {
    id: at >= 0 ? list[at].id : newId(),
    name: line(input.name, MAX_NAME),
    gender: input.gender === 'male' ? 'male' : 'female',
    tagline: '',
    tags: [],
    prompt: block(input.prompt, MAX_PROMPT),
    ...(awareness ? { awareness } : {}),
    ...(basedOn ? { basedOn } : {}),
    ...(tools ? { tools } : {}),
    builtIn: false,
    createdAt: at >= 0 ? list[at].createdAt : now,
    updatedAt: now,
  };
  if (at >= 0) list[at] = character;
  else list.push(character);
  if (!writeCustom(list, store)) return { ok: false, problem: 'storage' };
  if (read(store, ACTIVE_KEY) === character.id) {
    write(store, VOICE_KEY, voiceNameFor(character.gender));
    announce(character, 'edited');
  }
  return { ok: true, character };
}

/** Remove an own character. If it was in use, the default of its voice takes over; that id is returned. */
export function deleteCustom(id: string, storage?: Store | null): { ok: boolean; nowActive?: string } {
  const store = pick(storage);
  const list = listCustom(store);
  const gone = list.find((c) => c.id === id);
  if (!gone) return { ok: true };
  if (!writeCustom(list.filter((c) => c.id !== id), store)) return { ok: false };
  const touches = readTouches(store);
  if (touches[id]) {
    delete touches[id];
    writeTouches(touches, store);
  }
  if (read(store, ACTIVE_KEY) !== id) return { ok: true };
  const next = BUILT_INS.find((b) => b.id === (gone.gender === 'female' ? 'female_girlfriend' : DEFAULT_ID))!;
  setActiveLocal(next, store);
  announce(next, 'switched');
  return { ok: true, nowActive: next.id };
}

export function listCharacters(storage?: Store | null): CharacterEntry[] {
  return [...BUILT_INS, ...listCustom(storage)];
}

export function findCharacter(id: string | null | undefined, storage?: Store | null): CharacterEntry | undefined {
  if (!id) return undefined;
  return BUILT_INS.find((b) => b.id === id) ?? listCustom(storage).find((c) => c.id === id);
}

// ---------- name, age, what they call you ----------

export function readTouches(storage?: Store | null): Record<string, Touch> {
  const raw = readJson(pick(storage), TOUCH_KEY);
  const out: Record<string, Touch> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const v = value as Record<string, unknown>;
    const name = line(v.name, MAX_NAME);
    const age = cleanAge(v.age);
    const callsYou = line(v.callsYou, MAX_CALLS_YOU);
    if (name || age || callsYou) out[id] = { name, ...(age ? { age } : {}), ...(callsYou ? { callsYou } : {}) };
  }
  return out;
}

function writeTouches(all: Record<string, Touch>, storage: Store | null): boolean {
  return write(storage, TOUCH_KEY, Object.keys(all).length ? JSON.stringify(all) : null);
}

export function touchFor(id: string, storage?: Store | null): Touch {
  const store = pick(storage);
  const kept = readTouches(store)[id];
  if (kept) return kept;
  // The Companion's name from an earlier version of this page.
  if (id === COMPANION_ID) {
    const old = readJson(store, LEGACY_KEY) as { companionName?: unknown } | null;
    const name = line(old?.companionName, MAX_NAME);
    if (name) return { name };
  }
  return { name: '' };
}

/** A given name must have at least two letters; empty means "the default". */
export function touchProblem(touch: Touch): 'name' | '' {
  const name = line(touch.name, MAX_NAME);
  return name && name.length < MIN_NAME ? 'name' : '';
}

/** Keep the touches for one character (an empty one is removed). Age is kept for companions only. */
export function saveTouch(entry: CharacterEntry, touch: Touch, storage?: Store | null): boolean {
  const store = pick(storage);
  const name = line(touch.name, MAX_NAME);
  const age = kindOf(entry) === 'companion' ? cleanAge(touch.age) : undefined;
  const callsYou = line(touch.callsYou, MAX_CALLS_YOU);
  const all = readTouches(store);
  if (name || age || callsYou) all[entry.id] = { name, ...(age ? { age } : {}), ...(callsYou ? { callsYou } : {}) };
  else delete all[entry.id];
  if (!writeTouches(all, store)) return false;
  if (read(store, ACTIVE_KEY) === entry.id) announce(entry, 'edited');
  return true;
}

/** Quick picks for "what they call you": the user's own name first, when it is known. */
export function quickPicks(entry: CharacterEntry, userName = ''): string[] {
  const own = line(userName, MAX_CALLS_YOU);
  const usual = kindOf(entry) === 'companion' ? ['Jaan', 'Baby'] : ['Sir', 'Boss'];
  return own ? [own, ...usual.filter((u) => u.toLowerCase() !== own.toLowerCase())] : usual;
}

/**
 * The name the character gives when asked. A ready-made role without a given name answers as
 * "Jarvis" (the classic rule); the Companion without one chooses her own in the first conversation.
 */
export function spokenName(entry: CharacterEntry, touch: Touch): string {
  const given = line(touch.name, MAX_NAME);
  if (given) return given;
  if (entry.id === COMPANION_ID) return '';
  // A ready-made role answers with the assistant's name (Settings › Interface; factory "Jarvis", plan R9).
  return entry.builtIn ? assistantName() : entry.name;
}

/** The name shown in lists: the given name, else the role. */
export function shownName(entry: CharacterEntry, touch: Touch): string {
  // Plan R9: a built-in character named after the app shows the app's chosen name.
  return line(touch.name, MAX_NAME) || (entry.builtIn ? withName(entry.name) : entry.name);
}

/** The personality as the engine gets it: the age and "what they call you" lines, then the text. */
export function composePrompt(entry: CharacterEntry, touch: Touch): string {
  const extra: string[] = [];
  if (touch.age && kindOf(entry) === 'companion') extra.push(`You are ${touch.age} years old.`);
  if (touch.callsYou) extra.push(`You call them "${touch.callsYou}" — naturally, where it fits, not in every line.`);
  const text = entry.prompt.trim();
  return extra.length ? `${extra.join(' ')}\n${text}` : text;
}

/** The engine's id: the character's own for a ready-made one, `<gender>_custom` for the user's. */
export function engineIdFor(entry: CharacterEntry): string {
  return entry.builtIn ? entry.id : `${entry.gender}_custom`;
}

export function payloadFor(entry: CharacterEntry, touch: Touch): CharacterPayload {
  const payload: CharacterPayload = { id: engineIdFor(entry), name: spokenName(entry, touch), gender: entry.gender, prompt: composePrompt(entry, touch) };
  return entry.tools?.length ? { ...payload, tools: [...entry.tools] } : payload;
}

/** What this character looks out for with Awareness on: its own text, else that of its template. */
export function awarenessFor(entry: CharacterEntry): string {
  return (entry.awareness || '').trim() || (BUILT_INS.find((b) => b.id === entry.basedOn)?.awareness || '').trim();
}

/** The default character as the engine gets it (Jarvis, nothing changed). */
export const CHARACTER: CharacterPayload = payloadFor(JARVIS, { name: '' });

// ---------- which one is in use ----------

/** The classic lane's voice names; the new engine has the same pair in its own settings. */
const voiceNameFor = (gender: Gender) => (gender === 'female' ? 'Aoede' : 'Charon');

function announce(entry: CharacterEntry, reason: 'switched' | 'edited'): void {
  try {
    window.dispatchEvent(new CustomEvent(CHARACTER_EVENT, { detail: { id: entry.id, name: entry.name, gender: entry.gender, reason } }));
  } catch {
    /* no window (tests of pure parts) */
  }
}

function setActiveLocal(entry: CharacterEntry, storage: Store | null): boolean {
  const ok = write(storage, ACTIVE_KEY, entry.id);
  write(storage, VOICE_KEY, voiceNameFor(entry.gender));
  write(storage, VOICE_CHOSEN_KEY, 'true');
  return ok;
}

/** An own character written in an earlier version of this page becomes one of the shared list. */
function adoptLegacyCustom(storage: Store | null): CharacterEntry | undefined {
  const old = readJson(storage, LEGACY_KEY) as { custom?: { name?: unknown; gender?: unknown; personality?: unknown } } | null;
  const c = old?.custom;
  if (!c) return undefined;
  const name = line(c.name, MAX_NAME);
  const same = listCustom(storage).find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (same) return same;
  const made = saveCustom({ name, gender: c.gender === 'female' ? 'female' : 'male', prompt: String(c.personality ?? '') }, storage);
  return made.ok ? made.character : undefined;
}

/**
 * Follow the main process when its `characterId` changed without this page (the first-run screen
 * writes only that). Otherwise the stored id stands, which the classic interface also writes.
 */
export function followConfig(configId: string | null | undefined, storage?: Store | null): void {
  const store = pick(storage);
  if (!store || !configId || read(store, SEEN_KEY) === configId) return;
  const entry = configId === 'male_custom' || configId === 'female_custom' ? adoptLegacyCustom(store) : findCharacter(configId, store);
  if (entry && read(store, ACTIVE_KEY) !== entry.id) setActiveLocal(entry, store);
  write(store, SEEN_KEY, configId);
}

/** The character in use (Jarvis when nothing valid is stored). */
/** The name the character in use answers to now (its shown name), for labelling who said a reply. */
export function speakerName(storage?: Store | null): string {
  const entry = activeCharacter(storage);
  return shownName(entry, touchFor(entry.id, storage));
}

export function activeCharacter(storage?: Store | null): CharacterEntry {
  const store = pick(storage);
  return findCharacter(read(store, ACTIVE_KEY), store) ?? JARVIS;
}

export type ActivateResult = { ok: true } | { ok: false; message?: string; code?: string; storage?: boolean };

/** Put a character in use: the main process first, then the shared storage. */
export async function activate(ipc: IpcClient, entry: CharacterEntry, storage?: Store | null): Promise<ActivateResult> {
  const store = pick(storage);
  let res: unknown;
  try {
    res = await ipc.invoke('voice-beta:save-config', { characterId: entry.id });
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : undefined };
  }
  const r = (res ?? {}) as { ok?: boolean; message?: string; code?: string };
  if (r.ok !== true) return { ok: false, message: r.message, code: r.code };
  const before = read(store, ACTIVE_KEY);
  if (!setActiveLocal(entry, store)) return { ok: false, storage: true };
  write(store, SEEN_KEY, entry.id);
  if (before !== entry.id) announce(entry, 'switched');
  return { ok: true };
}

export interface CurrentPersona {
  entry: CharacterEntry;
  character: CharacterPayload;
  /** '' = go by the personality alone. */
  awareness: string;
}

/** The character for the next conversation, with its awareness text. */
export async function currentPersona(ipc: IpcClient, storage?: Store | null): Promise<CurrentPersona> {
  const store = pick(storage);
  let configId: string | null = null;
  try {
    const config = await ipc.invoke('voice-beta:get-config');
    configId = config && config.ok === true ? (config.characterId ?? null) : null;
  } catch {
    /* the stored choice still stands */
  }
  followConfig(configId, store);
  // No storage at all: the main process's id is all there is.
  const entry = store ? activeCharacter(store) : (BUILT_INS.find((b) => b.id === configId) ?? JARVIS);
  return { entry, character: payloadFor(entry, touchFor(entry.id, store)), awareness: awarenessFor(entry) };
}

/** The character for the next conversation as the engine gets it. */
export async function currentCharacter(ipc: IpcClient, storage?: Store | null): Promise<CharacterPayload> {
  return (await currentPersona(ipc, storage)).character;
}
