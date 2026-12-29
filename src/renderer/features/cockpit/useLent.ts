import { useEffect, useRef } from 'react';

/** A top-bar pop-up shown alone in the cockpit's frame (App.tsx, cockpit:page). */
export interface Lent {
  lent?: boolean;
  /** It was put away from inside: the frame can go. */
  onLent?: () => void;
}

/** Opens the pop-up when it is lent, closes it when it is given back, and says when the user closed it. */
export function useLent(lent: boolean, up: boolean, open: () => void, close: () => void, onLent?: () => void): void {
  const now = useRef({ open, close, onLent });
  now.current = { open, close, onLent };
  const stood = useRef(false);
  useEffect(() => {
    stood.current = false;
    if (!lent) return undefined;
    now.current.open();
    return () => now.current.close();
  }, [lent]);
  useEffect(() => {
    if (!lent) return;
    if (up) stood.current = true;
    else if (stood.current) { stood.current = false; now.current.onLent?.(); }
  }, [lent, up]);
}
