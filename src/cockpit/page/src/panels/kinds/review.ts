// Ported from Kinds.cs, class Review.
// The reviewer's controls. Part of this prototype only.
// C# takes `Func<string, bool> on` (whether a control is lit); here that is KindContext.lit. Pressed buttons go back
// through Acted (App.Act) by their id, as every Button does. The sound names come from KindContext.sounds() (C#: _s.Names).
import { Inside } from '../../inside';
import { ACCENT_CHOICES, ACCENTS as COLOURS, type AccentName } from '../../theme/theme';
import { type Engine, Fx } from '../../engine/engine';
import { type Words, Role } from '../../engine/words';
import { Mo, Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { S } from '../../strings';
import { getLang, getName } from '../../i18n';
import { textSize } from '../../prefs';
import { IX } from '../../interact/strings';

interface Group { Group: string; B: [string, string][]; Cols: number }

const words = S.kinds.review;
/** The accent choices and the reading sizes the Controls panel offers (the same as the settings page's Appearance). */
const ACCENTS: string[] = ACCENT_CHOICES;
const TABS = ['windows', 'look', 'sound', 'system'] as const; type Tab = typeof TABS[number];
const Row = 38, Head = 26, Top = 100;

export class Review extends Panel {
  get Id() { return 'review'; }
  get Name() { return words.name; }
  Sounds: string[] = []; Playing = '';
  /** The tab stays as it was left, also after the panel was closed. */
  private static tab: Tab = 'windows'; private at = 0; private since = -9;

  constructor(E: Engine, T: Words, private readonly on: (id: string) => boolean, private readonly windows: () => [string, string][], private readonly narrow: () => boolean = () => false) { super(E, T); this.at = TABS.indexOf(Review.tab); }
  protected override get Live() { return this.Age - this.since < .6; }
  Go(tab: string) { if (!TABS.includes(tab as Tab) || tab === Review.tab) return; Review.tab = tab as Tab; this.since = this.Age; }

  private groups(tab: Tab): Group[] {
    const deep = this.E.Original ? words.deepFocus : words.deepLook;
    switch (tab) {
      case 'windows': return [
        { Group: IX.live.group, B: [...this.windows().filter(([id]) => id !== 'live:layouts').slice(0, 24).map(([id, n]) => ['show.' + id, n] as [string, string]), ['show.world', IX.open.world], ['show.timer', IX.open.timer]], Cols: 4 },
        { Group: words.show, B: [['show.today', words.today], ...(Inside ? [] : [['show.knowledge', words.knowledge], ['show.steps', words.task], ['show.research', words.research], ['show.system', words.system]] as [string, string][]), ['clear', this.on('homes') ? words.closeAll : words.showAll]], Cols: 4 },
        { Group: words.arrange, B: [['show.live:layouts', words.layouts], ['side', words.side], ['layout.reset', words.reset], ...(this.on('screens') ? [['screen.follow', words.follow], ['screen.next', words.next]] as [string, string][] : [])], Cols: 3 }];
      case 'look': return [
        { Group: words.accent, B: ACCENTS.map(a => ['theme.' + a, words.accents[a]] as [string, string]), Cols: 4 },
        { Group: words.typography, B: [...(Inside ? [['type.3', getName()] as [string, string]] : []), ['type.0', words.type0], ['type.1', words.type1], ['type.2', words.type2]], Cols: 3 },
        { Group: words.reach, B: [['size.next', words.size(textSize())], ['contrast', words.contrast], ...(Inside ? [] : [['holo', words.holo]] as [string, string][]), ['era', '2077'], ['dim', words.dim], ['still', words.still], ...(Inside ? [] : [['lang.' + (getLang() === 'bn' ? 'en' : 'bn'), words.language]] as [string, string][])], Cols: 3 }];
      case 'sound': return [
        { Group: words.sounds, B: [['mute', words.mute], ...this.Sounds.map(s => ['sound.' + s, s === 'advanced' ? deep : s === 'shift' ? words.deepen : words.soundNames[s] ?? s.charAt(0).toUpperCase() + s.slice(1)] as [string, string])], Cols: 4 }];
      case 'system': return [
        { Group: words.states, B: [['boot', words.startup], ...(Inside ? [] : [['listen', words.listening], ['speak', words.speaking], ['work', words.working]] as [string, string][]), ['deep', deep]], Cols: 3 },
        { Group: words.voice, B: [['wake', words.wake], ...(this.on('hold.can') ? [['hold', words.hold] as [string, string]] : []), ['settings', words.settings], ...(this.on('classic.can') ? [['classic', IX.classic] as [string, string]] : []), ...(Inside ? [] : [['exit', words.exit]] as [string, string][])], Cols: 3 }];
    }
  }
  private static high(g: Group[]) { return g.reduce((y, g) => y + Head + Math.ceil(g.B.length / g.Cols) * Row + 10, 0); }

  /** As high as its longest tab, so the panel keeps its size while the tabs change. */
  Build() { this.W = this.narrow() ? 500 : 560; this.H = Top + Math.max(...TABS.map(t => Review.high(this.groups(t)))) + 10; }

  protected Paint() {
    this.Head(words.name.toUpperCase()); const E = this.E, x = 24, w = this.W - 48, tw = w / TABS.length, q = this.Show(.05, .5), here = TABS.indexOf(Review.tab);
    this.at = this.Still || Math.abs(here - this.at) < .004 ? here : this.at + (here - this.at) * (1 - Math.pow(.8, this.Tick));
    TABS.forEach((t, i) => {
      const tx = x + i * tw, hot = this.Hover && this.In(tx, 52, tw, 34), on = i === here; this.Touches.push({ Id: 'ctl.' + t, X: tx, Y: 52, W: tw, H: 34 }); this._heard?.push(words.tabs[t]);
      if (hot && !on) E.Quad(Fx.Glass, tx + 2, 52, tw - 4, 31, Tone.Ice, [q, 0, .5, 7], [tw - 4, 31, 1, 0], [.22, .4, 0, 0], null, -1); this.Text(words.tabs[t], Role.Label, 15, tx + 4, 58, tw - 8, on ? Tone.Ice : hot ? Tone.Mist : Tone.Faint, .05 + i * .03, 1, on ? -7 : -2, { center: true, hot: 0 });
    });
    this.Line(x, 86, x + w, 86, 1, al(this.Accent, .28 * q), 0, q); this.Line(x + this.at * tw + 6, 86, x + (this.at + 1) * tw - 6, 86, 2.4, al(this.Ink, q), .5, 1, 0, 0, -4);
    const new_ = this.Still ? 1 : Mo.Sat((this.Age - this.since) / .28), was = E.Alpha; E.Alpha = was * new_; let y = Top + (1 - Mo.Out(new_)) * 10, n = 0;
    for (const g of this.groups(Review.tab)) {
      this.Text(g.Group, Role.Label, 13.5, x, y + 3, w, Tone.Faint, .08 + n * .05, 1, -1, { hot: 0 }); y += Head; const gap = 8, bw = (w - gap * (g.Cols - 1)) / g.Cols;
      g.B.forEach(([id, label], i) => {
        const a = E.Alpha, bx = x + i % g.Cols * (bw + gap), by = y + Math.floor(i / g.Cols) * Row; if (id === 'wake' && !this.on('online')) E.Alpha = a * .42;
        const c = id.startsWith('theme.') ? id === 'theme.time' ? null : COLOURS[id.slice(6) as AccentName] : undefined;
        this.Button(id, label, bx, by, bw, 31, .1 + n * .05 + i * .012, this.on(id), c ? [c[0], c[1], c[2], 1] : null); E.Alpha = a;
      });
      y += Math.ceil(g.B.length / g.Cols) * Row + 10; n++;
    }
    E.Alpha = was;
  }
}

registerKind('review', ({ E, T, lit, sounds, windows, narrow }) => { const p = new Review(E, T, lit, windows, narrow); p.Sounds = sounds(); p.Build(); return p; });
