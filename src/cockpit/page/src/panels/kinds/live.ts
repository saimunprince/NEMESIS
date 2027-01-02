// A window drawn from data alone (src/live/spec.ts): the same glass and light as every other, whatever is in it.
import { Role } from '../../engine/words';
import { Mo, Tone } from '../../engine/motion';
import { type V4, TAU, al } from '../../engine/math';
import { Fx } from '../../engine/engine';
import { Panel } from '../panel';
import { registerKind } from '../registry';
import { IX } from '../../interact/strings';
import { type Block, type Field, type LiveButton, type LiveTone, type WindowSpec, fieldValue, fieldWrong, patchWindow } from '../../live/spec';
import { LX } from '../../live/strings';
import { digits, getLang } from '../../i18n';
import { S } from '../../strings';
import { type View, clip, fit, metres, project, round125, unproject } from '../../live/map';
import * as Model from '../model';
import { ICONS } from '../../engine/icons';
import { Readings } from '../../cockpit/readings';
import type { Engine } from '../../engine/engine';

const Row = 31, RowNote = 48, RowIcon = 42, Foot = 30;
/** Pictures that came as data, newest last; two dozen are kept, more than can stand on the screen together. */
const pics = new Map<string, { tex: WebGLTexture | null; w: number; h: number; bad?: boolean }>();
function picture(E: Engine, src: string, ready: () => void) {
  let p = pics.get(src); if (p) return p; p = { tex: null, w: 0, h: 0 }; pics.set(src, p); if (pics.size > 24) { const [k, old] = pics.entries().next().value!; pics.delete(k); if (old.tex) E.deleteTexture(old.tex); }
  const q = p, img = new Image(); img.onload = () => { if (pics.get(src) !== q) return; const f = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * f)); c.height = Math.max(1, Math.round(img.naturalHeight * f)); c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); q.w = c.width; q.h = c.height; q.tex = E.texture(c); ready(); };
  img.onerror = () => { q.bad = true; ready(); }; img.src = src; return p;
}
const FieldH = 58, LongH = 104, FindH = 42, DayH = 34;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** One piece of a long text on a page: lines of one size, already broken. */
interface Run { text: string; n: number; role: Role; size: number; high: number; kind: 'body' | 'head' | 'point' | 'quote' }
interface Laid { b: Block; y: number; h: number; rows: number }
const ICONS_PLAY = { prev: '\uE892', play: '\uE768', pause: '\uE769', next: '\uE893', off: '\uE74F' };
/** The two figures over the traffic picture. */
const FlowTop = 72;

const PickRows = 7;
export interface Pressed { block: string; item: string; act?: string; on?: boolean; values?: Record<string, unknown> }
export class LivePanel extends Panel {
  Spec: WindowSpec = { id: 'none', title: '', note: '', size: 'm', blocks: [], busy: '', error: '' };
  /** Who fills it, and so who hears its buttons. */
  Owner: 'core' | 'local' = 'local';
  /** The core that filled it has gone: what it shows is no longer live. */
  Stale = false; Room = 860;
  /** There was no room for all of it. */
  Cut = false;
  get Id() { return 'live:' + this.Spec.id; } get Name() { return this.Spec.title; } override get Kind() { return 'live'; }
  private slim = 1; private laid: Laid[] = []; private page = new Map<string, number>(); private eased = new Map<string, number>(); private busy = false;
  protected override get Live() { return this.busy; }

  /** A list told `find` anew shows something else: its search words and its page go. */
  Patch(d: unknown) { for (const [k, b] of Object.entries((d as any)?.blocks ?? {})) if ((b as any)?.find === true) { this.finds.delete(k); this.page.delete(k); } patchWindow(this.Spec, d); this.Build(); }
  /** A press inside the window. Turning a list's page is its own affair; anything else is for whoever fills it. */
  Press(id: string): Pressed | null {
    const btn = this.buttonOf(id), asks = btn?.confirm; if (asks && (this.sure !== id || performance.now() - this.sureAt > 4000)) { this.sure = id; this.sureAt = performance.now(); setTimeout(() => this.Woke?.(), 4100); return null; } this.sure = '';
    if (btn?.copy || btn?.link) { this.menu = ''; this.Out?.(btn.copy ? 'copy' : 'link', btn.copy || btn.link); return null; }
    { const [, key, ...r] = id.split(':'), b = this.Spec.blocks.find(x => x.key === key), it = r.join(':');
      if (b?.type === 'tabs') { if (b.on === it) return null; b.on = it; this.Turn(this.Spec.blocks.some(x => x.tab) ? '' : '*'); this.Build(); }
      else if (b?.type === 'calendar' && (it === '<' || it === '>' || it === '=')) { const [y, m] = this.monthOf(b).split('-').map(Number), d = it === '=' ? new Date() : new Date(y, m - 1 + (it === '>' ? 1 : -1), 1); b.month = iso(d).slice(0, 7); this.Turn(key); this.Build(); return { block: key, item: 'm.' + b.month }; }
      else if (b?.type === 'calendar') b.pick = it.slice(2);
      else if (b?.type === 'list' && it.includes('~')) { const [row, act] = it.split('~'), t = b.items.find(x => x.id === row); if (act === '') { this.menu = this.menu === `${key}/${row}` ? '' : `${key}/${row}`; return null; } if (act === '!') { if (!t || t.on == null) return null; t.on = !t.on; return { block: key, item: row, on: t.on }; } if (act !== 'less' && act !== 'more') this.menu = ''; return { block: key, item: row, act }; }
      else if (b?.type === 'log') { const max = Math.max(0, b.lines.length - b.show), at = this.back.get(key) ?? 0; this.back.set(key, it === '=' ? 0 : Math.max(0, Math.min(max, at + (it === '<' ? b.show : -b.show)))); this.Turn(key); return null; }
      else if (b?.type === 'list' && it === '?') { this.search(b); return null; } else if (b?.type === 'list' && it === '?x') { this.finds.delete(key); this.Build(); return null; } }
    if (id.startsWith('b:')) { const [, key, ...r] = id.split(':'), b = this.Spec.blocks.find(x => x.key === key), it = r.join(':'); if (b?.type === 'form') { const r = this.pressForm(b, it); this.Build(); return r; } if (b?.type === 'map') { const v = this.views.get(key); if (it === '+' || it === '-') { if (v) v.k *= it === '+' ? 1.7 : 1 / 1.7; this.zoomed.add(key); return null; } if (it === '=') { this.zoomed.delete(key); this.turns.delete(key); return null; } if (it === 'o') { this.round.set(key, !this.isRound(b)); this.Build(); return null; } } }
    const [, block, ...rest] = id.split(':'), item = rest.join(':'); if (item !== '<' && item !== '>') return { block, item };
    this.page.set(block, Math.max(0, (this.page.get(block) ?? 0) + (item === '>' ? 1 : -1))); this.Turn(block); this.Build(); return null;
  }

