// Ported from Kinds.cs, class Today.
// The day on its true scale. Marks sit at their real time on the rail side; leaders carry each one to its words.
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { Role } from '../../engine/words';
import { Mo, Tone } from '../../engine/motion';
import { al, lerp4, type V4 } from '../../engine/math';
import { S } from '../../strings';
import { IX } from '../../interact/strings';
import { type AgendaItem, type Timeline, type Mark, ms } from './scene';

const HOUR = 3600_000;
/** "3 pm" (S.hour), and "Sun 27 Dec" (S.day), in the interface language. */
const hourText = (t: number) => S.hour(new Date(t));
const dayText = (d = new Date()) => S.day(d);
const has = (a: string, b: string) => a.toLowerCase().includes(b.toLowerCase());

export class Today extends Panel {
  get Id() { return 'today'; } get Name() { return S.kinds.today.name; }
  Items: AgendaItem[] = []; Line_: Timeline | null = null; /** The core's own heading; empty shows the interface's word for today. */ Heading = '';
  /** The owner's own tasks: each row can be ticked off, and there are ways to add one and to see them all. */
  Own = false; Ids: string[] = [];
  /** One task more or less does not write the whole day again. */
  override Take(o: Panel) {
    super.Take(o); if (!(o instanceof Today && o.Own && this.Own)) return; this.Age = Math.max(this.Age, o.Age); if (this.Still) return; this._at = o._at; this._gone = o._gone;
    o.Ids.forEach((id, i) => { if (this.Done.includes(id) && !this.Ids.includes(id) && o._rows[i]) this._gone.push({ it: o.Items[i], y: this._at.get(id)?.y ?? o._rows[i].Y, big: i === 0, t: 0 }); });
  }
  /** Which of the owner's tasks are done: one that leaves the day because of it is ticked before it goes. */
  Done: string[] = [];
  private _at = new Map<string, { y: number; a: number }>(); private _gone: { it: AgendaItem; y: number; big: boolean; t: number }[] = []; private _busy = false;
  override get Live() { return this._busy; }
  /** Each row, and the buttons last, on its way to its place; they wait for a tick that is being drawn. */
  private place(): { y: number; a: number }[] {
    const at = new Map<string, { y: number; a: number }>(), k = this.Still ? 0 : this._gone.some(g => g.t < .36) ? 1 : Math.pow(.84, this.Tick), old = this._at.size > 0; this._busy = this._gone.length > 0;
    const l = [...this._rows, { Y: this.H - 48 }].map((r, i) => { const id = i === this._rows.length ? '#end' : this.Ids[i] ?? String(i), p = this._at.get(id) ?? { y: r.Y, a: old && id !== '#end' ? 0 : 1 }; p.y = Math.abs(p.y - r.Y) < .3 ? r.Y : r.Y + (p.y - r.Y) * k; p.a = p.a > .99 ? 1 : 1 + (p.a - 1) * k; if (p.y !== r.Y || p.a < 1) this._busy = true; at.set(id, p); return p; });
    this._at = at; return l;
  }
  private tick(cx: number, cy: number, q: number, c: V4) { const a = Mo.Sat(q * 2.6), b = Mo.Sat(q * 2.6 - 1); this.Line(cx - 4, cy, cx - 4 + 3 * a, cy + 3.4 * a, 2, c, .3, 1, 0, 0, -3); if (b > 0) this.Line(cx - 1, cy + 3.4, cx - 1 + 5.5 * b, cy + 3.4 - 7.4 * b, 2, c, .3, 1, 0, 0, -3); }
  /** Done: the tick draws itself, a light runs through the words, and the row slides away. */
  private leave() {
    const W = this.W, X0 = this.X0, whole = this.E.Alpha; for (const g of this._gone) {
      g.t += this.Tick / 60; const out = Mo.Ease(Mo.Sat((g.t - .38) / .3)), q = Mo.Sat(g.t / .34), x = X0 + 46 * out, y = g.y, ty = y + (g.it.When != null ? 23 : 0); this.E.Alpha = whole * (1 - out);
      if (g.it.When != null) this.Text(g.it.When, Role.Numeral, 15.5, x, y, W - X0 - 34, Tone.Faint, 0, 1, 0, { hot: 0 }); const m = this.Text(g.it.Title, Role.Title, g.big ? 24 : 17.5, x, ty, W - X0 - 34, Tone.Ice, 0, 3, 0, { hot: 0 }); this.Line(x, ty + (g.big ? 17 : 13), x + Math.min(m.W, W - X0 - 34), ty + (g.big ? 17 : 13), 1.6, al(Tone.Good, .9), .6, Mo.Out(q));
      this.Arc(W - 30 + 46 * out, y + 12, 8 + 5 * Mo.Out(q) * (1 - q), 1.6, 0, 1, al(Tone.Good, 1), .6); this.tick(W - 30 + 46 * out, y + 12, q, Tone.Good);
    } this.E.Alpha = whole; this._gone = this._gone.filter(g => g.t < .68);
  }
  private readonly _rows: { Y: number; H: number }[] = [];
  private get X0() { return this.Line_ != null ? 104 : this.Right ? 28 : 34; }

