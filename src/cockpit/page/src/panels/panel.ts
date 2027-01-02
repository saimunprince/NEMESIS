// Ported from Panel.cs.
// One independent window. It is delivered folded: a machined rail flies out from the eye and locks, a sheet of glass runs out
// of it, and only then do the contents arrive. Each kind arranges its own contents; there is no common template inside.
// See PANELS.md for how to add a kind.
import { Fx, type Engine } from '../engine/engine';
import { type Words, type Block, Role, Type, Pad } from '../engine/words';
import { Cue, Mo, Spring, Tone } from '../engine/motion';
import { type V2, type V4, al, lerp4, mul, rotX, rotY, rotZ, scale, scale1, translation, strip, IDENTITY } from '../engine/math';
import { lineQuad } from '../engine/forge';
import { Pal, Theme } from '../theme/theme';
import { S } from '../strings';
import * as A11y from '../a11y';

export interface Touch { Id: string; X: number; Y: number; W: number; H: number }

export abstract class Panel {
  /** Unique per window: opening a panel with the same id replaces the old one in place. */
  abstract get Id(): string;
  get Name(): string { return this.Id; }
  /** The kind, used to choose where a new window stands (App.Slot). Defaults to the id. */
  get Kind(): string { return this.Id; }

  W = 0; H = 0; Yaw = 0; Pitch = 0; Drift: V2 = { x: 0, y: 0 }; Right = false;
  X = new Spring(0, 13, .88); Y = new Spring(0, 13, .88);
  private _focus = new Spring(0, 11, .9); private _dense = new Spring(.72, 5, 1); private _lift = new Spring(0, 14, .8);
  Origin: V2 = { x: 0, y: 0 }; Demo = false; Framed = true; Still = false; Source: string | null = null;
  /** Seconds it still waits before it comes, so windows opened together arrive as a wave. */ Wait = 0;
  Age = -1; Leaving = -1; Clock: (() => number) | null = null; Until = Number.MAX_VALUE; Hover = false; Held = false; Kept = false;
  /** Has slid off the screen to make room, and comes back by itself. */
  Away = false;
  /** A touch that is dragged, not pressed. */
  Slides(_id: string) { return false; }
  Mouse: V2 = { x: -1, y: -1 }; Pressed: string | null = null; readonly Touches: Touch[] = []; Acted: ((from: string, id: string) => void) | null = null; Voice: string | null = null;
  private readonly _world = new Float32Array(16);
  /** A place on the screen, in the window's own pixels, as it is drawn: a card at the side stands turned, and its buttons with it. */
  SeenAt(x: number, y: number): V2 { return this._world[15] ? this.E.Seen(this._world, x, y) : { x: x - this.X.V, y: y - this.Y.V }; }
  /** The touch that has the keyboard focus, drawn with a ring (src/interact). */
  Focus: string | null = null;
  /** The mouse is turning something inside the window rather than moving it. */
  Grab(_x: number, _y: number): boolean { return false; }
  Twist(_dx: number, _dy: number) {}
  /** Can stay on the desktop when the cockpit closes, and whether it does (App pins). */
  Pinnable = false; Pinned = false;
  private _out = 1;
  /** How many 60 Hz frames this draw stands for (1 at 60 Hz, 0.5 at 120 Hz, 2 at 30 Hz), for motion that used to advance a fixed step per frame. */
  protected Tick = 1; private _seen = -1;
  /** Set by the App when the window opens or its contents change: its words then go to screen readers once. */
  Speak = false; /** The width of the side column it stands in; 0 is its own. */ Col = 0; protected _heard: string[] | null = null;

  constructor(protected readonly E: Engine, protected readonly T: Words) {}

  /** Sets W and H (and anything else that depends on the contents). Called before the first frame and whenever the contents change. */
  abstract Build(): void;
  /** Draws the contents, in the panel's own pixels: (0,0) is its top-left corner. */
  protected abstract Paint(): void;

