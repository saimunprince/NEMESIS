/**
 * Gesture control: what a tracked hand means.
 *
 * Pure arithmetic: no camera, no page, no clock of its own. Each camera frame gives the 21 points
 * of one hand (or none) and the time; `step` answers with the commands for the main process
 * (electron/services/gesture-control.js `_runCmd`), which owns the real mouse and keyboard.
 *
 * The gestures, as the guide in the Visual hub describes them:
 *   open hand held still  → take control              fist moved up / down → scroll
 *   palm moves            → pointer follows           two fingers up       → command wheel
 *   thumb + index pinch   → click, hold to drag       hand lowered         → let go
 *   thumb + middle pinch  → right-click
 */

export interface Pt {
  x: number;
  y: number;
}

export type Button = 'left' | 'right';
export type ActionId = 'jarvis' | 'taskview' | 'forward' | 'desktop' | 'screenshot' | 'back' | 'playpause' | 'vol_up' | 'vol_down';
export type Cmd =
  | { t: 'arm' }
  | { t: 'engage'; on: boolean }
  | { t: 'target'; x: number; y: number }
  | { t: 'down'; button: Button; x: number; y: number }
  | { t: 'up'; button: Button }
  | { t: 'scroll'; dx: number; dy: number }
  | { t: 'action'; id: ActionId };
export type Mode = 'none' | 'arming' | 'hover' | 'press' | 'right' | 'scroll' | 'wheel' | 'volume';
export type Reach = 'small' | 'medium' | 'large';
export interface Prefs {
  reach: Reach;
  naturalScroll: boolean;
}

/** The command wheel, clockwise from the top. `volume` opens the volume slide; the rest are actions. */
export const WHEEL = ['jarvis', 'taskview', 'forward', 'volume', 'desktop', 'screenshot', 'back', 'playpause'] as const;
export type WheelItem = (typeof WHEEL)[number];

// ── Tuning ───────────────────────────────────────────────────────────────────────────────────
/** An open hand must stay this still, this long, to take control. */
export const ARM_MS = 550;
const ARM_STILL = 0.035;
/** Hand out of the picture this long: buttons are let go / control is given back. */
const LOST_RELEASE_MS = 250;
export const LOST_MS = 450;
/** After the real mouse took over, the hand waits this long before it may take control again. */
export const YIELD_COOLDOWN_MS = 1200;
/** A hand shape must hold this long before it counts (one odd frame changes nothing). */
const SHAPE_MS = 110;
/** Thumb-to-fingertip distance, in palm lengths: closer than ON is a pinch, it ends beyond OFF. */
const PINCH_ON = 0.3;
const PINCH_OFF = 0.46;
/** The other pinch must be this much farther, so one pinch is never read as both. */
const PINCH_MARGIN = 0.1;
/** A finger is straight when its tip is this much farther from the wrist than its middle joint. */
const STRAIGHT = 1.05;
/** How far the pointer travels for a hand that crosses the whole picture. */
const GAIN: Record<Reach, number> = { small: 4.2, medium: 3, large: 2.1 };
/** A pinched hand must move this far (of the picture) before the click becomes a drag. */
const DRAG_START = 0.022;
/** Wheel notches for a fist that travels the whole height of the picture. */
const SCROLL_GAIN = 34;
const SCROLL_DEAD = 0.004;
/** The fingertip must point this far from where the wheel opened to choose an item. */
const WHEEL_DEAD = 0.05;
/** One volume step per this much of the picture's height. */
const VOL_STEP = 0.035;

const dist = (a: Pt, b: Pt, k: number) => Math.hypot((a.x - b.x) * k, a.y - b.y);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export type Shape = 'open' | 'point' | 'two' | 'fist' | 'other';

export interface Pose {
  /** Centre of the palm (wrist and the four knuckles): steady while the fingers pinch. */
  palm: Pt;
  indexTip: Pt;
  shape: Shape;
  /** Thumb tip to index / middle tip, in palm lengths. */
  pinchIndex: number;
  pinchMiddle: number;
  /** Ring and little finger straight: the hand is a pointer, so a pinch is a click. */
  pointer: boolean;
}

