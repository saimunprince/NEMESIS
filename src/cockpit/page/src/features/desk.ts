// Three windows made from what the others keep: a calendar of everything that has a day, trends of this computer with an honest forecast,
// and a vault that puts all of it in one file and back.
import { digits, getLang } from '../i18n';
import { S } from '../strings';
import { comesOn, sameDay } from '../live/tasks';
import type { HubHost, Module } from '../live/hub';
import { GB, type ReadingsSample } from '../cockpit/readings';
import { saveFile } from '../live/editor';
import { NX } from './strings';
import type { Rec, Shelf } from './pages';

const str = (v: unknown) => typeof v === 'string' ? v : v == null ? '' : String(v);
export const iso = (t: number | Date) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** `n` days further, also over a change of the clocks. */
export const shift = (day: string, n: number) => { const [y, m, d] = day.split('-').map(Number); return iso(new Date(y, m - 1, d + n, 12)); };

/** Days in a row up to today; a day that isn't over yet doesn't break it. */
export function streak(days: unknown, today = iso(Date.now())): number {
  const has = new Set(Array.isArray(days) ? days : []); let at = has.has(today) ? today : shift(today, -1), n = 0; while (has.has(at)) { n++; at = shift(at, -1); } return n;
}

/** A mission's steps, one a line; those that are done start with a tick. */
export const stepsOf = (v: unknown) => str(v).split('\n').map(s => s.trim()).filter(Boolean).map(s => ({ done: /^[✓✔]/.test(s), text: s.replace(/^[✓✔]\s*/, '') }));
export const nextStep = (v: unknown) => stepsOf(v).find(s => !s.done)?.text ?? '';
/** The same steps with the next one ticked off. */
export const tickStep = (v: unknown) => { let hit = false; return stepsOf(v).map(s => { const now = !s.done && !hit; hit ||= now; return s.done || now ? `✓ ${s.text}` : s.text; }).join('\n'); };
/** Whether someone born on `born` has a birthday on `day`; those of 29 February have it on the 28th in a short year. */
export const birthday = (born: unknown, day: string) => { const b = str(born).slice(5), d = day.slice(5); return !!b && (b === d || b === '02-29' && d === '02-28' && shift(day, 1).slice(5) === '03-01'); };

