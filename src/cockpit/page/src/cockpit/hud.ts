// Ported from Hud.cs: the cockpit frame, the crown with name, time and date, the chips beside it, the dial round the
// eye, the dock, and the home panels (System, Cores, Storage, Voice, Accounts).
import { Inside } from '../inside';
import { Fx, type Engine } from '../engine/engine';
import { type Words, Role, Pad } from '../engine/words';
import { Mo, Spring, Tone } from '../engine/motion';
import { type V4, type V2, al, lerp4, mul, rotX, rotY, rotZ, scale, scale1, translation, IDENTITY, TAU } from '../engine/math';
import * as Forge from '../engine/forge';
import { Panel, type Touch } from '../panels/panel';
import { Readings, full, free } from './readings';
import { S } from '../strings';
import { NX } from '../features/strings';
import { LX } from '../live/strings';
import { BX } from '../bridge/strings';
import { IX } from '../interact/strings';
import { Pal } from '../theme/theme';

const V = (x: number, y: number): [number, number] => [x, y];
/** Both sides of the screen are the same part, mirrored. */
const Mirror = (p: [number, number][], w: number): [number, number][] => [...p].reverse().map(q => [w - q[0], q[1]]);
const Cut: [number, number][] = [[0, 26], [.05, -14], [.16, -18], [.20, -2], [.34, 2], [.38, -26], [.62, -32], [.70, -8], [1, 4]];

/**
 * The cockpit around the screen: edge structure, clock, and the dial the eye sits in. It is only drawn, never touched, so every
 * click on it goes to the application underneath. It exists while the owner has it open and is gone otherwise.
 */
export class Cockpit extends Panel {
  get Id() { return 'cockpit'; }
  B = 1080; Cx = 0; Online = false; Mic = false; VoiceState = S.voiceOff; R = new Readings(); Into = new Spring(0, 7, 1);
  Dim = true; Lean: V2 = { x: 0, y: 0 };
  /** On a narrow stage the chips stand under the crown instead of beside it. */
  Narrow = false;
  /** 0..1: how much light runs along the frame; it fades out when the cockpit is left alone. */
  Alive = new Spring(0, 3, 1); private _run = 0;
  Flowing(dt: number) { this._run = (this._run + dt * (90 + 260 * this.R.Cpu)) % 1e6; }
  Build() {} protected Paint() {}

