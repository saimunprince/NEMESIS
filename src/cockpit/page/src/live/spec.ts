// A window described by data alone: a backend (or a local module) says what is in it and the cockpit draws it. See PROTOCOL.md.
// What arrives here may come from another program, so everything is checked, cut to size and turned into plain words and numbers.
export type LiveTone = 'normal' | 'good' | 'warn' | 'quiet' | 'accent';
export interface LiveItem { id: string; title: string; note: string; value: string; tone: LiveTone; done: boolean; share: number; /** A name from ICONS (engine/icons.ts), or a letter. */ icon: string; /** A small picture before the words. */ img: string; /** A switch at the end of the row, or null for none. */ on: boolean | null; /** What else can be done with this row. */ acts: LiveButton[] }
/** `confirm`: asked in the button's own place before the press counts. */
export interface LiveButton { id: string; label: string; on: boolean; tone: LiveTone; confirm: string; /** Put on the clipboard, or opened in the browser, by the cockpit itself; the core is not told. */ copy: string; link: string }
export interface LogLine { at: string; text: string; tone: LiveTone }
export interface Shot { id: string; src: string; label: string }
/** A field of a form. There is no kind for passwords: a core that needs one must not ask for it here. */
export interface Field { id: string; label: string; kind: 'text' | 'long' | 'number' | 'date' | 'time' | 'choice' | 'switch' | 'multi' | 'slider' | 'file'; value: string; options: string[]; hint: string; needed: boolean; max: number; min: number; step: number; unit: string; tall: boolean; error: string; /** Which files: 'image' for pictures only. */ accept: string }
export interface ModelPart { id: string; label: string; value: string; kind: 'chip' | 'sticks' | 'disk' | 'card' | 'node' | 'world'; share: number; cells: number[]; tone: LiveTone }
/** A day with something in it: how much, and in what tone. */
export interface CalDay { date: string; n: number; tone: LiveTone }
/** `tab`: the block is only there while that tab of the window is chosen. */
export type Block = { tab?: string } & (
  | { type: 'tabs'; key: string; items: { id: string; label: string }[]; on: string }
  | { type: 'calendar'; key: string; month: string; pick: string; days: CalDay[] }
  /** Something long to read (a mail, a note): it turns pages. Lines that start with #, - or > are set as such. */
  | { type: 'doc'; key: string; text: string; high: number }
  /** `live`: the core hears every change (item "change"), not only the sent form. */
  | { type: 'form'; key: string; items: Field[]; submit: string; live: boolean }
  /** Lines that keep coming; the newest stays in view. A patch adds some with `push`. */
  | { type: 'log'; key: string; lines: LogLine[]; keep: number; show: number; empty: string }
  /** Small pictures side by side, each can be pressed. */
  | { type: 'grid'; key: string; items: Shot[]; cols: number; rows: number; empty: string }
  | { type: 'image'; key: string; src: string; alt: string; high: number }
  | { type: 'map'; key: string; points: { id: string; label: string; lat: number; lon: number; tone: LiveTone }[]; lines: { at: [number, number][]; tone: LiveTone }[]; high: number }
  /** A hologram: a PC or a network, made of parts. `flow` is how busy the line is each way, 0..1. */
  | { type: 'model'; key: string; shape: 'machine' | 'network'; parts: ModelPart[]; flow: { in: number; out: number }; high: number }
  | { type: 'text'; key: string; text: string; big: boolean; tone: LiveTone }
  | { type: 'facts'; key: string; items: { label: string; value: string; tone: LiveTone }[]; /** Side by side, up to four. */ tiles: boolean }
  | { type: 'list'; key: string; items: LiveItem[]; rows: number; empty: string; /** The sign over the words of an empty list. */ icon: string; check: boolean; press: boolean; find: boolean; /** How many lines a note may take. */ lines: number }
  | { type: 'table'; key: string; columns: string[]; rows: string[][]; show: number }
  | { type: 'chart'; key: string; label: string; style: 'line' | 'bars'; values: number[]; max: number; keep: number; text: string; tone: LiveTone }
  /** What is playing, with its buttons and the volume in cells. Presses: prev, play, next, mute, v.<0..100>. */
  | { type: 'player'; key: string; title: string; artist: string; on: boolean; volume: number; muted: boolean; at: number; long: number; words: { prev: string; play: string; next: string; mute: string; volume: string } }
  /** Traffic both ways, in bytes a second: `in` above the line, `out` below it. `n` counts the values so far, so a new one can slide in. */
  | { type: 'flow'; key: string; inLabel: string; outLabel: string; in: number[]; out: number[]; n: number; every: number; high: number; /** `share`: values are 0..1 and both sides end at 100 %. */ unit: 'rate' | 'share' }
  /** A dial that counts by itself, drawn smoothly without a patch for every step. `since`: ms since 1970 when it began to run, 0 while it stands; `had`: ms counted before that; `mark`: where on the way a needle stays, 0 for none. */
  | { type: 'dial'; key: string; since: number; had: number; mark: number; note: string; high: number }
  /** The sun's way over a day and the moon as it looks. `rise` and `set` in ms since 1970, 0 when it does neither; `moon` 0..360: 0 new, 180 full. */
  | { type: 'sky'; key: string; rise: number; set: number; riseText: string; setText: string; label: string; moon: number; moonText: string; moonNote: string; high: number }
  | { type: 'progress'; key: string; label: string; value: number; text: string; tone: LiveTone }
  | { type: 'buttons'; key: string; items: LiveButton[] });
