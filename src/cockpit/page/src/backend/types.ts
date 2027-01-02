// The seam between the cockpit and whatever does the work. Messages mirror the cockpit's Pipe.cs frames:
//   request  { id, method, params }      reply  { id, result } or { id, error }      event  { event, data }
// See PROTOCOL.md for every method the cockpit sends and every event it handles.

export type BackendStatus = 'offline' | 'connecting' | 'online';
export type EventHandler = (data: any) => void;

export interface Backend {
  /** 'demo' runs like the cockpit's --alone mode: no core, sample contents, real readings. */
  readonly kind: 'demo' | 'ws';
  readonly status: BackendStatus;
  /** Starts connecting, and keeps reconnecting for as long as the page lives. */
  connect(): void;
  /** Calls a method on the core. Rejects when the core is not connected or answers with an error. */
  send(method: string, args?: unknown): Promise<any>;
  /** Listens for a core event ("mood", "caption", ...). "*" receives (name, data) for every event. Returns an unsubscribe function. */
  on(event: string, handler: EventHandler): () => void;
  /** Called with true when the core connects and false when it goes away. */
  onStatus(handler: (online: boolean) => void): () => void;
}

/** What Electron's preload exposes as window.cockpit (contextIsolation stays on). */
export interface CockpitBridge {
  /** Set when the cockpit is a window of the core itself: where to connect, and the word it asks for. */
  link?: { url: string; token: string };
  platform: string;
  readings(): Promise<import('../cockpit/readings').ReadingsSample>;
  vitals(): Promise<{ cpu: number; ram: number; gpu: number; heat: string }>;
  /** True: clicks pass through to the desktop. False: the window takes the mouse (over the cockpit's own windows). */
  setClickThrough(on: boolean): void;
  /** The system's file dialog is open: an overlay that would cover it goes away until it is closed. */
  aside(on: boolean): void;
  /** Linux only: the rectangles (device pixels) that take the mouse; everywhere else clicks reach the desktop. Replaces setClickThrough there. */
  touch?(boxes: [number, number, number, number][]): void;
  /** Gives the overlay the keyboard (typing) or hands it back. */
  focus(on: boolean): void;
  /** It was opened, or is the orb again: on COSMIC the open cockpit has the keyboard. */
  front?(on: boolean): void;
  /** COSMIC only, where the system chooses where the app's own window stands: where that is, so a page's frame can go round it. */
  onSeat?(handler: (at: { x: number; y: number }) => void): void;
  onHotkey(handler: (what: string) => void): void;
  /** The work area (taskbar excluded), relative to the window, in window pixels. */
  workArea(): Promise<{ x: number; y: number; width: number; height: number }>;
  /** Animations off in the system settings. */
  reducedMotion(): Promise<boolean>;
  typeKey(): Promise<string>;
  /** Brightness behind each rect (window pixels), 0..1-ish, from a thin frame around it; null when the screen can't be read. Optional: older shells lack it. */
  backdrop?(rects: [number, number, number, number][]): Promise<number[] | null>;
  quit(): void;
  /** One reading for a live window: 'apps', 'network' or 'device'. */
  live?(topic: string): Promise<unknown>;
  /** Opens a web address in the owner's own browser. */
  openLink?(url: string, text?: string): void;
  /** Where a dropped file is on this PC. */
  filePath?(f: File): string;
  /** Files, media, clipboard and open windows (electron/pc.ts): { off: true } until the owner has allowed that one. */
  pc?(right: string, what: string, arg?: unknown): Promise<any>;
  allow?(right: string, on: boolean): Promise<boolean>;
  /** What other programs announce, while the owner allows it (electron/others.ts). */
  onTold?(fn: (n: { id: string; app: string; title: string; text: string; file?: string; size?: number }) => void): void;
  /** Moves the overlay to the next screen and remembers it. Answers how many screens there are. */
  nextScreen?(): Promise<number>;
  /** Whether it goes along to the screen the owner is using; with an argument, sets that. */
  followScreen?(on?: boolean): Promise<Screens>;
  /** It is about to change screens, or has. */
  onScreen?(fn: (s: Screens) => void): void;
  /** Something of it is open, so it stays where it is. */
  busy?(on: boolean): void;
  /** Hides the overlay; the tray icon brings it back. */
  hide?(): void;
  /** Brings a hidden overlay back (the timer ran out). */
  show?(): void;
  /** The tray menu's words and ticks. */
  tray?(menu: { words: Record<string, string>; muted: boolean }): void;
}

declare global { interface Window { cockpit?: CockpitBridge } }
export interface Screens { what: 'leave' | 'arrive' | 'now'; screens: number; follow: boolean }
