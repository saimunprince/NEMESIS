import { useSyncExternalStore } from 'react';

/**
 * The microphone, when this interface opens it for a job of its own outside a conversation.
 *
 * One rule, the same as the camera's (services/camera.ts): such a job opens the microphone through
 * `holdMic`, which puts it on record before the microphone opens and takes it off only after its
 * tracks have stopped. The privacy strip reads that record (`useMicUses`), so the microphone
 * cannot be open for the job without its flag being on.
 *
 * One job uses this today: a person's voice samples (People). The conversation's microphone, the
 * wake word, the clap listener, meeting notes and the Feedback voice note are shown by their own
 * flags and are not on this record.
 */

export type MicUse = 'voice-enrol';

let uses: readonly MicUse[] = [];
const listeners = new Set<() => void>();

function setUses(next: MicUse[]): void {
  uses = Object.freeze(next);
  listeners.forEach((fn) => fn());
}

/** Every job holding the microphone right now (empty = none of them has it open). */
export function micUses(): readonly MicUse[] {
  return uses;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useMicUses(): readonly MicUse[] {
  return useSyncExternalStore(subscribe, micUses, micUses);
}

export interface HeldMic {
  stream: MediaStream;
  /** Stop the microphone and clear the flag. Safe to call twice. */
  release(): void;
}

/** Open the microphone for `why` with `open`. Rejects with whatever `open` rejects with. */
export async function holdMic(why: MicUse, open: () => Promise<MediaStream>): Promise<HeldMic> {
  // The flag goes up before the microphone does, and comes down only after its tracks have stopped.
  setUses([...uses, why]);
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    const at = uses.indexOf(why);
    if (at >= 0) setUses(uses.filter((_, i) => i !== at));
  };
  let stream: MediaStream;
  try {
    stream = await open();
  } catch (err) {
    drop();
    throw err;
  }
  return {
    stream,
    release() {
      if (dropped) return;
      try {
        stream.getTracks().forEach((track) => track.stop());
      } catch {
        /* already stopped */
      }
      drop();
    },
  };
}

/** Tests only. */
export function resetMicUsesForTests(): void {
  setUses([]);
}
