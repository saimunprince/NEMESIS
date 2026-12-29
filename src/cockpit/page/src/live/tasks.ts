// The owner's own tasks, kept on this computer. They fill Today, ring when their time comes, and are never sent anywhere.
const Key = 'cockpit.tasks';
export interface Task { id: string; title: string; at: number | null; until: number | null; done: boolean; rang: boolean; made: number; /** Comes back: d every day, k Sunday to Thursday, w every week, m<day> on that day of the month. */ every?: string }
/** The next time after `now` that something comes back, at the same time of day. */
export function nextTime(at: number, every: string, now: number): number {
  const d = new Date(at), day = every[0] === 'm' ? Number(every.slice(1)) || d.getDate() : 0;
  do { if (day) { d.setDate(1); d.setMonth(d.getMonth() + 1); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); } else do d.setDate(d.getDate() + (every === 'w' ? 7 : 1)); while (every === 'k' && d.getDay() > 4); } while (d.getTime() <= now); return d.getTime();
}
/** Whether it also stands on a later day. */
export function comesOn(at: number, every: string | undefined, day: Date): boolean {
  if (!every || day.getTime() <= at) return false; const a = new Date(at); return every === 'd' || every === 'k' && day.getDay() < 5 || every === 'w' && day.getDay() === a.getDay() || every[0] === 'm' && day.getDate() === Math.min(Number(every.slice(1)), new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate());
}
const DAY = 86400_000;
export const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

type FarAct = (what: 'add' | 'done' | 'drop', a: { id?: string; title?: string; at?: number | null }) => void;
export class Tasks {
  /** The core keeps the to-dos: the list is its list, and every change is made there. This computer's own are kept aside meanwhile. */
  private there: FarAct | null = null; private mine: Task[] | null = null;
  get Far() { return !!this.there; }
  far(list: any[] | null, act?: FarAct) {
    if (!list || !act) { if (!this.there) return; this.there = null; this.list = this.mine ?? []; this.mine = null; this.Changed?.(); return; }
    if (!this.there) this.mine = this.list; this.there = act; const day = (t: number) => new Date(t).setHours(23, 59, 0, 0);
    const next = list.filter(t => t && typeof t.id === 'string' && typeof t.title === 'string').map((t): Task => ({ id: t.id, title: t.title.slice(0, 200), at: Number.isFinite(t.at) ? t.allDay ? day(t.at) : t.at : null, until: null, done: false, rang: true, made: 0 }));
    if (JSON.stringify(next) === JSON.stringify(this.list)) return; this.list = next; this.Changed?.();
  }
  list: Task[] = []; /** What was ticked and when, also of those that came back or were cleared. */ closed: { id: string; at: number; title: string }[] = []; Changed: (() => void) | null = null;
  constructor() { try { const l = JSON.parse(localStorage.getItem(Key) ?? '[]'); if (Array.isArray(l)) this.list = l.filter(t => t && typeof t.id === 'string' && typeof t.title === 'string'); } catch { /* none */ }
    try { const l = JSON.parse(localStorage.getItem(Key + '.closed') ?? '[]'); if (Array.isArray(l)) this.closed = l.filter(t => t && Number.isFinite(t.at) && typeof t.title === 'string'); } catch { /* none */ } }
  private save() { if (this.there) { this.Changed?.(); return; } try { localStorage.setItem(Key, JSON.stringify(this.list)); localStorage.setItem(Key + '.closed', JSON.stringify(this.closed)); } catch (e) { console.warn('tasks', e); } this.Changed?.(); }
  add(text: string, now = Date.now()): Task | null {
    const p = parseTask(text, now); if (!p.title || this.list.length >= 500) return null;
    if (this.there) { this.there('add', { title: p.title, at: p.at }); return { id: '', ...p, done: false, rang: true, made: now }; }
    const t: Task = { id: now.toString(36) + Math.random().toString(36).slice(2, 6), ...p, done: false, rang: false, made: now }; this.list.push(t); this.save(); return t;
  }
  /** One with its title and time already known (the calendar's form). */
  put(title: string, at: number, now = Date.now(), every?: string) { if (!title || this.list.length >= 500) return null; if (this.there) { this.there('add', { title: title.slice(0, 200), at }); return { id: '', title, at, until: null, done: false, rang: true, made: now } as Task; } const t: Task = { id: now.toString(36) + Math.random().toString(36).slice(2, 6), title: title.slice(0, 200), at, until: null, done: false, rang: at <= now, made: now, ...(every ? { every } : {}) }; this.list.push(t); this.save(); return t; }
  toggle(id: string) { const t = this.list.find(x => x.id === id); if (!t) return null; if (this.there) { this.there('done', { id }); t.done = true; this.Changed?.(); return t; } const now = Date.now(); if (t.done) { const i = this.closed.map(x => x.id).lastIndexOf(id); if (i >= 0) this.closed.splice(i, 1); } else this.closed = [...this.closed, { id, at: now, title: t.title }].slice(-1000);
    if (t.every && t.at != null && !t.done) { const next = nextTime(t.at, t.every, Math.max(now, t.at)), long = t.until == null ? null : t.until - t.at; t.at = next; t.until = long == null ? null : next + long; t.rang = false; } else t.done = !t.done; this.save(); return t; }
  /** Puts one back as it was before it was ticked. */
  untick(was: Task) { const i = this.list.findIndex(x => x.id === was.id); if (i < 0) return false; this.list[i] = was; const k = this.closed.map(x => x.id).lastIndexOf(was.id); if (k >= 0) this.closed.splice(k, 1); this.save(); return true; }
  drop(id: string) { if (this.there) this.there('drop', { id }); this.list = this.list.filter(t => t.id !== id); this.save(); }
  clearDone() { this.list = this.list.filter(t => !t.done); this.save(); }
  /** Not done first, by time (those without one after those with), then the done ones. */
  get sorted() { return [...this.list].sort((a, b) => Number(a.done) - Number(b.done) || (a.at ?? 9e15) - (b.at ?? 9e15) || a.made - b.made); }
  /** Not done, and for today: overdue, at a time today, or with no time. */
  today(now = Date.now()) { return this.sorted.filter(t => !t.done && (t.at == null || t.at < now || sameDay(t.at, now))); }
  /** Tasks whose time has just come, each once. */
  due(now = Date.now()) { const l = this.list.filter(t => !t.done && !t.rang && t.at != null && t.at <= now); if (l.length) { for (const t of l) t.rang = true; this.save(); } return l; }
}