  /** 2077: the edge of the screen is a line of light that bends round the corners and fades along the sides; no metal. */
  private Halo(q: number, c: V4, pale: V4) {
    const E = this.E, W0 = E.W, B = this.B, cx = W0 / 2, m = 30, r = 52, near = { x: -this.Lean.x * 7, y: -this.Lean.y * 5 }, o = (1 - Mo.Out(q)) * 60;
    for (let s = 0; s < 2; s++) {
      const R = s === 1, X = (x: number) => R ? W0 - x : x; E.World = translation((R ? o : -o) + near.x, near.y, 0);
      const L = (x0: number, y0: number, x1: number, y1: number, th: number, k: V4, glow = 0, fade = 0) => this.Line(X(x0), y0, X(x1), y1, th, al(k, q), glow, Mo.Sat(q * 1.2), 0, fade, -36);
      const Bend = (y: number, up: boolean) => { const st = up ? R ? 0 : .75 : R ? .25 : .5; this.Arc(X(m + r), y, r, 1.6, st, .25, al(c, .85 * q), .22, 0, 0, -36); this.Arc(X(m + r), y, r, 2.6, st + .085, .08, al(pale, q), .8, 0, 0, -37); this.Arc(X(m + r + 9), y + (up ? 9 : -9), r, 1, st + .04, .17, al(c, .35 * q), 0, 0, 0, -36); };
      Bend(m + r, true); Bend(B - m - r, false);
      L(m + r, m, Math.min(cx - 220, 560), m, 1.4, al(c, .8), .16, 1); L(m, m + r, m, B * .40, 1.4, al(c, .8), .16, 1); L(m + r, B - m, Math.min(cx - 60, 640), B - m, 1.4, al(c, .8), .16, 1); L(m, B - m - r, m, B * .62, 1.4, al(c, .8), .16, 1);
      L(cx, B - m, cx - 250, B - m, 2.2, pale, .7, 1);
      if (this.Alive.V > .01) {   // a bead of light runs from the crown round the side to the foot, quicker when the processor works harder
        const pts: [number, number][] = [V(cx - 230, m), V(m + r, m)]; for (let i = 1; i <= 6; i++) { const a = i / 6 * Math.PI / 2; pts.push(V(m + r - Math.sin(a) * r, m + r - Math.cos(a) * r)); } pts.push(V(m, B - m - r)); for (let i = 1; i <= 6; i++) { const a = i / 6 * Math.PI / 2; pts.push(V(m + r - Math.cos(a) * r, B - m - r + Math.sin(a) * r)); } pts.push(V(cx, B - m));
        let all = 0; const seg = pts.slice(1).map((b, i) => { const l = Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]); all += l; return l; });
        const Bit = (from: number, to: number, a: number, th: number) => { let at = 0; for (let i = 0; i < seg.length; i++) { const f = Math.max(from, at), t = Math.min(to, at + seg[i]); if (t > f) { const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], u = (f - at) / seg[i], v = (t - at) / seg[i]; L(x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, x0 + (x1 - x0) * v, y0 + (y1 - y0) * v, th, al(pale, a * this.Alive.V), a * .8); } at += seg[i]; } };
        const head = (this._run + s * all * .37) % (all + 260); Bit(head - 260, head - 130, .16, 1.2); Bit(head - 130, head - 46, .42, 1.6); Bit(head - 46, head, 1, 2.4);
      }
    }
    E.World = IDENTITY;
  }
  private Plate(key: string, p: [number, number][], z = 0) {
    if (this.Into.V > .02) this.E.Put(Fx.Metal, this.E.Shape('hud.' + key, () => Forge.plate(p, 16, 2.6)), translation(0, 0, z), al(lerp4(Pal.Plate, [.110, .020, .030, 1], this.E.Crimson), this.Into.V), [1, .62, 0, 0]);
  }

  Render() {
    const E = this.E; if (this.Into.V < .004) return; const W0 = E.W, q = this.Into.V, B = this.B; this.W = W0; this.H = B; E.World = IDENTITY; E.Alpha = 1; E.Layer();
    const c = this.Edge(this.Accent), pale = this.Edge(this.Ink); this.Age = 9; const cx = W0 / 2;
    if (this.Dim) E.Quad(Fx.Visor, 0, 0, W0, E.H, al(lerp4(Pal.Visor, [.030, .001, .005, 1], E.Crimson), q), [.58, .955, 0, 0]);
    else {
      const Shade = (x: number, y: number, w: number, h: number, side: number) => E.Quad(Fx.Shade, x, y, w, h, al(lerp4(Pal.Shade, [.070, .004, .012, 1], E.Crimson), .90 * q), [side, 0, 0, 0]);
      Shade(0, 0, W0, 70, 0); Shade(0, B - 130, W0, 130, 1); Shade(0, 0, 70, B, 2); Shade(W0 - 70, 0, 70, B, 3);
    }
    if (this.Neo) { this.Halo(q, c, pale); this.Crown(q, c, pale); this.Corners(q); E.World = IDENTITY; E.Alpha = 1; return; }
    // The frame is the nearest thing to you, so it moves most when you look around. It comes in from outside the screen.
    const o = (1 - Mo.Out(q)) * 90; const near = { x: -this.Lean.x * 9, y: -this.Lean.y * 6 };
    // Level along the top and the bottom, with one clean cut at each corner.
    const inn = [V(cx - 196, 30), V(cx - 226, 21), V(82, 21), V(20, 83), V(16, 300), V(16, B - 300), V(20, B - 134), V(122, B - 32), V(cx, B - 32)];
    const ext = [V(cx - 180, -16), V(cx - 226, -16), V(12, -16), V(-18, 14), V(-18, 300), V(-18, B - 300), V(-18, B - 14), V(12, B + 16), V(cx, B + 16)];
    for (let s = 0; s < 2; s++) {
      const m = s === 1; const P = (p: [number, number][]) => m ? Mirror(p, W0) : p; const mx = (m ? o : -o) + near.x, my = near.y + o * .3; E.World = translation(mx, my, 0);
      E.Put(Fx.Metal, E.Shape(`rim.${m ? 'r' : 'l'}.${W0}.${B}`, () => Forge.rim(P(inn), P(ext), Cut)), IDENTITY, al(lerp4(Pal.Rim, [.044, .010, .014, 1], E.Crimson), q), [1, .85, 0, 0], [1, 0, 0, 0]);
      const L = (x0: number, y0: number, x1: number, y1: number, th: number, cc: V4, glow = 0, dash = 0) => { if (m) { x0 = W0 - x0; x1 = W0 - x1; } this.Line(x0, y0, x1, y1, th, al(cc, q), glow, Mo.Sat(q * 1.2), dash, 0, -36); };
      // A lamp is a white core, its colour around it, and the light it throws on the metal.
      const Lamp = (x0: number, y0: number, x1: number, y1: number, th: number, spill: number) => {
        if (m) { x0 = W0 - x0; x1 = W0 - x1; } const lx = (x0 + x1) / 2, ly = (y0 + y1) / 2, len = Math.hypot(x1 - x0, y1 - y0), r = len * .5 + spill;
        E.Quad(Fx.Glow, lx - r, ly - r, r * 2, r * 2, al(this.Accent, .42 * q), undefined, undefined, undefined, null, -35);
        this.Line(x0, y0, x1, y1, th + 2.4, al(this.Accent, .95 * q), .7, 1, 0, 0, -36); this.Line(x0, y0, x1, y1, th * .45, al(lerp4(this.Ink, Tone.Ice, .35), q), .35, 1, 0, 0, -37);
      };
      Lamp(28, B - 86, 86, B - 28, 5, 60); L(16, B - 62, 60, B - 18, 2, al(c, .8), .3); Lamp(cx, B - 22, cx - 118, B - 22, 4, 50); Lamp(210, B - 22, 390, B - 22, 3, 30); L(404, B - 22, 440, B - 22, 2.4, pale, .4); L(454, B - 22, 470, B - 22, 2.4, pale, .3);
      Lamp(110, 16, 270, 16, 2.6, 26); L(284, 16, 322, 16, 2.4, pale, .4); L(7, 110, 7, 170, 2.4, pale, .5); L(6, 460, 6, 580, 2.6, pale, .6);
      // one hairline follows the inside of the frame, with brighter lengths where it turns
      const In_ = (p: [number, number]) => { const dx = cx - p[0], dy = B * .5 - p[1], l = Math.hypot(dx, dy) || 1; return [p[0] + dx / l * 9, p[1] + dy / l * 9]; };
      for (let i = 0; i + 1 < inn.length; i++) { const a = In_(inn[i]), b = In_(inn[i + 1]); const turn = i === 2 || i === 6; L(a[0], a[1], b[0], b[1], turn ? 2 : 1.1, al(turn ? pale : c, turn ? .95 : .55), turn ? .35 : 0); }
      // light running down the hairline from the crown to the foot, quicker when the processor works harder
      if (this.Alive.V > .01) {
        const pts = inn.map(In_); const seg = pts.slice(1).map((b, i) => Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1])), all = seg.reduce((t, x) => t + x, 0);
        const Bit = (from: number, to: number, a: number, th: number) => { let at = 0; for (let i = 0; i < seg.length; i++) { const f = Math.max(from, at), t = Math.min(to, at + seg[i]); if (t > f) { const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], u = (f - at) / seg[i], v = (t - at) / seg[i]; L(x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, x0 + (x1 - x0) * v, y0 + (y1 - y0) * v, th, al(pale, a * this.Alive.V), a * .8); } at += seg[i]; } };
        for (let n = 0; n < 2; n++) { const head = (this._run + n * all / 2 + s * all * .23) % (all + 160); Bit(head - 160, head - 90, .22, 1.4); Bit(head - 90, head - 34, .5, 1.8); Bit(head - 34, head, .95, 2.4); }
      }
      E.World = translation(this.Lean.x * -4, this.Lean.y * -3, 0);
      // fine work in the open space: scales beside the columns and a level line through the dial
      L(33, 250, 33, 350, 5, al(c, .55), 0, 6); L(33, B - 470, 33, B - 370, 5, al(c, .55), 0, 6); const my2 = B * .455; if (!this.Bare) { L(446, my2, 560, my2, 1, al(c, .35)); L(446, my2 - 5, 446, my2 + 5, 1.6, al(c, .7));
      L(470, 172, 640, 172, 1, al(c, .22)); L(640, 172, 676, 208, 1, al(c, .22)); L(470, B - 236, 640, B - 236, 1, al(c, .22)); L(640, B - 236, 676, B - 272, 1, al(c, .22)); L(470, 169, 500, 169, 2.4, al(c, .55)); L(470, B - 233, 500, B - 233, 2.4, al(c, .55)); }
    }
    this.Crown(q, c, pale); this.Corners(q);
    E.World = IDENTITY; E.Alpha = 1;
  }

  private Crown(q: number, c: V4, pale: V4) {
    const E = this.E, T = this.T; const cx = E.W / 2, y = -(1 - Mo.Out(q)) * 90; E.World = translation(-this.Lean.x * 6, y - this.Lean.y * 4, 0); E.Layer(); E.Alpha = q;
    if (this.Neo) {
      const nm = T.Set(S.name, Role.Title, 12.5, 300, 1, true); E.Quad(Fx.Text, cx - 150 - Pad, 8 - Pad, nm.TexW, nm.TexH, al(this.Ink, .85), [1, .3, 0, 0], [nm.TexW, nm.TexH, 0, 0], undefined, nm.tex, -3); this.Line(cx - 42, 16, cx - 200, 16, 1.4, al(c, .9), .25, 1, 0, 1, -4); this.Line(cx + 42, 16, cx + 200, 16, 1.4, al(c, .9), .25, 1, 0, 1, -4);
      const n = new Date(); E.Quad(Fx.Glow, cx - 210, 0, 420, 130, al(this.Accent, .16), undefined, undefined, undefined, null, 2); this.Roll('clock', S.clock(n), Role.Numeral, 50, cx - 190, 24, 380, Tone.Ice, 0, 1, 0, { center: true, hot: 0 }); this.Text(S.date(n), Role.Label, 15, cx - 150, 90, 300, this.Ink, 0, 1, 0, { center: true, hot: 0 }); E.Alpha = 1; E.World = IDENTITY; return;
    }
    this.Plate(`crown.${cx}`, [V(cx - 214, 0), V(cx + 214, 0), V(cx + 180, 27), V(cx - 180, 27)]); E.Quad(Fx.Glass, cx - 150, 30, 300, 92, Tone.Ice, [1, 2, this.Dense, 22], [300, 92, .8, 0]);
    const name = T.Set(S.name, Role.Title, 16, 300, 1, true); E.Quad(Fx.Text, cx - 150 - Pad, 3 - Pad, name.TexW, name.TexH, Tone.Ice, [1, .3, 0, 0], [name.TexW, name.TexH, 0, 0], undefined, name.tex, -3);
    this.Line(cx - 168, 13.5, cx - 60, 13.5, 2.4, pale, .6, 1, 0, 0, -4); this.Line(cx + 60, 13.5, cx + 168, 13.5, 2.4, pale, .6, 1, 0, 0, -4); this.Line(cx - 166, 34, cx - 166, 108, 1.6, c, .2); this.Line(cx + 166, 34, cx + 166, 108, 1.6, c, .2);
    this.Line(cx - 166, 108, cx - 152, 122, 1.6, c, .2); this.Line(cx + 166, 108, cx + 152, 122, 1.6, c, .2);
    const n = new Date();
    this.Roll('clock', S.clock(n), Role.Numeral, 42, cx - 150, 34, 300, Tone.Ice, 0, 1, 0, { center: true, hot: 0 });
    this.Text(S.date(n), Role.Label, 16, cx - 150, 88, 300, this.Ink, 0, 1, 0, { center: true, hot: 0 }); E.Alpha = 1; E.World = IDENTITY;
  }

  /** Small true facts beside the clock: whether the core answers, whether the microphone is open, and the battery. */
  private Corners(q: number) {
    const E = this.E, T = this.T; E.Layer(); E.Alpha = q; const y = this.Narrow ? 134 : 38, cx = E.W / 2; E.World = translation(-this.Lean.x * 6, -this.Lean.y * 4, 0);
    const Tag = (x: number, icon: string, s: string, c: V4, right: boolean) => {
      const b = T.Set(s, Role.Label, 14.5, 260, 1); const w = b.W + 46, x0 = right ? x - w : x; E.Quad(Fx.Glass, x0, y, w, 30, Tone.Ice, [1, right ? 1 : 0, this.Dense, 9], [w, 30, 1, 0]);
      this.Text(icon, Role.Icon, 15, x0 + 12, y + 7, 30, c, 0, 1, -2, { hot: 0 }); this.Text(s, Role.Label, 14.5, x0 + 34, y + 5, 260, Tone.Ice, 0, 1, -2, { hot: 0 });
    };
    if (this.Narrow) { const L = (s: string) => T.Set(s, Role.Label, 14.5, 260, 1).W + 46; const a = this.Mic ? S.micOpen : this.VoiceState; Tag(cx - 8 - L(a), '\uE720', a, this.Mic ? Tone.Good : this.Ink, false);
      const R = this.R; if (R.Battery >= 0) Tag(cx + 8 + L(S.battery(R.Battery)), R.Charging ? '\uE83E' : '\uE83F', S.battery(R.Battery), R.Battery < 20 && !R.Charging ? Tone.Amber : this.Ink, true);
      else Tag(cx + 8 + L(this.Online ? S.coreConnected : S.coreNotRunning), this.Online ? '\uE701' : '\uEB55', this.Online ? S.coreConnected : S.coreNotRunning, this.Online ? this.Ink : Tone.Amber, true); E.Alpha = 1; return; }
    Tag(262, '\uE720', this.Mic ? S.micOpen : this.VoiceState, this.Mic ? Tone.Good : this.Ink, false);
    const R = this.R; if (R.Battery >= 0) Tag(E.W - 262, R.Charging ? '\uE83E' : '\uE83F', S.battery(R.Battery), R.Battery < 20 && !R.Charging ? Tone.Amber : this.Ink, true);
    else Tag(E.W - 262, this.Online ? '\uE701' : '\uEB55', this.Online ? S.coreConnected : S.coreNotRunning, this.Online ? this.Ink : Tone.Amber, true); E.Alpha = 1;
  }

  /** The dial round the eye. Its outer scale is the twelve hours and its inner one the sixty minutes, so it tells the real time. */
  /** Jarvis's orb stands in the middle with nothing round it: no dial, no lines leading to it. */
  Bare = false;
  static Size(r: number) { return Math.min(r / 120, 1.34); }
  Dial(x: number, y: number, r: number, gx: number, gy: number, turn: number) {
    const E = this.E; if (this.Into.V < .01) return; const q = Mo.Out(this.Into.V), s = Cockpit.Size(r); const c = this.Edge(this.Accent), pale = this.Edge(this.Ink); E.Layer(); E.Alpha = this.Into.V;
    const lean = mul(rotY(-gx * .55), rotX(gy * .55));
    const At = (z: number, spin = 0) => { E.World = mul(rotZ(spin), scale1(s * (1 + (1 - q) * .5)), translation(0, 0, z * s), lean, translation(x, y, 0)); };
    const n = new Date(); const min = (n.getMinutes() + n.getSeconds() / 60) / 60, hr = (n.getHours() % 12 + min) / 12;
    At(70); E.Quad(Fx.Disc, -262, -262, 524, 524, al(lerp4(Pal.Dial, [.150, .006, .016, 1], E.Crimson), (this.Dim ? .16 : .46) * Mo.Sat(this.Dense * 1.1)), [256, 1, 0, 0], [524, 0, 0, 0], undefined, null, 2);
    this.Arc(0, 0, 238, 1.2, 0, 1, al(c, .75), .1); this.Arc(0, 0, 231, 9, 0, 1, al(c, .55), 0, 0, 144); this.Arc(0, 0, 231, 11, 0, 1, al(pale, .95), 0, 0, 12);
    At(45); this.Arc(0, 0, 206, 1.1, 0, 1, al(c, .45)); this.Arc(0, 0, 206, 3.2, 0, min, al(pale, .85), .15); this.Arc(0, 0, 198, 5, 0, 1, al(c, .50), 0, 0, 60);
    At(45, hr * TAU); this.Line(0, -222, 0, -246, 4, this.Edge(Tone.Ice), .5); At(45, min * TAU); this.Line(0, -196, 0, -212, 3, this.Edge(Tone.Ice), .5);
    At(20, turn * .5); for (let i = 0; i < 3; i++) this.Arc(0, 0, 176, 2.4, i / 3 + .03, .17, al(c, .9), .35);
    At(10, -turn * .35); this.Arc(0, 0, 162, 1, 0, 1, al(c, .35)); this.Arc(0, 0, 162, 4, .05, .12, al(pale, .85), .25); this.Arc(0, 0, 162, 4, .55, .12, al(pale, .85), .25);
    At(70); for (const a of [0, .25, .5, .75]) { const sn = Math.sin(a * TAU), cs = -Math.cos(a * TAU); this.Line(sn * 246, cs * 246, sn * 286, cs * 286, 1.4, al(c, .85), .1); this.Dot(sn * 292, cs * 292, 2.6, pale, 0); }
    At(90); for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { this.Line(sx * 214, sy * 252, sx * 252, sy * 252, 2.2, al(pale, .9), .2); this.Line(sx * 252, sy * 252, sx * 252, sy * 214, 2.2, al(pale, .9), .2); }
    E.World = IDENTITY; E.Alpha = 1;
  }
}

