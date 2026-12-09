import { useSyncExternalStore } from 'react';
import type { IpcClient } from './ipc';

/**
 * Awareness, as this page sees it.
 *
 * The main process holds the senses (electron/services/awareness-manager.js): the app in front,
 * idle / lock / sleep, and one picture of the screen when asked. It thinks nothing and sends
 * nothing. The page holds the mind (features/awareness/brain.ts): it asks the user's own AI brain
 * what to do with a moment, through the engine's `voice-beta:soul-think`.
 *
 * This file is the channel calls and their shapes, the saved on/off choice, the stored thoughts,
 * and one small store that says what Awareness is doing right now (the top bar, the privacy flag
 * and the Thoughts page all read it).
 *
 * The awareness and soul channels are not in types/ipc.ts yet, so they go through `loose()`.
 */

// ── channel shapes (electron/services/awareness-manager.js, voice-beta-manager.js) ──

/** awareness:configure */
export interface AwarenessStatus {
  ok: boolean;
  running?: boolean;
  focusWatcher?: boolean;
  error?: string;
}

/** The app in front. A private window carries the title "(private)". */
export interface AwarenessFocus {
  app: string;
  title: string;
  private: boolean;
  own?: boolean;
  since?: number;
}

/** awareness:snapshot */
export interface AwarenessSnapshot {
  ok: boolean;
  running: boolean;
  now: number;
  idleSeconds: number;
  away: boolean;
  locked: boolean;
  watching: boolean;
  onBattery: boolean;
  active: AwarenessFocus | null;
  micInCallBy: string | null;
  activeStretchMinutes: number;
  appOpenMinutes: number;
  /** The day so far, one line per entry, oldest first. */
  digest: string[];
  /** Earlier days, one line each, most recent first. */
  recentDays: string[];
}

/** awareness:screenshot */
export type AwarenessShot = { ok: true; dataUrl: string; bytes: number } | { ok: false; error: string };

/** `awareness:event` (main → page). `tick` arrives every 10 s while Awareness is on. */
export interface AwarenessEvent {
  type: 'tick' | 'back' | 'unlock' | 'wake' | 'focus';
  at?: number;
  idleSeconds?: number;
  away?: boolean;
  locked?: boolean;
  watching?: boolean;
  micInCallBy?: string | null;
  awayMinutes?: number;
}

export interface MemoryWrite {
  file: string;
  action: 'created' | 'updated';
}

/** `voice-beta:soul` when a thought ends. */
export interface SoulDone {
  run: string;
  kind: 'done';
  status: 'done' | 'failed' | 'stopped';
  error: string;
  detail: string;
  text: string;
  writes: MemoryWrite[];
  model: string;
}

export type SoulResult = { ok: true; route: string; text: string; writes: MemoryWrite[] } | { ok: false; code: string };

interface LooseIpc {
  invoke(channel: string, arg?: unknown): Promise<unknown>;
  on(channel: string, callback: (payload: unknown) => void): () => void;
}
const loose = (ipc: IpcClient) => ipc as unknown as LooseIpc;
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Switch the senses on or off. `null` when the main process did not answer. */
export async function configureAwareness(ipc: IpcClient, enabled: boolean): Promise<AwarenessStatus | null> {
  const r = record(await loose(ipc).invoke('awareness:configure', { enabled }).catch(() => null));
  if (r.ok !== true) return null;
  return { ok: true, running: r.running === true, focusWatcher: r.focusWatcher === true };
}

export async function awarenessSnapshot(ipc: IpcClient): Promise<AwarenessSnapshot | null> {
  const r = record(await loose(ipc).invoke('awareness:snapshot').catch(() => null));
  if (r.ok !== true) return null;
  const a = r.active && typeof r.active === 'object' ? (r.active as Record<string, unknown>) : null;
  return {
    ok: true,
    running: r.running === true,
    now: Number(r.now) || Date.now(),
    idleSeconds: Number(r.idleSeconds) || 0,
    away: r.away === true,
    locked: r.locked === true,
    watching: r.watching === true,
    onBattery: r.onBattery === true,
    active: a ? { app: String(a.app || ''), title: String(a.title || ''), private: a.private === true, own: a.own === true, since: Number(a.since) || 0 } : null,
    micInCallBy: typeof r.micInCallBy === 'string' && r.micInCallBy ? r.micInCallBy : null,
    activeStretchMinutes: Number(r.activeStretchMinutes) || 0,
    appOpenMinutes: Number(r.appOpenMinutes) || 0,
    digest: lines(r.digest),
    recentDays: lines(r.recentDays),
  };
}

