import { Blink, PITCH_REST, alike, faceQuality, meanPrint, type FaceFrame, type Hint, type Landmark } from '../../services/face/geometry';

/**
 * The two face scans of Face Lock, as plain step-by-step logic (no camera, no page): each camera
 * reading goes in through `frame`, and the scan moves on by itself.
 *
 * Both follow the classic interface step for step and number for number, because they work
 * against the same stored face print in the main process.
 *
 * A scan only gathers face prints. Whether a face is the owner's is decided by the main process.
 */

export type PrintFn = (landmarks: Landmark[]) => Promise<Float32Array | null>;

const PRINT_GAP_MS = 150;

// ── unlock ──────────────────────────────────────────────────────────────────

export type UnlockPhase =
  /** Nobody in the picture yet. */
  | 'search'
  /** A face is there; waiting for it to sit well. */
  | 'acquire'
  /** Waiting for a blink: proof of a live person. */
  | 'liveness'
  /** Blink seen; gathering the face prints. */
  | 'capture'
  /** Prints handed over; this scan is finished. */
  | 'sent';

const ACQUIRE_MS = 320;
const LOST_MS = 450;
const JUMP = 0.22;
const PRINTS_BEFORE_BLINK = 2;
const PRINTS = 4;
const PRINTS_MIN = 3;
const CAPTURE_MS = 4500;

export class UnlockScan {
  phase: UnlockPhase = 'search';
  hint: Hint = 'none';
  private epoch = 0;
  private since = 0;
  private lastSeen = 0;
  private lastPrint = 0;
  private busy = false;
  private lastBox: { cx: number; cy: number } | null = null;
  private probes: Float32Array[] = [];
  private readonly blink = new Blink();

  /** `send` gets 3 or 4 face prints taken around one blink. */
  constructor(private readonly send: (probes: number[][]) => void) {}

  /** Start over (a new person, a failed try). */
  reset(): void {
    this.epoch += 1;
    this.probes = [];
    this.lastBox = null;
    this.busy = false;
    this.blink.reset();
    this.phase = 'search';
  }

  frame(f: FaceFrame, now: number, print: PrintFn): void {
    if (this.phase === 'sent') return;
    const hint = faceQuality(f);
    this.hint = hint;
    const good = hint === '';
    if (f.present && f.box) {
      // A face that jumps across the picture is another face: nothing gathered so far counts.
      if (this.lastBox && Math.hypot(f.box.cx - this.lastBox.cx, f.box.cy - this.lastBox.cy) > JUMP && this.phase !== 'search') this.reset();
      this.lastBox = { cx: f.box.cx, cy: f.box.cy };
      this.lastSeen = now;
    } else if (this.phase !== 'search' && now - this.lastSeen > LOST_MS) this.reset();

    const blinked = f.present && this.blink.update(f.eyeL, f.eyeR, now, f.pose);
    const eyesOpen = this.blink.isOpen(f.eyeL, f.eyeR);

    if (this.phase === 'search') {
      if (f.present) {
        this.since = now;
        this.phase = 'acquire';
      }
      return;
    }
    if (this.phase === 'acquire') {
      if (!good) this.since = now;
      else if (now - this.since > ACQUIRE_MS) {
        this.blink.count = 0;
        this.phase = 'liveness';
      }
      return;
    }
    // liveness or capture
    if (this.phase === 'liveness' && blinked) {
      this.since = now;
      this.phase = 'capture';
    }
    const want = this.phase === 'capture' ? PRINTS : PRINTS_BEFORE_BLINK;
    if (good && eyesOpen && f.landmarks && !this.busy && this.probes.length < want && now - this.lastPrint > PRINT_GAP_MS) {
      this.busy = true;
      this.lastPrint = now;
      const epoch = this.epoch;
      void print(f.landmarks).then(
        (vec) => {
          if (epoch !== this.epoch) return;
          this.busy = false;
          if (vec) this.probes.push(vec);
        },
        () => {
          if (epoch === this.epoch) this.busy = false;
        },
      );
    }
    if (this.phase === 'capture' && !this.busy) {
      if (this.probes.length >= PRINTS || (this.probes.length >= PRINTS_MIN && now - this.since > CAPTURE_MS)) {
        const out = this.probes.map((p) => Array.from(p));
        this.probes = [];
        this.phase = 'sent';
        this.send(out);
      } else if (now - this.since > CAPTURE_MS * 2) this.reset();
    }
  }
}

