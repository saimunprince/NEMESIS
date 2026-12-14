/**
 * Which page this window is. The main window has no mode; the extra windows main.js opens say
 * theirs in the address: `?mode=info&panelId=…` (info panel), `#mode=browser&url=…` (browser), `?mode=presence` (the floating window),
 * `?mode=wallpaper` (the living wallpaper behind the desktop icons), `?mode=gesture` (the ring of gesture control).
 */
export type Route = { kind: 'main' } | { kind: 'info'; panelId: string } | { kind: 'browser'; url: string } | { kind: 'presence' } | { kind: 'wallpaper' } | { kind: 'gesture' };

export function readRoute(loc: { search: string; hash: string }): Route {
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
  if (mode === 'browser') return { kind: 'browser', url: (hash.get('url') || query.get('url') || '').slice(0, 4096) };
  return { kind: 'main' };
}
