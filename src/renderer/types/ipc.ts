/**
 * The IPC contract this interface uses, written down as types.
 *
 * Source of truth: electron/main/ipc/voice-beta-handlers.js and electron/services/voice-beta-manager.js
 * (voice-beta:*), electron/services/push-to-talk.js (ptt:*) and electron/main.js (ui:*). Every
 * channel here must also be in the preload allowlist (electron/preload.js INVOKE_CHANNELS);
 * `tools/check-ipc.js` keeps the two in step.
 */

/** Every failed main-process answer has this shape. `code` is machine-readable, `message` may be empty. */
export interface Failure {
  ok: false;
  code?: string;
  message?: string;
  missing?: string[];
}

export type EngineState = 'stopped' | 'starting' | 'ready' | 'error';

export interface EngineError {
  code?: string;
  message?: string;
}

/** voice-beta:status */
export type StatusResult = { ok: true; state: EngineState; error: EngineError | null; running: boolean } | Failure;

/** The persona handed to the engine with every session (voice-beta-manager `_characterPayload`). */
export interface CharacterPayload {
  id: string;
  name: string;
  gender: 'male' | 'female';
  prompt: string;
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

/** voice-beta-manager `_agentPayload`: everything optional. */
export interface AgentPayload {
  user_name?: string;
  greet?: boolean;
  history?: HistoryTurn[];
}

export interface StartArgs {
  character: CharacterPayload;
  agent?: AgentPayload;
  startedAt?: number;
}

/** voice-beta:start — `url` and `token` are what the WebRTC client needs for /api/offer. */
export type StartResult =
  | { ok: true; url: string; token: string; missing?: string[]; agent: boolean; clip: boolean }
  | Failure;

export type OkResult = { ok: true } | Failure;

/** ptt:get-state */
export interface PttState {
  mode: 'conversation' | 'ptt';
  shortcut?: { label?: string };
}

export type UiChoice = 'classic' | 'next';

/** ui:get / ui:set (electron/main.js). */
export type UiResult = { ok: true; ui: UiChoice; changed?: boolean; available?: boolean } | Failure;

/** voice-beta:get-config (only the fields shown here; keys are never sent, only whether they are set). */
export type ConfigResult =
  | { ok: true; mode: 'cloud' | 'custom'; provider: string; models: Record<string, string>; ready: boolean; missing: string[] }
  | Failure;

/** One background task (voice-beta-manager `taskSummary`). */
export interface TaskSummary {
  id: string;
  agent: string;
  goal: string;
  status: string;
  progress: string;
  question: string;
  result: string;
}

/** voice-beta:tasks { action: 'list' } */
export type TasksResult = { ok: true; tasks: TaskSummary[]; offline?: boolean } | Failure;

/** Where the to-dos live: the local store (services/local-data.js) or the signed-in account's project. */
export interface DataConfig {
  url: string | null;
  anonKey: string | null;
}

export type TokenResult = { success: true; token: string; local?: boolean } | { success: false; error?: string };

/** Channel name → [argument, result]. */
export interface InvokeMap {
  'voice-beta:status': [undefined, StatusResult];
  'voice-beta:start': [StartArgs, StartResult];
  'voice-beta:hangup': [undefined, OkResult];
  'voice-beta:leave': [undefined, OkResult];
  'ptt:get-state': [undefined, PttState];
  'voice-beta:get-config': [undefined, ConfigResult];
  'voice-beta:tasks': [{ action: 'list' }, TasksResult];
  'jarvis-cloud-supabase-config': [undefined, DataConfig];
  'jarvis-cloud-token': [undefined, TokenResult];
  'ui:get': [undefined, UiResult];
  'ui:set': [{ ui: UiChoice }, UiResult];
}

export type InvokeChannel = keyof InvokeMap;

/** Events main → this page. */
export interface EventMap {
  'voice-beta:state': { state: EngineState; error: EngineError | null };
  /** A background task changed (voice-beta-manager `_onTask`). */
  'voice-beta:task': TaskSummary;
  /** The brain's provider health changed. */
  'voice-beta:brain-health': { changed?: string; state?: string };
}

export type EventChannel = keyof EventMap;

/** What electron/preload.js exposes as `window.electronAPI` (only the parts used here). */
export interface ElectronBridge {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  send?: (channel: string, ...args: unknown[]) => void;
  on: (channel: string, callback: (...args: unknown[]) => void) => (() => void) | void;
}

declare global {
  interface Window {
    electronAPI?: ElectronBridge;
  }
}
