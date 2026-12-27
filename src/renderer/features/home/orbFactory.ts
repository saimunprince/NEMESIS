/**
 * The orb for the look in use (services/orbLook.ts): the holographic one, coloured by the theme,
 * or the aura, in Jarvis's colours (or, when chosen, the character's own). Loaded on its own with the 3D scenes; the home, the
 * floating window and the wallpaper all make their orb here, so all three follow the character.
 */
import { themedPalettes } from '../../services/theme';
import { auraPalettes, currentLook, jarvisAuraPalettes, type OrbLook } from '../../services/orbLook';
import type { CoreState } from '../../state/coreState';
import { PALETTES, createOrb, type Orb, type OrbOptions } from './orbScene';
import { createAura } from './auraScene';

export type MakeOrbOptions = Omit<OrbOptions, 'palettes'> & {
  /** A colour whose hue the calm states take (the cockpit's own accent). The warning colours keep theirs. */
  tint?: number;
};

/** The states that keep their own colour under a tint: they mean something by it. */
const KEEP_COLOUR: ReadonlySet<CoreState> = new Set<CoreState>(['approval', 'error', 'completed']);

const hueOf = (hex: number): number => {
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

/** `hex` with the hue of `tint`, its own lightness and saturation kept. */
export function withHue(hex: number, tint: number): number {
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  const h = hueOf(tint);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const to = (v: number) => Math.round((v + m) * 255);
  return (to(r1) << 16) | (to(g1) << 8) | to(b1);
}

/** The palettes with every calm state moved to the tint's hue. */
export function tinted<T extends Readonly<Record<CoreState, readonly number[]>>>(palettes: T, tint: number | undefined): T {
  if (tint === undefined) return palettes;
  const out = {} as Record<CoreState, readonly number[]>;
  for (const state of Object.keys(palettes) as CoreState[]) out[state] = KEEP_COLOUR.has(state) ? palettes[state] : palettes[state].map((c) => withHue(c, tint));
  return out as T;
}

export function makeOrb(container: HTMLElement, { tint, ...options }: MakeOrbOptions, look: OrbLook = currentLook()): Orb {
  const holo = tinted(themedPalettes(PALETTES), tint);
  if (look.style === 'aura') {
    // Jarvis's colours by default, changing with what is going on; her own when chosen in Settings.
    const palettes = look.own ? auraPalettes(look.colours) : jarvisAuraPalettes(holo);
    return createAura(container, { ...options, palettes });
  }
  return createOrb(container, { ...options, palettes: holo });
}
