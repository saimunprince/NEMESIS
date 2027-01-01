// The windows this computer can fill by itself, without a backend. Each says what it shows and how often it looks again while open.
import { type Power, type Program, find, powerOf, unwanted, wanted } from './programs';
import { NX } from '../features/strings';
import { sketch } from '../features/sketch';
import { exact, getLang } from '../i18n';
import { Readings, type ReadingsSample } from '../cockpit/readings';
import { IX } from '../interact/strings';
import { S } from '../strings';
import { type Tasks, type Task, sameDay } from './tasks';
import { type Notices } from './notices';
import { type Layouts, type Look } from './layouts';
import { LX } from './strings';
import { net, noteNet } from './flow';
import type { Future } from '../features/future';
import { PAGE_IDS, pageModules, pageTitle } from '../features/pages';
import { Inside, windowHere } from '../inside';

export interface HubHost {
  open(spec: unknown): void; patch(id: string, d: unknown): void; isOpen(id: string): boolean; asleep(): boolean;
  readings(): Promise<ReadingsSample | null>; tasks: Tasks; addTask(): void; notices: Notices;
  layouts: Layouts; look(): Look; use(l: Look): void; act(id: string): void; lit(id: string): boolean; toast(text: string, tone: 'good' | 'warn', acts?: [string, () => void][]): void;
  /** Questions still open, and what a press on one or on a notice does. */
  /** How things stand with the backend. */
  link(): 'none' | 'online' | 'waiting' | 'refused';
  /** The core's pages, actions and voice (src/bridge). */
  /** Opens the settings at one of their pages. */
  settings(page: string): void;
  /** The windows the core itself offers. */
  offers(): { id: string; title: string }[];
  /** Says something that can't wait: a notice, a line at the top and a sound, unless it is quiet. */
  alert(title: string, text: string, act: string): void;
  /** Set by the pages of src/features. */
  future?: Future;
  everything(): any; tab(t: string): void; page(id: string): void; run(id: string): void; mode(id: string): void; noticeAct(id: string, act: string): void;
  asks(): { id: string; title: string }[]; askAgain(id: string): void; noticed(id: string): void;
}
export interface Module { every: number; spec(): any; look?(): Promise<any>; press?(block: string, item: string, values?: Record<string, unknown>, act?: string, on?: boolean): void }

