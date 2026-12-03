import type { IpcClient } from './ipc';
import type { BrainHealth } from '../types/ipc';

/**
 * The brain's provider health arrives only as events (`voice-beta:brain-health`). The app starts
 * this watch once, so the status page can show the latest report even when it opens later.
 */
let latest: { health: BrainHealth; at: number } | null = null;
let watching: IpcClient | null = null;
const listeners = new Set<() => void>();

export function watchBrainHealth(ipc: IpcClient): () => void {
  if (watching === ipc) return () => {};
  watching = ipc;
  const off = ipc.on('voice-beta:brain-health', (payload) => {
    latest = { health: payload as BrainHealth, at: Date.now() };
    listeners.forEach((fn) => fn());
  });
  return () => {
    off();
    if (watching === ipc) watching = null;
  };
}

export function latestBrainHealth(): { health: BrainHealth; at: number } | null {
  return latest;
}

export function onBrainHealth(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Tests only. */
export function resetBrainHealthForTests(): void {
  latest = null;
  watching = null;
  listeners.clear();
}
