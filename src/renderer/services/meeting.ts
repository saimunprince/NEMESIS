/**
 * Meeting notes (B7; main electron/services/meeting-notes.js, engine jarvis_voice/meeting.py).
 * Typed here until the app's IPC table (types/ipc.ts) carries the channels.
 */
import type { IpcClient } from './ipc';

export type MeetingRoute = 'google' | 'cloud' | 'offline' | 'auto' | '';
export type MeetingState = 'recording' | 'stopped' | 'summarizing';

export interface MeetingSession {
  id: string;
  app: string;
  state: MeetingState;
  startedAt: number;
  seconds: number;
  pieces: number;
  keepAudio: boolean;
  summary: boolean;
  route: string;
  stoppedBy: string | null;
}

export interface MeetingSettings {
  offer: boolean;
  keepAudio: boolean;
  summary: boolean;
}

export interface MeetingStatus {
  ok: true;
  session: MeetingSession | null;
  settings: MeetingSettings;
  route: MeetingRoute;
  code?: string;
  brain?: string;
  brainCode?: string;
  mode?: string;
  speech?: string;
  languages?: string[];
}

export interface MeetingPiece {
  ok: true;
  text: string;
  at: number;
  route: string;
  silent?: boolean;
}

/** One action item read from the summary (plan D3): owner '' when nobody was named, due '' when no date was said. */
export interface MeetingAction {
  task: string;
  owner: string;
  /** "YYYY-MM-DD" or "YYYY-MM-DD HH:MM", local time. */
  due: string;
}

export interface MeetingResult {
  ok: true;
  app: string;
  startedAt: number;
  seconds: number;
  transcript: string;
  summary: string;
  summaryCode: string;
  /** Absent from an older main process. */
  actions?: MeetingAction[];
  audioFile: string | null;
}

export interface MeetingEvent {
  type: 'started' | 'stopped' | 'summarizing' | 'piece_failed' | 'closed';
  session: MeetingSession | null;
  by?: string;
  code?: string;
}

export type MeetingFail = { ok: false; code: string; message?: string };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type On = (channel: string, callback: (payload: unknown) => void) => () => void;

async function call<T>(ipc: IpcClient, channel: string, args?: unknown): Promise<T | MeetingFail> {
  const invoke = ipc.invoke as unknown as Invoke;
  const res = (args === undefined ? await invoke(channel) : await invoke(channel, args)) as Record<string, unknown> | null;
  if (res && res.ok === true) return res as unknown as T;
  return { ok: false, code: typeof res?.code === 'string' ? res.code : 'failed', ...(typeof res?.message === 'string' ? { message: res.message } : null) };
}

export const meetingStatus = (ipc: IpcClient) => call<MeetingStatus>(ipc, 'meeting:status');
export const setMeetingSettings = (ipc: IpcClient, patch: Partial<MeetingSettings>) =>
  call<MeetingSettings & { ok: true }>(ipc, 'meeting:settings-set', patch);
export const startMeeting = (ipc: IpcClient, args: { app?: string; keepAudio: boolean; summary: boolean }) =>
  call<{ ok: true; session: MeetingSession }>(ipc, 'meeting:start', args);
export const sendPiece = (ipc: IpcClient, args: { id: string; seq: number; audio: string; rate: number }) => call<MeetingPiece>(ipc, 'meeting:piece', args);
export const stopMeeting = (ipc: IpcClient, id: string) => call<{ ok: true; session: MeetingSession }>(ipc, 'meeting:stop', { id });
export const finishMeeting = (ipc: IpcClient, id: string, summary?: boolean) =>
  call<MeetingResult>(ipc, 'meeting:finish', summary === undefined ? { id } : { id, summary });
export const closeMeeting = (ipc: IpcClient, id: string, deleteAudio = false) => call<{ ok: true }>(ipc, 'meeting:close', { id, deleteAudio });
export const revealRecording = (ipc: IpcClient, file: string) => call<{ ok: true }>(ipc, 'meeting:reveal', { file });

/**
 * What became of "Remind me" on an action item (plan D3).
 *   due       saved with its due time      undated   saved with no time (none was said)
 *   pastDue   its date has passed or could not be used, so it was saved with no time
 *   duplicate it was already an open follow-up
 */
export type RemindAnswer =
  | { ok: true; kind: 'due' | 'undated' | 'pastDue' | 'duplicate'; dueTs: number | null }
  | { ok: false; kind: 'memory_off' | 'failed' };

const MEMORY_OFF = ['disabled', 'paused', 'not_started', 'not_initialised', 'stopped', 'signed_out', 'corrupt', 'too_new', 'driver', 'open_failed'];

/** The follow-up's text: who does it, then what. */
export function actionText(action: MeetingAction): string {
  return (action.owner ? `${action.owner}: ${action.task}` : action.task).replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * An action item as a follow-up, through the app's own reminder path: the memory's follow-ups
 * (memory:follow-up, the channel of the follow_up tool: "remind me ..."). Nothing leaves the PC.
 * Only ever called from the user's click.
 */
export async function remindAction(ipc: IpcClient, action: MeetingAction): Promise<RemindAnswer> {
  const what = actionText(action);
  if (!what) return { ok: false, kind: 'failed' };
  const invoke = ipc.invoke as unknown as Invoke;
  const send = async (when: string) => {
    try {
      const res = (await invoke('memory:follow-up', { what, source: 'user', ...(when ? { when } : null) })) as Record<string, unknown> | null;
      return res && typeof res === 'object' ? res : {};
    } catch {
      return {};
    }
  };
  let res = await send(action.due);
  let pastDue = false;
  if (res.ok !== true && res.reason === 'bad_when' && action.due) {
    pastDue = true;
    res = await send('');
  }
  if (res.ok === true) {
    const dueTs = typeof res.dueTs === 'number' && res.dueTs > 0 ? res.dueTs : null;
    return { ok: true, kind: res.duplicate === true ? 'duplicate' : pastDue ? 'pastDue' : dueTs ? 'due' : 'undated', dueTs };
  }
  const off = res.enabled === false || (typeof res.reason === 'string' && MEMORY_OFF.includes(res.reason));
  return { ok: false, kind: off ? 'memory_off' : 'failed' };
}

export function onMeetingEvent(ipc: IpcClient, callback: (event: MeetingEvent) => void): () => void {
  const on = ipc.on as unknown as On;
  return on('meeting:event', (payload) => {
    const e = payload as Partial<MeetingEvent>;
    if (e && typeof e.type === 'string') callback(e as MeetingEvent);
  });
}

/** Ask the mounted meeting notes (features/meeting/MeetingNotes) to open its start panel. */
export const MEETING_START_EVENT = 'jarvis:meeting-start';
export function requestMeetingStart(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(MEETING_START_EVENT));
}
