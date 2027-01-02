import type { SectionId } from './SettingsView';

/**
 * The ids of the Settings sections, in the order of SECTIONS (SettingsView.tsx), for code that only
 * needs to know whether a name is a section (the app shell): Settings itself loads when first opened.
 * A test keeps this list and SECTIONS the same.
 */
export const SECTION_IDS: readonly SectionId[] = [
  'keys', 'brain', 'memory', 'voice', 'gesture', 'safety', 'facelock', 'people', 'notify', 'startup', 'interface', 'teach',
  'profile', 'account', 'billing', 'mail', 'home', 'map', 'connectors', 'phone', 'about',
];
