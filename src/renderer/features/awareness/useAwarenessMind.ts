import { useEffect, useRef } from 'react';
import type { IpcClient } from '../../services/ipc';
import { CHARACTER, currentPersona } from '../../services/persona';
import { awarenessEnabled } from '../../services/awareness';
import { AwarenessBrain } from './brain';

interface MindInputs {
  /** Jarvis's lock screen is up, or its state is not known yet: Awareness does nothing. */
  locked: boolean;
  /** A conversation turn is under way or someone is speaking: no thought starts, nothing is said. */
  busy: boolean;
  /** Hand Jarvis a line to say first (useJarvis `cue`). */
  cue: (text: string) => Promise<boolean>;
}

/**
 * Keeps the Awareness mind running for as long as the app shell is mounted (features/awareness/brain.ts),
 * whichever screen is shown. Called once, by the shell: the Awareness menu only shows and switches
 * the mind it is handed, it never makes one.
 */
export function useAwarenessMind(ipc: IpcClient, { locked, busy, cue }: MindInputs): AwarenessBrain {
  const live = useRef({ locked, busy, cue });
  live.current = { locked, busy, cue };
  const brain = useRef<AwarenessBrain | null>(null);
  if (!brain.current) {
    brain.current = new AwarenessBrain({
      ipc,
      locked: () => live.current.locked,
      busy: () => live.current.busy,
      cue: (text) => live.current.cue(text),
      persona: async () => {
        const { character: c, awareness } = await currentPersona(ipc);
        return { id: c.id, name: c.name || CHARACTER.name, prompt: c.prompt, awareness };
      },
    });
  }

  // As the app opens: on only when the saved setting says on. Off is also told to the main
  // process, which then drops an old day's notes.
  useEffect(() => {
    const mind = brain.current!;
    void (awarenessEnabled() ? mind.start() : mind.stop());
    return () => mind.dispose();
  }, []);

  useEffect(() => brain.current?.refresh(), [locked, busy]);

  return brain.current;
}
