import { describe, expect, it } from 'vitest';
import { CUSTOM_KEY, cleanTools, listCustom, payloadFor, saveCustom } from './persona';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const OWN = { name: 'Friday', gender: 'female' as const, prompt: 'Cheerful and quick, teases a little, always encouraging.' };

describe('a character tool limit (plan A4)', () => {
  it('keeps only known words; nothing known means no limit', () => {
    expect(cleanTools(['web', 'fly', 'read_files'])).toEqual(['read_files', 'web']);
    expect(cleanTools(['none'])).toEqual(['none']);
    expect(cleanTools(['fly'])).toBeUndefined();
    expect(cleanTools('web')).toBeUndefined();
  });

  it('is saved with an own character and sent to the engine', () => {
    const store = memoryStorage();
    const made = saveCustom({ ...OWN, tools: ['web'] }, store);
    expect(made.ok).toBe(true);
    const entry = listCustom(store)[0];
    expect(entry.tools).toEqual(['web']);
    expect(payloadFor(entry, { name: '' }).tools).toEqual(['web']);
  });

  it('an empty limit means it only talks; no limit sends nothing', () => {
    const store = memoryStorage();
    saveCustom({ ...OWN, tools: [] }, store);
    expect(listCustom(store)[0].tools).toEqual(['none']);
    const other = memoryStorage();
    saveCustom(OWN, other);
    const entry = listCustom(other)[0];
    expect(entry.tools).toBeUndefined();
    expect(payloadFor(entry, { name: '' })).not.toHaveProperty('tools');
    expect(JSON.parse(other.getItem(CUSTOM_KEY) || '[]')[0]).not.toHaveProperty('tools');
  });
});
