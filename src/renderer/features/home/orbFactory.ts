/**
 * The orb for the look in use (services/orbLook.ts): the holographic one, coloured by the theme,
 * or the aura, in Jarvis's colours (or, when chosen, the character's own). Loaded on its own with the 3D scenes; the home, the
 * floating window and the wallpaper all make their orb here, so all three follow the character.
 */
import { themedPalettes } from '../../services/theme';
import { auraPalettes, currentLook, jarvisAuraPalettes, type OrbLook } from '../../services/orbLook';
import { PALETTES, createOrb, type Orb, type OrbOptions } from './orbScene';
import { createAura } from './auraScene';

export type MakeOrbOptions = Omit<OrbOptions, 'palettes'>;

export function makeOrb(container: HTMLElement, options: MakeOrbOptions, look: OrbLook = currentLook()): Orb {
  if (look.style === 'aura') {
    // Jarvis's colours by default, changing with what is going on; her own when chosen in Settings.
    const palettes = look.own ? auraPalettes(look.colours) : jarvisAuraPalettes(themedPalettes(PALETTES));
    return createAura(container, { ...options, palettes });
  }
  return createOrb(container, { ...options, palettes: themedPalettes(PALETTES) });
}
