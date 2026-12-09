/**
 * "Open in Memory" from the chat's memories chip: the memory to select when the Memory page opens
 * (or right away, if it is open already). The page takes the id once (`takeMemoryFocus`) and listens
 * for later ones (`onMemoryFocus`).
 */
export const MEMORY_FOCUS_EVENT = 'jarvis-next:memory-focus';

let pending: number | null = null;

export function requestMemoryFocus(id: number): void {
  if (!Number.isInteger(id) || id <= 0) return;
  pending = id;
  window.dispatchEvent(new CustomEvent(MEMORY_FOCUS_EVENT, { detail: id }));
}

/** The id waiting for the Memory page, once (null when none). */
export function takeMemoryFocus(): number | null {
  const id = pending;
  pending = null;
  return id;
}

/** Calls `select` with each id asked for while the page is open; returns the unsubscribe. */
export function onMemoryFocus(select: (id: number) => void): () => void {
  const handler = (e: Event) => {
    const id = Number((e as CustomEvent).detail);
    if (Number.isInteger(id) && id > 0) {
      pending = null;
      select(id);
    }
  };
  window.addEventListener(MEMORY_FOCUS_EVENT, handler);
  return () => window.removeEventListener(MEMORY_FOCUS_EVENT, handler);
}
