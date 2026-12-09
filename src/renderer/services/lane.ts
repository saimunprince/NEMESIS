import { useSyncExternalStore } from 'react';

/**
 * Which voice assistant is in use: "new" (Jarvis Voice) or "classic" (the original assistant, whose
 * PC work runs on the background work desk).
 *
 * The choice lives where the classic interface keeps it: localStorage `jarvis_voice_lane`, as
 * "beta" (new) or "standard" (classic). Both interfaces are served from the same address, so they
 * read and write the same value. (The `get/save-voice-assistant-mode` channels hold an older
 * setting; classic no longer reads its value and always writes "unified" to it.)
 */
export type Lane = 'new' | 'classic';

export const LANE_KEY = 'jarvis_voice_lane';
/** Fired on this window when the lane changes here. */
export const LANE_EVENT = 'jarvis:lane-changed';

const STORED: Record<Lane, string> = { new: 'beta', classic: 'standard' };

/** The saved lane. Nothing saved (or storage closed) reads as "new", the same default classic uses. */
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
  // "storage" covers another window of the app (the classic page, the floating window).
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
