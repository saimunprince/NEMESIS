/**
 * Which `visual` panel a drawing belongs to (audit V2: one hub, routed to the active workspace).
 *
 * The Visual Hub (services/visual/hub.ts) still draws one page at a time, for the brain's
 * show_visual, the prompt box and gestures alike. Each new run is bound here to one visual panel:
 * the one the user last worked in, else the active workspace's focused visual panel, else its first
 * one, else a new one. When the run is done, its page is saved in that panel's state.
 */
export class VisualRouter {
  private readonly runs = new Map<string, { panelId: string; workspaceId: string }>();
  private readonly saved = new Set<string>();
  private preferred: string | null = null;

  /** The panel the user is working in: the next drawing goes there. */
  prefer(panelId: string | null): void {
    this.preferred = panelId;
  }

  preferredPanel(): string | null {
    return this.preferred;
  }

  bind(runId: string, panelId: string, workspaceId: string): void {
    this.runs.set(runId, { panelId, workspaceId });
    // Old bindings go: the hub keeps 6 items, this keeps a few more.
    if (this.runs.size > 40) this.runs.delete(this.runs.keys().next().value as string);
  }

  bound(runId: string | null | undefined): { panelId: string; workspaceId: string } | null {
    return runId ? this.runs.get(runId) ?? null : null;
  }

  /** True once per run: the page has been written to its panel. */
  markSaved(runId: string): boolean {
    if (this.saved.has(runId)) return false;
    this.saved.add(runId);
    return true;
  }
}

/** A visual panel's choice for the next drawing in a workspace. */
export function pickVisualPanel(panels: { id: string; type: string }[], order: string[], activePanelId: string | null, preferred: string | null): string | null {
  const visual = new Set(panels.filter((p) => p.type === 'visual').map((p) => p.id));
  if (preferred && visual.has(preferred)) return preferred;
  if (activePanelId && visual.has(activePanelId)) return activePanelId;
  return order.find((id) => visual.has(id)) ?? panels.find((p) => visual.has(p.id))?.id ?? null;
}
