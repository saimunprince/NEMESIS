// A place kept free for one of the core's own full pages. The cockpit draws the frame, the title and the close button; the app
// puts its own window exactly over the hole (App.TellPage says where it is). Until then, and without the app, words stand there.
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { Role } from '../../engine/words';
import { Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { BX } from '../../bridge/strings';

export class PagePanel extends Panel {
  get Id() { return 'page'; } get Kind() { return 'page'; } get Name() { return this.Title; }
  Page = ''; Title = ''; Say = ''; Bad = false; Size = { w: 900, h: 600 };
  /** A question stands over the page: its words would show through the glass. */
  Under = false;
  static readonly Least = 560;
  /** Where the app's window stands, when the system and not the cockpit chose that (COSMIC). */
  Seat: { x: number; y: number } | null = null;
  Fit(w: number, h: number) { w = Math.floor(w); h = Math.floor(h); if (w === this.Size.w && h === this.Size.h) return; this.Size = { w, h }; this.Build(); }
  Build() { this.W = this.Size.w; this.H = this.Size.h; }
  /** The free place, in the panel's own pixels. */
  get Hole() { return { x: 16, y: 58, w: this.W - 32, h: this.H - 74 }; }
  protected Paint() {
    this.Head(this.Title.toUpperCase()); const h = this.Hole, q = this.Show(.1, .5), c = al(this.Edge(this.Accent), .7 * q), a = 26;
    for (const [x, y, sx, sy] of [[h.x, h.y, 1, 1], [h.x + h.w, h.y, -1, 1], [h.x, h.y + h.h, 1, -1], [h.x + h.w, h.y + h.h, -1, -1]]) { this.Line(x, y, x + a * sx, y, 1.8, c, .3); this.Line(x, y, x, y + a * sy, 1.8, c, .3); }
    if (!this.Under) this.Text(this.Say || BX.opening, Role.Title, 19, h.x + 40, h.y + h.h / 2 - 14, h.w - 80, this.Bad ? Tone.Amber : Tone.Mist, .2, 2, 0, { center: true, hot: 0 });
  }
}
registerKind('page', c => new PagePanel(c.E, c.T));
