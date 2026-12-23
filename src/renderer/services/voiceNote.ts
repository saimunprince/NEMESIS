import { useSyncExternalStore } from 'react';

/**
 * A short status line under the chat box (not a chat message), shown once per session: e.g. "The
 * expressive voice is unavailable, so I switched to the standard voice." It goes away on its own.
 */
let note: string | null = null;
let shown = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

/** Show the note. Only the first call of the session shows anything; later ones return false. */
export function showVoiceNote(text: string, ms = 15_000): boolean {
  if (shown || !text) return false;
  shown = true;
  note = text;
  emit();
  clearTimeout(timer);
  timer = setTimeout(() => {
    note = null;
    emit();
  }, ms);
  return true;
}

export function voiceNote(): string | null {
  return note;
}

export function useVoiceNote(): string | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    voiceNote,
    voiceNote,
  );
}

/** Tests: a new session. */
export function resetVoiceNoteForTests(): void {
  clearTimeout(timer);
  note = null;
  shown = false;
  emit();
}
