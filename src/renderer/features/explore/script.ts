/**
 * The Explore tour's script: six chapters, each a few stops. Every stop points at a real control of
 * this interface and says only what that control does today.
 *
 * Every stop is read as text. The recorded narration it once played (dist/tour/voice) was a
 * re-recording of a reference product's lines and was removed for licence reasons (23 Dec 2026,
 * docs/SOURCE_PROVENANCE.md, PROV-02).
 */
export type ChapterId = 'talk' | 'modes' | 'yours' | 'screen' | 'always' | 'help';

export const CHAPTERS: readonly ChapterId[] = ['talk', 'modes', 'yours', 'screen', 'always', 'help'];

export interface ExploreStep {
  id: string;
  chapter: ChapterId;
  /** What to point at; none (or not on screen) = the card sits in the middle. */
  target?: string;
}

const nav = (page: string) => `.nx-topnav-item[data-page="${page}"]`;
const SETTINGS = '[data-tour="settings"]';

export const EXPLORE_STEPS: readonly ExploreStep[] = [
  { id: 'intro', chapter: 'talk' },
  { id: 'talk', chapter: 'talk', target: '.nx-rb-mic' },
  { id: 'ptt', chapter: 'talk', target: SETTINGS },
  { id: 'type', chapter: 'talk', target: '.nx-omni' },
  { id: 'chat', chapter: 'talk', target: '[aria-controls="nx-drawer"]' },

  { id: 'brain', chapter: 'modes', target: SETTINGS },
  { id: 'privacy', chapter: 'modes', target: '.nx-privacy' },

  { id: 'character', chapter: 'yours', target: nav('character') },
  { id: 'memory', chapter: 'yours', target: nav('memory') },
  { id: 'skills', chapter: 'yours', target: nav('skills') },

  { id: 'world', chapter: 'screen', target: nav('world') },
  { id: 'visual', chapter: 'screen', target: nav('visual') },
  { id: 'notes', chapter: 'screen', target: nav('notes') },
  { id: 'launcher', chapter: 'screen', target: '[data-tour="launcher"]' },

  { id: 'desktop', chapter: 'always', target: '.nx-desk' },
  { id: 'remote', chapter: 'always', target: SETTINGS },
  { id: 'startup', chapter: 'always', target: SETTINGS },

  { id: 'facelock', chapter: 'help', target: SETTINGS },
  { id: 'safety', chapter: 'help', target: SETTINGS },
  { id: 'status', chapter: 'help', target: nav('status') },
  { id: 'explore', chapter: 'help', target: '[data-tour="explore"]' },
  { id: 'outro', chapter: 'help', target: '.nx-rb-mic' },
];

/** The first stop of a chapter. */
export function chapterStart(steps: readonly ExploreStep[], chapter: ChapterId): number {
  return Math.max(0, steps.findIndex((s) => s.chapter === chapter));
}

/** How long a stop stays up when nothing is spoken: reading time for its words. */
export function readingMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(12_000, Math.max(4_000, words * 420));
}
