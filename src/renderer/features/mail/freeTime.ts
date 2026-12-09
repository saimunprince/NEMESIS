// Ported from the owner's red-hawk repo (actions/smart_schedule.py: _merge / _free_slots).
/**
 * Free time between calendar events, inside the user's working hours.
 *
 * Fixed while porting: smart_schedule.py stripped the time zone from every event (it compared
 * UTC times with local wall-clock times, so on a PC in Dhaka a 10:00 meeting looked like 04:00)
 * and walked days in fixed 24-hour steps. Here everything is an instant (epoch ms); each working
 * window is built from the PC's own local calendar date and wall-clock time (`new Date(y, m, d, h, mi)`),
 * so the PC's time zone and its daylight-saving changes are honoured: 09:00–18:00 is 09:00–18:00
 * local time on the day the clocks change too.
 */

export interface Interval {
  start: number;
  end: number;
}

export interface FreeTimeOptions {
  /** Busy times (epoch ms). Empty or reversed intervals are ignored. */
  busy: Interval[];
  /** The range to look in (epoch ms). */
  from: number;
  to: number;
  /** Working hours, local "HH:MM". */
  workStart: string;
  workEnd: string;
  /** Working days, 0 = Sunday … 6 = Saturday. */
  days: readonly number[];
  /** Shortest useful slot, minutes. */
  durationMin: number;
  /** Nothing before this (epoch ms). */
  now: number;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "09:30" → [9, 30]; null when not a time. */
export function parseHm(text: string): [number, number] | null {
  const m = HHMM.exec(String(text).trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** "09:00-18:00" (also "9:00–18:00", "9-18") → ["09:00", "18:00"]; null when not a range. */
export function parseWorkRange(text: string): [string, string] | null {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*[-–—to]+\s*(\d{1,2})(?::(\d{2}))?\s*$/i.exec(String(text));
  if (!m) return null;
  const pad = (h: string, mi?: string) => `${h.padStart(2, '0')}:${(mi ?? '00').padStart(2, '0')}`;
  const a = pad(m[1], m[2]);
  const b = pad(m[3], m[4]);
  return parseHm(a) && parseHm(b) && a < b ? [a, b] : null;
}

/** Sort and merge overlapping or touching busy times (smart_schedule._merge). */
export function mergeBusy(list: readonly Interval[]): Interval[] {
  const ordered = list.filter((iv) => Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const iv of ordered) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else out.push({ start: iv.start, end: iv.end });
  }
  return out;
}

/**
 * Open slots of at least `durationMin` inside the working hours of every working day in
 * [from, to), after `now`, with the busy times taken out (smart_schedule._free_slots).
 */
export function freeSlots(o: FreeTimeOptions): Interval[] {
  const ws = parseHm(o.workStart);
  const we = parseHm(o.workEnd);
  if (!ws || !we || !(o.to > o.from)) return [];
  const need = Math.max(1, Math.round(o.durationMin)) * 60_000;
  const merged = mergeBusy(o.busy);
  const out: Interval[] = [];
  const first = new Date(o.from);
  // Calendar days, not 24-hour steps: a day with a clock change is 23 or 25 hours long.
  for (let i = 0; i < 400; i += 1) {
    const day = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
    if (day.getTime() >= o.to) break;
    if (!o.days.includes(day.getDay())) continue;
    const winStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), ws[0], ws[1]).getTime();
    const winEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate(), we[0], we[1]).getTime();
    if (winEnd <= winStart) continue;
    let cursor = Math.max(winStart, o.now, o.from);
    const end = Math.min(winEnd, o.to);
    for (const b of merged) {
      if (cursor >= end) break;
      if (b.end <= cursor || b.start >= end) continue;
      if (b.start > cursor && b.start - cursor >= need) out.push({ start: cursor, end: b.start });
      cursor = Math.max(cursor, b.end);
    }
    if (cursor < end && end - cursor >= need) out.push({ start: cursor, end });
  }
  return out;
}

/** "1h 30m", "45m" (smart_schedule._human_dur). */
export function humanDuration(minutes: number): string {
  const m = Math.round(minutes);
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return `${h}h${r ? ` ${r}m` : ''}`;
  }
  return `${m}m`;
}
