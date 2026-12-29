// What an assistant of 2077 does by itself, made only from what this computer really knows: protocols (one press sets the whole room),
// a sentinel that watches the machine, focus counted per day, a briefing, letters to the future, and a black box of what happened.
import { Inside } from '../inside';
import { digits, getLang } from '../i18n';
import { S } from '../strings';
import { sameDay } from '../live/tasks';
import { settingsStore } from '../settings/store';
import type { HubHost, Module } from '../live/hub';
import { GB, type ReadingsSample } from '../cockpit/readings';
import { NX } from './strings';
import type { Rec, Shelf } from './pages';
import { Desk, birthday, iso, nextStep, streak, tickStep } from './desk';
import { Scan } from './scan';
import { Clock } from './clock';
import { chat, reply } from './ask';
import { order } from './orders';
import { called, capture } from './capture';
import { Moods, review, type Sum } from './week';

type Vals = Record<string, unknown>;
const str = (v: unknown) => typeof v === 'string' ? v : v == null ? '' : String(v), arr = (v: unknown) => Array.isArray(v) ? v.map(str) : [];
const Colours = ['blue', 'gold', 'emerald', 'violet', 'pink', 'crimson'] as const;

/** The interface actions a protocol stands for; only what is not already so. `lit` says what is on now. */
export function steps(v: Vals, lit: (id: string) => boolean, quiet: boolean): string[] {
  const out: string[] = [], fx = /^nx\.fx_(\w+)$/.exec(str(v.effect)); if (fx) out.push('fx.' + fx[1]); const want = (now: boolean, to: unknown, on: string, off: string, act: string) => { if (to === on && !now || to === off && now) out.push(act); };
  if (v.clear === true) out.push('clear'); const c = Colours.find(x => v.colour === 'nx.c_' + x); if (c && !lit('theme.' + c)) out.push('theme.' + c);
  want(lit('mute'), v.sound, 'nx.silent', 'nx.audible', 'mute'); want(lit('still'), v.motion, 'nx.calm', 'nx.lively', 'still'); want(quiet, v.notices, 'nx.held', 'nx.shown', 'quiet');
  if (v.cockpit === 'nx.opened') out.push('hud.on'); for (const w of arr(v.windows)) if (/^nx\.w_\w+$/.test(w)) out.push('open.live:' + w.slice(5).replace('__', '-')); const t = /^nx\.t(\d+)$/.exec(str(v.timer)); if (t) out.push('timer.' + t[1]); return out;
}
export const Guards = ['nx.g_cpu', 'nx.g_ram', 'nx.g_heat', 'nx.g_disk', 'nx.g_battery', 'nx.g_net'];
/** What a guard measures now, and whether that is past its limit. Null when this computer does not tell. */
export function gauge(kind: string, limit: number, r: ReadingsSample | null, online: boolean): { now: string; over: boolean } | null {
  if (kind === 'nx.g_net') return { now: online ? NX.f.netOn : NX.f.netOff, over: !online }; if (!r) return null;
  const up = (x: number, unit: string) => ({ now: digits(Math.round(x) + unit), over: x >= limit }), down = (x: number, unit: string) => ({ now: digits(Math.round(x) + unit), over: x <= limit });
  if (kind === 'nx.g_cpu') return up(r.cpu * 100, ' %'); if (kind === 'nx.g_ram') return up(r.ram * 100, ' %'); if (kind === 'nx.g_battery') return r.battery < 0 ? null : r.charging ? { ...down(r.battery, ' %'), over: false } : down(r.battery, ' %');
  if (kind === 'nx.g_disk') return r.drives.length ? down(Math.min(...r.drives.map(d => d.Total - d.Used)) / GB, ' GB') : null; const h = parseFloat(r.heat); return Number.isFinite(h) && h > 0 ? up(h, ' °C') : null;
}
/** Whether a protocol that runs by itself is due: within ten minutes after its time, once. `ran` is what was kept from the last time. */
export function due(v: Vals, now: number): string | null {
  const at = str(v.at); if (!/^\d\d:\d\d$/.test(at)) return null; const d = new Date(now), key = `${iso(now)} ${at}`, days = arr(v.on), late = now - new Date(`${iso(now)}T${at}`).getTime();
  return late >= 0 && late < 600_000 && v.ran !== key && (!days.length || days.includes('d' + d.getDay())) ? key : null;
}
/** Past the limit without a break for long enough, said once until it has been well again. */
export class Watch {
  private since = new Map<string, number>(); private told = new Set<string>();
  see(id: string, over: boolean, minutes: number, now: number): boolean {
    if (!over) { this.since.delete(id); this.told.delete(id); return false; } const at = this.since.get(id) ?? now; this.since.set(id, at);
    if (this.told.has(id) || now - at < minutes * 60000) return false; this.told.add(id); return true;
  }
}
/** Minutes of focus on each of the last seven days, today last. */
export function week(list: { at: number; min: number }[], now = Date.now()): number[] { return [6, 5, 4, 3, 2, 1, 0].map(d => { const day = new Date(now); day.setDate(day.getDate() - d); return list.filter(x => sameDay(x.at, day.getTime())).reduce((s, x) => s + x.min, 0); }); }

