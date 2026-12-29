// The clock window: a stopwatch that keeps counting when the window or the app is closed, the time in other cities, and the sun and
// the moon, worked out here from the date alone. Also what can be asked or ordered of it in a sentence.
import { digits, getLang } from '../i18n';
import { S } from '../strings';
import { CITIES, chosen, light, sun, type City } from '../cockpit/land';
import type { HubHost, Module } from '../live/hub';
import { NX } from './strings';

const Day = 86400_000, Horizon = Math.sin(-.833 * Math.PI / 180), rad = Math.PI / 180;
/** Sunrise and sunset on the day that starts at `midnight`, to the minute or two. Null on a day it does not rise or set. */
export function sunDay(midnight: number, lat: number, lon: number): { rise: number; set: number } | null {
  let rise = 0, set = 0, was = light(lat, lon, sun(midnight)) > Horizon;
  for (let t = midnight + 60_000; t < midnight + Day; t += 60_000) { const up = light(lat, lon, sun(t)) > Horizon; if (up !== was) { if (up) rise ||= t; else set ||= t; was = up; } }
  return rise && set ? { rise, set } : null;
}
/** How far the moon stands ahead of the sun, 0..360: 0 is new, 180 full. Good to about half a degree, an hour of the moon's way. */
export function moonAngle(at: number): number {
  const d = at / Day - 10957.5, sin = (a: number) => Math.sin(a * rad), M = 357.529 + .98560028 * d, m = 134.963 + 13.064993 * d, D = 297.850 + 12.190749 * d, F = 93.272 + 13.22935 * d;
  const a = D + 6.289 * sin(m) - 1.274 * sin(m - 2 * D) + .658 * sin(2 * D) + .214 * sin(2 * m) - .186 * sin(M) - .114 * sin(2 * F) + .059 * sin(2 * D - 2 * m) + .057 * sin(2 * D - M - m) + .053 * sin(2 * D + m) + .046 * sin(2 * D - M) + .041 * sin(m - M) - .035 * sin(D) - .031 * sin(M + m) - 1.915 * sin(M) - .020 * sin(2 * M);
  return ((a % 360) + 360) % 360;
}
/** The next time the moon stands at `angle`. */
export function nextMoon(angle: number, from: number): number { let t = from; for (let i = 0; i < 6; i++) { const left = (((angle - moonAngle(t)) % 360) + 360) % 360; t += (i && left > 180 ? left - 360 : left) / 12.190749 * Day; } return t; }
export const phase = (at: number) => Math.floor(((moonAngle(at) + 22.5) % 360) / 45);

