/**
 * Reduced motion: on when Windows asks for less animation, or when the user switches it on in
 * Settings → Interface (kept in this page's local storage). `html[data-motion="reduced"]` lets the
 * stylesheet calm everything down; the core visual listens for `nx:motion`.
 */
const KEY = 'jarvis-next:reduce-motion';
export const MOTION_EVENT = 'nx:motion';

export function motionPreference(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function systemReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

export function reducedMotion(): boolean {
  return motionPreference() || systemReducedMotion();
}

export function applyMotion(): void {
  if (typeof document === 'undefined') return;
  if (motionPreference()) document.documentElement.dataset.motion = 'reduced';
  else delete document.documentElement.dataset.motion;
}

export function setMotionPreference(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* not kept */
  }
  applyMotion();
  window.dispatchEvent(new Event(MOTION_EVENT));
}
