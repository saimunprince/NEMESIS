// Ported from Oculus.cs.
// the cockpit's eye: a blue iris inside rings of light. It is small while you work and turns to you when you speak. Only while long
// reasoning is really running does it turn red, gain its three marks and spin them into the three-bladed wheel.
import { Fx, type Engine } from '../engine/engine';
import { Cue, Mo, Spring, Tone } from '../engine/motion';
import { type Mat4, type V4, al, lerp4, mul, rotX, rotY, rotZ, scale, scale1, translation, transform, IDENTITY, TAU } from '../engine/math';
import * as Forge from '../engine/forge';
import { Pal } from '../theme/theme';
import { JarvisOrb, type OrbLook } from './orb';
import type { CoreState } from '../orb/orbScene';

export enum State { Ambient, Listening, Thinking, Speaking }

const Parts: [number, number][] = [[-20, 88], [100, 172], [184, 328]]; const DeepTurn = [38, -318, 41];

export class Oculus {
  X = new Spring(0, 7.5, .92); Y = new Spring(0, 7.5, .92); R = new Spring(26, 8.5, .9);
  private _pupil = new Spring(.36, 13, .7); private _voice = new Spring(0, 10, .9); private _ign = new Spring(0, 9, 1); private _work = new Spring(0, 5, 1); private _look = new Spring(0, 5, .9); private _lookY = new Spring(0, 5, .9);
  State = State.Ambient; Deep = false; Built = false; Still = false; /** nothing is happening, so the changed eye holds still too */ Parked = false;
  private _boot = -1; private _deep = -1; private _relax = -1; private _turn = 0; private _run = 0; Level = 0; /** the level is the cockpit's voice rather than the owner's */ Mine = false;
  /** Set by whoever plays the sound; motion takes its time from what has been heard. */
  BootClock: (() => number) | null = null; DeepClock: (() => number) | null = null; Reached: ((s: string) => void) | null = null; private _sent = new Set<string>();
  Hud = false; Flash = 0; Red = 0;
  readonly Orb: JarvisOrb; /** tasks really running: each is a small body circling the orb */ Jobs = 0; Memories = 0; /** a question waits for the owner */ Asking = false; /** the core's own word for what it is doing, finer than State */ Core: CoreState | null = null;
  /** Jarvis's orb stands where the eye would. The same springs, clocks and states move both. */
  Holo = true;
  constructor(private e: Engine) { this.Orb = new JarvisOrb(e); }
  private Fire(s: string) { if (!this._sent.has(s)) { this._sent.add(s); this.Reached?.(s); } }

  Boot(clock: (() => number) | null) { this.BootClock = clock; this._boot = 0; this.Built = false; this.Deep = false; this._deep = this._relax = -1; this._sent.clear(); this._ign.Jump(0); if (this.Still) { this._boot = -1; this.Built = true; this._ign.Jump(1); this.Fire('ignite'); this.Fire('travel'); this.Fire('ready'); } }
  Skip() { if (this._boot >= 0) { this._boot = -1; this.Built = true; this._ign.Jump(1); this.Fire('ignite'); this.Fire('travel'); this.Fire('ready'); } }
  Set(s: State) { this.State = s; this.Core = null; this._pupil.To = s === State.Listening ? .44 : s === State.Thinking ? .28 : s === State.Speaking ? .34 : .36; this._voice.To = s === State.Listening || s === State.Speaking ? 1 : 0; this._work.To = s === State.Thinking ? 1 : 0; this.Mine = s === State.Speaking; }
  Deepen(clock: (() => number) | null) { if (this.Deep) return; this.Skip(); this.Deep = true; this.DeepClock = clock; this._deep = this.Still ? Cue.DeepEnd : 0; this._relax = -1; this._sent.delete('deep'); this._sent.delete('set'); }
  Relax() { if (!this.Deep) return; this.Deep = false; this._deep = -1; this._relax = this.Still ? Cue.RelaxEnd : 0; }
  /** Only the eye looks round; under Jarvis's orb nobody would see it, and it would wake the whole picture for nothing. */
  Look(x: number, y: number) { if (this.Holo) x = y = 0; this._look.To = Math.min(1, Math.max(-1, x)); this._lookY.To = Math.min(1, Math.max(-1, y)); }
  get Booting() { return this._boot >= 0; }
  get Changing() { return this.Deep && this._deep < Cue.DeepEnd; }