  // ---- forms: what is typed stays in the window until it is sent ----
  private draft = new Map<string, string>(); private wrong = new Set<string>();
  /** The App lays the typing box over the field. */
  /** Copying and opening an address happen here, not in the core. */
  Out: ((what: 'copy' | 'link', v: string) => void) | null = null;
  Pick: ((f: Field, done: (v: string) => void) => void) | null = null;
  /** The core hears every change of a form that asked for it. */
  /** Words that nothing in the list has: whoever fills it may look further. */
  Sought: ((p: LivePanel, words: string) => void) | null = null;
  Changed: ((p: LivePanel, block: string, field: string, values: Record<string, unknown>) => void) | null = null;
  Edit: ((p: LivePanel, f: Field, value: string, at: { x: number; y: number; w: number; h: number }, done: (v: string) => void, next: (back: boolean) => void, typed?: (v: string) => void) => void) | null = null;
  private val(key: string, f: Field) { return this.draft.get(`${key}/${f.id}`) ?? f.value; }
  private set(key: string, f: Field, v: string) { const was = this.val(key, f); this.draft.set(`${key}/${f.id}`, v); this.wrong.delete(`${key}/${f.id}`); f.error = ''; const b = this.Spec.blocks.find(x => x.key === key); if (b?.type === 'form' && b.live && was !== v) this.Changed?.(this, key, f.id, Object.fromEntries(b.items.map(x => [x.id, fieldWrong(x, this.val(key, x)) && x.kind === 'number' ? null : fieldValue(x, this.val(key, x))]))); }
  private spots = new Map<string, { x: number; y: number; w: number; h: number }>();
  private pressForm(b: Extract<Block, { type: 'form' }>, it: string): Pressed | null {
    if (it === '<' || it === '>') { this.picking = ''; this.page.set(b.key, Math.max(0, (this.page.get(b.key) ?? 0) + (it === '>' ? 1 : -1))); this.Turn(b.key); return null; }
    if (it === 'submit') { this.wrong.clear(); const values: Record<string, unknown> = {}; for (const f of b.items) { const v = this.val(b.key, f); if (fieldWrong(f, v)) this.wrong.add(`${b.key}/${f.id}`); values[f.id] = fieldValue(f, v); } if (this.wrong.size) { this.picking = ''; const bad = (f: Field) => this.wrong.has(`${b.key}/${f.id}`); if (!this.shown(b).l.some(bad)) for (let i = 0; i < this.shown(b).n; i++) { this.page.set(b.key, i); if (this.shown(b).l.some(bad)) break; } return null; } return { block: b.key, item: 'submit', values }; }
    const [name, pick] = it.slice(2).split('='), f = b.items.find(x => x.id === name); if (!f) return null;
    if (f.kind === 'switch') this.set(b.key, f, this.val(b.key, f) === 'on' ? '' : 'on'); else if (f.kind === 'choice') { const pk = `${b.key}/${f.id}`; if (pick === undefined) this.picking = this.picking === pk ? '' : pk; else if (pick === '<' || pick === '>') this.page.set(pk, Math.max(0, Math.min(Math.ceil(f.options.length / this.pickRows) - 1, (this.page.get(pk) ?? 0) + (pick === '>' ? 1 : -1)))); else { this.picking = ''; this.set(b.key, f, f.options[Number(pick)] ?? ''); } } else if (f.kind === 'multi') { const o = f.options[Number(pick)], has = this.val(b.key, f).split('\n').filter(Boolean); if (o) this.set(b.key, f, f.options.filter(x => x === o ? !has.includes(o) : has.includes(x)).join('\n')); }
    else if (f.kind === 'slider') { const s = this.spots.get(`${b.key}/${f.id}`); if (s) this.slide(b.key, f, (this.Mouse.x - s.x) / s.w); } else if (f.kind === 'file') this.Pick?.(f, v => { this.set(b.key, f, v); this.Woke?.(); }); else this.write(b, f); return null;
  }
  /** A choice too long for buttons opens as a list under its own box. */
  private picking = '';
  private slide(key: string, f: Field, k: number) { const v = f.min + Math.min(1, Math.max(0, k)) * (f.max - f.min), n = Math.min(f.max, f.min + Math.round((v - f.min) / f.step) * f.step); this.set(key, f, String(Number(n.toFixed(6)))); }
  private sliding: { key: string; f: Field } | null = null;
  private write(b: Extract<Block, { type: 'form' }>, f: Field) {
    const at = this.spots.get(`${b.key}/${f.id}`); if (!at) return; const typed = this.shown(b).l.filter(x => ['text', 'long', 'number', 'date', 'time'].includes(x.kind));
    this.Edit?.(this, f, this.val(b.key, f), at, v => this.set(b.key, f, v), back => { const n = typed[typed.indexOf(f) + (back ? -1 : 1)]; if (n) this.write(b, n); });
  }
  // ---- a press that asks first: the button itself asks, and forgets after a few seconds ----
  private sure = ''; private sureAt = 0; private menu = ''; private back = new Map<string, number>();
  private buttonOf(id: string): LiveButton | null { const [p, key, ...r] = id.split(':'), it = r.join(':'), b = p === 'b' ? this.Spec.blocks.find(x => x.key === key) : null; if (b?.type === 'buttons') return b.items.find(x => x.id === it) ?? null; if (b?.type === 'list' && it.includes('~')) { const [row, act] = it.split('~'); return b.items.find(x => x.id === row)?.acts.find(a => a.id === act) ?? null; } return null; }
  private Do(id: string, t: LiveButton, x: number, y: number, w: number, h: number, d: number) { const ask = this.sure === id && !!t.confirm; if (ask) this.busy = true; this.Button(id, ask ? t.confirm : t.label, x, y, w, h, d, t.on || ask, ask ? Tone.Amber : t.tone === 'normal' ? null : this.tint(t.tone)); }
  // ---- lines that keep coming ----
  private log(b: Extract<Block, { type: 'log' }>, x: number, y: number, w: number, d: number) {
    if (!b.lines.length) { this.Text(b.empty, Role.Body, 16, x, y + 4, w, Tone.Faint, d, 3); return; }
    const back = Math.min(this.back.get(b.key) ?? 0, Math.max(0, b.lines.length - b.show)), end = b.lines.length - back, from = Math.max(0, end - b.show), aw = b.lines.some(l => l.at) ? 74 : 0;
    b.lines.slice(from, end).forEach((l, i) => { const ly = y + i * 23; if (l.at) this.Text(l.at, Role.Numeral, 12.5, x, ly + 2, aw - 8, Tone.Faint, d, 1, 0, { hot: 0 }); this.Text(l.text, Role.Body, 14.5, x + aw, ly, w - aw, this.tint(l.tone, Tone.Mist), d, 1, 0, { hot: 0 }); });
    if (b.lines.length <= b.show) return; const fy = y + b.show * 23; this.Text(IX.live.range(from + 1, end, b.lines.length), Role.Label, 13, x, fy + 7, w - 180, Tone.Faint, d, 1, 0, { hot: 0 });
    if (back > 0) this.Button(`b:${b.key}:=`, LX.newest, x + w - 156, fy + 3, 74, 25, d); if (from > 0) this.Button(`b:${b.key}:<`, '‹', x + w - 76, fy + 3, 34, 25, d); if (back > 0) this.Button(`b:${b.key}:>`, '›', x + w - 34, fy + 3, 34, 25, d);
  }
  // ---- pictures side by side ----
  private cell(b: Extract<Block, { type: 'grid' }>) { const cw = (this.W - 48 - (b.cols - 1) * 8) / b.cols; return { cw, ch: Math.round(cw * .72) + (b.items.some(i => i.label) ? 22 : 0) }; }
  private grid(b: Extract<Block, { type: 'grid' }>, x: number, y: number, w: number, d: number) {
    if (!b.items.length) { this.Text(b.empty, Role.Body, 16, x, y + 4, w, Tone.Faint, d, 3); return; }
    const { cw, ch } = this.cell(b), n = b.cols * b.rows, at = (this.page.get(b.key) ?? 0) * n, ph = Math.round(cw * .72), shown = b.items.slice(at, at + n);
    shown.forEach((s, i) => {
      const px = x + i % b.cols * (cw + 8), py = y + Math.floor(i / b.cols) * (ch + 8), dd = d + i * .025, q = this.Show(dd, .4), hot = this.Hover && this.In(px, py, cw, ch), l = this.Warm(`${b.key}:${s.id}`, hot); this.Touches.push({ Id: `b:${b.key}:${s.id}`, X: px, Y: py, W: cw, H: ch });
      this.E.Quad(Fx.Glass, px, py, cw, ph, Tone.Ice, [q, 0, .5, 7], [cw, ph, 1, 0], [.08 + .32 * l, .4 + .55 * l, 0, 0], null, -1 - 3 * l); const p = s.src ? picture(this.E, s.src, () => this.Woke?.()) : null;
      if (p?.tex) { const k = Math.min((cw - 8) / p.w, (ph - 8) / p.h), iw = p.w * k, ih = p.h * k; this.E.Quad(Fx.Image, px + (cw - iw) / 2, py + (ph - ih) / 2, iw, ih, Tone.Ice, [q, .001, 1, 14], [iw, ih, 5, 0], undefined, p.tex, -3 - 5 * l); }
      if (s.label) this.Text(s.label, Role.Label, 12.5, px, py + ph + 3, cw, hot ? Tone.Ice : Tone.Mist, dd, 1, 0, { center: true, hot: 0 });
    });
    this.turn(b.key, at, n, b.items.length, x, y + Math.ceil(shown.length / b.cols) * (ch + 8) - 4, w, d);
  }
  // ---- searching in a list: the words stay in the window, nothing is sent ----
  private finds = new Map<string, string>();
  private items(b: Extract<Block, { type: 'list' }>) { const q = b.find ? (this.finds.get(b.key) ?? '').trim().toLocaleLowerCase() : ''; return q ? b.items.filter(x => `${x.title}\n${x.note}\n${x.value}`.toLocaleLowerCase().includes(q)) : b.items; }
  private search(b: Extract<Block, { type: 'list' }>) {
    const at = this.spots.get(b.key + '/?'); if (!at) return; const f: Field = { id: '?', label: LX.find, kind: 'text', value: '', options: [], hint: LX.find, needed: false, max: 80, min: 0, step: 1, unit: '', tall: false, error: '', accept: '' }, put = (v: string) => { if (v.trim()) this.finds.set(b.key, v); else this.finds.delete(b.key); this.page.delete(b.key); this.Woke?.(); };
    this.Edit?.(this, f, this.finds.get(b.key) ?? '', at, v => { put(v); this.Build(); if (v.trim() && !this.items(b).length) this.Sought?.(this, v.trim()); }, () => {}, put);
  }
  // ---- a month ----
  private monthOf(b: Extract<Block, { type: 'calendar' }>) { return b.month || (b.pick || iso(new Date())).slice(0, 7); }
  private weeks(b: Extract<Block, { type: 'calendar' }>) { const [y, m] = this.monthOf(b).split('-').map(Number); return { y, m, first: new Date(y, m - 1, 1).getDay(), days: new Date(y, m, 0).getDate() }; }
  /** The month's and the weekdays' names: asking for them costs a millisecond, so not in every picture. */
  private names = { for: '', month: '', days: [] as string[] };
  private month(b: Extract<Block, { type: 'calendar' }>, x: number, y: number, w: number, d: number, q: number) {
    const k = this.weeks(b), cw = w / 7, loc = getLang() === 'bn' ? 'bn-BD' : 'en-GB', today = iso(new Date()), by = new Map(b.days.map(e => [e.date, e])), key = `${loc} ${k.y} ${k.m}`;
    if (this.names.for !== key) this.names = { for: key, month: new Date(k.y, k.m - 1, 1).toLocaleDateString(loc, { month: 'long', year: 'numeric' }), days: [0, 1, 2, 3, 4, 5, 6].map(i => new Date(2026, 1, 1 + i).toLocaleDateString(loc, { weekday: 'short' })) };
    this.Text(this.names.month, Role.Title, 17, x, y + 1, w - 190, Tone.Ice, d, 1, -6);
    this.Button(`b:${b.key}:=`, LX.today, x + w - 146, y, 66, 27, d, this.monthOf(b) === today.slice(0, 7)); this.Button(`b:${b.key}:<`, '‹', x + w - 74, y, 34, 27, d); this.Button(`b:${b.key}:>`, '›', x + w - 34, y, 34, 27, d);
    for (let i = 0; i < 7; i++) this.Text(this.names.days[i], Role.Label, 12.5, x + i * cw, y + 36, cw, Tone.Faint, d, 1, 0, { center: true, hot: 0 });
    this.Line(x, y + 56, x + w, y + 56, 1, al(this.Accent, .28 * q), 0, q);
    for (let n = 1; n <= k.days; n++) {
      const c = (k.first + n - 1) % 7, r = Math.floor((k.first + n - 1) / 7), date = `${this.monthOf(b)}-${String(n).padStart(2, '0')}`, e = by.get(date), px = x + c * cw, py = y + 61 + r * DayH, dd = d + r * .035 + c * .008, z = this.Show(dd, .35), on = b.pick === date, now = today === date, hot = this.Hover && this.In(px, py, cw, DayH);
      this.Touches.push({ Id: `b:${b.key}:d.${date}`, X: px, Y: py, W: cw, H: DayH });
      const l = this.Warm(date, hot), o = this.Warm(date + '=', on); if (l > 0 || o > 0 || now) this.E.Quad(Fx.Glass, px + 3, py + 1, cw - 6, DayH - 3, al(now && !on ? this.Accent : Tone.Ice, now ? 1 : Math.max(l, o)), [z, 0, .5, 7], [cw - 6, DayH - 3, 1, 0], [Math.max(.72 * o, .34 * l, .08), Math.max(o, l, now ? .74 : 0) * .95, 0, 0], null, -1 - 4 * l);
      this.Text(digits(String(n)), Role.Numeral, 15, px, py + (e ? 2 : 6), cw, on || now ? Tone.Ice : e ? Tone.Mist : c === 5 || c === 6 ? Tone.Faint : Tone.Mist, dd, 1, hot ? -8 : -3, { center: true, hot: 0 });
      if (e) { const m = Math.min(3, e.n); for (let i = 0; i < m; i++) this.Dot(px + cw / 2 + (i - (m - 1) / 2) * 7, py + DayH - 9, 1.9, al(this.tint(e.tone, this.Accent), z), .35, -4); }
    }
  }
  // ---- something long to read ----
  private pagesOf = new Map<string, { of: string; pages: Run[][] }>();
  private pages(b: Extract<Block, { type: 'doc' }>): Run[][] {
    const w = this.W - 48, room = this.docHigh(b) - Foot, of = `${getLang()}|${w}|${room}|${this.T.Type}|${b.text}`, was = this.pagesOf.get(b.key); if (was?.of === of) return was.pages;
    const pages: Run[][] = [[]]; let left = room;
    for (const raw of b.text.split('\n')) {
      const head = /^#{1,3}\s+/.test(raw), point = /^\s*[-*•]\s+/.test(raw), quote = /^\s*>\s?/.test(raw), kind: Run['kind'] = head ? 'head' : point ? 'point' : quote ? 'quote' : 'body', text = raw.replace(head ? /^#+\s+/ : point ? /^\s*[-*•]\s+/ : quote ? /^\s*>\s?/ : /^/, '').replace(/\*\*(.+?)\*\*/g, '$1');
      if (!text.trim()) { left -= 10; if (left > 0 && pages.at(-1)!.length) pages.at(-1)!.push({ text: '', n: 0, role: Role.Body, size: 0, high: 10, kind: 'body' }); continue; }
      const role = head ? Role.Title : Role.Body, size = head ? 18 : 16, L = this.T.Lines(text, role, size, point || quote ? w - 18 : w); let at = 0;
      while (at < L.lines.length) { let n = Math.min(L.lines.length - at, Math.floor(left / L.high)); if (n < 1 || head && left < L.high * 3 && pages.at(-1)!.length) { pages.push([]); left = room; n = Math.min(L.lines.length - at, Math.max(1, Math.floor(left / L.high))); } pages.at(-1)!.push({ text: L.lines.slice(at, at + n).join('\n'), n, role, size, high: n * L.high, kind: at && point ? 'body' : kind }); left -= n * L.high; at += n; }
    }
    if (pages.length > 1 && !pages.at(-1)!.some(r => r.n)) pages.pop(); this.pagesOf.set(b.key, { of, pages }); return pages;
  }
  private docHigh(b: Extract<Block, { type: 'doc' }>) { return Math.max(120, Math.min(b.high, this.Room - 160)); }
  private doc(b: Extract<Block, { type: 'doc' }>, x: number, y: number, w: number, d: number, q: number) {
    const P = this.pages(b), i = Math.min(P.length - 1, this.page.get(b.key) ?? 0); let py = y;
    for (const r of P[i]) {
      if (r.n) { const in_ = r.kind === 'point' || r.kind === 'quote' ? 18 : 0; if (r.kind === 'point') this.Dot(x + 6, py + r.high / r.n / 2, 2.2, al(this.Accent, q), .3, -3); if (r.kind === 'quote') this.Line(x + 4, py + 2, x + 4, py + r.high - 2, 2, al(this.Accent, .6 * q)); this.Text(r.text, r.role, r.size, x + in_, py, w - in_ + 2, r.kind === 'head' ? Tone.Ice : r.kind === 'quote' ? Tone.Faint : Tone.Mist, d, r.n, r.kind === 'head' ? -6 : 0, { hot: 0 }); }
      py += r.high;
    }
    if (P.length < 2) return; const fy = y + this.docHigh(b) - Foot; this.Text(LX.page(i + 1, P.length), Role.Label, 13, x, fy + 9, w - 100, Tone.Faint, d, 1, 0, { hot: 0 });
    if (i > 0) this.Button(`b:${b.key}:<`, '‹', x + w - 76, fy + 5, 34, 25, d); if (i < P.length - 1) this.Button(`b:${b.key}:>`, '›', x + w - 34, fy + 5, 34, 25, d);
  }
  /** Tabs in one row; a line of light slides to the chosen one. */
  private tabs(b: Extract<Block, { type: 'tabs' }>, x: number, y: number, w: number, d: number, q: number) {
    const cw = w / Math.max(1, b.items.length), k = this.ease(b.key + '/tab', Math.max(0, b.items.findIndex(t => t.id === b.on)));
    b.items.forEach((t, i) => { const tx = x + i * cw, hot = this.Hover && this.In(tx, y, cw, 32), on = t.id === b.on; this.Touches.push({ Id: `b:${b.key}:${t.id}`, X: tx, Y: y, W: cw, H: 32 }); const h = this.Warm(`${b.key}:${t.id}`, hot && !on); if (h > 0) this.E.Quad(Fx.Glass, tx + 2, y, cw - 4, 29, al(Tone.Ice, h), [q, 0, .5, 7], [cw - 4, 29, 1, 0], [.22, .4, 0, 0], null, -1); this.Text(t.label, Role.Label, 14.5, tx + 4, y + 5, cw - 8, on ? Tone.Ice : hot ? Tone.Mist : Tone.Faint, d + i * .03, 1, on ? -7 : -2, { center: true, hot: 0 }); });
    this.Line(x, y + 32, x + w, y + 32, 1, al(this.Accent, .28 * q), 0, q); this.Line(x + k * cw + 6, y + 32, x + (k + 1) * cw - 6, y + 32, 2.4, al(this.Ink, q), .5, 1, 0, 0, -4);
  }
  /** The blocks that are there now: those of the chosen tab, and those of none. */
  private get here() { const on = this.Spec.blocks.filter(b => b.type === 'tabs').map(b => (b as Extract<Block, { type: 'tabs' }>).on); return this.Spec.blocks.filter(b => !b.tab || !on.length || on.includes(b.tab)); }
  /** What stands above the blocks: something being waited for, or what went wrong. */
  private get stateH() { const s = this.Spec; return s.error ? this.T.Set(s.error, Role.Body, 16, this.W - 48, 4).H + 50 : s.busy && !this.here.length ? 40 : 0; }
  private state(x: number, w: number) {
    const s = this.Spec, y = 56; if (s.error) { const t = this.Text(s.error, Role.Body, 16, x, y, w, Tone.Amber, .1, 4); this.Button('b:!:retry', LX.again, x, y + t.H + 6, 130, 32, .16, true); return; } if (!s.busy) return;
    if (!this.here.length) this.Text(s.busy, Role.Body, 16, x, y + 4, w, Tone.Mist, .1, 1); if (this.Still) return; this.busy = true; const p = (this.Age * .7) % 1.4 - .2, a = Math.max(0, p - .16), z = Math.min(1, p + .16); if (z > a) this.Line(x + w * a, 40, x + w * z, 40, 2.4, al(this.Ink, .95), .7, 1, 0, 0, -6);
  }
  /** The same window with new contents: pages, zoom and what was being typed stay. */
  Keep(o: LivePanel) { this.page = o.page; this.eased = o.eased; this.rowsAt = o.rowsAt; if (o.Spec.id === this.Spec.id && o.Owner === this.Owner) { this.draft = o.draft; this.views = o.views; this.zoomed = o.zoomed; this.turns = o.turns; this.round = o.round; this.finds = o.finds; } }
  /** Sent: the window starts again from what the core says. */
  Sent(key: string) { for (const k of [...this.draft.keys()]) if (k.startsWith(key + '/')) this.draft.delete(k); }
  /** The fields of a form that stand on the page now. A long form turns pages; an open list may need the page for itself. */
  private shown(b: Extract<Block, { type: 'form' }>): { l: Field[]; n: number; at: number; high: number } {
    const others = this.here.filter(x => x !== b && x.type !== 'form').reduce((s, x) => s + this.high(x, 3) + 14, 0), room = Math.max(190, this.Room - 104 - others - (b.submit || !b.live ? 38 : 0)), plain = (f: Field) => this.fieldH(f, '\n'); const pages: Field[][] = [[]]; let s = 0;
    if (b.items.reduce((s, f) => s + plain(f), 0) <= room) pages[0] = b.items; else for (const f of b.items) { const h = plain(f); if (s + h > room - Foot && pages.at(-1)!.length) { pages.push([]); s = 0; } pages.at(-1)!.push(f); s += h; }
    const at = Math.min(this.page.get(b.key) ?? 0, pages.length - 1), sum = (l: Field[]) => l.reduce((s, f) => s + this.fieldH(f, b.key), 0), pk = pages[at].find(f => this.picking === `${b.key}/${f.id}`); this.pickRows = PickRows;
    if (pk && sum(pages[at]) > room) { this.pickRows = Math.max(3, Math.min(PickRows, Math.floor((room - FieldH - 34) / 30))); return { l: [pk], n: 1, at, high: this.fieldH(pk, b.key) }; }
    return { l: pages[at], n: pages.length, at, high: Math.max(...pages.map(sum)) + (pages.length > 1 ? Foot : 0) };
  }
  private pickRows = PickRows;
  private fieldH(f: Field, key: string) { return f.kind === 'choice' && f.options.length > 9 ? FieldH + (this.picking === `${key}/${f.id}` ? this.pickRows * 30 + 34 : 0) : f.kind === 'long' ? (f.tall ? Math.max(160, Math.min(330, this.Room - 330)) : LongH) : f.kind === 'switch' ? 34 : f.kind === 'slider' ? 50 : f.kind === 'choice' || f.kind === 'multi' ? 26 + Math.ceil(f.options.length / 3) * 36 : FieldH; }
  private form(b: Extract<Block, { type: 'form' }>, x: number, y: number, w: number, d: number) {
    const s = this.shown(b), y0 = y; for (const f of s.l) {
      const id = `b:${b.key}:f.${f.id}`, v = this.val(b.key, f), bad = this.wrong.has(`${b.key}/${f.id}`) || !!f.error, h = this.fieldH(f, b.key), q = this.Show(d, .35);
      if (f.kind === 'switch') { const on = v === 'on', hot = this.Hover && this.In(x - 8, y - 2, w + 16, 30); this.Touches.push({ Id: id, X: x - 8, Y: y - 2, W: w + 16, H: 30 }); this.Text(f.label, Role.Body, 16, x, y + 2, w - 60, hot ? Tone.Ice : Tone.Mist, d, 1); const k = this.ease(id, on ? 1 : 0), sx = x + w - 34; this.Line(sx, y + 13, sx + 24, y + 13, 14, al(this.Accent, (.22 + .5 * k) * q), 0, 1); this.Dot(sx + 24 * k, y + 13, 8, al(on ? Tone.Ice : this.Ink, q), .4, -4); y += h; continue; }
      this.Text(f.label + (f.needed ? ' *' : ''), Role.Label, 13.5, x, y, w * .7, bad ? Tone.Amber : Tone.Faint, d, 1); if (bad) this.Text(f.error || (f.kind === 'number' && v.trim() ? LX.aNumber : LX.needed), Role.Label, 13, x + w * .4, y, w * .6, Tone.Amber, d, 1, 0, { right: true });
      else if (f.kind === 'long' && f.max >= 1000) this.Text(LX.letterCount(v.length, f.max), Role.Label, 12.5, x + w * .5, y, w * .5, Tone.Faint, d, 1, 0, { right: true, hot: 0 });
      if (f.kind === 'slider') { const k = this.ease(id, (Number(v) - f.min) / Math.max(1e-9, f.max - f.min)), sy = y + 31, on = this.Hover && this.In(x - 6, y + 18, w + 12, 28); this.Touches.push({ Id: id, X: x - 6, Y: y + 18, W: w + 12, H: 28 }); this.spots.set(`${b.key}/${f.id}`, { x, y: y + 18, w, h: 28 }); this.Text(digits(v) + (f.unit ? ' ' + f.unit : ''), Role.Numeral, 15, x + w * .6, y - 1, w * .4, Tone.Ice, d, 1, 0, { right: true, hot: 0 }); this.bar(x, sy, w, 4, k, this.Ink, q); this.Dot(x + w * k, sy, on ? 8 : 6.5, al(Tone.Ice, q), .5, -6); y += h; continue; }
      if (f.kind === 'multi') { const bw = (w - 16) / 3, has = v.split('\n'); f.options.forEach((o, i) => this.Button(`${id}=${i}`, o, x + i % 3 * (bw + 8), y + 20 + Math.floor(i / 3) * 36, bw, 30, d, has.includes(o))); y += h; continue; }
      if (f.kind === 'choice' && f.options.length > 9) {
        const pk = `${b.key}/${f.id}`, open = this.picking === pk, n = this.pickRows, at = (this.page.get(pk) ?? 0) * n; this.Button(id, `${v || f.hint || LX.pick}  ${open ? '▴' : '▾'}`, x, y + 20, w, 32, d, open);
        if (open) { f.options.slice(at, at + n).forEach((o, i) => this.Button(`${id}=${at + i}`, o, x + 10, y + 57 + i * 30, w - 20, 26, i * .02, v === o)); const fy = y + 57 + n * 30; this.Text(IX.live.range(at + 1, Math.min(at + n, f.options.length), f.options.length), Role.Label, 13, x + 10, fy + 4, w - 110, Tone.Faint, 0, 1, 0, { hot: 0 }); if (at > 0) this.Button(`${id}=<`, '‹', x + w - 86, fy, 34, 25, 0); if (at + n < f.options.length) this.Button(`${id}=>`, '›', x + w - 44, fy, 34, 25, 0); } y += h; continue;
      }
      if (f.kind === 'choice') { const bw = (w - 16) / 3; f.options.forEach((o, i) => this.Button(`${id}=${i}`, o, x + i % 3 * (bw + 8), y + 20 + Math.floor(i / 3) * 36, bw, 30, d, v === o)); y += h; continue; }
      const bh = h - 26, l = this.Warm(id, this.Hover && this.In(x, y + 20, w, bh)); this.Touches.push({ Id: id, X: x, Y: y + 20, W: w, H: bh }); this.spots.set(`${b.key}/${f.id}`, { x, y: y + 20, w, h: bh });
      this.E.Quad(Fx.Glass, x, y + 20, w, bh, bad ? Tone.Amber : Tone.Ice, [q, 0, .5, 7], [w, bh, 1, 0], [.10 + .20 * l, bad ? .9 : .45 + .45 * l, 0, 0], null, -1);
      const shown = f.kind === 'file' ? (v ? JSON.parse(v).name as string : '') : f.kind === 'date' && v ? S.date(new Date(v + 'T12:00')) : f.kind === 'time' && v ? S.clock(new Date('2000-01-01T' + v)) : v; this.Text(shown || f.hint || (f.kind === 'file' ? LX.choose : ''), Role.Body, 15.5, x + 10, y + 26, w - 20, shown ? Tone.Ice : Tone.Faint, d, f.kind === 'long' ? Math.max(3, Math.floor((bh - 14) / 24)) : 1); y += h;
    }
    if (s.n > 1) { y = y0 + s.high - Foot; this.Text(LX.page(s.at + 1, s.n), Role.Label, 13, x, y + 7, w - 100, Tone.Faint, d, 1, 0, { hot: 0 }); if (s.at > 0) this.Button(`b:${b.key}:<`, '‹', x + w - 76, y + 3, 34, 25, d); if (s.at + 1 < s.n) this.Button(`b:${b.key}:>`, '›', x + w - 34, y + 3, 34, 25, d); y += Foot; }
    if (b.submit || !b.live) this.Button(`b:${b.key}:submit`, b.submit || LX.send, x, y + 2, Math.min(w, 170), 34, d, true);
  }
  // ---- holograms: turned with the mouse, and slowly by themselves while somebody is looking ----
  private turns = new Map<string, Model.Turn>(); private round = new Map<string, boolean>(); private solids: { key: string; x: number; y: number; w: number; h: number }[] = []; private twisting: string | null = null; private idleAt = 0; private swayed = 0; private flows = new Map<string, { in: number; out: number }>();
  private isRound(b: Extract<Block, { type: 'map' }>) { return this.round.get(b.key) ?? Model.wide(b.points); }
  override Slides(id: string) { const [p, key, f] = id.split(':'), b = p === 'b' ? this.Spec.blocks.find(x => x.key === key) : null; return b?.type === 'form' && b.items.some(i => i.kind === 'slider' && 'f.' + i.id === f); }
  override Grab(x: number, y: number) {
    this.sliding = null; for (const b of this.Spec.blocks) if (b.type === 'form') for (const f of b.items) if (f.kind === 'slider') { const s = this.spots.get(`${b.key}/${f.id}`); if (s && this.laid.some(l => l.b === b) && x >= s.x - 6 && x <= s.x + s.w + 6 && y >= s.y && y <= s.y + s.h) { this.sliding = { key: b.key, f }; this.slide(b.key, f, (x - s.x) / s.w); return true; } }
    const s = this.solids.find(o => x >= o.x && y >= o.y && x <= o.x + o.w && y <= o.y + o.h); this.twisting = s?.key ?? null; return !!s;
  }

