import { language } from '../../i18n';
import { normaliseTime, parseLocalDateTime, type BriefPart, type Delivery, type Routine, type RoutineInput, type RunEntry, type Schedule, type ScheduleType, type SensorRule } from '../../services/routines';
import { ROUTINES_EN, rx, type RoutinesKey } from './strings';

/** What the form holds (all strings, like the inputs). */
export interface RoutineForm {
  kind: 'prompt' | 'watch';
  name: string;
  prompt: string;
  url: string;
  type: ScheduleType;
  time: string;
  at: string;
  day: string;
  every: string;
  /** daily / weekdays: after the user wakes up (learned), else at `time`. */
  afterWake: boolean;
  delivery: Delivery;
  /** Plan D1: calendar / mail / reminders read before a prompt routine runs. */
  include: BriefPart[];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DDTHH:MM" in local time (for <input type="datetime-local">). */
export function localInputValue(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function emptyForm(now = Date.now()): RoutineForm {
  return {
    kind: 'prompt',
    name: '',
    prompt: '',
    url: '',
    type: 'daily',
    time: '08:00',
    at: localInputValue(now + 60 * 60_000),
    day: '1',
    every: '6',
    afterWake: false,
    delivery: { desktop: true, chat: true, phone: false },
    include: [],
  };
}

export function formOf(r: Routine, now = Date.now()): RoutineForm {
  const s = r.schedule;
  const base = emptyForm(now);
  return {
    ...base,
    // A sensor routine (Arduino plan A4) is not edited with this form (the page hides Edit for it).
    kind: r.kind === 'watch' ? 'watch' : 'prompt',
    name: r.name,
    prompt: r.prompt ?? '',
    url: r.url ?? '',
    type: s.type === 'sensor' ? base.type : s.type,
    time: 'time' in s ? s.time : base.time,
    at: s.type === 'once' ? localInputValue(s.at) : base.at,
    day: s.type === 'weekly' ? String(s.day) : base.day,
    every: s.type === 'hours' ? String(s.every) : base.every,
    afterWake: (s.type === 'daily' || s.type === 'weekdays') && s.afterWake === true,
    delivery: { ...r.delivery },
    include: [...(r.include ?? [])],
  };
}

/** The form → what main gets, or the key of the first problem (checked again in main). */
export function inputOf(form: RoutineForm): { value: RoutineInput } | { error: RoutinesKey } {
  const name = form.name.trim();
  if (!name) return { error: 'routines.err.name' };
  let schedule: Schedule;
  if (form.type === 'once') {
    const at = parseLocalDateTime(form.at);
    if (at === null) return { error: 'routines.err.schedule_at' };
    schedule = { type: 'once', at };
  } else if (form.type === 'hours') {
    const every = Number(form.every);
    if (!Number.isInteger(every) || every < 1 || every > 24) return { error: 'routines.err.schedule_every' };
    schedule = { type: 'hours', every };
  } else {
    const time = normaliseTime(form.time);
    if (!time) return { error: 'routines.err.schedule_time' };
    if (form.type === 'weekly') {
      const day = Number(form.day);
      if (!Number.isInteger(day) || day < 0 || day > 6) return { error: 'routines.err.schedule_day' };
      schedule = { type: 'weekly', time, day };
    } else schedule = form.afterWake ? { type: form.type, time, afterWake: true } : { type: form.type, time };
  }
  if (form.kind === 'prompt') {
    const prompt = form.prompt.trim();
    if (!prompt) return { error: 'routines.err.prompt' };
    if (prompt.length > 1000) return { error: 'routines.err.prompt_long' };
    return { value: { kind: 'prompt', name, prompt, schedule, delivery: { ...form.delivery }, ...(form.include.length ? { include: [...form.include] } : {}) } };
  }
  const url = form.url.trim();
  if (!/^https?:\/\/[^\s/]+/i.test(url)) return { error: 'routines.err.url' };
  return { value: { kind: 'watch', name, url, schedule, delivery: { ...form.delivery } } };
}

const locale = () => (language() === 'bn' ? 'bn-BD' : undefined);

export function dayName(day: number): string {
  // 4 Jan 1970 was a Sunday.
  return new Intl.DateTimeFormat(locale(), { weekday: 'long' }).format(new Date(1970, 0, 4 + day));
}

/** "Every day at 08:00", "Weekdays at 18:30", "Every Friday at 09:00", "Every 3 hours", "Once, 12 Dec 14:00". */
export function scheduleLabel(s: Schedule): string {
  switch (s.type) {
    case 'once':
      return `${rx('routines.sOnce')} · ${whenText(s.at)}`;
    case 'daily':
      return `${rx('routines.sDaily')} · ${s.afterWake ? rx('routines.afterWakeShort', { time: s.time }) : s.time}`;
    case 'weekdays':
      return `${rx('routines.sWeekdays')} · ${s.afterWake ? rx('routines.afterWakeShort', { time: s.time }) : s.time}`;
    case 'weekly':
      return `${dayName(s.day)} · ${s.time}`;
    case 'hours':
      return `${rx('routines.sHours')} · ${s.every}h`;
    case 'sensor':
      return rx('routines.sSensor');
    default:
      return '';
  }
}

/** A date-time for the list: "14:00" today, else "Fri 12 Dec, 14:00". */
export function whenText(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const n = new Date(now);
  const time = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(d);
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return time;
  return new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
}

export function statusLabel(status: RunEntry['status'] | null): string {
  return status ? rx(`routines.st.${status}` as RoutinesKey) : '';
}

export function triggerLabel(trigger: RunEntry['trigger']): string {
  return rx(`routines.tr.${trigger}` as RoutinesKey);
}

export function deliveredLabel(list: readonly string[]): string {
  return list
    .map((w) => {
      const key = `routines.where.${w}` as RoutinesKey;
      return key in ROUTINES_EN ? rx(key) : w;
    })
    .join(', ');
}

/** The routine's state line in the list. */
/** Arduino plan A4: "temp above 30 for 10 min", "hum outside 40–60". */
export function sensorLabel(rule: SensorRule | undefined): string {
  if (!rule) return '';
  const vars = { sensor: rule.sensor, value: rule.value, high: rule.high ?? '' };
  const what = rule.op === 'outside' ? rx('routines.sensorOutside', vars) : rule.op === 'below' ? rx('routines.sensorBelow', vars) : rx('routines.sensorAbove', vars);
  return rule.forMinutes > 0 ? `${what} ${rx('routines.sensorFor', { minutes: rule.forMinutes })}` : what;
}

/** What a sensor routine's last check saw. */
function sensorState(r: Routine, now: number): string {
  const w = r.watching;
  if (!w) return rx('routines.sensorNoValue');
  if (w.problem) return rx('routines.sensorProblem', { code: w.problem });
  if (w.phase === 'fired') return rx('routines.sensorFired');
  if (w.phase === 'holding' && w.since) return rx('routines.sensorHolding', { when: whenText(w.since, now) });
  return w.value === null ? rx('routines.sensorNoValue') : rx('routines.sensorWatching', { value: w.value });
}

export function stateLine(r: Routine, now = Date.now()): string {
  if (r.running) return rx('routines.running');
  if (r.waiting === 'locked') return rx('routines.waitingLock');
  if (r.paused) return rx('routines.paused');
  if (r.done) return rx('routines.done');
  if (r.kind === 'sensor') return sensorState(r, now);
  const next = r.nextAt ? rx('routines.next', { when: whenText(r.nextAt, now) }) : rx('routines.noNext');
  // Plan R15: resting after failures in a row (routines.js circuit breaker): say so, not just "Next".
  if (r.backoff && r.backoff.until > now) return `${rx('routines.resting', { failures: r.backoff.failures, until: whenText(r.backoff.until, now) })} · ${next}`;
  return next;
}

/** Plan R15: "Last run 14:00 · Done · run now", or "Not run yet". */
export function lastRunLine(r: Routine, now = Date.now()): string {
  if (!r.lastRunAt) return rx('routines.never');
  const parts = [rx('routines.last', { when: whenText(r.lastRunAt, now) }), statusLabel(r.lastStatus)];
  if (r.lastTrigger) parts.push(triggerLabel(r.lastTrigger));
  return parts.filter(Boolean).join(' · ');
}