/** Reads one hand. `camAspect` (width / height of the camera picture) makes distances true. */
export function readPose(hand: readonly Pt[], camAspect: number): Pose | null {
  if (!hand || hand.length < 21) return null;
  const k = camAspect > 0 ? camAspect : 1;
  const wrist = hand[0];
  const size = dist(wrist, hand[9], k);
  if (!(size > 1e-6)) return null;
  const straight = (tip: number, mid: number) => dist(hand[tip], wrist, k) > dist(hand[mid], wrist, k) * STRAIGHT;
  const index = straight(8, 6);
  const middle = straight(12, 10);
  const ring = straight(16, 14);
  const little = straight(20, 18);
  const pointer = ring && little;
  const shape: Shape = index && middle && pointer ? 'open' : pointer ? 'point' : index && middle && !ring && !little ? 'two' : !index && !middle && !ring && !little ? 'fist' : 'other';
  const knuckles = [0, 5, 9, 13, 17];
  const palm = { x: knuckles.reduce((s, i) => s + hand[i].x, 0) / 5, y: knuckles.reduce((s, i) => s + hand[i].y, 0) / 5 };
  return { palm, indexTip: hand[8], shape, pinchIndex: dist(hand[4], hand[8], k) / size, pinchMiddle: dist(hand[4], hand[12], k) / size, pointer };
}

/**
 * One-euro smoothing of one number: heavy when the hand is slow (no tremble in the pointer),
 * light when it is fast (no lag).
 */
class Smooth {
  private v: number | null = null;
  private dv = 0;
  private at = 0;

  reset(): void {
    this.v = null;
    this.dv = 0;
  }

  next(raw: number, now: number): number {
    if (this.v === null) {
      this.v = raw;
      this.at = now;
      return raw;
    }
    const dt = Math.max(1, now - this.at) / 1000;
    this.at = now;
    const alpha = (cutoff: number) => {
      const tau = 1 / (2 * Math.PI * cutoff);
      return 1 / (1 + tau / dt);
    };
    const speed = (raw - this.v) / dt;
    this.dv += alpha(1) * (speed - this.dv);
    this.v += alpha(1.4 + 9 * Math.abs(this.dv)) * (raw - this.v);
    return this.v;
  }
}

export interface Snapshot {
  mode: Mode;
  /** 0 = fingers apart, 1 = pinched. */
  pinch: number;
  /** While taking control: how much of the still-hold is done (0–1). */
  arming: number;
  /** The wheel item pointed at, or -1. */
  wheel: number;
  action: string;
  actionAt: number;
}

export class GestureMachine {
  private prefs: Prefs;
  private aspect: number;
  private cursor: Pt;
  private mode: Mode = 'none';
  private engaged = false;
  private armAt: number | null = null;
  private armPalm: Pt = { x: 0, y: 0 };
  private lostAt: number | null = null;
  private cooldownUntil = 0;
  private sx = new Smooth();
  private sy = new Smooth();
  private last: Pt | null = null;
  private shape: Shape = 'other';
  private seen: Shape = 'other';
  private seenAt = 0;
  private pinch: 'none' | 'index' | 'middle' = 'none';
  private held: Button | null = null;
  private pressPalm: Pt = { x: 0, y: 0 };
  private dragging = false;
  private scrollRest = 0;
  private wheelFrom: Pt = { x: 0, y: 0 };
  private wheelPick = -1;
  private wheelPinched = false;
  private volY = 0;
  private closeness = 0;
  private action = '';
  private actionAt = 0;
  private pending: Cmd[] = [];

  constructor(prefs: Prefs, aspect: number, cursor: Pt) {
    this.prefs = { ...prefs };
    this.aspect = aspect > 0 ? aspect : 16 / 9;
    this.cursor = { x: clamp01(cursor.x), y: clamp01(cursor.y) };
  }

  setPrefs(prefs: Prefs): void {
    this.prefs = { ...prefs };
  }

  /** Where the real pointer is on the controlled screen (the main process says so after `arm`). */
  setCursor(x: number, y: number, aspect: number): void {
    if (Number.isFinite(x) && Number.isFinite(y)) this.cursor = { x: clamp01(x), y: clamp01(y) };
    if (aspect > 0) this.aspect = aspect;
  }

  /** The real mouse moved: the hand lets go at once and has to take control again. */
  yield(now: number): void {
    if (this.held) this.pending.push({ t: 'up', button: this.held });
    if (this.engaged) this.pending.push({ t: 'engage', on: false });
    this.drop();
    this.cooldownUntil = now + YIELD_COOLDOWN_MS;
  }

