import { useEffect, useRef, useState } from 'react';
import { CLAP_EVENT, clapEnabled, listenForClaps, type ClapListener } from '../services/clap';
import { AUDIO_EVENT } from '../services/audioDevices';

export type ClapState = 'off' | 'listening' | 'error';

/**
 * Listens for a double clap while the setting is on and `idle` is true (no conversation, not
 * locked). The microphone is released the moment either stops being true.
 */
export function useDoubleClap(idle: boolean, onClap: () => void, listen: typeof listenForClaps = listenForClaps): ClapState {
  const [enabled, setEnabled] = useState(clapEnabled);
  const [state, setState] = useState<ClapState>('off');
  const [round, setRound] = useState(0);
  const onClapRef = useRef(onClap);
  onClapRef.current = onClap;

  useEffect(() => {
    const onSetting = () => setEnabled(clapEnabled());
    const onDevice = () => setRound((r) => r + 1);
    window.addEventListener(CLAP_EVENT, onSetting);
    window.addEventListener(AUDIO_EVENT, onDevice);
    return () => {
      window.removeEventListener(CLAP_EVENT, onSetting);
      window.removeEventListener(AUDIO_EVENT, onDevice);
    };
  }, []);

  useEffect(() => {
    if (!enabled || !idle) {
      setState('off');
      return undefined;
    }
    let live = true;
    let listener: ClapListener | null = null;
    listen(() => onClapRef.current()).then(
      (l) => {
        if (!live) l.stop();
        else {
          listener = l;
          setState('listening');
        }
      },
      () => {
        if (live) setState('error');
      },
    );
    return () => {
      live = false;
      listener?.stop();
    };
  }, [enabled, idle, round, listen]);

  return state;
}
