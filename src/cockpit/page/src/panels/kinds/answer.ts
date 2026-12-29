// Ported from Kinds.cs, class Answer.
// A longer answer, set for reading from a distance.
import { Role } from '../../engine/words';
import { Tone } from '../../engine/motion';
import { al } from '../../engine/math';
import { Panel } from '../panel';
import { registerKind } from '../registry';
import type { Scene, Headline, Notice } from './scene';

import { S } from '../../strings';

const words = S.kinds.answer;

export class Answer extends Panel {
  get Id() { return 'answer'; }
  get Name() { return words.name; }
  Title = ''; Body = '';
  /** "normal" or "warn": a warning title is set in amber. */
  Tone_ = 'normal';

  Build() {
    const T = this.T; this.W = 480;
    this.H = 48 + (this.Title.length > 0 ? T.Set(this.Title, Role.Title, 23, this.W - 74, 4).H + 12 : 0) + (this.Body.length > 0 ? T.Set(this.Body, Role.Body, 17, this.W - 74, 24).H + 8 : 0) + (this.Source != null ? 40 : 24);
  }

  protected Paint() {
    const W = this.W, H = this.H;
    this.Head(words.head); const x = this.Right ? 28 : 34; let y = 48;
    if (this.Title.length > 0) y += this.Text(this.Title, Role.Title, 23, x, y, W - 74, this.Tone_ === 'warn' ? Tone.Amber : Tone.Ice, .1, 4, -18).H + 12;
    if (this.Body.length > 0) this.Text(this.Body, Role.Body, 17, x, y, W - 74, al(Tone.Ice, .93), .25, 24, 0, { hot: .5 });
    if (this.Source != null) this.Text(this.Source, Role.Body, 12.5, x, H - 32, W - 60, Tone.Faint, .6, 1);
  }
}

/**
 * The tail of Acts.cs Show(Scene): what an Answer window gets from a scene that has no Ask, Guide, Portrait or Agenda,
 * and the seconds to keep it (App.Open's second argument). Returns null when the cockpit would show nothing, or would put a short
 * body in the caption under the eye instead (then `caption` holds the words and `captionSeconds` how long, Math.Max(5, Seconds)).
 */
export function answerFromScene(s: Scene): { props: { Title: string; Body: string; Source: string | null; Tone_: string }; seconds: number } | { caption: string; captionSeconds: number } | null {
  const head = s.Parts.find((p): p is Headline & { type: 'headline' } => p.type === 'headline') ?? null;
  const notes = s.Parts.filter((p): p is Notice & { type: 'notice' } => p.type === 'notice');
  let body = notes.map(x => x.Text).join('\n'); const keep = Math.max(s.Seconds, 14);
  if (body.length === 0 && head == null) return null;
  const title = head?.Text ?? (notes.length > 1 ? notes[0].Text : '');
  if (head == null && notes.length > 1) body = notes.slice(1).map(x => x.Text).join('\n');
  if (head?.Sub != null) body = head.Sub + (body.length > 0 ? '\n' + body : '');
  if (title.length === 0 && body.length < 110) return { caption: body, captionSeconds: Math.max(5, s.Seconds) };
  return { props: { Title: title, Body: body, Source: s.Source, Tone_: notes[0]?.Tone ?? 'normal' }, seconds: keep + Math.trunc(body.length / 14) };
}

registerKind('answer', ({ E, T }) => new Answer(E, T));
