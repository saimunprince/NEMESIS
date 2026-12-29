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
  /**
   * Roamies R12: the last finished reply. The main process passes it on to the floating window
   * only while "Show replies" is on, and never to the wallpaper.
   */
  reply?: PresenceReply;
  /** The owner's last spoken line, while voice is on. Only the cockpit link gets it; never the floating window or the wallpaper. */
  heard?: PresenceReply;
}

export interface PresenceReply {
  id: string;
  text: string;
  /** When it was said (ms), for the owner's own lines: an old one is not news. */
  at?: number;
}

/** Roamies R7: where the floating window stands. 'top' is the notch, as before. */
export type PresencePlacement = 'top' | 'corner' | 'mouse';

export interface PresenceFrame {
  ai: number;
  mic: number;
  rms: number;
  airms: number;
}

export interface PresenceState {
  /** stayOpen: "Stay open while talking": the card stays open for the whole voice conversation instead of tucking away. */
  prefs: {
    enabled: boolean;
    size: string;
    wallpaper: boolean;
    show: string;
    hideInCalls: boolean;
    stayOpen: boolean;
    /** R7 (missing before R7: read as 'top'). */
    placement?: PresencePlacement;
    /** R1 "Keep out of screen pictures": the floating window and the look sign. */
    hideFromCapture?: boolean;
    /** R12 "Show replies": a finished reply shows under the floating orb for a while. */
    showReplies?: boolean;
    /** R12 "Keep replies up": every reply shown stays until it is closed. */
    keepReplies?: boolean;
  };
  supported: {
    overlay: boolean;
    wallpaper: boolean;
    /** The places this system offers ('mouse' needs click-through with pointer moves: Windows, macOS). */
    placements?: PresencePlacement[];
    /** This system leaves a protected window out of screen pictures (Windows 10 2004 and later, macOS). */
    captureExclusion?: boolean;
  };
  overlay: boolean;
  /**
   * status: 'off' | 'starting' | 'on' | 'waiting' (GNOME: waits for a login or the extension) |
   * 'error' | 'unsupported'. host (GNOME only): the shell extension's state. reason: why there is
   * no wallpaper on this system ('not-gnome', 'no-tool', 'no-session', 'not-linux'; '' otherwise).
   */
  wallpaper: {
    status: string;
    error: string | null;
    host?: 'active' | 'needs-logout' | 'disabled' | 'error' | 'not-installed' | null;
    reason?: string;
  };
  /** R7: where the card sits inside the floating window. */
  place?: { mode: PresencePlacement; anchor: 'top' | 'bottom'; align: 'center' | 'start' | 'end' };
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