/** One picture of the screen. The main process refuses private windows, Jarvis's own window and a locked PC. */
export async function awarenessScreenshot(ipc: IpcClient): Promise<AwarenessShot> {
  const r = record(await loose(ipc).invoke('awareness:screenshot').catch(() => null));
  if (r.ok === true && typeof r.dataUrl === 'string') return { ok: true, dataUrl: r.dataUrl, bytes: Number(r.bytes) || 0 };
  return { ok: false, error: String(r.error || r.code || 'unavailable') };
}

/** One line in userData/awareness/awareness.log: what was decided and why. Never throws. */
export function awarenessLog(ipc: IpcClient, type: 'info' | 'success' | 'warning', message: string, details?: unknown): void {
  void loose(ipc).invoke('awareness:log', { type, message, details }).catch(() => {});
}

export function onAwarenessEvent(ipc: IpcClient, callback: (event: AwarenessEvent) => void): () => void {
  return loose(ipc).on('awareness:event', (payload) => {
    const e = record(payload);
    if (typeof e.type === 'string') callback(e as unknown as AwarenessEvent);
  });
}

let runCount = 0;
const SOUL_TIMEOUT_MS = 120_000;

/**
 * One thought through the engine's soul: the user's own AI brain, with read and write access to
 * the Memory folder only (jarvis-voice/jarvis_voice/soul.py). Resolves when the engine reports the
 * thought done; a refusal comes back with the engine's own code (e.g. `anthropic_key_missing`).
 */
