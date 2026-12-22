import { useSyncExternalStore } from 'react';

/**
 * Which lane is in use: "new" (Jarvis Voice) or "classic" (typed jobs run on the background work
 * desk).
 *
 * The choice lives in localStorage `jarvis_voice_lane`, as "beta" (new) or "standard" (classic).
 * Every window of the app is served from the same address, so they read and write the same value.
 */
export type Lane = 'new' | 'classic';

export const LANE_KEY = 'jarvis_voice_lane';
/** Fired on this window when the lane changes here. */
export const LANE_EVENT = 'jarvis:lane-changed';

const STORED: Record<Lane, string> = { new: 'beta', classic: 'standard' };

/** The saved lane. Nothing saved (or storage closed) reads as "new". */
export function readLane(): Lane {
  try {
    return localStorage.getItem(LANE_KEY) === STORED.classic ? 'classic' : 'new';
  } catch {
    return 'new';
  }
}

/** Save the lane. False when the browser refused to store it (the choice then does not change). */
export function saveLane(lane: Lane): boolean {
  try {
    localStorage.setItem(LANE_KEY, STORED[lane]);
    if (localStorage.getItem(LANE_KEY) !== STORED[lane]) return false;
  } catch {
    return false;
  }
  window.dispatchEvent(new CustomEvent(LANE_EVENT, { detail: lane }));
  return true;
}

function subscribe(onChange: () => void): () => void {
  // "storage" covers another window of the app (the floating window).
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === LANE_KEY) onChange();
  };
  window.addEventListener(LANE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(LANE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** The lane, kept current. */
export function useLane(): Lane {
  return useSyncExternalStore(subscribe, readLane, () => 'new' as Lane);
}
