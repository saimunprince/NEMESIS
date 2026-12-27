/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project. The hologram view of `src/Itachi.Spatial/Hud.cs`: a field
 * turned about the upright axis and tipped toward the viewer, drawn back to front.
 */
export type Point = [number, number];

/**
 * The view ITACHI gives its holograms: turn by `yaw` about the upright axis, then tip by `pitch`.
 * x is across, y is height (up is negative, as on a screen), z is depth (away is positive).
 */
export function hologram(yaw: number, pitch: number, at: Point): (x: number, y: number, z: number) => Point {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return (x, y, z) => {
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    return [at[0] + x1, at[1] + y * cp - z1 * sp];
  };
}

const pts = (list: Point[]): string => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

export interface Faces {
  front: string;
  side: string;
  top: string;
}

/** The three faces of an upright box that this view shows: the near one, the left one and the top. */
export function boxFaces(view: ReturnType<typeof hologram>, x: number, z: number, w: number, h: number, d: number): Faces {
  const x0 = x - w / 2;
  const x1 = x + w / 2;
  const z0 = z - d / 2;
  const z1 = z + d / 2;
  return {
    front: pts([view(x0, 0, z0), view(x1, 0, z0), view(x1, -h, z0), view(x0, -h, z0)]),
    side: pts([view(x0, 0, z1), view(x0, 0, z0), view(x0, -h, z0), view(x0, -h, z1)]),
    top: pts([view(x0, -h, z0), view(x1, -h, z0), view(x1, -h, z1), view(x0, -h, z1)]),
  };
}

/** A floor grid of `nx` by `nz` cells, `w` across and `d` deep, centred. */
export function floorGrid(view: ReturnType<typeof hologram>, w: number, d: number, nx: number, nz: number): string {
  let path = '';
  const p = (x: number, z: number) => view(x, 0, z).map((v) => v.toFixed(1)).join(',');
  for (let i = 0; i <= nx; i += 1) {
    const x = -w / 2 + (w * i) / nx;
    path += `M${p(x, -d / 2)} L${p(x, d / 2)} `;
  }
  for (let k = 0; k <= nz; k += 1) {
    const z = -d / 2 + (d * k) / nz;
    path += `M${p(-w / 2, z)} L${p(w / 2, z)} `;
  }
  return path;
}
