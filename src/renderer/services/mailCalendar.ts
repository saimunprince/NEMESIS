/**
 * Mail and calendar (electron/services/mail-calendar): the user's own Google and Microsoft
 * accounts. Every call goes to the main process, which does all network work, keeps the sign-in in
 * the encrypted key store and asks the user on the approval banner before an email is sent or an
 * event is added.
 *
 * The channels are typed here until the app's IPC table (types/ipc.ts) carries them.
 */
import { useEffect, useState } from 'react';
import type { IpcClient } from './ipc';

export type MailProviderId = 'google' | 'microsoft';
/** Where a calendar event came from: an account, or an .ics link / file the user added (B3, read-only). */
export type CalendarSourceId = MailProviderId | 'ics';

/** "Google", "Microsoft", or the .ics calendar's own name. */
export function calendarSourceName(provider: CalendarSourceId, calendar?: string): string {
  if (provider === 'google') return 'Google';
  if (provider === 'microsoft') return 'Microsoft';
  return calendar ? `"${calendar}" (.ics)` : 'An .ics calendar';
}

export interface MailProvider {
  id: MailProviderId;
  name: string;
  clientId: string;
  hasSecret: boolean;
  needsSecret: boolean;
  connected: boolean;
  address: string;
  error: string;
  connecting: boolean;
  /** What to register as the redirect URI ('' = nothing to register). */
  redirectUri: string;
  /** Disconnect also cancels the access at the provider. */
  revokes: boolean;
}

export interface MailStatus {
  ok: true;
  locked: boolean;
  secure: boolean;
  busy: { mail: boolean; calendar: boolean };
  providers: MailProvider[];
  revoked?: boolean | null;
  /** How many .ics calendars are added (0 when none, or an older main). */
  icsCalendars?: number;
}

export interface CalendarEvent {
  id: string;
  provider: CalendarSourceId;
  /** The .ics calendar's name (provider 'ics' only). */
  calendar?: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  location: string;
  organizer: string;
  /** false = shown as free (or declined by the user): find_free_time does not count it. */
  busy?: boolean;
  organizerEmail?: string;
  /** Who is invited (other people's names and addresses; meeting_prep). */
  attendees?: { name: string; email: string; self: boolean; response: string }[];
  /** The event's own description, short, plain (someone else's text). */
  notes?: string;
}

export interface MailSummary {
  id: string;
  provider: MailProviderId;
  from: string;
  subject: string;
  date: number;
  snippet: string;
}

export interface MailMessage extends MailSummary {
  to: string;
  cc: string;
  text: string;
  cut: boolean;
}

export interface ProviderProblem {
  provider: CalendarSourceId;
  code: string;
  message?: string;
  /** The .ics calendar's name (provider 'ics' only). */
  calendar?: string;
}

/** What could not be read exactly in an .ics calendar: 'zone' (unknown time zone, the PC's clock used), 'rule' (a repeat rule Jarvis does not know, first time only), 'cut' (too many events). */
export interface CalendarNote {
  provider: CalendarSourceId;
  calendar?: string;
  notes: string[];
}

export type MailFail = { ok: false; code: string; message?: string; connected?: CalendarSourceId[] };

export type MailEvent =
  | { type: 'busy'; mail: boolean; calendar: boolean }
  | { type: 'changed' }
  /** Jarvis brought something up on its own (a VIP mail alert): "stop telling me that" can silence it. */
  | { type: 'nudge'; kind: string; text: string };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;
const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

function asFail(res: unknown): MailFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown; connected?: unknown };
  return {
    ok: false,
    code: typeof r.code === 'string' && r.code ? r.code : 'failed',
    ...(typeof r.message === 'string' && r.message ? { message: r.message } : null),
    ...(Array.isArray(r.connected) ? { connected: r.connected as CalendarSourceId[] } : null),
  };
}

const isOk = (res: unknown): boolean => Boolean(res && typeof res === 'object' && (res as { ok?: unknown }).ok === true);

export async function mailStatus(ipc: IpcClient): Promise<MailStatus | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:status');
  return isOk(res) && Array.isArray((res as MailStatus).providers) ? (res as MailStatus) : asFail(res);
}

export async function setMailClient(ipc: IpcClient, provider: MailProviderId, clientId: string, clientSecret?: string): Promise<MailStatus | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:set-client', { provider, clientId, ...(clientSecret !== undefined ? { clientSecret } : null) });
  return isOk(res) && Array.isArray((res as MailStatus).providers) ? (res as MailStatus) : asFail(res);
}

