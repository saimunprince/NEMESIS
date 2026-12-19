import { describe, expect, it, vi } from 'vitest';
import { AURAS, auraPalettes, jarvisAuraPalettes } from '../../services/orbLook';
import { themedPalettes } from '../../services/theme';
import { PALETTES } from './orbScene';
import { makeOrb } from './orbFactory';

const made = vi.hoisted(() => ({ holo: [] as unknown[], aura: [] as unknown[] }));
vi.mock('./orbScene', async (original) => ({
  ...(await original<typeof import('./orbScene')>()),
  createOrb: (_el: HTMLElement, options: unknown) => {
    made.holo.push(options);
    return {};
  },
}));
vi.mock('./auraScene', () => ({
  createAura: (_el: HTMLElement, options: unknown) => {
    made.aura.push(options);
    return {};
  },
}));

describe('the orb for the look in use', () => {
  it('the holographic orb in the theme now shown', () => {
    makeOrb(document.createElement('div'), { quality: 'balanced' }, { style: 'holo', colours: AURAS.female_soulmate, own: false });
    expect(made.holo.at(-1)).toEqual({ quality: 'balanced', palettes: themedPalettes(PALETTES) });
  });

  it("the aura in Jarvis's colours by default: each state the holo orb's own", () => {
    makeOrb(document.createElement('div'), { quality: 'balanced' }, { style: 'aura', colours: AURAS.female_bestie, own: false });
    const palettes = jarvisAuraPalettes(themedPalettes(PALETTES));
    expect(made.aura.at(-1)).toEqual({ quality: 'balanced', palettes });
    expect(palettes.idle.equator).toBe(PALETTES.idle[0]);
    expect(palettes.thinking.equator).toBe(PALETTES.thinking[0]);
    expect(palettes.error.accent).toBe(PALETTES.error[4]);
  });

  it("the aura in the character's colours when she wears her own", () => {
    makeOrb(document.createElement('div'), { quality: 'lightweight', compact: true }, { style: 'aura', colours: AURAS.female_bestie, own: true });
    expect(made.aura.at(-1)).toEqual({ quality: 'lightweight', compact: true, palettes: auraPalettes(AURAS.female_bestie) });
  });
});