interface Tale { at: number; text: string; tone: string }
export class Future {
  private tale: Tale[] = []; private done: { at: number; min: number }[] = []; private watch = new Watch(); private last: ReadingsSample | null = null;
  readonly desk: Desk; readonly scan: Scan; private clock: Clock;
  /** Opens the window of one record (set by pages.ts). */
  peek: (book: string, id: string) => void = () => {};
  constructor(private H: HubHost, private shelf: Record<string, Shelf>, private again: (id: string) => void) {
    const load = <T,>(k: string): T[] => { try { const l = JSON.parse(localStorage.getItem(k) ?? '[]'); return Array.isArray(l) ? l.filter(x => x && Number.isFinite(x.at)) : []; } catch { return []; } };
    this.tale = load('cockpit.features.tale'); this.done = load<{ at: number; min: number }>('cockpit.features.focus').filter(x => Number.isFinite(x.min));
    this.clock = new Clock(H, again); this.desk = new Desk(H, shelf, again, (t, tone) => this.note(t, tone)); this.scan = new Scan(H, again, (t, tone) => this.note(t, tone)); this.note(NX.f.awake); setInterval(() => void this.tick().catch(e => console.warn('sentinel', e)), 20000); setTimeout(() => void this.tick().catch(() => {}), 6000);
  }
  private keep(k: string, l: unknown) { try { localStorage.setItem(k, JSON.stringify(l)); } catch { /* the black box is full */ } }
  /** One line in the black box. */
  note(text: string, tone = 'normal') { this.tale = [...this.tale, { at: Date.now(), text: text.slice(0, 200), tone }].slice(-400); this.keep('cockpit.features.tale', this.tale); this.again('n-blackbox'); }
  focused(min: number) { this.done = [...this.done, { at: Date.now(), min }].slice(-2000); this.keep('cockpit.features.focus', this.done); this.note(NX.f.focusDone(min), 'good'); this.again('n-focus'); }
  run(rec: Rec) {
    for (const a of steps(rec.v, id => this.H.lit(id), !!this.H.notices.quiet())) if (a === 'quiet') this.H.notices.hour(); else this.H.act(a);
    this.note(NX.f.ran(str(rec.v.name)), 'accent'); this.H.toast(NX.f.ran(str(rec.v.name)), 'good');
  }
  /** Takes back what the last sentence put down, unless it was changed since. */
  private back: (() => boolean) | null = null;
  undo(tell = true): string { const f = this.back; this.back = null; const ok = f?.() ?? false, said = ok ? NX.f.undone : f ? NX.f.noUndo : NX.f.nothingBack; if (tell) this.H.toast(said, ok ? 'good' : 'warn'); return said; }
  /** Puts down what one sentence says, and tells what was put where. Once Jarvis is linked it hears these itself. */
  private catch(text: string, tell: boolean, own = false): string {
    const c = this.H.link() === 'online' && !own ? null : capture(text), F = NX.f; if (!c || own && c.to === 'notes') return ''; const made = (said: string, book: string) => { this.again('n-' + book); if (tell) this.H.toast(said, 'good', [[F.undo, () => void this.undo()]]); return said; }, today = iso(Date.now());
    const keep = (book: string, next: Rec[]) => { const s = this.shelf[book], was = s.list; if (!s.put(next)) return false; this.back = () => s.list === next && s.put(was) && (this.again('n-' + book), true); return true; }, change = (book: string, r: Rec, v: Vals) => keep(book, this.shelf[book].list.map(x => x === r ? { ...r, v: { ...r.v, ...v } } : x)), put = (book: string, v: Vals) => { const l = this.shelf[book].list; return l.length < 3000 && keep(book, [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: Date.now(), on: true, v }, ...l]); }, name = (r: Rec) => str(r.v.name);
    if (c.to === 'notes') return put('notes', { title: '', text: c.text }) ? made(F.noted(c.text.slice(0, 60)), 'notes') : '';
    if (c.to === 'journal') return put('journal', { text: c.text, mood: '', date: today }) ? made(F.noted(c.text.slice(0, 60)), 'journal') : '';
    if (c.to === 'money') { const what = c.what || (c.earned ? F.earned : F.spent); return put('money', { what, amount: String(c.amount), kind: c.earned ? 'nx.earned' : 'nx.spent', group: '', date: iso(Date.now() - c.back * 86400_000) }) ? made(F.noted(`${what}, ${c.earned ? '+' : '−'}${digits(c.amount.toLocaleString('en-US'))}`), 'money') : ''; }
    if (c.to === 'count') { const g = called(this.shelf.goals.list, name, c.name), n = g ? Number(g.v.now || 0) + c.by : 0; return g && change('goals', g, { now: String(n) }) ? made(digits(`${name(g)}: ${n} / ${str(g.v.target)} ${str(g.v.unit)}`.trim()), 'goals') : ''; }
    const h = called(this.shelf.habits.list, name, c.name); if (h) { const l = arr(h.v.days), days = l.includes(today) ? l : [...l, today].slice(-800); return change('habits', h, { days }) ? made(`${name(h)}: ${F.daysRun(streak(days))}`, 'habits') : ''; }
    const t = called(this.H.tasks.list.filter(x => !x.done), x => x.title, c.name); if (t) { const was = { ...t }; this.H.tasks.toggle(t.id); const now = JSON.stringify(t); this.back = () => JSON.stringify(this.H.tasks.list.find(x => x.id === was.id)) === now && this.H.tasks.untick(was); return made(F.ticked(t.title), 'calendar'); }
    const m = called(this.shelf.missions.list, name, c.name); return m && nextStep(m.v.steps) && change('missions', m, { steps: tickStep(m.v.steps) }) ? made(F.ticked(`${name(m)}, ${nextStep(m.v.steps)}`), 'missions') : '';
  }
  /** "focus protocol", "run the night protocol", "প্রোটোকল ফোকাস": runs it when there is one of that name, and gives the name. `tell`: say it on the screen too (the chat shows the words itself). */
  said(text: string, tell = true, typed = false): string {
    const s = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim(); if (/^(undo|undo that|take that back|take it back|firiye nao|ফিরিয়ে নাও|ফিরিয়ে নাও|ফিরিয়ে নিন)$/.test(s)) return this.undo(tell); if (/^(?:(?:jarvis|cockpit) )?(?:what (?:can|could|do) i say|what can you do|help|ki ki paro|ki bola jay|কী কী পারো|কী বলা যায়|কী বলা যায়)$/.test(s)) { this.H.act('open.live:n-say'); return NX.f.say; } if (/\b(run|start|do|chalao|koro)\b.*\b(diagnos\w*|system check|self ?test)\b|\bdiagnos\w* (chalao|koro)\b|ডায়াগনস্টিক.*চাল/.test(s)) { this.H.act('fx.scan'); this.H.act('open.live:n-scan'); return NX.f.scan; } if (!/\bprotocol\b|প্রোটোকল/.test(s)) {
      const own = Inside && typed && this.H.link() === 'online', away = own || this.H.link() !== 'online', o = away ? order(text, id => this.H.lit(id), !!this.H.notices.quiet(), getLang(), own) : null;
      if (o != null) { if (o === 'quiet') this.H.notices.hour(); else if (o) this.H.act(o); const t = /^timer\.(\d+)$/.exec(o); if (t) this.H.act('open.timer'); const words = t ? NX.f.focusOn(Number(t[1])) : o ? NX.f.doneIt : NX.f.already; if (tell) this.H.toast(words, 'good'); return words; }
      const c = away ? this.clock.said(text) : null; if (c != null) { if (tell) this.H.toast(c, 'good'); return c; }
      const kept = { tasks: this.H.tasks.list, shelf: this.shelf, focus: this.done }, a = !away ? null : own ? reply(text, kept, Date.now(), true) : reply(text, kept) ?? chat(text, kept, settingsStore.get('n.profile.name', '') || settingsStore.get('address', '')); if (a && tell) this.H.toast(a.length > 150 ? a.slice(0, 149) + '…' : a, 'good'); return a ?? this.catch(text, tell, own);
    }
    const name = s.replace(/\b(hey|jarvis|cockpit|nemesis|run|start|activate|begin|initiate|the|my|protocol|chalu|koro|on|please)\b|প্রোটোকল|চালু|করো|করুন|চালাও/g, ' ').replace(/\s+/g, ' ').trim(), all = this.shelf.protocols.list, hit = name && (all.find(r => str(r.v.name).toLowerCase() === name) ?? all.find(r => str(r.v.name).toLowerCase().startsWith(name))); if (!hit) return ''; this.run(hit); return NX.f.ran(str(hit.v.name));
  }
  get protocols() { return this.shelf.protocols.list.map(r => ({ title: NX.f.runName(str(r.v.name)), run: () => this.run(r) })); }
  titles: Record<string, (r: Rec) => { group: string; title: string; words: string }> = {};
  /** Every record, for the palette's search. */
  get records() { return Object.entries(this.titles).flatMap(([book, of]) => book === 'protocols' ? [] : this.shelf[book].list.slice(0, 400).map(r => ({ id: `rec:${book}:${r.id}`, ...of(r), run: () => this.peek(book, r.id) }))).filter(x => x.title); }
  private async tick() {
    void this.desk.see(); const now = Date.now(), on = this.shelf.guards.list.filter(g => g.on), letters = this.shelf.letters.list.filter(l => l.on && new Date(`${l.v.date}T${l.v.time || '09:00'}`).getTime() <= now);
    for (const p of this.shelf.protocols.list) { const key = due(p.v, now); if (key && this.shelf.protocols.put(this.shelf.protocols.list.map(x => x.id === p.id ? { ...x, v: { ...x.v, ran: key } } : x))) this.run(p); }
    if (on.length) { this.last = await this.H.readings().catch(() => null); for (const g of on) { const x = gauge(str(g.v.kind), Number(g.v.limit), this.last, navigator.onLine); if (x && this.watch.see(g.id, x.over, Number(g.v.minutes) || 0, now)) { const t = NX.f[str(g.v.kind).slice(3) as 'g_cpu']; this.H.alert(t, NX.f.passed(x.now), 'open.live:n-guards'); this.note(`${t}: ${NX.f.passed(x.now)}`, 'warn'); this.scan.wrong('warning', `${t}: ${NX.f.passed(x.now)}`); } } this.again('n-guards'); }
    if (letters.length && this.shelf.letters.put(this.shelf.letters.list.map(l => letters.includes(l) ? { ...l, on: false } : l))) { for (const l of letters) { this.H.alert(NX.f.letter, str(l.v.text), 'open.live:n-letters'); this.note(NX.f.letter, 'accent'); } this.again('n-letters'); }
  }
  gaugeOf(v: Vals) { return gauge(str(v.kind), Number(v.limit), this.last, navigator.onLine); }

  private async brief(): Promise<string> {
    const F = NX.f, now = Date.now(), h = new Date(now).getHours(), who = settingsStore.get('n.profile.name', '') || settingsStore.get('address', ''), r = await this.H.readings().catch(() => null), T = this.H.tasks.list.filter(t => !t.done), late = T.filter(t => t.at != null && t.at < now), today = T.filter(t => t.at != null && t.at >= now && sameDay(t.at, now)).sort((a, b) => a.at! - b.at!), free = T.filter(t => t.at == null), w = week(this.done);
    const line = (t: { title: string; at: number | null }) => `- ${t.at != null ? `${S.clock(new Date(t.at))}  ` : ''}${t.title}`, part = (head: string, l: string[]) => l.length ? `## ${head}\n${l.join('\n')}` : '';
    const day = iso(now), week7 = iso(now + 7 * 86400_000), goals = this.shelf.goals.list.filter(g => str(g.v.date) >= day && str(g.v.date) <= week7).map(g => `- ${str(g.v.name)}: ${str(g.v.date) === day ? F.dueDay : S.day(new Date(str(g.v.date) + 'T12:00'))}`), habits = this.shelf.habits.list.filter(h => !arr(h.v.days).includes(day)).map(h => `- ${str(h.v.name)}${streak(h.v.days) ? `  (${F.daysRun(streak(h.v.days))})` : ''}`);
    const soon = [0, 1, 2, 3, 4, 5, 6, 7].flatMap(n => { const d = iso(new Date(now + n * 86400_000)); return this.shelf.people.list.filter(p => birthday(p.v.birthday, d)).map(p => `- ${str(p.v.name)}: ${n ? S.day(new Date(d + 'T12:00')) : F.day}`); }), missions = this.shelf.missions.list.filter(m => nextStep(m.v.steps)).slice(0, 5).map(m => `- ${str(m.v.name)}: ${nextStep(m.v.steps)}`);
    const disk = r?.drives.length ? Math.min(...r.drives.map(d => d.Total - d.Used)) / GB : null, pc = r ? [`- ${F.g_cpu}: ${Math.round(r.cpu * 100)} %`, `- ${F.g_ram}: ${Math.round(r.ram * 100)} %`, ...(disk != null ? [`- ${F.g_disk}: ${NX.free(Math.round(disk))}`] : []), `- ${F.internet}: ${navigator.onLine ? F.netOn : F.netOff}`] : [];
    return digits([`# ${F.hello(h, who)}`, `${S.day(new Date(now))}. ${T.length ? F.open(T.length) : F.nothing}`, part(F.late, late.slice(0, 6).map(line)), part(F.next, today.slice(0, 8).map(line)), part(F.anytime, free.slice(0, 6).map(line)), part(F.missions, missions), part(F.birthdays, soon), part(F.goals, goals), part(F.habits, habits), part(F.machine, pc), part(F.attention, [`- ${F.today(w[6])}`, `- ${F.yesterday(w[5])}`, ...(this.H.notices.unread ? [`- ${F.unread(this.H.notices.unread)}`] : [])])].filter(Boolean).join('\n\n'));
  }
  modules(): Record<string, Module> {
    const F = () => NX.f; let read = '', part = '';
    const voice = () => window.speechSynthesis?.getVoices().find(v => v.lang.toLowerCase().startsWith(getLang()));
    const speak = () => { const sp = window.speechSynthesis, v = voice(); if (!v) { this.H.toast(F().noVoice, 'warn'); return; } if (sp.speaking) { sp.cancel(); return; } const u = new SpeechSynthesisUtterance(read.replace(/^[#\-] ?|^## /gm, '')); u.voice = v; u.rate = .95; u.pitch = .7; sp.speak(u); };
    const focus = () => { const w = week(this.done), days = [6, 5, 4, 3, 2, 1, 0].map(d => new Date(Date.now() - d * 86400_000).toLocaleDateString(getLang() === 'bn' ? 'bn-BD' : 'en-GB', { weekday: 'short' })); let run = 0; for (let i = w.length - 1; i >= 0 && (w[i] > 0 || i === 6); i--) if (w[i]) run++; return { chart: { values: w, text: `${days[0]} – ${days[6]}` }, facts: { items: [{ label: F().day, value: F().min(w[6]), tone: w[6] ? 'good' : 'normal' }, { label: F().sevenDays, value: F().min(w.reduce((a, b) => a + b, 0)) }, { label: F().inARow, value: digits(String(run)) }] } }; };
    const box = () => ({ lines: [...this.tale, ...this.H.notices.list.filter(n => n.at >= (this.tale[0]?.at ?? 0) && !/n-(guards|letters)$/.test(n.act)).map(n => ({ at: n.at, text: [n.title, n.text].filter(Boolean).join(': '), tone: n.tone }))].sort((a, b) => a.at - b.at).slice(-300).map(t => ({ at: `${sameDay(t.at, Date.now()) ? '' : S.day(new Date(t.at)) + ' '}${S.clock(new Date(t.at))}`, text: t.text, tone: t.tone })) });
    const weekly = () => {
      const F = NX.f, w = review({ closed: this.H.tasks.closed, focus: this.done, habits: this.shelf.habits.list, money: this.shelf.money.list, journal: this.shelf.journal.list }), n = (x: number) => digits(x.toLocaleString('en-US')), tile = (label: string, x: Sum, show = n, fine = true) => ({ label, value: `${show(x.now)}  ·  ${F.weekBefore(show(x.before))}`, tone: fine && x.now > x.before ? 'good' : 'normal' });
      return { sum: { items: [tile(F.doneTasks, w.tasks), tile(F.focus, w.focus, F.min), tile(F.habits, w.ticks), tile(F.spent, w.spent, n, false)] }, chart: { values: w.perDay, text: `${S.day(new Date(w.days[0] + 'T12:00'))} – ${S.day(new Date(w.days[6] + 'T12:00'))}` },
        habits: { items: w.habits.slice(0, 5).map(h => ({ id: h.id, title: h.name, value: digits(`${h.n} / 7`), share: h.n / 7, tone: h.n === 7 ? 'good' : 'normal' })) }, list: { items: w.finished.map((t, i) => ({ id: String(i), title: t.title, value: S.day(new Date(t.at)) })) }, mood: { text: w.mood ? F.moodWeek(F[Moods[w.mood - 1].slice(3) as 'm_ok']) : F.weekHow } };
    };
    const says = () => Inside ? F().saysIn : F().says;
    return { ...this.desk.modules(), ...this.scan.modules(), ...this.clock.modules(),
      'n-briefing': { every: 30000, spec: () => ({ id: 'n-briefing', title: F().briefing, size: 'l', blocks: [{ type: 'doc', key: 'doc', text: read, high: 440 }, { type: 'buttons', key: 'do', items: [{ id: 'say', label: F().aloud, on: true }, { id: 'tasks', label: F().w_tasks }] }] }), look: async () => { read = await this.brief(); return { blocks: { doc: { text: read } } }; }, press: (_b, i) => { if (i === 'say') speak(); else this.H.act('open.live:tasks'); } },
      'n-say': { every: 1e9, spec: () => { return { id: 'n-say', title: F().say, blocks: [{ type: 'tabs', key: 'tab', on: part || '0', items: Object.keys(says()).map((label, i) => ({ id: String(i), label })) }, ...Object.values(says()).map((l, k) => ({ type: 'list', key: 'l' + k, tab: String(k), press: true, rows: 9, icon: 'chat', items: l.map((title, i) => ({ id: String(i), title })) })), { type: 'text', key: 'how', tone: 'quiet', text: Inside ? F().sayHow.split(/(?<=[.।]) /)[0] : F().sayHow }] }; }, press: (b, i) => { if (b === 'tab') { part = i; this.again('n-say'); } else { const s = Object.values(says())[Number(b.slice(1))]?.[Number(i)]; if (s) this.H.act('typing ' + s); } } },
      'n-week': { every: 30000, spec: () => { const w = weekly(); return { id: 'n-week', title: F().week, blocks: [{ type: 'facts', key: 'sum', ...w.sum }, { type: 'chart', key: 'chart', style: 'bars', label: F().doneTasks, ...w.chart }, { type: 'list', key: 'list', rows: 4, icon: 'tick', empty: F().noneDone, ...w.list }, ...(w.habits.items.length ? [{ type: 'list', key: 'habits', rows: 5, icon: 'ring', ...w.habits }] : []), { type: 'text', key: 'mood', tone: 'quiet', ...w.mood }] }; }, look: async () => ({ blocks: weekly() }) },
      'n-focus': { every: 30000, spec: () => { const x = focus(); return { id: 'n-focus', title: F().focus, blocks: [{ type: 'facts', key: 'facts', tiles: true, ...x.facts }, { type: 'chart', key: 'chart', style: 'bars', label: F().sevenDays, ...x.chart }, { type: 'buttons', key: 'do', items: [15, 25, 50].map(m => ({ id: 'timer.' + m, label: F().min(m), on: m === 25 })) }, { type: 'text', key: 'say', tone: 'quiet', text: F().focusHow }] }; }, look: async () => ({ blocks: focus() }), press: (_b, i) => { if (i.startsWith('timer.')) { this.H.act(i); this.H.toast(F().focusOn(Number(i.slice(6))), 'good'); } } },
      'n-blackbox': { every: 15000, spec: () => ({ id: 'n-blackbox', title: F().blackbox, size: 'l', blocks: [{ type: 'log', key: 'log', show: 14, ...box() }, { type: 'buttons', key: 'do', items: [{ id: 'clear', label: F().wipe, confirm: NX.sure }] }, { type: 'text', key: 'say', tone: 'quiet', text: F().boxHow }] }), look: async () => ({ blocks: { log: box() } }), press: (_b, i) => { if (i === 'clear') { this.tale = []; this.note(F().wiped); } } },
    };
  }
}
