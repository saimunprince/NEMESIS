/**
 * Plan R5: an answer card, as the main process hands it to the card window after checking it
 * (electron/services/answer-cards-schema.js; the same rules in ./schema.ts). Data only: the
 * app's own components draw it.
 */

export type CardKind = 'table' | 'bar' | 'timeline' | 'flow' | 'quiz';

export type TableCell = string | number;

export interface TableData {
  columns: string[];
  rows: TableCell[][];
}

export interface BarData {
  unit?: string;
  bars: { label: string; value: number }[];
}

export interface TimelineData {
  events: { when: string; label: string; detail?: string }[];
}

export interface FlowData {
  steps: { label: string; detail?: string }[];
}

export interface QuizData {
  questions: { question: string; choices: string[]; answer: number; explain?: string }[];
}

export type Card =
  | { kind: 'table'; title: string; note?: string; data: TableData }
  | { kind: 'bar'; title: string; note?: string; data: BarData }
  | { kind: 'timeline'; title: string; note?: string; data: TimelineData }
  | { kind: 'flow'; title: string; note?: string; data: FlowData }
  | { kind: 'quiz'; title: string; note?: string; data: QuizData };

/** What `cards:get` and `cards:action` answer for an open card. */
export interface CardState {
  ok: true;
  id: string;
  card: Card;
  pinned: boolean;
  large: boolean;
  /** The card is a grid and can be copied as CSV. */
  csv: boolean;
  /** Three cards are pinned already: this one cannot be pinned too. */
  pinFull: boolean;
}

export type CardAction = 'pin' | 'unpin' | 'enlarge' | 'shrink' | 'close' | 'copy-text' | 'copy-csv' | 'hover' | 'leave';

export type CardShowResult = { ok: true; id: string; anchor: 'orb' | 'mouse' } | { ok: false; code?: string; message?: string };

export type CardActionResult = CardState | { ok: true; id: string; closed: true } | { ok: false; code?: string; message?: string };

export interface CardSettings {
  ok: true;
  enabled: boolean;
}
