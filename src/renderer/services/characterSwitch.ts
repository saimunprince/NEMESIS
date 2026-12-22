/**
 * Putting another character in charge now, from the conversation (tools/character.ts) or from the
 * Character page: the orb folds, the character is put in use while it is folded, then the orb opens
 * out in the new look and, if a conversation is going, the call opens again in the new voice
 * (services/recast.ts, hooks/useJarvis.ts). No reload is needed.
 */
import type { IpcClient } from './ipc';
import { activate, activeCharacter, shownName, touchFor, type ActivateResult, type CharacterEntry, type Store } from './persona';
import { RECAST_FOLD_MS, recastDone, releaseSpeaker, requestRecast } from './recast';

export async function switchCharacter(ipc: IpcClient, next: CharacterEntry, storage?: Store | null, foldMs = RECAST_FOLD_MS): Promise<ActivateResult> {
  const current = activeCharacter(storage);
  if (current.id === next.id) return activate(ipc, next, storage);
  const detail = {
    fromName: shownName(current, touchFor(current.id, storage)),
    fromGender: current.gender,
    toId: next.id,
    toName: shownName(next, touchFor(next.id, storage)),
    toGender: next.gender,
  };
  requestRecast(detail);
  if (foldMs > 0) await new Promise((resolve) => setTimeout(resolve, foldMs));
  const res = await activate(ipc, next, storage);
  if (!res.ok) {
    releaseSpeaker();
    return res;
  }
  recastDone(detail);
  return res;
}