  /** True while anything here is still moving. */
  Step(dt: number): boolean {
    this.X.Step(dt); this.Y.Step(dt); this.R.Step(dt); this._pupil.Step(dt); this._voice.Step(dt); this._ign.Step(dt); this._work.Step(dt); this._look.Step(dt); this._lookY.Step(dt);
    if (this._boot >= 0) { this._boot = this.BootClock ? this.BootClock() : this._boot + dt; if (this._boot >= Cue.Ignite) { this._ign.To = 1; this.Fire('ignite'); } if (this._boot >= Cue.Travel) this.Fire('travel'); if (this._boot >= Cue.Dock) { this._boot = -1; this.Built = true; this.Fire('ready'); } }
    if (this._deep >= 0) { this._deep = this.DeepClock ? this.DeepClock() : this._deep + dt; if (this._deep >= Cue.Peak) this.Fire('deep'); if (this._deep >= Cue.DeepEnd) { this._deep = Cue.DeepEnd; this.DeepClock = null; this.Fire('set'); } }
    if (this._relax >= 0 && (this._relax += dt) > Cue.RelaxEnd) this._relax = -1;
    const live = this.State !== State.Ambient || this.Deep && !this.Parked || this.Hud; if (!this.Still && live) { this._turn += dt * (this.Deep ? .16 : .05 + .25 * this._work.V); this._run += dt * (.35 + .25 * this._work.V); }
    // Jarvis's orb never stands still while it can be seen, at rest too (the app then draws every other picture).
    if (this.Holo && !this.Still && this.R.V > 2) return true;
    return this._boot >= 0 || this.Changing || this._relax >= 0 || live && !this.Still || live || !(this.X.Still && this.Y.Still && this.R.Still && this._pupil.Still && this._voice.Still && this._ign.Still && this._work.Still && this._look.Still && this._lookY.Still);
  }

  /** Moving only by its slow living turn: nothing travels, changes, works or speaks (the cockpit's resting eye). */
  get Idling() {
    return this.State === State.Ambient && !this.Deep && this._boot < 0 && this._deep < 0 && this._relax < 0 && this._work.V < .01 && this._voice.V < .01 &&
      this.X.Still && this.Y.Still && this.R.Still && this._pupil.Still && this._voice.Still && this._ign.Still && this._work.Still && this._look.Still && this._lookY.Still;
  }

  get Gaze(): [number, number] { return [this._look.V * .36, this._lookY.V * .30]; }
  get Turn() { return this._turn; }

  private look!: OrbLook;
  /** Jarvis's orb is drawn into its own picture before the cockpit's begins. */
  Prepare() {
    if (!this.Holo) return; const t = this._boot, booting = t >= 0, d = this._deep, back = this._relax < 0 ? 0 : 1 - Mo.Ease(this._relax / Cue.RelaxLock);
    this.look = { X: this.X.V, Y: this.Y.V, R: this.R.V, To: this.R.To, booting, build: booting ? Mo.Sat((t - Cue.Cage[0] + .4) / (Cue.Ignite - Cue.Cage[0] + .4)) : 1, level: this.Level * this._voice.V, jobs: this.Jobs, memories: this.Memories, hud: this.Hud, still: this.Still,
      deep: d >= 0 ? Mo.Sat((d - Cue.Unlock) / .62) : Mo.Sat(back * 1.6), state: this.Deep || this.State === State.Thinking ? 'thinking' : this.State === State.Listening ? 'listening' : this.State === State.Speaking ? 'speaking' : 'idle' };
    if (!this.Deep && !booting) this.look.state = this.Asking && this.State === State.Ambient ? 'approval' : this.Core ?? this.look.state;
    this.Orb.Render(this.look);
  }

