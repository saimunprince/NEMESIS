/**
 * Automatic daily brief (A4): once a day, at the first open or unlock after the chosen time, the
 * chat shows today's weather, headlines, to-dos, reminders, what routines found since yesterday and
 * today's personal brief if one was written. Everything comes from what the app already has
 * (weather:get, world-feed:get, the to-do store, voice-beta:reminders, routines:list, the World
 * page's kept brief) and, only when the user connected a calendar (Settings → Mail & calendar), today's
 * events from it (mail-calendar:calendar; no calendar connected = no calendar part at all). Nothing is invented and nothing is asked of the AI brain, so it never counts
 * against "Write my brief"; a part that cannot be read says "Unavailable".
 *
 * Off by default. Settings live in this window's localStorage, like the World page's daily picks.
 */
import { useEffect, useRef } from 'react';
import { language, t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { FetchLike } from '../../services/engine';
import { dueKind, loadOpenTodos } from '../../services/todos';
import { loadBrief, dayKey } from '../../services/world/brief';
import { pickPoints, savedPlace, skyOf, thisZone, zonePlace, type Place } from '../../services/weather/place';
import { listRoutines, TIME_RE } from '../../services/routines';
import type { ChatAction } from '../../state/chatMachine';
import type { Reminder } from '../../types/ipc';
import { rx } from './strings';
import { readCalendar, todayRange } from '../../services/mailCalendar';
import { mx } from '../mail/strings';

const SETTINGS_KEY = 'jarvis-next:daily-brief';
const SHOWN_KEY = 'jarvis-next:daily-brief-shown';
const CHECK_EVERY_MS = 60_000;
const MAX_HEADLINES = 3;
const MAX_TODOS = 6;

export interface DailyBriefSettings {
  on: boolean;
  after: string;
}

function safeLocal(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadDailyBrief(storage: Pick<Storage, 'getItem'> | null = safeLocal()): DailyBriefSettings {
  try {
    const raw = JSON.parse(storage?.getItem(SETTINGS_KEY) || 'null') as Partial<DailyBriefSettings> | null;
    return { on: raw?.on === true, after: typeof raw?.after === 'string' && TIME_RE.test(raw.after) ? raw.after : '07:00' };
  } catch {
    return { on: false, after: '07:00' };
  }
}

export function saveDailyBrief(s: DailyBriefSettings, storage: Pick<Storage, 'setItem'> | null = safeLocal()): boolean {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify({ on: s.on === true, after: TIME_RE.test(s.after) ? s.after : '07:00' }));
    return Boolean(storage);
  } catch {
    return false;
  }
}

/** Is the brief due now: on, past today's chosen time, and not shown yet today. */
export function briefDue(s: DailyBriefSettings, now: Date, shownDay: string | null): boolean {
  if (!s.on) return false;
  const m = TIME_RE.exec(s.after);
  if (!m) return false;
  const after = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(m[1]), Number(m[2])).getTime();
  return now.getTime() >= after && shownDay !== dayKey(now);
}

// ── which reminders fire today (a small reading of the harness's 5-field cron) ──

function fieldHas(field: string, value: number, min: number, max: number, names?: string[]): boolean {
  for (const part of field.split(',')) {
    const m = /^(\*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return false;
    const step = m[2] ? Number(m[2]) : 1;
    const num = (tok: string) => {
      if (/^\d+$/.test(tok)) return Number(tok);
      const i = names ? names.indexOf(tok.toUpperCase()) : -1;
      return i >= 0 ? i : NaN;
    };
    let from = min;
    let to = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-');
      from = num(a);
      to = b !== undefined ? num(b) : m[2] ? max : from;
    }
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    for (let v = from; v <= to; v += step) if (v === value || (max === 7 && v === 7 && value === 0)) return true;
  }
  return false;
}

