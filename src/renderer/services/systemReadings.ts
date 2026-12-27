import { useSyncExternalStore } from 'react';
import type { IpcClient } from './ipc';
import type { Failure, SystemDrive, SystemReadings } from '../types/ipc';

export const READINGS_EVERY_MS = 2500;
export const DRIVES_EVERY_MS = 60_000;
/** How many past core samples are kept (the cores panel draws this many rows). */
export const CORE_HISTORY = 15;

export interface ReadingsState {
  /** Null until the first answer, and after a failure. */
  readings: SystemReadings | null;
  /** The last CORE_HISTORY per-core samples, oldest first; one number (or null) per logical core. */
  coreHistory: (number | null)[][];
  /** '' or the failure code, so a panel can say so instead of showing old numbers. */
  error: string;
}

export interface DrivesState {
  /** Null until the first answer, and after a failure. */
  drives: SystemDrive[] | null;
  error: string;
}

interface Feed<S> {
  get(): S;
  subscribe(listener: () => void): () => void;
}

/**
 * One shared poller: it asks only while something is subscribed and the page can be seen. When the
 * last subscriber leaves, the timer stops and the state is dropped, so nothing old is shown later.
 */
function createFeed<S, R extends { ok: true }>(
  initial: S,
  ask: () => Promise<R | Failure>,
  everyMs: number,
  onAnswer: (state: S, answer: R) => S,
  onFailure: (code: string) => S,
): Feed<S> {
  const listeners = new Set<() => void>();
  let state = initial;
  let timer: ReturnType<typeof setInterval> | null = null;
  let asking = false;
  let run = 0; // answers of an earlier subscription period are ignored

  const set = (next: S) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const poll = async () => {
    if (asking) return;
    asking = true;
    const mine = run;
    const res = await ask();
    asking = false;
    if (mine !== run || listeners.size === 0) return;
    if (res && res.ok === true) set(onAnswer(state, res));
    else set(onFailure((res && 'code' in res && res.code) || 'unavailable'));
  };
  const schedule = () => {
    if (timer) clearInterval(timer);
    timer = null;
    if (listeners.size === 0 || document.visibilityState === 'hidden') return;
    void poll();
    timer = setInterval(() => void poll(), everyMs);
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        document.addEventListener('visibilitychange', schedule);
        schedule();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        document.removeEventListener('visibilitychange', schedule);
        schedule();
        run += 1;
        state = initial;
      };
    },
  };
}

interface Feeds {
  readings: Feed<ReadingsState>;
  drives: Feed<DrivesState>;
}

const NO_READINGS: ReadingsState = { readings: null, coreHistory: [], error: '' };
const NO_DRIVES: DrivesState = { drives: null, error: '' };

export function createSystemReadings(ipc: IpcClient): Feeds {
  return {
    readings: createFeed<ReadingsState, SystemReadings>(
      NO_READINGS,
      () => ipc.invoke('system:readings'),
      READINGS_EVERY_MS,
      (state, readings) => ({
        readings,
        coreHistory: readings.cpu.cores ? [...state.coreHistory, readings.cpu.cores].slice(-CORE_HISTORY) : state.coreHistory,
        error: '',
      }),
      (error) => ({ readings: null, coreHistory: [], error }),
    ),
    drives: createFeed<DrivesState, { ok: true; at: number; drives: SystemDrive[] }>(
      NO_DRIVES,
      () => ipc.invoke('system:drives'),
      DRIVES_EVERY_MS,
      (_state, answer) => ({ drives: answer.drives, error: '' }),
      (error) => ({ drives: null, error }),
    ),
  };
}

const shared = new WeakMap<IpcClient, Feeds>();
function feedsOf(ipc: IpcClient): Feeds {
  let feeds = shared.get(ipc);
  if (!feeds) {
    feeds = createSystemReadings(ipc);
    shared.set(ipc, feeds);
  }
  return feeds;
}

/** Processor (total and per core), memory, graphics and network numbers, every 2.5 s while a panel uses this. */
export function useSystemReadings(ipc: IpcClient): ReadingsState {
  const feed = feedsOf(ipc).readings;
  return useSyncExternalStore(feed.subscribe, feed.get);
}

/** The drive list, read when a panel first uses this and once a minute after. */
export function useSystemDrives(ipc: IpcClient): DrivesState {
  const feed = feedsOf(ipc).drives;
  return useSyncExternalStore(feed.subscribe, feed.get);
}
