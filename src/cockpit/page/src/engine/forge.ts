// Ported from Engine.cs, class Forge: machined parts, built from profiles with a real bevel, because the bevel is what catches the light.
// A mesh is a flat list of vertices, 8 floats each: position xyz, normal xyz, texture uv.

type P3 = [number, number, number]; type P2 = [number, number];
export type Verts = number[];

const sub3 = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul3 = (a: P3, k: number): P3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len3 = (a: P3) => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a: P3): P3 => { const l = len3(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const norm2 = (a: P2): P2 => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
const NZ: P3 = [0, 0, -1];

function vtx(o: Verts, p: P3, n: P3, t: P2) { o.push(p[0], p[1], p[2], n[0], n[1], n[2], t[0], t[1]); }
function quad(o: Verts, a: P3, b: P3, c: P3, d: P3, na: P3, nb: P3, nc: P3, nd: P3, t: P2) {
  const tb: P2 = [t[0] + .02, t[1]];
  vtx(o, a, na, t); vtx(o, b, nb, tb); vtx(o, c, nc, t); vtx(o, c, nc, t); vtx(o, b, nb, tb); vtx(o, d, nd, t);
}

/** A segment of a ring, in degrees, clockwise from twelve. */
export function arc(r0: number, r1: number, z0: number, z1: number, a0: number, a1: number, bevel: number): Verts {
  const o: Verts = []; const n = Math.max(2, Math.ceil((a1 - a0) / 2.2)); const k = bevel;
  const prof: [P2, P2][] = [[[r0, z0 + k], [-1, 0]], [[r0 + k, z0], [0, -1]], [[r1 - k, z0], [0, -1]], [[r1, z0 + k], [1, 0]], [[r1, z1 - k], [1, 0]], [[r1 - k, z1], [0, 1]], [[r0 + k, z1], [0, 1]], [[r0, z1 - k], [-1, 0]]];
  const At = (r: number, z: number, a: number): P3 => { const t = a * Math.PI / 180; return [Math.sin(t) * r, -Math.cos(t) * r, z]; };
  for (let i = 0; i < n; i++) {
    const a = a0 + (a1 - a0) * i / n, b = a0 + (a1 - a0) * (i + 1) / n;
    for (let j = 0; j < 8; j++) {
      const [p, pn] = prof[j]; const [q, qn] = prof[(j + 1) % 8]; const same = pn[0] === qn[0] && pn[1] === qn[1];
      const mid = norm2([pn[0] + qn[0], pn[1] + qn[1]]); const n0 = same ? pn : mid;
      const N = (ang: number): P3 => { const d = At(n0[0], 0, ang); return [d[0], d[1], n0[1]]; };
      quad(o, At(p[0], p[1], a), At(p[0], p[1], b), At(q[0], q[1], a), At(q[0], q[1], b), N(a), N(b), N(a), N(b), [a / 60, j]);
    }
  }
  if (a1 - a0 < 359.9) for (const [ang, s] of [[a0, -1], [a1, 1]]) {
    const t = ang * Math.PI / 180; const nn: P3 = [Math.cos(t) * s, Math.sin(t) * s, 0];
    for (let j = 1; j < 7; j++) for (const q of [prof[0][0], prof[j][0], prof[j + 1][0]]) vtx(o, At(q[0], q[1], ang), nn, [0, 0]);
  }
  return o;
}

/** A flat part cut to a convex outline (clockwise on screen), with a broken edge, front face at z = 0. */
export function plate(p: P2[], d: number, bevel: number): Verts {
  const o: Verts = []; const n = p.length; const inn: P2[] = new Array(n); const nr: P2[] = new Array(n);
  for (let i = 0; i < n; i++) { const e = norm2([p[(i + 1) % n][0] - p[i][0], p[(i + 1) % n][1] - p[i][1]]); nr[i] = [e[1], -e[0]]; }
  for (let i = 0; i < n; i++) { const a = nr[(i + n - 1) % n], b = nr[i]; const k = bevel / Math.max(.35, 1 + a[0] * b[0] + a[1] * b[1]); inn[i] = [p[i][0] - (a[0] + b[0]) * k, p[i][1] - (a[1] + b[1]) * k]; }
  for (let i = 1; i < n - 1; i++) for (const q of [inn[0], inn[i], inn[i + 1]]) vtx(o, [q[0], q[1], 0], NZ, [0, 0]);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n; const side: P3 = [nr[i][0], nr[i][1], 0]; const m = norm3(sub3(side, [0, 0, 1]));
    quad(o, [inn[i][0], inn[i][1], 0], [inn[j][0], inn[j][1], 0], [p[i][0], p[i][1], bevel], [p[j][0], p[j][1], bevel], m, m, m, m, [0, 0]);
    quad(o, [p[i][0], p[i][1], bevel], [p[j][0], p[j][1], bevel], [p[i][0], p[i][1], d], [p[j][0], p[j][1], d], side, side, side, side, [0, 0]);
  }
  return o;
}

/** A unit box standing on y = 0 and rising to y = -1, each face with its own 0..1 coordinates so its edges can be lit. */
export function cube(): Verts {
  const o: Verts = [];
  const F = (a: P3, u: P3, v: P3, n: P3) => { const A = a, B = add3(a, u), C = add3(a, v), D = add3(add3(a, u), v); vtx(o, A, n, [0, 0]); vtx(o, B, n, [1, 0]); vtx(o, C, n, [0, 1]); vtx(o, C, n, [0, 1]); vtx(o, B, n, [1, 0]); vtx(o, D, n, [1, 1]); };
  const X: P3 = [1, 0, 0], Y: P3 = [0, -1, 0], Z: P3 = [0, 0, 1];
  F([-.5, 0, .5], X, Y, Z); F([-.5, 0, -.5], Z, Y, mul3(X, -1)); F([.5, 0, -.5], Z, Y, X); F([-.5, 0, -.5], X, Y, mul3(Z, -1)); F([-.5, -1, -.5], X, Z, Y);
  return o;
}

/** A heavy frame: a cross-section carried along the line where it meets the view (inner) and out past the edge of the screen (outer). */
export function rim(inner: P2[], outer: P2[], cut: [number, number][]): Verts {
  const o: Verts = []; const n = inner.length, m = cut.length - 1;
  const P = (i: number, j: number): P3 => { const t = cut[j][0]; return [inner[i][0] + (outer[i][0] - inner[i][0]) * t, inner[i][1] + (outer[i][1] - inner[i][1]) * t, cut[j][1]]; };
  const Face = (i: number, j: number): P3 => {
    if (i < 0 || i + 1 >= n) return [0, 0, 0];
    const a = P(i, j), b = P(i + 1, j), c = P(i, j + 1), d = P(i + 1, j + 1);
    let v = add3(cross(sub3(b, a), sub3(c, a)), cross(sub3(d, b), sub3(c, b))); if (len3(v) < 1e-4) return [0, 0, 0];
    v = norm3(v); return v[2] > 0 ? mul3(v, -1) : v;
  };
  // smooth along the frame, crisp across it, so highlights run along the metal
  const At = (i: number, j: number): P3 => { const v = add3(Face(i - 1, j), Face(i, j)); return len3(v) < 1e-3 ? NZ : norm3(v); };
  for (let i = 0; i + 1 < n; i++) for (let j = 0; j < m; j++) quad(o, P(i, j), P(i + 1, j), P(i, j + 1), P(i + 1, j + 1), At(i, j), At(i + 1, j), At(i, j), At(i + 1, j), [i, j]);
  return o;
}

export function floor(): Verts {
  const o: Verts = []; const n: P3 = [0, -1, 0];
  vtx(o, [-.5, 0, -.5], n, [0, 0]); vtx(o, [.5, 0, -.5], n, [1, 0]); vtx(o, [-.5, 0, .5], n, [0, 1]); vtx(o, [-.5, 0, .5], n, [0, 1]); vtx(o, [.5, 0, -.5], n, [1, 0]); vtx(o, [.5, 0, .5], n, [1, 1]);
  return o;
}

/** A block with every edge broken. Centred on x and y, front face at z = 0. */
export function block(w: number, h: number, d: number, bevel: number): Verts {
  const o: Verts = []; const x = w / 2, y = h / 2, k = bevel;
  const f: P3[] = [[-x + k, -y + k, 0], [x - k, -y + k, 0], [x - k, y - k, 0], [-x + k, y - k, 0]], s: P3[] = [[-x, -y, k], [x, -y, k], [x, y, k], [-x, y, k]], e: P3[] = [[-x, -y, d], [x, -y, d], [x, y, d], [-x, y, d]];
  const side: P3[] = [[0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0]];
  quad(o, f[0], f[1], f[3], f[2], NZ, NZ, NZ, NZ, [0, 0]);
  for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; const nn = norm3(sub3(side[i], [0, 0, 1])); quad(o, f[i], f[j], s[i], s[j], nn, nn, nn, nn, [0, 0]); quad(o, s[i], s[j], e[i], e[j], side[i], side[i], side[i], side[i], [0, 0]); }
  return o;
}