export async function connectMail(ipc: IpcClient, provider: MailProviderId): Promise<MailStatus | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:connect', { provider });
  return isOk(res) && Array.isArray((res as MailStatus).providers) ? (res as MailStatus) : asFail(res);
}

export async function disconnectMail(ipc: IpcClient, provider: MailProviderId): Promise<MailStatus | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:disconnect', { provider });
  return isOk(res) && Array.isArray((res as MailStatus).providers) ? (res as MailStatus) : asFail(res);
}

export async function readCalendar(
  ipc: IpcClient,
  args: { from?: number; to?: number; max?: number; provider?: CalendarSourceId },
): Promise<{ ok: true; events: CalendarEvent[]; errors: ProviderProblem[]; connected: CalendarSourceId[]; notes: CalendarNote[] } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:calendar', args);
  if (isOk(res) && Array.isArray((res as { events?: unknown }).events)) {
    const r = res as { events: CalendarEvent[]; errors?: ProviderProblem[]; connected?: CalendarSourceId[]; notes?: CalendarNote[] };
    return {
      ok: true,
      events: r.events,
      errors: Array.isArray(r.errors) ? r.errors : [],
      connected: Array.isArray(r.connected) ? r.connected : [],
      notes: Array.isArray(r.notes) ? r.notes : [],
    };
  }
  return asFail(res);
}

// ── .ics calendars (B3): read-only links and files, Settings → Mail & calendar ──

export interface IcsSource {
  id: string;
  name: string;
  kind: 'url' | 'file';
  /** The link's host name only (the rest of a private link is a secret and never comes here), or the file's name. */
  where: string;
  /** When it was last read (0 = not yet). */
  fetchedAt: number;
  /** How many events the file has (null = not read yet). */
  events: number | null;
  /** Why the last read failed ('' = it worked). */
  error: string;
  /** The last read failed; the copy read before is still used. */
  stale: boolean;
}

export interface IcsList {
  ok: true;
  sources: IcsSource[];
  refreshMin: number;
  max: number;
  added?: string;
}

const asIcsList = (res: unknown): IcsList | MailFail => (isOk(res) && Array.isArray((res as { sources?: unknown }).sources) ? (res as IcsList) : asFail(res));

export async function icsList(ipc: IpcClient): Promise<IcsList | MailFail> {
  return asIcsList(await invokeOf(ipc)('mail-calendar:ics-list'));
}

export async function icsAddLink(ipc: IpcClient, url: string, name?: string): Promise<IcsList | MailFail> {
  return asIcsList(await invokeOf(ipc)('mail-calendar:ics-add', { url, ...(name ? { name } : null) }));
}

/** Opens the system's file dialog in main (the path never comes from this page). */
export async function icsAddFile(ipc: IpcClient, name?: string): Promise<IcsList | MailFail> {
  return asIcsList(await invokeOf(ipc)('mail-calendar:ics-add-file', name ? { name } : {}));
}

export async function icsRemove(ipc: IpcClient, id: string): Promise<IcsList | MailFail> {
  return asIcsList(await invokeOf(ipc)('mail-calendar:ics-remove', { id }));
}

export async function icsRefresh(ipc: IpcClient, id?: string): Promise<IcsList | MailFail> {
  return asIcsList(await invokeOf(ipc)('mail-calendar:ics-refresh', id ? { id } : {}));
}

export async function addCalendarEvent(
  ipc: IpcClient,
  args: { title: string; start: number; end: number; location?: string; notes?: string; provider?: MailProviderId },
): Promise<{ ok: true; provider: MailProviderId; event: CalendarEvent } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:add-event', args);
  return isOk(res) && (res as { event?: unknown }).event ? (res as { ok: true; provider: MailProviderId; event: CalendarEvent }) : asFail(res);
}

export async function searchMail(ipc: IpcClient, args: { query?: string; max?: number; provider?: MailProviderId }): Promise<{ ok: true; messages: MailSummary[]; errors: ProviderProblem[] } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:search', args);
  if (isOk(res) && Array.isArray((res as { messages?: unknown }).messages)) {
    const r = res as { messages: MailSummary[]; errors?: ProviderProblem[] };
    return { ok: true, messages: r.messages, errors: Array.isArray(r.errors) ? r.errors : [] };
  }
  return asFail(res);
}

export async function readMailMessage(ipc: IpcClient, id: string): Promise<{ ok: true; message: MailMessage } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:read', { id });
  return isOk(res) && (res as { message?: unknown }).message ? (res as { ok: true; message: MailMessage }) : asFail(res);
}