/** Reads "Call the bank 3:30 pm", "Meeting 15:00-16:00", "Pay rent tomorrow", "Tea in 20 min". What isn't a time stays in the title. */
export function parseTask(text: string, now = Date.now()): { title: string; at: number | null; until: number | null; every?: string } {
  let s = ` ${text.replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/\s+/g, ' ').trim()} `; let at: number | null = null, until: number | null = null, days = 0, every: string | undefined, on = -1;
  const cut = (m: RegExpMatchArray) => { s = `${s.slice(0, m.index)} ${s.slice(m.index! + m[0].length)}`; };
  const again = s.match(/ (?:every ?day|daily|protidin|roj|প্রতিদিন|রোজ) /i), week = s.match(/ (?:every week|weekly|proti ?soptahe|প্রতি সপ্তাহে) /i), work = s.match(/ (?:every weekday|on weekdays) /i), month = s.match(/ (?:every month|monthly|proti ?mashe|প্রতি মাসে) /i), named = s.match(/ (?:every|প্রতি) (sun|mon|tues|wednes|thurs|fri|satur|রবি|সোম|মঙ্গল|বুধ|বৃহস্পতি|শুক্র|শনি)(?:day|বার)?(?:e|এ|ে)? /i);
  if (again) { every = 'd'; cut(again); } else if (work) { every = 'k'; cut(work); } else if (named) { every = 'w'; on = ['sun', 'mon', 'tues', 'wednes', 'thurs', 'fri', 'satur', 'রবি', 'সোম', 'মঙ্গল', 'বুধ', 'বৃহস্পতি', 'শুক্র', 'শনি'].indexOf(named[1].toLowerCase()) % 7; cut(named); } else if (week) { every = 'w'; cut(week); } else if (month) { every = 'm'; cut(month); }
  const soon = s.match(/ in (\d{1,3}) ?(minutes?|mins?|m|hours?|hrs?|h) /i);
  if (soon) { at = now + Number(soon[1]) * (soon[2][0].toLowerCase() === 'h' ? 3600_000 : 60_000); cut(soon); }
  else {
    const day = s.match(/ (tomorrow|agamikal|আগামীকাল|today|ajke|আজকে|আজ) /i); if (day) { if (/tomorrow|agamikal|আগামীকাল/i.test(day[1])) days = 1; cut(day); }
    const one = String.raw`(\d{1,2})(?::([0-5]\d))? ?(am|pm)?`; const m = [...s.matchAll(new RegExp(` (?:at |from )?${one}(?: ?(?:-|–|to) ?${one})?(?= )`, 'gi'))].find(x => x[2] || x[3] || x[5] || x[6]);
    if (m) {
      const clock = (h: string, mi?: string, ap?: string) => { let H = Number(h); if (ap ? H < 1 || H > 12 : H > 23) return null; if (ap) H = H % 12 + (ap.toLowerCase() === 'pm' ? 12 : 0); const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(H, Number(mi ?? 0), 0, 0); return d.getTime(); };
      const a = clock(m[1], m[2], m[3] ?? m[6]), b = m[4] ? clock(m[4], m[5], m[6]) : null;
      if (a != null && (!m[4] || b != null)) { at = a; until = b; if (until != null && until <= at) until += DAY; if (!days && !(day && at > now) && (until ?? at) <= now) { at += DAY; if (until != null) until += DAY; } cut(m); }
    }
    if (days && at == null) { const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); at = d.getTime(); }
  }
  if (every) {   // something that comes back needs a time: nine in the morning when none is given
    if (at == null) { const d = new Date(now); d.setHours(9, 0, 0, 0); if (d.getTime() <= now) d.setDate(d.getDate() + 1); at = d.getTime(); }
    const long = until == null ? null : until - at, d = new Date(at); while (on >= 0 && d.getDay() !== on || every === 'k' && d.getDay() > 4) d.setDate(d.getDate() + 1); at = d.getTime(); if (long != null) until = at + long; if (every === 'm') every += d.getDate();
  }
  return { ...(every ? { every } : {}), title: s.replace(/\s+/g, ' ').trim().slice(0, 200), at, until };
}

