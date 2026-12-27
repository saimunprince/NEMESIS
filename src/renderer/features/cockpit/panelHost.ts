/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project: the columns follow `Flow` in `src/Itachi.Spatial/Hud.cs`.
 *
 * Which standing panels the cockpit shows and where (plan row U16): System, Cores and Voice down
 * the left, Storage and Accounts down the right, 54 from the side, from 88 down, 26 apart. A panel
 * that does not fit its column goes to the other one, and if it fits neither it is left out
 * ("better one window fewer than two on top of each other"). In a small window each column keeps
 * one panel only (plan row U11).
 */
export type PanelId = 'system' | 'cores' | 'voice' | 'storage' | 'accounts';
export type Side = 'left' | 'right';

export const PANEL_IDS: readonly PanelId[] = ['system', 'cores', 'voice', 'storage', 'accounts'];
export const HOME_SIDE: Record<PanelId, Side> = { system: 'left', cores: 'left', voice: 'left', storage: 'right', accounts: 'right' };
/** ITACHI's sizes. The Accounts panel grows with its rows; this is its height with one row. */
export const PANEL_WIDTH: Record<PanelId, number> = { system: 360, cores: 360, voice: 360, storage: 440, accounts: 440 };
export const PANEL_HEIGHT: Record<PanelId, number> = { system: 262, cores: 306, voice: 168, storage: 236, accounts: 110 };
export const PANELS_KEY = 'jarvis_cockpit_panels';
/** Below this scale of the stage a column keeps one panel. */
export const FOLD_BELOW = 0.6;
/** How far a column stands from the side of the stage. */
export const SIDE_GAP = 54;

export interface Room {
  /** Stage y where a column starts and where it must end. */
  top: number;
  bottom: number;
  gap: number;
}

/** For ITACHI's 1040-high stage: from 88 down to 30 above the bottom, 26 apart. */
export const ROOM: Room = { top: 88, bottom: 1010, gap: 26 };

export interface Placed {
  id: PanelId;
  side: Side;
  y: number;
  height: number;
}

/** Where each open panel stands. `open` is in the order the panels were opened (the last is the newest). */
export function layoutPanels(open: readonly PanelId[], folded = false, room: Room = ROOM, heights: Record<PanelId, number> = PANEL_HEIGHT): { placed: Placed[]; left: PanelId[] } {
  const next: Record<Side, number> = { left: room.top, right: room.top };
  const placed: Placed[] = [];
  const out: PanelId[] = [];
  const fits = (side: Side, h: number) => next[side] + h <= room.bottom;
  const put = (id: PanelId, side: Side) => {
    const height = heights[id];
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
    if (fits(home, heights[id])) put(id, home);
    else if (!folded && fits(other, heights[id])) put(id, other);
    else out.push(id);
  }
  return { placed, left: out };
}

/**
 * How a standing panel is turned toward the viewer from where it stands (ITACHI's `StepHud`):
 * yaw from how far its middle is from the middle of the stage, pitch from its height. Radians.
 */
export function panelTurn(x: number, y: number, w: number, h: number, stageW: number, stageH: number): { yaw: number; pitch: number } {
  return {
    yaw: Math.max(-0.32, Math.min(0.32, ((x + w / 2 - stageW / 2) / stageW) * 0.8)),
    pitch: ((y + h / 2 - stageH * 0.47) / stageH) * 0.42,
  };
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