  Draw() {
    const e = this.e; const r = this.R.V, t = this._boot; if (t >= 0 && t < .02) return; const boot = t >= 0, small = r < 40; const s = r / 100;
    // Where each part of the change has got to. Going back is the same path, faster.
    const back = this._relax < 0 ? 0 : 1 - Mo.Ease(this._relax / Cue.RelaxLock), d = this._deep, flood = d >= 0 ? Mo.Sat((d - Cue.Unlock) / .62) : Mo.Sat(back * 1.6), open = d >= 0 ? Mo.Out((d - Cue.Unlock) / .5) : back; this.Red = flood;
    const Mark = (i: number) => d >= 0 ? Mo.Out((d - Cue.DeepCage[i] + .20) / .30) : Mo.Sat(back * 2.2 - i * .25);
    const run = Mo.Sat((d - Cue.Spin) / (Cue.Peak - Cue.Spin)), melt = d >= 0 ? Mo.Ease((d - Cue.Spin - .38) / (Cue.Peak - Cue.Spin - .38)) : Mo.Sat(back * 2 - 1), turn = d >= 0 ? 7 / 3 * Math.pow(run, 2.2) : 1 - back,
      blur = d >= 0 && run < 1 ? 7 / 3 * 2.2 * Math.pow(run, 1.2) / (Cue.Peak - Cue.Spin) * .011 * TAU : 0;
    let flash = d >= Cue.Peak ? Math.exp(-(d - Cue.Peak) / .22) : d > Cue.Spin ? .30 * run * run : 0; if (d >= 0) for (const k of Cue.DeepCage) if (d > k) flash = Math.max(flash, .28 * Math.exp(-(d - k) / .10));
    if (boot && t >= Cue.Ignite) flash = Math.max(flash, Math.exp(-(t - Cue.Ignite) / .16)); this.Flash = flash;
    let knock = 0; if (boot) [...Cue.Cage, ...Cue.Gimbal, Cue.Lens].forEach((k, i) => { knock += Mo.Knock(t, k) * (i % 2 === 0 ? 1 : -1); });
    if (d >= 0) { for (const k of [...Cue.DeepCage, Cue.Unlock]) knock += Mo.Knock(d, k) * .7; knock += Mo.Knock(d, Cue.Peak) * 1.8; } if (this._relax >= 0) knock += Mo.Knock(this._relax, Cue.RelaxLock);
    e.Sweep = 9; e.Crimson = flood; if (this.Still) knock = 0;

    const sway = this.Still ? 0 : Math.sin(this._turn * 2.2) * .07 * (this.State !== State.Ambient || this.Deep ? 1 : 0); const tone = lerp4(Tone.Cyan, Tone.Crimson, flood); const pale = lerp4(Tone.Ink, [1, .62, .56, 1], flood);
    const gx = this._look.V * .36 + sway * .5, gy = this._lookY.V * .30; const X = this.X.V, Y = this.Y.V;
    if (this.Holo) { this.Orb.Draw(this.look); return; }
    const pose = mul(scale1(s), rotY(-gx * .85 + knock * .05), rotX(gy * .85 + knock * .035), translation(X + knock * 1.2 * s * 2, Y, knock * 14 * s));
    e.Layer(); const lit = this._ign.V, presence = boot ? Mo.Sat(t / .35) : 1;
    // Something for light to sit against when the desktop behind is white.
    e.Quad(Fx.Disc, X - r * 2.1, Y - r * 2.1, r * 4.2, r * 4.2, al(lerp4(this.Hud ? Pal.EyeBack : Tone.Black, [.22, .008, .020, 1], flood), (small ? .85 : .96) * presence), [r * 2.05, 1, 0, 0], [r * 4.2, 0, 0, 0]);
    e.Quad(Fx.Glow, X - r * 2.6, Y - r * 2.6, r * 5.2, r * 5.2, al(tone, .16 * lit * presence + .22 * flood));
    if (flash > .004) e.Quad(Fx.Glow, X - r * 4.2, Y - r * 4.2, r * 8.4, r * 8.4, al(tone, flash * .55));

    const Ring = (rad: number, w: number, start: number, sweepT: number, c: V4, glow: number, z: number, m: Mat4, tail = 0, ticks = 0) => {
      if (c[3] < .003) return; const q = (rad + w + 12) * 2;
      e.Put(Fx.Arc, e.Shape('unit', Forge.centredQuad), mul(scale(q, q, 1), translation(0, 0, z), m, pose), c, [rad, w, start, sweepT], [q, glow, tail, 0], [ticks, 0, 0, 0]);
    };
    const I = IDENTITY; const thin = small ? 3.2 : Math.max(1.1, 1.25 / s), drift = this._turn * .10;
    const Solid = (key: string, make: () => number[], m: Mat4, a = 1, glow = 0) => { if (a > .01) e.Put(Fx.Metal, e.Shape(key, make), mul(m, pose), al(lerp4(Pal.EyeMetal, [.100, .018, .026, 1], flood), a), [1, .62, glow, 0]); };
    // Two tilted orbits. The far half of each is drawn now and the near half after the ball, so they really go around it.
    const swing = d >= 0 ? Mo.Ease((d - .3) / 1.2) : back;
    const Orbits = (near: boolean) => {
      if (swing < .01 || small) return;
      for (let i = 0; i < 2; i++) {
        const sg = i === 0 ? 1 : -1; const m = mul(rotX(.98 * swing + sway), rotZ(sg * (.60 + this._turn * .30) + turn * 1.4 * sg)); const o = near ? .25 : -.25;
        Ring(118, thin * 1.4, o, .5, al(tone, (near ? .85 : .30) * swing), near ? .25 : 0, 0, m);
        const at = (this._turn * .35 + run * 2.5 + i * .4) % 1;
        if ((at > .25 && at < .75) === near) {
          const v = transform({ x: Math.sin(at * TAU) * 118, y: -Math.cos(at * TAU) * 118, z: 0 }, mul(m, pose)); const q = s * (near ? 7 : 4);
          e.Quad(Fx.Disc, v.x - q, v.y - q, q * 2, q * 2, al(pale, swing), [q * .8, .6, 0, 0], [q * 2, 0, 0, 0], undefined, null, v.z); e.Quad(Fx.Glow, v.x - q * 5, v.y - q * 5, q * 10, q * 10, al(tone, .7 * swing), undefined, undefined, undefined, null, v.z);
        }
      }
    };
    Orbits(false);

    // A fine dial, then a broad band in three unequal pieces. Each piece arrives from its own depth and is heard when it seats.
    const ga = boot ? Mo.Seat(t, Cue.Gimbal[0], .36) : 1, gb = boot ? Mo.Seat(t, Cue.Gimbal[1], .36) : 1;
    if (!small && ga > 0) {
      const m = mul(rotZ((1 - ga) * 2), translation(0, 0, (1 - ga) * 500 - 6 * ga)); Solid('seat', () => Forge.arc(68, 76, -9, 14, 0, 360, 2.4), m, ga);
      Ring(72, 3.4, 0, 1, al(pale, .75 * ga), 0, -9.6, m, 0, 72); Ring(68.4, thin, 0, 1, al(pale, .9 * ga), .30 + .35 * flash, -8, m);
    }
    for (let i = 0; i < 3; i++) {
      const [a0, a1] = Parts[i]; const q = boot ? Mo.Seat(t, Cue.Cage[i], .40) : 1; if (q <= 0) continue; const away = 1 - q, st = (a0 + 5) / 360, sw = (a1 - a0 - 10) / 360;
      let hot = boot && t > Cue.Cage[i] ? Math.exp(-(t - Cue.Cage[i]) / .16) : 0; if (d > Cue.DeepCage[i]) hot = Math.max(hot, Math.exp(-(d - Cue.DeepCage[i]) / .16));
      const m = mul(rotY(away * (i % 2 === 0 ? 1.9 : -1.9)), translation(0, 0, away * (i === 1 ? 900 : -760)), rotZ((open * DeepTurn[i] + away * 60) * Math.PI / 180 + drift * TAU * (i === 1 ? -1 : 1) * .5)); const rad = 86 + open * (3 + i * 3);
      if (small) Ring(rad, 11, st, sw, al(tone, q * .85), .1 + .9 * hot, -2, m);
      else {
        Solid('seg' + i, () => Forge.arc(81, 94, -5, 8, a0 + 5, a1 - 5, 2.2), mul(scale(rad / 86, rad / 86, 1), translation(0, 0, 10 + i * 8 + open * (i - 1) * 16), m), q, .25 * hot);
        const zz = 4.4 + i * 8 + open * (i - 1) * 16; Ring(rad + 2, 3.4, st + .012, sw - .024, al(tone, q * (.85 + .15 * hot)), .45 + .9 * hot, zz, m); Ring(rad - 4, thin, st + .012, sw - .024, al(pale, q * .7), 0, zz, m);
      }
    }
    // The ball itself faces you; only what is inside it turns.
    const lens = boot ? Mo.Seat(t, Cue.Lens, .34) : 1;
    if (lens > 0) {
      e.Layer(); const pupil = this._pupil.V + this.Level * .05 * this._voice.V - (d >= 0 ? .10 * Mo.Ease(d / .5) : 0); const er = r * .70 * (1 + (1 - lens) * 2.2);
      e.Quad(Fx.Iris, X - er + knock * 1.6 * s, Y - er, er * 2, er * 2, [(turn * TAU + this._turn * .8) % TAU, gx, gy, lens], [lit, pupil, flood, this.Level * this._voice.V], [this._turn, flash, lens, blur], [Mark(0), Mark(1), Mark(2), melt]);
    }
    if (small) { if (this._work.V > .01) Ring(86, 6, this._run % 1, -.2, al(Tone.Ice, this._work.V), .9, -4, I, 1); return; }
    // Outside: one full hairline, a scale on part of it, and two lights that travel only while something is happening.
    if (gb > 0) {
      const m = mul(rotX((1 - gb) * 2), translation(0, 0, (1 - gb) * 500)); const o = open * 12;
      Ring(101 + o, thin * .8, 0, 1, al(tone, .50 * gb), 0, 2, m); Ring(105.5 + o, 4.5, .06 + drift, .30, al(pale, .65 * gb), 0, 2, m, 0, 120); Ring(105.5 + o, 3, .62 + drift, .045, al(pale, .95 * gb), .35, 2, m); Ring(105.5 + o, 3, .68 + drift, .015, al(pale, .95 * gb), .35, 2, m);
    }
    if (this._work.V > .01) { Ring(101 + open * 12, 2.6, this._run % 1, -.24, al(pale, this._work.V), .9, -7, I, 1); Ring(101 + open * 12, 2.6, (this._run + .5) % 1, -.14, al(pale, this._work.V * .8), .9, -7, I, 1); }
    if (d > Cue.Peak && d < Cue.Peak + .7 && !this.Still) { const u = (d - Cue.Peak) / .7; Ring(112 + 130 * Mo.Out(u), 3 * (1 - u) + .6, 0, 1, al(tone, (1 - u) * (1 - u)), .5, -10, I); }
    // Light leaves the eye in a streak when a mark lands and when the wheel locks.
    if (flood > .2 && d >= 0) { const st = Math.max(flash, .13 * flood); e.Quad(Fx.Flare, X - r * 3.6, Y - r * .62, r * 7.2, r * .9, al(Tone.Crimson, Mo.Sat(st * 1.1)), [.16 + .22 * flash, -.9, 0, 0], undefined, undefined, null, -30 * s); }
    Orbits(true);
    if (this._voice.V > .01) { const sz = r * 4.4; e.Quad(Fx.Voice, X - sz / 2, Y - sz / 2, sz, sz, Tone.Ice, [r * (1.15 + open * .14), r * .62, this.Mine ? 0 : 1, this._voice.V], [sz, 0, 0, 0], undefined, null, 8 * s); }
  }
}
