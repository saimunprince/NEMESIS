// How the 1920 x 1080 design stage fits the window. At 16:9 (1920 x 1080 and every size of it, 4K included) nothing changes:
// the stage is scaled whole. Other screens get a stage of their own shape, so the cockpit uses the room instead of shrinking:
//   compact  small laptops (1366 x 768, 1280 x 720, 1440 x 900): words stay readable, tighter column stacks, smaller dock
//   wide     21:9: two columns of windows each side
//   ultra    32:9: three columns each side
//   stack    portrait and small windows: the dial at the top, the windows in one or two columns under it, smaller dock
export type Mode = 'normal' | 'compact' | 'wide' | 'ultra' | 'stack';

export interface Layout {
  mode: Mode;
  /** CSS pixels per design pixel. */
  k: number;
  /** Columns of cockpit windows on each side. */
  cols: number;
  /** Top of the first window in a column, and the gap between windows. */
  top: number; gap: number;
  /** Whether the dock shows icons only (its names come up as tooltips). */
  compactDock: boolean;
  /** Room between columns (the windows lean toward the eye, so wider stages need more). */
  colGap: number;
  /** One window per column, standing level with the dial (32:9). */
  band: boolean;
}

export const LeftW = 360, RightW = 440, Margin = 54;

export function layoutFor(cw: number, ch: number): Layout {
  cw = Math.max(1, cw); ch = Math.max(1, ch);
  const aspect = cw / ch;
  const base = { cols: 1, top: 88, gap: 26, compactDock: false, colGap: 30, band: false };
  if (aspect < 1.25 || cw < 1000) return { ...base, mode: 'stack', k: Math.min(cw / 1000, ch / 760), top: 0, gap: 18, compactDock: true };
  const k0 = Math.min(cw / 1920, ch / 1080);
  if (k0 < .85) return { ...base, mode: 'compact', k: Math.min(cw / 1600, ch / 900), top: 80, gap: 14, compactDock: true };
  if (aspect >= 3.2) return { ...base, mode: 'ultra', k: k0, cols: 3, colGap: 64, band: true };
  if (aspect >= 2.2) return { ...base, mode: 'wide', k: k0, cols: 2, colGap: 44 };
  return { ...base, mode: 'normal', k: k0 };
}

/** Where the dial stands in stack mode, and where the columns under it begin. */
export function stackDial(w: number, h = 2000): { x: number; y: number; r: number; below: number } { return h < 1200 ? { x: w / 2, y: 300, r: 58, below: 448 } : { x: w / 2, y: 384, r: 96, below: 640 }; }

/** The x of column `col` (0 = outer) on one side, for a window `pw` wide, on a stage `w` wide. */
export function columnX(L: Layout, w: number, right: boolean, col: number, pw: number): number {
  if (L.mode === 'stack') {
    if (!stackTwo(w)) return (w - pw) / 2;
    return right ? w / 2 + 13 : w / 2 - 13 - pw;
  }
  return right ? w - Margin - col * (RightW + L.colGap) - pw : Margin + col * (LeftW + L.colGap);
}
export function stackTwo(w: number) { return w >= 2 * RightW + 26 + 40; }

/** How many windows a column takes before the next column is used (more columns, fewer per column). */
export function columnRoom(L: Layout): number { return L.cols >= 3 ? 1 : L.cols === 2 ? 2 : 99; }

/** The inner edges of the columns, so the dial and the window being read keep clear of them. */
export function innerEdges(L: Layout, w: number): [number, number] {
  return [Margin + L.cols * LeftW + (L.cols - 1) * L.colGap + 20, w - Margin - L.cols * RightW - (L.cols - 1) * L.colGap - 20];
}
