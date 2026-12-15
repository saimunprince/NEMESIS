/**
 * The wake word's extra name: the chosen character's own name, so "Hey <name>" wakes it as well
 * as "Jarvis" (set-wake-word-name, the same channel and rule as the classic screen: the
 * character's name, or "Jarvis" when it has none). The listener itself runs in the main process.
 */
import type { IpcClient } from '../../services/ipc';
import { CHARACTER_EVENT, currentCharacter } from '../../services/persona';
import { assistantName, withName } from '../../i18n/name';

type Invoke = (channel: string, arg: unknown) => Promise<unknown>;

/** The name to listen for, for a character. */
export function wakeNameFor(character: { name?: string } | null | undefined): string {
  // Plan R9: a character still called "Jarvis" answers to the app's chosen name; no name → that name too.
  return withName(String(character?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)) || assistantName();
}

// The name last handed over on this page: a repeat would only restart the listener for nothing.
const sent = new WeakMap<IpcClient, string>();

/**
 * Hand the current character's name to the wake word listener. Returns the name in use, or
 * null when the main process did not take it.
 */
export async function syncWakeName(ipc: IpcClient): Promise<string | null> {
  const name = wakeNameFor(await currentCharacter(ipc));
  if (sent.get(ipc) === name) return name;
  const result = (await (ipc.invoke as unknown as Invoke)('set-wake-word-name', name)) as { success?: boolean; ok?: boolean } | null;
  if (!result || (result.success !== true && result.ok !== true)) return null;
  sent.set(ipc, name);
  return name;
}

/**
 * Keep the listener's name in step with the chosen character: now, and whenever the character
 * changes. Returns the function that stops watching. `onName` hears the name each time.
 */
export function watchWakeName(ipc: IpcClient, onName?: (name: string | null) => void): () => void {
  let live = true;
  const run = () => {
    void syncWakeName(ipc).then(
      (name) => {
        if (live) onName?.(name);
      },
      () => {
        if (live) onName?.(null);
      },
    );
  };
  run();
  window.addEventListener(CHARACTER_EVENT, run);
  return () => {
    live = false;
    window.removeEventListener(CHARACTER_EVENT, run);
  };
}
