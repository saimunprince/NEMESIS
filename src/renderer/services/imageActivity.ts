import { useSyncExternalStore } from 'react';

/**
 * Is a picture request on its way to Google right now? (Feature B6: the engine's make_image /
 * edit_image tools, jarvis-voice/jarvis_voice/images.py.)
 *
 * services/voiceSession.ts marks a picture tool's run here from the engine's `jarvis-activity`
 * messages (working → step_done), and clears everything when the turn ends or the call drops, so
 * the privacy strip's flag (features/images/ImageFlag.tsx) is on for exactly as long as one runs.
 */
export const IMAGE_TOOLS: ReadonlySet<string> = new Set(['make_image', 'edit_image']);

const running = new Set<string>();
const listeners = new Set<() => void>();
let snapshot = 0;

function changed(): void {
  snapshot = running.size;
  for (const listener of listeners) listener();
}

/** A picture tool started (its activity id). */
export function imageStarted(id: string): void {
  if (running.has(id)) return;
  running.add(id);
  changed();
}

/** A picture tool finished, failed or was stopped. */
export function imageEnded(id: string): void {
  if (!running.delete(id)) return;
  changed();
}

/** The turn is over or the call dropped: nothing can still be running. */
export function imagesIdle(): void {
  if (running.size === 0) return;
  running.clear();
  changed();
}

export function imagesRunning(): number {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How many picture requests are on their way to Google now (0 = none). */
export function useImagesRunning(): number {
  return useSyncExternalStore(subscribe, imagesRunning, imagesRunning);
}
