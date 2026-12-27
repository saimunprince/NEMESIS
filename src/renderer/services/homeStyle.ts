import { useSyncExternalStore } from 'react';

/**
 * Which home screen is shown: the classic one, or the cockpit (ITACHI adoption plan, wave 3).
 * The cockpit is a preview and off unless chosen. Saved in localStorage `jarvis_home_style`.
 */
export type HomeStyle = 'classic' | 'cockpit';

export const HOME_STYLE_KEY = 'jarvis_home_style';
export const HOME_STYLE_EVENT = 'jarvis:home-style-changed';

/** The saved style. Nothing saved, anything unknown, or storage closed reads as "classic". */
export function readHomeStyle(): HomeStyle {
  try {
    return localStorage.getItem(HOME_STYLE_KEY) === 'cockpit' ? 'cockpit' : 'classic';
  } catch {
    return 'classic';
  }
}

/** Save the style. False when the browser refused to store it (the choice then does not change). */
export function saveHomeStyle(style: HomeStyle): boolean {
  try {
    localStorage.setItem(HOME_STYLE_KEY, style);
    if (localStorage.getItem(HOME_STYLE_KEY) !== style) return false;
  } catch {
    return false;
  }
  window.dispatchEvent(new CustomEvent(HOME_STYLE_EVENT, { detail: style }));
  return true;
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === HOME_STYLE_KEY) onChange();
  };
  window.addEventListener(HOME_STYLE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(HOME_STYLE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

export function useHomeStyle(): HomeStyle {
  return useSyncExternalStore(subscribe, readHomeStyle, () => 'classic' as HomeStyle);
}
