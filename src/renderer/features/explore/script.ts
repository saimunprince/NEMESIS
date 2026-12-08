/**
 * The Explore tour's script: six chapters, each a few stops. Every stop points at a real control of
 * this interface and says only what that control does today.
 *
 * `clip` names a line the classic interface ships as a recording
 * (dist/tour/voice/<character>-<clip>.mp3). A stop has one only where the recorded words are also
 * true here; the rest are read as text.
 */
export type ChapterId = 'talk' | 'modes' | 'yours' | 'screen' | 'always' | 'help';

export const CHAPTERS: readonly ChapterId[] = ['talk', 'modes', 'yours', 'screen', 'always', 'help'];

export interface ExploreStep {
  id: string;
  chapter: ChapterId;
  /** What to point at; none (or not on screen) = the card sits in the middle. */
  target?: string;
  clip?: string;
}

const nav = (page: string) => `.nx-topnav-item[data-page="${page}"]`;
const SETTINGS = '[data-tour="settings"]';

export const EXPLORE_STEPS: readonly ExploreStep[] = [
  { id: 'intro', chapter: 'talk', clip: 'intro' },
  { id: 'talk', chapter: 'talk', target: '.nx-rb-mic', clip: 'talk' },
  { id: 'ptt', chapter: 'talk', target: SETTINGS, clip: 'ptt' },
  { id: 'type', chapter: 'talk', target: '.nx-omni' },
  { id: 'chat', chapter: 'talk', target: '[aria-controls="nx-drawer"]', clip: 'chat' },

  { id: 'iface', chapter: 'modes', target: '[data-tour="classic"]' },
  { id: 'brain', chapter: 'modes', target: SETTINGS },
  { id: 'privacy', chapter: 'modes', target: '.nx-privacy' },

  { id: 'character', chapter: 'yours', target: nav('character'), clip: 'character' },
  { id: 'memory', chapter: 'yours', target: nav('memory'), clip: 'memory' },
  { id: 'skills', chapter: 'yours', target: nav('skills'), clip: 'skills' },

  { id: 'world', chapter: 'screen', target: nav('world') },
  { id: 'visual', chapter: 'screen', target: nav('visual'), clip: 'visual' },
  { id: 'notes', chapter: 'screen', target: nav('notes'), clip: 'notes' },
  { id: 'launcher', chapter: 'screen', target: '[data-tour="launcher"]' },

  { id: 'desktop', chapter: 'always', target: '.nx-desk', clip: 'floating' },
  { id: 'remote', chapter: 'always', target: SETTINGS },
  { id: 'startup', chapter: 'always', target: SETTINGS },

  { id: 'facelock', chapter: 'help', target: SETTINGS },
  { id: 'safety', chapter: 'help', target: SETTINGS },
  { id: 'status', chapter: 'help', target: nav('status') },
  { id: 'explore', chapter: 'help', target: '[data-tour="explore"]', clip: 'explore' },
  { id: 'outro', chapter: 'help', target: '.nx-rb-mic', clip: 'outro' },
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

/** Characters the classic interface recorded tour lines for, by engine id. */
const RECORDED: ReadonlySet<string> = new Set(['male_jarvis']);

export type VoiceReason = 'ok' | 'character' | 'language' | 'live';

/** Can the tour be spoken? The recordings are English lines in one character's own voice. */
export function voiceFor(characterId: string | null, uiLanguage: string, conversationLive: boolean): VoiceReason {
  if (conversationLive) return 'live';
  if (!characterId || !RECORDED.has(characterId)) return 'character';
  if (uiLanguage !== 'en') return 'language';
  return 'ok';
}

/** Where a recorded line lives, next to the app's other shared files (the page is served from dist/next). */
export function clipUrl(characterId: string, clip: string): string {
  return `../tour/voice/${characterId}-${clip}.mp3`;
}
