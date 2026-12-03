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

/** One app tool offered to the brain (services/tools). */
export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown> | object;
}

/** voice-beta-manager `_agentPayload`: everything optional. */
export interface AgentPayload {
  user_name?: string;
  greet?: boolean;
  history?: HistoryTurn[];
  tools?: AgentToolDefinition[];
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

/** One key's state as voice-beta:get-config reports it: never the key, at most its last 4 characters. */
export interface KeyState {
  set: boolean;
  hint?: string;
  source?: string | null;
}

export type KeyName = 'gemini' | 'geminiBackup' | 'anthropic' | 'groq' | 'openrouter';
export type SpeechMode = 'cloud' | 'auto' | 'offline';

/** voice-beta:get-config (keys are never sent, only whether they are set and a short hint). */
export interface VoiceConfig {
  ok: true;
  mode: 'cloud' | 'custom';
  provider: string;
  models: Record<string, string>;
  ready: boolean;
  missing: string[];
  keys?: Partial<Record<KeyName, KeyState>>;
  availableProviders?: string[];
  voice?: 'live' | 'tts';
  thinking?: string;
  stayQuiet?: boolean;
  askBeforeIrreversible?: boolean;
  speech?: SpeechMode;
  offlineEars?: 'base' | 'small';
  ollama?: { url: string; set: boolean };
  fallback?: string[];
  cloud?: { signedIn: boolean; active: boolean };
}

export type ConfigResult = VoiceConfig | Failure;

/** The fields voice-beta:save-config accepts (voice-beta-manager `saveConfig`). */
export interface ConfigPatch {
  keys?: Partial<Record<KeyName, string>>;
  provider?: string;
  ollamaUrl?: string;
  fallback?: string[];
  models?: Record<string, string>;
  mode?: 'cloud' | 'custom';
  voice?: 'live' | 'tts';
  speech?: SpeechMode;
  offlineEars?: 'base' | 'small';
  askBeforeIrreversible?: boolean;
  stayQuiet?: boolean;
}

/** Answers whose shape varies by handler: `ok` or `success`, and a message under one of several names. */
export interface Loose {
  ok?: boolean;
  success?: boolean;
  code?: string;
  message?: string;
  error?: string;
  text?: string;
  [key: string]: unknown;
}

export interface NotifySettings {
  quietHours: { enabled: boolean; start: string; end: string };
  phoneAlerts: boolean;
  hardwareAlerts: boolean;
}

export interface StartupState {
  supported: boolean;
  enabled: boolean;
  blockedBySystem?: boolean;
  dev?: boolean;
  error?: string;
}

export interface AccountState {
  configured: boolean;
  signedIn: boolean;
  email: string;
}

export interface PttFullState extends PttState {
  defaultLabel?: string;
  supported?: { shortcut?: boolean };
}

export type ScreenshotResult = { success: true; data: string; mimeType?: string; resolution?: { width: number; height: number } } | { success: false; error?: string } | Failure;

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
  'ptt:get-state': [undefined, PttFullState];
  'voice-beta:get-config': [undefined, ConfigResult];
  'voice-beta:tasks': [{ action: 'list' }, TasksResult];
  'jarvis-cloud-supabase-config': [undefined, DataConfig];
  'jarvis-cloud-token': [undefined, TokenResult];
  'ui:get': [undefined, UiResult];
  'ui:set': [{ ui: UiChoice }, UiResult];

  // App tools (services/tools)
  'memory:remember': [Record<string, unknown>, Loose];
  'memory:recall': [Record<string, unknown>, Loose];
  'memory:forget-query': [Record<string, unknown>, Loose];
  'memory:follow-up': [Record<string, unknown>, Loose];
  'voice-beta:web-search': [{ query: string }, Loose];
  'desktop-screenshot': [Record<string, unknown>, ScreenshotResult];
  'clipboard-read': [undefined, Loose];
  'clipboard-write': [{ text: string }, Loose];
  'send-notification': [{ title: string; body: string }, Loose];
  'media:play': [Record<string, unknown>, Loose];
  'media:control': [Record<string, unknown>, Loose];

  // Settings (features/settings)
  'voice-beta:save-config': [ConfigPatch, ConfigResult];
  'voice-beta:ollama-models': [{ url: string }, { ok: true; url: string; models: string[] } | Failure];
  'save-gemini-token': [string, Loose];
  'save-openrouter-token': [string, Loose];
  'ptt:set-prefs': [{ mode?: 'conversation' | 'ptt'; shortcut?: string }, Loose & { state?: PttFullState }];
  'clipboard-actions:get': [undefined, Loose & { enabled?: boolean }];
  'clipboard-actions:set': [{ enabled: boolean }, Loose & { enabled?: boolean }];
  'notify:get-settings': [undefined, NotifySettings | Failure];
  'notify:set-settings': [Partial<NotifySettings> | { quietHours: Partial<NotifySettings['quietHours']> }, { ok: boolean; error?: string; settings?: NotifySettings }];
  'startup:get-state': [undefined, StartupState];
  'startup:set-enabled': [boolean, { ok: boolean; code?: string; state?: StartupState }];
  'cloud-account:status': [undefined, AccountState | Failure];
  'cloud-account:sign-in': [{ email: string; password: string }, Loose & Partial<AccountState>];
  'cloud-account:sign-out': [undefined, Loose & Partial<AccountState>];
  'cloud-account:google': [undefined, Loose & Partial<AccountState>];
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
