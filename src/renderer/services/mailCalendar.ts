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
}

export interface CalendarEvent {
  id: string;
  provider: MailProviderId;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  location: string;
  organizer: string;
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
  provider: MailProviderId;
  code: string;
  message?: string;
}

export type MailFail = { ok: false; code: string; message?: string; connected?: MailProviderId[] };

export type MailEvent = { type: 'busy'; mail: boolean; calendar: boolean } | { type: 'changed' };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;
const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

function asFail(res: unknown): MailFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown; connected?: unknown };
  return {
    ok: false,
    code: typeof r.code === 'string' && r.code ? r.code : 'failed',
    ...(typeof r.message === 'string' && r.message ? { message: r.message } : null),
    ...(Array.isArray(r.connected) ? { connected: r.connected as MailProviderId[] } : null),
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
  args: { from?: number; to?: number; max?: number; provider?: MailProviderId },
): Promise<{ ok: true; events: CalendarEvent[]; errors: ProviderProblem[]; connected: MailProviderId[] } | MailFail> {
  const res = await invokeOf(ipc)('mail-calendar:calendar', args);
  if (isOk(res) && Array.isArray((res as { events?: unknown }).events)) {
    const r = res as { events: CalendarEvent[]; errors?: ProviderProblem[]; connected?: MailProviderId[] };
    return { ok: true, events: r.events, errors: Array.isArray(r.errors) ? r.errors : [], connected: Array.isArray(r.connected) ? r.connected : [] };
  }
  return asFail(res);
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
    if (e && typeof e === 'object' && (e.type === 'busy' || e.type === 'changed')) cb(e);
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
