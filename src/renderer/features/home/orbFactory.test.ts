import { describe, expect, it, vi } from 'vitest';
import { AURAS, auraPalettes } from '../../services/orbLook';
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
    makeOrb(document.createElement('div'), { quality: 'balanced' }, { style: 'holo', colours: AURAS.female_soulmate });
    expect(made.holo.at(-1)).toEqual({ quality: 'balanced', palettes: themedPalettes(PALETTES) });
  });

  it("the aura in the character's colours", () => {
    makeOrb(document.createElement('div'), { quality: 'lightweight', compact: true }, { style: 'aura', colours: AURAS.female_bestie });
    expect(made.aura.at(-1)).toEqual({ quality: 'lightweight', compact: true, palettes: auraPalettes(AURAS.female_bestie) });
  });
});