  override Twist(dx: number, dy: number) { if (this.sliding) { const s = this.spots.get(`${this.sliding.key}/${this.sliding.f.id}`); if (s) { this.slide(this.sliding.key, this.sliding.f, (this.Mouse.x - s.x) / s.w); } return; } const t = this.turns.get(this.twisting ?? ''); if (!t) return; t.yaw -= dx * .0085; t.pitch = Math.max(-1.35, Math.min(1.35, t.pitch + dy * .0065)); this.idleAt = this.Age; }
  private turnOf(key: string, make: () => Model.Turn, sway: boolean) {
    let t = this.turns.get(key); if (!t) this.turns.set(key, t = make()); if (this.Hover) this.idleAt = this.Age;
    // half a minute after the last look it stands still, so a window left open costs nothing
    if (!this.Still && this.Age - this.idleAt < 30) { this.busy = true; if (!this.Held) this.swayed += .0058 * this.Tick; }
    return { yaw: t.yaw + (sway ? Math.sin(this.swayed) * .22 : 0), pitch: t.pitch, k: t.k };
  }
  private pen(q: number, d: number): Model.Pen {
    return { E: this.E, q, accent: this.Accent, ink: this.Ink, tint: (t, or) => this.tint(t as LiveTone, or), ease: (k, v) => this.ease(k, v), line: (a, b, c, e, th, col, glow, z) => this.Line(a, b, c, e, th, col, glow, 1, 0, 0, z), dot: (a, b, r, c, g, z) => this.Dot(a, b, r, c, g, z),
      word: (s, wx, wy, ww, big, c, al_) => { if (s) this.Text(s, big ? Role.Numeral : Role.Label, big ? 14 : 12.5, wx, wy, ww, c, d, 1, -190, { center: al_ === 'center', right: al_ === 'right', hot: 0 }); } };
  }
  private model(b: Extract<Block, { type: 'model' }>, x: number, y: number, w: number, d: number, q: number) {
    const high = Math.round(b.high * this.slim);
    this.E.Layer(); this.solids.push({ key: b.key, x, y, w, h: high }); const net = b.shape === 'network', t = this.turnOf(b.key, () => ({ yaw: net ? -.18 : -.52, pitch: net ? .30 : .50, k: 1 }), true), P = this.pen(q, d);
    if (!net) { Model.machine(P, b.parts, x, y, w, high, t); return; }
    let f = this.flows.get(b.key); if (!f) this.flows.set(b.key, f = { in: 0, out: 0 }); const fi = this.ease(b.key + '/in', b.flow.in), fo = this.ease(b.key + '/out', b.flow.out); if (!this.Still && this.busy) { f.in += (.0012 + .010 * fi) * this.Tick; f.out += (.0012 + .010 * fo) * this.Tick; }
    Model.network(P, b.parts, { in: fi, out: fo }, f, x, y, w, high, t);
  }
  private sphere(b: Extract<Block, { type: 'map' }>, x: number, y: number, w: number, d: number, q: number) {
    this.E.Layer(); this.solids.push({ key: b.key, x, y, w, h: b.high }); const t = this.turnOf(b.key, () => Model.facing(b.points, b.lines), true);
    for (const p of Model.globe(this.pen(q, d), b.points, b.lines, x, y, w, b.high, t, this.Hover ? this.Mouse : { x: -99, y: -99 })) this.Touches.push({ Id: `b:${b.key}:p.${p.id}`, X: p.x - 11, Y: p.y - 11, W: 22, H: 22 });
    this.Button(`b:${b.key}:o`, LX.flat, x + w - 104, y + b.high - 30, 60, 26, d); this.Button(`b:${b.key}:=`, '◎', x + w - 36, y + b.high - 30, 30, 26, d);
  }
  // ---- maps ----
  private views = new Map<string, View>(); private zoomed = new Set<string>();
  private map(b: Extract<Block, { type: 'map' }>, x: number, y: number, w: number, d: number, q: number) {
    if (this.isRound(b)) { this.sphere(b, x, y, w, d, q); return; }
    const h = b.high, all = [...b.points.map(p => project(p.lat, p.lon)), ...b.lines.flatMap(l => l.at.map(a => project(a[0], a[1])))], want = fit(all, w, h); let v = this.views.get(b.key); if (!v) this.views.set(b.key, v = { ...want });
    const g = this.Still ? 1 : 1 - Math.pow(.86, this.Tick), aim = this.zoomed.has(b.key) ? { x: want.x, y: want.y, k: Math.min(4e8, Math.max(w, v.k)) } : want; v.k = Math.min(4e8, Math.max(w, v.k)); v.x += (aim.x - v.x) * g; v.y += (aim.y - v.y) * g; v.k *= Math.pow(Math.min(4e8, aim.k) / v.k, g); if (Math.abs(aim.k / v.k - 1) > .002 || Math.abs(aim.x - v.x) * v.k > .3) this.busy = true;
    const V = v, X = (mx: number) => x + w / 2 + (mx - V.x) * V.k, Y = (my: number) => y + h / 2 + (my - V.y) * V.k; this.E.Quad(Fx.Glass, x, y, w, h, Tone.Ice, [q, 0, .62, 10], [w, h, 1, 0], [.06, .5, 0, 0], null, 1);
    const seg = (ax: number, ay: number, bx: number, by: number, th: number, c: V4, glow = 0) => { const s = clip(ax - x, ay - y, bx - x, by - y, w, h); if (s) this.Line(x + s[0], y + s[1], x + s[2], y + s[3], th, c, glow, 1, 0, 0, -2); };
    const [latN, lonW] = unproject(V.x - w / 2 / V.k, V.y - h / 2 / V.k), [latS, lonE] = unproject(V.x + w / 2 / V.k, V.y + h / 2 / V.k), step = Math.min(30, Math.max(1e-4, round125((lonE - lonW) / 3))), faint = al(this.Accent, .16 * q);
    for (let lo = Math.ceil(lonW / step) * step, n = 0; lo < lonE && n < 40; lo += step, n++) { const px = X(project(0, lo)[0]); seg(px, y, px, y + h, 1, faint); } for (let la = Math.ceil(latS / step) * step, n = 0; la < latN && n < 40; la += step, n++) { const py = Y(project(la, 0)[1]); seg(x, py, x + w, py, 1, faint); }
    let left = 1500; for (const l of b.lines) { const c = al(this.tint(l.tone, this.Ink), .9 * q); let px = NaN, py = 0; l.at.forEach((a, i) => { const m = project(a[0], a[1]), nx = X(m[0]), ny = Y(m[1]); if (i && Math.hypot(nx - px, ny - py) < 2 && i < l.at.length - 1) return; if (i && left-- > 0) seg(px, py, nx, ny, 2.2, c, .3); px = nx; py = ny; }); }
    const taken: [number, number, number, number][] = []; for (const p of b.points) {
      const m = project(p.lat, p.lon), px = X(m[0]), py = Y(m[1]); if (px < x + 6 || py < y + 6 || px > x + w - 6 || py > y + h - 6) continue; const c = this.tint(p.tone, this.Ink), hot = this.Hover && Math.hypot(this.Mouse.x - px, this.Mouse.y - py) < 13; this.Touches.push({ Id: `b:${b.key}:p.${p.id}`, X: px - 12, Y: py - 12, W: 24, H: 24 });
      this.Dot(px, py, hot ? 5.5 : 4, al(c, q), .5, -4); this.Arc(px, py, hot ? 11 : 8.5, 1.3, 0, 1, al(c, .7 * q)); if (!p.label) continue; const lw = Math.min(170, this.T.Set(p.label, Role.Label, 13, 170, 1).W), lx = px + 14 + lw > x + w ? px - 14 - lw : px + 14, ly = py - 9; if (!hot && taken.some(t => lx < t[0] + t[2] + 4 && t[0] < lx + lw + 4 && ly < t[1] + 18 && t[1] < ly + 18)) continue; taken.push([lx, ly, lw, 18]); this.Text(p.label, Role.Label, 13, lx, ly, 174, hot ? Tone.Ice : Tone.Mist, d, 1, -6, { hot: 0 });
    }
    const mp = metres(V), m = round125(90 * mp), bar = m / mp; this.Line(x + 12, y + h - 12, x + 12 + bar, y + h - 12, 2, al(Tone.Ice, .8 * q), 0, 1, 0, 0, -5); this.Text(m >= 1000 ? LX.km(m / 1000) : LX.metre(m), Role.Label, 12.5, x + 12, y + h - 33, 100, Tone.Mist, d, 1, -5, { hot: 0 });
    this.Button(`b:${b.key}:o`, LX.globe, x + w - 172, y + h - 34, 60, 26, d); this.Button(`b:${b.key}:-`, '−', x + w - 104, y + h - 34, 28, 26, d); this.Button(`b:${b.key}:+`, '+', x + w - 72, y + h - 34, 28, 26, d); this.Button(`b:${b.key}:=`, '◎', x + w - 40, y + h - 34, 28, 26, d, !this.zoomed.has(b.key));
  }
  private rowH(b: Block) { return b.type === 'list' && b.items.some(x => x.note) ? RowNote + (b.lines - 1) * 18 : b.type === 'list' && b.items.some(x => x.icon) ? RowIcon : Row; }
  private count(b: Block) { return b.type === 'list' ? this.items(b).length : b.type === 'table' ? b.rows.length : b.type === 'doc' ? this.pages(b).length : b.type === 'grid' ? b.items.length : 0; }
  /** The room for the words of an empty list. */
  private bare(s: string) { return s ? Math.max(Row, this.T.Set(s, Role.Body, 16, this.W - 48, 3).H + 10) : Row; }
  /** An empty list says so under a sign of what belongs there; without the room for that, in plain words. */
  private get airy() { return this.slim === 1; }
  private emptyH(b: Extract<Block, { type: 'list' }>) { const s = b.items.length ? LX.nothingFound : b.empty; return !s ? 0 : b.icon && !b.items.length && this.airy ? 84 + this.T.Set(s, Role.Body, 15.5, this.W - 96, 6, true).H + 8 : this.bare(s); }
  private emptyAt(b: Extract<Block, { type: 'list' }>, x: number, y: number, w: number, d: number) {
    if (!b.icon || b.items.length || !this.airy) { this.Text(b.items.length ? LX.nothingFound : b.empty, Role.Body, 16, x, y + 4, w, Tone.Faint, d, 6); return; }
    const cx = x + w / 2, cy = y + 38, q = this.Show(d, .5); this.Dot(cx, cy, 26, al(this.Accent, .10 * q)); this.Arc(cx, cy, 28, 1.4, 0, Mo.Out(q), al(this.Accent, .75 * q), .35); this.Arc(cx, cy, 34, 2.4, .02, .16, al(this.Ink, .8 * q), .4); this.Arc(cx, cy, 34, 2.4, .52, .16, al(this.Ink, .8 * q), .4);
    this.Text(ICONS[b.icon] ?? '', Role.Icon, 24, cx - 20, cy - 7.5, 40, Tone.Ice, d, 1, -6, { center: true, hot: 0 }); this.Text(b.empty, Role.Body, 15.5, x + 24, y + 84, w - 48, Tone.Mist, d + .05, 6, 0, { center: true });
  }
  /** The sign at the start of a row: a drawing by name, or the first letter of what the row is. */
  private sign(icon: string, x: number, y: number, s: number, c: V4, q: number, d: number, hot: boolean) {
    this.E.Quad(Fx.Glass, x, y, s, s, Tone.Ice, [q, 0, .5, 7], [s, s, 1, 0], [hot ? .34 : .14, hot ? .9 : .46, 0, 0], null, -2); const g = ICONS[icon];
    if (g) this.Text(g, Role.Icon, 15, x, y + s / 2 - 5, s, c, d, 1, -4, { center: true, hot: 0 }); else { const heard = this._heard; this._heard = null; this.Text(icon.slice(0, 2), Role.Title, 15, x, y + s / 2 - 10, s, c, d, 1, -4, { center: true, hot: 0 }); this._heard = heard; }
  }
  private high(b: Block, rows: number): number {
    const w = this.W - 48;
    switch (b.type) {
      case 'text': return b.text ? this.T.Set(b.text, b.big ? Role.Title : Role.Body, b.big ? 24 : 16, w, b.big ? 3 : 12).H + 4 : 0;
      case 'facts': return !b.items.length ? 0 : b.tiles ? Math.ceil(b.items.length / 4) * 60 - 6 : b.items.length * 27; case 'flow': return this.bareFlow ? 52 : FlowTop + Math.round(b.high * Math.max(.66, this.slim)) + 16;
      case 'tabs': return b.items.length ? 34 : 0; case 'calendar': { const k = this.weeks(b); return 63 + Math.ceil((k.first + k.days) / 7) * DayH; } case 'doc': { const P = this.pages(b); return P.length > 1 ? this.docHigh(b) : P[0].reduce((s, r) => s + r.high, 0); }
      case 'list': { const n = this.count(b), top = b.find && b.items.length ? FindH : 0; return top + (n === 0 ? (b.empty || top ? this.emptyH(b) : 0) : Math.min(n, rows) * this.rowH(b) + (n > rows ? Foot : 0)); }
      case 'table': return 24 + Math.min(b.rows.length, rows) * 27 + (b.rows.length > rows ? Foot : 0);
      case 'chart': return 92; case 'player': return !b.words.play ? 0 : (this.airy ? 214 : 150) + (b.long > 0 ? 34 : 0);
      case 'progress': return b.label || b.text ? 40 : 0;
      case 'form': return this.shown(b).high + (b.submit || !b.live ? 38 : 0);
      case 'log': return !b.lines.length ? (b.empty ? this.bare(b.empty) : 0) : Math.min(b.show, b.lines.length) * 23 + (b.lines.length > b.show ? Foot : 0);
      case 'grid': { if (!b.items.length) return b.empty ? this.bare(b.empty) : 0; const c = this.cell(b), r = Math.min(b.rows, Math.ceil(b.items.length / b.cols)); return r * (c.ch + 8) - 8 + (b.items.length > b.cols * b.rows ? Foot + 4 : 0); }
      case 'map': return b.high; case 'model': case 'dial': case 'sky': return Math.round(b.high * Math.max(b.type === 'model' ? 0 : .72, this.slim));
      case 'image': { if (!b.src) return b.alt ? 24 : 0; const p = picture(this.E, b.src, () => { this.Build(); this.Woke?.(); }); return p.bad ? 24 : p.w ? Math.min(b.high, w * p.h / p.w) : Math.min(b.high, 120); }
      case 'buttons': return b.items.length ? Math.ceil(b.items.length / 4) * 38 - 6 : 0;
    }
  }
  /** Something arrived by itself (a picture): draw again. */
  Woke: (() => void) | null = null;
  Build() {
    this.W = this.Spec.size === 's' ? 340 : this.Spec.size === 'l' ? 600 : 440;
    const here = this.here, top = 56 + this.stateH, rows = new Map<string, number>(); for (const b of here) rows.set(b.key, b.type === 'list' ? b.rows : b.type === 'table' ? b.show : b.type === 'doc' ? 1 : b.type === 'grid' ? b.cols * b.rows : 0);
    let gap = 14; const total = () => here.reduce((s, b) => { const h = this.high(b, rows.get(b.key)!); return s + (h > 0 ? h + gap : 0); }, top) + 8;
    // too tall for the screen: the longest list shows fewer rows at a time, down to three
    // (a hologram gives way before that: smaller, then not at all; then the parts stand a little closer)
    for (const [k, g, f] of [[1, 14, 0], [.72, 14, 0], [0, 14, 0], [0, 9, 0], [0, 9, 1]]) { this.slim = k; gap = g; this.bareFlow = !!f; if (total() <= this.Room) break; }
    for (;;) { if (total() <= this.Room) break; const b = here.filter(x => x.type !== 'grid' && Math.min(this.count(x), rows.get(x.key)!) > 3).sort((x, y) => Math.min(this.count(y), rows.get(y.key)!) - Math.min(this.count(x), rows.get(x.key)!))[0]; if (!b) break; rows.set(b.key, Math.min(this.count(b), rows.get(b.key)!) - 1); }
    this.laid = []; this.Cut = false; let y = top;
    for (const b of here) { const r = rows.get(b.key)!, h = this.high(b, r); if (h <= 0) continue; if (y + h > this.Room - 8 && this.laid.length) { this.Cut = true; break; } this.laid.push({ b, y, h, rows: r }); y += h + gap; const last = Math.max(0, Math.ceil(this.count(b) / Math.max(1, r)) - 1); if (b.type !== 'form' && (this.page.get(b.key) ?? 0) > last) this.page.set(b.key, last); }
    this.H = Math.max(110, y + 8);
  }

