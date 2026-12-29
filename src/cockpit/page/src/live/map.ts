// A map drawn from the places and lines it is given. Nothing is fetched: no map service is asked, so no place leaves this computer.
export interface Place { id: string; label: string; lat: number; lon: number; tone: string }
export interface View { x: number; y: number; k: number }
const Lat = 85.0511;
/** Web Mercator, 0..1 across the world, y down. */
export const project = (lat: number, lon: number): [number, number] => { const s = Math.sin(Math.max(-Lat, Math.min(Lat, lat)) * Math.PI / 180); return [lon / 360 + .5, .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)]; };
export const unproject = (x: number, y: number): [number, number] => [Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI, (x - .5) * 360];
/** The view that shows everything in a box of w x h pixels. */
export function fit(at: [number, number][], w: number, h: number): View {
  if (!at.length) return { x: .5, y: .5, k: w }; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const [x, y] of at) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k: Math.min(w * .8 / Math.max(x1 - x0, 1e-5), h * .74 / Math.max(y1 - y0, 1e-5)) };
}
/** The part of a line inside the box, or null. */
export function clip(ax: number, ay: number, bx: number, by: number, w: number, h: number): [number, number, number, number] | null {
  let t0 = 0, t1 = 1; const dx = bx - ax, dy = by - ay; for (const [p, q] of [[-dx, ax], [dx, w - ax], [-dy, ay], [dy, h - ay]]) { if (p === 0) { if (q < 0) return null; continue; } const r = q / p; if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; } }
  return [ax + t0 * dx, ay + t0 * dy, ax + t1 * dx, ay + t1 * dy];
}
/** 1, 2 or 5 times a power of ten, at most v. */
export function round125(v: number) { const p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p; return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p; }
/** Metres in one pixel at the middle of the view. */
export const metres = (v: View) => 40075017 * Math.cos(unproject(v.x, v.y)[0] * Math.PI / 180) / v.k;
