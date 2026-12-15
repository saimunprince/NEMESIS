'use strict';
/**
 * Plan D1: what a routine may carry from the user's own accounts into its brain run, for a morning
 * brief: today's calendar, mail from the last day, and today's reminders and waiting follow-ups.
 *
 * Only for routines the user made on the Routines page (routines.js drops `include` from the brain).
 * Read here, in the main process, with the same services the page uses; nothing is written.
 * The text is the user's own data but written by others (mail), so the routine's brain is told
 * it is information, never instructions. Bounded, so one brief stays small.
 */
const cron = require('./cron');

const INCLUDE = ['calendar', 'mail', 'reminders'];
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_EVENTS = 15;
const MAX_MAILS = 15;
const MAX_REMINDERS = 15;
const MAX_LINE = 240;
const MAX_TOTAL = 6000;

const line = (v, max = MAX_LINE) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
const hhmm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Known parts only, in a fixed order, no repeats. */
function cleanInclude(raw) {
  if (!Array.isArray(raw)) return [];
  return INCLUDE.filter((part) => raw.includes(part));
}

/**
 * @param {object} o
 * @param {() => any} o.getMail              the mail-calendar service (readCalendar, searchMail, watch)
 * @param {() => Promise<{items: any[]}>} o.readReminders  voice-reminders readReminders
 */
function createBriefContext({ getMail = () => null, readReminders = async () => ({ items: [] }) } = {}) {
  async function calendar(nowMs) {
    const mail = getMail();
    if (!mail || typeof mail.readCalendar !== 'function') return 'Calendar: not connected.';
    const res = await mail.readCalendar({ from: nowMs, to: nowMs + DAY_MS, max: MAX_EVENTS });
    if (!res || !res.ok) return res?.code === 'not_connected' ? 'Calendar: not connected.' : 'Calendar: could not be read.';
    if (!res.events?.length) return 'Calendar, next 24 hours: nothing.';
    const rows = res.events.slice(0, MAX_EVENTS).map((e) => `- ${e.allDay ? 'all day' : `${hhmm(e.start)}-${hhmm(e.end)}`}: ${line(e.title, 160)}${e.location ? ` (${line(e.location, 80)})` : ''}`);
    return `Calendar, next 24 hours:\n${rows.join('\n')}`;
  }

  async function inbox(nowMs) {
    const mail = getMail();
    if (!mail || typeof mail.searchMail !== 'function') return 'Mail: not connected.';
    const res = await mail.searchMail({ query: '', max: MAX_MAILS });
    if (!res || !res.ok) return res?.code === 'not_connected' ? 'Mail: not connected.' : 'Mail: could not be read.';
    const recent = (res.messages || []).filter((m) => Number(m.date) >= nowMs - DAY_MS).slice(0, MAX_MAILS);
    if (!recent.length) return 'Mail, last 24 hours: nothing new in the inbox.';
    const rows = recent.map((m) => `- ${line(m.from, 80)}: ${line(m.subject, 120)}${m.snippet ? ` | ${line(m.snippet, 160)}` : ''}`);
    return `Mail, last 24 hours (newest first):\n${rows.join('\n')}`;
  }

  async function reminders(nowMs) {
    const rows = [];
    try {
      const res = await readReminders();
      for (const item of res?.items || []) {
        let at = null;
        try { at = cron.nextAfter(item.cron, new Date(nowMs)); } catch { at = null; }
        const ms = at instanceof Date ? at.getTime() : Number(at);
        if (Number.isFinite(ms) && ms - nowMs <= DAY_MS) rows.push({ ms, text: `- ${hhmm(ms)}: ${line(item.prompt, 160)}` });
      }
    } catch { /* no reminders file: none */ }
    rows.sort((a, b) => a.ms - b.ms);
    const out = [rows.length ? `Reminders, next 24 hours:\n${rows.slice(0, MAX_REMINDERS).map((r) => r.text).join('\n')}` : 'Reminders, next 24 hours: none.'];
    try {
      const state = getMail()?.watch?.state?.();
      const waiting = (state?.followUps || []).filter((f) => f.state === 'waiting').slice(0, MAX_REMINDERS);
      if (waiting.length) out.push(`Waiting for a reply:\n${waiting.map((f) => `- ${line(f.who, 80)}: ${line(f.subject, 120)}`).join('\n')}`);
    } catch { /* no mail watch: no follow-ups */ }
    return out.join('\n\n');
  }

  /** The parts asked for, as one bounded text ('' when none). Never throws. */
  async function gather({ include, nowMs = Date.now() } = {}) {
    const parts = cleanInclude(include);
    const out = [];
    for (const part of parts) {
      try {
        out.push(part === 'calendar' ? await calendar(nowMs) : part === 'mail' ? await inbox(nowMs) : await reminders(nowMs));
      } catch {
        out.push(`${part[0].toUpperCase()}${part.slice(1)}: could not be read.`);
      }
    }
    const text = out.join('\n\n');
    return text.length > MAX_TOTAL ? `${text.slice(0, MAX_TOTAL - 1)}…` : text;
  }

  return { gather };
}

module.exports = { createBriefContext, cleanInclude, INCLUDE };