/** "4:07.3", "1:02:09.0" */
export function span(ms: number): string { const t = Math.floor(ms / 100), s = Math.floor(t / 10), h = Math.floor(s / 3600), two = (n: number) => String(n).padStart(2, '0'); return `${h ? `${h}:${two(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${two(s % 60)}.${t % 10}`; }
export type Said = 'start' | 'stop' | 'lap' | 'reset' | 'sunrise' | 'sunset' | 'moon' | 'full' | 'new';
const Watch = '(?:the |my )?(?:stop ?watch|স্টপ ?ওয়াচ|স্টপ ?ওয়াচ)', Rules: [Said, RegExp][] = ([
  ['start', `(?:start|begin|resume|run) ${Watch}|${Watch} (?:start|on|chalu(?: koro)?|চালু(?: করো| করুন)?)`], ['stop', `(?:stop|pause) ${Watch}|${Watch} (?:stop|off|thamao|bondho(?: koro)?|থামাও|থামান|বন্ধ(?: করো| করুন)?)`], ['reset', `(?:reset|clear) ${Watch}|${Watch} reset`], ['lap', 'lap|new lap|ল্যাপ'],
  ['sunrise', `(?:when|what time) (?:is|does) (?:the )?(?:sunrise|sun ?rise|sun come up)(?: today)?|sunrise(?: time)?|(?:shurjo|surjo|surjodoy) (?:kokhon|koytay)(?: othe| uthbe)?|(?:সূর্যোদয়|সূর্যোদয়|সূর্য) (?:কখন|কয়টায়|কয়টায়)(?: ওঠে| উঠবে)?`],
  ['sunset', `(?:when|what time) (?:is|does) (?:the )?(?:sunset|sun ?set|sun go down)(?: today)?|sunset(?: time)?|(?:shurjo|surjo) (?:kokhon|koytay) (?:dube|dubbe)|surjasto (?:kokhon|koytay)|সূর্যাস্ত (?:কখন|কয়টায়|কয়টায়)|সূর্য (?:কখন|কয়টায়|কয়টায়) (?:ডোবে|ডুবে|ডুববে)`],
  ['full', `(?:when is )?(?:the )?(?:next )?full moon|purnima (?:kobe|kokhon)|পূর্ণিমা (?:কবে|কখন)`], ['new', `(?:when is )?(?:the )?(?:next )?new moon|(?:omaboshya|amabasya) (?:kobe|kokhon)|অমাবস্যা (?:কবে|কখন)`],
  ['moon', `(?:what(?:'?s| is) )?(?:the )?(?:moon ?phase|phase of the moon|moon)(?: today| tonight| now)?|how is the moon|(?:ajker )?chad(?:er obostha| kemon)|(?:আজকের |আজ )?চাঁদ কেমন`],
] as [Said, string][]).map(([k, r]) => [k, new RegExp(`^(?:${r})$`, 'u')]);
export function heard(text: string): Said | null { const s = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:hey |ok )?(?:jarvis|cockpit|nemesis|জার্ভিস) /, ''); return Rules.find(([, r]) => r.test(s))?.[0] ?? null; }

interface Run { /** Since when it runs, 0 when it stands. */ at: number; /** What it had counted before that. */ had: number; /** The whole time at each lap. */ laps: number[] }
const Kept = 'cockpit.features.watch', midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
export class Clock {
  private run: Run = { at: 0, had: 0, laps: [] }; private tab = 'watch'; private day: { at: number; s: ReturnType<typeof sunDay> } | null = null;
  constructor(private H: HubHost, private again: (id: string) => void) { try { const r = JSON.parse(localStorage.getItem(Kept) ?? 'null'); if (r && Number.isFinite(r.at) && Number.isFinite(r.had) && Array.isArray(r.laps)) this.run = { at: r.at, had: r.had, laps: r.laps.filter(Number.isFinite) }; } catch { /* from nothing */ } }
  private get total() { return this.run.had + (this.run.at ? Math.max(0, Date.now() - this.run.at) : 0); }
  private get home(): City | null { const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replace('Calcutta', 'Kolkata'); return chosen().find(c => c.zone === zone) ?? null; }
  private sunToday() { const c = this.home, at = midnight(Date.now()); if (!c) return null; if (this.day?.at !== at) this.day = { at, s: sunDay(at, c.lat, c.lon) }; return this.day.s; }
  private turn(what: 'start' | 'stop' | 'lap' | 'reset'): boolean {
    const r = this.run, t = this.total; if (what === 'start' ? r.at : what === 'reset' ? !t : !r.at) return false;
    this.run = what === 'start' ? { ...r, at: Date.now() } : what === 'stop' ? { ...r, at: 0, had: t } : what === 'lap' ? { ...r, laps: [...r.laps, t].slice(-99) } : { at: 0, had: 0, laps: [] };
    try { localStorage.setItem(Kept, JSON.stringify(this.run)); } catch { /* only for now */ } if (this.H.isOpen('n-clock')) this.H.patch('n-clock', this.view()); return true;
  }
  /** Answers or does what one sentence asks, or gives null when it is about something else. */
  said(text: string): string | null {
    const F = NX.f, k = heard(text), now = Date.now(); if (!k) return null;
    if (k === 'start' || k === 'stop' || k === 'lap' || k === 'reset') { if (k === 'lap' && !this.run.at) return null; const did = this.turn(k); if (k === 'start') { this.tab = 'watch'; this.H.act('open.live:n-clock'); } return !did ? F.already : k === 'start' ? F.watchOn : k === 'reset' ? F.doneIt : digits(span(this.total)); }
    if (k === 'moon') return digits(`${F.moons[phase(now)]}, ${this.lit(now)}`); if (k === 'full' || k === 'new') return `${F.moons[k === 'full' ? 4 : 0]}: ${this.date(nextMoon(k === 'full' ? 180 : 0, now))}`;
    const s = this.sunToday(); return s ? digits(`${F[k]}: ${S.clock(new Date(s[k === 'sunrise' ? 'rise' : 'set']))}`) : F.noSun;
  }
  private lit(at: number) { return `${Math.round((1 - Math.cos(moonAngle(at) * rad)) * 50)} %`; }
  private date(at: number) { const n = Math.round((midnight(at) - midnight(Date.now())) / Day); return digits(`${S.day(new Date(at))}${n ? `, ${NX.f.away(n)}` : ''}`); }
  private cities() {
    const now = Date.now(), bn = getLang() === 'bn', s = sun(now), home = this.home, off = (zone: string) => Math.round((new Date(new Date(now).toLocaleString('en-US', { timeZone: zone })).getTime() - new Date(new Date(now).toLocaleString('en-US')).getTime()) / 60_000);
    return [...(home ? [home] : []), ...CITIES.filter(c => c !== home).sort((a, b) => a.lon - b.lon)].map(c => { const d = off(c.zone), t = new Date(now + d * 60_000), h = `${d < 0 ? '−' : '+'}${Math.floor(Math.abs(d) / 60)}${d % 60 ? ':' + String(Math.abs(d) % 60).padStart(2, '0') : ''}`;
      return { id: c.zone.replace('/', '.'), title: bn ? c.bn : c.en, note: [light(c.lat, c.lon, s) > Horizon ? NX.f.daylight : NX.f.dark, c === home ? NX.f.hereNow : digits(NX.f.hoursOff(h))].join('  ·  '), value: digits(S.clock(t)), tone: c === home ? 'accent' : 'normal' }; });
  }
  private view() {
    const F = NX.f, now = Date.now(), r = this.run, t = this.total, last = r.laps.at(-1) ?? 0, blocks: Record<string, unknown> = {};
    if (this.tab === 'watch') {
      const each = r.laps.map((x, i) => x - (r.laps[i - 1] ?? 0)), best = Math.min(...each), worst = Math.max(...each);
      blocks.time = { since: r.at, had: r.had, mark: last, note: last ? digits(F.sinceLap(span(last))) : r.at ? F.runs : t ? F.stands : F.atZero };
      blocks.laps = { items: each.map((x, i) => ({ id: 'l' + i, title: digits(F.lapNo(i + 1)), note: digits(span(r.laps[i])), value: digits(span(x)), share: x / worst, tone: each.length > 1 && x === best ? 'good' : 'normal' })).reverse() };
      blocks.do = { items: [r.at ? { id: 'stop', label: F.halt } : { id: 'start', label: t ? F.goOn : F.begin, on: true }, ...(r.at ? [{ id: 'lap', label: F.lap, on: true }] : t ? [{ id: 'reset', label: F.fromZero }] : [])] };
    } else if (this.tab === 'cities') blocks.cities = { items: this.cities() };
    else {
      const s = this.sunToday(), long = s ? Math.round((s.set - s.rise) / 60_000) : 0, hm = (t: number) => digits(S.clock(new Date(t)));
      blocks.sun = { rise: s?.rise ?? 0, set: s?.set ?? 0, riseText: s ? hm(s.rise) : '', setText: s ? hm(s.set) : '', label: !s ? F.noSun : now < s.rise ? F.notRisen : now > s.set ? F.isDown : F.sunUp, moon: moonAngle(now), moonText: F.moons[phase(now)], moonNote: digits(F.litNow(this.lit(now))) };
      blocks.facts = { items: [...(s ? [{ label: F.dayLong, value: digits(F.hourMin(Math.floor(long / 60), long % 60)) }] : []), { label: F.moons[4], value: this.date(nextMoon(180, now)) }, { label: F.moons[0], value: this.date(nextMoon(0, now)) }] };
    }
    return { blocks };
  }
  modules(): Record<string, Module> {
    return { 'n-clock': {
      every: 15_000,
      spec: () => { const F = NX.f, b = this.view().blocks as Record<string, object>, tab = this.tab, on = (key: string, of: string, block: object) => ({ key, tab: of, ...block, ...b[key] }); return { id: 'n-clock', title: F.clock, blocks: [{ type: 'tabs', key: 'tab', on: tab, items: [{ id: 'watch', label: F.watch }, { id: 'cities', label: F.cities }, { id: 'sky', label: F.sky }] },
        on('time', 'watch', { type: 'dial', high: 176 }), on('laps', 'watch', { type: 'list', rows: 5, empty: F.noLaps, items: [] }), on('do', 'watch', { type: 'buttons', items: [] }),
        on('cities', 'cities', { type: 'list', rows: 9, icon: 'clock', empty: '', items: [] }),
        on('sun', 'sky', { type: 'sky', high: 168 }), on('facts', 'sky', { type: 'facts', items: [] }), { type: 'text', key: 'say', tab: 'sky', tone: 'quiet', text: this.home ? F.skyHow(getLang() === 'bn' ? this.home.bn : this.home.en) : '' }] }; },
      look: async () => this.view(),
      press: (b, i) => { if (b === 'tab') { this.tab = i; this.again('n-clock'); } else if (b === 'do') { this.turn(i as 'start'); this.again('n-clock'); } },
    } };
  }
}
