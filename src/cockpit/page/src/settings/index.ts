/**
 * the cockpit's settings window, as a web page (port of Cockpit.Control). Open it inside the cockpit with
 * `openSettings(container, section)` (the Controls panel's "Settings", or the core asking for it), or on its own at
 * settings.html?section=Voice.
 *
 * Settings are kept in the local SettingsStore and sent to the backend with the same calls the cockpit's window makes to
 * its core ("settings", "settings.set", "secret.set", "ai", ...). Without a connected backend a stand-in answers.
 */
import { Core, type BackendLike } from './core';
import { SettingsWindow, type WindowOptions } from './window';
import { settingsStore } from './store';

export { SettingsStore, settingsStore, type Listener } from './store';
export { Core, NeedsCore, type BackendLike } from './core';
export { SettingsWindow, type WindowOptions } from './window';
export { S as settingsStrings, type PageName } from './strings';

let shared: BackendLike | null = null;

/** Tells the settings window which backend to talk to (the cockpit calls this once it has connected). */
export function useBackend(b: BackendLike | null): void { shared = b; }

export interface OpenOptions extends WindowOptions {
  /** A backend for this window only; otherwise the one given to useBackend(). */
  backend?: BackendLike | null;
}

export interface SettingsHandle {
  /** Shows another page. */
  go(section: string): Promise<void>;
  /** Removes the window and stops its timers. */
  close(): void;
  readonly window: SettingsWindow;
}

/**
 * Builds the settings window inside `container` and opens `section` ("Start", "You", "AI", "Offline", "Voice",
 * "Connections", "Permissions", "Memory", "Day", "Behaviour", "History", "Usage" or "About"; "AI" when not given,
 * as the cockpit does).
 */
export function openSettings(container: HTMLElement, section?: string, options: OpenOptions = {}): SettingsHandle {
  const core = new Core(options.backend !== undefined ? options.backend : shared, settingsStore);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    w.dispose();
    options.onClose?.();
  };
  // "Done" closes this window only: the page that embeds it decides what happens next.
  const w: SettingsWindow = new SettingsWindow(core, { ...options, onClose: close });
  container.replaceChildren(w.root);
  void w.start(section);
  return { go: (s) => w.go(s), close, window: w };
}
