import { useEffect, useRef, useState } from 'react';
import type { EventMap } from '../../types/ipc';
import type { TurnStep } from '../../state/turnSteps';
import type { IpcClient } from '../../services/ipc';

export type ScreenRefusal = EventMap['voice-beta:screen'];

/** One refusal, tied to the step it refused. */
export interface BoundRefusal {
  check: ScreenRefusal['check'];
  reason: string;
  /** True: the check stopped a type / key call after its first part(s) were sent: partly done, not "not done". */
  partly: boolean;
}

/** Was part of the refused call already sent (the engine's `part`, screen.py _check_part)? */
export function isPartly(refusal: Pick<ScreenRefusal, 'part'> | null | undefined): boolean {
  const part = refusal?.part;
  return typeof part === 'number' && Number.isInteger(part) && part >= 1;
}

/** Steps whose refusal is remembered; older ones fall off. First value. */
const KEEP = 40;

/**
 * Which step a refusal belongs to: the newest screen step of the same tool at the moment the
 * engine's `voice-beta:screen` event arrives (the refused call is the one running, or the one that
 * just ended with its error). No such step = not shown on the trail (never put on a guessed row).
 * The checks that come after an input ran (`effect`, `stuck`) are no refusal of it and are skipped.
 */
export function bindRefusal(steps: readonly TurnStep[], refusal: ScreenRefusal): string | null {
  if (!refusal || refusal.ok !== false || refusal.check === 'effect' || refusal.check === 'stuck') return null;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step.screen === true && step.tool === refusal.tool) return step.id;
  }
  return null;
}

/**
 * The trail's refusals: step id -> the engine's check and reason (voice-beta:screen). Only what
 * the engine reported; a step with no refusal has no entry.
 */
export function useScreenRefusals(ipc: IpcClient, steps: readonly TurnStep[]): ReadonlyMap<string, BoundRefusal> {
  const [bound, setBound] = useState<ReadonlyMap<string, BoundRefusal>>(() => new Map());
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  useEffect(
    () =>
      ipc.on('voice-beta:screen', (refusal) => {
        const id = bindRefusal(stepsRef.current, refusal);
        if (!id) return;
        setBound((prev) => {
          const next = new Map(prev);
          next.set(id, { check: refusal.check, reason: String(refusal.reason || '').slice(0, 160), partly: isPartly(refusal) });
          while (next.size > KEEP) next.delete(next.keys().next().value as string);
          return next;
        });
      }),
    [ipc],
  );
  return bound;
}