/** The unit quads every flat effect is drawn on. */
export const unitQuad = (): Verts => { const o: Verts = []; vtx(o, [0, 0, 0], NZ, [0, 0]); vtx(o, [1, 0, 0], NZ, [1, 0]); vtx(o, [0, 1, 0], NZ, [0, 1]); vtx(o, [0, 1, 0], NZ, [0, 1]); vtx(o, [1, 0, 0], NZ, [1, 0]); vtx(o, [1, 1, 0], NZ, [1, 1]); return o; };
/** App.Unit / Panel "line": a unit long strip centred on y = 0. */
export const lineQuad = (): Verts => { const o: Verts = []; vtx(o, [0, -.5, 0], NZ, [0, 0]); vtx(o, [1, -.5, 0], NZ, [1, 0]); vtx(o, [0, .5, 0], NZ, [0, 1]); vtx(o, [0, .5, 0], NZ, [0, 1]); vtx(o, [1, -.5, 0], NZ, [1, 0]); vtx(o, [1, .5, 0], NZ, [1, 1]); return o; };
/** Oculus "unit": a unit quad centred on the origin. */
export const centredQuad = (): Verts => { const o: Verts = []; vtx(o, [-.5, -.5, 0], NZ, [0, 0]); vtx(o, [.5, -.5, 0], NZ, [1, 0]); vtx(o, [-.5, .5, 0], NZ, [0, 1]); vtx(o, [-.5, .5, 0], NZ, [0, 1]); vtx(o, [.5, -.5, 0], NZ, [1, 0]); vtx(o, [.5, .5, 0], NZ, [1, 1]); return o; };