/** The row of controls along the bottom. Every one does something real; a lit one is open or on. */
export class Dock extends Panel {
  get Id() { return 'dock'; }
  /** Read every frame, so the labels follow the language. */
  static get Items(): [string, string, string][] { const d = S.dock; return [['talk', '\uE720', d.talk], ['type', '\uE765', d.type], ['show.chat', '\uE8BD', IX.open.chat], ['show.today', '\uE787', d.today], ['show.live:notices', '\uEA8F', LX.inbox], ['show.live:nemesis', '\uECAA', Inside ? BX.windows : NX.brand], ...(Dock.Pages ? [['show.live:pages', '\uE71D', Inside ? BX.pages : BX.all] as [string, string, string]] : []), ['show.vitals', '\uE9D9', d.system], ['show.drives', '\uEDA2', d.storage], ['show.links', '\uE71B', d.accounts], Inside ? ['palette', '\uE721', BX.find] : ['deep', '\uE7B3', d.deepLook], ['review', '\uE713', d.controls], ['hud', '\uE711', d.close]]; }
  /** The core has pages of its own to open. */
  static Pages = false;
  private _spin = 0; private _over = -1;
  /** Icons only, smaller (small windows and portrait); the names come up as tooltips. */
  Compact = false;
  constructor(E: Engine, T: Words, private on: (id: string) => boolean, private count: () => number = () => 0) { super(E, T); }
  protected get AlwaysClose() { return false; }
  Build() { this.W = this.Compact ? 32 + Dock.Items.length * 62 : 40 + Dock.Items.length * 83; this.H = this.Compact ? 76 : 92; this.Framed = false; }
  protected FocusRing(t: Touch) { const cx = t.X + t.W / 2; this.Arc(cx, 37, 27.5, 2, 0, 1, al(this.Edge(this.Accent), .95), .6, 0, 0, -40); this.Arc(cx, 37, 27.5, 3.2, .92, .16, Tone.Ice, .7, 0, 0, -41); }
  protected get CloseAt(): [number, number] { return [-900, -900]; }
  protected Paint() {
    const E = this.E, W = this.W, H = this.H; const items = Dock.Items;
    const q = this.Show(-.3, .4); E.Quad(Fx.Glass, 0, 6, W, H - 14, Tone.Ice, [Mo.Out(q), 2, this.Neo ? this.Dense * .8 : this.Dense, this.Neo ? 46 : 24], [W, H - 14, .9, 1 - q], undefined, null, 4); const c = this.Edge(this.Accent); const cw = (W - 32) / items.length;
    if (!this.Neo) this.Line(-10, 24, -10, H - 22, 3, al(this.Edge(this.Ink), q), .5); if (!this.Neo) this.Line(W + 10, 24, W + 10, H - 22, 3, al(this.Edge(this.Ink), q), .5);
    let over = -1; for (let i = 0; i < items.length; i++) if (this.Hover && this.In(16 + i * cw, 0, cw, H) || !this.Hover && this.Focus === items[i][0]) over = i; if (over !== this._over) { this._over = over; this._spin = 0; } this._spin = Math.min(1, this._spin + .05 * this.Tick);
    for (let i = 0; i < items.length; i++) {
      let [id, icon, name] = items[i]; if (id === 'deep' && E.Original) name = S.dock.deepFocus; const x = 16 + i * cw, cx = x + cw / 2, d = -.2 + i * .05, s = this.Show(d, .35);
      this.Touches.push({ Id: id, X: x, Y: 4, W: cw, H: H - 8 }); const lit = this.on(id); const hot = i === over; const up = this.Warm(id, hot), hit = this.Warm(id + '!', false, this.Pressed === id ? 1 : 0), rise = 5 * up + 1.8 * this.Warm(id + '~', over >= 0 && Math.abs(i - over) === 1) - 4 * hit, cy = 37 - rise, r = 21 + rise * .35, z = -8; if (s <= 0) continue;   // the one under the pointer rises, its neighbours a little with it
      E.Quad(Fx.Disc, cx - r - 2, cy - r - 2, r * 2 + 4, r * 2 + 4, al(lerp4(Pal.DockDisc, [.180, .014, .030, 1], E.Crimson), (this.Neo ? lit ? .9 : .35 : .9) * s), [r, 0, 0, 0], [r * 2 + 4, 0, 0, 0], undefined, null, z);
      this.Arc(cx, cy, r, lit || hot ? 2.2 : 1.2, 0, Mo.Out(s), al(lit ? this.Ink : this.Accent, lit ? s : ((this.Neo ? .16 : .6) + (this.Neo ? .84 : .4) * up) * s), .08 + .25 * up + .6 * hit, 0, 0, z);
      if (lit) this.Line(cx - 13, this.Compact ? H - 9 : 85, cx + 13, this.Compact ? H - 9 : 85, 2.4, al(this.Ink, s), .4, 1, 0, 0, -5); if (up > 0) this.Arc(cx, cy, r + 4.5 + 5 * hit, 3, (hot ? Mo.Out(this._spin) : 1) * .25, .6, al(this.Ink, up), .3, 0, 0, z);
      this.Text(icon, Role.Icon, 20, cx - 30, 27 - rise, 60, lit ? Tone.Ice : lerp4(this.Ink, Tone.Ice, up), d, 1, z - 3, { center: true, hot: 0 }); if (!this.Compact) this.Text(name, Role.Label, 13.5, cx - 50, 63, 100, lit ? Tone.Ice : lerp4(Tone.Mist, Tone.Ice, up), d + .05, 1, -4, { center: true, hot: 0 });
      if (id === 'show.live:notices') { const n = this.count(); if (n > 0) { E.Quad(Fx.Disc, cx + 6, 10, 26, 26, al(this.Ink, s), [9.5, 0, 0, 0], [26, 0, 0, 0], undefined, null, z - 5); this.Text(LX.count(n), Role.Numeral, n > 99 ? 9 : 12, cx + 4, 14.5, 30, Tone.Black, d, 1, z - 7, { center: true, hot: 0 }); } }
      void c;
    }
  }
}

