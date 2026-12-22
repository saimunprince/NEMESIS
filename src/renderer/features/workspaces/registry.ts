/**
 * The panel registry (docs/JARVIS_WORKSPACE_PLAN.md decision 6, docs/DECISIONS.md 0011).
 *
 * Every panel type registers once:
 *
 *   registerPanel({
 *     type: 'browser',                 // ^[a-z][a-z0-9-]{0,31}$ (the controller checks the same shape)
 *     title: 'ws.panel.browser',       // a MessageKey: the default title and the "add panel" entry
 *     icon: 'globe',                   // an IconName
 *     component: BrowserPanel,         // React component, gets PanelProps<S>
 *     serialize: (s) => ({ ... }),     // state → plain JSON (≤ 200,000 characters, no functions)
 *     restore: (raw) => S,             // saved JSON (maybe old, maybe damaged) → state; never throws
 *   });
 *
 * Registering a type again replaces it: the `browser` and `map` slots below start as placeholders
 * ("being built") and the Phase D / E panels call registerPanel with their real component.
 * A saved panel whose type is not registered shows an "unknown panel" state; it is never dropped.
 */
import type { ComponentType } from 'react';
import type { MessageKey } from '../../i18n';
import type { IconName } from '../../components/Icon';
import type { IpcClient } from '../../services/ipc';
import type { VisualHub, HubState } from '../../services/visual/hub';
import type { SystemMetrics, WorkspacePanel } from '../../types/ipc';
import type { MadeFile } from '../../services/docFiles';
import type { VisualRouter } from './visualRouter';

/** What every panel can reach besides its own state. */
export interface PanelContext {
  ipc: IpcClient;
  workspaceId: string;
  hub: VisualHub;
  hubState: HubState;
  router: VisualRouter;
  /** Hands Jarvis a cue (true = the brain took it). Absent when there is no live conversation path. */
  cue?: (text: string) => Promise<boolean>;
  /** This PC's live numbers, already polled by the home screen (null before the first answer). */
  metrics: SystemMetrics | null;
  /** Files Jarvis made in this session (from the conversation). */
  madeFiles: MadeFile[];
  /** The workspace's panels (a panel type that allows one per workspace, like `browser`, checks it). */
  panels?: WorkspacePanel[];
}

export interface PanelProps<S = unknown> {
  panel: WorkspacePanel;
  /** The panel's state, restored from what was saved. */
  state: S;
  /** Saves a new state through the controller (debounced). The panel keeps its own draft while typing. */
  save: (next: S) => void;
  /** The panel has the focus in its workspace. */
  active: boolean;
  ctx: PanelContext;
}

export interface PanelDefinition<S = unknown> {
  type: string;
  title: MessageKey;
  icon: IconName;
  component: ComponentType<PanelProps<S>>;
  serialize: (state: S) => Record<string, unknown>;
  restore: (raw: unknown) => S;
  /** A slot whose real panel is not in this build yet: listed, but marked as coming. */
  placeholder?: boolean;
}

export const PANEL_TYPE = /^[a-z][a-z0-9-]{0,31}$/;

const registry = new Map<string, PanelDefinition<unknown>>();
const listeners = new Set<() => void>();
let version = 0;

export function registerPanel<S>(def: PanelDefinition<S>): void {
  if (!PANEL_TYPE.test(def.type)) throw new Error(`bad panel type: ${def.type}`);
  registry.set(def.type, def as unknown as PanelDefinition<unknown>);
  version += 1;
  for (const fn of [...listeners]) fn();
}

const aliases = new Map<string, string>();

/**
 * An old type name that now opens as another type (a saved panel is never dropped or rewritten:
 * it keeps its stored type, and its state goes through the new type's restore). Not listed in
 * panelTypes(), so the "add panel" menu offers only the current name.
 */
export function aliasPanel(oldType: string, type: string): void {
  if (!PANEL_TYPE.test(oldType) || !PANEL_TYPE.test(type)) throw new Error(`bad panel alias: ${oldType} → ${type}`);
  aliases.set(oldType, type);
  version += 1;
  for (const fn of [...listeners]) fn();
}

export function panelDefinition(type: string): PanelDefinition<unknown> | null {
  return registry.get(type) ?? (aliases.has(type) ? registry.get(aliases.get(type)!) ?? null : null);
}

/** Every registered type, in the order they were first registered. */
export function panelTypes(): PanelDefinition<unknown>[] {
  return [...registry.values()];
}

/** For useSyncExternalStore: re-render when a type is registered or replaced. */
export function subscribeRegistry(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export const registryVersion = () => version;

/** A panel's saved state as its type's state; a restore that throws gives the type's empty state. */
export function restoreState(def: PanelDefinition<unknown>, raw: unknown): unknown {
  try {
    return def.restore(raw);
  } catch {
    return def.restore({});
  }
}
