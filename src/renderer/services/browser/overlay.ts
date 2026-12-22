/**
 * App overlays over the Jarvis Browser (docs/JARVIS_WORKSPACE_PLAN.md section 5, first risk).
 *
 * The browser page is a native WebContentsView that the main process draws ABOVE the window's
 * DOM, so a menu, a dialog or the approval banner opened by the app would end up under the page.
 * Every such overlay says so here while it is open; the main process (browser:overlay) takes the
 * page off screen while at least one overlay is open, and puts it back when the last one closes.
 *
 * Only sent while a browser panel is mounted: with no browser there is nothing to hide, and every
 * other window and test keeps its IPC traffic unchanged. When a browser panel mounts while
 * overlays are already open, those are sent at once. Each overlay is closed again on unmount, so
 * an id can never be left open in the main process by a component that went away.
 */
import { useEffect, useId } from 'react';
import { ipc as sharedIpc } from '../ipc';
import type { IpcClient } from '../ipc';

const open = new Set<string>();
/** Ids the main process has been told are open. */
const sent = new Set<string>();
const panels = new Map<symbol, IpcClient>();

function client(): IpcClient {
  // The first mounted panel's client (tests pass a fake); the page-wide one otherwise.
  const first = panels.values().next();
  return first.done ? sharedIpc() : first.value;
}

function send(id: string, isOpen: boolean): void {
  if (isOpen) sent.add(id); else sent.delete(id);
  void client().invoke('browser:overlay', { open: isOpen, id }).catch(() => undefined);
}

/** The id shape the browser:overlay handler accepts: [a-z0-9:_-], at most 40 characters. */
export function overlayId(name: string, unique = ''): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9:_-]/g, '');
  const base = clean(name).slice(0, 24) || 'overlay';
  const tail = clean(unique).slice(0, 15);
  return tail ? `${base}:${tail}`.slice(0, 40) : base;
}

/** An overlay opened or closed. Safe to call any number of times. */
export function setBrowserOverlay(id: string, isOpen: boolean): void {
  if (isOpen) {
    open.add(id);
    if (panels.size > 0 && !sent.has(id)) send(id, true);
  } else {
    open.delete(id);
    if (sent.has(id)) send(id, false);
  }
}

/** A browser panel mounted: returns its unmount. */
export function browserPanelMounted(api?: IpcClient): () => void {
  const key = Symbol('browser-panel');
  panels.set(key, api ?? sharedIpc());
  for (const id of open) if (!sent.has(id)) send(id, true);
  return () => {
    panels.delete(key);
  };
}

/** Marks an overlay open while `isOpen` is true (and closed on unmount). */
export function useBrowserOverlay(isOpen: boolean, name: string): void {
  const unique = useId();
  const id = overlayId(name, unique);
  useEffect(() => {
    if (!isOpen) return undefined;
    setBrowserOverlay(id, true);
    return () => setBrowserOverlay(id, false);
  }, [isOpen, id]);
}

/** Tests only. */
export function resetBrowserOverlaysForTests(): void {
  open.clear();
  sent.clear();
  panels.clear();
}

/** Tests and diagnostics: the overlays open right now. */
export function openBrowserOverlays(): string[] {
  return [...open];
}