/** An alarm is a task with this for a name: it rings until it is stopped, in quiet hours too. */
export const isAlarm = (t: Task) => /^(?:alarm|wake up|অ্যালার্ম)$/i.test(t.title);

const Periods: [RegExp, (h: number) => boolean][] = [   // which part of the day a word means; true: after noon
  [/^(?:sokal|shokal|bhor|morning|সকাল|ভোর)/, () => false], [/^(?:dupur|noon|দুপুর)/, h => h === 12 || h < 6], [/^(?:bikal|bikel|sondha|shondha|sondhya|evening|afternoon|বিকাল|বিকেল|সন্ধ্যা|সন্ধ্যা)/, () => true], [/^(?:rat|raat|night|রাত)/, h => h > 5 && h < 12],
];
/** "5" with no more said is the next five o'clock there is. */
const oclock = (h: number, mi: string | undefined, part: string, now: number, tomorrow: boolean) => {
  if (h < 1 || h > 12) return h < 24 ? `${h}:${mi ?? '00'}` : ''; const p = Periods.find(([r]) => r.test(part)), d = new Date(now), hour = d.getHours() + d.getMinutes() / 60, am = h % 12 + Number(mi ?? 0) / 60;
  return `${h}:${mi ?? '00'} ${p ? p[1](h) ? 'pm' : 'am' : tomorrow ? h < 7 || h === 12 ? 'pm' : 'am' : am > hour || am + 12 <= hour ? 'am' : 'pm'}`;
};
/** What a sentence asks to be kept as a task, in words parseTask reads: "add milk", "remind me at 5 to call Ali", "wake me up at 7", "৫টায় মনে করিয়ে দিও বাজার". Null when it asks for none. */
export function toTask(text: string, now = Date.now()): string | null {
  const s = ` ${text.replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/\s+/g, ' ').trim().replace(/^(?:(?:hey|ok) )?(?:jarvis|cockpit|nemesis|জার্ভিস)[, ]+/i, '').replace(/^(?:please|can you|could you) /i, '').replace(/(?:[.!?।]+| please)$/i, '')} `;
  const plain = /^ (?:add|(?:task|todo)(?! (?:manager|lists?|steps?|window) $)) (.+) $/i.exec(s); if (plain) return plain[1];
  const Bn = / (?:amake |আমাকে )?(?:(?:ektu )?mon[ei] kor(?:iye|ie|aiya|ay|a)? ?(?:dio|diyo|dao|den|deben|diben|diyen|is|o)|মনে করিয়ে (?:দিও|দিয়ো|দাও|দিন|দেবেন|দিবেন)|মনে করিয়ে (?:দিও|দিয়ো|দাও|দিন|দেবেন|দিবেন)) /iu, BnAlarm = / (?:(?:ekta |একটা )?(?:alarm|অ্যালার্ম|এলার্ম) (?:dao|den|dio|set koro|দাও|দিন|দিও|সেট করো)|(?:amake |আমাকে )?(?:jagiye|deke|জাগিয়ে|জাগিয়ে|ডেকে) (?:dio|dao|den|দিও|দাও|দিন)) /iu;
  const en = /^ remind me (.+) $/i.exec(s), wake = /^ (?:wake me(?: up)?|(?:set |put )?(?:an? |the )?alarm)(?: for)? (.+) $/i.exec(s), bn = en || wake ? null : Bn.exec(s), ring = en || wake || bn ? null : BnAlarm.exec(s); if (!en && !wake && !bn && !ring) return null;
  let r = ` ${(en ?? wake)?.[1] ?? s.replace(bn ? Bn : BnAlarm, ' ').replace(/ (?:amake|আমাকে) /iu, ' ')} `, when = ''; const take = (re: RegExp, to: (m: RegExpExecArray) => string) => { const m = re.exec(r); if (!m) return false; const t = to(m); if (!t) return false; when += ' ' + t; r = r.slice(0, m.index) + ' ' + r.slice(m.index + m[0].length); return true; };
  const next = take(/ (?:tomorrow|agami ?kal|kal(?:ke)?|আগামীকাল|আগামিকাল|কালকে|কাল) /iu, () => 'tomorrow'); take(/ (?:every ?day|daily|protidin|roj|প্রতিদিন|রোজ) /iu, () => 'every day'); take(/ (?:tonight|aj rate|আজ রাতে) (?!\d)/iu, () => 'today 9:00 pm');
  const part = '(sokal|shokal|bhor|dupur|bikal|bikel|sondha|shondha|sondhya|raat|rat|সকাল|ভোর|দুপুর|বিকাল|বিকেল|সন্ধ্যা|সন্ধ্যা|রাত)?(?:er|e|এ|ে|য়|য়)?';
  take(/ in (?:an|one|1) hour /i, () => 'in 1 hour') || take(/ in half an hour /i, () => 'in 30 minutes') || take(/ (?:in )?(\d{1,3}) ?(min(?:ute)?s?|m|hours?|hrs?|h|ghonta|মিনিট|ঘণ্টা|ঘন্টা)(?: (?:por|pore|পর|পরে|from now))? /iu, m => `in ${m[1]} ${/^(?:h|g|ঘ)/i.test(m[2]) ? 'hours' : 'minutes'}`)
    || take(/ (?:at )?(\d{1,2})(?::([0-5]\d))? ?(am|pm)(?: |$)/i, m => `${m[1]}:${m[2] ?? '00'} ${m[3]}`) || take(new RegExp(` (?:aj |আজ )?${part} ?(\\d{1,2})(?::([0-5]\\d))? ?(?:tar?|tay|te|টায়|টায়|টার?)(?: (?:somoy|সময়|সময়))? `, 'iu'), m => oclock(Number(m[2]), m[3], (m[1] ?? '').toLowerCase(), now, next))
    || take(/ at (\d{1,2})(?::([0-5]\d))?(?: (?:o'?clock))?(?: in the (morning|afternoon|evening)| at (night))? /i, m => oclock(Number(m[1]), m[2], m[3] ?? m[4] ?? (wake ? 'morning' : ''), now, next)) || wake && take(/ (\d{1,2})(?::([0-5]\d))? /, m => oclock(Number(m[1]), m[2], 'morning', now, next)) || take(/ (?:at )?noon /i, () => '12:00 pm');
  let what = r.replace(/\s+/g, ' ').trim().replace(/^(?:(?:to|that|about|for|je|যে)(?: |$))+/iu, '').replace(/(?:(?:^| )(?:to|for)| er kotha| kotha|(?:এর|ের|র) কথা| কথা| er jonno| jonno|(?:এর|ের|র)? জন্য)$/iu, '').trim();
  if (wake || ring) { if (!when || what) return null; what = /[ঀ-৿]/.test(text) ? 'অ্যালার্ম' : /^ wake/i.test(s) ? 'Wake up' : 'Alarm'; } return what ? what + when : null;
}
