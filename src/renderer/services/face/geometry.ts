/**
 * The arithmetic of face reading, with no camera and no model in it (so it is tested directly).
 *
 * A face arrives as 478 mesh points (x, y in 0..1 of the picture, z as depth). From those come:
 * where the face is, which way the head points, how big it is in the picture, the five points the
 * face-print model wants (eyes, nose, mouth corners) and whether the person blinked.
 *
 * The numbers match the classic interface exactly, because both interfaces check a face against the
 * same stored face print: a different crop here would make a face enrolled there fail here.
 */

export interface Landmark {
  x: number;
  y: number;
  z: number;
}

export interface Pose {
  yaw: number;
  pitch: number;
  roll: number;
}

export interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/** One reading of the camera picture. */
export interface FaceFrame {
  present: boolean;
  landmarks: Landmark[] | null;
  box: Box | null;
  pose: Pose | null;
  /** 1 = open, 0 = closed. */
  eyeL: number;
  eyeR: number;
  /** Distance between the eyes as a share of the picture width: how close the face is. */
  span: number;
  /** Brightness of the face, 0..255; -1 when not measured. */
  luma: number;
}

export const NO_FACE: FaceFrame = { present: false, landmarks: null, box: null, pose: null, eyeL: 0, eyeR: 0, span: 0, luma: -1 };

export const MESH_POINTS = 478;
/** Mesh point numbers (MediaPipe face mesh with irises). */
const P = { noseTip: 1, forehead: 10, chin: 152, eyeOuterA: 33, eyeOuterB: 263, mouthA: 61, mouthB: 291, irisA: 468, irisB: 473 };

/** The face-print model reads a 112 × 112 crop with the eyes, nose and mouth at these places. */
export const CROP = 112;
export const CROP_TEMPLATE: readonly (readonly [number, number])[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
export const PRINT_SIZE = 128;
/** A relaxed head tilts down a little towards a screen: "straight" is measured from here. */
export const PITCH_REST = 6;

const DEG = 180 / Math.PI;
type Pt = [number, number];

/** Left eye, right eye, nose tip, left mouth corner, right mouth corner, in picture pixels. */
export function fivePoints(lm: Landmark[], width: number, height: number): Pt[] {
  const at = (i: number): Pt => [lm[i].x * width, lm[i].y * height];
  const byX = (a: Pt, b: Pt) => a[0] - b[0];
  const eyes = [at(P.irisA), at(P.irisB)].sort(byX);
  const mouth = [at(P.mouthA), at(P.mouthB)].sort(byX);
  return [eyes[0], eyes[1], at(P.noseTip), mouth[0], mouth[1]];
}

export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

/** The turn, scale and shift (no stretching) that best lays `from` over `to`. */
export function similarity(from: readonly (readonly [number, number])[], to: readonly (readonly [number, number])[]): Similarity {
  const n = from.length;
  let fx = 0;
  let fy = 0;
  let tx = 0;
  let ty = 0;
  for (let i = 0; i < n; i += 1) {
    fx += from[i][0];
    fy += from[i][1];
    tx += to[i][0];
    ty += to[i][1];
  }
  fx /= n;
  fy /= n;
  tx /= n;
  ty /= n;
  let dot = 0;
  let cross = 0;
  let size = 0;
  for (let i = 0; i < n; i += 1) {
    const ax = from[i][0] - fx;
    const ay = from[i][1] - fy;
    const bx = to[i][0] - tx;
    const by = to[i][1] - ty;
    dot += ax * bx + ay * by;
    cross += ax * by - ay * bx;
    size += ax * ax + ay * ay;
  }
  if (size < 1e-9) return { a: 1, b: 0, tx: tx - fx, ty: ty - fy };
  const a = dot / size;
  const b = cross / size;
  return { a, b, tx: tx - (a * fx - b * fy), ty: ty - (b * fx + a * fy) };
}

/** Where a point lands under a similarity (what the canvas transform a, b, -b, a, tx, ty does). */
export function applySimilarity(s: Similarity, p: readonly [number, number]): Pt {
  return [s.a * p[0] - s.b * p[1] + s.tx, s.b * p[0] + s.a * p[1] + s.ty];
}

export function headPose(lm: Landmark[], width: number, height: number): Pose {
  const a = lm[P.eyeOuterA];
  const b = lm[P.eyeOuterB];
  const top = lm[P.forehead];
  const chin = lm[P.chin];
  const dx = (b.x - a.x) * width;
  const dy = (b.y - a.y) * height;
  const dz = (b.z - a.z) * width;
  const down = (chin.y - top.y) * height;
  const depth = (chin.z - top.z) * width;
  return {
    yaw: -Math.atan2(dz, Math.abs(dx) || 1e-6) * DEG,
    pitch: Math.atan2(depth, Math.abs(down) || 1e-6) * DEG,
    roll: -Math.atan2(dy, dx || 1e-6) * DEG,
  };
}

export function faceBox(lm: Landmark[]): Box {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < 468 && i < lm.length; i += 1) {
    const p = lm[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY };
}

export function eyeSpan(lm: Landmark[], width: number, height: number): number {
  const a = lm[P.irisA];
  const b = lm[P.irisB];
  return Math.hypot((b.x - a.x) * width, (b.y - a.y) * height) / width;
}

/** Scale a list of numbers to length 1. */
export function unit(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let sum = 0;
  for (let i = 0; i < v.length; i += 1) sum += v[i] * v[i];
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < v.length; i += 1) out[i] = v[i] / norm;
  return out;
}

