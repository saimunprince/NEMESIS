import { describe, expect, it } from 'vitest';
import { SECTIONS } from './SettingsView';
import { SECTION_IDS } from './sectionIds';

// The app shell knows the sections by this list, so that Settings itself can load when first opened.
describe('Settings section ids', () => {
  it('are the sections of Settings, in the same order', () => {
    expect([...SECTION_IDS]).toEqual(SECTIONS.map((s) => s.id));
  });
});
