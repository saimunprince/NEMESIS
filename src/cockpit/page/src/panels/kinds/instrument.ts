// Ported from Kinds.cs, class Instrument (registered as "system").
// Real readings from this PC, as three concentric scales. There is no panel; the instrument is the window.
import { Fx } from '../../engine/engine';
import { Role } from '../../engine/words';
import { Mo, Spring, Tone } from '../../engine/motion';
import { type V4, al, lerp4, withW } from '../../engine/math';
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { Pal } from '../../theme/theme';

import { S } from '../../strings';

const words = S.kinds.system;
const Z4: V4 = [0, 0, 0, 0];

export class Instrument extends Panel {
  get Id() { return 'system'; }
  get Name() { return words.name; }
  Cpu = new Spring(0, 4, 1); Ram = new Spring(0, 4, 1); Gpu = new Spring(0, 4, 1);
  RamText = ''; GpuText = '';
  /** GPU temperature as Sense.Read() writes it, for example "62°", or "–" when there is no reading. */
  Heat = '';
  protected override get Live() { return !(this.Cpu.Still && this.Ram.Still && this.Gpu.Still); }
  protected override get AlwaysClose() { return true; }
  protected override get CloseAt(): [number, number] { return [this.W - 18, 28]; }

  /** App.cs senses loop (every third tick, ~1.35 s, while "system" is open): Cpu/Ram/Gpu.To = reading (0..1), Heat = text. */
  Feed(r: { cpu: number; ram: number; gpu: number; heat: string }) { this.Cpu.To = r.cpu; this.Ram.To = r.ram; this.Gpu.To = r.gpu; this.Heat = r.heat; }

  Build() { this.W = 372; this.H = 208; this.Framed = false; }

  protected Paint() {
    const E = this.E, Accent = this.Accent, Ink = this.Ink, Dense = this.Dense, R = this.Right;
    this.Cpu.Step(.01 * this.Tick); this.Ram.Step(.01 * this.Tick); this.Gpu.Step(.01 * this.Tick);
    const cx = R ? this.W - 104 : 104, cy = 104; const q = this.Show(-.4, .5);
    E.Quad(Fx.Disc, cx - 104, cy - 104, 208, 208, al(lerp4(Pal.Instrument, [.235, .020, .038, 1], E.Crimson * .92), Dense * q), [102, 0, 0, 0], [208, 0, 0, 0], Z4, null, 14);
    this.Arc(cx, cy, 101, 1.8, 0, Mo.Out(q), al(Accent, q), .30);
    this.Arc(cx, cy, 96, 4, .55, .40, al(Ink, .55 * q), 0, 0, 100);
    const a: [string, Spring, string, number][] = [
      [words.cpu, this.Cpu, `${Math.round(this.Cpu.V * 100)}%`, 86],
      [words.gpu, this.Gpu, `${Math.round(this.Gpu.V * 100)}%`, 70],
      [words.ram, this.Ram, `${Math.round(this.Ram.V * 100)}%`, 54],
    ];
    const tx = R ? 0 : 222;
    E.Quad(Fx.Glass, tx - (R ? 0 : 12), 12, 162, 184, Tone.Ice, [this.Show(-.2, .4), R ? 1 : 0, Dense, 20], [162, 184, .5, 0], Z4, null, 16);
    for (let i = 0; i < 3; i++) {
      const [n, v, x, r] = a[i]; const c = v.V > .88 ? Tone.Amber : i === 0 ? Ink : al(Tone.Ice, i === 1 ? .95 : .70); const d = this.Show(i * .1, .7);
      this.Arc(cx, cy, r, 1, -.375, .75, al(Tone.Ice, .28 * d), 0, 0, i === 0 ? 80 : 0);
      this.Arc(cx, cy, r, 5, -.375, .75 * Math.max(.004, v.V * Mo.Out(d)), al(c, d), .35);
      const y = 24 + i * 56, lx = tx + (R ? 14 : 8);
      this.Text(n, Role.Label, 13.5, lx, y, 130, Tone.Mist, .1 + i * .08, 1);
      this.Text(x, Role.Numeral, 25, lx, y + 16, 130, withW(c, 1), .15 + i * .08, 1, -10, { hot: 0 });
    }
    this.Text(this.Heat, Role.Numeral, 22, cx - 50, cy - 18, 100, Tone.Ice, .3, 1, -14, { center: true, hot: 0 });
    this.Text(words.heat, Role.Label, 12, cx - 50, cy + 10, 100, Tone.Faint, .35, 1, -14, { center: true });
  }
}

registerKind('system', ({ E, T }) => new Instrument(E, T));
