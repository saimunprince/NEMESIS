/**
 * The messages of "ask about an area of the screen" (plan R2) and "ask beside the mouse" (plan R8)
 * between the main process (electron/services/area-select.js, cursor-ask.js) and the pages:
 * the selection window (`?mode=area`), the answer box (`?mode=ask`) and the main window (the relay).
 */

/** Why a hotkey is not held: another Jarvis shortcut, another app, or a desktop without global shortcuts. */
export type ShortcutConflict = 'jarvis' | 'taken' | 'unsupported' | null;

export interface AskFeatureStatus {
  ok: true;
  on: boolean;
  open: boolean;
  shortcut: { accelerator: string; registered: boolean; conflict: ShortcutConflict };
}

/** A box in the selection window's CSS pixels; the window is the size of the screen. */
export interface AreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type OverlayMessage =
  | { type: 'ready' }
  | { type: 'cancel' }
  | { type: 'close' }
  | { type: 'size'; height: number }
  | { type: 'ask'; text: string }
  | { type: 'select'; rect: AreaRect; view: { width: number; height: number }; question: string; voice: boolean };

export type BubbleStatus = 'idle' | 'waiting' | 'answering' | 'done' | 'error';

/** What the answer box shows. `mode`: 'ask' (beside the mouse) or 'area' (beside a selected box). */
export interface BubbleState {
  mode: 'ask' | 'area';
  question: string;
  answer: string;
  status: BubbleStatus;
  error: string;
  voice: boolean;
}

export type OverlayReply =
  | { ok: true; kind: 'area'; image: string; width: number; height: number; shortcut: string }
  | { ok: true; kind: 'bubble'; state: BubbleState; shortcut: string }
  | { ok: true; id?: string; height?: number }
  | { ok: false; code: string; message?: string };

/** Main → main window: a question to send through the chat. */
export interface RelaySubmit {
  id: string;
  /** 'cockpit': its chat window can wait for the work desk's report, which the small answer boxes cannot. */
  kind: 'cursor' | 'area' | 'cockpit';
  text: string;
  areaId?: string;
  voice: boolean;
  /** 'cockpit' only: files on this PC by their path, pictures by what is in them (a data address). */
  files?: ({ name: string; path: string } | { name: string; data: string; mimeType: string })[];
  /** 'cockpit' only: the first message of a new chat there. */
  fresh?: boolean;
}

/** Main window → main: the reply so far (`done` at the end of the turn). */
export interface RelayAnswer {
  id: string;
  text: string;
  done: boolean;
  error?: string;
}
