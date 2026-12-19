/**
 * The orb for the look in use (services/orbLook.ts): the holographic one, coloured by the theme,
 * or the aura, coloured by the character. Loaded on its own with the 3D scenes; the home, the
 * floating window and the wallpaper all make their orb here, so all three follow the character.
 */
import { themedPalettes } from '../../services/theme';
import { auraPalettes, currentLook, type OrbLook } from '../../services/orbLook';
import { PALETTES, createOrb, type Orb, type OrbOptions } from './orbScene';
import { createAura } from './auraScene';

export type MakeOrbOptions = Omit<OrbOptions, 'palettes'>;

export function makeOrb(container: HTMLElement, options: MakeOrbOptions, look: OrbLook = currentLook()): Orb {
  if (look.style === 'aura') return createAura(container, { ...options, palettes: auraPalettes(look.colours) });
  return createOrb(container, { ...options, palettes: themedPalettes(PALETTES) });
}
