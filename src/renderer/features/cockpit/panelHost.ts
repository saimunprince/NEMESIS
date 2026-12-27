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
export type PanelId = 'system' | 'cores' | 'voice' | 'today' | 'storage' | 'accounts';
export type Side = 'left' | 'right';

export const PANEL_IDS: readonly PanelId[] = ['system', 'cores', 'voice', 'today', 'storage', 'accounts'];
/** The panels with a cell on the dock, in ITACHI's order; Cores and Voice are shown from Controls. */
export const DOCK_PANELS: readonly PanelId[] = ['today', 'system', 'storage', 'accounts'];
export const HOME_SIDE: Record<PanelId, Side> = { system: 'left', cores: 'left', voice: 'left', today: 'right', storage: 'right', accounts: 'right' };
/** ITACHI's sizes. The Accounts panel grows with its rows; this is its height with one row. */
export const PANEL_WIDTH: Record<PanelId, number> = { system: 360, cores: 360, voice: 360, today: 440, storage: 440, accounts: 440 };
export const PANEL_HEIGHT: Record<PanelId, number> = { system: 262, cores: 306, voice: 168, today: 170, storage: 236, accounts: 110 };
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

/** One thing is read at a time: the window ITACHI's eye moves aside for (`Slot` and `HudFront` in its `App.cs` and `Hud.cs`). */
export function readingPlace(width: number, height: number, stageW: number, stageH: number): { x: number; y: number } {
  return {
    x: Math.max(430, stageW - 54 - 440 - 34 - width),
    y: Math.max(136, Math.min(stageH * 0.455 - height / 2, Math.max(136, stageH - 146 - height))),
  };
}

/** Where the centre stands and how large it is: at rest, in deep focus, and beside what is being read. */
export function hudFront(reading: { x: number } | null, deep: boolean, stageW: number, stageH: number): { x: number; y: number; r: number } {
  const l = 54 + 360 + 20;
  const r = stageW - 54 - 440 - 20;
  const y = stageH * 0.455;
  if (reading) {
    const room = reading.x - 20 - l;
    if (room > 250) return { x: l + room / 2, y, r: Math.min(deep ? 118 : 104, room / 2 / 2.45) };
    return { x: (l + r) / 2, y: stageH - 240, r: 44 };
  }
  return { x: stageW / 2, y: deep ? stageH * 0.475 : y, r: deep ? 178 : 122 };
}

/** Open a closed panel (it becomes the newest) or close an open one. */
export function togglePanel(open: readonly PanelId[], id: PanelId): PanelId[] {
  return open.includes(id) ? open.filter((x) => x !== id) : [...open, id];
}
