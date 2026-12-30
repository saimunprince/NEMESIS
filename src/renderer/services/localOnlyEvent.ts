/**
 * Local-only mode was switched on or off in Settings. Parts of the page that hold a connection to an
 * outside service open (the phone link's account channel) hear this and close it at once; the main
 * process only refuses new requests, it cannot end a socket the page already has.
 */
export const LOCAL_ONLY_EVENT = 'jarvis:local-only';

export function announceLocalOnly(on: boolean): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(LOCAL_ONLY_EVENT, { detail: { on } }));
}