/** App.Dart: the cockpit's own pointer, a faceted metal dart. */
export function dart(): Verts {
  const tip: P3 = [0, 0, 0], l: P3 = [5, 31, 4], r: P3 = [25, 20, 4], b: P3 = [12.5, 20.5, -5]; const v: Verts = [];
  const T = (x: P3, y: P3, z: P3) => { let n = norm3(cross(sub3(y, x), sub3(z, x))); if (n[2] > 0) n = mul3(n, -1); vtx(v, x, n, [0, 0]); vtx(v, y, n, [0, 0]); vtx(v, z, n, [0, 0]); };
  T(tip, b, l); T(tip, r, b); return v;
}

/** A round column one unit wide and high, standing on y = 0; `open` leaves the ends off. The texture height runs up it. */
export const tube = (open = false, n = 40) => (): Verts => {
  const o: Verts = [], P = (i: number, y: number): P3 => { const a = i / n * Math.PI * 2; return [Math.cos(a) * .5, y, Math.sin(a) * .5]; }, N = (i: number): P3 => { const a = i / n * Math.PI * 2; return [Math.cos(a), 0, Math.sin(a)]; };
  for (let i = 0; i < n; i++) { for (const [k, y] of [[i, 0], [i + 1, 0], [i, 1], [i, 1], [i + 1, 0], [i + 1, 1]]) vtx(o, P(k, -y), N(k), [.5, y]); if (!open) { const u: P3 = [0, -1, 0]; vtx(o, [0, -1, 0], u, [.5, .5]); vtx(o, P(i, -1), u, [.5, .5]); vtx(o, P(i + 1, -1), u, [.5, .5]); } }
  return o;
};
/** The thin ground rim of a glass tube, one unit wide, lying flat. */
export function hoop(n = 48): Verts {
  const o: Verts = [], P = (i: number, r: number, y: number): P3 => { const a = i / n * Math.PI * 2; return [Math.cos(a) * r, y, Math.sin(a) * r]; };
  for (let i = 0; i < n; i++) { const N = (k: number): P3 => { const a = k / n * Math.PI * 2; return [Math.cos(a) * .97, -.24, Math.sin(a) * .97]; }; for (const [k, r, y] of [[i, .5, .9], [i + 1, .5, .9], [i, .5, -.9], [i, .5, -.9], [i + 1, .5, .9], [i + 1, .5, -.9], [i, .47, -.9], [i + 1, .47, -.9], [i, .5, -.9], [i, .5, -.9], [i + 1, .47, -.9], [i + 1, .5, -.9]]) vtx(o, P(k, r, y), N(k), [.5, .5]); }
  return o;
}
