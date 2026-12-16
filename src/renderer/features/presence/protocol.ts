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
  /** stayOpen: "Stay open while talking": the card stays open for the whole voice conversation instead of tucking away. */
  prefs: { enabled: boolean; size: string; wallpaper: boolean; show: string; hideInCalls: boolean; stayOpen: boolean };
  supported: { overlay: boolean; wallpaper: boolean };
  overlay: boolean;
  wallpaper: { status: string; error: string | null };
}

export type PresenceCommand =
  | { type: 'toggle' | 'stop-work' | 'settings' }
  | { type: 'ptt'; state: 'down' | 'up'; held: number }
  | { type: 'listen'; mode: 'conversation' | 'ptt' };

/**
 * The living wallpaper (a window behind the desktop icons, as large as all screens together).
 * Main → the wallpaper page; places are fractions (0-1) of that whole area.
 */
export interface WallpaperEvents {
  /** False while the desktop is covered, the PC is locked or asleep: draw nothing. */
  'presence:wallpaper-active': { active?: boolean };
  /** The screens inside the window. */
  'presence:wallpaper-layout': { width: number; height: number; displays: WallpaperDisplay[] };
  /** Where the floating window stands, when it is on screen. */
  'presence:wallpaper-focus': { present?: boolean; x: number; y: number };
  'presence:wallpaper-power': { battery?: boolean };
}

export interface WallpaperDisplay {
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

/** One-way messages to the main process; nothing happens outside the app. */
export function presenceSend(channel: string, payload?: unknown): void {
  try {
    window.electronAPI?.send?.(channel, payload);
  } catch {
    /* the window is closing */
  }
}