  // ---- light that comes and goes instead of jumping ----
  private _warm = new Map<string, number>(); private _warming = false; private _trace = 1; private _near = false; private _high = 0;
  /** 0..1: how lit a part is. It lights up quickly and cools slowly; `at` is where it starts from when it is struck. */
  protected Warm(id: string, on: boolean, at = 0): number {
    const to = on ? 1 : 0, was = Math.max(at, this._warm.get(id) ?? 0); if (this.Still) return Math.max(at, to);
    const v = to + (was - to) * Math.pow(on ? .74 : .87, this.Tick); if (Math.abs(to - v) < .004) { if (on) this._warm.set(id, 1); else this._warm.delete(id); return to; }
    this._warm.set(id, v); this._warming = true; return v;
  }
  /** Two lights leave the rail, run round the edge and meet on the far side: when the window has opened, and when the pointer comes to it. */
  private Trace() {
    if (this._trace >= 1 || !this.Framed) return; const W = this.W, H = this._high, R = this.Right, c = 26, X = (x: number) => R ? W - x : x;
    const pts: [number, number][] = [[0, H / 2], [0, c], [c, 0], [W - c, 0], [W, c], [W, H / 2]], len = pts.slice(1).map((b, i) => Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1])), all = len.reduce((a, b) => a + b, 0), head = Mo.Ease(this._trace) * (all + 150), fade = 1 - .5 * this._trace;
    for (const [back, width, a, th] of [[150, 80, .25, 1.4], [70, 45, .55, 2], [25, 25, 1, 2.6]]) {
      let at = 0; for (let i = 0; i < len.length; i++) {
        const f = Math.max(head - back, at), t = Math.min(head - back + width, at + len[i], all);
        if (t > f) { const u = (f - at) / len[i], v = (t - at) / len[i], [x0, y0] = pts[i], [x1, y1] = pts[i + 1], ax = X(x0 + (x1 - x0) * u), bx = X(x0 + (x1 - x0) * v), ay = y0 + (y1 - y0) * u, by = y0 + (y1 - y0) * v, k = al(this.Edge(this.Ink), a * fade); this.Line(ax, ay, bx, by, th, k, a * .8, 1, 0, 0, -2); this.Line(ax, H - ay, bx, H - by, th, k, a * .8, 1, 0, 0, -2); }
        at += len[i];
      }
    }
  }
  /** When its contents were turned over (a tab, a page, a month): they arrive again, at once and quickly. `First`: the delay of the first of them. */
  private _stood = false;
  /** Stands where `o` stood: its light, height and lean carry on, so only what changed is seen to change. */
  Take(o: Panel) { this._stood = true; this._warm = o._warm; this._high = o._high; this._near = o._near; this._trace = o._trace; this._focus.Jump(o._focus.V); this._dense = o._dense; this._lift = o._lift; this._rolls = o._rolls; }
  protected Turned = -9; protected First = 0;

  SettleDense(dt: number) { this._dense.Step(dt); }
  get Gone() { return this.Leaving > .34; }
  set Luma(v: number) { this._dense.To = Mo.Mix(.72, .985, v); }
  get Moving() { return this.Age < Cue.PanelEnd + .9 || this.Leaving >= 0 || !(this.X.Still && this.Y.Still && this._focus.Still && this._dense.Still && this._lift.Still) || this._warming || this._trace < 1 || this.Live; }
  /** True while the contents themselves animate, so the picture keeps being drawn. */
  protected get Live() { return false; }
  protected get A() { return this.Age; }
  protected get Dense() { return this._dense.V; }

  Step(dt: number): boolean {
    if (this.Age < 0) return false; if (this.Wait > 0 && this.Leaving < 0) { this.Wait -= dt; return true; }
    this.Age = this.Clock && this.Age < Cue.PanelEnd ? Math.max(this.Age, this.Clock()) : this.Age + dt; if (this.Still) this.Age = Math.max(this.Age, 5);
    if (this.Leaving >= 0) this.Leaving += dt;
    const sealed = Cue.Glass + .15; if (!this.Still && this.Leaving < 0 && (!this._stood && this.Age >= sealed && this.Age - dt < sealed || this.Hover && !this._near && this._trace >= 1 && this.Age > 2)) this._trace = 0; else this._trace = Math.min(1, this._trace + dt / .85);
    this._near = this.Hover;
    this._focus.To = this.Hover || this.Held ? 1 : 0; this._lift.To = this.Held ? 1 : 0;
    this.X.Step(dt); this.Y.Step(dt); this._focus.Step(dt); this._dense.Step(dt); this._lift.Step(dt); return this.Moving;
  }
  Dismiss() { if (this.Leaving < 0) this.Leaving = this.Still ? .25 : 0; }
  get Bounds(): [number, number, number, number] { return [this.X.V, this.Y.V, this.W, this.H]; }

  Draw() {
    if (this.Age < 0 || this.Wait > 0) return; const E = this.E, Age = this.Age, Leaving = this.Leaving;
    this.Tick = this._seen < 0 ? 1 : Math.min(4, Math.max(0, (Age - this._seen) * 60)); this._seen = Age;
    this._out = Leaving < 0 ? 1 : 1 - Mo.Ease(Leaving / .32);
    const rail = Mo.Seat(Age, Cue.Lock, Cue.Lock), glass = Mo.Out((Age - Cue.Lock) / (Cue.Glass - Cue.Lock + .12)) * (Leaving < 0 ? 1 : 1 - Mo.Ease((Leaving - .06) / .2));
    let away = 1 - rail; if (Leaving > .16) away = Mo.Ease((Leaving - .16) / .18) * .55;
    const f = this._focus.V, yaw = this.Still ? 0 : this.Yaw * (1 - f), knock = this.Still ? 0 : Mo.Knock(Age, Cue.Lock) + .5 * Mo.Knock(Age, Cue.Glass);
    const railX = this.Right ? this.W : 0;
    const fx = this.X.V + railX + (this.Origin.x - (this.X.V + railX)) * away, fy = this.Y.V + this.H / 2 + (this.Origin.y - (this.Y.V + this.H / 2)) * away;
    // A beam from the eye carries it, and goes out once it stands.
    const beam = this._stood || this.Still || !this.Framed || Leaving >= 0 || Age > Cue.Lock + 1 ? 0 : Age < Cue.Lock ? Mo.Sat(Age / .12) : Math.exp(-(Age - Cue.Lock) / .17);
    if (beam > .01) { E.Layer(); E.World = IDENTITY; E.Alpha = 1; this.Line(fx, fy, this.Origin.x, this.Origin.y, 1.6, al(this.Ink, .8 * beam), .7, 1, 0, 1); }
    // It leans into the way it is moved, like something with weight.
    const lean = (v: number) => this.Still ? 0 : Math.max(-.2, Math.min(.2, v / 7000)); const grow = this.H - this._high; this._high = this.Still || this._high === 0 || Age < Cue.PanelEnd || grow > 0 && grow < 60 ? this.H : this.H - grow * Math.pow(grow > 0 ? .6 : .8, this.Tick); if (Math.abs(this._high - this.H) < .5) this._high = this.H; const high = this._high;
    E.Layer(); E.Alpha = Leaving > .18 ? 1 - Mo.Sat((Leaving - .18) / .14) : 1;
    E.World = mul(translation(-railX, -this.H / 2, 0), scale1(Mo.Mix(1, .35, away)), rotX(away * 1.1), rotZ((this.Right ? 1 : -1) * away * .9), translation(railX - this.W / 2, 0, 0),
      rotX((this.Still ? 0 : this.Pitch * (1 - f)) + lean(this.Y.Vel)), rotY(yaw - lean(this.X.Vel) + knock * .012 * (this.Right ? -1 : 1)),
      translation(fx - railX + this.W / 2 + this.Drift.x * (1 - f), fy + this.Drift.y * (1 - f), away * -260 - this._lift.V * 40 + knock * 8)); this._world.set(E.World);   // a copy: the matrix itself is used again in the next frame
    if (this.Framed) {
      if (glass > .5 && !this.Still) E.Quad(Fx.Glass, 4, 4, this.W - 8, high - 8, al(Tone.Ice, .55 * (glass - .5) * 2), [glass, this.Right ? 1 : 0, .02, 26], [this.W - 8, high - 8, 1, 0], [0, .42, 0, 0], null, 12);   // a second sheet close behind the first: the window has thickness when it turns, and its edge stays clear of the words
      if (glass > 0) E.Quad(Fx.Glass, 0, 0, this.W, high, Tone.Ice, [glass, this.Right ? 1 : 0, this._dense.V + .08 * f, 26], [this.W, high, this.Thin, Mo.Sat(1.4 - (Age - Cue.Lock) / .5)]);
      this.Rail(railX, rail); this.Trace();
    }
    this.Touches.length = 0; const keep = E.Alpha; E.Alpha *= Leaving < 0 ? 1 : 1 - Mo.Ease(Leaving / .11); if (this.Speak && (this.Still || this.Age > Cue.Glass + 1.2)) { this.Speak = false; this._heard = []; }   // once the contents have all arrived
    this._warming = high !== this.H; this.Paint(); if (this._heard) { A11y.panel(this.Name, this._heard); this._heard = null; } this.Close(); if (this.Focus) { const t = this.Touches.find(x => x.Id === this.Focus); if (t) this.FocusRing(t); } E.Alpha = keep; E.World = IDENTITY; E.Alpha = 1;
  }
  /** The keyboard focus: a lit glass outline round the touch, with brighter corners. */
  protected FocusRing(t: Touch) {
    const o = 4, x = t.X - o, y = t.Y - o, w = t.W + 2 * o, h = t.H + 2 * o, c = al(this.Edge(this.Accent), .9), arm = Math.min(10, w / 3, h / 3);
    this.E.Quad(Fx.Glass, x, y, w, h, Tone.Ice, [1, 0, .5, 8], [w, h, 1, 0], [.35, .9, 0, 0], null, -10);
    this.Line(x, y, x + w, y, 1.2, c, .5, 1, 0, 0, -11); this.Line(x, y + h, x + w, y + h, 1.2, c, .5, 1, 0, 0, -11); this.Line(x, y, x, y + h, 1.2, c, .5, 1, 0, 0, -11); this.Line(x + w, y, x + w, y + h, 1.2, c, .5, 1, 0, 0, -11);
    for (const [px, py, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) { this.Line(px, py, px + arm * sx, py, 2.4, Tone.Ice, .6, 1, 0, 0, -12); this.Line(px, py, px, py + arm * sy, 2.4, Tone.Ice, .6, 1, 0, 0, -12); }
  }
  /** How much thinner the glass gets toward its far edge. */
  protected get Thin() { return .62; }
  /** The look of 2077: light and glass, no metal. */
  protected get Neo() { return Theme.next > .5; }

  /** Light drawn outside the glass has only the desktop behind it, so over a bright page it deepens instead of washing out. */
  protected Edge(c: V4): V4 { return lerp4(c, lerp4(Pal.EdgeDeep, [.80, .03, .05, 1], this.E.Crimson), Mo.Sat((this._dense.V - .76) / .12)); }
  /** The light that carries a window in and then settles to a short line at its outer side. */
  private Rail(x: number, _rail: number) {
    const Age = this.Age; let ext = Mo.Sat((Age - .06) / (Cue.Lock - .06)); ext *= ext; if (this.Leaving > 0) ext = 1 - .8 * Mo.Ease(this.Leaving / .3);
    const sgn = this.Right ? 1 : -1, half = this._high / 2 * Mo.Mix(.16, 1, ext), m = this._high / 2; x += sgn * 6;
    const hot = this.Still ? 0 : Math.exp(-Math.max(0, Age - Cue.Lock) / .18) * (Age > Cue.Lock ? 1 : .6); const d0 = 1 - .72 * Mo.Out((Age - Cue.Glass) / .8);
    if (this.Neo && hot < .02 && this.Leaving <= 0) return;   // it carries the window in and is gone
    this.Line(x, m - half * .62, x, m + half * .62, 1.4, al(this.Edge(this.Accent), .55 + .4 * d0), .30 * d0 + 1.3 * hot, 1, 0, 0, -4); const pale = lerp4(this.Edge(this.Ink), Tone.Ice, hot);
    const q = this.Still ? 1 : Mo.Seat(Age, Cue.Lock - .02, .12); if (q > 0) { const xx = x + sgn * (4 + (1 - q) * 40); this.Line(xx, m - 20, xx, m + 20, 3.4, al(pale, q), .45 + hot, 1, 0, 0, -5); }
  }
  /** The way out, always in the same place, brighter when the pointer is near. */
  private Close() {
    if (!this.Framed && this._focus.V < .02 && !this.AlwaysClose) return; const q = Mo.Sat((this.Age - .9) / .3); const [x, y] = this.CloseAt;
    this.Touches.push({ Id: 'close', X: x - 14, Y: y - 14, W: 28, H: 28 }); const hot = this.Hover && this.In(x - 14, y - 14, 28, 28); const g0 = this.Warm('close', hot), dim = .34 + .45 * this._focus.V, c = al(Tone.Ice, q * (dim + (1 - dim) * g0)), r = 5 + g0;
    this.Line(x - r, y - r, x + r, y + r, 1.5, c, .5 * g0); this.Line(x - r, y + r, x + r, y - r, 1.5, c, .5 * g0);
    if (!this.Pinnable) return; const [px, py] = [this.Right ? this.W - 30 : this.W - 68, 22];   // the pin: upright and lit when it holds, lying over when it doesn't
    this.Touches.push({ Id: 'pin', X: px - 13, Y: py - 13, W: 26, H: 26 }); const on = this.Pinned, ph = this.Hover && this.In(px - 13, py - 13, 26, 26), pc = on ? al(this.Ink, q) : al(Tone.Ice, q * (ph ? 1 : .34 + .45 * this._focus.V)), g = on ? .45 : ph ? .4 : 0;
    const a = on ? 0 : .7, cs = Math.cos(a), sn = Math.sin(a), L = (x0: number, y0: number, x1: number, y1: number, th = 1.5) => this.Line(px + x0 * cs - y0 * sn, py + x0 * sn + y0 * cs, px + x1 * cs - y1 * sn, py + x1 * sn + y1 * cs, th, pc, g);
    L(-4, -7, 4, -7); L(-2.6, -7, -2.6, -1); L(2.6, -7, 2.6, -1); L(-5.5, 0, 5.5, 0); L(0, 0, 0, 7, 1.3);
  }
  /** A part of a card that leads somewhere: it lights up under the pointer, and a press goes there (dragging it still moves the card). */
  protected Way(id: string, x: number, y: number, w: number, h: number, q: number) {
    this.Touches.push({ Id: id, X: x, Y: y, W: w, H: h }); const k = this.Warm(id, this.Hover && this.In(x, y, w, h)), hit = this.Warm(id + '!', false, this.Pressed === id ? 1 : 0); if (k <= 0) return;
    this.E.Quad(Fx.Glass, x, y, w, h, al(Tone.Ice, k), [q, 0, .5, 8], [w, h, 1, 0], [.26 * k + .2 * hit, .8 * k, 0, 0], null, -1);
  }
  protected get AlwaysClose() { return false; }
  protected get CloseAt(): [number, number] { return [this.Right ? 24 : this.W - 40, 22]; }
  protected In(x: number, y: number, w: number, h: number) { return this.Mouse.x >= x && this.Mouse.y >= y && this.Mouse.x <= x + w && this.Mouse.y <= y + h; }
  protected get Ink(): V4 { return lerp4(Tone.Ink, [1, .74, .70, 1], this.E.Crimson); }
  protected get Accent(): V4 { return lerp4(Tone.Cyan, Tone.Crimson, this.E.Crimson); }

  // ---- what contents are made of ----
  /** 0..1: how far an element that starts `delay` seconds after the glass has arrived. */
  protected Show(delay: number, len = .5) {
    if (this.Still) return 1; const q = Mo.Sat((this.Age - Cue.Glass + .08 - delay) / len), t = this.Age - this.Turned;
    return t > 1.5 ? q : Math.min(q, Mo.Sat((t + .03 - Math.max(0, delay - this.First)) / (len * .6)));
  }
  protected Text(s: string, role: Role, size: number, x: number, y: number, width: number, c: V4, delay = 0, lines = 0, z = 0, opt: { center?: boolean; right?: boolean; split?: number; hot?: number } = {}): Block {
    if (this._heard && role !== Role.Icon && s) this._heard.push(s);
    const b = this.T.Set(s, role, size, width, lines, !!opt.center, !!opt.right); const q = this.Show(delay, .55);
    if (q > 0) this.E.Quad(Fx.Text, x - Pad, y - Pad, b.TexW, b.TexH, c, [q, .30, opt.split ?? 0, opt.hot ?? 1], [b.TexW, b.TexH, 0, 0], undefined, b.tex, z - (1 - Mo.Out(q)) * 30);
    return b;
  }
  /** A reading that changes: the old one leaves upwards as the new one comes from below. */
  protected Roll(key: string, s: string, role: Role, size: number, x: number, y: number, width: number, c: V4, delay = 0, lines = 0, z = 0, opt: { center?: boolean; right?: boolean; hot?: number } = {}): Block {
    const now = performance.now(), r = this._rolls.get(key); if (!r || this.Still) this._rolls.set(key, { is: s, was: '', at: 0 }); else if (r.is !== s) { r.was = r.is; r.is = s; r.at = now; }
    const k = r && !this.Still ? Mo.Out((now - r.at) / 340) : 1; if (k >= 1) return this.Text(s, role, size, x, y, width, c, delay, lines, z, opt);
    this._warming = true; const d = size * .45, heard = this._heard; this._heard = null; this.Text(r!.was, role, size, x, y - d * k, width, al(c, 1 - k), delay, lines, z, opt); this._heard = heard; return this.Text(s, role, size, x, y + d * (1 - k), width, al(c, k), delay, lines, z, opt);
  }
  private _rolls = new Map<string, { is: string; was: string; at: number }>();
  protected Line(x0: number, y0: number, x1: number, y1: number, th: number, c: V4, glow = 0, draw = 1, dash = 0, taper = 0, z = -.5) {
    const dx = x1 - x0, dy = y1 - y0, len = Math.sqrt(dx * dx + dy * dy), h = th + 14;
    const k = len > 0 ? 1 / len : 0, cs = len > 0 ? dx * k : 1, sn = dy * k;   // the direction's cosine and sine, without atan2, cos and sin
    this.E.Put(Fx.Line, this.E.Shape('line', lineQuad), strip(len, h, cs, sn, x0, y0, z), c, [draw, glow, dash, taper], [len, h, th, 0]);
  }
  protected Arc(cx: number, cy: number, r: number, th: number, start: number, sweep: number, c: V4, glow = 0, tail = 0, ticks = 0, z = -.5) {
    const s = (r + th + 14) * 2; this.E.Quad(Fx.Arc, cx - s / 2, cy - s / 2, s, s, c, [r, th, start, sweep], [s, glow, tail, 0], [ticks, 0, 0, 0], null, z);
  }
  protected Dot(x: number, y: number, r: number, c: V4, glow = 0, z = -1) {
    this.E.Quad(Fx.Disc, x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4, c, [r, 0, 0, 0], [r * 2 + 4, 0, 0, 0], undefined, null, z);
    if (glow > 0) this.E.Quad(Fx.Glow, x - r * 5, y - r * 5, r * 10, r * 10, al(c, glow), undefined, undefined, undefined, null, z);
  }
  protected Brackets(x: number, y: number, w: number, h: number, arm: number, c: V4, q: number, z: number) {
    const o = (1 - Mo.Out(q)) * 26; x -= o; y -= o; w += o * 2; h += o * 2; c = al(c, Mo.Sat(q * 2));
    for (const [px, py, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) { this.Line(px, py, px + arm * sx, py, 1.6, c, .15, 1, 0, 0, z); this.Line(px, py, px, py + arm * sy, 1.6, c, .15, 1, 0, 0, z); }
  }
  /** A pressable button. Its id comes back through Acted (App.Act) when it is clicked. Returns true while the pointer is over it. */
  protected Button(id: string, label: string, x: number, y: number, w: number, h: number, delay = 0, on = false, tone: V4 | null = null): boolean {
    if (this._heard && label) this._heard.push(label);
    const q = this.Show(delay, .35); if (q <= 0) return false; const hot = this.Hover && this.In(x, y, w, h); const down = hot && this.Pressed === id; this.Touches.push({ Id: id, X: x, Y: y, W: w, H: h }); const k = this.E.Alpha; this.E.Alpha *= q;
    const lit = this.Warm(id, hot), hit = this.Warm(id + '!', false, down ? 1 : 0), z = -2 - 6 * lit + 8 * hit;
    this.E.Quad(Fx.Glass, x, y + (1 - q) * 8, w, h, Tone.Ice, [1, 0, .55, 8], [w, h, 1, 0], [Math.min(1, (on ? .80 : .12 + .30 * lit) + .35 * hit), on ? .95 : .42 + .53 * Math.max(lit, hit), 0, 0], null, z);
    if (lit > 0 && !tone) this.Line(x + w / 2 - (w / 2 - 9) * lit, y + h - 1.5, x + w / 2 + (w / 2 - 9) * lit, y + h - 1.5, 1.8, al(this.Ink, lit), .4, 1, 0, 0, z - 1);   // a line of light opens under it
    if (tone) this.Line(x + 1, y + h - 1.5, x + w - 9, y + h - 1.5, 2.2, tone, .3, 1, 0, 0, -9);
    const need = (w - 10) / Math.max(1, this.T.Set(label, Role.Label, 14, 600, 1).W), two = need < .78 && h >= 27 && label.includes(' ');   // too long even when smaller: two small lines, never cut
    const b = this.T.Set(label, Role.Label, two ? 10.5 : 14 * Math.min(1, Math.max(.78, need)), two ? w - 6 : w, two ? 2 : 1, true);
    this.E.Quad(Fx.Text, x + (two ? 3 : 0) - Pad, y + (h - b.H) / 2 - Pad + (1 - q) * 8, b.TexW, b.TexH, on ? Tone.Ice : lerp4(Tone.Mist, Tone.Ice, lit), [1, .2, 0, 0], [b.TexW, b.TexH, 0, 0], undefined, b.tex, z - 1); this.E.Alpha = k; return hot;
  }
  /** The title row every framed window shares: a heading, a short rule, and either "Demo data" or a note on the right. */
  protected Head(s: string, right: string | null = null) {
    const W = this.W, R = this.Right, head = this.Text(s, this.T.Type === Type.Core ? Role.Display : Role.Title, 15, R ? 50 : 24, 14, W - 120, Tone.Ice, 0, 1, -14); const hq = this.Show(0, .5); const ha = R ? 18 : 22;
    if (this.Neo) { this.Line(ha + 2, 40, W - 60, 40, 1.2, al(this.Accent, .60 * hq), .10, hq, 0, 1); this.Dot(ha + 3, 40, 2.4, al(this.Ink, hq), .5, -2); } else { this.Line(ha, 40, W - 22, 40, 1, al(this.Accent, .30 * hq), 0, hq); this.Line(ha, 40, ha + 46, 40, 2, al(this.Ink, hq), .45, hq); }
    const room = this.Pinnable ? 26 : 0;   // for the pin
    if (this.Demo) this.Text(S.demoData, Role.Label, 13.5, (R ? W - 120 - 20 : W - 60 - 110) - room, 15, 110, al(Tone.Amber, .95), .1, 1, 0, { right: true });
    else if (right != null) { const end = (R ? W - 20 : W - 60) - room, wide = Math.max(R ? 160 : 150, end - (R ? 50 : 24) - head.W - 24); this.Text(right, Role.Label, 14, end - wide, 15, wide, Tone.Faint, .1, 1, 0, { right: true }); }
  }
}
