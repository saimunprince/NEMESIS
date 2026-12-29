// Ported from Kinds.cs, class GuidePanel.
// A topic explained: photographs standing in front of the glass, its facts below them under tabs, and one card lit at a
// time, the one the cockpit is talking about and its pointer rests on.
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { Fx } from '../../engine/engine';
import { Role } from '../../engine/words';
import { Cue, Mo, Spring, Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { type Guide, type GuideCard, emptyGuide } from './scene';
import { S } from '../../strings';

const Edge_ = 30, Gap = 12;
type Box = { X: number; Y: number; W: number; H: number };

export class GuidePanel extends Panel {
  get Id() { return 'guide'; } get Name() { return S.kinds.guide.name; }
  G: Guide = emptyGuide(); Tab = 0; Card = -1; Room = 1000; Talking = false;
  private _ph = 0; private _y0 = 0; private _tabs = 0; private _cards = 0; private _since = -9;
  private _tall = new Spring(0, 11, 1); private _lit = new Spring(0, 12, .9); private readonly _at: Box[] = [];
  private get Cards(): GuideCard[] { return this.G.Tabs.length > this.Tab ? this.G.Tabs[this.Tab].Cards : []; }
  protected get Live() { return this.Age - this._since < 1.4 || !this._lit.Still || !this._tall.Still; }
  protected get Thin() { return .72; }
  protected get CloseAt(): [number, number] { return [this.Right ? 24 : this.W - 34, 24]; }

  /** The height of its fullest tab; the window is placed for that one, so it can grow without leaving the screen. */
  Most = 0;
  /** Facts stand two abreast; sentences get the whole width. */
  private Lay(cards: GuideCard[], to: Box[] | null): number {
    let y = 0; const full = this.W - 2 * Edge_, half = (full - Gap) / 2;
    for (let i = 0; i < cards.length;) {
      const two = GuidePanel.Short(cards[i]) && i + 1 < cards.length && GuidePanel.Short(cards[i + 1]); let h = this.Tall(cards[i], two ? half : full); if (two) h = Math.max(h, this.Tall(cards[i + 1], half));
      to?.push({ X: Edge_, Y: y, W: two ? half : full, H: h }); if (two) to?.push({ X: Edge_ + half + Gap, Y: y, W: half, H: h }); y += h + 10; i += two ? 2 : 1;
    }
    return y;
  }
  private static Short(c: GuideCard) { return c.Label.length > 0 && c.Text.length <= 64; }
  private Tall(c: GuideCard, w: number) {
    return GuidePanel.Short(c) ? 25 + this.T.Set(c.Text, Role.Title, 18.5, w - 46, 2).H + 20 : (c.Label.length > 0 ? 25 : 0) + this.T.Set(c.Text, Role.Body, 16, w - 60, 5).H + 20;
  }

  Build() {
    const G = this.G; this.W = 820; const W = this.W; this.Tab = Math.min(Math.max(0, G.Tabs.length - 1), Math.max(0, this.Tab));
    const most = G.Tabs.length === 0 ? 0 : Math.max(...G.Tabs.map(t => this.Lay(t.Cards, null)));
    const head = this.T.Set(G.Title, Role.Display, 36, W - 90, 1).H + (G.Line != null ? 27 : 0), rest = head + 12 + 42 + most + 48;
    this._ph = G.Pictures.length === 0 ? 0 : Math.min(226, Math.max(120, this.Room - rest - 100)); this._y0 = G.Pictures.length === 0 ? 26 : this._ph + 74;
    this._tabs = this._y0 + head + 12; this._cards = this._tabs + 42; this._at.length = 0; this.H = this._cards + this.Lay(this.Cards, this._at) + 40; this.Most = this._cards + most + 40;
    if (this._tall.V < 1) this._tall.Jump(this.H); else this._tall.To = this.H;
  }
  /** The middle of what is being talked about, for the pointer. It stands at the side, so it never covers the words. */
  Spot(): [number, number] {
    const c = this.Card, a = this._at;
    return c >= 0 && c < a.length ? [a[c].X + a[c].W - 24, this._cards + a[c].Y + a[c].H * .42] : this.G.Pictures.length > 0 ? [this.W / 2, this._ph * .55] : [this.W - 120, this._y0 + 18];
  }
  Go(tab: number, card: number) {
    tab = Math.min(Math.max(0, this.G.Tabs.length - 1), Math.max(0, tab)); if (tab !== this.Tab) { this.Tab = tab; this._since = this.Age; }
    this.Card = card; this._at.length = 0; this.H = this._cards + this.Lay(this.Cards, this._at) + 40; this._tall.To = this.H; this._lit.Jump(0); this._lit.To = 1;
  }

  protected Paint() {
    const G = this.G, W = this.W, Accent = this.Accent;
    this._lit.Step(.01 * this.Tick); this._tall.Step(.01 * this.Tick); this.H = this._tall.Still ? this._tall.To : this._tall.V; const swap = this._since < 0 ? 0 : this._since - Cue.Glass + .08;
    const n = G.Pictures.length;
    if (n > 0) {
      const w = n === 1 ? 520 : (W - 2 * Edge_ - (n - 1) * Gap) / n, x0 = n === 1 ? (W - 520) / 2 : Edge_;
      for (let i = 0; i < n; i++) {
        const p = G.Pictures[i], x = x0 + i * (w + Gap), py = -22, q = this.Show(.05 + i * .10, .7); if (q <= 0) continue;
        const pic = this.T.Picture(p.Image, Math.trunc(w), Math.trunc(this._ph), .4); if (!pic) continue; const z = -44 - (i % 2) * 8;
        this.E.Quad(Fx.Image, x, py + (1 - Mo.Out(q)) * 18, w, this._ph, Tone.Ice, [q, .30, 1, 14], [w, this._ph, 18, 0], undefined, pic, z);
        this.Brackets(x - 5, py - 5, w + 10, this._ph + 10, 16, al(Accent, this.Card < 0 && this.Talking ? 1 : .6), this.Show(.25 + i * .1, .4), z - 12);
        const cap = this.Text(p.Line, Role.Label, 12.5, x, py + this._ph + 9, w, Tone.Mist, .35 + i * .1, 2); this.Text(p.Credit, Role.Body, 11, x, py + this._ph + 11 + cap.H, w, Tone.Faint, .4 + i * .1, 2);
      }
    }
    let y = this._y0; y += this.Text(G.Title, Role.Display, 36, Edge_, y, W - 90, Tone.Ice, .15, 1, -26).H; if (G.Line != null) this.Text(G.Line, Role.Title, 16, Edge_, y + 2, W - 90, this.Ink, .25, 1, -16);
    let tx = Edge_; const all = G.Tabs.reduce((s, t) => s + this.T.Set(t.Name, Role.Label, 14, 400, 1).W + 30, 0) + (G.Tabs.length - 1) * 6, sq = Math.min(1, (W - 2 * Edge_) / Math.max(1, all));
    for (let i = 0; i < G.Tabs.length; i++) { const tw = (this.T.Set(G.Tabs[i].Name, Role.Label, 14, 400, 1).W + 30) * sq; this.Button(`tab.${i}`, G.Tabs[i].Name, tx, this._tabs, tw, 31, .3 + i * .04, i === this.Tab); tx += tw + 6 * sq; }
    const Cards = this.Cards;
    for (let i = 0; i < Cards.length && i < this._at.length; i++) {
      const c = Cards[i]; const { X: cx, W: cw, H: ch } = this._at[i]; const cy = this._at[i].Y + this._cards; const d = swap + (this._since < 0 ? .42 : 0) + i * .06; const q = this.Show(d, .4); if (q <= 0) continue;
      const now = i === this.Card && this.Talking, l = now ? this._lit.V : 0, hot = this.Hover && this.In(cx, cy, cw, ch); this.Touches.push({ Id: `card.${i}`, X: cx, Y: cy, W: cw, H: ch }); const z = -4 - 16 * l;
      this.E.Quad(Fx.Glass, cx, cy + (1 - Mo.Out(q)) * 10, cw, ch, Tone.Ice, [Mo.Out(q), 0, .62, 11], [cw, ch, 1, 0], [.08 + .38 * l + (hot ? .14 : 0), .34 + .61 * l, 0, 0], null, z);
      if (l > 0) this.Line(cx + 2, cy + 7, cx + 2, cy + ch - 7, 3, al(Accent, l), .7 * l, l, 0, 0, z - 3);
      let yy = cy + 10; if (c.Label.length > 0) { this.Text(c.Label, Role.Label, 13.5, cx + 16, yy, cw - 60, now ? this.Ink : Tone.Faint, d + .03, 1, z - 1); yy += 23; }
      if (GuidePanel.Short(c)) this.Text(c.Text, Role.Title, 18.5, cx + 16, yy, cw - 46, Tone.Ice, d + .06, 2, z - 1);
      else this.Text(c.Text, Role.Body, 16, cx + 16, yy, cw - 60, al(Tone.Ice, now ? 1 : .88), d + .06, 5, z - 1);
    }
    if (this.Source != null) this.Text(this.Source, Role.Body, 12, Edge_, this.H - 30, W - 60, Tone.Faint, .8, 1);
  }
}

registerKind('guide', ({ E, T }) => new GuidePanel(E, T));