/** Live readings from this PC, one bar each. */
export class VitalsPanel extends Panel {
  get Id() { return 'vitals'; } get Name() { return S.panel.system; }
  private _v = [new Spring(0, 5, 1), new Spring(0, 5, 1), new Spring(0, 5, 1), new Spring(0, 5, 1)]; Turning = true;
  constructor(E: Engine, T: Words, private r: Readings) { super(E, T); }
  protected get Live() { return !this.Turning && this._v.some(x => !x.Still); }
  /** With room for the network's last minute under the numbers. */
  Tall = false; private _down: number[] = []; private _up: number[] = []; private _seenBeat = -1;
  Build() { this.W = this.Col || 360; this.H = this.Tall ? 306 : 262; }
  /** A number that rolls when it changes, unless the cockpit rests. */
  private Say(key: string, s: string, x: number, y: number, w: number, c: V4, d: number, right: boolean) { const o = { right, hot: 0 }; if (this.Turning) this.Roll(key, s, Role.Numeral, 15.5, x, y, w, c, d, 1, -6, o); else this.Text(s, Role.Numeral, 15.5, x, y, w, c, d, 1, -6, o); }
  protected Paint() {
    const r = this.r, W = this.W; this.Head(S.head.system); const c = r.Drives.find(d => d.Letter === 'C') ?? r.Drives[0];
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    const a: [string, string, number, string][] = [['\uE950', S.vitals.cpu, r.Cpu, pct(r.Cpu)], ['\uEEA0', S.vitals.ram, r.Ram, pct(r.Ram)], ['\uE7F4', S.vitals.gpu, r.Gpu, r.Heat === '–' ? pct(r.Gpu) : `${pct(r.Gpu)}  ${r.Heat} °C`],
      ['\uEDA2', c ? S.vitals.drive(c.Letter) : S.vitals.drive('C'), c ? full(c) : 0, c ? `${Readings.Size(free(c))} ${S.free}` : '–']];
    const x = 20, wd = W - 40;
    for (let i = 0; i < 4; i++) {
      this._v[i].To = a[i][2]; if (this.Turning) this._v[i].Step(.01 * this.Tick); else this._v[i].Jump(a[i][2]); const y = 54 + i * 41, d = .05 + i * .07, q = this.Show(d, .6); if (i < 3 || c) this.Way(['go.apps:cpu', 'go.apps:mem', 'go.device', `go.drive:${c?.Letter}`][i], x - 9, y - 4, wd + 18, 41, q); const hot = this._v[i].V > .9 ? Tone.Amber : this.Accent;
      this.Text(a[i][0], Role.Icon, 15, x, y + 4, 24, this.Ink, d, 1, 0, { hot: 0 }); this.Text(a[i][1], Role.Label, 15, x + 28, y, 130, Tone.Ice, d, 1, 0, { hot: 0 });
      this.Say(`v${i}`, a[i][3], x + 130, y, wd - 130, i < 3 || this._v[i].V <= .9 ? Tone.Ice : Tone.Amber, d, true);
      this.E.Quad(Fx.Meter, x, y + 24, wd, 9, hot, [this._v[i].V * Mo.Out(q), 34, q, 0], [wd, 9, 0, 0], undefined, null, -5);
    }
    const dn = this.Show(.4, .4); this.Way('go.network', x - 9, 224, wd + 18, this.H - 224 - 12, dn); this.Line(x, 222, W - 20, 222, 1, al(this.Accent, .35 * dn)); this.Text('\uE968', Role.Icon, 15, x, 233, 24, this.Ink, .4, 1, 0, { hot: 0 });
    this.Text(`${S.down} ${Readings.Rate(r.Down)}`, Role.Numeral, 14.5, x + 28, 230, 140, Tone.Ice, .4, 1, 0, { hot: 0 }); this.Text(`${S.up} ${Readings.Rate(r.Up)}`, Role.Numeral, 14.5, x + 160, 230, wd - 160, Tone.Ice, .45, 1, 0, { right: true, hot: 0 });
    if (r.Beat !== this._seenBeat) { this._seenBeat = r.Beat; this._down.push(r.Down); this._up.push(r.Up); if (this._down.length > 54) { this._down.shift(); this._up.shift(); } }
    if (!this.Tall) return; const n = this._down.length, top = Math.max(2e5, ...this._down, ...this._up), st = wd / 54, my = 278; this.Line(x, my, W - 20, my, 1, al(this.Accent, .28 * dn));
    // square root, so quiet traffic still shows beside a big download; down above the line, up below it
    for (let i = 0; i < n; i++) { const xx = W - 20 - (n - i - .5) * st, a = dn * (.35 + .65 * i / Math.max(1, n - 1)), d = Math.sqrt(this._down[i] / top) * 17, u = Math.sqrt(this._up[i] / top) * 12; if (d > .4) this.Line(xx, my - 1.5, xx, my - 1.5 - d, 3, al(this.Accent, a), i === n - 1 ? .5 : 0, 1, 0, 0, -3); if (u > .4) this.Line(xx, my + 1.5, xx, my + 1.5 + u, 3, al(this.Ink, a * .8), 0, 1, 0, 0, -3); }
  }
}