/** "HH:MM" times today at which this reminder fires (empty: not today, or too complex to tell). */
export function reminderTimesToday(r: Reminder, now: Date): string[] {
  const parts = String(r.cron || '').trim().split(/\s+/);
  if (parts.length !== 5) return [];
  const [mi, h, dom, mon, dow] = parts;
  if (!r.recurring && /^\d+$/.test(dom) && /^\d+$/.test(mon)) {
    if (Number(dom) !== now.getDate() || Number(mon) !== now.getMonth() + 1) return [];
    // A one-shot made in an earlier year is not today's.
    if (r.createdAt && now.getTime() - r.createdAt > 366 * 86_400_000) return [];
  } else {
    if (!fieldHas(mon, now.getMonth() + 1, 1, 12, ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'])) return [];
    const domHit = fieldHas(dom, now.getDate(), 1, 31);
    const dowHit = fieldHas(dow, now.getDay(), 0, 7, ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
    const day = dom === '*' && dow === '*' ? true : dom === '*' ? dowHit : dow === '*' ? domHit : domHit || dowHit;
    if (!day) return [];
    // The harness ends recurring reminders 7 days after they were made.
    if (r.createdAt && now.getTime() - r.createdAt > 7 * 86_400_000) return [];
  }
  if (!/^\d+$/.test(mi) || !/^[\d,]+$/.test(h)) return [];
  return h
    .split(',')
    .map(Number)
    .filter((x) => x >= 0 && x <= 23)
    .map((x) => `${String(x).padStart(2, '0')}:${String(Number(mi)).padStart(2, '0')}`);
}

// ── the text ───────────────────────────────────────────────────────────────

export interface BriefDeps {
  ipc: IpcClient;
  fetchImpl?: FetchLike;
  now?: Date;
  place?: Place | null;
}

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;

const bullet = (s: string) => `- ${s.replace(/\s+/g, ' ').trim()}`;

async function weatherPart(ipc: IpcClient, place: Place | null, now: Date): Promise<string> {
  if (!place) return rx('dbrief.unavailable');
  try {
    const res = (await (ipc.invoke as unknown as Invoke)('weather:get', { lat: place.lat, lon: place.lon })) as { ok?: boolean; series?: unknown };
    if (!res || res.ok !== true || !Array.isArray(res.series) || !res.series.length) return rx('dbrief.unavailable');
    const { current } = pickPoints(res.series as never, now.getTime());
    if (!current || typeof current.temp !== 'number') return rx('dbrief.unavailable');
    const sky = skyOf(current.sym);
    return rx('dbrief.weatherLine', { place: place.name, temp: `${Math.round(current.temp)}°C`, sky: sky ? t(`weather.sky.${sky}` as MessageKey) : '—' });
  } catch {
    return rx('dbrief.unavailable');
  }
}

async function headlinesPart(ipc: IpcClient): Promise<string> {
  try {
    const res = (await (ipc.invoke as unknown as Invoke)('world-feed:get', { force: false })) as { ok?: boolean; items?: Array<{ title?: unknown; source?: unknown; url?: unknown }> };
    const items = res && res.ok === true && Array.isArray(res.items) ? res.items.filter((i) => typeof i.title === 'string' && typeof i.url === 'string' && /^https:\/\//i.test(i.url)) : [];
    if (!items.length) return rx('dbrief.unavailable');
    return items
      .slice(0, MAX_HEADLINES)
      .map((i) => bullet(`[${String(i.title)}](${String(i.url)})${i.source ? ` — ${String(i.source)}` : ''}`))
      .join('\n');
  } catch {
    return rx('dbrief.unavailable');
  }
}

async function todosPart(ipc: IpcClient, fetchImpl: FetchLike | undefined, now: Date): Promise<string> {
  try {
    const res = await loadOpenTodos(ipc, fetchImpl);
    if (!res.ok) return rx('dbrief.unavailable');
    const today = res.todos.filter((td) => {
      const k = dueKind(td, now);
      return k === 'today' || k === 'overdue' || td.focus;
    });
    if (!today.length) return rx('dbrief.noTodos');
    const lines = today.slice(0, MAX_TODOS).map((td) => bullet(`${td.title}${dueKind(td, now) === 'overdue' ? ` (${rx('dbrief.overdue')})` : ''}`));
    if (today.length > MAX_TODOS) lines.push(rx('dbrief.more', { count: today.length - MAX_TODOS }));
    return lines.join('\n');
  } catch {
    return rx('dbrief.unavailable');
  }
}

async function remindersPart(ipc: IpcClient, now: Date): Promise<string> {
  try {
    const res = (await (ipc.invoke as unknown as Invoke)('voice-beta:reminders')) as { ok?: boolean; items?: Reminder[] };
    if (!res || res.ok !== true || !Array.isArray(res.items)) return rx('dbrief.unavailable');
    const lines: { time: string; text: string }[] = [];
    for (const r of res.items) for (const time of reminderTimesToday(r, now)) lines.push({ time, text: String(r.prompt || '').slice(0, 160) });
    if (!lines.length) return rx('dbrief.noReminders');
    return lines
      .sort((a, b) => a.time.localeCompare(b.time))
      .slice(0, 8)
      .map((l) => bullet(`${l.time} — ${l.text}`))
      .join('\n');
  } catch {
    return rx('dbrief.unavailable');
  }
}

async function routinesPart(ipc: IpcClient, now: Date): Promise<string> {
  const res = await listRoutines(ipc);
  if (!res.ok) return rx('dbrief.unavailable');
  const since = now.getTime() - 24 * 3_600_000;
  const lines: string[] = [];
  for (const r of res.routines) {
    const last = r.history.find((h) => h.at >= since && (h.status === 'ok' || h.status === 'changed'));
    if (last) lines.push(bullet(`**${r.name}**: ${last.text.split('\n').slice(0, 2).join(' ').slice(0, 240)}`));
  }
  return lines.length ? lines.join('\n') : rx('dbrief.noRoutines');
}

const MAX_EVENTS = 8;
/** Event text is someone else's: shown as plain text in the Markdown message (no links, images or emphasis). */
const plain = (s: string) => s.replace(/[\\`*_[\]()<>!#|~]/g, (c) => `\\${c}`);
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(language() === 'bn' ? 'bn-BD' : 'en-GB', { hour: '2-digit', minute: '2-digit' });

/** Today's events, or null when no calendar is connected (then the brief has no calendar part). */
async function calendarPart(ipc: IpcClient, now: Date): Promise<string | null> {
  try {
    const res = await readCalendar(ipc, { ...todayRange(now), max: MAX_EVENTS + 1 });
    if (!res.ok) return ['not_connected', 'not_allowed', 'no_bridge', 'empty'].includes(res.code) ? null : rx('dbrief.unavailable');
    if (!res.events.length) return mx('dbrief.noEvents');
    const lines = res.events
      .slice(0, MAX_EVENTS)
      .map((e) => bullet(`${e.allDay ? mx('dbrief.allDay') : `${hhmm(e.start)}–${hhmm(e.end)}`} — ${plain(e.title)}${e.location ? ` (${plain(e.location)})` : ''}`));
    if (res.events.length > MAX_EVENTS) lines.push(rx('dbrief.more', { count: res.events.length - MAX_EVENTS }));
    return lines.join('\n');
  } catch {
    return rx('dbrief.unavailable');
  }
}

function personalPart(now: Date): string {
  const kept = loadBrief(now);
  if (!kept) return rx('dbrief.personalNone');
  const b = kept.brief;
  if (b.items.length) return [b.greeting ? b.greeting : '', ...b.items.slice(0, 4).map((i) => bullet(i.title))].filter(Boolean).join('\n');
  return b.plain ? b.plain.slice(0, 400) : rx('dbrief.personalNone');
}

/** Today's daily brief as one chat message (Markdown). */
export async function buildDailyBrief({ ipc, fetchImpl, now = new Date(), place }: BriefDeps): Promise<string> {
  const where = place === undefined ? savedPlace() ?? zonePlace(thisZone()) : place;
  const [weather, headlines, todos, reminders, routines, calendar] = await Promise.all([
    weatherPart(ipc, where, now),
    headlinesPart(ipc),
    todosPart(ipc, fetchImpl, now),
    remindersPart(ipc, now),
    routinesPart(ipc, now),
    calendarPart(ipc, now),
  ]);
  const date = new Intl.DateTimeFormat(language() === 'bn' ? 'bn-BD' : undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  return [
    `**${rx('dbrief.heading', { date })}**`,
    `**${rx('dbrief.weather')}**\n${weather}`,
    ...(calendar === null ? [] : [`**${mx('dbrief.calendar')}**\n${calendar}`]),
    `**${rx('dbrief.headlines')}**\n${headlines}`,
    `**${rx('dbrief.todos')}**\n${todos}`,
    `**${rx('dbrief.reminders')}**\n${reminders}`,
    `**${rx('dbrief.routines')}**\n${routines}`,
    `**${rx('dbrief.personal')}**\n${personalPart(now)}`,
  ].join('\n\n');
}

// ── when to show it ────────────────────────────────────────────────────────

interface HookOptions {
  ipc: IpcClient;
  fetchImpl?: FetchLike;
  dispatch: (action: ChatAction) => void;
  newId: () => string;
}

/**
 * Show the brief in the chat at the first open or unlock after the chosen time. Checked on mount,
 * when the window comes into view, on unlock, and once a minute while the window is in view.
 * Never while Face Lock is on.
 */
export function useDailyBrief({ ipc, fetchImpl, dispatch, newId }: HookOptions): void {
  const busy = useRef(false);
  const deps = useRef({ ipc, fetchImpl, dispatch, newId });
  deps.current = { ipc, fetchImpl, dispatch, newId };

  useEffect(() => {
    let live = true;
    const check = async () => {
      if (busy.current || !live) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = new Date();
      const storage = safeLocal();
      if (!briefDue(loadDailyBrief(), now, storage?.getItem(SHOWN_KEY) ?? null)) return;
      busy.current = true;
      try {
        const { ipc: client, fetchImpl: f, dispatch: d, newId: id } = deps.current;
        const lock = (await client.invoke('facelock:status')) as { locked?: boolean } | null;
        if (!live || (lock && lock.locked === true)) return;
        // Marked first: two checks at once (mount + visibility) never show it twice.
        storage?.setItem(SHOWN_KEY, dayKey(now));
        const text = await buildDailyBrief({ ipc: client, fetchImpl: f, now });
        // Locked while the parts were read: keep it for the next open.
        const again = (await client.invoke('facelock:status')) as { locked?: boolean } | null;
        if (again && again.locked === true) {
          storage?.removeItem(SHOWN_KEY);
          return;
        }
        if (live) d({ type: 'desk-report', id: id(), text, at: Date.now() });
      } catch {
        /* tried again at the next check */
      } finally {
        busy.current = false;
      }
    };
    void check();
    const onVisible = () => void check();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    const offLock = ipc.on('facelock:event', (e) => {
      if (e.type === 'unlocked') void check();
    });
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    return () => {
      live = false;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      offLock();
      clearInterval(timer);
    };
  }, [ipc]);
}
