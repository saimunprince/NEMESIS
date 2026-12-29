// The cockpit looks at itself: a diagnostic that checks one real thing after another, and a list of what went wrong or could not be done.
import { digits, getLang } from '../i18n';
import { S } from '../strings';
import { sameDay } from '../live/tasks';
import { live, type HubHost, type Module } from '../live/hub';
import { GB, type ReadingsSample } from '../cockpit/readings';
import type { PerfMeter } from '../engine/perf';
import { NX } from './strings';

export type Kind = 'error' | 'warning' | 'unmet';
export interface Problem { at: number; kind: Kind; text: string; /** how often in a row */ n: number }
/** One more; the same again right after counts on the one that is there. What looks like a key or a token is not kept. */
export function add(list: Problem[], kind: Kind, text: string, at: number): Problem[] {
  const t = text.replace(/((?:token|key|password|secret|auth\w*)["']?\s*[=:]\s*)["']?[^\s"'&,;]+/gi, '$1…').replace(/\s+/g, ' ').trim().slice(0, 300), last = list.at(-1); if (!t) return list;
  return last && last.kind === kind && last.text === t ? [...list.slice(0, -1), { ...last, at, n: last.n + 1 }] : [...list, { at, kind, text: t, n: 1 }].slice(-200);
}
/** What was measured, as a verdict: [value, tone]. `null` when this computer does not tell. */
export function judge(id: string, r: ReadingsSample | null): [string, 'good' | 'warn'] | null {
  if (!r) return null; const pct = (x: number): [string, 'good' | 'warn'] => [`${Math.round(x * 100)} %`, x >= .9 ? 'warn' : 'good'];
  if (id === 'cpu') return pct(r.cpu); if (id === 'ram') return pct(r.ram); if (id === 'heat') { const h = parseFloat(r.heat); return Number.isFinite(h) && h > 0 ? [`${Math.round(h)} °C`, h >= 85 ? 'warn' : 'good'] : null; }
  if (id === 'disk') { if (!r.drives.length) return null; const gb = Math.min(...r.drives.map(d => d.Total - d.Used)) / GB; return [NX.free(Math.round(gb)), gb < 10 ? 'warn' : 'good']; } return null;
}
type Row = { id: string; title: string; value: string; tone: 'good' | 'warn' | 'quiet' | 'normal' | 'accent'; icon: string };
/** What a press on a row opens. */
const Opens: Record<string, string> = { cpu: 'apps', ram: 'apps', heat: 'n-trends', disk: 'n-trends', net: 'network', core: 'link', backup: 'n-vault', restart: 'programs', wrong: 'n-problems' };
const Icon: Record<string, string> = { picture: 'picture', cpu: 'processor', ram: 'memory', heat: 'processor', disk: 'drive', store: 'drive', net: 'network', updates: 'package', failed: 'processor', restart: 'question', mic: 'mic', sound: 'sound', voice: 'sound', core: 'network', backup: 'drive', wrong: 'question' };

export class Scan {
  private list: Problem[] = []; private rows: Row[] = []; private busy = false; private at = 0; private lang = ''; private tab = 'all';
  constructor(private H: HubHost, private again: (id: string) => void, private note: (text: string, tone?: string) => void) {
    try { const l = JSON.parse(localStorage.getItem('cockpit.features.problems') ?? '[]'); if (Array.isArray(l)) this.list = l.filter(p => p && Number.isFinite(p.at) && typeof p.text === 'string' && ['error', 'warning', 'unmet'].includes(p.kind)); } catch { /* none */ }
    addEventListener('error', e => { if (e.message) this.wrong('error', e.message); }); addEventListener('unhandledrejection', e => this.wrong('error', String((e.reason as Error)?.message ?? e.reason)));
  }
  wrong(kind: Kind, text: string) { this.list = add(this.list, kind, text, Date.now()); this.save(); }
  private save() { try { localStorage.setItem('cockpit.features.problems', JSON.stringify(this.list)); } catch { /* no room: only for now */ } this.again('n-problems'); }

  private checks(r: Promise<ReadingsSample | null>, sys: Promise<any> = Promise.resolve(null)): [string, () => Promise<[string, Row['tone']] | null>][] {
    const F = NX.f, right = async (name: string) => { try { return (await navigator.permissions.query({ name: name as PermissionName })).state; } catch { return ''; } };
    return [
      ['picture', async () => { const s = ((window as unknown as { cockpitPerf?: PerfMeter }).cockpitPerf)?.stats(); return s && s.frames > 20 ? [F.fps(Math.round(s.fps)), s.fps < 28 ? 'warn' : 'good'] : null; }],
      ...['cpu', 'ram', 'heat', 'disk'].map(id => [id, async () => judge(id, await r)] as [string, () => Promise<[string, Row['tone']] | null>]),
      ['store', async () => { try { localStorage.setItem('cockpit.try', 'x'.repeat(50_000)); localStorage.removeItem('cockpit.try'); return [NX.yes, 'good']; } catch { return [F.noRoom, 'warn']; } }],
      ['net', async () => navigator.onLine ? [F.netOn, 'good'] : [F.netOff, 'warn']],
      ['updates', async () => { const h = await sys; return h?.updates == null ? null : [h.updates ? digits(F.waiting(h.updates)) : F.upToDate, 'good']; }],
      ['failed', async () => { const h = await sys; return h?.failed == null ? null : h.failed.length ? [h.failed.length > 1 ? digits(String(h.failed.length)) : h.failed[0].slice(0, 34), 'warn'] : [F.noneFailed, 'good']; }],
      ['restart', async () => { const h = await sys; return !h ? null : h.restart ? [F.needed, 'warn'] : [F.notNeeded, 'good']; }],
      ['mic', async () => { const s = await right('microphone'), n = (await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? []).filter(d => d.kind === 'audioinput').length; return !n ? [F.noneFound, 'warn'] : s === 'denied' ? [NX.no, 'warn'] : s === 'prompt' ? [NX.ask, 'quiet'] : [NX.yes, 'good']; }],
      ['sound', async () => (await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? []).some(d => d.kind === 'audiooutput') ? [NX.yes, 'good'] : [F.noneFound, 'warn']],
      ['voice', async () => window.speechSynthesis?.getVoices().some(v => v.lang.toLowerCase().startsWith(getLang())) ? [NX.yes, 'good'] : [F.noneFound, 'quiet']],
      ['core', async () => { const l = this.H.link(); return l === 'online' ? [F.netOn, 'good'] : l === 'none' ? [F.notLinked, 'quiet'] : [F.netOff, 'warn']; }],
      ['backup', async () => { let at = 0; try { at = Number(localStorage.getItem('cockpit.features.saved')); } catch { /* never */ } return !at ? [F.never, 'quiet'] : [S.day(new Date(at)), Date.now() - at > 30 * 86400_000 ? 'warn' : 'good']; }],
      ['wrong', async () => { const n = this.list.filter(p => p.kind === 'error' && sameDay(p.at, Date.now())).length; return [digits(String(n)), n ? 'warn' : 'good']; }],
    ];
  }
  private view() {
    const F = NX.f, all = this.checks(Promise.resolve(null)).length, done = this.rows.filter(r => r.tone !== 'accent').length, warn = this.rows.filter(r => r.tone === 'warn').length;
    return { bar: { label: this.busy ? F.scanning : this.at ? warn ? F.scanBad(warn) : F.scanGood : '', value: this.at || this.busy ? done / all : 0, text: digits(`${done} / ${all}`), tone: warn ? 'warn' : this.busy ? 'accent' : 'good' }, list: { items: this.rows }, do: { items: [{ id: 'run', label: this.busy ? F.scanning : F.scanAgain, on: !this.busy }] } };
  }
  private async run() {
    if (this.busy) return; this.busy = true; this.lang = getLang(); this.rows = []; const F = NX.f, show = () => { if (this.H.isOpen('n-scan')) this.H.patch('n-scan', { blocks: this.view() }); }, r = this.H.readings().catch(() => null);
    for (const [id, look] of this.checks(r, live('health').catch(() => null))) {
      const row: Row = { id, title: F[('s_' + id) as 's_cpu'], value: '…', tone: 'accent', icon: Icon[id] }; this.rows = [row, ...this.rows]; show();
      // each is on screen long enough to be read as it happens
      const [x] = await Promise.all([look().catch(() => null), new Promise(res => setTimeout(res, 170))]); this.rows = this.rows.map(o => o === row ? { ...row, value: x?.[0] ?? F.notTold, tone: x?.[1] ?? 'quiet' } : o);
    }
    const bad = this.rows.filter(x => x.tone === 'warn'); this.rows = [...bad, ...this.rows.filter(x => x.tone !== 'warn').reverse()]; this.busy = false; this.at = Date.now(); show(); this.note(bad.length ? `${F.scan}: ${bad.map(b => `${b.title} ${b.value}`).join(', ')}` : `${F.scan}: ${F.scanGood}`, bad.length ? 'warn' : 'good'); if (!this.H.isOpen('n-scan')) this.H.toast(bad.length ? F.scanBad(bad.length) : F.scanGood, bad.length ? 'warn' : 'good');
  }

  modules(): Record<string, Module> {
    const F = () => NX.f, when = (t: number) => `${sameDay(t, Date.now()) ? '' : S.day(new Date(t)) + ' '}${S.clock(new Date(t))}`;
    return {
      'n-scan': { every: 1e9, spec: () => { const v = this.view(); return { id: 'n-scan', title: F().scan, blocks: [{ type: 'progress', key: 'bar', ...v.bar }, { type: 'list', key: 'list', press: true, rows: 16, icon: 'tick', empty: F().scanning, ...v.list }, { type: 'buttons', key: 'do', ...v.do }] }; },
        // opening it starts it, unless it has just been done
        look: async () => { if (Date.now() - this.at > 60_000 || this.lang !== getLang()) void this.run(); return { blocks: this.view() }; }, press: (k, i) => { if (k === 'do') void this.run(); else if (Opens[i]) this.H.act('open.live:' + Opens[i]); } },
      'n-problems': { every: 1e9, spec: () => {
        const kinds: Kind[] = ['error', 'warning', 'unmet'], l = this.list.filter(p => this.tab === 'all' || p.kind === this.tab).reverse(), report = l.map(p => `${new Date(p.at).toISOString()}  ${p.kind}${p.n > 1 ? ` x${p.n}` : ''}  ${p.text}`).join('\n');
        return { id: 'n-problems', title: F().problems, note: this.list.length ? String(this.list.length) : '', blocks: [{ type: 'tabs', key: 'tab', on: this.tab, items: ['all', ...kinds].map(id => ({ id, label: F()[('k_' + id) as 'k_all'] })) },
          { type: 'list', key: 'list', rows: 6, lines: 3, icon: 'tick', empty: F().noProblems, items: l.map((p, i) => ({ id: 'p' + i, icon: p.kind === 'unmet' ? 'question' : 'bell', title: p.text, note: `${F()[('k_' + p.kind) as 'k_all']}  ·  ${when(p.at)}`, value: p.n > 1 ? `× ${p.n}` : '', tone: p.kind === 'error' ? 'warn' : 'normal' })) },
          ...(l.length ? [{ type: 'buttons', key: 'do', items: [{ id: 'copy', label: F().copyAll, copy: report, on: true }, { id: 'clear', label: F().wipe, confirm: NX.sure }] }] : []), { type: 'text', key: 'say', tone: 'quiet', text: F().problemsHow }] };
      }, press: (k, i) => { if (k === 'tab') { this.tab = i; this.again('n-problems'); } else if (i === 'clear') { this.list = this.tab === 'all' ? [] : this.list.filter(p => p.kind !== this.tab); this.save(); } } },
    };
  }
}