export interface Entry { id: string; at: string; icon: string; title: string; note: string; tone: string; act: string }
/** What stands on a day. Routines are shown for the days to come only: whether one ran is not known here. */
export function entries(day: string, today: string, tasks: { id: string; title: string; at: number | null; done: boolean; every?: string }[], shelf: Record<string, { list: Rec[] }>): Entry[] {
  const F = NX.f, out: Entry[] = [], put = (id: string, icon: string, title: string, note: string, tone: string, act: string, at = '') => out.push({ id, at, icon, title, note, tone, act }), clock = (hm: string) => /^\d\d:\d\d$/.test(hm) ? S.clock(new Date(`2000-01-01T${hm}`)) : '';
  for (const t of tasks) if (t.at != null && (iso(t.at) === day || !t.done && comesOn(t.at, t.every, new Date(day + 'T12:00')))) { const d = new Date(t.at), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; put('t.' + t.id, 'tick', t.title, [clock(hm), F.w_tasks].join('  ·  '), t.done ? 'quiet' : day < today ? 'warn' : 'normal', 'tasks', hm); }
  const [y, m, d] = day.split('-').map(Number), wd = new Date(y, m - 1, d, 12).getDay();
  if (day >= today) for (const r of shelf.routines.list) if (r.on) {
    const w = str(r.v.when).slice(9), yes = w === 'sDaily' || w === 'sWeekdays' && wd > 0 && wd < 6 || w === 'sWeekly' && r.v.day === 'd' + wd || w === 'sOnce' && r.v.date === day; if (yes) put('r.' + r.id, 'clock', str(r.v.name), clock(str(r.v.time)), 'quiet', 'n-routines', str(r.v.time));
  }
  for (const r of shelf.letters.list) if (r.v.date === day) put('l.' + r.id, 'mail', r.on ? F.sealed : F.letter, clock(str(r.v.time)), 'accent', 'n-letters', str(r.v.time));
  for (const r of shelf.goals.list) if (r.v.date === day) put('g.' + r.id, 'target', str(r.v.name), F.dueDay, 'accent', 'n-goals');
  for (const r of shelf.missions?.list ?? []) if (r.v.date === day) put('m.' + r.id, 'target', str(r.v.name), nextStep(r.v.steps) || F.dueDay, nextStep(r.v.steps) ? 'accent' : 'quiet', 'n-missions');
  for (const r of shelf.journal?.list ?? []) if (r.v.date === day) put('j.' + r.id, 'text', str(r.v.text).replace(/\s+/g, ' ').slice(0, 80), F.journal, 'quiet', 'n-journal');
  for (const r of shelf.people?.list ?? []) if (birthday(r.v.birthday, day)) put('b.' + r.id, 'bell', str(r.v.name), F.birthday, 'good', 'n-people');
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** One reading: time, processor and memory in per cent, heat in °C (0: not told), free space of the fullest drive in GB (-1: not told). */
export type Mark = [at: number, cpu: number, ram: number, heat: number, free: number];
export function mark(r: ReadingsSample, now: number): Mark { const h = parseFloat(r.heat); return [now, Math.round(r.cpu * 100), Math.round(r.ram * 100), Number.isFinite(h) && h > 0 ? Math.round(h) : 0, r.drives.length ? Math.round(Math.min(...r.drives.map(d => d.Total - d.Used)) / 1e8) / 10 : -1]; }
/** Days until the fullest drive is full, by the straight line through the readings. 'soon': too few to say (two days at least). 'steady': not filling up, or not within two years. */
export function forecast(l: Mark[]): number | 'soon' | 'steady' {
  const p = l.filter(x => x[4] >= 0); if (p.length < 12 || p[p.length - 1][0] - p[0][0] < 2 * 86400_000) return 'soon';
  const X = p.map(x => (x[0] - p[0][0]) / 86400_000), mx = X.reduce((a, b) => a + b) / p.length, my = p.reduce((a, b) => a + b[4], 0) / p.length, slope = p.reduce((s, q, i) => s + (X[i] - mx) * (q[4] - my), 0) / X.reduce((s, x) => s + (x - mx) ** 2, 0), days = -p[p.length - 1][4] / slope;
  return slope < 0 && days < 730 ? Math.max(1, Math.round(days)) : 'steady';
}

/** Everything the cockpit keeps, except the link to the core (its word is a secret) and what only matters while it runs. */
const Mine = (k: string) => /^cockpit\.[a-z][\w.]*$/.test(k) && !/^cockpit\.(backend|back$|lost$)/.test(k);
export function pack(s: Pick<Storage, 'length' | 'key' | 'getItem'>, now: number): string {
  const data: Record<string, string> = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i)!; if (Mine(k)) data[k] = s.getItem(k)!; } return JSON.stringify({ cockpit: 1, at: now, data }, null, 1);
}
/** What a backup holds, or null when it isn't one. Only the cockpit's own keys come through, and only text. */
export function unpack(text: string): { at: number; data: Record<string, string> } | null {
  try { const b = JSON.parse(text), e = Object.entries(b?.data ?? {}).filter((x): x is [string, string] => Mine(x[0]) && typeof x[1] === 'string'); return b?.cockpit === 1 && Number.isFinite(b.at) && e.length ? { at: b.at, data: Object.fromEntries(e) } : null; } catch { return null; }
}
const Records = ['notes', 'journal', 'missions', 'goals', 'habits', 'money', 'snippets', 'protocols', 'guards', 'letters', 'people', 'places', 'routines', 'skills'];
const count = (v: string | null | undefined) => { try { const l = JSON.parse(v ?? '[]'); return Array.isArray(l) ? l.length : 0; } catch { return 0; } };

export class Desk {
  marks: Mark[] = [];
  constructor(private H: HubHost, private shelf: Record<string, Shelf>, private again: (id: string) => void, private note: (text: string, tone?: string) => void) {
    try { const l = JSON.parse(localStorage.getItem('cockpit.features.trends') ?? '[]'); if (Array.isArray(l)) this.marks = l.filter(x => Array.isArray(x) && x.length === 5 && x.every(Number.isFinite)); } catch { /* none */ }
  }
  /** Every five minutes one reading, a week of them. */
  async see(now = Date.now()) {
    if (now - (this.marks.at(-1)?.[0] ?? 0) < 300_000) return; const r = await this.H.readings().catch(() => null); if (!r) return;
    this.marks = [...this.marks, mark(r, now)].slice(-2016); try { localStorage.setItem('cockpit.features.trends', JSON.stringify(this.marks)); } catch { /* no room: only for now */ } this.again('n-trends');
  }
  entries(day: string) { return entries(day, iso(Date.now()), this.H.tasks.list, this.shelf); }