export async function soulThink(ipc: IpcClient, args: { system: string; prompt: string; images?: string[]; signal?: AbortSignal }): Promise<SoulResult> {
  runCount += 1;
  const run = `aware-${Date.now().toString(36)}-${runCount}`;
  const bridge = loose(ipc);
  return new Promise<SoulResult>((resolve) => {
    let settled = false;
    const finish = (result: SoulResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      args.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const stop = (code: string) => {
      void bridge.invoke('voice-beta:soul-stop', { run }).catch(() => {});
      finish({ ok: false, code });
    };
    const onAbort = () => stop('aborted');
    let route = '';
    const off = bridge.on('voice-beta:soul', (payload) => {
      const e = record(payload);
      if (e.run !== run || e.kind !== 'done') return;
      if (e.status !== 'done') return finish({ ok: false, code: String(e.error || e.status || 'failed') });
      const writes = (Array.isArray(e.writes) ? e.writes : [])
        .map((w) => record(w))
        .filter((w) => typeof w.file === 'string' && w.file)
        .map((w): MemoryWrite => ({ file: String(w.file), action: w.action === 'created' ? 'created' : 'updated' }));
      finish({ ok: true, route, text: String(e.text || ''), writes });
    });
    const timer = setTimeout(() => stop('timeout'), SOUL_TIMEOUT_MS);
    if (args.signal?.aborted) return stop('aborted');
    args.signal?.addEventListener('abort', onAbort);
    bridge
      .invoke('voice-beta:soul-think', { run, mode: 'moment', system: args.system, prompt: args.prompt, images: args.images ?? [] })
      .then((raw) => {
        const r = record(raw);
        if (r.ok === true) route = String(r.route || '');
        else finish({ ok: false, code: String(r.code || 'failed') });
      })
      .catch(() => finish({ ok: false, code: 'ipc_failed' }));
  });
}

// ── the saved choice ────────────────────────────────────────────────────────

/** The same keys the classic interface uses, so the choice is one choice in both. */
const ENABLED_KEY = 'jarvis_awareness_enabled';
const CONSENT_KEY = 'jarvis_awareness_consent';

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

/** Off unless the saved setting says on. */
export function awarenessEnabled(): boolean {
  try {
    return storage()?.getItem(ENABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

/** The user has read what Awareness does and said yes once. */
export function awarenessConsented(): boolean {
  try {
    return storage()?.getItem(CONSENT_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAwarenessEnabled(on: boolean): void {
  try {
    storage()?.setItem(ENABLED_KEY, on ? 'true' : 'false');
    if (on) storage()?.setItem(CONSENT_KEY, 'true');
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}

// ── the camera ──────────────────────────────────────────────────────────────

/** The classic interface's key for "Camera" (there it counts as on until switched off). */
const CAMERA_KEY = 'jarvis_awareness_camera';
/** This interface's own yes: the camera text was read and agreed to here. */
const CAMERA_CONSENT_KEY = 'jarvis-next:awareness-camera-consent';
export const CAMERA_EVENT = 'jarvis-next:awareness-camera';

/**
 * May Awareness look through the webcam? Off unless the saved setting says on AND the user said
 * yes to the camera text in this interface. So it is off by default here, even on a PC where the
 * classic interface has it on.
 */
export function awarenessCamera(): boolean {
  try {
    return storage()?.getItem(CAMERA_KEY) === 'true' && storage()?.getItem(CAMERA_CONSENT_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAwarenessCamera(on: boolean): void {
  try {
    storage()?.setItem(CAMERA_KEY, on ? 'true' : 'false');
    if (on) storage()?.setItem(CAMERA_CONSENT_KEY, 'true');
  } catch {
    // Private mode: the choice lasts for this page only.
  }
  try {
    window.dispatchEvent(new CustomEvent(CAMERA_EVENT, { detail: { on } }));
  } catch {
    /* no window */
  }
}

// ── thoughts ────────────────────────────────────────────────────────────────

export type ThoughtKind = 'said' | 'held' | 'quiet' | 'kept' | 'sleep';

/** One thought, as shown on the Thoughts page. Only `t` and `kind` are always there. */
export interface Thought {
  t: number;
  kind: ThoughtKind;
  /** What was noticed (for `said`: why it spoke). */
  text: string;
  /** What it said, or wanted to say. */
  say?: string;
  mood?: string;
  /** A picture of the screen went with this thought. */
  looked?: boolean;
  /** A picture through the webcam went with this thought. */
  camera?: boolean;
  files?: MemoryWrite[];
  learned?: string[];
  outcome?: 'answered' | 'ignored' | 'dismissed';
  /** What kind of thing it said ('break', 'health', …): the user can turn a kind down (nudge learning). */
  topic?: string;
}

/** Written by this interface. */
const THOUGHTS_KEY = 'jarvis-next:awareness-thoughts';
/** Written by the classic interface (read here, never changed). */
const CLASSIC_DIARY_KEY = 'jarvis_soul_diary';
const MAX_THOUGHTS = 200;
export const THOUGHTS_EVENT = 'jarvis-next:awareness-thoughts';

const keyFor = (base: string, characterId: string) => (characterId ? `${base}:${characterId}` : base);
const short = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function readList(key: string): Record<string, unknown>[] {
  try {
    const raw = JSON.parse(storage()?.getItem(key) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => x && typeof x === 'object' && Number.isFinite((x as { t?: unknown }).t)) : [];
  } catch {
    return [];
  }
}

function clean(raw: Record<string, unknown>, kind: ThoughtKind): Thought {
  const say = short(raw.say, 400);
  const mood = short(raw.mood, 40);
  const files = (Array.isArray(raw.files) ? raw.files : [])
    .map((f) => record(f))
    .filter((f) => typeof f.file === 'string' && f.file)
    .slice(0, 20)
    .map((f): MemoryWrite => ({ file: short(f.file, 120), action: f.action === 'created' ? 'created' : 'updated' }));
  const learned = (Array.isArray(raw.learned) ? raw.learned : []).map((x) => short(x, 240)).filter(Boolean).slice(0, 8);
  const outcome = raw.outcome === 'answered' || raw.outcome === 'ignored' || raw.outcome === 'dismissed' ? raw.outcome : undefined;
  const topic = typeof raw.topic === 'string' && /^[a-z_]{1,20}$/.test(raw.topic) ? raw.topic : '';
  return {
    t: Number(raw.t),
    kind,
    text: short(raw.text, 1200),
    ...(say ? { say } : null),
    ...(mood ? { mood } : null),
    ...(raw.looked === true ? { looked: true } : null),
    ...(raw.camera === true ? { camera: true } : null),
    ...(files.length ? { files } : null),
    ...(learned.length ? { learned } : null),
    ...(outcome ? { outcome } : null),
    ...(topic ? { topic } : null),
  };
}

const KINDS: readonly ThoughtKind[] = ['said', 'held', 'quiet', 'kept', 'sleep'];
/** The classic diary's kinds: said, moment (something was written to memory), sleep. */
const classicKind = (kind: unknown): ThoughtKind => (kind === 'said' ? 'said' : kind === 'sleep' ? 'sleep' : 'kept');

/** Every stored thought for a character, from both interfaces, newest first. */
export function readThoughts(characterId: string): Thought[] {
  const mine = readList(keyFor(THOUGHTS_KEY, characterId)).map((x) => clean(x, KINDS.includes(x.kind as ThoughtKind) ? (x.kind as ThoughtKind) : 'quiet'));
  const classic = readList(keyFor(CLASSIC_DIARY_KEY, characterId)).map((x) => clean(x, classicKind(x.kind)));
  return [...mine, ...classic].filter((x) => x.text || x.say || x.files?.length).sort((a, b) => b.t - a.t);
}

/** Keep one thought (the newest 200 per character stay). */
export function addThought(characterId: string, thought: Thought): void {
  const entry = clean(thought as unknown as Record<string, unknown>, thought.kind);
  if (!entry.text && !entry.say && !entry.files?.length) return;
  const key = keyFor(THOUGHTS_KEY, characterId);
  const next = [...readList(key), entry].sort((a, b) => Number(a.t) - Number(b.t)).slice(-MAX_THOUGHTS);
  try {
    storage()?.setItem(key, JSON.stringify(next));
  } catch {
    // Storage full or closed: the thought is still in the decisions log.
  }
  try {
    window.dispatchEvent(new CustomEvent(THOUGHTS_EVENT, { detail: { characterId } }));
  } catch {
    /* no window */
  }
}

/**
 * Mark one of this interface's thoughts (found by its time) with what the user made of it, e.g.
 * "dismissed" from the Thoughts page. The classic diary is never changed. True when it was found.
 */
export function markThought(characterId: string, t: number, outcome: NonNullable<Thought['outcome']>): boolean {
  const key = keyFor(THOUGHTS_KEY, characterId);
  const list = readList(key);
  const hit = list.find((x) => Number(x.t) === t);
  if (!hit) return false;
  hit.outcome = outcome;
  try {
    storage()?.setItem(key, JSON.stringify(list));
  } catch {
    return false;
  }
  try {
    window.dispatchEvent(new CustomEvent(THOUGHTS_EVENT, { detail: { characterId } }));
  } catch {
    /* no window */
  }
  return true;
}

// ── what Awareness is doing right now ───────────────────────────────────────

export type AwarenessPhase =
  /** Switched off. */
  | 'off'
  /** Switched on, the main process has not answered yet. */
  | 'starting'
  /** The main process did not answer: nothing is watching. */
  | 'unavailable'
  | 'on'
  | 'locked'
  | 'call'
  | 'away'
  | 'thinking'
  /** A picture of the screen is being taken or sent. */
  | 'looking'
  /** A picture through the webcam is being taken or sent. */
  | 'camera'
  /** The brain refused: `code` says what is missing. */
  | 'needs'
  /** A thought failed for another reason: trying again at `until`. */
  | 'resting'
  | 'capped';

export interface AwarenessView {
  /** The saved choice. */
  enabled: boolean;
  /** The main process confirmed its senses are running. */
  running: boolean;
  phase: AwarenessPhase;
  /** The engine's own refusal code for `needs` and `resting`. */
  code: string;
  until: number;
  /** Where the last thought really went ('cloud' or a provider id); '' before the first one. */
  route: string;
  /** The feeling word the brain gave with its latest thought; '' when it gave none. */
  mood: string;
}

const OFF: AwarenessView = { enabled: false, running: false, phase: 'off', code: '', until: 0, route: '', mood: '' };
let view: AwarenessView = { ...OFF, enabled: awarenessEnabled(), phase: awarenessEnabled() ? 'starting' : 'off' };
const listeners = new Set<() => void>();

export function awarenessView(): AwarenessView {
  return view;
}

export function setAwarenessView(patch: Partial<AwarenessView>): void {
  const next = { ...view, ...patch };
  if ((Object.keys(next) as (keyof AwarenessView)[]).every((k) => next[k] === view[k])) return;
  view = next;
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** What Awareness is doing, kept current. */
export function useAwarenessView(): AwarenessView {
  return useSyncExternalStore(subscribe, awarenessView, awarenessView);
}

/** Tests only. */
export function resetAwarenessForTests(): void {
  view = { ...OFF, enabled: awarenessEnabled(), phase: awarenessEnabled() ? 'starting' : 'off' };
  listeners.forEach((fn) => fn());
}
