/**
 * A due day and time typed inside a to-do ("Call mom tomorrow 6pm"). Pure: text + now in, the cleaned title and the date / time fields out.
 *
 * Understood: today, tonight, tomorrow, day after tomorrow (also aaj, kal, porshu and the Bangla
 * words); a weekday name (the next one); "in 3 days", "in 2 weeks"; "15 Dec", "Dec 15", "on 15th";
 * a time with a marker: "6pm", "6:30 pm", "at 6", "18:00", noon, midnight.
 * Not understood (left in the title): repeats ("every monday") and vague words ("evening").
 */

export interface QuickDue {
  /** The to-do without the date words. */
  title: string;
  /** YYYY-MM-DD in local time. */
  date: string;
  /** HH:MM (24 h), or '' for an all-day to-do. */
  time: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayText = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/**
 * Name -> index tables. Every full name also answers to its first three letters; a few extra
 * spellings people type ("tues", "thurs", "sept") are added by hand.
 */
function nameTable(full: readonly string[], extra: Record<string, number>): Record<string, number> {
  const table: Record<string, number> = {};
  full.forEach((name, index) => {
    table[name] = index;
    table[name.slice(0, 3)] = index;
  });
  return Object.assign(table, extra);
}
const WEEKDAYS = nameTable(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'], { tues: 2, thur: 4, thurs: 4 });
const MONTHS = nameTable(
  ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'],
  { sept: 8 },
);
/** Alternation of a table's names, longest first so "sept" is tried before "sep". */
const alternation = (table: Record<string, number>) => Object.keys(table).sort((a, b) => b.length - a.length).join('|');
const MONTH_RE = alternation(MONTHS);
const WEEKDAY_RE = alternation(WEEKDAYS);

// A word edge that also works for Bangla letters (\b does not).
const L = '(^|\\s)';
const R = '(?=\\s|[,.!?]|$)';
// Building blocks of the date and time patterns below.
const DAY_NUM = '(\\d{1,2})';
const SUFFIX = '(?:st|nd|rd|th)';
const OPT_ON = '(?:on\\s+)?';
const OPT_YEAR = '(?:\\s+(\\d{4}))?';
const OPT_AT = '(at\\s+|@\\s*)?';
const OPT_MINUTES = '(?:[:.](\\d{2}))?';
const OPT_HALF = '(am|pm|a\\.m\\.|p\\.m\\.)?';

/** Take the first match out of the text; `use` may refuse it (returns false) and it stays. */
function take(state: { text: string }, re: RegExp, use: (m: RegExpExecArray) => boolean): boolean {
  const all = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (let m = all.exec(state.text); m; m = all.exec(state.text)) {
    if (use(m)) {
      state.text = `${state.text.slice(0, m.index)} ${state.text.slice(m.index + m[0].length)}`;
      return true;
    }
    // Look again from just after this match's first character.
    all.lastIndex = m.index + 1;
  }
  return false;
}

/** A day of this month and year that really exists, else null. */
function realDay(year: number, month: number, day: number): Date | null {
  const d = new Date(year, month, day);
  return d.getMonth() === month && d.getDate() === day ? d : null;
}

export function parseQuickDue(input: string, now = new Date()): QuickDue | null {
  const state = { text: input.replace(/\s+/g, ' ').trim() };
  const today = startOfDay(now);
  let day: Date | null = null;
  let time: { h: number; m: number } | null = null;

  take(state, new RegExp(`${L}(day after tomorrow|porshu|parshu|পরশু)${R}`, 'i'), () => {
    day = addDays(today, 2);
    return true;
  });
  if (!day)
    take(state, new RegExp(`${L}(tonight|aaj raat|আজ রাতে)${R}`, 'i'), () => {
      day = today;
      time = { h: 20, m: 0 };
      return true;
    });
  if (!day)
    take(state, new RegExp(`${L}(today|aaj|আজকে|আজ)${R}`, 'i'), () => {
      day = today;
      return true;
    });
  if (!day)
    take(state, new RegExp(`${L}(tomorrow|tmrw|tmr|agamikal|kal|আগামীকাল|কালকে|কাল)${R}`, 'i'), () => {
      day = addDays(today, 1);
      return true;
    });
  if (!day)
    take(state, new RegExp(`${L}in\\s+(\\d{1,3})\\s*(days?|weeks?)${R}`, 'i'), (m) => {
      const n = Number(m[2]);
      if (!n) return false;
      day = addDays(today, /^w/i.test(m[3]) ? n * 7 : n);
      return true;
    });
  if (!day)
    take(state, new RegExp(`${L}${OPT_ON}${DAY_NUM}${SUFFIX}?\\s+(${MONTH_RE})${OPT_YEAR}${R}`, 'i'), (m) => {
      day = monthDay(Number(m[2]), MONTHS[m[3].toLowerCase()], m[4] ? Number(m[4]) : null, today);
      return day !== null;
    });
  if (!day)
    take(state, new RegExp(`${L}${OPT_ON}(${MONTH_RE})\\s+${DAY_NUM}${SUFFIX}?${OPT_YEAR}${R}`, 'i'), (m) => {
      day = monthDay(Number(m[3]), MONTHS[m[2].toLowerCase()], m[4] ? Number(m[4]) : null, today);
      return day !== null;
    });
  if (!day)
    take(state, new RegExp(`${L}on\\s+(?:the\\s+)?${DAY_NUM}${SUFFIX}${R}`, 'i'), (m) => {
      const n = Number(m[2]);
      // The next month that has this day, starting with the current one if it is still ahead.
      let found: Date | null = null;
      for (let i = 0; i < 3 && !found; i += 1) {
        const first = new Date(today.getFullYear(), today.getMonth() + i, 1);
        const d = realDay(first.getFullYear(), first.getMonth(), n);
        if (d && d >= today) found = d;
      }
      day = found;
      return found !== null;
    });
  if (!day)
    take(state, new RegExp(`${L}(?:(on next|on|next)\\s+)?(${WEEKDAY_RE})${R}`, 'i'), (m) => {
      const word = m[3].toLowerCase();
      // Short forms ("sat", "sun", "wed") are also plain words: they count only after "on" or "next".
      if (!/day$/.test(word) && !m[2]) return false;
      const want = WEEKDAYS[word];
      let ahead = (want - today.getDay() + 7) % 7;
      if (ahead === 0) ahead = 7;
      day = addDays(today, ahead);
      return true;
    });

  if (!time)
    take(state, new RegExp(`${L}(?:at\\s+|@\\s*)?(noon|midnight)${R}`, 'i'), (m) => {
      time = { h: m[2].toLowerCase() === 'noon' ? 12 : 0, m: 0 };
      return true;
    });
  if (!time)
    take(state, new RegExp(`${L}${OPT_AT}${DAY_NUM}${OPT_MINUTES}\\s*${OPT_HALF}${R}`, 'i'), (m) => {
      const marked = Boolean(m[2]);
      const minutes = m[4] !== undefined;
      const half = (m[5] ?? '').toLowerCase().replace(/\./g, '');
      // A bare number ("buy 6 eggs") is not a time.
      if (!marked && !half && !(minutes && m[0].includes(':'))) return false;
      let h = Number(m[3]);
      const min = minutes ? Number(m[4]) : 0;
      if (min > 59) return false;
      if (half) {
        if (h < 1 || h > 12) return false;
        if (half === 'am') h = h === 12 ? 0 : h;
        else h = h === 12 ? 12 : h + 12;
      } else if (minutes) {
        if (h > 23) return false;
      } else {
        // "at 6" with nothing else: 1–6 is the afternoon.
        if (h < 1 || h > 23) return false;
        if (h <= 6) h += 12;
      }
      time = { h, m: min };
      return true;
    });

  if (!day && !time) return null;
  let due: Date = day ?? today;
  const clock = time as { h: number; m: number } | null;
  if (!day && clock) {
    // Only a time: today if it is still ahead, else tomorrow.
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), clock.h, clock.m);
    if (at.getTime() <= now.getTime()) due = addDays(today, 1);
  }
  const title = state.text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+(on|at|by)$/i, '')
    .replace(/^[,;:–—-]\s*/, '')
    .replace(/\s*[,;:–—-]$/, '')
    .trim();
  // Nothing but a date ("tomorrow"): keep the words as the title.
  if (!title) return null;
  return { title, date: dayText(due), time: clock ? `${pad(clock.h)}:${pad(clock.m)}` : '' };
}

/** "15 Dec" → this year's, or next year's when it has already passed (unless a year was given). */
function monthDay(day: number, month: number, year: number | null, today: Date): Date | null {
  if (month === undefined || day < 1 || day > 31) return null;
  if (year !== null) return realDay(year, month, day);
  const d = realDay(today.getFullYear(), month, day);
  if (d && d >= today) return d;
  return realDay(today.getFullYear() + 1, month, day);
}
