/**
 * "Open a panel of this type": asked from outside the hub (the Ctrl+K launcher), done by the hub.
 *
 * The launcher opens the Visual Hub and asks in the same moment, before the hub is mounted; the
 * request waits here until a hub takes it. Only the newest one is kept: asking twice opens one panel.
 */

type Listener = (type: string) => void;

let pending: string | null = null;
let listener: Listener | null = null;

export function requestPanel(type: string): void {
  if (listener) listener(type);
  else pending = type;
}

/** The hub listens while mounted; a request that came before it is handed over at once. */
export function onPanelRequest(fn: Listener): () => void {
  listener = fn;
  if (pending) {
    const type = pending;
    pending = null;
    fn(type);
  }
  return () => {
    if (listener === fn) listener = null;
  };
}