/** Every processor core as a hologram: across are the cores, height is how hard each is working, and depth is the last few seconds. */
export class CoresPanel extends Panel {
  get Id() { return 'cores'; } get Name() { return S.panel.cores; }
  /** Rows of history behind the live one, and how long one takes to travel its own depth (in 60ths of a second). */
  private static readonly Deep = 10; private static readonly Step = 42;
  private _now: number[] = []; private _speed: number[] = []; private _peak: number[] = []; private _past: number[][] = []; private _slide = 0; private _spin = 0; private _shown = 0; private _shownAt = 0; Turning = false;
  constructor(E: Engine, T: Words, private r: Readings) { super(E, T); }
  protected get Live() { return !this.Turning && this._now.some((v, i) => Math.abs(v - (this.r.Cores[i] ?? 0)) > .003); }
  Build() { this.W = this.Col || 360; this.H = 306; }
  protected Paint() {
    const r = this.r, E = this.E, W = this.W, H = this.H, Deep = CoresPanel.Deep, n = r.Cores.length, now = this._now, past = this._past;
    this.Head(S.head.cores, n > 0 ? S.threads(n) : null); if (n === 0) return;
    if (now.length !== n) { this._now = [...r.Cores]; this._speed = r.Cores.map(() => 0); this._peak = [...r.Cores]; past.length = 0; this.Paint2(); return; }
    // The front row is now: every block chases its core like a weight on a spring. A copy of it leaves for the back at a steady pace.
    if (this.Still) for (let i = 0; i < n; i++) this._peak[i] = now[i] = r.Cores[i];
    else for (let t = Math.min(4, this.Tick); t > 0; t -= 1) { const f = Math.min(1, t); for (let i = 0; i < n; i++) { this._speed[i] += ((r.Cores[i] - now[i]) * .022 - this._speed[i] * .235) * f; now[i] = Math.min(1, Math.max(0, now[i] + this._speed[i] * f)); this._peak[i] = Math.max(now[i], this._peak[i] - .0035 * f); } }
    if (this.Turning || past.length === 0) { this._slide += this.Tick / CoresPanel.Step; if (this._slide >= 1 || past.length === 0) { this._slide %= 1; past.unshift([...now]); if (past.length > Deep) past.length = Deep; } }
    if (this.Turning) this._spin += .004 * this.Tick; this.Paint2();
  }
  private Paint2() {
    const E = this.E, W = this.W, H = this.H, Deep = CoresPanel.Deep, n = this._now.length, past = this._past, s = this.Still ? 0 : this._slide, q = this.Show(.1, .9), cell = 224 / Math.max(n, 8), dz = 13.5, keep = E.World;
    E.World = mul(rotY(-.56 + (this.Still ? 0 : .13 * Math.sin(this._spin))), rotX(.50), translation(W / 2 + 4, 206, 40), keep);
    const wx = n * cell, wz = (Deep + 1) * dz, box = E.Shape('holo.box', Forge.cube), bw = cell * .74, bd = dz * .70; const grow = (i: number) => Mo.Out(Mo.Sat(q * 1.6 - i * .03));
    // Row 0 is live and stays in front. The rest slide back without a jump, and the last sinks into the floor as it leaves.
    const Load = (i: number, k: number) => i < 0 || i >= n || k < 0 || k > past.length ? 0 : k === 0 ? this._now[i] : past[k - 1][i] ?? 0;
    const High = (i: number, k: number) => k < 0 || k > past.length || i < 0 || i >= n ? 0 : (3 + 104 * Load(i, k)) * (k === Deep ? 1 - s : 1) * grow(i);
    const Z = (k: number) => -wz / 2 + (k === 0 ? .5 : k - .5 + s) * dz;
    E.Put(Fx.Holo, E.Shape('holo.floor', Forge.floor), scale(wx + 28, 1, wz + 28), al(this.Accent, .8 * q), [1, n + 2, Deep + 2, 0]);
    const Block = (i: number, k: number, mirror: boolean) => { const h = High(i, k); if (h < .4) return;
      E.Put(Fx.Solid, box, mul(scale(bw, mirror ? -h : h, bd), translation((i + .5) * cell - wx / 2, 0, Z(k))), [1, 1, 1, 1], [Load(i, k), h, k / Deep, 0], [High(i, k - 1), High(i - 1, k), mirror ? 1 : 0, 1]); };
    for (let i = 0; i < n; i++) Block(i, 0, true); for (let k = 1; k <= past.length; k++) Block(0, k, true);   // the floor is polished: the outer blocks show in it
    for (let k = past.length; k >= 0; k--) for (let i = 0; i < n; i++) if (!(k === 1 && s < .74)) Block(i, k, false);   // a copy shows once it is clear of the live row
    // Where each core has just been: a thin plate that hangs there and falls slowly.
    for (let i = 0; i < n; i++) { const p = this._peak[i]; if (p - this._now[i] > .03) E.Put(Fx.Solid, box, mul(scale(bw, 1.6, bd), translation((i + .5) * cell - wx / 2, -(3 + 104 * p) * grow(i) - 1, Z(0))), al(this.Ink, .85 * q), [p, 1.6, 0, 1], [0, 0, 0, 0]); }
    E.World = keep; if (E.Time - this._shownAt > .5 || E.Time < this._shownAt) { this._shownAt = E.Time; let hot = 0; for (let i = 1; i < n; i++) if (this._now[i] > this._now[hot] + .02) hot = i; this._shown = hot; } const hot = this._shown; E.Layer();   // the words stand on the glass itself, in front of the blocks: held out toward the viewer they slid off the card's lower edge
    this.Text(S.coresNote, Role.Label, 12, 30, H - 36, W - 172, Tone.Faint, .5, 1, -4, { hot: 0 }); this.Text(IX.live.busiest(hot + 1, Math.round((this._now[hot] ?? 0) * 100)), Role.Label, 12, W - 142, H - 36, 116, Tone.Ice, .5, 1, -4, { hot: 0, right: true });
  }
}