  Build() {
    const T = this.T, X0 = this.X0; this.W = this.Col || 440; this._rows.length = 0; let y = 60;
    for (let i = 0; i < this.Items.length; i++) {
      const it = this.Items[i]; let h = T.Set(it.Title, Role.Title, i === 0 ? 24 : 17.5, this.W - X0 - 34, 3).H + 4;
      if (it.When != null) h += 23; if (it.Note != null) h += T.Set(it.Note, Role.Body, 15, this.W - X0 - 34, 2).H + 3;
      this._rows.push({ Y: y, H: h }); y += h + (i === 0 ? 30 : 22);
    }
    this.H = Math.max(this.Line_ != null ? 330 : this.Own ? this.Items.length ? 150 : 188 : 170, y + 18 + (this.Own ? 46 : 0));
  }

  /** A day with nothing in it still passes: what is gone, where it stands, and the hours to come. */
  private day(x: number, y: number, w: number) {
    const n = new Date(), v = (n.getHours() + n.getMinutes() / 60) / 24, q = this.Show(.15, .6), nx = x + w * v * q;
    this.Line(x, y, x + w, y, 2, al(this.Accent, .20 * q)); for (let i = 0; i < 12 && v > .004; i++) { const a = x + (nx - x) * i / 12, b = x + (nx - x) * (i + 1) / 12; this.Line(a, y, b, y, 2, al(this.Accent, (.18 + .72 * ((i + 1) / 12) ** 2) * q), i > 9 ? .3 : 0, 1, 0, 0, -2); }
    for (let h = 0; h <= 24; h += 1) { const hx = x + w * h / 24, big = h % 6 === 0; this.Line(hx, y + 7, hx, y + (big ? 13 : 10), 1, al(Tone.Ice, (big ? .6 : .26) * q)); if (big && h > 0 && h < 24) { const t = new Date(n); t.setHours(h, 0, 0, 0); this.Text(S.hour(t), Role.Label, 12, hx - 30, y + 13, 60, Tone.Faint, .3, 1, 0, { center: true, hot: 0 }); } }
    this.Line(nx, y - 8, nx, y + 8, 1.6, al(Tone.Ice, q), .5, 1, 0, 0, -5); this.Dot(nx, y, 2.6, al(Tone.Ice, q), .3, -6);
  }