export async function live(topic: string): Promise<any> {
  if (window.cockpit) return window.cockpit.live?.(topic) ?? null;
  try { const r = await fetch('/__live?topic=' + topic); return r.ok ? await r.json() : null; } catch { return null; }
}
const pct = (v: number) => `${v < 9.95 ? v.toFixed(1) : Math.round(v)} %`;
export const fileSize = (n: number): string => n < 1e6 ? Math.max(1, Math.round(n / 1e3)) + ' KB' : size(n);
const size = (b: number) => Inside ? b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`;
const bits = (mbit: number) => mbit >= 1000 ? `${+(mbit / 1000).toFixed(1)} Gbit/s` : `${Math.round(mbit)} Mbit/s`;

const letter = (s: string) => (/[\p{L}\p{N}]/u.exec(s)?.[0] ?? '?').toUpperCase();
/** What a file is, by its name's ending. */
const Kinds: [RegExp, string][] = [[/\.(png|jpe?g|gif|webp|bmp|svg|ico|heic|tiff?|psd|ai)$/i, 'picture'], [/\.(mp4|mkv|mov|avi|webm|wmv|m4v)$/i, 'video'], [/\.(mp3|wav|flac|ogg|m4a|aac|opus)$/i, 'music'], [/\.(zip|rar|7z|tar|gz|xz|iso|deb|apk)$/i, 'package'], [/\.(exe|msi|bat|cmd|lnk|appimage)$/i, 'app'], [/\.(xlsx?|csv|ods)$/i, 'sheet'], [/\.(js|ts|tsx|jsx|py|php|html?|css|json|xml|ya?ml|cs|cpp|c|h|java|go|rs|sh|ps1|sql)$/i, 'code'], [/\.(txt|md|log|ini|cfg)$/i, 'text']];
const fileIcon = (name: string) => Kinds.find(k => k[0].test(name))?.[1] ?? 'file';
const clipIcon = (t: string) => { const s = t.trim(); return /^(https?:\/\/|www\.)\S+$/i.test(s) ? 'link' : /^[^\s@]+@[^\s@]+\.\w+$/.test(s) ? 'mail' : /^#[0-9a-f]{3,8}$/i.test(s) ? 'colour' : /^[+\-\d\s.,()]+$/.test(s) ? 'number' : /^[A-Za-z]:\\|^\/\w+\//.test(s) ? 'folder' : 'text'; };

/** "3:30 PM", with the day when it isn't today, and an end time when there is one. */
export function taskWhen(t: Task, now = Date.now()): string {
  if (t.at == null) return ''; const d = new Date(t.at); return (sameDay(t.at, now) ? '' : S.day(d) + ', ') + S.clock(d) + (t.until != null ? ` – ${S.clock(new Date(t.until))}` : '') + (t.every ? `  ·  ${NX.f.again[t.every[0] as 'd']}` : '');
}

/** "ws://127.0.0.1:47931/#code", as Jarvis copies it. This computer only. */
export function saveLink(text: string): boolean {
  const m = /^(ws:\/\/(?:127\.0\.0\.1|localhost):\d{1,5})\/?#([\w-]{16,200})$/.exec(text.trim()); if (!m) return false;
  try { localStorage.setItem('cockpit.backend', 'ws'); localStorage.setItem('cockpit.backend.url', m[1]); localStorage.setItem('cockpit.backend.token', m[2]); return true; } catch { return false; }
}

/** What usually waits at a port, for those whose program this account may not see. */
export const Served: Record<number, string> = { 22: 'SSH', 53: 'DNS', 80: 'Web', 443: 'Web', 631: 'Printers', 3306: 'MySQL', 5432: 'PostgreSQL', 6379: 'Redis', 27017: 'MongoDB', 33060: 'MySQL' };
export class Hub {
  static readonly Ids = ['tasks', 'notices', 'apps', 'network', 'device', 'files', 'media', 'clipboard', 'windows', 'programs', 'layouts', 'link', 'welcome', 'pages', ...PAGE_IDS].filter(windowHere);
  /** What a window is called in the interface's language. */
  static Name(id: string): string { return IX.live.names[id] ?? pageTitle(id) ?? id; }
  private byMemory = false; private netTab: 'now' | 'who' | 'doors' = 'now'; private whoAt = 0; private seen: any = null; private net: any = undefined; private netAt = 0; private timers = new Map<string, number>(); private mods: Record<string, Module>;
  constructor(private host: HubHost) {
    setTimeout(() => void this.loadPrograms().catch(() => {}), 5000); const L = () => IX.live, H = host;
    const taskBar = () => { const n = H.tasks.list.length, k = H.tasks.list.filter(t => t.done).length; return n ? { label: LX.done, value: k / n, text: `${k} / ${n}`, tone: k === n ? 'good' : 'normal' } : { label: '', value: 0, text: '' }; };
    const taskItems = () => H.tasks.sorted.map(t => ({ acts: [{ id: 'del', label: NX.f.drop, confirm: NX.sure }], id: t.id, title: t.title, value: taskWhen(t), done: t.done, tone: !t.done && t.at != null && t.at < Date.now() ? 'warn' : 'normal' }));
    const appItems = () => {
      const x = this.seen; if (!x) return []; const l = [...x.apps].sort((a: any, b: any) => this.byMemory ? b.mem - a.mem : b.cpu - a.cpu || b.mem - a.mem).slice(0, 40);
      return l.map((a: any) => ({ ...(a.mine && this.programs ? { acts: [{ id: 'end', label: LX.end, confirm: NX.sure, tone: 'warn' }] } : {}), icon: letter(a.name), id: a.name, title: a.n > 1 ? `${a.name} (${a.n})` : a.name, value: `${pct(a.cpu)}  ·  ${size(a.mem)}`, share: this.byMemory ? a.mem / x.total : a.cpu / 100, tone: a.cpu > 50 ? 'warn' : 'normal' }));
    };
    const appTiles = () => { const x = this.seen; return !x ? [] : [{ label: L().cpu, value: pct((net.cpu[net.cpu.length - 1] ?? 0) * 100) }, { label: L().memory, value: pct((net.ram[net.ram.length - 1] ?? 0) * 100), tone: (net.ram[net.ram.length - 1] ?? 0) > .9 ? 'warn' : 'normal' }, { label: LX.processes, value: String(x.count) }]; };
    const sorts = () => ({ items: [{ id: 'cpu', label: L().byCpu, on: !this.byMemory }, { id: 'mem', label: L().byMemory, on: this.byMemory }] });
    const N = H.notices, noticeBlocks = () => {
      const q = N.quiet(); return { note: q ? LX.quietOn(S.clock(new Date(q))) : LX.unread(N.unread), quiet: { items: [{ id: 'hour', label: LX.hour, on: N.hourOn }, { id: 'nights', label: LX.nights, on: N.nights }, ...(window.cockpit?.onTold && window.cockpit.platform === 'linux' ? [{ id: 'others', label: LX.heardToo, on: !!this.others }] : [])] }, about: { text: this.others === false && window.cockpit?.onTold ? LX.othersHow : '' },
        list: { items: [...H.asks().map(a => ({ icon: 'question', id: 'ask.' + a.id, title: a.title, note: LX.waiting, tone: 'warn' })), ...N.list.map(n => ({ icon: n.tone === 'warn' ? 'question' : 'bell', id: n.id, title: n.title, note: [sameDay(n.at, Date.now()) ? S.clock(new Date(n.at)) : `${S.day(new Date(n.at))}, ${S.clock(new Date(n.at))}`, n.text].filter(Boolean).join('  ·  '), ...(n.acts?.length ? { acts: n.acts } : {}), tone: n.read ? 'quiet' : n.tone === 'normal' ? 'accent' : n.tone }))] } };
    };
    let picked = ''; const layoutBlocks = () => { const one = H.layouts.list.find(l => l.id === picked); return {
      list: { items: H.layouts.list.map(l => ({ icon: 'layout', id: l.id, title: l.name, value: LX.windows(l.open.length), tone: l.id === picked ? 'accent' : 'normal' })) }, do: { items: one ? [{ id: 'use', label: LX.use, on: true }, { id: 'over', label: LX.over }, { id: 'del', label: LX.del }] : [] }, how: { items: [{ id: 'side', label: LX.side, on: H.lit('side') }, { id: 'screen', label: LX.screen }] } }; };
    // ---- working on this PC (electron/pc.ts). Every one shows its question first, and nothing else until it is allowed. ----
    type Say = { player?: any; note?: string; text?: string; nav?: any[]; items?: any[]; empty?: string; bar?: any; acts?: any[] };
    const state = { files: { path: '', up: '', items: [] as any[], places: [] as any[], sizes: null as Record<string, number> | null, of: '', counting: false, query: '', hits: null as any[] | null, seeking: '' }, media: null as any, windows: [] as any[] }; const anew = () => H.patch('files', { blocks: { list: { find: true } } }); this.toPath = path => { state.files.path = path; state.files.query = ''; anew(); }; this.seek = q => { Object.assign(state.files, { query: q, hits: null }); anew(); };
    const work = (id: 'files' | 'media' | 'clipboard' | 'windows' | 'programs', every: number, show: (last: any) => Promise<Say>, press: (b: string, i: string, act?: string) => Promise<void>, rows = 7): Module => {
      const bridge = () => window.cockpit?.pc, all = (s: Say, off: boolean) => ({ ...(id === 'media' ? { player: s.player ?? {} } : {}), text: { text: s.text ?? '' }, nav: { items: s.nav ?? [] }, list: { items: s.items ?? [], empty: s.empty ?? '' }, acts: { items: s.acts ?? [] }, allow: { items: off ? bridge() ? [{ id: 'on', label: LX.allow, on: true }] : [] : [{ id: 'off', label: id === 'programs' ? LX.takeBack : LX.turnOff }] } });
      const now = async () => { if (!bridge()) return { note: '', blocks: all({ empty: LX.appOnly }, true) }; const t = await bridge()!(id, id === 'files' ? 'places' : id === 'media' ? 'now' : 'list', getLang()); if (t?.off && id === 'programs') this.programs = null; if (t?.off) return { note: '', blocks: all({ empty: LX.ask[id] }, true) }; if (t?.refused) return { note: '', blocks: { ...all({ empty: LX.notYou }, true), allow: { items: [] } } }; const s = t?.missing ? { empty: LX.needs(String(t.missing)) } : t == null || t.error ? { empty: LX.cannot } : await show(t); return { note: s.note ?? '', blocks: all(s, false) }; };
      return { every, look: now,
        spec: () => ({ id, title: L().names[id], blocks: [{ type: 'buttons', key: 'nav', items: [] }, { type: 'text', key: 'text', text: '', tone: 'quiet' }, ...(id === 'media' ? [{ type: 'player', key: 'player' }] : []), { type: 'list', key: 'list', items: [], press: true, rows, find: id === 'files' || id === 'windows' || id === 'programs', icon: { files: 'folder', media: 'music', clipboard: 'clipboard', windows: 'window', programs: 'app' }[id] }, { type: 'buttons', key: 'acts', items: [] }, { type: 'buttons', key: 'allow', items: [] }] }),
        press: (b, i, _v, a) => { void (async () => { if (b === 'allow') await window.cockpit?.allow?.(id, i === 'on'); else await press(b, i, a); this.refresh(id); })(); } };
    };
    const ok = (r: any) => { if (!r || r.error || r.ok === false) H.toast(LX.failed, 'warn'); return r; }, when = (t: number) => t ? sameDay(t, Date.now()) ? S.clock(new Date(t)) : S.day(new Date(t)) : '';
    const pcDo = (r: string, w: string, a?: unknown) => window.cockpit?.pc?.(r, w, a) ?? Promise.resolve(null);
    const linkBlocks = () => { const s = H.link(); return { say: { text: s === 'online' ? LX.linkOn : s === 'refused' ? LX.linkNo : s === 'waiting' ? LX.linkWait : LX.linkOff, tone: s === 'online' ? 'good' : s === 'none' ? 'quiet' : 'warn' }, do: { items: s === 'none' ? [] : [{ id: 'off', label: LX.disconnect }] } }; };
    this.mods = {
      ...pageModules(H, id => { if (H.isOpen(id)) this.open(id); }),
      files: work('files', 15000, async last => {
        const f = state.files; f.places = Array.isArray(last) ? last : [];
        if (f.query) {
          if (!f.hits && f.seeking !== f.query) { const q = f.seeking = f.query; void pcDo('files', 'find', q).then(r => { if (f.query !== q) return; f.hits = r?.items ?? []; if (!r?.items) H.toast(LX.failed, 'warn'); }).finally(() => { if (f.seeking === q) f.seeking = ''; this.refresh('files'); }); }
          const home = f.places[0]?.path ?? ''; f.items = (f.hits ?? []).map((e: any, n: number) => ({ ...e, n }));
          return { note: f.hits ? LX.items(f.hits.length) : '', text: f.query === '*' ? LX.biggest : LX.foundFor(exact(f.query)), items: f.items.map((e: any) => ({ id: 'i' + e.n, icon: e.dir ? 'folder' : fileIcon(e.name), title: exact(e.name), note: exact((e.path.startsWith(home) ? '~' + e.path.slice(home.length) : e.path).replace(/[\\/][^\\/]*$/, '')), value: f.query === '*' ? fileSize(e.size) : when(e.time), ...(f.query === '*' ? { share: e.size / (f.items[0].size || 1) } : {}), tone: e.dir ? 'accent' : 'normal' })), empty: f.hits ? LX.nothingFound : IX.live.looking, acts: [{ id: 'leave', label: LX.backToFolder }] };
        }
        if (!f.path) f.path = f.places[0]?.path ?? ''; let r = await pcDo('files', 'list', f.path); if (!r || r.error) { H.toast(LX.failed, 'warn'); f.path = f.places[0]?.path ?? ''; r = await pcDo('files', 'list', f.path); } f.items = (r?.items ?? []).map((e: any, n: number) => ({ ...e, n })); f.up = r?.up ?? ''; const z = f.of === f.path ? f.sizes : null, big = z ? Math.max(1, ...Object.values(z)) : 1, sizeOf = (e: any) => z?.[e.name] ?? (e.dir ? -1 : e.size), said = (n: number) => !(n >= 0) ? '' : fileSize(n); if (z) f.items = [...f.items].sort((a, b) => sizeOf(b) - sizeOf(a));
        return { note: LX.items(r?.count ?? 0), text: f.path.replace(/[\\/]+$/, '').split(/[\\/]+/).filter(Boolean).map(exact).join('  ›  '), nav: f.places.slice(0, 8).map((p: any, i: number) => ({ id: 'p' + i, label: LX.places[p.name] ?? p.name, on: p.path === f.path })), items: f.items.map((e: any) => ({ id: 'i' + e.n, icon: e.dir ? 'folder' : fileIcon(e.name), title: exact(e.name), note: when(e.time), value: said(sizeOf(e)), ...(z ? { share: Math.max(0, sizeOf(e)) / big } : {}), tone: e.dir ? 'accent' : 'normal' })), empty: LX.emptyDir, acts: [...(f.up ? [{ id: 'up', label: LX.up }] : []), { id: 'here', label: LX.here }, { id: 'weigh', label: f.counting ? LX.weighing : LX.weigh, on: !!z }] };
      }, async (b, i) => { const f = state.files, was = f.path; if (i === 'leave') { f.query = ''; f.hits = null; return; } if (f.query && b === 'list' && f.items.find(x => x.n === Number(i.slice(1)))?.dir) { f.query = ''; f.hits = null; } if (b === 'nav') f.path = f.places[Number(i.slice(1))]?.path ?? f.path; else if (i === 'up') f.path = f.up || f.path; else if (i === 'weigh') { if (f.counting) return; if (f.of === f.path && f.sizes) { f.sizes = null; return; } const at = f.path; f.counting = true; void pcDo('files', 'sizes', at).then(r => { if (r?.sizes) { f.sizes = r.sizes; f.of = at; } else H.toast(LX.failed, 'warn'); }).finally(() => { f.counting = false; this.refresh('files'); }); } else if (i === 'here') { const r = await pcDo('files', 'open', f.path); if (r?.error) H.toast(LX.failed, 'warn'); } else { const e = f.items.find(x => x.n === Number(i.slice(1))); if (!e) return; if (e.dir) f.path = e.path; else await this.openFile(e.path); } if (f.path !== was) anew(); }),
      media: work('media', 1500, async last => {
        const m = state.media = last; const on = m.state === 'Playing', outs = m.outs ?? []; return { items: (m.apps ?? []).map((a: any) => ({ id: 'a' + a.id, icon: a.muted ? 'sound' : letter(a.name), title: exact(a.name), note: a.muted ? LX.hushed : a.what && a.what !== a.name && !/^(playback|audio ?stream)$/i.test(a.what) ? exact(a.what) : ' ', value: `${Math.round(a.volume * 100)} %`, share: Math.min(1, a.volume), tone: a.muted ? 'quiet' : 'normal', acts: [{ id: 'less', label: '−' }, { id: 'more', label: '+' }, { id: 'hush', label: a.muted ? LX.unhush : LX.mute }] })), acts: outs.length > 1 ? outs.map((o: any, k: number) => ({ id: 'o' + k, label: o.name.slice(0, 40), on: o.on })) : [], player: { title: m.title || on ? exact(m.title || m.app) : '', artist: m.title || on ? exact(m.artist ?? '') : LX.nothingPlays, on, volume: m.volume, muted: !!m.muted, at: m.at ?? 0, long: m.long ?? 0, words: { prev: LX.prev, play: on ? LX.pause : LX.play, next: LX.next, mute: LX.mute, volume: LX.volume } } };
      }, async (b, i, act) => { const m = state.media; if (b === 'acts') { ok(await pcDo('media', 'out', m?.outs?.[Number(i.slice(1))]?.id)); return; } if (b === 'list') { const a = m?.apps?.find((x: any) => 'a' + x.id === i); if (a) ok(await pcDo('media', act === 'less' || act === 'more' ? 'app' : 'hush', `${a.id}:${act === 'less' || act === 'more' ? Math.min(100, Math.max(0, Math.round(a.volume * 100) + (act === 'more' ? 10 : -10))) : a.muted ? 0 : 1}`)); return; } if (i.startsWith('v.')) { const v = Number(i.slice(2)); H.patch('media', { blocks: { player: { volume: v / 100 } } }); ok(await pcDo('media', 'volume', v)); } else if (i.startsWith('s.')) { const at = Number(i.slice(2)) / 100 * (m?.long ?? 0); H.patch('media', { blocks: { player: { at } } }); ok(await pcDo('media', 'seek', at)); } else if (i === 'mute') ok(await pcDo('media', 'mute', m?.muted ? 0 : 1)); else { ok(await pcDo('media', i)); await new Promise(r => setTimeout(r, 350)); } }),
      clipboard: work('clipboard', 1500, async last => ({ items: (last.items ?? []).map((c: any, i: number) => ({ icon: clipIcon(c.text), id: 'c' + i, note: i === 0 ? `${LX.newest}  ·  ${LX.letters(c.size)}` : LX.letters(c.size), title: exact(c.text.replace(/\s+/g, ' ').trim()), tone: i === 0 ? 'accent' : 'normal' })), empty: LX.noClips, acts: last.items?.length ? [{ id: 'clear', label: LX.clear }] : [] }),
        async (b, i) => { if (b === 'acts') await pcDo('clipboard', 'clear'); else if ((await pcDo('clipboard', 'copy', Number(i.slice(1))))?.ok) H.toast(LX.copied, 'good'); else H.toast(LX.failed, 'warn'); }),
      windows: work('windows', 3000, async last => { state.windows = last.list ?? []; return { text: last.part ? LX.someWindows : '', items: state.windows.map((x: any) => ({ icon: letter(x.app || x.title), id: 'w' + x.id, title: exact(x.title), note: [x.app && exact(x.app), x.front ? LX.front : x.small ? LX.small : ''].filter(Boolean).join('  ·  '), tone: x.front ? 'accent' : x.small ? 'quiet' : 'normal' })), empty: LX.noWindows }; },
        async (_b, i) => { ok(await pcDo('windows', 'front', i.slice(1))); }),
      programs: work('programs', 60000, async last => { this.programs = last.items ?? []; const used = this.used, l = [...this.programs!].sort((a, b) => (used.indexOf(b.id) >= 0 ? 1 : 0) - (used.indexOf(a.id) >= 0 ? 1 : 0) || (used.includes(a.id) ? used.indexOf(a.id) - used.indexOf(b.id) : 0));
        return { note: LX.items(l.length), items: l.map(p => ({ id: p.id, title: exact(p.name), note: p.about ? exact(p.about) : ' ', icon: letter(p.name), img: p.icon, tone: used.includes(p.id) ? 'accent' : 'normal' })), empty: LX.noPrograms, acts: (['lock', 'sleep', 'restart', 'off'] as const).map(id => ({ id, label: LX.power[id], ...(id === 'restart' || id === 'off' ? { confirm: NX.sure } : {}) })) };
      }, async (b, i) => { if (b === 'acts') await this.power(i as Power); else await this.launch(i); }, 8),
      link: {
        every: 1500,
        spec: () => { const b = linkBlocks(); return { id: 'link', title: L().names.link, blocks: [{ type: 'text', key: 'say', ...b.say }, { type: 'form', key: 'new', submit: LX.connect, items: [{ id: 'link', label: LX.linkField, hint: LX.linkHint, needed: true, max: 300 }] }, { type: 'buttons', key: 'do', ...b.do }] }; },
        look: async () => ({ blocks: linkBlocks() }),
        press: (b, _i, v) => {
          if (b === 'new') { if (saveLink(String(v?.link ?? ''))) location.reload(); else H.toast(LX.linkBad, 'warn'); }
          else { for (const k of ['cockpit.backend', 'cockpit.backend.url', 'cockpit.backend.token']) localStorage.removeItem(k); location.reload(); }
        },
      },
      welcome: {
        every: 60000,
        spec: () => { const w = LX.hello, C = ['blue', 'gold', 'emerald', 'violet', 'pink', 'crimson'], lit = (id: string) => H.lit(id); return { id: 'welcome', title: w.title, blocks: [
          { type: 'tabs', key: 'tab', items: ['look', 'yours', ...(Inside ? [] : ['link'])].map((id, i) => ({ id, label: w.tabs[i] })), on: 'look' },
          { type: 'doc', key: 'a', tab: 'look', text: w.look, high: 420 }, { type: 'buttons', key: 'act1', tab: 'look', items: [{ id: 'hud.on', label: w.go[0] }, { id: 'palette', label: w.go[1] }] },
          { type: 'text', key: 'b', tab: 'yours', text: w.yours }, { type: 'buttons', key: 'act2', tab: 'yours', items: C.map((c, i) => ({ id: 'theme.' + c, label: w.colours[i], on: lit('theme.' + c) })) }, { type: 'buttons', key: 'act3', tab: 'yours', items: [...(Inside ? [] : [{ id: 'lang.toggle', label: w.bangla }]), { id: 'size.next', label: w.bigger }, { id: 'still', label: w.still, on: lit('still') }] },
          ...(Inside ? [] : [{ type: 'text', key: 'c', tab: 'link', text: w.link }, { type: 'buttons', key: 'act4', tab: 'link', items: [{ id: 'open.live:link', label: w.connect }] }])] }; },
        press: (b, i) => { if (!b.startsWith('act')) return; H.act(i); if (/^(theme|lang|size|still)/.test(i)) setTimeout(() => { const s = this.mods.welcome.spec() as any; H.patch('welcome', { title: s.title, blocks: Object.fromEntries(s.blocks.map((x: any) => { const { on: _on, ...rest } = x; return [x.key, x.type === 'tabs' ? rest : x]; })) }); }, 60); },
      },
      layouts: {
        every: 60000,
        spec: () => { const b = layoutBlocks(); return { id: 'layouts', title: LX.layouts, blocks: [{ type: 'list', key: 'list', ...b.list, press: true, rows: 6, empty: LX.noLayouts, icon: 'layout' }, { type: 'buttons', key: 'do', ...b.do }, { type: 'form', key: 'new', submit: LX.save, items: [{ id: 'name', label: LX.layoutName, max: 40, needed: true }] }, { type: 'buttons', key: 'how', ...b.how }] }; },
        look: async () => ({ blocks: layoutBlocks() }),
        press: (b, i, v) => {
          const one = H.layouts.list.find(l => l.id === picked);
          if (b === 'list') picked = picked === i ? '' : i; else if (b === 'new') { const a = H.layouts.add(String(v?.name ?? ''), H.look()); if (a) picked = a.id; H.toast(a ? LX.saved(a.name) : LX.notSaved, a ? 'good' : 'warn'); }
          else if (b === 'how') H.act(i === 'side' ? 'side' : 'screen.next'); else if (one && i === 'use') H.use(one); else if (one && i === 'over') { H.layouts.add(one.name, H.look()); H.toast(LX.saved(one.name), 'good'); } else if (one && i === 'del') { H.layouts.drop(one.id); picked = ''; }
          H.patch('layouts', { blocks: layoutBlocks() });
        },
      },
      pages: { every: 1e9, spec: () => H.everything(), press: (b, i) => { if (b === 'tab') H.tab(i); else if (/^pages\d?$/.test(b)) H.page(i); else if (b === 'actions') H.run(i); else if (b === 'voice') H.mode(i); } },
      notices: {
        every: 20000,
        spec: () => { const b = noticeBlocks(); return { id: 'notices', title: LX.inbox, note: b.note, blocks: [{ type: 'list', key: 'list', ...b.list, press: true, rows: 6, lines: 2, empty: LX.none, icon: 'bell' }, { type: 'buttons', key: 'quiet', ...b.quiet }, { type: 'text', key: 'about', tone: 'quiet', ...b.about }, { type: 'buttons', key: 'do', items: [{ id: 'read', label: LX.readAll }, { id: 'clear', label: LX.clear }] }] }; },
        look: async () => { const b = noticeBlocks(); return { note: b.note, blocks: { list: b.list, quiet: b.quiet, about: b.about } }; },
        press: (b, i, _v, a) => { if (i === 'others' && b === 'quiet') void window.cockpit?.allow?.('others', !this.others).then(on => { this.others = on; this.refresh('notices'); }); else if (b === 'list') { if (a) H.noticeAct(i, a); else if (i.startsWith('ask.')) H.askAgain(i.slice(4)); else H.noticed(i); } else if (i === 'hour') N.hour(); else if (i === 'nights') N.night(); else if (i === 'read') N.read(); else if (i === 'clear') N.clear(); },
      },
      tasks: {
        every: 30000,
        spec: () => ({ id: 'tasks', title: L().names.tasks, note: L().open(H.tasks.list.filter(t => !t.done).length), blocks: [{ type: 'list', key: 'list', items: taskItems(), check: true, rows: 10, empty: L().noTasks, icon: 'list' }, { type: 'progress', key: 'bar', ...taskBar() }, { type: 'buttons', key: 'do', items: [{ id: 'add', label: L().add }, { id: 'clear', label: L().clearDone }] }] }),
        look: async () => ({ note: L().open(H.tasks.list.filter(t => !t.done).length), blocks: { list: { items: taskItems() }, bar: taskBar() } }),
        press: (b, i, _v, act) => { if (b === 'list') { if (act === 'del') H.tasks.drop(i); else H.tasks.toggle(i); } else if (i === 'add') H.addTask(); else if (i === 'clear') H.tasks.clearDone(); },
      },
      apps: {
        every: 3500,
        spec: () => ({ id: 'apps', title: L().names.apps, blocks: [{ type: 'buttons', key: 'sort', ...sorts() }, { type: 'list', key: 'list', items: appItems(), rows: 8, empty: L().looking, icon: 'app' }, { type: 'facts', key: 'tiles', tiles: true, items: appTiles() }] }),
        look: async () => { const x = await live('apps'); if (!x) return { blocks: { list: { empty: L().noReading } } }; this.seen = x; if (!net.cpu.length) { const r = await H.readings(); if (r) noteNet(r.down, r.up, r.cpu, r.ram); } return { blocks: { list: { items: appItems() }, tiles: { items: appTiles() } } }; },
        press: (_b, i, _v, a) => { if (a === 'end') { void this.close(i); return; } this.byMemory = i === 'mem'; H.patch('apps', { blocks: { sort: sorts(), list: { items: appItems() } } }); },
      },
      network: {
        every: 1000,
        spec: () => (this.whoAt = 0, { id: 'network', title: L().names.network, blocks: [{ type: 'tabs', key: 'tab', on: this.netTab, items: [{ id: 'now', label: LX.flowTab }, { id: 'who', label: LX.talkTab }, { id: 'doors', label: LX.doorsTab }] }, { type: 'model', key: 'model', tab: 'now', shape: 'network', high: 204, parts: [] }, { type: 'flow', key: 'flow', tab: 'now', inLabel: L().down, outLabel: L().up, in: net.down, out: net.up, n: net.n, high: 150 }, { type: 'facts', key: 'facts', tab: 'now', tiles: true, items: [] }, { type: 'list', key: 'who', tab: 'who', items: [], rows: 8, empty: L().looking, icon: 'app' }, { type: 'list', key: 'doors', tab: 'doors', items: [], rows: 9, find: true, empty: L().looking, icon: 'network' }] }),
        press: (b, i) => { if (b === 'tab') { this.netTab = i === 'who' || i === 'doors' ? i : 'now'; this.whoAt = 0; this.refresh('network'); } },
        look: async () => {
          const r = await H.readings(), blocks: any = {};   // the connection's details are slow to read, so the lines never wait for them
          if (Date.now() - this.netAt > 20000) { this.netAt = Date.now(); void live('network').then(x => { this.net = x; }); } const n = this.net; if (r) { noteNet(r.down, r.up, r.cpu, r.ram); blocks.flow = { in: net.down, out: net.up, n: net.n }; }
          const busy = (v: number) => v > 0 ? Math.min(1, Math.max(0, Math.log10(v / 300) / 5)) : 0;   // 300 B/s is quiet, 30 MB/s is full
          blocks.model = { flow: r ? { in: busy(r.down), out: busy(r.up) } : { in: 0, out: 0 }, parts: [{ id: 'pc', label: L().names.device, value: r ? pct(r.cpu * 100) : '', share: r?.cpu ?? 0 }, ...(n ? [{ id: 'link', label: /wi-?fi|wireless|802\.11/i.test(`${n.kind} ${n.name}`) ? LX.wifi : LX.cable, value: n.speed > 0 ? bits(n.speed) : '' }, { id: 'world', kind: 'world', label: LX.internet, value: r ? Readings.Rate(r.down + r.up) : '' }] : [])] };
          blocks.facts = { items: n ? [{ label: L().address, value: n.ip }, { label: LX.topDown, value: Readings.Rate(net.topDown), tone: 'accent' }, { label: LX.topUp, value: Readings.Rate(net.topUp), tone: 'good' }] : [{ label: L().connection, value: n === undefined ? L().looking : L().noReading, tone: n === undefined ? 'quiet' : 'warn' }] };
          if (this.netTab === 'doors' && Date.now() - this.whoAt > 3500) {
            this.whoAt = Date.now(); void live('listening').then(x => { if (H.isOpen('network')) H.patch('network', { blocks: { doors: { empty: x ? LX.noDoors : L().noReading, items: (x?.doors ?? []).map((d: any) => ({ id: 'p' + d.port, icon: letter(d.name || Served[d.port] || '?'), title: d.name ? exact(d.name) : Served[d.port] ?? LX.system, note: d.wide ? LX.wide : LX.onlyHere, value: exact(String(d.port)), tone: d.wide ? 'warn' : 'normal' })) } } }); });
          }
          if (this.netTab === 'who' && Date.now() - this.whoAt > 3500) {
            this.whoAt = Date.now(); void live('talk').then(x => { if (H.isOpen('network')) H.patch('network', { blocks: { who: { empty: x ? LX.nobody : L().noReading, items: (x?.apps ?? []).map((a: any) => ({ icon: a.name ? letter(a.name) : 'app', id: a.name || '?', title: a.name ? exact(a.name) : LX.others, note: exact(a.to.slice(0, 2).join('  ·  ')) + (a.to.length > 2 ? `  ·  ${LX.andMore(a.to.length - 2)}` : ''), value: LX.links(a.n) })) } } }); });
          }
          return { note: n?.name ?? '', blocks };
        },
      },
      device: {
        every: 1000,
        spec: () => ({ id: 'device', title: L().names.device, blocks: [{ type: 'model', key: 'model', shape: 'machine', high: 250, parts: [] }, { type: 'flow', key: 'flow', unit: 'share', inLabel: L().cpu, outLabel: L().memory, in: net.cpu, out: net.ram, n: net.n, high: 124 }, { type: 'facts', key: 'tiles', tiles: true, items: [] }, { type: 'facts', key: 'facts', items: [] }] }),
        look: async () => {
          const [r, d] = await Promise.all([H.readings(), live('device')]); if (r) noteNet(r.down, r.up, r.cpu, r.ram); if (!r || !d) return { blocks: { facts: { items: [{ label: L().names.device, value: L().noReading, tone: 'warn' }] } } };
          const cpu = net.cpu[net.cpu.length - 1] ?? r.cpu, h = Math.floor(d.uptime / 3600), m = Math.floor(d.uptime / 60) % 60; const hot = (v: number) => v > .9 ? 'warn' : 'normal';
          const parts = [...r.drives.slice(0, 5).map(v => ({ id: 'd' + v.Letter, kind: 'disk', label: v.Letter, value: Readings.Size(v.Total - v.Used), share: v.Total > 0 ? v.Used / v.Total : 0, tone: v.Total > 0 && v.Used / v.Total > .93 ? 'warn' : 'normal' })), { id: 'cpu', kind: 'chip', label: L().cpu, value: pct(cpu * 100), share: cpu, cells: r.cores, tone: hot(cpu) },
            { id: 'ram', kind: 'sticks', label: L().memory, value: pct(d.used / d.total * 100), share: d.used / d.total, tone: hot(d.used / d.total) }, { id: 'gpu', kind: 'card', label: LX.graphics, value: pct(r.gpu * 100), share: r.gpu, tone: hot(r.gpu) }];
          return { note: d.name, blocks: { model: { parts }, flow: { in: net.cpu, out: net.ram, n: net.n },
            tiles: { items: [{ label: L().memory, value: `${size(d.used).replace(/ GB$/, '')} / ${size(d.total)}`, tone: hot(d.used / d.total) }, { label: LX.threads, value: String(d.threads) }, { label: L().uptime, value: L().time(h, m) }, ...(r.battery >= 0 ? [{ label: L().battery, value: `${r.battery} %` }] : [])] },
            facts: { items: [{ label: L().system, value: d.os }, { label: L().processor, value: String(d.cpu).replace(/ with Radeon.*| \d+-Core Processor| CPU @.*/i, '') }] } } };
        },
      },
    };
  }
  get future() { return this.host.future; }
  /** The installed programs, once the owner has allowed them; null until then. */
  programs: Program[] | null = null;
  private get used(): string[] { try { const l = JSON.parse(localStorage.getItem('cockpit.programs') ?? '[]'); return Array.isArray(l) ? l.map(String) : []; } catch { return []; } }
  /** Whether other programs' notices are heard too; null while that is not known. */
  others: boolean | null = null;
  async loadPrograms() { this.others = (await window.cockpit?.pc?.('others', 'state'))?.on === true; const r = await window.cockpit?.pc?.('programs', 'list', getLang()); this.programs = r?.items ?? null; }
  /** Starts one and steps aside, so it is not opened behind the cockpit. */
  async launch(id: string) {
    const H = this.host, r = await window.cockpit?.pc?.('programs', 'start', id), name = this.programs?.find(p => p.id === id)?.name ?? ''; if (!r?.ok) { H.toast(r?.missing ? LX.needs(r.missing) : LX.failed, 'warn'); return; }
    try { localStorage.setItem('cockpit.programs', JSON.stringify([id, ...this.used.filter(x => x !== id)].slice(0, 6))); } catch { /* only the order is lost */ } H.toast(LX.opening(name), 'good'); H.act('hud.off');
  }
  /** Asks a running program to close. */
  async close(process: string) { const r = await window.cockpit?.pc?.('programs', 'end', process); this.host.toast(r?.ok ? LX.closing(process) : r?.off ? NX.f.allowFirst : LX.failed, r?.ok ? 'good' : 'warn'); setTimeout(() => this.refresh('apps'), 1500); }
  /** Asked for in words: it is looked for among what runs, and closed only by a press. */
  private async offerClose(p: Program) { const x = await live('apps'), run = p.run.toLowerCase(), a = (x?.apps ?? []).find((a: any) => { const n = String(a.name).toLowerCase(); return a.mine && n.length > 2 && (run.includes(n) || n.includes(run)); }); if (a) this.host.toast(LX.closeIt(p.name), 'warn', [[LX.end, () => void this.close(a.name)]]); else this.host.toast(LX.notRunning(p.name), 'warn'); }
  async power(what: Power) { const r = await window.cockpit?.pc?.('programs', 'power', what); if (!r?.ok) this.host.toast(r?.off ? NX.f.allowFirst : LX.failed, 'warn'); }
  /** Opens the program a sentence names, or does what it asks of the power. What it says about it, or null when it is about neither. Turning off and starting again are only ever pressed. */
  ordered(text: string): string | null {
    const p = powerOf(text), not = p ? null : unwanted(text), q = p ? null : not ?? wanted(text); if (!p && !q || !window.cockpit?.pc) return null; if (!this.programs) { this.open('programs'); return NX.f.allowFirst; }
    if (p === 'restart' || p === 'off') { this.open('programs'); return LX.pressIt(LX.power[p]); } if (p) { void this.power(p); return NX.f.doneIt; }
    const hit = find(this.programs, q!); if (!hit) return null; if (not) { void this.offerClose(hit); return LX.lookFor(hit.name); } void this.launch(hit.id); return LX.opening(hit.name);
  }
  has(id: string) { return Hub.Ids.includes(id) && Object.prototype.hasOwnProperty.call(this.mods, id); }
  open(id: string) { if (!Hub.Ids.includes(id)) { this.host.toast(LX.notHere, 'warn'); return; } if (id === 'n-sketch') { sketch.toast = this.host.toast; sketch.toggle(); return; } this.host.open(this.mods[id].spec()); clearTimeout(this.timers.get(id)); void this.turn(id); }
  /** Straight to one thing: the apps by memory or processor, or one drive's files (which still ask before they are shown). */
  go(id: 'apps' | 'files', what: string) { if (id === 'apps') this.byMemory = what === 'mem'; else this.toPath(what); this.open(id); }
  /** Who is connected, at once. */
  whoIs(tab: 'who' | 'doors' = 'who') { this.netTab = tab; this.whoAt = 0; this.open('network'); }
  private toPath: (path: string) => void = () => {}; private seek: (q: string) => void = () => {};
  async openFile(file: string) { const r = await window.cockpit?.pc?.('files', 'open', file); if (r?.shown) this.host.toast(LX.shown, 'warn'); else if (!r || r.error || r.off) this.host.toast(LX.failed, 'warn'); }
  /** Files by name, anywhere at home. */
  findFile(q: string) { this.seek(q); this.open('files'); }
  isOpen(id: string) { return this.host.isOpen(id); }
  press(id: string, block: string, item: string, values?: Record<string, unknown>, act?: string, on?: boolean) { this.mods[id]?.press?.(block, item, values, act, on); }
  /** Something it shows has changed: look now instead of at the next turn. */
  refresh(id: string) { if (this.host.isOpen(id)) { clearTimeout(this.timers.get(id)); void this.turn(id); } }
  /** The words changed language: every open one is written again. */
  restyle() { for (const id of Object.keys(this.mods)) if (this.host.isOpen(id)) this.open(id); }
  private run = new Map<string, number>();
  private async turn(id: string) {
    const m = this.mods[id], n = (this.run.get(id) ?? 0) + 1; this.run.set(id, n); if (!m.look || !this.host.isOpen(id)) return;
    if (!this.host.asleep()) try { const d = await m.look(); if (this.run.get(id) !== n) return; if (this.host.isOpen(id)) this.host.patch(id, d); } catch (e) { console.warn('live', id, e); }
    if (this.run.get(id) === n && this.host.isOpen(id)) this.timers.set(id, window.setTimeout(() => void this.turn(id), m.every));
  }
}
