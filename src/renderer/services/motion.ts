/**
 * Reduced motion (plan R17): on when the user switches it on in Settings → Interface, or when the
 * operating system asks for less animation and the user lets the app follow it (on unless the user
 * turned it off, which keeps the behaviour this app always had). Both are kept in this page's
 * local storage. `html[data-motion="reduced"]` lets the stylesheet calm everything down; the
 * animation loops listen for `nx:motion` or read reducedMotion() / motionPace() each frame.
 *
 * Owner's rule (13 Dec 2026): the orb is always moving while it can be seen. Reduced motion does
 * not stop it: the orb turns and breathes at GENTLE_PACE of its usual speed, with smaller swings.
 * The stylesheet's own @media (prefers-reduced-motion) rules still follow the system whatever the
 * follow switch says: they are plain CSS and cannot read it.
 */
const KEY = 'jarvis-next:reduce-motion';
const FOLLOW_KEY = 'jarvis-next:motion-follow-system';
export const MOTION_EVENT = 'nx:motion';

/** How fast the orb moves under reduced motion, against its usual speed. First value, not measured. */
export const GENTLE_PACE = 0.3;
/** How far the orb's swings (swell, waves, twinkle) reach under reduced motion. First value. */
export const GENTLE_SWING = 0.4;
/** The least time between the 2D core's frames under reduced motion: 20 frames a second. First value. */
export const GENTLE_FRAME_MS = 50;

export function motionPreference(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether the system's reduced-motion choice counts. On unless the user turned it off. */
export function followSystemMotion(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) !== '0';
  } catch {
    return true;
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
  return motionPreference() || (followSystemMotion() && systemReducedMotion());
}

/** 1 at full motion, GENTLE_PACE under reduced motion. Never 0: the orb keeps moving. */
export function motionPace(): number {
  return reducedMotion() ? GENTLE_PACE : 1;
}

/** The page flag carries the user's own switch; the system's choice reaches the stylesheet by @media. */
export function applyMotion(): void {
  if (typeof document === 'undefined') return;
  if (motionPreference()) document.documentElement.dataset.motion = 'reduced';
  else delete document.documentElement.dataset.motion;
}

function changed(): void {
  applyMotion();
  window.dispatchEvent(new Event(MOTION_EVENT));
}

export function setMotionPreference(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* not kept */
  }
  changed();
}

export function setFollowSystemMotion(on: boolean): void {
  try {
    if (on) localStorage.removeItem(FOLLOW_KEY);
    else localStorage.setItem(FOLLOW_KEY, '0');
  } catch {
    /* not kept */
  }
  changed();
}