  protected Paint() {
    const W = this.W, H = this.H, X0 = this.X0, Items = this.Items, Accent = this.Accent;
    this.Head((this.Heading || S.kinds.today.heading).toUpperCase(), dayText()); const top = 72, bot = H - (this.Own ? 82 : 34), at = this.place();
    const l = this.Line_;
    if (l) {
      const from = ms(l.From), to = ms(l.To), span = (to - from) / HOUR;
      const At = (t: number) => top + (bot - top) * Math.min(1, Math.max(0, (t - from) / HOUR / span));
      const q = this.Show(.05, .7); this.Line(66, top, 66, bot, 1, al(Tone.Ice, .30), 0, q);
      const f0 = new Date(from); f0.setMinutes(0, 0, 0); let first = f0.getTime(); if (first < from) first += HOUR; const step = span > 9 ? 2 : 1;
      for (let h = first, n = 0; h <= to; h += step * HOUR, n++) {
        const hy = At(h); this.Line(60, hy, 66, hy, 1, al(Tone.Ice, .55 * this.Show(.1 + n * .03, .2)));
        this.Text(hourText(h), Role.Label, 12.5, 12, hy - 8, 43, Tone.Faint, .1 + n * .03, 1, 0, { right: true, hot: 0 });
      }
      const now = Date.now(); if (now >= from && now <= to) { const ny = At(now), s = this.Show(.5, .3); this.Line(54, ny, 74, ny, 2, al(Accent, s), .9); this.Dot(66, ny, 4, al(Accent, s), .5); }
      for (let i = 0; i < Items.length; i++) {
        const title = Items[i].Title;
        const m: Mark | null = l.Marks.find(m => has(title, m.Label.replace(/…+$/, '')) || has(m.Label, title)) ?? (l.Marks.length === Items.length ? l.Marks[i] : null); if (!m) continue;
        const c = Items[i].Tone === 'warn' ? Tone.Amber : i === 0 ? Accent : Tone.Ice; const a = At(ms(m.At)); let b = m.Until != null ? At(ms(m.Until)) : a + 4; const d = this.Show(.35 + i * .10, .35); if (b - a < 4) b = a + 4;
        this.Line(66, a, 66, b, 4, al(c, d * (i === 0 ? 1 : .75)), i === 0 ? .5 : .1, d, 0, 0, -2);
        const ry = at[i].y + 13, mid = Math.min(b - 2, Math.max(a + 2, ry)), ex = 84; const lead = this.Show(.45 + i * .10, .3);
        this.Line(69, mid, ex, ry, 1.1, al(c, .55), 0, Mo.Sat(lead * 2)); this.Line(ex, ry, X0 - 7, ry, 1.1, al(c, .55), 0, Mo.Sat(lead * 2 - 1));
      }
    }
    const whole = this.E.Alpha; if (this._gone.length) this.leave(); for (let i = 0; i < Items.length; i++) {
      const it = Items[i]; let y = at[i].y; this.E.Alpha = whole * at[i].a; const d = .40 + i * .11, z = i === 0 ? -22 : 0, wd = W - X0 - 34;
      const tone = it.Tone === 'warn' ? Tone.Amber : it.Tone === 'good' ? Tone.Good : i === 0 ? this.Ink : Tone.Mist;
      if (it.When != null) { this.Text(it.When, Role.Numeral, 15.5, X0, y, wd, tone, d, 1, z); y += 23; }
      y += this.Text(it.Title, Role.Title, i === 0 ? 24 : 17.5, X0, y, wd, Tone.Ice, d + .05, 3, z).H + 4;
      if (it.Note != null) this.Text(it.Note, Role.Body, 15, X0, y, wd, Tone.Mist, d + .10, 2, z);
      if (this.Own) {
        const r = this._rows[i], tx = X0 - 8, tw = W - X0 - 8, free = !this._gone.length, hot = this.Warm('row.' + this.Ids[i], free && this.Hover && this.In(tx, r.Y - 6, tw, r.H + 10)), q = this.Show(d, .3), cx = W - 30, cy = at[i].y + 12; if (free) this.Touches.push({ Id: 'task.done.' + this.Ids[i], X: tx, Y: r.Y - 6, W: tw, H: r.H + 10 });
        this.Arc(cx, cy, 8 + hot, 1.6, 0, 1, al(lerp4(Accent, Tone.Good, hot), q), .4 * hot); if (hot > 0) this.tick(cx, cy, 1, al(Tone.Good, .42 * hot));
      }
    }
    this.E.Alpha = whole; if (this.Own) {
      if (!Items.length && !this._gone.length) { this.Text(IX.live.nothing, Role.Body, 17, 24, 60, W - 48, Tone.Ice, .2, 1); this.day(24, 102, W - 48); }
      const by = at[Items.length].y; this.Button('task.add', IX.live.add, 24, by, (W - 56) / 2, 32, .3); this.Button('open.live:tasks', IX.live.all, 32 + (W - 56) / 2, by, (W - 56) / 2, 32, .34);
    }
  }
}

registerKind('today', ({ E, T }) => new Today(E, T));