  private tint(t: LiveTone, or: V4 = Tone.Ice): V4 { return t === 'good' ? Tone.Good : t === 'warn' ? Tone.Amber : t === 'quiet' ? Tone.Faint : t === 'accent' ? this.Accent : or; }
  /** A value on its way to where it should be, so bars and lines glide instead of jumping. */
  private ease(key: string, to: number): number {
    const v = this.eased.get(key); if (v == null || this.Still || Math.abs(to - v) < .0015) { this.eased.set(key, to); return to; }
    const n = v + (to - v) * (1 - Math.pow(.86, this.Tick)); this.eased.set(key, n); this.busy = true; return n;
  }
  private bar(x: number, y: number, w: number, th: number, v: number, c: V4, q: number) { this.Line(x, y, x + w, y, th, al(this.Accent, .18 * q)); if (v > .002) this.Line(x, y, x + Math.max(2, w * v) * q, y, th, al(c, q), .35, 1, 0, 0, -2); }

  /** The contents were turned over: one block's page, or everything under the tabs (''), or everything but the tabs (*). They come in anew. */
  private turned = ''; private turnedAt = -9;
  /** The same window told anew: what is already there stays still; another tab, month or set of blocks comes in as a turned page. */
  override Take(o: Panel) {
    super.Take(o); if (!(o instanceof LivePanel) || o.Spec.id !== this.Spec.id) return; this.Age = Math.max(this.Age, o.Age);
    const look = (p: LivePanel) => p.here.map(b => `${b.type} ${b.key} ${b.type === 'tabs' ? b.on : b.type === 'calendar' ? b.month : ''}`).join('|'); if (look(o) !== look(this)) this.Turn('*'); else { this.turned = o.turned; this.turnedAt = o.turnedAt; }
  }
  private Turn(key: string) { this.turned = key; this.turnedAt = this.Age; }
  protected Paint() {
    this.busy = this.Age - this.turnedAt < 1.5; this.Turned = -9; this.solids = []; if (this.sure && performance.now() - this.sureAt > 4000) this.sure = ''; this.Head(this.Spec.title.toUpperCase(), this.Stale ? IX.live.stale : this.Spec.note || null); const x = 24, w = this.W - 48; this.state(x, w); if (this.eased.size > 600) this.eased.clear();
    this.laid.forEach(({ b, y, rows }, n) => {
      const d = .08 + n * .07; this.First = d; this.Turned = b.type !== 'tabs' && (this.turned === '*' || (this.turned ? this.turned === b.key : !!b.tab)) ? this.turnedAt : -9; const q = this.Show(d, .45);
      switch (b.type) {
        case 'text': this.Text(b.text, b.big ? Role.Title : Role.Body, b.big ? 24 : 16, x, y, w, this.tint(b.tone, b.big ? Tone.Ice : Tone.Mist), d, b.big ? 3 : 12, b.big ? -10 : 0); break;
        case 'player': this.player(b, x, y, w, d, q); break;
        case 'flow': this.traffic(b, x, y, w, d, q); break;
        case 'facts': if (b.tiles) { this.tiles(b, x, y, w, d); break; } b.items.forEach((f, i) => { const fy = y + i * 27, l = Math.min(w * .36, this.Text(f.label, Role.Label, 14, x, fy, w * .36, Tone.Faint, d + i * .03, 1).W) + 14; this.Roll(b.key + f.label, f.value, Role.Body, this.T.Fit(f.value, Role.Body, 15.5, w - l), x + l, fy - 1, w - l, this.tint(f.tone), d + i * .03, 1, 0, { right: true }); }); break;
        case 'progress': { const v = this.ease(b.key, b.value), c = this.tint(b.tone, this.Ink); this.Text(b.label, Role.Label, 14.5, x, y, w * .5, Tone.Mist, d, 1); this.Text(b.text || `${Math.round(b.value * 100)} %`, Role.Numeral, 15, x + w * .45, y, w * .55, this.tint(b.tone), d, 1, 0, { right: true, hot: 0 }); this.bar(x, y + 30, w, 4, v, c, q); break; }
        case 'tabs': this.tabs(b, x, y, w, d, q); break;
        case 'calendar': this.month(b, x, y, w, d, q); break;
        case 'doc': this.doc(b, x, y, w, d, q); break;
        case 'log': this.log(b, x, y, w, d); break;
        case 'grid': this.grid(b, x, y, w, d); break;
        case 'form': this.form(b, x, y, w, d); break;
        case 'model': this.model(b, x, y, w, d, q); break;
        case 'map': this.map(b, x, y, w, d, q); break;
        case 'dial': this.dial(b, x, y, w, d, q); break;
        case 'sky': this.sky(b, x, y, w, d, q); break;
        case 'image': { const p = b.src ? picture(this.E, b.src, () => this.Woke?.()) : null; if (!p || p.bad) { this.Text(b.alt || LX.noPicture, Role.Body, 15, x, y, w, Tone.Faint, d, 1); break; } if (!p.tex) break; const h = Math.min(b.high, w * p.h / p.w), pw = h * p.w / p.h; this.E.Quad(Fx.Image, x + (w - pw) / 2, y, pw, h, Tone.Ice, [q, .001, 1, 14], [pw, h, 10, 0], undefined, p.tex, -2); break; }
        case 'chart': this.chart(b, x, y, w, d, q); break;
        case 'buttons': { const cols = Math.min(4, b.items.length), bw = (w - (cols - 1) * 8) / cols; b.items.forEach((t, i) => this.Do(`b:${b.key}:${t.id}`, t, x + i % cols * (bw + 8), y + Math.floor(i / cols) * 38, bw, 32, d + i * .03)); break; }
        case 'list': this.list(b, x, y, w, rows, d); break;
        case 'table': {
          const cw = w / Math.max(1, b.columns.length); b.columns.forEach((c, i) => this.Text(c, Role.Label, 13, x + i * cw, y, cw - 8, Tone.Faint, d, 1, 0, { right: i > 0 })); this.Line(x, y + 20, x + w, y + 20, 1, al(this.Accent, .3 * q), 0, q);
          const at = (this.page.get(b.key) ?? 0) * rows; b.rows.slice(at, at + rows).forEach((r, k) => r.forEach((c, i) => this.Text(c, i ? Role.Numeral : Role.Body, 15, x + i * cw, y + 26 + k * 27, cw - 8, i ? Tone.Mist : Tone.Ice, d + k * .02, 1, 0, { right: i > 0, hot: 0 }))); this.turn(b.key, at, rows, b.rows.length, x, y + 24 + Math.min(b.rows.length, rows) * 27, w, d); break;
        }
      }
    });
  }

