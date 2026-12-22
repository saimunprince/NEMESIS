import { useEffect, useRef } from 'react';
import type { IpcClient } from '../services/ipc';
import type { Jarvis } from './useJarvis';

/** One signal from the whole-PC push-to-talk key (electron/services/push-to-talk.js `_emit`). */
export type PttKeySignal = 'press' | 'hold' | 'release' | 'tap';

const SIGNALS: readonly PttKeySignal[] = ['press', 'hold', 'release', 'tap'];

/**
 * What the push-to-talk key does to the talk turn (QA-INV-03): pressing it opens the microphone,
 * letting go (or a short tap, which is a press already let go) ends the turn. `held` is whether this
 * hook opened a turn that is still open. Returns the call to make, or null for none.
 *
 * Only while the voice is on and the user chose push-to-talk in Settings (off by default:
 * 'conversation' is the default way of listening); behind the lock screen nothing opens.
 */
export function pttKeyAction(
  signal: unknown,
  ctx: { voiceOn: boolean; listenMode: 'conversation' | 'ptt'; locked: boolean; held: boolean },
): 'start' | 'end' | null {
  if (!SIGNALS.includes(signal as PttKeySignal)) return null;
  if (signal === 'release' || signal === 'tap') return ctx.held ? 'end' : null;
  // 'press' opens; 'hold' only repeats it (opens if the press was missed).
  if (ctx.held || ctx.locked || !ctx.voiceOn || ctx.listenMode !== 'ptt') return null;
  return 'start';
}

/** The main window listens for the push-to-talk key and turns it into talk turns. */
export function usePttKey(ipc: IpcClient, jarvis: Jarvis, locked = false): void {
  const live = useRef({ jarvis, locked });
  live.current = { jarvis, locked };
  const held = useRef(false);

  useEffect(() => {
    const off = ipc.on('ptt:event', (event) => {
      const { jarvis: j, locked: shut } = live.current;
      const action = pttKeyAction(event?.type, {
        voiceOn: j.state.voice === 'on',
        listenMode: j.state.listenMode,
        locked: shut,
        held: held.current,
      });
      if (action === 'start') {
        held.current = true;
        j.talk(true);
      } else if (action === 'end') {
        held.current = false;
        j.talk(false);
      }
    });
    return () => {
      off();
      // A key still down when the page goes: let go, so the microphone is not left open.
      if (held.current) {
        held.current = false;
        live.current.jarvis.talk(false);
      }
    };
  }, [ipc]);

  // The voice went off while the key was down: the turn is gone with it.
  const voiceOn = jarvis.state.voice === 'on';
  useEffect(() => {
    if (!voiceOn) held.current = false;
  }, [voiceOn]);
}
