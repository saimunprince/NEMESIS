import { afterEach, describe, expect, it } from 'vitest';
import { assistantName, brandOf, cleanName, setAssistantName, withName } from './name';
import { setLanguage, t } from './index';
import { spokenName } from '../services/persona';

afterEach(() => {
  setAssistantName('Jarvis');
  setLanguage('en');
});

describe('assistant name (plan R9)', () => {
  it('keeps every string as written under the factory name', () => {
    expect(assistantName()).toBe('Jarvis');
    expect(withName('Type to Jarvis Voice')).toBe('Type to Jarvis Voice');
  });

  it('puts the chosen name into strings, the brand and capitals', () => {
    setAssistantName('Nova');
    expect(withName('Type to Jarvis Voice')).toBe('Type to Nova Voice');
    expect(withName('J.A.R.V.I.S.')).toBe('N.O.V.A.');
    expect(withName('JARVIS 1:01 PM')).toBe('NOVA 1:01 PM');
    expect(withName('জার্ভিস শুনছে')).toBe('Nova শুনছে');
    expect(t('app.brand')).toBe('N.O.V.A.');
  });

  it('leaves real folder and file names alone', () => {
    setAssistantName('Nova');
    expect(withName('Saved in Documents\\Jarvis Data\\notes')).toBe('Saved in Documents\\Jarvis Data\\notes');
    expect(withName('Close Jarvis.exe first')).toBe('Close Jarvis.exe first');
  });

  it('a value given through a placeholder is not renamed', () => {
    setAssistantName('Nova');
    expect(t('iface.nameHint', { factory: 'Jarvis' })).toContain('Factory name: Jarvis');
  });

  it('a ready-made character answers with the name; a name the user gave the character wins', () => {
    setAssistantName('Nova');
    const builtIn = { id: 'jarvis', name: 'Jarvis', gender: 'male' as const, tagline: '', tags: [], prompt: 'x', builtIn: true };
    expect(spokenName(builtIn, { name: '' })).toBe('Nova');
    expect(spokenName(builtIn, { name: 'Friday' })).toBe('Friday');
  });

  it('accepts names of 2 to 24 letters in any script', () => {
    expect(cleanName('  Nova  ')).toBe('Nova');
    expect(cleanName('নোভা')).toBe('নোভা');
    expect(cleanName('X')).toBe('');
    expect(cleanName('1Nova')).toBe('');
    expect(cleanName('<script>')).toBe('');
    expect(brandOf("O'Neil")).toBe('O.N.E.I.L.');
  });
});
