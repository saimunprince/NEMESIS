// The panel kinds the App can open by name. Each kind file calls registerKind once; App.make() builds one and copies the
// given properties onto it. Kinds.cs's windows (Today, Knowledge, Research, Steps, Approval, Answer, Review, ...) live in
// ./kinds and are registered from ./kinds/index.ts. See PANELS.md.
import type { Engine } from '../engine/engine';
import type { Words } from '../engine/words';
import type { Panel } from './panel';

export interface KindContext {
  E: Engine; T: Words;
  /** Whether a control is lit (open or on), the same question the dock and the Controls panel ask. */
  lit: (id: string) => boolean;
  /** The cockpit's sound names, for the Controls panel. */
  sounds: () => string[];
  /** Every live window there is right now: this PC's own and what the core offers. */
  windows: () => [string, string][];
  /** The screen is a small one: a wide window leaves the eye no room. */
  narrow?: () => boolean;
}
export type PanelFactory = (ctx: KindContext) => Panel;

const kinds = new Map<string, PanelFactory>();

/** Registers a kind under the name the App uses ("today", "knowledge", "steps", "approval", "answer", "research", "system", "review", "guide", ...). */
export function registerKind(name: string, make: PanelFactory) { kinds.set(name, make); }
export function hasKind(name: string) { return kinds.has(name); }
/** Builds a panel of a registered kind and copies `props` onto it, or returns null when the kind is not there yet. */
export function makePanel(name: string, ctx: KindContext, props: Record<string, unknown> = {}): Panel | null {
  const f = kinds.get(name); if (!f) { console.warn(`panel kind "${name}" is not registered yet`); return null; }
  const p = f(ctx); Object.assign(p, props); return p;
}
