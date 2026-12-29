// Ported from Kinds.cs, class Steps.
// What the cockpit is doing on the computer, one honest step at a time.
import { Role } from '../../engine/words';
import { Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { Panel } from '../panel';
import { registerKind } from '../registry';

import { S } from '../../strings';

const words = S.kinds.steps;

export class Steps extends Panel {
  get Id() { return 'steps'; }
  get Name() { return words.name; }
  Title = ''; Items: string[] = []; At = 0;
  /** "working", "done", "failed" or "stopped". */
  State = 'working';
  protected override get Live() { return this.At < this.Items.length && this.State === 'working'; }

  Build() { this.W = 372; this.H = 62 + this.T.Set(this.Title, Role.Title, 20, this.W - 70, 2).H + 14 + this.Items.length * 34 + 14; }

  protected Paint() {
    const W = this.W, Items = this.Items, At = this.At, Accent = this.Accent;
    const halt = this.State === 'failed' || this.State === 'stopped';
    this.Head(this.State === 'done' ? words.done : this.State === 'failed' ? words.failed : this.State === 'stopped' ? words.stopped : this.Demo ? words.demo : words.working);
    const x = this.Right ? 28 : 34; let y = 46; y += this.Text(this.Title, Role.Title, 20, x, y, W - 70, Tone.Ice, .1, 2, -16).H + 22;
    for (let i = 0; i < Items.length; i++, y += 34) {
      const q = this.Show(.2 + i * .07, .3), cx = x + 9, done = i < At, now = i === At;
      if (i > 0) this.Line(cx, y - 23, cx, y - 9, 1.2, al(i <= At ? Tone.Good : al(Tone.Ice, .35), q));
      if (done) this.Dot(cx, y, 5, al(Tone.Good, q));
      else if (now && halt) { this.Arc(cx, y, 7, 2, 0, 1, al(Tone.Amber, q), .4); this.Dot(cx, y, 2.6, al(Tone.Amber, q)); }
      else if (now) { this.Arc(cx, y, 7, 2, (this.A * .9) % 1, .62, al(Accent, q), .5, 1); this.Dot(cx, y, 2.4, al(Tone.Ice, q)); }
      else this.Arc(cx, y, 6, 1.2, 0, 1, al(Tone.Ice, .4 * q));
      this.Text(Items[i], Role.Body, 16.5, x + 32, y - 12, W - 100, now ? halt ? Tone.Amber : Tone.Ice : done ? Tone.Mist : Tone.Faint, .22 + i * .07, 1);
    }
  }
}

registerKind('steps', ({ E, T }) => new Steps(E, T));