  /** Rows go to their new places when one is added, ticked off or overtakes another; a new one fades in. `s`: the picture they were last in. */
  private rowsAt = new Map<string, { y: number; a: number; s: number }>();
  private seen(key: string) { const f = this.E.Frame, r = this.rowsAt.get(key), on = !!r && f - r.s < 5; if (this.rowsAt.size > 400) this.rowsAt.clear(); this.rowsAt.set(key, { y: 0, a: 1, s: f }); return on; }
  private glide(id: string, to: number, known: boolean) {
    const f = this.E.Frame; let r = this.rowsAt.get(id); if (!r || this.Still || f - r.s > 4) this.rowsAt.set(id, r = { y: to, a: known && !this.Still && this.Age - this.turnedAt > .5 ? 0 : 1, s: f }); r.s = f;
    const k = Math.pow(.82, this.Tick); r.y = Math.abs(to - r.y) < .3 ? to : to + (r.y - to) * k; r.a = r.a > .99 ? 1 : 1 + (r.a - 1) * k; if (r.y !== to || r.a < 1) this.busy = true; return r;
  }
  private list(b: Extract<Block, { type: 'list' }>, x: number, y: number, w: number, rows: number, d: number) {
    if (b.find && b.items.length) {
      const v = this.finds.get(b.key) ?? '', hot = this.Hover && this.In(x, y, w, 32), q = this.Show(d, .35); this.Touches.push({ Id: `b:${b.key}:?`, X: x, Y: y, W: w, H: 32 }); this.spots.set(b.key + '/?', { x, y, w, h: 32 });
      this.E.Quad(Fx.Glass, x, y, w, 32, Tone.Ice, [q, 0, .5, 8], [w, 32, 1, 0], [hot || v ? .28 : .10, hot || v ? .85 : .42, 0, 0], null, -1); const c = al(v ? this.Ink : Tone.Faint, q); this.Arc(x + 17, y + 14.5, 5.2, 1.6, 0, 1, c); this.Line(x + 20.8, y + 18.4, x + 24.6, y + 22.2, 1.8, c, 0, 1, 0, 0, -3);
      this.Text(v || LX.find, Role.Body, 15.5, x + 34, y + 5, w - 80, v ? Tone.Ice : Tone.Faint, d, 1, -3); if (v) this.Button(`b:${b.key}:?x`, '×', x + w - 32, y + 4, 26, 24, d); y += FindH;
    }
    const items = this.items(b); if (!items.length) { this.emptyAt(b, x, y, w, d); return; }
    const h = this.rowH(b), at = (this.page.get(b.key) ?? 0) * rows;
    const E = this.E, whole = E.Alpha, known = this.seen(b.key);
    items.slice(at, at + rows).forEach((t, k) => {
      const row = this.glide(`${b.key}/${t.id}`, k * h, known), ry = y + row.y; E.Alpha = whole * row.a; const dd = d + k * .025, q = this.Show(dd, .35), id = `b:${b.key}:${t.id}`, tap = b.check || b.press; const hot = tap && this.Hover && this.In(x - 8, ry - 2, w + 16, h - 2); let tx = x;
      if (tap) { this.Touches.push({ Id: id, X: x - 8, Y: ry - 2, W: w + 16, H: h - 2 }); const l = this.Warm(id, !!hot), hit = this.Warm(id + '!', false, this.Pressed === id ? 1 : 0); if (l > 0) { this.E.Quad(Fx.Glass, x - 8, ry - 2, w + 16, h - 2, al(Tone.Ice, l), [1, 0, .5, 7], [w + 16, h - 2, 1, 0], [.3 + .3 * hit, .7, 0, 0], null, -1); this.Line(x - 8, ry + 4, x - 8, ry + 4 + (h - 14) * l, 2.4, al(this.Ink, l), .5, 1, 0, 0, -3); } }
      const tick = b.check ? this.ease(id + '/t', t.done ? 1 : 0) : 0; if (b.check) { const c = t.done ? Tone.Good : hot ? Tone.Ice : this.Accent; this.Arc(x + 8, ry + 12, 7, 1.5, 0, 1, al(c, q)); const k = tick; if (k > 0) { this.Line(x + 4.5, ry + 12, x + 7.2, ry + 15, 1.8, al(c, q), .2, Mo.Sat(k * 2.5), 0, 0, -3); this.Line(x + 7.2, ry + 15, x + 12, ry + 8.6, 1.8, al(c, q), .2, Mo.Sat(k * 1.7 - .7), 0, 0, -3); } tx += 27; }
      if (t.img) { const p = picture(this.E, t.img, () => this.Woke?.()), s = 32; if (p?.tex) { const k = Math.min(s / p.w, s / p.h), iw = p.w * k, ih = p.h * k; this.E.Quad(Fx.Image, tx + (s - iw) / 2, ry + (h - ih) / 2 - 2, iw, ih, Tone.Ice, [q, .001, 1, 14], [iw, ih, 4, 0], undefined, p.tex, -2); } tx += s + 11; }
      if (t.icon && !t.img) { const s = 32; this.sign(t.icon, tx, ry + (h - s) / 2 - 2, s, t.done ? Tone.Faint : this.tint(t.tone, this.Ink), q, dd, hot); tx += s + 11; }
      const alone = (t.icon || t.img) && !t.note.trim() ? (h - 24) / 2 - 1 : 0;   // a single line stands level with its sign
      const end = (t.acts.length ? 34 : 0) + (t.on != null ? 46 : 0), W = w; { const w = W - end, by = ry + (h - 30) / 2 - 1;
      if (t.acts.length && this.menu === `${b.key}/${t.id}`) { const n = t.acts.length, bw = Math.min(110, (W * .72 - 34) / n - 6), x0 = x + W - 34 - n * (bw + 6); this.Text(t.title, Role.Body, 16, tx, ry, x0 - tx - 10, Tone.Ice, 0, 1); if (t.value && h >= RowNote) this.Roll(id, t.value, Role.Numeral, 14, tx, ry + 22, x0 - tx - 10, Tone.Mist, 0, 1, 0, { hot: 0 }); t.acts.forEach((a, i) => this.Do(`${id}~${a.id}`, a, x0 + i * (bw + 6), by, bw, 27, 0)); this.Button(`${id}~`, '×', x + W - 28, by, 28, 27, 0); return; }
      if (t.acts.length) this.Button(`${id}~`, '⋯', x + W - 28, by, 28, 27, dd); if (t.on != null) { const k = this.ease(id + '~', t.on ? 1 : 0), sx = x + W - end + 12, sy = ry + h / 2 - 2; this.Touches.push({ Id: id + '~!', X: sx - 10, Y: ry - 2, W: 44, H: h - 2 }); this.Line(sx, sy, sx + 22, sy, 13, al(this.Accent, (.22 + .5 * k) * q), 0, 1); this.Dot(sx + 22 * k, sy, 7.5, al(t.on ? Tone.Ice : this.Ink, q), .4, -4); }
      const vw = t.value ? Math.min(w * .5, this.T.Set(t.value, Role.Numeral, 14, w * .5, 1).W + 6) : 0;
      const said = this.Text(t.title, Role.Body, 16, tx, ry + alone, w - (tx - x) - vw - 10, t.done ? Tone.Faint : hot ? Tone.Ice : this.tint(t.tone, Tone.Ice), dd, 1, hot ? -4 : 0); if (tick > 0) this.Line(tx, ry + alone + 13, tx + said.W * tick, ry + alone + 13, 1, al(Tone.Faint, .7 * q));
      if (t.value) this.Roll(id, t.value, Role.Numeral, 14, x + w - vw, ry + 2 + alone, vw, t.done ? Tone.Faint : this.tint(t.tone, Tone.Mist), dd, 1, 0, { right: true, hot: 0 });
      if (t.note) this.Text(t.note, Role.Body, 13.5, tx, ry + 21, w - (tx - x), Tone.Faint, dd, b.lines);
      if (t.share >= 0) this.bar(tx, ry + h - 6, w - (tx - x), 2, this.ease(`${b.key}/${t.id}`, t.share), this.tint(t.tone, this.Ink), q); }
    }); E.Alpha = whole;
    this.turn(b.key, at, rows, items.length, x, y + Math.min(items.length, rows) * h, w, d);
  }
  /** "11–20 of 40", and the way to the rest. */
  private turn(key: string, at: number, rows: number, n: number, x: number, y: number, w: number, d: number) {
    if (n <= rows) return; this.Text(IX.live.range(at + 1, Math.min(n, at + rows), n), Role.Label, 13, x, y + 7, w - 100, Tone.Faint, d, 1, 0, { hot: 0 });
    if (at > 0) this.Button(`b:${key}:<`, '‹', x + w - 76, y + 3, 34, 25, d); if (at + rows < n) this.Button(`b:${key}:>`, '›', x + w - 34, y + 3, 34, 25, d);
  }
  /** Facts side by side, each in a small sheet of its own. */
  private tiles(b: Extract<Block, { type: 'facts' }>, x: number, y: number, w: number, d: number) {
    const n = Math.min(4, b.items.length), tw = (w - (n - 1) * 8) / n; b.items.forEach((f, i) => { const tx = x + i % n * (tw + 8), ty = y + Math.floor(i / n) * 60, q = this.Show(d + i * .05, .4);
      this.E.Quad(Fx.Glass, tx, ty, tw, 54, Tone.Ice, [q, 0, .5, 8], [tw, 54, 1, 0], [.10, .40, 0, 0], null, -1); this.Text(f.label, Role.Label, 12.5, tx + 10, ty + 8, tw - 16, Tone.Faint, d + i * .05, 1, -3); this.Roll(b.key + f.label, f.value, Role.Numeral, this.T.Fit(f.value, Role.Numeral, 15.5, tw - 18), tx + 10, ty + 27, tw - 16, this.tint(f.tone), d + i * .05, 1, -3, { hot: 0 }); });
  }
  /** A stopwatch's face: the second goes round it, the minute in the ring inside, and the figures stand each in a place of its own. */
  private dial(b: Extract<Block, { type: 'dial' }>, x: number, y: number, w: number, d: number, q: number) {
    const on = b.since > 0, t = b.had + (on ? Math.max(0, Date.now() - b.since) : 0), h = Math.round(b.high * Math.max(.72, this.slim)), r = h / 2 - 12, cx = x + r + 14, cy = y + h / 2, sec = this.Still ? Math.floor(t / 1000) / 60 % 1 : t / 60_000 % 1, min = t / 3600_000 % 1; if (on && !this.Still) this.busy = true;
    this.Dot(cx, cy, r - 14, al(this.Accent, (on ? .12 : .06) * q)); this.Arc(cx, cy, r + 7, 5, 0, Mo.Out(q), al(this.Accent, .5 * q), 0, 0, 60); this.Arc(cx, cy, r, 4, 0, 1, al(this.Accent, .2 * q)); this.Arc(cx, cy, r - 10, 2, 0, 1, al(this.Accent, .16 * q));
    if (t > 0) { this.Arc(cx, cy, r, 4, 0, Math.max(.002, sec) * q, al(this.Ink, q), on ? .55 : .2); this.Arc(cx, cy, r - 10, 2, 0, Math.max(.002, min) * q, al(this.Accent, .9 * q), .2); }
    const hand = (p: number, c: V4, from: number, th: number, glow: number) => { const s = Math.sin(p * TAU), k = -Math.cos(p * TAU); this.Line(cx + s * from, cy + k * from, cx + s * (r - 4), cy + k * (r - 4), th, al(c, q), glow, q, 0, 0, -3); return [cx + s * r, cy + k * r]; };
    if (b.mark > 0) hand(b.mark / 60_000 % 1, Tone.Amber, r - 22, 1.6, .3); const [px, py] = hand(sec, Tone.Ice, 12, 1.6, on ? .5 : .1); this.Arc(cx, cy, 5, 1.6, 0, 1, al(this.Ink, q), .2, 0, 0, -3); this.Dot(px, py, 4.4, al(Tone.Ice, q), on ? .8 : .2, -5);
    const s = Math.floor(t / 1000), hrs = Math.floor(s / 3600), z = (n: number) => String(n).padStart(2, '0'), big = digits(`${hrs ? hrs + ':' : ''}${hrs ? z(Math.floor(s / 60) % 60) : Math.floor(s / 60)}:${z(s % 60)}`), size = hrs ? 34 : 46, cw = size * .6, heard = this._heard;
    let tx = cx + r + 34; heard?.push(big); this._heard = null; const put = (c: string, sz: number, cell: number, yy: number, col: V4) => { const wide = /[:.]/.test(c) ? cell * .5 : cell; this.Text(c, Role.Numeral, sz, tx, yy, wide, col, d + .05, 1, -6, { center: true, hot: 0 }); tx += wide; };
    for (const c of big) put(c, size, cw, cy - size * .62, Tone.Ice); for (const c of digits(`.${Math.floor(t / 100) % 10}`)) put(c, size * .5, cw * .55, cy - size * .62 + size * .47, on ? this.Ink : Tone.Mist); this._heard = heard;
    if (b.note) this.Text(b.note, Role.Label, 14, cx + r + 36, cy + size * .62, x + w - cx - r - 36, Tone.Mist, d + .1, 1, 0, { hot: 0 });
  }
  /** The sun's way from one edge of the day to the other with the sun where it stands now, and the moon with its light on the right side. */
  private sky(b: Extract<Block, { type: 'sky' }>, x: number, y: number, w: number, d: number, q: number) {
    const h = Math.round(b.high * Math.max(.72, this.slim)), base = y + h - 26, R = Math.min(h - 42, w * .27), cx = x + w * .3, now = Date.now(), day = b.set > b.rise, p = day ? (now - b.rise) / (b.set - b.rise) : -1, up = p > 0 && p < 1, k = this.ease(b.key + '/p', up ? p : 0);
    this.Line(x, base, x + w * .6, base, 1.4, al(this.Accent, .6 * q), .15, q); this.Arc(cx, base, R, 1.4, .75, .5 * Mo.Out(q), al(this.Accent, .45 * q)); this.Arc(cx, base, R + 7, 4, .75, .5 * Mo.Out(q), al(this.Accent, .7 * q), 0, 0, 48);
    if (up) { this.Arc(cx, base, R, 2.4, .75, .5 * k * q, al(Tone.Amber, .95 * q), .45); const a = Math.PI * (1 - k), sx = cx + Math.cos(a) * R, sy = base - Math.sin(a) * R, beat = this.Still ? .4 : .5 + .5 * Math.sin(now / 900); this.Dot(sx, sy, 7.5, al(Tone.Amber, q), .9, -5); this.Arc(sx, sy, 12 + 3 * beat, 1.2, 0, 1, al(Tone.Amber, (.6 - .35 * beat) * q), .3, 0, 0, -4); this.Line(sx, sy + 12, sx, base, 1, al(Tone.Amber, .35 * q), 0, q, 5); }
    this.Text(b.label, Role.Label, 13.5, cx - R + 14, base - 28, 2 * R - 28, Tone.Mist, d + .1, 1, -2, { center: true, hot: 0 }); this.Text(b.riseText, Role.Numeral, 14, cx - R - 34, base + 7, 100, Tone.Ice, d + .06, 1, 0, { center: true, hot: 0 }); this.Text(b.setText, Role.Numeral, 14, cx + R - 66, base + 7, 100, Tone.Ice, d + .12, 1, 0, { center: true, hot: 0 });
    // the moon: for each line of it, the light runs from the edge the sun is on to where the shadow begins
    const mr = Math.min(34, h * .24), mx = x + w * .83, my = y + mr + 10, c = Math.cos(b.moon * TAU / 360), wax = b.moon < 180, n = 34; this.Dot(mx, my, mr, al(this.Accent, .14 * q), 0, -1); this.Arc(mx, my, mr + 5, 1.2, 0, Mo.Out(q), al(this.Accent, .5 * q), .15);
    for (let i = 0; i < n; i++) { const v = ((i + .5) / n * 2 - 1) * mr, e = Math.sqrt(mr * mr - v * v), a = wax ? c * e : -e, z = wax ? e : -c * e; if (z - a > .4) this.Line(mx + a, my + v, mx + z, my + v, 2 * mr / n + .5, al(Tone.Ice, .92 * q), 0, 1, 0, 0, -3); }
    const lit = al(Tone.Ice, .92 * q * Mo.Sat((1 - c) * 12)); this.Arc(mx, my, mr - .8, 1.8, wax ? 0 : .5, .5, lit, .15, 0, 0, -3);   // smooth where the lines end in steps
    for (let i = 0, px = 0, py = -mr; i < 14; i++) { const v = -Math.cos((i + 1) / 14 * Math.PI) * mr, e = Math.sqrt(Math.max(0, mr * mr - v * v)) * (wax ? c : -c); this.Line(mx + px, my + py, mx + e, my + v, 1.6, lit, 0, 1, 0, 0, -3); px = e; py = v; }
    this.Text(b.moonText, Role.Label, 14, x + w * .66, my + mr + 14, w * .34, Tone.Ice, d + .1, 1, 0, { center: true, hot: 0 }); this.Text(b.moonNote, Role.Label, 13, x + w * .66, my + mr + 33, w * .34, Tone.Mist, d + .14, 1, 0, { center: true, hot: 0 });
  }
  /** What is playing: the record, the words, three round buttons and the volume in cells that can be pressed. */
  private player(b: Extract<Block, { type: 'player' }>, x: number, y: number, w: number, d: number, q: number) {
    const airy = this.airy, on = b.on && !!b.title, R = airy ? 44 : 26, cx = x + R + 4, cy = y + R + 4, turn = this.Still || !on ? 0 : (performance.now() / 9000) % 1; if (on && !this.Still) this.busy = true;
    this.Dot(cx, cy, R - 4, al(this.Accent, (on ? .16 : .08) * q)); this.Arc(cx, cy, R, 1.6, 0, Mo.Out(q), al(this.Accent, .8 * q), on ? .5 : .15); this.Arc(cx, cy, R - 7, 1, 0, 1, al(this.Accent, .3 * q)); this.Arc(cx, cy, R - 12, 1, 0, 1, al(this.Accent, .22 * q));
    for (const a of [0, .5]) this.Arc(cx, cy, R - 5, 3, (a + turn) % 1, .17, al(this.Ink, (on ? .95 : .35) * q), on ? .5 : 0); this.Text(ICONS.music, Role.Icon, airy ? 24 : 16, cx - 20, cy - (airy ? 7.5 : 5), 40, on ? Tone.Ice : this.Ink, d, 1, -6, { center: true, hot: 0 });
    const tx = x + 2 * R + 24, tw = w - 2 * R - 24, t = this.Text(b.title || b.artist, Role.Title, airy ? 20 : 16.5, tx, y + (airy ? 6 : 2), tw, b.title ? Tone.Ice : Tone.Mist, d + .04, airy ? 2 : 1, -5); if (b.title) this.Text(b.artist, Role.Body, 14.5, tx, y + (airy ? 10 : 5) + t.H, tw, Tone.Mist, d + .08, 1);
    if (on && airy) for (let i = 0; i < 4; i++) { const h = this.Still ? 7 : 4 + 9 * Math.abs(Math.sin(performance.now() / (230 + i * 47) + i * 1.7)); this.Line(x + w - 26 + i * 6, y + 135, x + w - 26 + i * 6, y + 135 - h, 3, al(this.Ink, .85 * q), .2, 1, 0, 0, -3); }   // it says "playing", no more: the sound itself is not listened to
    const by = airy ? y + 128 : y + 82, mid = x + w / 2, round = (id: string, icon: string, word: string, bx: number, r: number, lit: boolean) => { const T = `b:${b.key}:${id}`, hot = this.Hover && this.In(bx - r, by - r, 2 * r, 2 * r), dn = hot && this.Pressed === T; this._heard?.push(word); this.Touches.push({ Id: T, X: bx - r, Y: by - r, W: 2 * r, H: 2 * r });
      this.Dot(bx, by, r - 3, al(this.Accent, (lit ? .5 : hot ? .34 : .12) * q), 0, dn ? 0 : -2); this.Arc(bx, by, r, 1.5, 0, 1, al(hot || lit ? this.Ink : this.Accent, (hot || lit ? 1 : .7) * q), hot || lit ? .5 : .1, 0, 0, dn ? 0 : -3); this.Text(icon, Role.Icon, r * .74, bx - r, by - r * .24, 2 * r, Tone.Ice, d + .1, 1, dn ? -2 : -7, { center: true, hot: 0 }); };
    const br = airy ? 26 : 20, sr = airy ? 19 : 16, gap = airy ? 66 : 52; round('prev', ICONS_PLAY.prev, b.words.prev, mid - gap, sr, false); round('play', b.on ? ICONS_PLAY.pause : ICONS_PLAY.play, b.words.play, mid, br, b.on); round('next', ICONS_PLAY.next, b.words.next, mid + gap, sr, false);
    if (b.long > 0) { this.song(b, x, airy ? y + 178 : y + 124, w, d, q); y += 34; }
    const vy = airy ? y + 188 : y + 132, vx = x + 40, vw = w - 92, n = 25, cw = vw / n, v = this.ease(b.key + '/v', b.volume), over = this.Hover && this.In(vx, vy - 12, vw, 24); const mh = this.Hover && this.In(x, vy - 14, 32, 28); this.Touches.push({ Id: `b:${b.key}:mute`, X: x, Y: vy - 14, W: 32, H: 28 }); this._heard?.push(b.words.mute);
    this.Text(b.muted ? ICONS_PLAY.off : ICONS.sound, Role.Icon, 18, x, vy - 6, 32, b.muted ? Tone.Amber : mh ? Tone.Ice : this.Ink, d + .14, 1, -4, { center: true, hot: 0 });
    for (let i = 0; i < n; i++) { const lit = v * n > i + .25, hx = vx + i * cw, aim = over && this.Mouse.x >= hx; this.Line(hx + cw / 2, vy + 7, hx + cw / 2, vy - 3 - 6 * (i / n), cw * .56, al(b.muted ? Tone.Faint : lit ? this.Ink : this.Accent, (lit ? .95 : aim ? .5 : .2) * q), lit && !b.muted ? .22 : 0, 1, 0, 0, -3); this.Touches.push({ Id: `b:${b.key}:v.${(i + 1) * 4}`, X: hx, Y: vy - 12, W: cw, H: 24 }); }
    this.Text(`${Math.round(b.volume * 100)} %`, Role.Numeral, 15, x + w - 50, vy - 9, 50, b.muted ? Tone.Faint : Tone.Ice, d + .14, 1, -3, { right: true, hot: 0 }); this._heard?.push(b.words.volume);
  }
  /** How far the song is. It runs on by itself between two looks, and only a real jump moves it. */
  private songs = new Map<string, { at: number; t: number; told: number; name: string }>();
  private song(b: Extract<Block, { type: 'player' }>, x: number, y: number, w: number, d: number, q: number) {
    const now = performance.now(); let s = this.songs.get(b.key); if (!s || s.name !== b.title) this.songs.set(b.key, s = { at: b.at, t: now, told: b.at, name: b.title }); if (b.on) s.at += (now - s.t) / 1000; s.t = now;
    if (s.told !== b.at) { s.told = b.at; if (Math.abs(b.at - s.at) > 1.6 || !b.on) s.at = b.at; } s.at = Math.min(b.long, s.at); if (b.on && !this.Still) this.busy = true;
    const say = (v: number) => { const n = Math.floor(v); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; }, sx = x + 48, sw = w - 96, p = this.ease(b.key + '/s', s.at / b.long), hx = sx + sw * p * q, over = this.Hover && this.In(sx, y - 11, sw, 22), hot = this.Warm(b.key + '/s', over);
    this.Text(say(s.at), Role.Numeral, 14, x, y - 8, 44, Tone.Mist, d + .12, 1, -3, { hot: 0 }); this.Text(say(b.long), Role.Numeral, 14, x + w - 44, y - 8, 44, Tone.Faint, d + .12, 1, -3, { right: true, hot: 0 });
    this.Line(sx, y, sx + sw * q, y, 3, al(this.Accent, (.22 + .14 * hot) * q)); this.Line(sx, y, hx, y, 3, al(this.Ink, .95 * q), .35, 1, 0, 0, -3); this.Dot(hx, y, 3.6 + 2 * hot, al(Tone.Ice, q), .6, -6); if (over) this.Line(this.Mouse.x, y - 6, this.Mouse.x, y + 6, 1.4, al(Tone.Ice, .8 * q), .3, 1, 0, 0, -5);
    for (let i = 0; i < 100; i += 2) this.Touches.push({ Id: `b:${b.key}:s.${i}`, X: sx + sw * i / 100, Y: y - 11, W: sw / 50, H: 22 });
  }
  /** Very little room: only the two figures, without the picture. */
  private bareFlow = false;
  private slides = new Map<string, { n: number; at: number; every: number }>();
  /** Traffic both ways: the two figures, and under them one picture of the last 48 looks that slides along with time. */
  private traffic(b: Extract<Block, { type: 'flow' }>, x: number, y: number, w: number, d: number, q: number) {
    const now = performance.now(), h = Math.round(b.high * Math.max(.66, this.slim)), top = y + FlowTop, half = w / 2, cIn = this.Accent, cOut = Tone.Good, n = b.in.length, m = b.out.length, last = (v: number[]) => v[v.length - 1] ?? 0, share = b.unit === 'share', say = (v: number) => share ? `${Math.round(v * 100)} %` : Readings.Rate(v);
    let s = this.slides.get(b.key); if (!s) this.slides.set(b.key, s = { n: b.n, at: now - b.every, every: b.every }); else if (s.n !== b.n) { const gap = now - s.at; if (gap > 200 && gap < b.every * 3) s.every += (gap - s.every) * .3; s.n = b.n; s.at = now; }
    const phase = this.Still ? 1 : Math.min(1, (now - s.at) / s.every); if (phase < 1) this.busy = true;
    const side = (sx: number, down: boolean, label: string, v: number, c: V4) => {
      const [num, unit] = say(v).split(' '), ax = sx + 8, ay = y + 9, k = down ? 1 : -1; if (share) { this.Dot(ax - 2, ay, 3.4, al(c, q), .4, -3); } else { this.Line(ax, ay - 7 * k, ax, ay + 6 * k, 1.6, al(c, q), 0, 1, 0, 0, -3); this.Line(ax - 5.5, ay + .5 * k, ax, ay + 6.5 * k, 1.6, al(c, q), 0, 1, 0, 0, -3); this.Line(ax + 5.5, ay + .5 * k, ax, ay + 6.5 * k, 1.6, al(c, q), 0, 1, 0, 0, -3); }
      this.Text(label, Role.Label, 14, sx + 24, y, half - 30, Tone.Mist, d, 1); const t = this.Roll(b.key + label, num, Role.Numeral, 28, sx, y + 20, half - 60, Tone.Ice, d + .04, 1, -6, { hot: 0 }); this.Text(unit ?? '', Role.Label, 14, sx + t.W + 7, y + 33, 60, al(c, 1), d + .04, 1, -4, { hot: 0 });
    };
    side(x, true, b.inLabel, last(b.in), cIn); side(x + half + 14, false, b.outLabel, last(b.out), cOut); this.Line(x + half, y + 2, x + half, y + 48, 1, al(this.Accent, .28 * q));
    if (this.bareFlow) return;
    // each side has its own scale, written at its far line
    const nice = (v: number) => { v = Math.max(1e4, v); const p = Math.pow(10, Math.floor(Math.log10(v))); return (v <= p ? 1 : v <= 2 * p ? 2 : v <= 5 * p ? 5 : 10) * p; }, scale = (key: string, v: number[]) => { if (share) return [1, 1]; const to = Math.log10(nice(Math.max(0, ...v) * 1.05)); return [Math.pow(10, this.ease(b.key + key, to)), Math.pow(10, to)]; };
    const [sIn, tIn] = scale('/a', b.in), [sOut, tOut] = scale('/b', b.out), F = this.E.Flow, mid = share ? .5 : .58; F.fill(0); for (let i = 0; i < n; i++) F[48 - n + i] = Math.min(1, b.in[i] / sIn); for (let i = 0; i < m; i++) F[96 - m + i] = Math.min(1, b.out[i] / sOut);
    const my = top + h * mid; for (const [ly, a, dash] of [[top + 7, .20, 6], [top + 7 + (h * mid - 7) / 2, .12, 6], [my, .55, 0], ...(share ? [[my + 9, .20, 6], [top + h - 7, .55, 0]] : [[top + h - 7, .20, 6]])]) this.Line(x, ly, x + w, ly, 1, al(this.Accent, a * q), 0, q, dash);
    for (let i = 1; i < 6; i++) this.Line(x + w * i / 6, top + 7, x + w * i / 6, top + h - 7, 1, al(this.Accent, .07 * q));
    if (n > 1) this.E.Quad(Fx.Flow, x, top, w, h, al(cIn, 1), [q, phase, mid, 48 - n], [w, h, share ? 1 : 0, 0], cOut, null, -3);
    const lab = (s2: string, ly: number, c: V4) => this.Text(s2, Role.Label, 12, x, ly, 90, al(c, .85), d + .1, 1, -5, { hot: 0 }); if (!share) { lab(say(tIn), top - 9, cIn); lab(say(tOut), top + h - 5, cOut); }   // a share always ends at 100 %
    if (n > 1) { const a = 46 + phase - 1, e = a - 46 + 1, dot = (o: number, up: number, c: V4) => { const v = Mo.Mix(F[o + 46], F[o + 47], e), dy = share && up < 0 ? top + h - 7 - v * (h * (1 - mid) - 16) : my - up * v * ((up > 0 ? h * mid : h * (1 - mid)) - 7); this.Dot(x + w, dy, 3, al(Tone.Ice, q), .5, -6); this.Arc(x + w, dy, 6.5, 1.2, 0, 1, al(c, .8 * q), .3, 0, 0, -6); }; dot(0, 1, cIn); dot(48, -1, cOut); }
  }
  private chart(b: Extract<Block, { type: 'chart' }>, x: number, y: number, w: number, d: number, q: number) {
    const c = this.tint(b.tone, this.Ink), top = y + 26, h = 60, v = b.values, l = Math.min(w * .5, this.Text(b.label, Role.Label, 14, x, y, w * .5, Tone.Mist, d, 1).W) + 12; if (b.text) this.Text(b.text, Role.Numeral, this.T.Fit(b.text, Role.Numeral, 15, w - l), x + l, y, w - l, Tone.Ice, d, 1, 0, { right: true, hot: 0 });
    for (let i = 0; i <= 2; i++) this.Line(x, top + h * i / 2, x + w, top + h * i / 2, 1, al(this.Accent, (i === 2 ? .35 : .13) * q), 0, q); if (!v.length) return;
    const most = this.ease(b.key + '/max', b.max > 0 ? b.max : Math.max(1e-9, ...v) * 1.1) || 1, Y = (a: number) => top + h - Math.min(1, Math.max(0, a / most)) * h * q;
    if (b.style === 'bars') { const bw = w / v.length; v.forEach((a, i) => { const px = x + (i + .5) * bw, yy = Y(a); if (top + h - yy > .5) this.Line(px, top + h, px, yy, Math.max(1.5, Math.min(18, bw * .6)), al(c, .85 * q), .2, 1, 0, 0, -2); }); return; }
    const step = w / (b.keep - 1), x0 = x + w - (v.length - 1) * step;
    for (let i = 0; i < v.length; i++) { const px = x0 + i * step, py = Y(v[i]); this.Line(px, top + h, px, py, 1, al(c, .16 * q)); if (i) this.Line(px - step, Y(v[i - 1]), px, py, 1.8, al(c, q), .35, 1, 0, 0, -3); }
    this.Dot(x + w, Y(v[v.length - 1]), 2.8, al(Tone.Ice, q), .4, -4);
  }
}
registerKind('live', ({ E, T }) => new LivePanel(E, T));
