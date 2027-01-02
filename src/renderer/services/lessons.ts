/**
 * Lessons from failures (electron/services/lessons-store.js, engine jarvis_voice/lessons.py): what
 * Jarvis learned from tool steps that failed. A lesson holds a tool name and a kind of failure,
 * never the user's words. Typed here until the app's IPC table (types/ipc.ts) carries the channels.
 */
import type { IpcClient } from './ipc';

export type LessonKind = 'not_found' | 'refused' | 'too_large' | 'timeout' | 'bad_args' | 'unsupported' | 'not_connected' | 'network' | 'rate_limit' | 'key';

export interface Lesson {
  tool: string;
  kind: LessonKind;
  count: number;
  first: number;
  last: number;
}

export interface LessonsState {
  ok: true;
  enabled: boolean;
  lessons: Lesson[];
  max: number;
  /** "Ways that worked" (engine procedures.py): its own switch, off by default; absent from an older main. */
  procedures?: { enabled: boolean; count: number };
}

export type LessonsFail = { ok: false; code: string; message?: string };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;

async function call(ipc: IpcClient, channel: string, args?: unknown): Promise<LessonsState | LessonsFail> {
  const invoke = ipc.invoke as unknown as Invoke;
  const res = (args === undefined ? await invoke(channel) : await invoke(channel, args)) as Record<string, unknown> | null;
  if (res && res.ok === true && Array.isArray(res.lessons)) return res as unknown as LessonsState;
  return { ok: false, code: typeof res?.code === 'string' ? res.code : 'failed', ...(typeof res?.message === 'string' ? { message: res.message } : null) };
}

export const listLessons = (ipc: IpcClient) => call(ipc, 'lessons:list');
export const setLessons = (ipc: IpcClient, enabled: boolean) => call(ipc, 'lessons:set', { enabled });
export const setProcedures = (ipc: IpcClient, enabled: boolean) => call(ipc, 'lessons:set', { procedures: enabled });
export const clearLessons = (ipc: IpcClient) => call(ipc, 'lessons:clear');