/** The drives as glass columns, filled to how full they really are. */
export class DrivesPanel extends Panel {
  get Id() { return 'drives'; } get Name() { return S.panel.storage; }
  private _spin = 0; Turning = false;
  constructor(E: Engine, T: Words, private r: Readings) { super(E, T); }
  Build() { this.W = this.Col || 440; this.H = 236; }
  protected Paint() {
    const r = this.r, E = this.E, W = this.W;
    this.Head(S.head.storage, r.Drives.length > 0 ? `${Readings.Size(r.Drives.reduce((t, d) => t + free(d), 0))} ${S.free}` : null); if (r.Drives.length === 0) { this.Arc(W / 2, 112, 22, 1.6, 0, 1, al(this.Accent, .25)); this.Arc(W / 2, 112, 22, 2.2, this.Still ? 0 : (performance.now() / 1600) % 1, .22, al(this.Ink, .9), .4); this.Text(IX.live.looking, Role.Body, 15, 24, 150, W - 48, Tone.Mist, .1, 1, 0, { center: true }); return; } if (this.Turning) this._spin += .004 * this.Tick;
    const n = Math.min(8, r.Drives.length); const cw = (W - 36) / n, q = this.Show(.1, .9), hh = 92; const keep = E.World; const fill = E.Shape('tube.full', Forge.tube()), glass = E.Shape('tube.open', Forge.tube(true)); const sway = -.42 + (this.Still ? 0 : .18 * Math.sin(this._spin));
    for (let i = 0; i < n; i++) {
      const d = r.Drives[i]; const f = full(d); const cx = 18 + (i + .5) * cw, s = Mo.Out(Mo.Sat(q * 1.5 - i * .07)), side = Math.min(36, cw * .5); const c = f > .93 ? Tone.Amber : this.Accent; this.Way(`go.drive:${d.Letter}`, cx - cw / 2 + 4, 52, cw - 8, 174, s);
      E.World = mul(rotY(sway), rotX(.30), translation(cx, 164, 0), keep);
      E.Put(Fx.Holo, E.Shape('holo.floor', Forge.floor), scale(side * 1.7, 1, side * 1.7), al(c, .8 * s), [1, 2, 2, 0]); E.Put(Fx.Solid, fill, scale(side * 1.06, hh * f * s, side * 1.06), al(c, s), [f, hh * f, 0, 1], [0, 0, 0, 0]); E.Put(Fx.Holo, glass, scale(side * 1.3, hh, side * 1.3), al(this.Ink, s), [-1, 0, 0, 0]);
      for (const y of [0, -hh]) E.Put(Fx.Holo, E.Shape('ring', () => Forge.hoop()), mul(scale(side * 1.3, 1, side * 1.3), translation(0, y, 0)), al(this.Ink, (y ? .75 : .5) * s), [-1, 0, 0, 0]); E.World = keep;
      this.Text(`${d.Letter}   ${Math.round(f * 100)}%`, Role.Title, 17, cx - cw / 2, 176, cw, f > .93 ? Tone.Amber : Tone.Ice, .2 + i * .05, 1, -6, { center: true, hot: 0 }); this.Text(cw >= 150 ? S.freeOf(Readings.Size(free(d)), Readings.Size(d.Total)) : Readings.Size(free(d)), Role.Numeral, 12.5, cx - cw / 2 - 6, 202, cw + 12, f > .93 ? Tone.Amber : Tone.Mist, .25 + i * .05, 1, -6, { center: true, hot: 0 });
    }
  }
}

