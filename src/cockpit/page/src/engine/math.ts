// System.Numerics semantics, so the C# can be ported line for line: row vectors, v * M, and A * B means "A, then B".
// A matrix is 16 floats, row-major (M11 M12 M13 M14, M21 ...).

export type Mat4 = Float32Array;
export interface V2 { x: number; y: number }
export interface V3 { x: number; y: number; z: number }
export type V4 = [number, number, number, number];

export const v2 = (x: number, y: number): V2 => ({ x, y });

export function identity(): Mat4 { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; }
export const IDENTITY: Mat4 = identity();

// While a frame is being drawn (Engine.Begin .. End) the matrices made here come from a pool that is handed out again from the
// start on the next frame, so drawing allocates nothing. A matrix made while drawing must not be kept past the frame: none is
// (Engine.World goes back to IDENTITY at Begin). Outside a frame every call returns a fresh matrix, as before.
const pool: Float32Array[] = []; let used = 0; let pooling = false;
export function framePool(on: boolean) { pooling = on; if (on) used = 0; }
/** A zeroed 4x4: pooled while drawing, fresh otherwise. */
function blank(): Mat4 {
  if (!pooling) return new Float32Array(16);
  let m = pool[used]; if (m === undefined) { m = new Float32Array(16); pool.push(m); } else m.fill(0); used++; return m;
}
function ident(): Mat4 { const m = blank(); m[0] = m[5] = m[10] = m[15] = 1; return m; }

export function translation(x: number, y: number, z: number): Mat4 { const m = ident(); m[12] = x; m[13] = y; m[14] = z; return m; }
export function scale(x: number, y: number, z: number): Mat4 { const m = blank(); m[0] = x; m[5] = y; m[10] = z; m[15] = 1; return m; }
/** Uniform scale, like Matrix4x4.CreateScale(float). */
export function scale1(s: number): Mat4 { return scale(s, s, s); }
export function rotX(r: number): Mat4 { const c = Math.cos(r), s = Math.sin(r), m = ident(); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m; }
export function rotY(r: number): Mat4 { const c = Math.cos(r), s = Math.sin(r), m = ident(); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m; }
export function rotZ(r: number): Mat4 { const c = Math.cos(r), s = Math.sin(r), m = ident(); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m; }

/** Which point of the sheet z = 0, drawn with `m`, is seen at (x, y) on a screen with its middle at (cx, cy), looked at from `eye` before it. */
export function seenAt(m: ArrayLike<number>, x: number, y: number, cx: number, cy: number, eye: number): V2 {
  const a = x - cx, b = y - cy, far = eye + m[14], p = m[0] * eye - a * m[2], q = m[4] * eye - a * m[6], r = m[1] * eye - b * m[2], s = m[5] * eye - b * m[6], u = a * far - (m[12] - cx) * eye, v = b * far - (m[13] - cy) * eye, d = p * s - q * r;
  return { x: (u * s - q * v) / d, y: (p * v - r * u) / d };
}

/** scale(len, h, 1) * rotZ(angle) * translation(x, y, z) in one step, given the angle's cosine and sine. */
export function strip(len: number, h: number, c: number, sn: number, x: number, y: number, z: number): Mat4 {
  const m = blank(); m[0] = len * c; m[1] = len * sn; m[4] = -h * sn; m[5] = h * c; m[10] = 1; m[12] = x; m[13] = y; m[14] = z; m[15] = 1; return m;
}
/** a * b written into o at offset `at` (o may not alias a or b). */
export function mulInto(o: Float32Array, at: number, a: ArrayLike<number>, b: ArrayLike<number>) {
  for (let r = 0; r < 4; r++) {
    const a0 = a[r * 4], a1 = a[r * 4 + 1], a2 = a[r * 4 + 2], a3 = a[r * 4 + 3], k = at + r * 4;
    o[k] = a0 * b[0] + a1 * b[4] + a2 * b[8] + a3 * b[12];
    o[k + 1] = a0 * b[1] + a1 * b[5] + a2 * b[9] + a3 * b[13];
    o[k + 2] = a0 * b[2] + a1 * b[6] + a2 * b[10] + a3 * b[14];
    o[k + 3] = a0 * b[3] + a1 * b[7] + a2 * b[11] + a3 * b[15];
  }
}
export function mul2(a: Mat4, b: Mat4): Mat4 { const o = blank(); mulInto(o, 0, a, b); return o; }
/** mul(a, b, c) is a * b * c in C#. */
export function mul(a: Mat4, b: Mat4, c?: Mat4, d?: Mat4, e?: Mat4, f?: Mat4, g?: Mat4, h?: Mat4, ...more: Mat4[]): Mat4 {
  let o = mul2(a, b); if (c) o = mul2(o, c); if (d) o = mul2(o, d); if (e) o = mul2(o, e); if (f) o = mul2(o, f); if (g) o = mul2(o, g); if (h) o = mul2(o, h);
  for (const m of more) o = mul2(o, m); return o;
}

/** Vector3.Transform(v, m). */
export function transform(v: V3, m: Mat4): V3 {
  return { x: v.x * m[0] + v.y * m[4] + v.z * m[8] + m[12], y: v.x * m[1] + v.y * m[5] + v.z * m[9] + m[13], z: v.x * m[2] + v.y * m[6] + v.z * m[10] + m[14] };
}

export function lerp4(a: V4, b: V4, t: number): V4 { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]; }
/** c.Al(a): the same colour with its alpha multiplied. */
export function al(c: V4, a: number): V4 { return [c[0], c[1], c[2], c[3] * a]; }
export function withW(c: V4, w: number): V4 { return [c[0], c[1], c[2], w]; }
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const TAU = Math.PI * 2;