export interface OutgoingMail {
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  provider?: MailProviderId;
}

export async function draftMail(ipc: IpcClient, mail: OutgoingMail): Promise<{ ok: true; provider: MailProviderId; account: string; draftId: string } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:draft', mail);
  return isOk(res) ? (res as { ok: true; provider: MailProviderId; account: string; draftId: string }) : asFail(res);
}

export async function sendMail(ipc: IpcClient, mail: OutgoingMail): Promise<{ ok: true; provider: MailProviderId; from: string } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:send', mail);
  return isOk(res) ? (res as { ok: true; provider: MailProviderId; from: string }) : asFail(res);
}

/** Events from main (reading started / ended, settings changed). Returns the way to stop listening. */
export function onMailEvent(ipc: IpcClient, cb: (event: MailEvent) => void): () => void {
  return (ipc.on as unknown as Listen)('mail-calendar:event', (payload) => {
    const e = payload as MailEvent;
    if (e && typeof e === 'object' && (e.type === 'busy' || e.type === 'changed' || (e.type === 'nudge' && typeof e.kind === 'string'))) cb(e);
  });
}

/** Is Jarvis reading mail / the calendar right now (for the privacy strip)? Asks once, then follows main's events. */
export function useMailBusy(ipc: IpcClient): { mail: boolean; calendar: boolean } {
  const [busy, setBusy] = useState({ mail: false, calendar: false });
  useEffect(() => {
    let live = true;
    void mailStatus(ipc).then((res) => {
      if (live && res.ok) setBusy({ mail: res.busy.mail === true, calendar: res.busy.calendar === true });
    });
    const off = onMailEvent(ipc, (e) => {
      if (e.type === 'busy') setBusy({ mail: e.mail === true, calendar: e.calendar === true });
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc]);
  return busy;
}

/** Today in local time: [midnight, next midnight). */
export function todayRange(now: Date): { from: number; to: number } {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return { from, to };
}

// ── mail reminders (electron/services/mail-calendar/watch.js) ──

export interface WorkHours {
  /** "HH:MM", local time. */
  start: string;
  end: string;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
}

export interface FollowUpItem {
  id: string;
  provider: MailProviderId | null;
  who: string;
  subject: string;
  since: number;
  due: number;
  state: 'waiting' | 'replied' | 'reminded' | 'unchecked';
  closedAt?: number;
}

export interface SnoozeItem {
  id: string;
  provider: MailProviderId;
  /** The id for read_mail ("g:…" / "m:…"). */
  messageId: string;
  subject: string;
  from: string;
  until: number;
  state: 'waiting' | 'back';
  backAt?: number;
}

export interface MailWatchState {
  ok: true;
  connected: MailProviderId[];
  vip: { enabled: boolean; senders: string[]; intervalMin: number; lastCheck: number; held: string };
  work: WorkHours;
  followUps: FollowUpItem[];
  snoozes: SnoozeItem[];
  now: number;
}

const isWatch = (res: unknown): res is MailWatchState => isOk(res) && Array.isArray((res as MailWatchState).followUps) && Boolean((res as MailWatchState).vip);

export async function mailWatch(ipc: IpcClient): Promise<MailWatchState | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:watch');
  return isWatch(res) ? res : asFail(res);
}

export async function setMailWatch(
  ipc: IpcClient,
  change: { vip?: { enabled?: boolean; senders?: string[]; intervalMin?: number }; work?: Partial<WorkHours> },
): Promise<MailWatchState | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:watch-set', change);
  return isWatch(res) ? res : asFail(res);
}

export async function trackReply(
  ipc: IpcClient,
  args: { who: string; subject?: string; due: number; since?: number; provider?: MailProviderId },
): Promise<{ ok: true; item: FollowUpItem } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:follow-up', args);
  return isOk(res) && (res as { item?: unknown }).item ? (res as { ok: true; item: FollowUpItem }) : asFail(res);
}

export async function snoozeMail(ipc: IpcClient, args: { id: string; until: number }): Promise<{ ok: true; item: SnoozeItem } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:snooze', args);
  return isOk(res) && (res as { item?: unknown }).item ? (res as { ok: true; item: SnoozeItem }) : asFail(res);
}

export async function cancelMailReminder(ipc: IpcClient, id: string): Promise<MailWatchState | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:watch-cancel', { id });
  return isWatch(res) ? res : asFail(res);
}
