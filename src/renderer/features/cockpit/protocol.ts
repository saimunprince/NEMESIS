import type { Quality } from '../../services/quality';

/** What the home screen shows, for the cockpit (electron/services/cockpit-link: the `home` event). */
export interface CockpitHome {
  state: string;
  eye: string;
  note: string;
  /** The last words of both sides, as they stand under the orb. */
  you: string;
  say: string;
  /** The lines of the tool calls in flight, shown beside their satellites. */
  working: string[];
  lane: 'new' | 'classic';
  /** The Self page is there for this person. */
  self?: boolean;
  /** The tools Jarvis has, by name (services/tools/registry.ts). */
  tools?: string[];
  /** What the command launcher offers besides opening pages. */
  actions?: { id: string; label: string; group: string }[];
  /** Round the orb, in the order of its arcs; `fill` 0-1. */
  gauges: { label: string; value: string; none: boolean; fill: number; left: boolean }[];
  flags: { label: string; note: string; on: boolean; tone: string }[];
  /** The accent this interface wears, as CSS writes it. */
  colour: string;
  /** How much to draw: the "Visual quality" setting, "auto" already settled for this PC. */
  quality: Quality;
  /** The open to-dos; `at` in ms. */
  todos: { id: string; title: string; at: number | null; allDay: boolean; focus: boolean }[];
}

export type CockpitTodoAct =
  | { what: 'add'; title: string; at?: number | null; allDay?: boolean }
  | { what: 'done' | 'drop'; id: string }
  | { what: 'lane' | 'refresh' };