/** The voice as it really is: the line moves only with sound that was actually heard or spoken. */
export class VoicePanel extends Panel {
  get Id() { return 'voice'; } get Name() { return S.panel.voice; }
  State_ = S.voice.ready; Note = ''; Open_ = false; Active = false; Busy = false; Online = false; Preview = false; /** The core takes typed jobs only: nothing listens. */ Desk = false; Lit: (id: string) => boolean = () => false;
  protected get Live() { return this.Active || this.Busy; }
  Build() { this.W = this.Col || 360; this.H = 180; }
  /** The microphone is a button. Beside it: what the assistant is doing, and either the live voice or one line of help. */
  protected Paint() {
    const W = this.W; this.Head(S.head.voice); const cx = 50, cy = 86, x0 = 94, q = this.Show(.1, .5), lv0 = this.Active ? this.E.Levels[0] : 0, hot = this.Hover && this.In(cx - 28, cy - 28, 56, 56), dn = hot && this.Pressed === 'talk';
    this.Touches.push({ Id: 'talk', X: cx - 28, Y: cy - 28, W: 56, H: 56 }); this._heard?.push(S.dock.talk); const k = (this.Online && !this.Desk ? 1 : .55) * q, c = this.Open_ ? Tone.Good : this.Accent;
    this.Dot(cx, cy, 21, al(c, (hot ? .34 : this.Active ? .24 : .10) * q), 0, dn ? 0 : -1); this.Arc(cx, cy, 25 + lv0 * 4, 2, 0, Mo.Out(q), al(c, hot ? q : k), hot || this.Active ? .7 : .4, 0, 0, dn ? 0 : -3);
    if (this.Busy && !this.Still) this.Arc(cx, cy, 20, 3, (performance.now() / 1100) % 1, .28, al(this.Ink, q), .6); else this.Arc(cx, cy, 20, 4, 0, 1, al(this.Accent, .5 * k), 0, 0, 36);
    this.Text('\uE720', Role.Icon, 19, cx - 20, cy - 10, 40, this.Open_ ? Tone.Good : this.Online && !this.Desk || hot ? Tone.Ice : Tone.Mist, .1, 1, dn ? -2 : -6, { center: true, hot: 0 });
    const w = W - x0 - 22, st = this.Text(this.State_, Role.Title, 16.5, x0, 58, w, Tone.Ice, .15, 1, -4, { hot: 0 }); if (!this.Online && !this.Active && !this.Busy) this.Dot(Math.min(W - 26, x0 + st.W + 13), 67, 3.2, al(Tone.Amber, q), .35, -4);
    if (this.Active) {
      const n = 46, step = w / n; for (let i = 0; i < n; i++) { const lv = this.E.Levels[Math.min(95, Math.abs(i - n / 2) * 2)], h = 1.4 + lv * 15, x = x0 + (i + .5) * step; this.Line(x, 100 - h, x, 100 + h, 2, al(lerp4(this.Accent, this.Ink, lv), q * (.45 + .55 * Mo.Sat(lv * 3))), .3 * lv, 1, 0, 0, -4); }
      if (this.Preview) this.Text(S.voice.preview, Role.Label, 12, x0 + st.W + 10, 62, w - st.W - 10, Tone.Amber, .2, 1, 0, { right: true, hot: 0 });
    } else this.Text(this.Note, Role.Body, 13.5, x0, 81, w, Tone.Mist, .2, 2, -2, { hot: 0 });
    const B: [string, string][] = [this.Online ? this.Desk ? ['lane', S.toVoice] : ['wake', S.kinds.review.wake] : ['open.live:link', S.connectNow], ['type', S.dock.type], ['show.chat', S.chatWord]], bw = (W - 44 - 16) / 3;
    B.forEach(([id, label], i) => this.Button(id, label, 22 + i * (bw + 8), 129, bw, 31, .22 + i * .04, this.Lit(id), !this.Online && i === 0 ? al(this.Ink, 1) : null));
  }
}

