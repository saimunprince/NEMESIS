import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import { BUILT_INS, COMPANION_ID } from '../../services/persona';
import { PRESET_BN, PRESET_EN, nameExample, tagText, taglineText } from './presetStrings';

const byId = (id: string) => BUILT_INS.find((b) => b.id === id)!;

describe('ready-made characters in the interface language', () => {
  afterEach(() => setLanguage('en'));

  it('every ready-made character has a tagline key, and every tag has one, in both languages', () => {
    for (const b of BUILT_INS) {
      expect(PRESET_EN[`char.tagline.${b.id}` as keyof typeof PRESET_EN]).toBe(b.tagline);
      for (const tag of b.tags) expect(PRESET_EN[`char.tag.${tag}` as keyof typeof PRESET_EN]).toBe(tag);
    }
    for (const key of Object.keys(PRESET_EN)) expect(PRESET_BN[key as keyof typeof PRESET_BN]).toMatch(/[ঀ-৿]/);
  });

  it('English shows the stored words; Bangla shows the translation; the data is not changed', () => {
    const gf = byId('female_girlfriend');
    expect(taglineText(gf)).toBe('Sweet on you, quick to tease');
    setLanguage('bn');
    expect(taglineText(gf)).toBe(PRESET_BN['char.tagline.female_girlfriend']);
    expect(tagText(gf, 'Teasing')).toBe(PRESET_BN['char.tag.Teasing']);
    expect(taglineText(byId(COMPANION_ID))).toBe(PRESET_BN['char.tagline.female_soulmate']);
    expect(gf.tagline).toBe('Sweet on you, quick to tease');
  });

  it("a user's own character keeps its own words", () => {
    setLanguage('bn');
    const own = { id: 'custom_x', builtIn: false, tagline: 'My own line' };
    expect(taglineText(own)).toBe('My own line');
    expect(tagText(own, 'Romantic')).toBe('Romantic');
  });

  it('sample names follow the voice', () => {
    expect(nameExample('female')).toBe(PRESET_EN['char.nameExampleFemale']);
    expect(nameExample('male')).toBe(PRESET_EN['char.nameExampleMale']);
  });
});
