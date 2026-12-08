/**
 * The floating window (electron/services/desktop-presence.js): when the main window is minimised
 * and floating is on, a small always-on-top window at the top of the screen shows Jarvis. The
 * voice stays in the main window, which is the "host": it sends what is happening (a snapshot on
 * every change, audio levels while they are wanted) and takes the floating window's commands.
 */
import type { CoreState } from '../../state/coreState';

export interface PresenceSnapshot {
  /** Read by the main process to decide whether Jarvis is active. */
  phase: 'idle' | 'connecting' | 'live';
  working: boolean;
  asking: boolean;
  core: CoreState;
  voice: 'off' | 'starting' | 'on';
  listenMode: 'conversation' | 'ptt';
  holding: boolean;
  /** One line of what is happening, as the home shows it. */
  line: string;
}

export interface PresenceFrame {
  ai: number;
  mic: number;
  rms: number;
  airms: number;
}

export interface PresenceState {
  prefs: { enabled: boolean; size: string; wallpaper: boolean; show: string; hideInCalls: boolean };
  supported: { overlay: boolean; wallpaper: boolean };
  overlay: boolean;
  wallpaper: { status: string; error: string | null };
}

export type PresenceCommand =
  | { type: 'toggle' | 'stop-work' | 'settings' }
  | { type: 'ptt'; state: 'down' | 'up'; held: number }
  | { type: 'listen'; mode: 'conversation' | 'ptt' };

/** One-way messages to the main process; nothing happens outside the app. */
export function presenceSend(channel: string, payload?: unknown): void {
  try {
    window.electronAPI?.send?.(channel, payload);
  } catch {
    /* the window is closing */
  }
}
