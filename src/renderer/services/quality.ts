/**
 * Visual quality of the core and the command centre.
 *
 *   cinematic    every layer: more particles, glow, neural links at full density
 *   balanced     the same picture with fewer particles and lighter glow
 *   lightweight  no glow, few particles, lower frame rates: for small or busy PCs
 *
 * "auto" (the default) picks from what the browser reports about this PC. The choice is kept in
 * this page's local storage; the core listens for `nx:quality`.
 */
export type Quality = 'cinematic' | 'balanced' | 'lightweight';
export type QualityChoice = Quality | 'auto';

const KEY = 'jarvis-next:quality';
export const QUALITY_EVENT = 'nx:quality';
export const QUALITIES: readonly Quality[] = ['cinematic', 'balanced', 'lightweight'];

export interface Hardware {
  cores?: number;
  /** navigator.deviceMemory, in GB (Chromium rounds it down and caps it at 8). */
  memoryGb?: number;
}

/** The quality a PC gets when the user has not chosen one. Unknown hardware gets the middle one. */
export function qualityFor(hw: Hardware): Quality {
  const cores = Number(hw.cores) || 0;
  const mem = Number(hw.memoryGb) || 0;
  if ((cores > 0 && cores <= 4) || (mem > 0 && mem <= 4)) return 'lightweight';
  if (cores >= 8 && mem >= 8) return 'cinematic';
  return 'balanced';
}

export function readHardware(): Hardware {
  if (typeof navigator === 'undefined') return {};
  return { cores: navigator.hardwareConcurrency, memoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory };
}

export function qualityChoice(): QualityChoice {
  try {
    const saved = localStorage.getItem(KEY);
    return saved && (QUALITIES as readonly string[]).includes(saved) ? (saved as Quality) : 'auto';
  } catch {
    return 'auto';
  }
}

export function currentQuality(): Quality {
  const choice = qualityChoice();
  return choice === 'auto' ? qualityFor(readHardware()) : choice;
}

export function applyQuality(): void {
  if (typeof document !== 'undefined') document.documentElement.dataset.quality = currentQuality();
}

export function setQualityChoice(choice: QualityChoice): void {
  try {
    if (choice === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    /* not kept */
  }
  applyQuality();
  window.dispatchEvent(new Event(QUALITY_EVENT));
}

/** What each quality costs the core: how much it draws and how often. */
export interface CoreBudget {
  particles: number;
  /** Canvas shadow blur for the rings, px (0 = none: the expensive part). */
  glow: number;
  /** Lines between neighbouring particles drawn at most per frame. */
  links: number;
  /** Frames per second while nothing happens, and the cap while something does (0 = display rate). */
  calmFps: number;
  activeFps: number;
}

export const BUDGETS: Record<Quality, CoreBudget> = {
  // Owner (19 Dec 2026): the orb moves super smoothly, at rest too: the two upper levels draw every
  // display frame whatever the state; only the lightweight level saves frames.
  cinematic: { particles: 1800, glow: 10, links: 90, calmFps: 0, activeFps: 0 },
  balanced: { particles: 1100, glow: 6, links: 48, calmFps: 0, activeFps: 0 },
  lightweight: { particles: 480, glow: 0, links: 16, calmFps: 15, activeFps: 30 },
};
