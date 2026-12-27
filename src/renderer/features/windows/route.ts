/**
 * Which page this window is. The main window has no mode; the extra windows main.js opens say
 * theirs in the address: `?mode=info&panelId=…` (info panel), `?mode=presence` (the floating window),
 * `?mode=wallpaper` (the living wallpaper behind the desktop icons), `?mode=gesture` (the ring of gesture control).
 */
export type Route = { kind: 'main' } | { kind: 'info'; panelId: string } | { kind: 'presence' } | { kind: 'wallpaper' } | { kind: 'gesture' } | { kind: 'card'; id: string } | { kind: 'area' } | { kind: 'ask' } | { kind: 'cockpit-sample' };

export function readRoute(loc: { search: string; hash: string }, dev = false): Route {
  const query = new URLSearchParams(loc.search || '');
  const hash = new URLSearchParams((loc.hash || '').replace(/^#/, ''));
  const mode = query.get('mode') || hash.get('mode');
  if (mode === 'info') {
    const panelId = (query.get('panelId') || hash.get('panelId') || '').trim().slice(0, 200);
    if (panelId) return { kind: 'info', panelId };
  }
  if (mode === 'presence') return { kind: 'presence' };
  if (mode === 'wallpaper') return { kind: 'wallpaper' };
  if (mode === 'gesture') return { kind: 'gesture' };
  // Plans R2 / R8: the area selection window and the answer box (electron/services/area-select.js, cursor-ask.js).
  if (mode === 'area') return { kind: 'area' };
  if (mode === 'ask') return { kind: 'ask' };
  // The cockpit's look, shown by itself: development builds only (never reachable in a shipped app).
  if (dev && mode === 'cockpit-sample') return { kind: 'cockpit-sample' };
  // Plan R5: an answer card (`?mode=card&id=c12`, electron/services/answer-cards.js).
  if (mode === 'card') {
    const id = query.get('id') || hash.get('id') || '';
    if (/^c[0-9]{1,9}$/.test(id)) return { kind: 'card', id };
  }
  return { kind: 'main' };
}