/** Which of the owner's accounts are really connected. Nothing here pretends to be live. */
export class LinksPanel extends Panel {
  get Id() { return 'links'; } get Name() { return S.panel.accounts; }
  Items: [string, string][] = []; Online = false; Lit: (id: string) => boolean = () => false;
  static Look(id: string): [string, string] {
    const L = S.links; switch (id) { case 'calendar': return ['\uE787', L.calendar]; case 'drive': return ['\uE753', L.drive]; case 'github': return ['\uE943', L.github]; case 'gmail': return ['\uE715', L.gmail]; case 'phone': return ['\uE8EA', L.phone]; case 'sheets': return ['\uE80A', L.sheets]; case 'youtube': return ['\uE714', L.youtube]; }
    return ['\uE71B', id.length > 0 ? id[0].toUpperCase() + id.slice(1) : id];
  }
  Build() { this.W = this.Col || 440; this.H = 56 + Math.max(1, Math.trunc((this.Items.length + 1) / 2)) * 44 + 10; }
  protected Paint() {
    const W = this.W; const ok = (st: string) => st === 'ready' || st === 'connected' || st === 'ok'; const on = this.Items.filter(i => ok(i[1])).length;
    this.Head(S.head.accounts, this.Items.length > 0 ? this.Online ? S.connectedOf(on, this.Items.length) : S.lastKnown : null); if (this.Items.length === 0) {
      const q = this.Show(.1, .4), bw = 118, tw = W - 94 - (this.Online ? 0 : bw + 12), say = this.Online ? S.coreNotReported : S.accountsOff, two = this.T.Set(say, Role.Body, 14.5, tw, 2).Lines > 1; this.Arc(40, 76, 17, 1.3, 0, Mo.Out(q), al(this.Accent, q), .15);
      this.Text('\uE71B', Role.Icon, 15, 24, 70.5, 32, this.Ink, .1, 1, -4, { center: true, hot: 0 }); this.Text(say, Role.Body, 14.5, 70, two ? 57 : 66, tw, Tone.Mist, .1, 2); if (!this.Online) this.Button('open.live:link', S.connectNow, W - 22 - bw, 60, bw, 32, .18, this.Lit('open.live:link'), al(this.Ink, 1)); return;
    }
    for (let i = 0; i < this.Items.length; i++) {
      const [id, st] = this.Items[i]; const [ic, n] = LinksPanel.Look(id); const k = ok(st) && this.Online; const cw = (W - 44) / 2, x = 20 + (i % 2) * (cw + 4), y = 54 + Math.trunc(i / 2) * 44, d = .1 + i * .05, q = this.Show(d, .4); this.Way('go.account:' + id, x - 4, y - 4, cw, 42, q);
      this.Arc(x + 16, y + 17, 15, 1.3, 0, Mo.Out(q), al(k ? Tone.Good : this.Accent, q), k ? .4 : .1); this.Text(ic, Role.Icon, 14, x + 1, y + 10, 30, k ? Tone.Good : this.Ink, d, 1, -4, { center: true, hot: 0 });
      this.Text(n, Role.Label, 14.5, x + 40, y - 1, cw - 42, Tone.Ice, d, 1, 0, { hot: 0 }); this.Text(ok(st) ? S.connected : st === 'setup' ? S.notSetUp : S.linkStates[st] ?? st, Role.Body, 12.5, x + 40, y + 17, cw - 42, k ? Tone.Good : Tone.Faint, d + .05, 1, 0, { hot: 0 });
    }
  }
}