// ── set-up (enrolment) ──────────────────────────────────────────────────────

export type EnrolPhase =
  | 'search'
  /** Looking straight ahead: three prints of the face from the front. */
  | 'centre'
  /** Head turned in a circle: one print per direction. */
  | 'angles'
  /** One blink, then three prints to check the scan against itself. */
  | 'blink'
  /** The scan is good: `templates()` is ready to save. */
  | 'ready'
  /** The scan did not hold together: start again. */
  | 'failed';

export type EnrolHint = Hint | 'look' | 'less' | 'come_back';

export const SECTORS = 8;
const CENTRE_HOLD_MS = 450;
const CENTRE_SHOTS = 3;
const ANGLE_MIN = 9;
const ANGLE_MAX = 34;
const PITCH_GAIN = 1.35;
const SECTORS_ENOUGH = 6;
const ANGLES_MS = 22_000;
const SAME_PERSON = 0.3;
/** The check prints must match the scan at least this well, or the scan is not worth keeping. */
const SELF_CHECK = 0.62;
const CHECK_PRINTS = 3;

export class EnrolScan {
  phase: EnrolPhase = 'search';
  hint: EnrolHint = 'none';
  /** Which of the eight directions the head points to now (-1 = none). */
  pointing = -1;
  private epoch = 0;
  private since = 0;
  private lastPrint = 0;
  private busy = false;
  private centreShots: Float32Array[] = [];
  private centrePoses: { yaw: number; pitch: number }[] = [];
  private centre: Float32Array | null = null;
  private base = { yaw: 0, pitch: PITCH_REST };
  private sectors: (Float32Array | null)[] = Array(SECTORS).fill(null);
  private checks: Float32Array[] = [];
  private readonly blink = new Blink();

  /** How many of the eight directions are done. */
  get mapped(): number {
    return this.sectors.filter(Boolean).length;
  }

  get blinked(): boolean {
    return this.phase === 'blink' && this.blink.count > 0;
  }

  /** The face prints to save: the front one, then one per direction. Empty until `ready`. */
  templates(): number[][] {
    if (this.phase !== 'ready' || !this.centre) return [];
    return [this.centre, ...this.sectors.filter((s): s is Float32Array => Boolean(s))].map((v) => Array.from(v));
  }

  /** Forget everything gathered (cancel, retry, done). */
  reset(): void {
    this.epoch += 1;
    this.centreShots = [];
    this.centrePoses = [];
    this.centre = null;
    this.sectors = Array(SECTORS).fill(null);
    this.checks = [];
    this.pointing = -1;
    this.busy = false;
    this.blink.reset();
    this.hint = 'none';
    this.phase = 'search';
  }

  private take(f: FaceFrame, now: number, print: PrintFn, got: (vec: Float32Array) => void): void {
    if (!f.landmarks || this.busy || now - this.lastPrint < PRINT_GAP_MS) return;
    this.busy = true;
    this.lastPrint = now;
    const epoch = this.epoch;
    void print(f.landmarks).then(
      (vec) => {
        if (epoch !== this.epoch) return;
        this.busy = false;
        if (vec) got(vec);
      },
      () => {
        if (epoch === this.epoch) this.busy = false;
      },
    );
  }

