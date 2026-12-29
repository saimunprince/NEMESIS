// Ported from Kinds.cs, class Knowledge.
// A person, place or thing. The picture stands in front of the glass and breaks its outline.
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { Fx } from '../../engine/engine';
import { Role } from '../../engine/words';
import { Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { S } from '../../strings';
import type { FactItem } from './scene';

const PH = 316;

export class Knowledge extends Panel {
  get Id() { return 'knowledge'; } get Name() { return S.kinds.knowledge.name; }
  Title = ''; Line_ = ''; Body = ''; Image: string | null = null; Credit: string | null = null; Facts: FactItem[] = [];
  private _y0 = 0;

  Build() {
    const T = this.T; this.W = 424; const W = this.W; this._y0 = this.Image != null ? PH - 46 : 54;
    let y = this._y0 + T.Set(this.Title, Role.Display, this.Size, W - 60, 2).H + 6;
    if (this.Line_.length > 0) y += T.Set(this.Line_, Role.Title, 16.5, W - 70, 2).H + 14;
    for (const f of this.Facts) y += Math.max(24, T.Set(f.Value, Role.Body, 16, W - 178, 2).H + 5);
    if (this.Body.length > 0) y += T.Set(this.Body, Role.Body, 16, W - 70, 8).H + 16;
    this.H = y + 58;
  }
  private get Size() { return this.Title.length > 22 ? 28 : this.Title.length > 15 ? 34 : 40; }
  protected get Thin() { return .80; }

  protected Paint() {
    const W = this.W, H = this.H, x = this.Right ? 26 : 34, q = this.Show(0, .8);
    const pic = this.Image != null ? this.T.Picture(this.Image, 392, PH) : null;
    if (this.Image != null && pic) {
      const px = this.Right ? -18 : W - 392 + 18, py = -26;
      this.E.Quad(Fx.Image, px, py, 392, PH, Tone.Ice, [q, .34, 1, 14], [392, PH, 24, 0], undefined, pic, -46);
      const c = al(Tone.Ice, .9); this.Brackets(px - 9, py - 9, 392 + 18, PH - 30, 20, c, this.Show(.25, .4), -62);
      if (this.Demo) this.Text(S.demoData, Role.Label, 13.5, px + 20, py + 8, 120, Tone.Amber, .4, 1, -64);
    }
    else this.Head(this.Source?.startsWith('Weather') ? S.kinds.knowledge.weather : S.kinds.knowledge.head);
    let y = this._y0; y += this.Text(this.Title, Role.Display, this.Size, x, y, W - 60, Tone.Ice, .30, 2, this.Image != null ? -70 : -16).H + 6;
    if (this.Line_.length > 0) y += this.Text(this.Line_, Role.Title, 16.5, x, y, W - 70, this.Ink, .42, 2, -30).H + 14;
    for (let i = 0; i < this.Facts.length; i++) {
      const d = .50 + i * .07; this.Text(this.Facts[i].Label, Role.Label, 14, x, y + 1, 104, Tone.Faint, d, 2);
      const b = this.Text(this.Facts[i].Value, Role.Body, 16, x + 112, y, W - 178, Tone.Ice, d + .04, 2); y += Math.max(24, b.H + 5);
    }
    if (this.Body.length > 0) { y += 6; y += this.Text(this.Body, Role.Body, 16, x, y, W - 70, al(Tone.Ice, .92), .62, 8).H + 10; }
    this.Text([this.Source, this.Image != null ? this.Credit : null].filter(s => s != null && s.trim().length > 0).join('.  '), Role.Body, 12.5, x, H - 44, W - 60, Tone.Faint, .9, 2);
  }
}

registerKind('knowledge', ({ E, T }) => new Knowledge(E, T));
