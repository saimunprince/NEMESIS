// The World card: where it is day and night now, this PC's own city, and the time in three others. Everything is worked out
// here from the clock; no map service is asked and no place leaves this computer.
import { Fx } from '../engine/engine';
import { Role } from '../engine/words';
import { Mo, Tone } from '../engine/motion';
import { al } from '../engine/math';
import { Panel } from '../panels/panel';
import { S } from '../strings';
import { getLang } from '../i18n';
import { Gap, MapH, earth } from './earth';
import { North, Shape, South, chosen, light, place, sun } from './land';

export class WorldPanel extends Panel {
  get Id() { return 'world'; } get Name() { return S.panel.world; }
  /** The backend has a World page of its own: the map leads there. */
  Page = false; /** On a low screen each city has one line. */ Small = false; private readonly cities = chosen(); private map: WebGLTexture | null = null; private asked = false; private gone = false; private mapAt = 0; private clocks = new Map<string, Intl.DateTimeFormat>();
  Build() { this.W = this.Col || 440; this.H = 50 + Math.round((this.W - 40) * Shape) + (this.Small ? 30 : 62); }
  /** What is owed to the graphics card when the card goes. */
  Free() { this.gone = true; if (this.map) this.E.deleteTexture(this.map); this.map = null; }
  private async Fetch() { this.asked = true; try { const c = await earth(); if (this.gone) return; this.map = this.E.texture(c); this.mapAt = performance.now(); } catch (e) { console.warn('world', e); } }
  private time(zone: string, now: number) { const bn = getLang() === 'bn', k = zone + bn; let f = this.clocks.get(k); if (!f) this.clocks.set(k, f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true })); return f.format(now); }
  protected Paint() {
    const now = Date.now(), x = 20, y = 50, w = this.W - 40, h = Math.round(w * Shape), q = this.Show(.08, .7), E = this.E, s = sun(now), rad = Math.PI / 180, half = MapH / (MapH * 2 + Gap); if (!this.asked) void this.Fetch();
    this.Head(S.head.world, S.utc(new Date(now).toISOString().slice(11, 16))); if (this.Page) this.Way('go.world', x - 6, y - 4, w + 12, h + 8, q);
    if (this.map) { const up = this.Still ? 1 : Mo.Out(Math.min(1, (performance.now() - this.mapAt) / 900)); E.Quad(Fx.Earth, x, y, w, h, al(Tone.Ice, 1), [Math.min(q, up), s.lat * rad, s.lon * rad, this.Still ? 0 : now / 900 % 1000], [w, h, North, South], [half, 1 - half, 0, 0], this.map, -1); }
    for (const lat of [60, 30, 0, -30]) { const py = y + place(lat, 0)[1] * h; this.Line(x, py, x + w, py, 1, al(this.Accent, (lat ? .07 : .15) * q), 0, q, lat ? 0 : 6); } for (let lon = -120; lon <= 120; lon += 60) { const px = x + place(0, lon)[0] * w; this.Line(px, y, px, y + h, 1, al(this.Accent, .07 * q), 0, q); }
    { const [sx, sy] = place(s.lat, s.lon), px = x + sx * w, py = y + sy * h; this.Dot(px, py, 2.4, al(Tone.Amber, q), .5, -4); this.Arc(px, py, 6, 1, 0, 1, al(Tone.Amber, .55 * q), .15, 0, 0, -4); }
    const lx0 = x + 10, cw = (w - 14) / this.cities.length, my = y + h + (this.Small ? 5 : 12), over = this.Hover ? this.cities.findIndex((c, i) => { const [a, b] = place(c.lat, c.lon); return Math.hypot(this.Mouse.x - x - a * w, this.Mouse.y - y - b * h) < 11 || this.In(lx0 + i * cw, my - 4, cw, this.Small ? 24 : 48); }) : -1, bn = getLang() === 'bn';
    this.cities.forEach((c, i) => {
      const [a, b] = place(c.lat, c.lon), px = x + a * w, py = y + b * h, hot = i === over, home = i === 0, col = home ? Tone.Good : Tone.Ice, d = .3 + i * .06, k = this.Show(d, .4), beat = home && !this.Still ? (now / 2200) % 1 : .35;
      this.Dot(px, py, hot ? 3 : 1.8, al(col, k), hot ? .6 : .2, -5); this.Arc(px, py, 4 + (home ? beat * 9 : hot ? 5 : 1.5), 1, 0, 1, al(col, (home ? 1 - beat : .6) * k), .2, 0, 0, -5);
      const tx = lx0 + i * cw, day = light(c.lat, c.lon, s) > -.01, name = bn ? c.bn : c.en; if (i) this.Line(tx - 4, my + 2, tx - 4, my + (this.Small ? 14 : 36), 1, al(this.Accent, .25 * k));
      if (day) this.Dot(tx + 7, my + 8, 3.6, al(Tone.Amber, k), .3, -3); else { this.Dot(tx + 7, my + 8, 4, al(this.Ink, .95 * k), 0, -3); this.Dot(tx + 9.6, my + 6.6, 3.5, al(Tone.Black, k), 0, -4); }   // sun or moon
      if (this.Small) { const t = `${name} ${this.time(c.zone, now).replace(/ [AP]M/, '')}`, fit = Math.min(1, Math.max(.76, (cw - 22) / Math.max(1, this.T.Set(t, Role.Label, 12.5, 300, 1).W))); this.Text(t, Role.Label, 12.5 * fit, tx + 16, my, cw - 17, home ? Tone.Good : Tone.Ice, d, 1, hot ? -5 : -2, { hot: 0 }); }
      else { this.Text(name, Role.Label, 12.5, tx + 16, my, cw - 24, hot ? Tone.Ice : Tone.Mist, d, 1, hot ? -5 : -2, { hot: 0 }); this.Text(this.time(c.zone, now), Role.Numeral, 15.5, tx + 2, my + 19, cw - 8, home ? Tone.Good : Tone.Ice, d + .04, 1, hot ? -5 : -2, { hot: 0 }); }
      if (hot) { const lw = this.T.Set(name, Role.Label, 13, 160, 1).W, lx = px + 12 + lw > x + w ? px - 12 - lw : px + 12; this.Text(name, Role.Label, 13, lx, py - 9, 164, Tone.Ice, 0, 1, -8, { hot: 0 }); }
    });
  }
}
