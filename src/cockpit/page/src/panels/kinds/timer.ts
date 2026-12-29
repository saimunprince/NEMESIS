// A timer: pick a length, and what is left of it runs round the resting eye. It counts by the clock, so it stays right while
// the computer sleeps or the cockpit restarts.
import { Role } from '../../engine/words';
import { Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { TAU } from '../../engine/math';
import { Panel } from '../panel';
import { IX } from '../../interact/strings';
import { S } from '../../strings';

const Key = 'cockpit.timer';
/** The one timer. `end` is when it rings (ms since 1970); paused, `left` holds what remains. */
export class Timer {
  end = 0; left = 0; total = 0;
  constructor() { try { const o = JSON.parse(localStorage.getItem(Key) ?? 'null'); if (o && [o.end, o.left, o.total].every(Number.isFinite)) { this.end = o.end; this.left = o.left; this.total = o.total; } } catch { /* none */ } }
  private save() { try { localStorage.setItem(Key, JSON.stringify({ end: this.end, left: this.left, total: this.total })); } catch { /* not kept */ } }
  get Running() { return this.end > 0; } get Paused() { return this.left > 0; } get On() { return this.Running || this.Paused; }
  get Left() { return this.Running ? Math.max(0, this.end - Date.now()) : this.left; }
  /** 1 at the start, 0 when it rings. */
  get Part() { return this.total > 0 ? Math.min(1, this.Left / this.total) : 0; }
  start(minutes: number) { this.total = minutes * 60000; this.left = 0; this.end = Date.now() + this.total; this.save(); }
  pause() { if (this.Running) { this.left = Math.max(1, this.Left); this.end = 0; } else if (this.Paused) { this.end = Date.now() + this.left; this.left = 0; } this.save(); }
  more(minutes: number) { const ms = minutes * 60000; if (this.Running) this.end += ms; else if (this.Paused) this.left += ms; else return; this.total = Math.max(this.total, this.Left); this.save(); }
  stop() { this.end = this.left = this.total = 0; this.save(); }
  /** How many minutes it was, once, when it has just run out. */
  rang() { if (!this.Running || Date.now() < this.end) return 0; const m = Math.max(1, Math.round(this.total / 60000)); this.stop(); return m; }
  static text(ms: number) { const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, z = (n: number) => String(n).padStart(2, '0'); return h > 0 ? `${h}:${z(m)}:${z(s % 60)}` : `${m}:${z(s % 60)}`; }
}

export class TimerPanel extends Panel {
  get Id() { return 'timer'; } get Name() { return IX.timer.name; }
  Done = false; Clock_!: Timer;
  Build() { this.W = 360; this.H = 218; }
  protected Paint() {
    const W = this.W, t = this.Clock_, X = IX.timer, on = t.On; this.Head(X.name); const cx = 84, cy = 104, r = 44, q = this.Show(.1, .5);
    this.Arc(cx, cy, r, 5, 0, 1, al(this.Accent, .22 * q)); this.Arc(cx, cy, r + 9, 5, 0, 1, al(this.Accent, .45 * q), 0, 0, 60);
    if (on) { const p = t.Part, c = p < .1 ? Tone.Amber : this.Ink; this.Arc(cx, cy, r, 5, 0, Math.max(.002, p) * q, al(c, q), .5); const a = p * TAU; this.Dot(cx + Math.sin(a) * r, cy - Math.cos(a) * r, 4, al(Tone.Ice, q), .5, -4); }
    this.Text('\uE916', Role.Icon, 24, cx - 20, cy - 13, 40, this.Done ? Tone.Amber : Tone.Ice, .1, 1, -4, { center: true, hot: 0 });
    this.Text(on ? Timer.text(t.Left) : this.Done ? X.done : X.pick, on ? Role.Numeral : Role.Title, on ? 42 : 20, 158, on ? 66 : 82, W - 176, this.Done ? Tone.Amber : Tone.Ice, 0, 2, 0, { hot: 0 });
    if (on) this.Text(t.Paused ? X.paused : X.ends(S.clock(new Date(t.end))), Role.Label, 14, 158, 122, W - 176, Tone.Mist, 0, 1, 0, { hot: 0 });
    const B: [string, string][] = on ? [['timer.pause', t.Paused ? X.go : X.pause], ['timer.more', X.more], ['timer.stop', X.stop]] : [5, 15, 25, 50].map(m => [`timer.${m}`, X.min(m)] as [string, string]);
    const w = (W - 40 - (B.length - 1) * 8) / B.length; B.forEach(([id, s], i) => this.Button(id, s, 20 + i * (w + 8), 168, w, 32, .15 + i * .05));
  }
}