/** How alike two face prints are (both of length 1): 1 = the same, 0 = unrelated. */
export function alike(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot;
}

/** The middle of several face prints. */
export function meanPrint(list: ArrayLike<number>[]): Float32Array {
  const sum = new Float32Array(list[0].length);
  for (const v of list) for (let i = 0; i < sum.length; i += 1) sum[i] += v[i];
  return unit(sum);
}

/** What is wrong with the way the face sits in the picture; '' = good enough to read. */
export type Hint = '' | 'none' | 'closer' | 'back' | 'centre' | 'straight' | 'dark' | 'bright';

export function faceQuality(f: FaceFrame): Hint {
  if (!f.present || !f.box || !f.pose) return 'none';
  if (f.span < 0.085) return 'closer';
  if (f.span > 0.3) return 'back';
  if (Math.abs(f.box.cx - 0.5) > 0.2 || Math.abs(f.box.cy - 0.5) > 0.23) return 'centre';
  if (Math.abs(f.pose.yaw) > 20 || Math.abs(f.pose.pitch - PITCH_REST) > 22 || Math.abs(f.pose.roll) > 20) return 'straight';
  if (f.luma >= 0 && f.luma < 42) return 'dark';
  if (f.luma > 238) return 'bright';
  return '';
}

/**
 * Blink watcher: the proof that a live person is in front of the camera and not a photo.
 * A blink counts when both eyes close and open again within 40–900 ms without the head moving.
 */
export class Blink {
  static readonly MAX_MS = 900;
  static readonly MIN_MS = 40;
  static readonly WARMUP = 6;
  static readonly POSE_SLACK = 8;

  private baseline = 0;
  private samples = 0;
  private closedAt = 0;
  private poseAtClose: { yaw: number; pitch: number } | null = null;
  private wasOpen = false;
  count = 0;

  private drop(): number {
    return Math.max(0.3, this.baseline * 0.45);
  }

  isOpen(l: number, r: number): boolean {
    return this.samples >= Blink.WARMUP && Math.min(l, r) > this.baseline - 0.15;
  }

  isClosed(l: number, r: number): boolean {
    return this.samples >= Blink.WARMUP && Math.max(l, r) < this.baseline - this.drop();
  }

  /** Feed one frame. True on the frame a blink completes. */
  update(l: number, r: number, now: number, pose: Pose | null): boolean {
    const low = Math.min(l, r);
    if (this.samples === 0) this.baseline = low;
    else if (low > this.baseline) this.baseline += (low - this.baseline) * 0.5;
    else if (low > this.baseline - 0.12) this.baseline += (low - this.baseline) * 0.1;
    this.samples += 1;
    if (this.isClosed(l, r)) {
      if (this.wasOpen && !this.closedAt) {
        this.closedAt = now;
        this.poseAtClose = pose ? { yaw: pose.yaw, pitch: pose.pitch } : null;
      }
      return false;
    }
    if (!this.isOpen(l, r)) return false;
    let blinked = false;
    if (this.closedAt) {
      const took = now - this.closedAt;
      const was = this.poseAtClose;
      const still = !pose || !was || (Math.abs(pose.yaw - was.yaw) < Blink.POSE_SLACK && Math.abs(pose.pitch - was.pitch) < Blink.POSE_SLACK);
      blinked = took >= Blink.MIN_MS && took <= Blink.MAX_MS && still;
      if (blinked) this.count += 1;
    }
    this.closedAt = 0;
    this.poseAtClose = null;
    this.wasOpen = true;
    return blinked;
  }

  reset(): void {
    this.baseline = 0;
    this.samples = 0;
    this.closedAt = 0;
    this.poseAtClose = null;
    this.wasOpen = false;
    this.count = 0;
  }
}