  snapshot(now: number): Snapshot {
    const arming = this.mode === 'arming' && this.armAt !== null ? clamp01((now - this.armAt) / ARM_MS) : 0;
    return { mode: this.mode, pinch: this.closeness, arming, wheel: this.mode === 'wheel' ? this.wheelPick : -1, action: this.action, actionAt: this.actionAt };
  }

  private drop(): void {
    this.engaged = false;
    this.mode = 'none';
    this.held = null;
    this.pinch = 'none';
    this.armAt = null;
    this.dragging = false;
    this.wheelPick = -1;
    this.wheelPinched = false;
    this.last = null;
    this.sx.reset();
    this.sy.reset();
  }

  /** One camera frame. `hand` = 21 points in the picture (0–1), or null when no hand is seen. */
  step(hand: readonly Pt[] | null, now: number, camAspect = 4 / 3): Cmd[] {
    const out = this.pending;
    this.pending = [];
    const pose = hand ? readPose(hand, camAspect) : null;

    if (!pose) {
      this.closeness = 0;
      if (this.lostAt === null) this.lostAt = now;
      const gone = now - this.lostAt;
      if (this.held && gone >= LOST_RELEASE_MS) {
        out.push({ t: 'up', button: this.held });
        this.held = null;
        this.pinch = 'none';
        this.mode = 'hover';
      }
      if (this.engaged && gone >= LOST_MS) {
        out.push({ t: 'engage', on: false });
        this.drop();
      }
      if (!this.engaged) {
        this.mode = 'none';
        this.armAt = null;
      }
      return out;
    }
    this.lostAt = null;

    // A shape counts once it has held for a moment.
    if (pose.shape !== this.seen) {
      this.seen = pose.shape;
      this.seenAt = now;
    }
    if (now - this.seenAt >= SHAPE_MS) this.shape = this.seen;

    const near = Math.min(pose.pinchIndex, pose.pinchMiddle);
    this.closeness = clamp01(1 - (near - PINCH_ON) / (1.1 - PINCH_ON));

    if (!this.engaged) {
      if (now < this.cooldownUntil || pose.shape !== 'open') {
        this.armAt = null;
        this.mode = 'none';
        return out;
      }
      if (this.armAt === null) {
        out.push({ t: 'arm' });
        this.armAt = now;
        this.armPalm = pose.palm;
      } else if (dist(pose.palm, this.armPalm, camAspect) > ARM_STILL) {
        this.armAt = now;
        this.armPalm = pose.palm;
      }
      this.mode = 'arming';
      if (now - this.armAt >= ARM_MS) {
        this.engaged = true;
        this.mode = 'hover';
        this.shape = 'open';
        this.pinch = 'none';
        this.sx.reset();
        this.sy.reset();
        this.last = { x: this.sx.next(pose.palm.x, now), y: this.sy.next(pose.palm.y, now) };
        out.push({ t: 'engage', on: true });
      }
      return out;
    }

    const palm = { x: this.sx.next(pose.palm.x, now), y: this.sy.next(pose.palm.y, now) };
    const prev = this.last ?? palm;
    this.last = palm;
    // The camera picture is not a mirror: a hand moving to its owner's right moves left in it.
    const moveX = -(palm.x - prev.x);
    const moveY = palm.y - prev.y;
    const gain = GAIN[this.prefs.reach] ?? GAIN.medium;
    const follow = () => {
      if (!moveX && !moveY) return;
      const x = clamp01(this.cursor.x + moveX * gain);
      const y = clamp01(this.cursor.y + ((moveY * gain) / camAspect) * this.aspect);
      if (x === this.cursor.x && y === this.cursor.y) return;
      this.cursor = { x, y };
      out.push({ t: 'target', x, y });
    };

    // ── A button is down: only its own pinch can end it ──────────────────────────────────────
    if (this.mode === 'press' || this.mode === 'right') {
      const d = this.mode === 'press' ? pose.pinchIndex : pose.pinchMiddle;
      if (d > PINCH_OFF) {
        if (this.held) out.push({ t: 'up', button: this.held });
        this.held = null;
        this.pinch = 'none';
        this.dragging = false;
        this.mode = 'hover';
        return out;
      }
      if (this.mode === 'press') {
        if (!this.dragging && dist(palm, this.pressPalm, camAspect) > DRAG_START) this.dragging = true;
        else if (this.dragging) follow();
      }
      return out;
    }

    // ── Volume slide: the wheel's pinch is still held ────────────────────────────────────────
    if (this.mode === 'volume') {
      if (pose.pinchIndex > PINCH_OFF) {
        this.mode = 'wheel';
        this.wheelPinched = false;
        this.wheelPick = -1;
        this.wheelFrom = pose.indexTip;
        return out;
      }
      let steps = 0;
      while (this.volY - palm.y >= VOL_STEP && steps < 6) {
        out.push({ t: 'action', id: 'vol_up' });
        this.volY -= VOL_STEP;
        steps += 1;
      }
      while (palm.y - this.volY >= VOL_STEP && steps < 6) {
        out.push({ t: 'action', id: 'vol_down' });
        this.volY += VOL_STEP;
        steps += 1;
      }
      return out;
    }

    // ── Command wheel ────────────────────────────────────────────────────────────────────────
    if (this.mode === 'wheel') {
      if (this.shape === 'fist' || this.shape === 'open' || this.shape === 'point') {
        this.mode = this.shape === 'fist' ? 'scroll' : 'hover';
        this.scrollRest = 0;
        this.wheelPick = -1;
        this.wheelPinched = false;
        return out;
      }
      if (this.wheelPinched) {
        if (pose.pinchIndex > PINCH_OFF) this.wheelPinched = false;
        return out;
      }
      if (pose.pinchIndex < PINCH_ON && !pose.pointer) {
        this.wheelPinched = true;
        const item = this.wheelPick >= 0 ? WHEEL[this.wheelPick] : null;
        if (item === 'volume') {
          this.mode = 'volume';
          this.volY = palm.y;
        } else if (item) {
          out.push({ t: 'action', id: item });
          this.action = item;
          this.actionAt = now;
        }
        return out;
      }
      // The choice follows the fingertip only while two fingers are plainly up, so bending the
      // finger to pinch does not change it.
      if (pose.shape === 'two' && pose.pinchIndex > PINCH_OFF) {
        const dx = -(pose.indexTip.x - this.wheelFrom.x) * camAspect;
        const dy = pose.indexTip.y - this.wheelFrom.y;
        if (Math.hypot(dx, dy) < WHEEL_DEAD) this.wheelPick = -1;
        else {
          const turn = Math.atan2(dx, -dy); // 0 = up, clockwise positive
          this.wheelPick = ((Math.round(turn / (Math.PI / 4)) % 8) + 8) % 8;
        }
      }
      return out;
    }

    // ── Scroll: a fist ───────────────────────────────────────────────────────────────────────
    if (this.shape === 'fist') {
      if (this.mode !== 'scroll') {
        this.mode = 'scroll';
        this.scrollRest = 0;
        return out;
      }
      this.scrollRest += moveY;
      if (Math.abs(this.scrollRest) >= SCROLL_DEAD) {
        // Hand up = wheel up (the page moves down), like a mouse wheel; "natural" turns it round.
        const dy = -this.scrollRest * SCROLL_GAIN * (this.prefs.naturalScroll ? -1 : 1);
        this.scrollRest = 0;
        out.push({ t: 'scroll', dx: 0, dy });
      }
      return out;
    }

    // ── Two fingers up: open the wheel ───────────────────────────────────────────────────────
    if (this.shape === 'two') {
      this.mode = 'wheel';
      this.wheelFrom = pose.indexTip;
      this.wheelPick = -1;
      this.wheelPinched = false;
      return out;
    }

    // ── Pointer ──────────────────────────────────────────────────────────────────────────────
    this.mode = 'hover';
    if (pose.pointer) {
      if (pose.pinchIndex < PINCH_ON && pose.pinchIndex <= pose.pinchMiddle) this.pinch = 'index';
      else if (pose.pinchMiddle < PINCH_ON && pose.pinchMiddle < pose.pinchIndex - PINCH_MARGIN) this.pinch = 'middle';
      if (this.pinch !== 'none') {
        const button: Button = this.pinch === 'index' ? 'left' : 'right';
        this.held = button;
        this.mode = button === 'left' ? 'press' : 'right';
        this.pressPalm = palm;
        this.dragging = false;
        out.push({ t: 'down', button, x: this.cursor.x, y: this.cursor.y });
        return out;
      }
    }
    follow();
    return out;
  }
}