  modules(): Record<string, Module> {
    const H = this.H, F = () => NX.f; let pick = iso(Date.now()), month = pick.slice(0, 7), tab = 'month', turn = 0, held: { at: number; data: Record<string, string> } | null = null, side = 'save';
    const long = (day: string) => S.date(new Date(day + 'T12:00'));
    const today = () => this.entries(pick).map(({ id, icon, title, note, tone }) => ({ id, icon, title, note, tone }));
    const marks = () => { const [y, m] = month.split('-').map(Number); return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => { const date = `${month}-${String(i + 1).padStart(2, '0')}`, e = this.entries(date); return { date, n: e.length, tone: e.some(x => x.tone === 'warn') ? 'warn' : e.every(x => x.tone === 'quiet') ? 'quiet' : 'accent' }; }).filter(d => d.n); };
    const line = (label: string, i: 1 | 2 | 3 | 4, unit: string, l: Mark[], key: string, tone = 'normal') => {
      const got = l.filter(x => i === 4 ? x[4] >= 0 : i !== 3 || x[3] > 0); if (got.length < 2) return null; const n = Math.min(60, got.length), v = Array.from({ length: n }, (_, k) => { const part = got.slice(Math.floor(k * got.length / n), Math.floor((k + 1) * got.length / n)); return part.reduce((s, x) => s + x[i], 0) / part.length; }), show = (a: number) => i === 4 ? Math.round(a * 1e10 / GB) / 10 : a;   // kept in thousands of millions, shown as this PC counts
      return { type: 'chart', key, label, style: 'line', keep: n, values: v, max: i === 4 ? 0 : 100, tone, text: digits(`${F().most} ${show(Math.max(...got.map(x => x[i])))}${unit}  ·  ${F().now} ${show(got.at(-1)![i])}${unit}`) };
    };
    return {
      'n-calendar': { every: 60000, look: async () => ({ blocks: { cal: { days: marks() }, day: { items: today() } } }),
        spec: () => ({ id: 'n-calendar', title: F().calendar, blocks: [{ type: 'tabs', key: 'tab', on: tab, items: [{ id: 'month', label: F().calendar }, { id: 'add', label: NX.fresh }] },
            { type: 'calendar', key: 'cal', tab: 'month', month, pick, days: marks() }, { type: 'list', key: 'day', tab: 'month', press: true, rows: 4, icon: 'clock', empty: F().freeDay, items: today() },
            { type: 'form', key: 'f' + turn, tab: 'add', submit: F().addTask, items: [{ id: 'title', label: F().what, needed: true, max: 200 }, { id: 'date', label: F().onDay, kind: 'date', value: pick, needed: true }, { id: 'time', label: F().time, kind: 'time', value: '09:00', needed: true }, { id: 'every', label: F().repeat, kind: 'choice', options: Object.values(F().again), value: F().again.o }] }, { type: 'text', key: 'say', tone: 'quiet', tab: 'month', text: F().calHow }] }),
        press: (k, i, v) => {
          if (k === 'tab') { if (i === 'add' && tab !== 'add') turn++; tab = i; } else if (k === 'cal') { if (i[0] === 'm') month = i.slice(2); else pick = i.slice(2); }
          else if (k === 'day') { const e = this.entries(pick).find(x => x.id === i); if (e) H.act('open.live:' + e.act); return; }
          else if (v) { const at = new Date(`${v.date}T${v.time}`).getTime(); if (!Number.isFinite(at)) return; if (H.tasks.put(str(v.title).trim(), at, Date.now(), Object.entries(F().again).map(([k, x]) => x === v.every && k !== 'o' ? k === 'm' ? 'm' + Number(str(v.date).slice(8)) : k : '').join('') || undefined)) { pick = str(v.date); month = pick.slice(0, 7); tab = 'month'; turn++; H.toast(F().added(long(pick)), 'good'); } else H.toast(NX.full, 'warn'); }
          this.again('n-calendar');
        } },
      'n-trends': { every: 1e9,
        spec: () => {
          const day = this.marks.filter(x => x[0] > Date.now() - 86400_000), f = forecast(this.marks), charts = [line(F().g_cpu, 1, ' %', day, 'cpu'), line(F().g_ram, 2, ' %', day, 'ram'), line(F().g_heat, 3, ' °C', day, 'heat', 'warn'), line(F().g_disk, 4, ' GB', this.marks, 'disk', 'accent')].filter(Boolean), when = (t: number) => `${sameDay(t, Date.now()) ? '' : S.day(new Date(t)) + ' '}${S.clock(new Date(t))}`;
          return { id: 'n-trends', title: F().trends, blocks: [...(charts.length ? charts : [{ type: 'text', key: 'none', text: F().noTrends }]), { type: 'facts', key: 'facts', items: [{ label: F().diskFull, value: f === 'soon' ? F().tooSoon : f === 'steady' ? F().steady : F().inDays(f), tone: typeof f === 'number' && f < 30 ? 'warn' : 'normal' }, ...(this.marks.length ? [{ label: F().since, value: when(this.marks[0][0]) }] : [])] }, { type: 'text', key: 'say', tone: 'quiet', text: F().trendsHow }] };
        } },
      'n-vault': { every: 1e9,
        spec: () => {
          const rows = (get: (k: string) => string | null | undefined) => [{ label: F().w_tasks, value: digits(String(count(get('cockpit.tasks')))) }, ...Records.map(id => ({ label: str((NX.f as Record<string, unknown>)['b_' + id]), value: digits(String(count(get('cockpit.features.' + id)))) })).filter(x => x.value !== digits('0'))];
          let last = 0; try { last = Number(localStorage.getItem('cockpit.features.saved')); } catch { /* never */ }
          return { id: 'n-vault', title: F().vault, blocks: [{ type: 'tabs', key: 'tab', on: side, items: [{ id: 'save', label: F().backup }, { id: 'back', label: F().restore }] },
            { type: 'facts', key: 'have', tab: 'save', items: [...rows(k => localStorage.getItem(k)), { label: F().lastBackup, value: last ? S.day(new Date(last)) : F().never, tone: last ? 'normal' : 'warn' }] }, { type: 'buttons', key: 'do', tab: 'save', items: [{ id: 'save', label: F().saveFile, on: true }] }, { type: 'text', key: 's1', tab: 'save', tone: 'quiet', text: F().vaultHow },
            ...(held ? [{ type: 'facts', key: 'in', tab: 'back', items: [{ label: F().madeOn, value: S.day(new Date(held.at)) }, ...rows(k => held!.data[k])] }, { type: 'buttons', key: 'do2', tab: 'back', items: [{ id: 'put', label: F().putBack, tone: 'warn', confirm: F().replace }, { id: 'no', label: F().notThis }] }]
              : [{ type: 'form', key: 'f' + turn, tab: 'back', submit: F().look, items: [{ id: 'file', label: F().backupFile, kind: 'file', accept: '.json,application/json', needed: true }] }]), { type: 'text', key: 's2', tab: 'back', tone: 'quiet', text: F().restoreHow }] };
        },
        press: (k, i, v) => {
          if (k === 'tab') side = i;
          else if (i === 'save') { void this.save(); return; }
          else if (i === 'no') { held = null; turn++; }
          else if (i === 'put' && held) { if (this.restore(held.data)) location.reload(); else H.toast(NX.notKept, 'warn'); return; }
          else if (v) { const file = v.file as { data?: string } | null; let text = ''; try { text = new TextDecoder().decode(Uint8Array.from(atob(str(file?.data)), c => c.charCodeAt(0))); } catch { /* no file */ } held = unpack(text); if (!held) { turn++; H.toast(F().noBackup, 'warn'); } }
          this.again('n-vault');
        } },
    };
  }
  /** Counted as a backup only once the file is written: the person may close the dialog, or the drive may be full. */
  private async save() {
    const now = Date.now(), ok = await saveFile(`cockpit-backup-${iso(now)}.json`, 'application/json', '.json', () => pack(localStorage, now)); if (ok === null) return; if (!ok) { this.H.toast(NX.f.notSaved, 'warn'); return; }
    try { localStorage.setItem('cockpit.features.saved', String(now)); } catch { /* full */ } this.note(NX.f.backupMade, 'good'); this.again('n-vault');
  }
  /** All of the file or nothing: when there is no room, what was there is put back. */
  private restore(data: Record<string, string>): boolean {
    const was = Object.keys(data).map(k => [k, localStorage.getItem(k)] as const);
    try { for (const [k, v] of Object.entries(data)) localStorage.setItem(k, v); return true; } catch { for (const [k, v] of was) if (v == null) localStorage.removeItem(k); for (const [k, v] of was) if (v != null) try { localStorage.setItem(k, v); } catch { /* it fitted before */ } return false; }
  }
}
export const weekdayDots = (days: unknown, today = iso(Date.now())) => { const has = new Set(Array.isArray(days) ? days : []); return [6, 5, 4, 3, 2, 1, 0].map(n => has.has(shift(today, -n)) ? '●' : '○').join(' '); };
export const monthName = (m: string) => new Date(m + '-15T12:00').toLocaleDateString(getLang() === 'bn' ? 'bn-BD' : 'en-GB', { month: 'short' });
