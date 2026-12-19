import { useEffect, useState } from 'react';
import { CHARACTER_EVENT } from '../services/persona';
import { ORB_LOOK_EVENT, ORB_LOOK_KEYS, currentLook, lookKey } from '../services/orbLook';
import { THEME_EVENT, shownAccent } from '../services/theme';

/** The look, and the accent that recolours the aura (Jarvis's change_look). */
const readKey = (): string => `${lookKey(currentLook())}|${shownAccent()?.join(',') ?? ''}`;

/**
 * A key for the orb's look that changes when the character, the person's orb choice or the
 * accent changes: in this window (the events) or in another (the storage event). An orb made
 * with the key among its effect's dependencies is rebuilt in the new look.
 */
export function useOrbLookKey(): string {
  const [key, setKey] = useState(readKey);
  useEffect(() => {
    const read = () => setKey(readKey());
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || ORB_LOOK_KEYS.includes(e.key)) read();
    };
    window.addEventListener(CHARACTER_EVENT, read);
    window.addEventListener(ORB_LOOK_EVENT, read);
    window.addEventListener(THEME_EVENT, read);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHARACTER_EVENT, read);
      window.removeEventListener(ORB_LOOK_EVENT, read);
      window.removeEventListener(THEME_EVENT, read);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return key;
}
