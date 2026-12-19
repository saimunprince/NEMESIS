/**
 * How the orb looks for the character in use.
 *
 * Two orbs share one interface (features/home/orbScene.ts's Orb):
 *   holo   the holographic shells and lines, cool cyan: Jarvis and the male characters
 *   aura   a breathing cloud of light (auraScene.ts), warm: the female characters
 * Each female character has her own colours; a character made in the editor takes the
 * companion's. A person can also pin one orb for every character (Settings > Interface).
 * An accent colour (Jarvis's change_look, or Settings > Look) recolours the aura too.
 */
import { CORE_STATES, type CoreState } from '../state/coreState';
import { ACTIVE_KEY, activeCharacter, type CharacterEntry, type Store } from './persona';
import { shownAccent } from './theme';

export type OrbStyle = 'holo' | 'aura';
/** The person's choice: follow the character, or always one orb. */
export type OrbStyleChoice = 'character' | OrbStyle;

export const ORB_STYLE_KEY = 'jarvis-next:orb-style';
/** Sent on this window when the choice changes; other windows hear the storage event. */
export const ORB_LOOK_EVENT = 'jarvis:orb-look';
/** The storage keys whose change can change the look (for the other windows' storage event). */
export const ORB_LOOK_KEYS: readonly string[] = [ORB_STYLE_KEY, ACTIVE_KEY];

/** The aura's three colours (0xRRGGBB): the body at the equator, the poles, and where light gathers. */
export interface AuraColours {
  equator: number;
  pole: number;
  accent: number;
}
/** One state's colours and brightness (1 = as made). */
export interface AuraState extends AuraColours {
  glow: number;
}
export type AuraPalettes = Record<CoreState, AuraState>;

/** Each female character's colours. Warm on the whole; each one her own. */
export const AURAS: Readonly<Record<string, AuraColours>> = {
  // The companion: rose with a peach light at the poles.
  female_soulmate: { equator: 0xff3d8b, pole: 0xff9a62, accent: 0xffd3e2 },
  // Deep rose, pink at the poles.
  female_girlfriend: { equator: 0xff2a6d, pole: 0xff8fb8, accent: 0xffd8e8 },
  // Rose turning to amber: warm and settled.
  female_partner: { equator: 0xff5c8a, pole: 0xffb46b, accent: 0xffe4c8 },
  // Coral and gold: bright.
  female_bestie: { equator: 0xff6b5e, pole: 0xffcf5c, accent: 0xfff0c4 },
  // Violet into magenta: sharp.
  female_assistant: { equator: 0xa94dff, pole: 0xff4fa8, accent: 0xf0d8ff },
  // Lavender and sea green: calm.
  female_listener: { equator: 0x9b8cff, pole: 0x5ee6d0, accent: 0xe8e2ff },
};
const FEMALE_DEFAULT = AURAS.female_soulmate;

export interface OrbLook {
  style: OrbStyle;
  /** The aura's colours; for the holo orb they are not used. */
  colours: AuraColours;
}

function pick(storage?: Store | null): Store | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function styleChoice(storage?: Store | null): OrbStyleChoice {
  let raw: string | null = null;
  try {
    raw = pick(storage)?.getItem(ORB_STYLE_KEY) ?? null;
  } catch {
    /* no storage: follow the character */
  }
  return raw === 'holo' || raw === 'aura' ? raw : 'character';
}

export function setStyleChoice(choice: OrbStyleChoice, storage?: Store | null): void {
  const store = pick(storage);
  try {
    if (choice === 'character') store?.removeItem(ORB_STYLE_KEY);
    else store?.setItem(ORB_STYLE_KEY, choice);
  } catch {
    /* not kept; this window still changes */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ORB_LOOK_EVENT));
}

