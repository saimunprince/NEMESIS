// Ported from Kinds.cs, class Research.
// Where an answer came from: sources at different distances, each joined to the claim it supports or failed to.
import { Fx } from '../../engine/engine';
import { Role } from '../../engine/words';
import { Mo, Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { S } from '../../strings';

/** One source: who said it, what it says, and whether it holds up. C#: (string Name, string Says, bool Holds). */
export interface ResearchSource { Name: string; Says: string; Holds: boolean }

const words = S.kinds.research;

export class Research extends Panel {
  get Id() { return 'research'; }
  get Name() { return words.name; }
  Question = ''; Finding = ''; From: ResearchSource[] = [];
  protected get AlwaysClose() { return true; }
  private _fy = 0;
  protected get CloseAt(): [number, number] { return [this.W - 42, this._fy + 23]; }

  Build() { this.W = 690; this.H = 96 * this.From.length + 34; this.Framed = false; }

  protected Paint() {
    const E = this.E, From = this.From, H = this.H;
    const fx = 322, fw = 350, fh = 92 + this.T.Set(this.Finding, Role.Title, 19, fw - 56, 7).H + 22, fy = this._fy = Math.max(6, (H - fh) / 2);
    for (let i = 0; i < From.length; i++) {
      const { Name: n, Says: s, Holds: ok } = From[i];
      const y = 12 + i * 96, x = i % 2 === 0 ? 0 : 22, z = [40, -10, 60, 10][i % 4], d = i * .12, q = this.Show(d - .4, .45); const c = ok ? this.Ink : Tone.Amber;
      E.Quad(Fx.Glass, x, y, 248, 80, Tone.Ice, [Mo.Out(q), 0, this.Dense, 14], [248, 80, .85, 1 - q], undefined, null, z);
      this.Line(x - 4, y, x - 4, y + 80, 1.8, al(c, q), .3, q, 0, 0, z - 4);
      this.Line(x - 8, y + 28, x - 8, y + 52, 3.6, al(c, q), .3, 1, 0, 0, z - 4);
      this.Text(n, Role.Label, 14, x + 14, y + 8, 222, c, d, 1, z - 2); this.Text(s, Role.Body, 14.5, x + 14, y + 29, 222, ok ? Tone.Ice : Tone.Mist, d + .05, 2, z - 2);
      const l = this.Show(.35 + d, .35); const my = y + 40, ty = fy + fh / 2 + (i - (From.length - 1) / 2) * 16;
      this.Line(x + 248, my, 286, my, 1.3, al(c, .8), .12, Mo.Sat(l * 3), ok ? 0 : 8, 0, 0);
      this.Line(286, my, 304, ty, 1.3, al(c, .8), .12, Mo.Sat(l * 3 - 1), ok ? 0 : 8, 0, 0);
      this.Line(304, ty, ok ? fx : fx - 10, ty, 1.3, al(c, .8), .12, Mo.Sat(l * 3 - 2), ok ? 0 : 8, 0, 0);
      if (!ok && l >= 1) { this.Line(fx - 14, ty - 4, fx - 6, ty + 4, 1.6, c); this.Line(fx - 14, ty + 4, fx - 6, ty - 4, 1.6, c); }
    }
    const f = this.Show(.45, .5);
    E.Quad(Fx.Glass, fx, fy, fw, fh, Tone.Ice, [Mo.Out(f), 0, Math.min(.94, this.Dense + .05), 24], [fw, fh, .8, 1 - f], undefined, null, -34);
    this.Line(fx - 6, fy, fx - 6, fy + fh, 1.8, al(this.Accent, f), .4, f, 0, 0, -41);
    this.Line(fx - 10, fy + fh / 2 - 22, fx - 10, fy + fh / 2 + 22, 4, al(this.Ink, f), .35, 1, 0, 0, -41);
    this.Text(this.Question, Role.Label, 14.5, fx + 22, fy + 14, fw - (this.Demo ? 176 : 70), Tone.Mist, .6, 2, -36);
    if (this.Demo) this.Text(S.demoData, Role.Label, 13.5, fx + fw - 172, fy + 14, 110, Tone.Amber, .65, 1, -36, { right: true });
    this.Text(this.Finding, Role.Title, 19, fx + 22, fy + 58, fw - 56, Tone.Ice, .7, 7, -44);
    const good = From.filter(x => x.Holds).length;
    this.Text(words.agree(good, From.length), Role.Body, 14, fx + 22, fy + fh - 32, fw - 50, Tone.Good, .85, 1, -36);
  }
}

registerKind('research', ({ E, T }) => new Research(E, T));
