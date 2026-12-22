/**
 * Workspace templates (docs/JARVIS_WORKSPACE_PLAN.md Phase C). The controller stores only the
 * template's name; the window opens its panels and lays them out once, right after the workspace
 * is made. After that the workspace is the user's: nothing re-applies the template.
 */
import type { MessageKey } from '../../i18n';
import type { WorkspaceTemplate } from '../../types/ipc';
import type { Layout, LayoutNode, SplitDir } from './layout';

export interface TemplateDef {
  id: WorkspaceTemplate;
  title: MessageKey;
  hint: MessageKey;
  /** Panel types, opened in this order. */
  panels: string[];
  /** How they sit: one split; sizes are shares. */
  dir: SplitDir;
  sizes: number[];
}

export const TEMPLATES: readonly TemplateDef[] = [
  { id: 'general', title: 'ws.tpl.general', hint: 'ws.tpl.generalHint', panels: ['visual'], dir: 'row', sizes: [1] },
  { id: 'research', title: 'ws.tpl.research', hint: 'ws.tpl.researchHint', panels: ['research', 'visual'], dir: 'row', sizes: [0.4, 0.6] },
  { id: 'coding', title: 'ws.tpl.coding', hint: 'ws.tpl.codingHint', panels: ['files', 'tasks'], dir: 'row', sizes: [0.55, 0.45] },
  { id: 'map', title: 'ws.tpl.map', hint: 'ws.tpl.mapHint', panels: ['map', 'research'], dir: 'row', sizes: [0.65, 0.35] },
  { id: 'monitoring', title: 'ws.tpl.monitoring', hint: 'ws.tpl.monitoringHint', panels: ['monitoring', 'tasks'], dir: 'column', sizes: [0.5, 0.5] },
];

export function templateDef(id: string): TemplateDef {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}

/** The template's layout for the panels it opened (ids in the template's order). */
export function templateLayout(def: TemplateDef, ids: string[]): Layout {
  const leaves: LayoutNode[] = ids.map((id) => ({ type: 'panel', id }));
  if (leaves.length === 0) return { v: 1, root: null, maximized: null };
  if (leaves.length === 1) return { v: 1, root: leaves[0], maximized: null };
  const sizes = ids.map((_, i) => def.sizes[i] ?? 1 / ids.length);
  return { v: 1, root: { type: 'split', dir: def.dir, children: leaves, sizes }, maximized: null };
}
