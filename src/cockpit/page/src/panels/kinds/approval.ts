// Ported from Kinds.cs, class Approval.
// Something that needs a yes. It can be answered by voice, by key, or here.
// It never closes by itself: the App opens it with no seconds (Until stays at the maximum), and only approve, decline,
// its close mark or a "clear" from the core take it away.
import { Role } from '../../engine/words';
import { Tone } from '../../engine/motion';
import { Panel } from '../panel';
import { registerKind } from '../registry';
import type { Ask } from './scene';

import { S } from '../../strings';
import { LX } from '../../live/strings';
import { al } from '../../engine/math';

const words = S.kinds.approval;

export class Approval extends Panel {
  get Id() { return 'approval'; }
  get Name() { return words.name; }
  Ask = ''; Detail = '';
  /** The Guardian approval id (Ask.ApprovalId) sent back with approve or decline. */
  Key = '';
  /** Why it is asked, when the core says so; when it runs out (a time of day in ms, 0: never); and its place among those waiting. */
  Why = ''; Ends = 0; Total = 0; At = 1; Count = 1;
  protected override get Live() { return false; }
  get Left() { return this.Ends ? Math.max(0, Math.ceil((this.Ends - Date.now()) / 1000)) : -1; }

  Build() {
    const T = this.T; this.W = 460;
    const why = this.Why ? T.Set(this.Why, Role.Body, 16, this.W - 74, 5).H + 32 : 0;
    this.H = why + (this.Ends ? 30 : 0) + 54 + T.Set(this.Ask, Role.Title, 22, this.W - 74, 4).H + 10 + (this.Detail.length > 0 ? T.Set(this.Detail, Role.Body, 16, this.W - 74, 8).H + 14 : 0) + 74;
  }

  protected Paint() {
    const W = this.W, H = this.H;
    this.Head(words.head, this.Count > 1 ? LX.of(this.At, this.Count) : null); const x = this.Right ? 28 : 34; let y = 50;
    y += this.Text(this.Ask, Role.Title, 22, x, y, W - 74, Tone.Ice, .1, 4, -18).H + 10;
    if (this.Detail.length > 0) y += this.Text(this.Detail, Role.Body, 16, x, y, W - 74, Tone.Mist, .2, 8).H + 12;
    if (this.Why) { this.Text(LX.why, Role.Label, 13.5, x, y, W - 74, Tone.Faint, .25, 1); this.Text(this.Why, Role.Body, 16, x, y + 19, W - 74, Tone.Ice, .28, 5); }
    if (this.Ends) { const s = this.Left, c = s <= 10 ? Tone.Amber : Tone.Faint, w = W - 74, v = this.Total ? Math.min(1, s / this.Total) : 0; this.Text(LX.left(Math.floor(s / 60), s % 60), Role.Label, 13.5, x, H - 98, w, c, .35, 1, 0, { hot: 0 }); this.Line(x, H - 74, x + w, H - 74, 2, al(this.Accent, .2)); if (v > 0) this.Line(x, H - 74, x + w * v, H - 74, 2, s <= 10 ? Tone.Amber : this.Ink, .3, 1, 0, 0, -2); }
    this.Button('approve', words.approve, x, H - 62, 130, 38, .4, true, Tone.Good);
    this.Button('decline', words.decline, x + 142, H - 62, 130, 38, .45);
    this.Text(words.orSay, Role.Body, 14, x + 288, H - 53, 130, Tone.Faint, .5, 1);
  }
}

/** Acts.cs Show(Scene): a scene with an Ask part opens an Approval; Detail falls back to the scene's notices joined by new lines. */
export function approvalFromAsk(ask: Ask, body = ''): { Ask: string; Detail: string; Key: string; Why: string; Ends: number; Total: number } {
  const s = typeof ask.Seconds === 'number' && ask.Seconds > 0 ? Math.min(86400, Math.max(5, ask.Seconds)) : 0; const t = (v: unknown, n: number) => typeof v === 'string' ? v.slice(0, n) : '';
  return { Ask: t(ask.Text, 600), Detail: t(ask.Detail ?? body, 1200), Key: String(ask.ApprovalId ?? '').slice(0, 200), Why: t(ask.Why, 600), Ends: s ? Date.now() + s * 1000 : 0, Total: s };
}

/**
 * Acts.cs Act("approve" | "decline"): the window is dismissed and the answer goes to the core as
 * Send(id, { id = Key, by = "screen" }). Returns false when the id is not approve or decline.
 * The caller still refreshes its hit rectangles (App.Rects) afterwards.
 */
export function actOnApproval(p: Approval | null, id: string, send: (method: string, args: { id: string; by: string }) => unknown): boolean {
  if (id !== 'approve' && id !== 'decline') return false;
  if (p) { p.Dismiss(); void send(id, { id: p.Key, by: 'screen' }); }
  return true;
}

registerKind('approval', ({ E, T }) => new Approval(E, T));