/** `busy`: what is being waited for. `error`: what went wrong; the window then offers to try again. */
export interface WindowSpec { id: string; title: string; note: string; size: 's' | 'm' | 'l'; blocks: Block[]; busy: string; error: string }

type Any = any;
const word = (v: unknown, max = 200) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max);
/** Ids go back and forth in button names, so they keep to letters, digits and a few marks. */
export const cleanId = (v: unknown) => word(v, 80).replace(/[^\w.\-@ ]/g, '_');
const num = (v: unknown, lo: number, hi: number, or: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or;
const list = (v: unknown, max: number): Any[] => Array.isArray(v) ? v.slice(0, max) : [];
const tone = (v: unknown): LiveTone => v === 'good' || v === 'warn' || v === 'quiet' || v === 'accent' ? v : 'normal';
const values = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(-max) : []).map(x => num(x, -1e15, 1e15, 0));

const button = (x: Any, n: number): LiveButton => ({ id: cleanId(x?.id ?? n), label: word(x?.label, 40), on: x?.on === true, tone: tone(x?.tone), confirm: word(x?.confirm, 40), copy: typeof x?.copy === 'string' ? x.copy.slice(0, 20000) : '', link: typeof x?.link === 'string' && /^https?:\/\/[^\s]{1,2000}$/i.test(x.link) ? x.link : '' });
/** An SVG is only ever drawn as a picture, where the browser runs nothing in it and fetches nothing for it. */
const Picture = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+=*$/;
const line = (x: Any): LogLine => ({ at: word(x?.at, 20), text: word(typeof x === 'string' ? x : x?.text, 600).replace(/\n/g, ' '), tone: tone(x?.tone) });
function item(x: Any, i: number): LiveItem { return { img: typeof x?.img === 'string' && x.img.length < 200000 && Picture.test(x.img) ? x.img : '', on: typeof x?.on === 'boolean' ? x.on : null, acts: list(x?.acts, 4).map(button), id: cleanId(x?.id ?? i), title: word(x?.title), note: word(x?.note, 600), value: word(x?.value, 60), tone: tone(x?.tone), done: x?.done === true, share: num(x?.share, 0, 1, -1), icon: word(x?.icon, 12) }; }
const place = (p: Any) => typeof p?.lat === 'number' && typeof p?.lon === 'number' && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
const Kinds = ['text', 'long', 'number', 'date', 'time', 'choice', 'switch', 'multi', 'slider', 'file'];
function field(f: Any): Field {
  const kind = Kinds.includes(f?.kind) ? f.kind as Field['kind'] : 'text', options = kind === 'choice' || kind === 'multi' ? list(f.options, kind === 'choice' ? 300 : 12).map(o => word(o, 60)).filter(Boolean) : [], slide = kind === 'slider', max = slide ? num(f?.max, -1e9, 1e9, 100) : Math.round(num(f?.max, 1, kind === 'long' ? 65536 : 4000, kind === 'long' ? 2000 : 200)), min = slide ? Math.min(max, num(f?.min, -1e9, 1e9, 0)) : 0;
  let value = kind === 'switch' ? (f?.value === true ? 'on' : '') : kind === 'multi' ? list(f?.value, 12).map(o => word(o, 60)).filter(o => options.includes(o)).join('\n') : slide ? String(num(f?.value, min, max, min)) : kind === 'file' ? '' : word(f?.value, max); if (kind === 'choice' && !options.includes(value)) value = ''; if (kind === 'date' && !/^\d{4}-\d\d-\d\d$/.test(value) || kind === 'time' && !/^\d\d:\d\d$/.test(value)) value = '';
  return { id: cleanId(f?.id).replace(/[:=]/g, '_'), label: word(f?.label, 80), kind, value, options, hint: word(f?.hint, 120), needed: f?.needed === true, max, min, step: num(f?.step, 1e-6, 1e9, 1), unit: word(f?.unit, 12), tall: f?.tall === true, accept: word(f?.accept, 80), error: word(f?.error, 120) };
}
/** What a field holds, as the core gets it. */
export const fieldValue = (f: Field, v: string): unknown => f.kind === 'switch' ? v === 'on' : f.kind === 'multi' ? v.split('\n').filter(Boolean) : f.kind === 'slider' ? Number(v) : f.kind === 'file' ? (v ? JSON.parse(v) : null) : f.kind === 'number' ? (v.trim() === '' ? null : Number(v.replace(',', '.'))) : v;
export const fieldWrong = (f: Field, v: string) => f.needed && !v.trim() && f.kind !== 'switch' || f.kind === 'number' && !!v.trim() && !Number.isFinite(Number(v.replace(',', '.')));
const Day = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, Month = /^\d{4}-(0[1-9]|1[0-2])$/;
function block(b: Any, i: number): Block | null { const r = one(b, i), t = cleanId(b?.tab); if (r && t && r.type !== 'tabs') r.tab = t; return r; }
function one(b: Any, i: number): Block | null {
  const key = cleanId(b?.key ?? `b${i}`).replace(/:/g, '_');
  switch (b?.type) {
    case 'tabs': { const items = list(b.items, 6).map((x, n) => ({ id: cleanId(x?.id ?? n), label: word(x?.label, 30) })), on = cleanId(b.on); return { type: 'tabs', key, items, on: items.some(x => x.id === on) ? on : items[0]?.id ?? '' }; }
    case 'calendar': return { type: 'calendar', key, month: Month.test(b.month) ? b.month : '', pick: Day.test(b.pick) ? b.pick : '', days: list(b.days, 400).filter(d => Day.test(d?.date)).map(d => ({ date: d.date, n: Math.round(num(d.n, 1, 99, 1)), tone: tone(d.tone) })) };
    case 'doc': return { type: 'doc', key, text: word(b.text, 60000), high: num(b.high, 120, 640, 360) };
    case 'text': return { type: 'text', key, text: word(b.text, 1200), big: b.big === true, tone: tone(b.tone) };
    case 'facts': return { type: 'facts', key, items: list(b.items, 16).map(x => ({ label: word(x?.label, 60), value: word(x?.value, 160), tone: tone(x?.tone) })), tiles: b.tiles === true };
    case 'list': return { type: 'list', key, items: list(b.items, 500).map(item), rows: Math.round(num(b.rows, 1, 20, 8)), empty: word(b.empty, 400), icon: word(b.icon, 12), check: b.check === true, press: b.press === true, find: b.find === true, lines: Math.round(num(b.lines, 1, 4, 1)) };
    case 'log': { const keep = Math.round(num(b.keep, 10, 1000, 300)); return { type: 'log', key, lines: (Array.isArray(b.lines) ? b.lines.slice(-keep) : []).map(line), keep, show: Math.round(num(b.show, 3, 30, 10)), empty: word(b.empty) }; }
    case 'grid': return { type: 'grid', key, items: list(b.items, 120).map((x, n) => ({ id: cleanId(x?.id ?? n), src: typeof x?.src === 'string' && x.src.length < 400000 && Picture.test(x.src) ? x.src : '', label: word(x?.label, 60) })), cols: Math.round(num(b.cols, 2, 5, 3)), rows: Math.round(num(b.rows, 1, 4, 2)), empty: word(b.empty) };
    case 'table': { const columns = list(b.columns, 6).map(x => word(x, 60)); return { type: 'table', key, columns, rows: list(b.rows, 500).map(r => list(r, columns.length).map(x => word(x, 120))), show: Math.round(num(b.show, 1, 20, 8)) }; }
    case 'player': return { type: 'player', key, title: word(b.title, 200), artist: word(b.artist, 120), on: b.on === true, volume: num(b.volume, 0, 1, 0), muted: b.muted === true, at: num(b.at, 0, 1e6, 0), long: num(b.long, 0, 1e6, 0), words: { prev: word(b.words?.prev, 30), play: word(b.words?.play, 30), next: word(b.words?.next, 30), mute: word(b.words?.mute, 30), volume: word(b.words?.volume, 30) } };
    case 'flow': return { type: 'flow', key, inLabel: word(b.inLabel, 30), outLabel: word(b.outLabel, 30), in: values(b.in, 48).map(v => Math.max(0, v)), out: values(b.out, 48).map(v => Math.max(0, v)), n: Math.round(num(b.n, 0, 1e12, 0)), every: num(b.every, 200, 60000, 1000), high: num(b.high, 80, 320, 150), unit: b.unit === 'share' ? 'share' : 'rate' };
    case 'chart': { const keep = Math.round(num(b.keep, 2, 120, 60)); return { type: 'chart', key, label: word(b.label, 60), style: b.style === 'bars' ? 'bars' : 'line', values: values(b.values, keep), max: num(b.max, 0, 1e15, 0), keep, text: word(b.text, 60), tone: tone(b.tone) }; }
    case 'dial': return { type: 'dial', key, since: num(b.since, 0, 1e14, 0), had: num(b.had, 0, 1e12, 0), mark: num(b.mark, 0, 1e12, 0), note: word(b.note, 60), high: num(b.high, 120, 320, 190) };
    case 'sky': return { type: 'sky', key, rise: num(b.rise, 0, 1e14, 0), set: num(b.set, 0, 1e14, 0), riseText: word(b.riseText, 30), setText: word(b.setText, 30), label: word(b.label, 60), moon: num(b.moon, 0, 360, 0), moonText: word(b.moonText, 40), moonNote: word(b.moonNote, 40), high: num(b.high, 110, 320, 150) };
    case 'progress': return { type: 'progress', key, label: word(b.label, 80), value: num(b.value, 0, 1, 0), text: word(b.text, 60), tone: tone(b.tone) };
    case 'form': { const seen = new Set<string>(); return { type: 'form', key, live: b.live === true, submit: word(b.submit, 40), items: list(b.items, 12).map(field).filter(f => !!f.id && !seen.has(f.id) && !!seen.add(f.id)) }; }
    case 'image': return { type: 'image', key, src: typeof b.src === 'string' && b.src.length < 8e6 && Picture.test(b.src) ? b.src : '', alt: word(b.alt), high: num(b.high, 60, 520, 260) };
    case 'map': return { type: 'map', key, high: num(b.high, 120, 520, 260), points: list(b.points, 200).filter(place).map((p, n) => ({ id: cleanId(p.id ?? n), label: word(p.label, 60), lat: p.lat, lon: p.lon, tone: tone(p.tone) })),
      lines: list(b.lines, 60).map(l => ({ tone: tone(l?.tone), at: list(l?.at, 2000).filter(a => Array.isArray(a) && place({ lat: a[0], lon: a[1] })).map(a => [a[0], a[1]] as [number, number]) })).filter(l => l.at.length > 1) };
    case 'model': return { type: 'model', key, shape: b.shape === 'network' ? 'network' : 'machine', high: num(b.high, 120, 520, 230), flow: { in: num(b.flow?.in, 0, 1, 0), out: num(b.flow?.out, 0, 1, 0) },
      parts: list(b.parts, 12).map((p, n) => ({ id: cleanId(p?.id ?? n), label: word(p?.label, 40), value: word(p?.value, 40), kind: ['chip', 'sticks', 'disk', 'card', 'world'].includes(p?.kind) ? p.kind : 'node', share: num(p?.share, 0, 1, 0), cells: values(p?.cells, 64).map(v => num(v, 0, 1, 0)), tone: tone(p?.tone) })) };
    case 'buttons': return { type: 'buttons', key, items: list(b.items, 8).map(button) };
  }
  return null;
}
/** Null when there is nothing usable in it. */
export function cleanWindow(w: Any): WindowSpec | null {
  const id = cleanId(w?.id); if (!id) return null; const seen = new Set<string>();
  const blocks = list(w.blocks, 12).map(block).filter((b): b is Block => !!b && !seen.has(b.key) && !!seen.add(b.key));
  return { id, title: word(w.title, 60) || id, note: word(w.note, 40), size: w.size === 's' || w.size === 'l' ? w.size : 'm', blocks, busy: word(w.busy, 120), error: word(w.error, 300) };
}
/** Puts changes into an open window: `blocks` is { key: { the fields that changed } }, and a chart's `push` adds one value. */
export function patchWindow(s: WindowSpec, d: Any): void {
  if (d?.title != null) s.title = word(d.title, 60) || s.title; if (d?.note != null) s.note = word(d.note, 40); if (d?.busy != null) s.busy = word(d.busy, 120); if (d?.error != null) s.error = word(d.error, 300);
  if (!d?.blocks || typeof d.blocks !== 'object') return;
  s.blocks = s.blocks.map((b, i) => {
    const c = Object.prototype.hasOwnProperty.call(d.blocks, b.key) ? d.blocks[b.key] : null; if (!c || typeof c !== 'object') return b;
    const m: Any = { ...b, ...c, type: b.type, key: b.key }; if (b.type === 'flow' && Array.isArray(c.push)) { m.in = [...b.in, c.push[0]]; m.out = [...b.out, c.push[1]]; m.n = b.n + 1; } if (b.type === 'chart' && typeof c.push === 'number') m.values = [...b.values, c.push]; if (b.type === 'log' && Array.isArray(c.push)) m.lines = [...b.lines, ...c.push.slice(-b.keep)]; return block(m, i) ?? b;
  });
}
