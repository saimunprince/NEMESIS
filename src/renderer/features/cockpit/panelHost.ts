/**
 * Which standing panels the cockpit shows and where (plan row U16): System, Cores and Voice down
 * the left, Storage and Accounts down the right. A panel that does not fit its column goes to the
 * other one, and if it fits neither it is left out (it stays one press away on the dock): panels
 * never overlap. In a small window each column keeps one panel only (plan row U11).
 */
export type PanelId = 'system' | 'cores' | 'voice' | 'storage' | 'accounts';
export type Side = 'left' | 'right';

export const PANEL_IDS: readonly PanelId[] = ['system', 'cores', 'voice', 'storage', 'accounts'];
export const HOME_SIDE: Record<PanelId, Side> = { system: 'left', cores: 'left', voice: 'left', storage: 'right', accounts: 'right' };
export const PANEL_HEIGHT: Record<PanelId, number> = { system: 236, cores: 250, voice: 178, storage: 216, accounts: 172 };
export const PANEL_WIDTH = 318;
export const PANELS_KEY = 'jarvis_cockpit_panels';
/** Below this scale of the 1600 by 900 stage a column keeps one panel. */
export const FOLD_BELOW = 0.72;

export interface Room {
  /** Stage y where a column starts and where it must end. */
  top: number;
  bottom: number;
  gap: number;
}

export const ROOM: Room = { top: 78, bottom: 800, gap: 18 };

export interface Placed {
  id: PanelId;
  side: Side;
  y: number;
  height: number;
}

/** Where each open panel stands. `open` is in the order the panels were opened (the last is the newest). */
export function layoutPanels(open: readonly PanelId[], folded = false, room: Room = ROOM): { placed: Placed[]; left: PanelId[] } {
  const next: Record<Side, number> = { left: room.top, right: room.top };
  const placed: Placed[] = [];
  const out: PanelId[] = [];
  const fits = (side: Side, h: number) => next[side] + h <= room.bottom;
  const put = (id: PanelId, side: Side) => {
    const height = PANEL_HEIGHT[id];
    placed.push({ id, side, y: next[side], height });
    next[side] += height + room.gap;
  };
  let wanted = PANEL_IDS.filter((id) => open.includes(id));
  if (folded) {
    // One per column: the newest opened of each side.
    const keep = new Set<PanelId>();
    for (const side of ['left', 'right'] as const) {
      const mine = open.filter((id) => HOME_SIDE[id] === side);
      if (mine.length) keep.add(mine[mine.length - 1]);
    }
    out.push(...wanted.filter((id) => !keep.has(id)));
    wanted = wanted.filter((id) => keep.has(id));
  }
  for (const id of wanted) {
    const home = HOME_SIDE[id];
    const other: Side = home === 'left' ? 'right' : 'left';
    if (fits(home, PANEL_HEIGHT[id])) put(id, home);
    else if (!folded && fits(other, PANEL_HEIGHT[id])) put(id, other);
    else out.push(id);
  }
  return { placed, left: out };
}

/** The saved set of open panels; all five the first time. Unknown names are dropped. */
export function readOpenPanels(storage: Pick<Storage, 'getItem'> | null): PanelId[] {
  try {
    const raw = storage?.getItem(PANELS_KEY);
    if (raw == null) return [...PANEL_IDS];
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [...PANEL_IDS];
    return [...new Set(list.filter((x): x is PanelId => (PANEL_IDS as readonly unknown[]).includes(x)))];
  } catch {
    return [...PANEL_IDS];
  }
}

export function saveOpenPanels(storage: Pick<Storage, 'setItem'> | null, open: readonly PanelId[]): void {
  try {
    storage?.setItem(PANELS_KEY, JSON.stringify(open));
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}

/** Open a closed panel (it becomes the newest) or close an open one. */
export function togglePanel(open: readonly PanelId[], id: PanelId): PanelId[] {
  return open.includes(id) ? open.filter((x) => x !== id) : [...open, id];
}
