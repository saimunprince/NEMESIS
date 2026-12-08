import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { GestureState } from '../../types/ipc';
import { isGestureState } from '../settings/GestureSection';

/**
 * Gesture control as the main process reports it (electron/services/gesture-control.js):
 *   state   null until it answers
 *   missing it did not answer (not inside the app, or the service is not there)
 *   busy    a start or stop is on its way
 *   asked   a start or stop got no usable answer
 */
export interface Gesture {
  state: GestureState | null;
  missing: boolean;
  busy: boolean;
  asked: boolean;
  set(on: boolean): Promise<void>;
}

export function useGesture(ipc: IpcClient): Gesture {
  const [state, setState] = useState<GestureState | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    let live = true;
    void ipc.invoke('gesture:get-state').then((result) => {
      if (!live) return;
      if (isGestureState(result)) setState(result);
      else setMissing(true);
    });
    // Lock, sleep, Ctrl + Alt + G and a camera fault all switch it off from outside this page.
    const off = ipc.on('gesture:state', (next) => {
      if (isGestureState(next)) {
        setState(next);
        setMissing(false);
      }
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc]);

  const set = useCallback(
    async (on: boolean) => {
      setBusy(true);
      setAsked(false);
      const result = await ipc.invoke(on ? 'gesture:start' : 'gesture:stop');
      if (isGestureState(result)) setState(result);
      else setAsked(true);
      setBusy(false);
    },
    [ipc],
  );

  return { state, missing, busy, asked, set };
}

/** The camera is held from the moment gesture control starts until it is off again. */
export function cameraInUse(state: GestureState | null): boolean {
  return state !== null && state.phase !== 'off';
}