  frame(f: FaceFrame, now: number, print: PrintFn): void {
    const phase = this.phase;
    if (phase === 'ready' || phase === 'failed') return;
    const blinked = f.present && this.blink.update(f.eyeL, f.eyeR, now, f.pose);
    const eyesOpen = this.blink.isOpen(f.eyeL, f.eyeR);

    if (phase === 'search') {
      this.hint = 'none';
      if (f.present) {
        this.since = now;
        this.phase = 'centre';
      }
      return;
    }

    if (phase === 'centre') {
      const quality = faceQuality(f);
      const straight = f.pose ? Math.abs(f.pose.yaw) < 9 && Math.abs(f.pose.pitch - PITCH_REST) < 12 : false;
      this.hint = !f.present ? 'none' : quality || (straight ? '' : 'look');
      if (quality !== '' || !straight || !eyesOpen) {
        this.since = now;
        return;
      }
      if (now - this.since > CENTRE_HOLD_MS && this.centreShots.length < CENTRE_SHOTS) {
        const pose = f.pose!;
        this.take(f, now, print, (vec) => {
          this.centreShots.push(vec);
          this.centrePoses.push({ yaw: pose.yaw, pitch: pose.pitch });
          if (this.centreShots.length < CENTRE_SHOTS) return;
          this.centre = meanPrint(this.centreShots);
          this.base = {
            yaw: this.centrePoses.reduce((sum, p) => sum + p.yaw, 0) / CENTRE_SHOTS,
            pitch: this.centrePoses.reduce((sum, p) => sum + p.pitch, 0) / CENTRE_SHOTS,
          };
          this.since = now;
          this.phase = 'angles';
        });
      }
      return;
    }

    if (phase === 'angles' && this.centre) {
      const done = this.mapped;
      if (!f.present || !f.pose) {
        this.hint = 'come_back';
        this.pointing = -1;
      } else {
        const dx = f.pose.yaw - this.base.yaw;
        const dy = (f.pose.pitch - this.base.pitch) * PITCH_GAIN;
        const reach = Math.hypot(dx, dy);
        const sector = ((Math.round(Math.atan2(dy, dx) / ((Math.PI * 2) / SECTORS)) % SECTORS) + SECTORS) % SECTORS;
        const inRing = reach >= ANGLE_MIN && reach <= ANGLE_MAX;
        this.pointing = inRing ? sector : -1;
        this.hint = f.span < 0.08 ? 'closer' : reach > ANGLE_MAX ? 'less' : '';
        if (inRing && !this.sectors[sector] && f.span >= 0.08 && !this.blink.isClosed(f.eyeL, f.eyeR)) {
          const centre = this.centre;
          this.take(f, now, print, (vec) => {
            // A print that does not look like the front one is somebody else: not kept.
            if (alike(vec, centre) < SAME_PERSON || this.sectors[sector]) return;
            this.sectors[sector] = vec;
          });
        }
      }
      if (!this.busy && (done === SECTORS || (done >= SECTORS_ENOUGH && now - this.since > ANGLES_MS))) {
        this.pointing = -1;
        this.since = now;
        this.blink.count = 0;
        this.phase = 'blink';
      }
      return;
    }

    if (phase === 'blink' && this.centre) {
      const quality = faceQuality(f);
      this.hint = f.present ? quality : 'none';
      void blinked;
      if (this.blink.count > 0 && quality === '' && eyesOpen && this.checks.length < CHECK_PRINTS) {
        this.take(f, now, print, (vec) => {
          this.checks.push(vec);
          if (this.checks.length < CHECK_PRINTS) return;
          const kept = [this.centre!, ...this.sectors.filter((s): s is Float32Array => Boolean(s))];
          const scores = this.checks.map((c) => Math.max(...kept.map((k) => alike(c, k)))).sort((a, b) => a - b);
          this.checks = [];
          this.phase = scores[1] < SELF_CHECK ? 'failed' : 'ready';
        });
      }
    }
  }
}