/** The look for a character under a choice. */
export function lookFor(entry: Pick<CharacterEntry, 'id' | 'gender'>, choice: OrbStyleChoice = 'character'): OrbLook {
  const colours = AURAS[entry.id] ?? FEMALE_DEFAULT;
  if (choice !== 'character') return { style: choice, colours };
  return { style: entry.gender === 'female' ? 'aura' : 'holo', colours };
}

/** The look now: the active character's, under the person's choice. */
export function currentLook(storage?: Store | null): OrbLook {
  const store = pick(storage);
  return lookFor(activeCharacter(store), styleChoice(store));
}

/** A short text that changes exactly when what is drawn changes (to rebuild an orb on it). */
export function lookKey(look: OrbLook): string {
  if (look.style === 'holo') return 'holo';
  const { equator, pole, accent } = look.colours;
  return `aura:${equator}:${pole}:${accent}`;
}

const channels = (hex: number): [number, number, number] => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];

/** `a` moved a part `t` (0-1) of the way to `b`. */
export function mixHex(a: number, b: number, t: number): number {
  const x = channels(a);
  const y = channels(b);
  const k = Math.max(0, Math.min(1, t));
  const [r, g, bl] = x.map((c, i) => Math.round(c + (y[i] - c) * k));
  return (r << 16) | (g << 8) | bl;
}

const WHITE = 0xffffff;

/** An accent colour as the aura's three: the accent itself, a warmer light at the poles, and its pale tint. */
function fromAccent([r, g, b]: readonly [number, number, number]): AuraColours {
  const base = (r << 16) | (g << 8) | b;
  return { equator: base, pole: mixHex(base, 0xffd0a0, 0.35), accent: mixHex(base, WHITE, 0.62) };
}

/**
 * Each state's colours, from the character's. Listening and speaking stay hers, a little brighter;
 * thinking leans towards violet; the states that mean something everywhere keep their meaning
 * (green for done, amber for a question waiting, red for a fault), turned warm enough to sit with her.
 */
export function auraPalettes(base: AuraColours, accent: readonly [number, number, number] | null = shownAccent()): AuraPalettes {
  const c = accent ? fromAccent(accent) : base;
  const toward = (target: number, t: number, glow = 1): AuraState => ({
    equator: mixHex(c.equator, target, t),
    pole: mixHex(c.pole, target, t * 0.7),
    accent: mixHex(c.accent, WHITE, 0.2),
    glow,
  });
  const lighter = (t: number, glow: number): AuraState => ({
    equator: mixHex(c.equator, WHITE, t * 0.6),
    pole: mixHex(c.pole, WHITE, t),
    accent: mixHex(c.accent, WHITE, t),
    glow,
  });
  const out = {} as AuraPalettes;
  for (const state of CORE_STATES) {
    switch (state) {
      case 'offline':
        out[state] = { ...c, glow: 0.62 };
        break;
      case 'starting':
        out[state] = lighter(0.1, 0.85);
        break;
      case 'listening':
        out[state] = lighter(0.14, 1.1);
        break;
      case 'transcribing':
        out[state] = lighter(0.24, 1.12);
        break;
      case 'speaking':
        out[state] = lighter(0.08, 1.2);
        break;
      case 'thinking':
        out[state] = toward(0x7b5cff, 0.42, 1.05);
        break;
      case 'tool':
        out[state] = toward(0x6a8cff, 0.36, 1.05);
        break;
      case 'vision':
        out[state] = toward(0x8aa0ff, 0.4, 1.05);
        break;
      case 'memory':
        out[state] = toward(0x5cffd0, 0.3, 1.05);
        break;
      case 'completed':
        out[state] = toward(0x3dffb0, 0.45, 1.1);
        break;
      case 'approval':
        out[state] = { equator: 0xffa63d, pole: 0xff7a5c, accent: 0xffe2b8, glow: 0.95 };
        break;
      case 'error':
        out[state] = { equator: 0xff3b5c, pole: 0xc8203e, accent: 0xff9aac, glow: 0.9 };
        break;
      default:
        out[state] = { ...c, glow: 1 };
    }
  }
  return out;
}
