/**
 * The IPC contract this interface uses, written down as types.
 *
 * Source of truth: electron/main/ipc/voice-beta-handlers.js and electron/services/voice-beta-manager.js
 * (voice-beta:*), electron/services/push-to-talk.js (ptt:*) and electron/main.js (ui:*). Every
 * channel here must also be in the preload allowlist (electron/preload.js CALLABLE);
 * `tools/check-ipc.js` keeps the two in step. Every EventMap key must be on the preload's EVENTS list.
 */
import type { GeoInvokeMap } from '../services/geo';

/** Every failed main-process answer has this shape. `code` is machine-readable, `message` may be empty. */
export interface Failure {
  ok: false;
  code?: string;
  message?: string;
  missing?: string[];
}

/** One capability's answer (electron/platform/capabilities.js). Never "Verified": that needs a recorded real run. */
export interface CapabilityAnswer {
  status:
    | 'Implemented but not manually verified'
    | 'Partially supported'
    | 'Requires permission'
    | 'Requires dependency'
    | 'Unsupported by platform'
    | 'Pending';
  reason: string;
  /** What fixes it, for 'Requires dependency' and 'Requires permission'; '' otherwise. */
  fix: string;
}

export interface PlatformCapabilities {
  ok: true;
  os: 'windows' | 'linux' | 'macos' | 'unknown';
  arch: string;
  sessionType: '' | 'x11' | 'wayland' | 'tty';
  desktop: string;
  packageKind: '' | 'appimage';
  environment: 'windows' | 'linux-x11' | 'linux-wayland-portal' | 'linux-wayland-wlroots' | 'macos' | 'unknown';
  secretsBackend: string;
  capabilities: Record<string, CapabilityAnswer>;
}

/** One system privacy permission (electron/platform/permissions.js; macOS only). */
export type OsPermissionId = 'microphone' | 'screen' | 'accessibility' | 'camera' | 'automation' | 'inputMonitoring';

/** What the system says about one permission; 'cannot-check' when apps cannot read it. */
export type OsPermissionState = 'granted' | 'denied' | 'not-determined' | 'not-granted' | 'restricted' | 'unknown' | 'cannot-check';

export interface OsPermission {
  state: OsPermissionState;
  /** The name System Settings shows. */
  label: string;
  neededFor: string;
  fix: string;
  canRead: boolean;
  canAsk: boolean;
}

/** `platform:permissions`: `applies` is false on systems without such permissions (Windows, Linux). */
export interface OsPermissions {
  ok: true;
  applies: boolean;
  permissions: Partial<Record<OsPermissionId, OsPermission>>;
}

/** A permission call that did not go through: PERMISSION_DENIED, PLATFORM_RESTRICTION, UNSUPPORTED_CAPABILITY ... */
export interface OsPermissionFailure {
  ok: false;
  code: string;
  message: string;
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
  /** Plan A4: an own character's tool limit (engine skill permission words). Missing = no limit. */
  tools?: string[];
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
  /** The chat this conversation is for: kept in main to tie its runs to that chat (memory's look back), never sent to the engine. */
  chat?: string;
}

export interface StartArgs {
  /** Left out, only the engine process is started (a warm-up): no conversation begins. */
  character?: CharacterPayload;
  agent?: AgentPayload;
  startedAt?: number;
}

/** voice-beta:start — `url` and `token` are what the WebRTC client needs for /api/offer. */
export type StartResult =
  | { ok: true; url: string; token: string; missing?: string[]; agent: boolean; clip: boolean; trimmed?: ('memory' | 'awareness')[] }
  | Failure;

export type OkResult = { ok: true } | Failure;

/** ptt:get-state */
export interface PttState {
  mode: 'conversation' | 'ptt';
  shortcut?: { label?: string };
}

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
  imageModel?: string;
  speechLanguages?: string[];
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
  /** Settings > Safety > Approvals (engine approval.py): full trust (default) or ask first. */
  approvals?: ApprovalsMode;
  speech?: SpeechMode;
  offlineEars?: 'base' | 'small';
  ollama?: { url: string; set: boolean };
  fallback?: string[];
  cloud?: { signedIn: boolean; active: boolean };
  /** The chosen assistant character (null = never chosen: Jarvis). */
  characterId?: string | null;
  /** Roamies plan R9: Lite mode (chat, reminders, memory, web search only). Off by default. */
  lite?: boolean;
  /** R9: Lite mode is suggested for a local model below this many billion parameters (a first value, 8). */
  liteSuggestB?: number;
  /** R10: can the local server's models see images? 'unset' = as before. */
  localVision?: Partial<Record<'ollama', LocalVision>>;
  /** R11: replace a retired model with the nearest one of the same provider and kind. Off by default. */
  replaceRetired?: boolean;
  /** R16: show today's and this month's token use on Home. Off by default. */
  tokensOnHome?: boolean;
  /** Plan I10: the spare brain tried first for planning and research work ('' = none, the default). */
  strongBrain?: string;
  /** Plan I10: a meeting summary is written by the local brain first. Off by default. */
  summaryLocal?: boolean;
  /** Plan I11: sound files, tables, workbooks and slides attached in the chat box are read. Off by default. */
  attachedFiles?: boolean;
  /** Screen control (QA-INV-06): the brain's screen hands. aim 'claude' = on, 'off' = off (the default); chosen = the user saved a choice. */
  screen?: { aim: 'off' | 'claude' | 'uitars'; chosen?: boolean };
  /** Roamies plan R4: "Show me how" guided walkthrough (engine walkthrough.py). Off by default. */
  walkthrough?: boolean;
  /** Free drawing on the screen (engine draw.py, brain tool draw_on_screen). Off by default. */
  drawOnScreen?: boolean;
  /** Pointer preview (FREEFALL_AUDIT.md F15): the overlay's pointer goes to a click's target while it is asked or checked. Off by default. */
  pointerPreview?: boolean;
  /** Numbered control table (FREEFALL_AUDIT.md F11, engine element_table.py): a numbered list of controls with each screenshot; click by number. Off by default. */
  elementTable?: boolean;
  /** Plain-text screen lane (FREEFALL_AUDIT.md F17, engine vision/text_lane.py): a local Ollama brain works the window by numbered controls, one command per line. Off by default. */
  textLane?: boolean;
  /** List and switch windows only (engine windows_tools.py switch_tools), also while screen control is off. Off by default. */
  windowSwitch?: boolean;
  /** Freefall F16 Live mode (engine live_eye.py, voice-beta/live.js). Off by default; on only with liveConsent. */
  liveMode?: boolean;
  /** The version of the Live consent screen the user agreed to (0 = not yet). */
  liveConsent?: number;
  /** The per-hour cost of Live mode, an estimate from list prices; null = no price, Live is not offered. */
  liveEstimate?: LiveEstimate | null;
  /** Is a Live session running now (main's last word from the engine)? Read when Settings opens. */
  liveRunning?: boolean;
}

export type LocalVision = 'unset' | 'yes' | 'no';

/** Roamies plan R16: one period's use from the usage log (electron/services/usage-log.js). */
export interface TokenPeriod {
  calls: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  /** null = the provider gave no cost for these calls. */
  costUsd: number | null;
  /** Calls whose cost the provider gave (fewer than `calls` = the cost is only part of the use). */
  costKnownCalls: number;
}

/** voice-beta:token-use */
export type TokenUseResult =
  | { ok: true; show: false; reason: 'off' | 'local' }
  | { ok: true; show: true; provider: string; today: TokenPeriod; month: TokenPeriod }
  | Failure;

export type ConfigResult = VoiceConfig | Failure;

/** The fields voice-beta:save-config accepts (voice-beta-manager `saveConfig`). */
/** Full trust: no on-screen questions of Jarvis's own; the never list and the after-outside-text questions stay. */
export type ApprovalsMode = 'full-trust' | 'ask';

export interface ConfigPatch {
  imageModel?: string;
  speechLanguages?: string[];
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
  /** Settings > Safety > Approvals (engine approval.py): full trust (default) or ask first. */
  approvals?: ApprovalsMode;
  stayQuiet?: boolean;
  thinking?: 'low' | 'medium' | 'high';
  characterId?: string | null;
  /** Roamies plan R9 / R10 / R11 / R16 (see VoiceConfig). */
  lite?: boolean;
  liteSuggestB?: number;
  localVision?: Partial<Record<'ollama', LocalVision>>;
  replaceRetired?: boolean;
  tokensOnHome?: boolean;
  /** Plan I10 (see VoiceConfig). */
  strongBrain?: string;
  summaryLocal?: boolean;
  /** Plan I11 (see VoiceConfig). */
  attachedFiles?: boolean;
  /** Screen control (QA-INV-06, see VoiceConfig): 'claude' turns it on, 'off' turns it off. */
  screen?: 'off' | 'claude';
  /** Roamies plan R4 (see VoiceConfig). */
  walkthrough?: boolean;
  /** Free drawing on the screen (see VoiceConfig). */
  drawOnScreen?: boolean;
  /** Pointer preview (see VoiceConfig). */
  pointerPreview?: boolean;
  /** Numbered control table (see VoiceConfig). */
  elementTable?: boolean;
  /** Plain-text screen lane (see VoiceConfig). */
  textLane?: boolean;
  /** List and switch windows only (see VoiceConfig). */
  windowSwitch?: boolean;
  /** Freefall F16 Live mode (see VoiceConfig). liveMode true needs liveConsent saved first or in the same patch. */
  liveMode?: boolean;
  liveConsent?: number;
}

/** Freefall F16: one hour of Live mode in US dollars, an ESTIMATE (voice-beta/live.js liveEstimate). */
export interface LiveEstimate {
  estimate: true;
  currency: 'USD';
  model: string;
  /** A screen that stays still (one frame a minute). */
  low: number;
  /** A screen that changes all the time (a frame every frameGapSecs). */
  high: number;
  /** '' = the list prices were not checked against the price page yet. */
  asOf: string;
  frameGapSecs: number;
}

/** Freefall F16: voice-beta:live's answer. Codes: local_only, off, no_session, engine, and the engine's (cloud, no_key, no_screen, ptt …). */
export interface LiveResult {
  ok: boolean;
  on: boolean;
  code?: string;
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

/** Quiet hours learned from the user's own message times (electron/services/sleep-inference.js). */
export type LearnedQuiet =
  | { ok: true; start: string; end: string; nights: number; days: number; current: NotifySettings['quietHours'] | null; driftMinutes: number | null; matches: boolean }
  | { ok: false; reason: string; nights?: number; days?: number; error?: string };

/** Per-tool calls, failures and time over the last days (electron/services/tool-stats.js). */
export interface ToolStatsSummary {
  ok: true;
  days: number;
  calls: number;
  errors: number;
  tools: { name: string; calls: number; errors: number; okRate: number; avgMs: number | null }[];
  /** The last turns that used a tool, newest first, with every execution attempt on its own (R3-AI-7). */
  runs?: ToolRunRecord[];
}

/** How one execution attempt ended (engine agent_runs.py). */
export type ToolAttemptStatus = 'ok' | 'failed' | 'refused' | 'held' | 'cancelled' | 'interrupted' | 'unfinished';

/** One turn's execution attempts: names, times and how each ended. Never arguments or results. */
export interface ToolRunRecord {
  at: number;
  mode: string;
  status: string;
  /** Attempts past the cap: counted, not listed. */
  dropped: number;
  attempts: { n: number; tool: string; at: number; ms: number | null; status: ToolAttemptStatus; kind: string }[];
}

/** How often the user had to say something again (electron/services/heard.js). */
export interface HeardSummary {
  ok: true;
  days: number;
  turns: number;
  repeats: number;
  rate: number;
  bySource: Record<'voice' | 'typed', { turns: number; repeats: number; rate: number }>;
  samples: { text: string; source: 'voice' | 'typed'; similarity: number; at: number }[];
}

export interface StartupState {
  supported: boolean;
  enabled: boolean;
  blockedBySystem?: boolean;
  dev?: boolean;
  error?: string;
}

/** keys:store-status: the key store's own state; file names only, never a value. */
export interface KeyStoreStatus {
  ok: true;
  available: boolean;
  /** false on Linux with no keyring (Chromium's fixed-password store): secrets are refused. */
  protected: boolean;
  backend: string;
  /** Files holding a secret that were written without a keyring (they still open). */
  weakFiles: string[];
  /** Files whose keys are kept in memory only, until the app closes. */
  sessionOnlyFiles: string[];
}

/** Plan R6 teach by showing (electron/services/teach/recorder.js `state`). */
export interface TeachState {
  enabled: boolean;
  /** This system can record (Windows: the overlay sign and the input hooks). */
  available: boolean;
  recording: { startedAt: number; steps: number; ready: boolean } | null;
  drafts: { id: string; startedAt: number; endedAt: number; steps: number }[];
  limits: { maxMinutes: number; maxDrafts: number };
}

/** One recorded step as the draft shows it (electron/services/teach/draft.js draftView): never the typed text. */
export interface TeachStep {
  index: number;
  kind: 'click' | 'type' | 'key' | 'shortcut';
  app: string;
  window: string;
  name: string;
  role: string;
  risk: 'low' | 'medium' | 'high';
  /** What injection-scan found in the window title or control name (the step must go before saving). */
  flags: string[];
  button?: 'left' | 'right' | 'middle';
  double?: boolean;
  password?: boolean;
  chars?: number;
  dropped?: number;
  keys?: string;
  repeat?: number;
}

export interface TeachDraft {
  ok: true;
  id: string;
  startedAt: number;
  endedAt: number;
  steps: TeachStep[];
  notes: { own: number; private: number; password: number; dropped: number; over: number };
}

export interface TeachApproval {
  id: string;
  name: string;
  description?: string;
  whenToUse?: string;
  steps?: { index: number; keep?: boolean; keepText?: boolean }[];
}

/** Plan R13: the switch, and which of the five commands this version can run. */
export interface CliCommandsState {
  enabled: boolean;
  /** The installed program's full path (packaged builds); null in development. */
  program?: string | null;
  commands: { name: 'talk' | 'ask' | 'area' | 'show' | 'stop'; flag: string; available: boolean }[];
}

export interface AccountState {
  configured: boolean;
  signedIn: boolean;
  email: string;
  /** false while signed in with a session this run could not write to disk (remediation S02). */
  sessionSaved?: boolean;
  /** The key store's code for it (secure_storage_unprotected, secure_storage_unavailable, write_failed, ...). */
  sessionCode?: string;
}

export interface PttFullState extends PttState {
  defaultLabel?: string;
  supported?: { shortcut?: boolean };
}

export type ScreenshotResult = { success: true; data: string; mimeType?: string; resolution?: { width: number; height: number }; note?: string; screens?: { number: number; primary: boolean; width: number; height: number }[] } | { success: false; error?: string; code?: 'LOCKED' | 'PRIVATE_WINDOW' | 'NO_SUCH_SCREEN' } | Failure;

export interface TaskStep {
  text: string;
  status: string;
}

/** One background task (voice-beta-manager `taskSummary`). */
export interface TaskSummary {
  id: string;
  agent: string;
  goal: string;
  status: string;
  progress: string;
  question: string;
  result: string;
  reason?: string;
  priority?: 'low' | 'normal' | 'high';
  rounds?: number | null;
  maxRounds?: number | null;
  minutes?: number | null;
  steps?: TaskStep[];
  /** Phase G (jarvis_voice/tasks/coordinator.py, roles.py); each only when the engine sent one. */
  role?: TaskRole;
  workspaceId?: string;
  dependsOn?: string[];
  /** Why it is not going on now: a task it waits for, or a workspace / tab another one holds. */
  waiting?: string;
  /** What it holds now: `workspace:<id|active>` or `tab:<id|active>`. */
  locks?: string[];
  /** Status changes, oldest first; `at` in seconds since the epoch. */
  history?: TaskHistoryItem[];
}

export type TaskRole = 'research' | 'browser' | 'map' | 'coding' | 'file' | 'monitoring';
export interface TaskHistoryItem {
  at: number | null;
  from: string;
  to: string;
  reason: string;
}

/** workspaces:tasks — an engine task linked to a workspace (workspace_tasks) with its last checkpoint. */
export interface WorkspaceTaskLink {
  id: string;
  engineTaskId: string | null;
  workspaceId: string;
  title: string;
  role: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  checkpoint: { done: number; total: number; step: number; text: string; stepStatus: string; status: string; at: number } | null;
}

/** voice-beta:tasks { action: 'list' } */
export type TasksResult = { ok: true; tasks: TaskSummary[]; offline?: boolean } | Failure;

/** voice-beta:tasks commands on one task (VoiceBetaManager.tasksCommand). */
export type TaskCommand = { action: 'pause' | 'resume' | 'cancel'; id: string } | { action: 'steer'; id: string; note: string };
export type TaskCommandResult = { ok: boolean; task?: TaskSummary | null; message?: string; code?: string };

// ── Face Lock (electron/main/ipc/facelock-handlers.js, services/facelock-manager.js) ──

/** facelock:status — never the PIN or the face prints. */
export interface FaceLockStatusRaw {
  supported?: boolean;
  enabled?: boolean;
  locked?: boolean;
  templateCount?: number;
  enrolledAt?: number;
  attemptsLeft?: number;
  maxAttempts?: number;
  lockoutMs?: number;
  pinLength?: number;
}

export interface FaceLockReply {
  ok: boolean;
  reason?: string;
  ticket?: string;
  status?: FaceLockStatusRaw;
}

// ── People and identity (electron/main/ipc/identity-handlers.js, services/identity/service.js) ──

export type IdentityRole = 'owner' | 'admin' | 'trusted' | 'family' | 'custom' | 'guest';
export type IdentityEffect = 'allow' | 'confirm' | 'prove' | 'deny';
export type IdentityModality = 'face' | 'voice' | 'memory';
export type IdentityStateName = 'unknown' | 'candidate' | 'ambiguous' | 'recognized' | 'authentication_required' | 'authenticated';

/** Who Jarvis is dealing with now (fusion.js). Ids and words only: never a score or a print. */
export interface IdentityStateRaw {
  state?: IdentityStateName;
  profileId?: string | null;
  name?: string;
  role?: IdentityRole | '';
  authenticated?: boolean;
  proofUntil?: number;
  /** How the proof was made: 'pin', or 'os' for the system's own prompt. Empty when there is none. */
  proofMethod?: string;
  conflict?: boolean;
  /** `session`: a proof ran out by time and the person is still recognised from it (never proven). */
  basis?: 'none' | 'face' | 'voice' | 'proof' | 'session';
  speaker?: { verdict?: string; profileId?: string | null } | null;
  present?: string[];
  faceCount?: number;
  unknownFaces?: number;
  camera?: boolean;
  microphone?: boolean;
}

/** identity:status */
export interface IdentityStatusRaw {
  supported?: boolean;
  available?: boolean;
  reason?: string;
  enabled?: boolean;
  hasOwner?: boolean;
  biometrics?: boolean;
  policyMode?: 'log' | 'enforce';
  /** "Each person has their own memory" is on. Off (the start): memory is the account's, as before. */
  personMemory?: boolean;
  consentTextVersion?: string;
  pinLength?: number;
  /** Proof by the system's own prompt, as last known. `identity:os-proof-status` asks the system. */
  osProof?: IdentityOsProofRaw;
  /** Who Jarvis is dealing with at the keyboard and screen (the typed side). */
  state?: IdentityStateRaw;
  /** Who is speaking (the spoken side), as the main process judges spoken requests. */
  heard?: IdentityHeardRaw;
  /** An enabled person with face consent and usable face samples exists. */
  faceReady?: boolean | number;
  /** An enabled person with voice consent and usable voice samples exists. */
  voiceReady?: boolean | number;
  /** "Use the camera to see who is here": kept by the main process with the People set of this local account. */
  watch?: { camera?: boolean; everySec?: number };
  /** '' or `cannot_open`: People was on but its store cannot be opened now. */
  fault?: string;
  /** The keys that open People's sealed records are lost: only `identity:reset` helps. */
  keysLost?: boolean;
}

/** The spoken side of who Jarvis is dealing with. */
export interface IdentityHeardRaw {
  state?: IdentityStateName;
  name?: string;
  conflict?: boolean;
  basis?: string;
}

/**
 * Proof by the system's own prompt (Windows Hello, Touch ID): a second way to prove the Owner, off by default.
 * `supported`: this system has such a prompt in Jarvis. `available`: the system said it can be used now.
 * `reason` when it is not available: not_offered (this system), not_checked (not asked yet), not_set_up,
 * no_device, policy, busy, not_ready, timeout, error.
 */
export interface IdentityOsProofRaw {
  supported?: boolean;
  available?: boolean;
  on?: boolean;
  reason?: string;
}

/** One person, as the page sees them: no print, no PIN. */
export interface IdentityProfileRaw {
  id?: string;
  name?: string;
  nickname?: string;
  relationship?: string;
  role?: IdentityRole;
  language?: string;
  style?: string;
  enabled?: boolean;
  createdAt?: number;
  updatedAt?: number;
  /** This person's own choice: their memory may be used while other people are around. Off at first. */
  privateWithOthers?: boolean;
  consent?: Partial<Record<IdentityModality, { granted?: boolean; at?: number; textVersion?: string }>>;
  faceSamples?: number;
  voiceSamples?: number;
  hasPin?: boolean;
  overrides?: Record<string, IdentityEffect>;
  permissions?: Record<string, IdentityEffect>;
  /** Per action: the effect above holds only after a proof. */
  needsProof?: Record<string, boolean>;
  /** Per kind: the person agreed to an older consent wording, so they are asked again. */
  consentOutdated?: Partial<Record<IdentityModality, boolean>>;
  /** Shown to someone not proven: only id, name, role, enabled and hasPin are filled. */
  reduced?: boolean;
}

/** identity:memory-info: counts and the paused state of one person's memory, never a word of it. */
export interface IdentityMemoryInfoRaw {
  profileId?: string;
  /** False for the Owner, whose memory is the app's existing one; true for a folder of the person's own. */
  ownStore?: boolean;
  /** The person agreed to "memory". */
  consent?: boolean;
  /** Something is kept for this person. */
  kept?: boolean;
  paused?: boolean;
  memories?: number;
  conversations?: number;
  turns?: number;
  notes?: number;
}

export interface IdentityReply {
  ok: boolean;
  reason?: string;
  status?: IdentityStatusRaw;
  profile?: IdentityProfileRaw;
  state?: IdentityStateRaw;
  attemptsLeft?: number;
  lockoutMs?: number;
}

/** identity:voice-sample / voice-finish. `reason` also: too_short, too_quiet, too_loud, no_print, no_model, engine_off, incoherent, more_samples, enough_samples, no_samples. */
export interface IdentityVoiceReply extends IdentityReply {
  samples?: number;
  needed?: number;
  quality?: { secs: number; speechSecs: number; levelDb: number; clipped: boolean };
}

export interface IdentityProfilesReply {
  ok: boolean;
  reason?: string;
  profiles?: IdentityProfileRaw[];
  roles?: IdentityRole[];
  actions?: string[];
  effects?: IdentityEffect[];
}

export interface IdentityEvent {
  type: 'state' | 'changed';
  status?: IdentityStatusRaw;
}

export interface FaceLockEvent {
  type: 'locked' | 'unlocked' | 'changed';
  reason?: string;
  status?: FaceLockStatusRaw;
}

// ── Approvals (voice-beta-manager _onApprove, services/approval-requests.js) ──

export interface ApprovalAsk {
  id: string;
  summary: string;
  detail?: string;
  timeoutSecs?: number;
}

// ── Jarvis status (voice-beta:usage, sidecars:status, notify:recent, phone:*, security:recent) ──

export interface ProviderHealth {
  state?: string;
  avg_latency_ms?: number;
  latency_ms?: number;
  calls?: number;
  fail?: number;
  last_error?: string;
  retry_in?: number;
  last_ts?: number | string;
}

export interface BrainHealth {
  providers?: Record<string, ProviderHealth>;
  [key: string]: unknown;
}

/**
 * One sum of the engine's usage log (jarvis_voice/usage.py `totals`). `cost_usd` is what the providers
 * themselves reported; `est_cost_usd` is an ESTIMATE from list prices for the calls with no reported
 * cost (plan I4); the two never overlap. Both stay null (never 0) while nothing is known.
 */
export interface UsageBucket {
  calls?: number;
  ok?: number;
  input_tokens?: number;
  output_tokens?: number;
  /** Tokens the provider served from its prompt cache (counted apart from input_tokens). */
  cache_read_tokens?: number;
  cost_usd?: number | null;
  est_cost_usd?: number | null;
  /** Calls with neither a reported cost nor a list price. */
  unpriced_calls?: number;
}

export interface UsageTotals extends UsageBucket {
  by_provider?: Record<string, UsageBucket>;
  /** Keyed "provider:model"; each entry also names both. */
  by_model?: Record<string, UsageBucket & { provider?: string; model?: string }>;
  /** Keyed by kind of work: voice_turn, work, background_task, research, summary, brief, ... */
  by_kind?: Record<string, UsageBucket>;
  /** The newest conversation turn: which brain answered (rung 0 = the main brain, 1.. = a spare). */
  last_turn?: { ts?: number; provider?: string; model?: string; kind?: string; ok?: boolean; rung?: number | null } | null;
  /** The date of the list prices behind est_cost_usd (YYYY-MM-DD). */
  prices_as_of?: string;
}

export type UsageResult = { ok: true; usage?: UsageTotals; health?: BrainHealth } | Failure;

/** One self-check line (electron/services/doctor.js). `code` picks the sentence; `data` fills it. */
export interface DoctorCheck {
  id:
    | 'key' | 'microphone' | 'wake_word' | 'engine' | 'database' | 'disk' | 'skills' | 'tools' | 'network' | 'phone_cert' | 'clock' | 'last_crash'
    | 'engine_answers' | 'runtimes' | 'speech_models'
    | 'brain' | 'brain_fallback'
    | 'settings_files' | 'secret_store' | 'people' | 'routines' | 'reminders' | 'connectors'
    | 'emergency_stop' | 'sign_in' | 'face_lock' | 'local_only' | 'update_key'
    | 'startup' | 'notifications' | 'logs' | 'problems' | 'licenses';
  status: 'ok' | 'warn' | 'fail' | 'skip';
  code: string;
  data?: Record<string, number | string>;
}

export interface SidecarStatus {
  name?: string;
  state?: string;
  restarts?: number;
  since?: number | string;
  lastError?: string;
}

/** Ctrl+Alt+Esc, the app's one emergency stop (electron/services/emergency-stop.js `status()`). */
export interface EmergencyStopStatus {
  shortcut: { accelerator: string; wanted: boolean; registered: boolean; conflict: boolean; message: string; holders: string[] };
  lastStop: { at: number; reason: string; failed: string[] } | null;
}

/** Settings → Interface → Cockpit link (main: services/cockpit-link). The link's code is never in it. */
export interface CockpitLinkStatus {
  ok: true;
  on: boolean;
  running: boolean;
  /** How many cockpits are connected now. */
  connected: number;
  port: number;
  error: string;
}

/** Settings → Interface → Interface style (main: services/cockpit-ui). */
export interface CockpitUiStatus {
  ok: true;
  /** The cockpit is the chosen interface. */
  on: boolean;
  /** This build has the cockpit in it, and this session can show it (see `reason`), now or after a restart (`needsRestart`). */
  available: boolean;
  showing: boolean;
  error: string;
  /** Why this run cannot show it: 'wayland' (Linux, a Wayland client), 'no-session'; '' when it can. */
  reason?: string;
  /** Linux on Wayland: it is chosen, and opens once the app has started again (as an X11 client). */
  needsRestart?: boolean;
  /** The desktop is COSMIC: the cockpit adds its keys to COSMIC's custom shortcuts. */
  cosmic?: boolean;
  /** Only in the answer to `cockpit-ui:set`: this choice needs a restart. */
  restart?: boolean;
}

export interface RecentNotification {
  title?: string;
  body?: string;
  status?: string;
  urgent?: boolean;
  ts?: number | string;
}

/** One memory note kept as a file (file-memory:list). */
export interface MemoryFile {
  path: string;
  name: string;
  description?: string;
  type?: string;
  updatedAt: number;
  size: number;
  image?: string;
}

/** One picture memory (visual-memory:photos). `rel` is what thumb / open / forget take. */
export interface PhotoMemory {
  path: string;
  rel: string;
  image: string;
  title: string;
  description?: string;
  updatedAt: number;
  createdAt: number;
  missing: boolean;
}

export interface PhotoOpen {
  ok: true;
  path: string;
  title: string;
  description?: string;
  body: string;
  dataUrl: string;
  missing: boolean;
}

type TextFailure = { ok: false; reason?: string; text?: string; code?: string };

/** Gesture control (electron/services/gesture-control.js `getState`). */
export interface GestureState {
  phase: 'off' | 'starting' | 'running' | string;
  prefs: { reach: 'small' | 'medium' | 'large'; naturalScroll: boolean };
  error: string;
  delegate: string;
}

/** What the gesture window is told when it opens (`gesture:hud-init`): null for any other window. */
export interface GestureHudInit {
  prefs: GestureState['prefs'];
  /** Width / height of the controlled screen. */
  aspect: number;
  /** Where the pointer is on it, 0–1. */
  cursor: { x: number; y: number };
}

/** Main process to the gesture window (`gesture:to-hud`). */
export type GestureHudMessage = { t: 'cursor'; x: number; y: number; aspect: number } | { t: 'prefs'; prefs: GestureState['prefs'] } | { t: 'yield' };

/** One reminder the engine has set (electron/services/voice-reminders.js; read only). */
export interface Reminder {
  id: string;
  cron: string;
  prompt: string;
  recurring: boolean;
  createdAt: number;
  /** Plan R5: carried on by the app after the harness's 7 days; removed only in Settings. */
  kept?: boolean;
}

/** phone-link:info: where the phone app lives, and its code to scan. */
export interface PhoneLinkInfo {
  signedIn: boolean;
  urls: string[];
  hosted?: boolean;
  qr: string;
  /** UI-04: is the page for phones on this Wi-Fi running (it starts only on the user's button)? */
  lanRunning?: boolean;
}

export interface PhoneDevice {
  id: string;
  name?: string;
  label?: string;
  addedAt?: number | string;
  lastSeenAt?: number | string;
}

// ── Trusted devices (S03 / S04, docs/DEVICE_PROTOCOL.md; electron/services/devices) ──
export type DevicePermission = 'talk' | 'progress' | 'send_photo' | 'approve' | 'settings' | 'computer';

/** One enrolled phone (devices:list). */
export interface TrustedDevice {
  deviceId: string;
  name: string;
  platform: string;
  permissions: DevicePermission[];
  createdAt: number;
  lastSeen: number;
  revoked: boolean;
  /** It has a live session now. */
  live: boolean;
}

/** A phone waiting for the user to compare its code on this PC. */
export interface PendingEnrolment {
  deviceId: string;
  name: string;
  platform: string;
  code: string;
  expiresAt: number;
  /** It is already enrolled: confirming replaces its key. */
  replaces: boolean;
}

export interface DeviceList {
  ok: true;
  devices: TrustedDevice[];
  pending: PendingEnrolment | null;
  /** This PC has protected storage for secrets (enrolment is refused without it). */
  protected: boolean;
  /** The saved list could be read. */
  readable: boolean;
  permissions: DevicePermission[];
}

export type DeviceFailure = { ok: false; code: string; deviceId?: string; kind?: string; counter?: number; revokedForNow?: boolean };

/** devices:verify: the request passed the gate (or was answered there: approve). */
export type DeviceVerified =
  | { ok: true; deviceId: string; kind: 'session'; body: Record<string, unknown>; permissions: DevicePermission[]; session: { id: string; expiresAt: number } }
  | { ok: true; deviceId: string; kind: 'approve'; approvalId: string; answer: { ok: boolean; code: string } }
  | { ok: true; deviceId: string; kind: 'offer' | 'ice' | 'hangup' | 'chat' | 'character'; body: Record<string, unknown>; permissions: DevicePermission[] }
  | { ok: true; deviceId: string; kind: 'todo' | 'note'; permissions: DevicePermission[]; change: DeviceDataChange };

/** One change to the to-dos or notes that a linked phone asked for (devices:verify, kinds todo and note). */
export type DeviceDataChange =
  | { kind: 'todo'; reqId: string; op: 'add'; title: string }
  | { kind: 'todo'; reqId: string; op: 'done'; id: string; done: boolean }
  | { kind: 'note'; reqId: string; op: 'save'; id?: string; title: string; body: string }
  | { kind: 'note'; reqId: string; op: 'delete'; id: string };

export type SecurityEntry = { kind?: string; ts?: number | string; [key: string]: unknown };

// ── Info panel window (electron/main.js open-info-panel / get-info-panel-data) ──

export interface InfoPanelData {
  panelId: string;
  title?: string;
  content?: string;
  theme?: string;
  updatedAt?: number;
  [key: string]: unknown;
}

/** Where the to-dos live: the local store (services/local-data.js) or the signed-in account's project. */
export interface DataConfig {
  url: string | null;
  anonKey: string | null;
}

// ── Memory page (electron/main/ipc/memory-handlers.js, services/memory/service.js) ──

export type MemorySource = 'user_said' | 'inferred' | 'imported' | 'tool' | 'legacy';
export type MemoryStatus = 'candidate' | 'active' | 'superseded' | 'retracted';

/** One row of `memories` as memory:list returns it (snake_case, straight from SQLite). */
export interface MemoryRow {
  id: number;
  uid: string;
  type: string;
  text_original: string;
  text_en?: string;
  origin: string;
  source?: MemorySource | null;
  confidence: number;
  status: MemoryStatus;
  pinned: number | boolean;
  scope?: string;
  sensitivity?: string;
  triggers?: string[];
  mentioned_at?: number;
  recorded_at?: number;
  updated_at?: number;
  superseded_by?: number | null;
  evidence_count?: number;
}

/** One memory_events row (the audit trail). */
export interface MemoryEvent {
  id: number;
  ts: number;
  actor: string;
  op: string;
  before?: string | null;
  after?: string | null;
  cause?: string | null;
}

export interface MemoryEvidence {
  id: number;
  quote?: string;
  turn_text?: string | null;
  turn_ts?: number | null;
  turn_speaker?: string | null;
  created_at?: number;
}

/** One item of memory:recall (services/memory/search.js). */
export interface RecallItem {
  kind: 'memory' | 'turn' | 'episode';
  id: number;
  type?: string;
  text: string;
  source?: MemorySource;
  origin?: string;
  status?: MemoryStatus;
  pinned?: boolean;
  confidence?: number;
  when?: number;
  tentative?: boolean;
  past?: boolean;
}

export interface EmbeddingStatus {
  enabled: boolean;
  state: 'off' | 'ready' | 'indexing' | 'down' | 'model_missing' | string;
  model: string;
  indexed: number;
  total: number;
  lastError?: string;
  lastIndexedAt?: number | null;
  nextTryAt?: number | null;
}

export interface MemoryStatusOn {
  ok: true;
  enabled: true;
  ready: true;
  recovery?: MemoryRecovery;
  paused: boolean;
  stats: { memories: number; candidates: number; pinned: number; sessions: number; turns: number; openIntentions: number };
  pinned: { count: number; chars: number; max: number; maxChars: number };
  embeddings: EmbeddingStatus;
  folder?: string;
  /** The background digest: spend this month (from token counts where the provider gave them) and the limit. */
  digest?: { enabled: boolean; hasModel: boolean; spentThisMonthUsd: number; monthlyCapUsd: number };
  /** Plan D4: suggestions after a multi-step task (off by default) and how many drafts wait. */
  review?: { enabled: boolean; drafts: number };
  /** Plan I1: the conversation brain starts a talk with the pinned items, open promises and last talk (off by default). */
  stateCard?: { enabled: boolean };
  /** Plan I2: the brain is told what a save replaced or may conflict with, can correct a memory, and its own unmatched notes are marked unconfirmed (off by default). */
  corrections?: { enabled: boolean };
}

/** Plan D4: what the look back after a task suggested; nothing is saved until the user approves. */
export type ReviewDraft =
  | { id: string; kind: 'memory'; at: number; quote: string; outside: boolean; text: string }
  | { id: string; kind: 'skill'; at: number; quote: string; outside: boolean; name: string; description: string; whenToUse: string; steps: string };

/** Plan R3: one commitment as commitments:list gives it (electron/services/memory/commitments.js). */
export interface Commitment {
  id: number;
  /** The row's own key: Done, Change time and Forget send it with the id (ids repeat across people's memories). */
  uid: string;
  what: string;
  whatEn: string;
  whoFor: string;
  /** null: no time was said. */
  dueTs: number | null;
  due: boolean;
  /** The one nudge already went out (or the brain already raised it). */
  nudged: boolean;
  /** 'digest' noticed in a chat, 'voice' the brain's follow-up tool, 'user' typed by the user. */
  by: string;
  quote: string;
  createdAt: number | null;
  /** Which chat (its title, may be empty) and which day it was said. */
  from: { chat: string; channel: string; day: number | null };
}
/** commitments:* refusals: the switch is off, Face Lock, or the memory scope's sentence. */
export type CommitmentRefusal = { ok: false; code?: string; reason?: string; message?: string; error?: string };

/** memory:* answers when memory is off: `{ ok:false, enabled:false, reason }`. */
export interface MemoryOff {
  ok: false;
  enabled?: false;
  reason?: string;
  error?: string;
  message?: string;
}

export type MemoryStatusResult = MemoryStatusOn | { ok: true; enabled: false; ready: false; reason?: string; recovery?: MemoryRecovery } | MemoryOff | Failure;

/** PS-03: a damaged memory file was moved aside at this start (electron/services/memory/service.js). */
export interface MemoryRecovery {
  at: number;
  cause: 'corrupt' | 'open_failed';
  movedTo: string;
  /** The backup put in its place; null: none was usable, memory started empty. */
  restoredFrom: string | null;
  restoredAt: number | null;
}

export type LegalDoc = 'privacy' | 'terms' | 'eula';

export interface DataEraseInfo {
  ok: true;
  targets: { kind: 'dir' | 'contents' | 'harness-reminders' | 'file' | 'data-entries'; path: string }[];
  token: string;
  lastErase: { at: number; left: string[] } | null;
}

// ── Skills page (electron/main/ipc/skills-handlers.js, services/skills/library.js) ──

export type SkillPermission = 'read_files' | 'write_files' | 'shell' | 'web' | 'screen' | 'memory' | 'messages' | 'devices' | 'none';
export type SkillPlatform = 'win32' | 'darwin' | 'linux';

export interface SkillRequires {
  app?: string;
  platforms?: SkillPlatform[];
  /** Programs that must be on PATH, like git or ffmpeg. */
  programs?: string[];
  /** Key names that must be set, like OPENAI_API_KEY. */
  keys?: string[];
}

/** One skill as skills-get-all lists it. */
export interface SkillSummary {
  name: string;
  description: string;
  whenToUse?: string;
  enabled: boolean;
  usable: boolean;
  problems: string[];
  warnings?: string[];
  version?: string;
  permissions?: SkillPermission[];
  permissionsDeclared?: boolean;
  needsConfirmation?: boolean;
  requires?: SkillRequires;
  /** Plan D4: an earlier version is kept, so the last change can be undone. */
  hasPrevious?: boolean;
  /** Plan R14: set for a skill installed from the web (untrusted). */
  origin?: { kind: 'web'; url: string; installedAt: number } | null;
}

/** Plan R14: what skills-install-preview found in a downloaded SKILL.md. */
export interface SkillInstallPreview {
  name: string;
  description: string;
  whenToUse: string;
  version: string;
  permissions: SkillPermission[];
  permissionsDeclared: boolean;
  needsConfirmation: boolean;
  requires: SkillRequires;
  problems: string[];
  /** Front matter keys that are not installed (hooks, allowed-tools, model ...). */
  dropped: string[];
  /** injection-scan rules that matched: 'override' | 'exfiltration' | 'invisible'. */
  flags: { rule: string; sample: string }[];
  /** Codes that block the install. */
  refusals: string[];
  exists: boolean;
  source: string;
  sha256: string;
  bytes: number;
  bodyPreview: string;
  bodyChars: number;
}

export interface SkillContent {
  success: true;
  content: string;
  metadata: { name: string; description: string; whenToUse?: string; version?: string; permissions?: SkillPermission[]; requires?: SkillRequires };
  files?: unknown[];
  enabled: boolean;
  usable: boolean;
  problems: string[];
  warnings?: string[];
  version?: string;
  permissions?: SkillPermission[];
  needsConfirmation?: boolean;
  requires?: SkillRequires;
  hasPrevious?: boolean;
}

export interface SkillSaveArgs {
  name: string;
  description: string;
  whenToUse: string;
  content: string;
  originalName?: string;
  version?: string;
  permissions?: SkillPermission[];
  requires?: { app?: string; platforms?: SkillPlatform[] };
}

export type SkillError = { success?: false; error: string; cancelled?: boolean };

// ── Chat history (electron/services/chat-store.js) ──

/** One message as the app's chat file keeps it. */
export interface StoredMessage {
  id?: string;
  role?: string;
  text?: string;
  timestamp?: number;
  source?: string;
  [key: string]: unknown;
}

export interface StoredChat {
  id: string;
  title?: string;
  messages?: StoredMessage[];
  [key: string]: unknown;
}

// ── Visual Hub (voice-beta-manager visualRun / _onVisual) ──

export interface VisualRunArgs {
  run: string;
  kind: 'page' | 'meeting';
  system: string;
  prompt: string;
}

/** voice-beta:visual events: started → delta… → done. */
export interface VisualEvent {
  run: string;
  kind: 'started' | 'delta' | 'done';
  text?: string;
  warm?: boolean;
  status?: 'done' | 'failed' | 'stopped';
  error?: string;
  detail?: string;
  truncated?: boolean;
  outputTokens?: number;
  ms?: number;
}

// ── Your world (world-feed-handlers.js, voice-beta-manager worldRun / _onWorld) ──

export interface WorldFeedItem {
  id: string;
  title: string;
  url: string;
  source: string;
  domain?: string;
  publishedAt?: number;
  image?: string | null;
  country?: string | null;
  topic?: string;
}

export interface WorldFeed {
  ok: true;
  items: WorldFeedItem[];
  fetchedAt: number | null;
  stale: boolean;
  refreshing: boolean;
  attribution?: string;
  attributionUrl?: string;
  error?: string;
}

export type WorldFeedResult = WorldFeed | { ok: false; error?: string } | Failure;

export interface WorldSource {
  uri: string;
  title: string;
}

/** voice-beta:world events: started → step / searched… → done. */
export interface WorldEvent {
  run: string;
  kind: 'started' | 'step' | 'searched' | 'done';
  memory?: boolean;
  tool?: 'read' | 'search' | 'write';
  detail?: string;
  n?: number;
  ok?: boolean;
  code?: string;
  status?: 'done' | 'failed' | 'stopped';
  error?: string;
  text?: string;
  sources?: WorldSource[];
  searches?: number;
  reads?: number;
  ms?: number;
}

export type TokenResult = { success: true; token: string; local?: boolean } | { success: false; error?: string };

/** Channel name → [argument, result]. */
/** `system:metrics`: this PC's live numbers. A field main could not measure is null. */
export interface SystemMetrics {
  ok: true;
  at: number;
  cpu: { percent: number | null; cores: number | null };
  memory: { totalBytes: number; usedBytes: number } | null;
  /** The drive that holds the user's home folder. */
  disk: { totalBytes: number; freeBytes: number } | null;
  battery: { percent: number; charging: boolean } | null;
  /** GPU load has no source yet: always null. */
  /** The adapter's name; `percent` only where the driver reports a load. Null until the first read ends, or when there is none. */
  gpu: { name: string; percent: number | null } | null;
  network: { online: boolean } | null;
  /** The Jarvis app's own processes (not the Python engines). */
  app: { cpuPercent: number; memoryBytes: number; processes: number } | null;
  /** The focused app's name; never a window title, and null for a private window. */
  activeApp: string | null;
}

/** Jarvis Browser (electron/services/browser/controller.js, docs/JARVIS_WORKSPACE_PLAN.md Phase D). */
export interface BrowserTab {
  id: string;
  workspaceId: string | null;
  url: string;
  /** Page text: show as text only. */
  title: string;
  /** An http(s) icon address, or ''. */
  favicon: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  /** false: suspended or restored, the page loads when shown. */
  live: boolean;
  crashed: boolean;
  /** The user took over this tab: Jarvis's actions wait until released. */
  userControl: boolean;
  automating: boolean;
  position: number;
  error: string;
}
export interface BrowserRect { x: number; y: number; width: number; height: number }
export interface BrowserBookmark { id: string; workspaceId: string | null; url: string; title: string; folder: string; createdAt: number }
export interface BrowserHistoryEntry { id: number; workspaceId: string | null; url: string; title: string; visitedAt: number }
export interface BrowserDownload {
  id: string | null;
  tabId: string | null;
  url: string;
  fileName: string;
  state: 'asking' | 'progressing' | 'paused' | 'interrupted' | 'completed' | 'cancelled' | 'failed' | 'refused';
  received?: number;
  total?: number;
  savePath?: string;
  reason?: string;
}
export interface BrowserSettings { persistProfile: boolean; recordHistory: boolean; downloadsDir: string; searchEngine: 'duckduckgo' | 'google' | 'bing' }
/** Every browser:* refusal: bad_request, forbidden, locked, not_ready, not_found, not_loaded, no_history, limit, no_window, address_refused, protocol_refused, dns_failed, invalid_url, credentials_refused, load_failed, failed. */
export type BrowserRefusal = { ok: false; code: string; message?: string; field?: string };
type BrOk<T> = ({ ok: true } & T) | BrowserRefusal;
export type BrowserTabList = BrOk<{ workspaceId: string | null; activeId: string | null; tabs: BrowserTab[] }>;
export interface BrowserEvent {
  type: 'tab-created' | 'tab-updated' | 'tab-closed' | 'tab-crashed' | 'active-changed' | 'restored'
    | 'blocked' | 'popup-refused' | 'takeover' | 'automation' | 'find' | 'download' | 'data-cleared'
    | 'permission' | 'permission-done';
  at: number;
  tab?: BrowserTab;
  tabId?: string;
  workspaceId?: string | null;
  activeId?: string | null;
  what?: string;
  reason?: string;
  url?: string;
  code?: string;
  message?: string;
  userControl?: boolean;
  active?: boolean;
  action?: string;
  activeMatch?: number;
  matches?: number;
  final?: boolean;
  order?: string[];
  tabs?: BrowserTab[];
  download?: BrowserDownload;
  history?: boolean;
  /** 'permission': a site asks for one of the askable permissions. */
  ask?: BrowserPermissionAsk;
  /** 'permission-done': which question was answered (or dropped). */
  id?: string;
  allow?: boolean;
}

/** The permissions a site may be asked about (electron/services/browser/guards.js ASKABLE_PERMISSIONS). */
export type BrowserPermissionName = 'camera' | 'microphone' | 'geolocation' | 'notifications' | 'clipboard-read';
export interface BrowserPermissionAsk {
  id: string;
  tabId?: string;
  origin: string;
  permissions: BrowserPermissionName[];
}
export interface BrowserSitePermission {
  origin: string;
  permission: BrowserPermissionName;
  allow: boolean;
  at: number;
}

/** Workspaces (electron/services/workspaces/controller.js, docs/JARVIS_WORKSPACE_PLAN.md Phase B). */
export type WorkspaceTemplate = 'general' | 'research' | 'coding' | 'map' | 'monitoring';
export interface WorkspacePanel {
  id: string;
  workspaceId: string;
  type: string;
  title: string;
  position: number;
  state: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}
export interface Workspace {
  id: string;
  title: string;
  position: number;
  pinned: boolean;
  state: 'open' | 'closed';
  template: WorkspaceTemplate;
  layout: Record<string, unknown>;
  activePanelId: string | null;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  panels?: WorkspacePanel[];
  panelCount?: number;
}
export type WorkspaceClosed = { id: string; title: string; closedAt: number | null };
/** Every workspaces:* refusal: bad_request, not_found, not_open, limit, locked, not_ready, unavailable, too_new, failed. */
export type WorkspaceRefusal = { ok: false; code: string; message?: string; field?: string };
type WsOk<T> = ({ ok: true; revision: number; unchanged?: boolean } & T) | WorkspaceRefusal;
export interface WorkspaceEvent {
  type: 'created' | 'renamed' | 'closed' | 'reopened' | 'duplicated' | 'reordered' | 'pinned' | 'switched'
    | 'panel-opened' | 'panel-closed' | 'panel-moved' | 'saved' | 'restored' | 'restore-failed'
    | 'map-saved' | 'location-saved' | 'location-deleted' | 'route-saved' | 'route-deleted';
  revision: number;
  at: number;
  workspaceId?: string;
  panelId?: string;
  activeId?: string | null;
  order?: string[];
  [key: string]: unknown;
}

/** visual-hub-capture / visual-hub-capture-page: a PNG written to Downloads. */
export interface VisualCaptureAnswer {
  success?: boolean;
  path?: string;
  error?: string;
  width?: number;
  height?: number;
}

/** An add-on the installer does not carry (electron/services/addons): the brain's program and the offline speech packs. */
export type AddonId = 'brain-cli' | 'offline-speech' | 'offline-ears-small';
export interface AddonLicence {
  name: string;
  spdx: string;
  terms: string;
  url: string;
}
export interface AddonState {
  id: AddonId;
  /** ready = downloaded into the data folder; present = found elsewhere (a development runtime, the user's own install). */
  state: 'ready' | 'present' | 'missing' | 'installing' | 'unsupported';
  where: '' | 'download' | 'bundled' | 'path' | 'installed';
  sizeMb: number;
  version: string;
  source: string;
  requires: AddonId | null;
  licences: AddonLicence[];
  progress: { step: string; name: string; got: number; total: number } | null;
  error: { code: string; message: string } | null;
}

export interface InvokeMap extends GeoInvokeMap {
  'addons:list': [undefined, { ok: true; addons: AddonState[] } | Failure];
  /** Needs `consent: true`, sent only from the card that showed the source, size and terms. Resolves when the install ends. */
  'addons:install': [{ id: AddonId; consent: boolean }, { ok: true } | Failure];
  'addons:cancel': [{ id: AddonId }, { ok: true } | Failure];
  'addons:remove': [{ id: AddonId }, { ok: true } | Failure];
  'voice-beta:status': [undefined, StatusResult];
  'voice-beta:start': [StartArgs, StartResult];
  'voice-beta:hangup': [undefined, OkResult];
  /** Freefall F16: Live mode on / off for the running conversation (voice-beta/live.js setLive). */
  'voice-beta:live': [{ on: boolean }, LiveResult];
  'ptt:get-state': [undefined, PttFullState];
  'voice-beta:get-config': [undefined, ConfigResult];
  'voice-beta:tasks': [{ action: 'list' } | TaskCommand, TasksResult & TaskCommandResult];
  'jarvis-cloud-supabase-config': [undefined, DataConfig];
  'jarvis-cloud-token': [undefined, TokenResult];

  // App tools (services/tools)
  'memory:remember': [Record<string, unknown>, Loose];
  'memory:recall': [Record<string, unknown>, Loose];
  'memory:conversations': [{ sinceTs?: number; untilTs?: number; query?: string; limit?: number }, Loose];
  'memory:forget-query': [Record<string, unknown>, Loose];
  'memory:follow-up': [Record<string, unknown>, Loose];
  'voice-beta:web-search': [{ query: string }, Loose];
  'desktop-screenshot': [Record<string, unknown>, ScreenshotResult];
  'clipboard-read': [undefined, Loose];
  'clipboard-write': [{ text: string }, Loose];
  'send-notification': [{ title: string; body: string }, Loose];
  'media:play': [Record<string, unknown>, Loose];
  'media:control': [Record<string, unknown>, Loose];
  'quick:run': [{ action: 'key' | 'open_site' | 'open_app' | 'lock'; id: string; amount?: string },{ ok: true } | { ok: false; code: string }];

  // Settings (features/settings)
  'voice-beta:save-config': [ConfigPatch, ConfigResult];
  'voice-beta:ollama-models': [{ url: string }, { ok: true; url: string; models: string[]; /** Roamies R9: billions of parameters, where the server says. */ sizes?: Record<string, number> } | Failure];
  'save-gemini-token': [string, Loose];
  'save-openrouter-token': [string, Loose];
  'ptt:set-prefs': [{ mode?: 'conversation' | 'ptt'; shortcut?: string }, Loose & { state?: PttFullState }];
  'clipboard-actions:get': [undefined, Loose & { enabled?: boolean }];
  'clipboard-actions:set': [{ enabled: boolean }, Loose & { enabled?: boolean }];
  'notify:get-settings': [undefined, NotifySettings | Failure];
  'notify:set-settings': [Partial<NotifySettings> | { quietHours: Partial<NotifySettings['quietHours']> }, { ok: boolean; error?: string; settings?: NotifySettings }];
  'notify:learned-quiet': [undefined, LearnedQuiet];
  'heard:summary': [undefined, HeardSummary | Failure];
  'tool-stats:summary': [{ days?: number } | undefined, ToolStatsSummary | Failure];
  'startup:get-state': [undefined, StartupState];
  'startup:set-enabled': [boolean, { ok: boolean; code?: string; state?: StartupState }];
  /** Plan R13 (electron/services/cli-commands.js): commands from a second start of the app. */
  'cli-commands:get-state': [undefined, CliCommandsState];
  'cli-commands:set-enabled': [boolean, { ok: boolean; code?: string; state: CliCommandsState }];
  /** Plan R6 (electron/services/teach/recorder.js): teach by showing. Off by default. */
  'teach:get-state': [undefined, TeachState | Failure];
  'teach:set-enabled': [boolean, { ok: boolean; code?: string; state?: TeachState }];
  'teach:start': [undefined, { ok: true; state: TeachState } | Failure];
  'teach:stop': [undefined, { ok: boolean; draftId?: string | null; steps?: number; code?: string }];
  'teach:draft': [{ id: string }, TeachDraft | Failure];
  'teach:reveal': [{ id: string; index: number }, { ok: true; text: string } | Failure];
  'teach:approve': [TeachApproval, { ok: true; skill: string; recordingDeleted: boolean } | (Failure & { steps?: number[] })];
  'teach:discard': [{ id: string }, { ok: true } | Failure];
  'cloud-account:status': [undefined, AccountState | Failure];
  /** REL-PRIVACY: open the bundled privacy policy, terms or EULA (main/ipc/privacy-handlers.js). */
  'legal:open': [{ doc: LegalDoc }, { ok: true } | { ok: false; code?: string; message?: string }];
  /** What "Delete all my data" removes, the word to type, and the last erase (once). */
  'data:erase-info': [undefined, DataEraseInfo | Failure];
  /** "Share usage statistics" (electron/services/usage-sharing.js): off unless the user turned it on. */
  'usage-sharing:get': [undefined, { ok: true; on: boolean; chosen: boolean } | Failure];
  'usage-sharing:set': [{ on: boolean }, { ok: true; on: boolean; chosen: boolean } | Failure];
  /** Asks a last time in a native dialog, then erases at the next start (the app restarts). */
  'data:erase-all': [{ confirm: string }, { ok: true } | { ok: false; code?: string; message?: string }];
  'docindex:status': [undefined, import('../services/docIndex').DocIndexStatus | Failure];
  'docindex:set': [{ enabled?: boolean; allowRemote?: boolean }, import('../services/docIndex').DocIndexStatus | Failure];
  'docindex:add-folder': [undefined, import('../services/docIndex').DocIndexStatus | Failure];
  'docindex:remove-folder': [{ path: string }, import('../services/docIndex').DocIndexStatus | Failure];
  'docindex:reindex': [{ full?: boolean }, { ok: true; started: boolean } | Failure];
  'docindex:search': [{ query: string; limit?: number }, import('../services/docIndex').DocSearchResult | Failure];
  // Your own notes folder (electron/main/ipc/notes-handlers.js, plan R19): Settings > Memory.
  'notes:status': [undefined, import('../services/notesFolder').NotesStatus | Failure];
  'notes:set': [import('../services/notesFolder').NotesPatch, import('../services/notesFolder').NotesStatus | Failure];
  'notes:pick-folder': [undefined, import('../services/notesFolder').NotesStatus | Failure];
  'notes:remove': [undefined, import('../services/notesFolder').NotesStatus | Failure];
  'keys:show-saved': [{ slot: KeyName; confirmed: true }, { ok: true; key: string } | Failure];
  'keys:copy-saved': [{ slot: KeyName; confirmed: true }, { ok: true; clearsInMs: number } | Failure];
  // What the key store can promise, names only (electron/main/ipc/key-store-status-handlers.js, remediation S01).
  'keys:store-status': [undefined, KeyStoreStatus | Failure];
  'lessons:list': [undefined, import('../services/lessons').LessonsState | Failure];
  'lessons:set': [{ enabled: boolean }, import('../services/lessons').LessonsState | Failure];
  'lessons:clear': [undefined, import('../services/lessons').LessonsState | Failure];
  // Self-awareness (electron/main/ipc/self-handlers.js, docs/SELF_AWARENESS_PLAN.md): off by default. Owner and Admins only while People is on.
  'self:get-state': [undefined, import('../services/selfAwareness').SelfState | Failure];
  'self:set-enabled': [{ enabled: boolean }, import('../services/selfAwareness').SelfState | Failure];
  'self:read': [{ part: import('../services/selfAwareness').SelfPart }, import('../services/selfAwareness').SelfRead | Failure];
  'self:clear': [{ table?: import('../services/selfAwareness').SelfTable | 'all' } | undefined, import('../services/selfAwareness').SelfCleared | Failure];
  'self:records': [{ kind: import('../services/selfAwareness').SelfRecordKind }, import('../services/selfAwareness').SelfRecords | Failure];
  'self:proposal-decide': [{ id: number; decision: import('../services/selfAwareness').SelfProposalDecision }, import('../services/selfAwareness').SelfProposalDecided | Failure];
  'self:snapshot-now': [undefined, import('../services/selfAwareness').SelfSnapshotTaken | Failure];
  // Plan R5: answer cards (electron/services/answer-cards.js). show / settings from the main window; get / action from that card's own window.
  'cards:show': [import('../features/cards/types').Card, import('../features/cards/types').CardShowResult];
  'cards:get': [{ id: string }, import('../features/cards/types').CardState | Failure];
  'cards:action': [{ id: string; action: import('../features/cards/types').CardAction }, import('../features/cards/types').CardActionResult];
  'cards:get-settings': [undefined, import('../features/cards/types').CardSettings | Failure];
  'cards:set-settings': [{ enabled: boolean }, import('../features/cards/types').CardSettings | Failure];
  'docs:open': [{ path: string }, { ok: true } | Failure];
  'docs:reveal': [{ path: string }, { ok: true } | Failure];
  'docs:stat': [{ path: string }, { ok: true; exists: boolean; size: number } | Failure];
  'docs:preview': [{ path: string }, { ok: true; dataUrl: string } | Failure];
  'docs:copy-image': [{ path: string }, { ok: true } | Failure];
  'proactive:state': [undefined, { ok: true; quiet: import('../services/proactive').QuietState | null; silenced: import('../services/proactive').Silenced[]; followUps: { enabled: boolean }; factors: { awareness: number } } | Failure];
  'proactive:quiet': [{ hours?: number; reason?: string } | { off: true }, { ok: boolean; quiet: import('../services/proactive').QuietState; code?: string } | Failure];
  'proactive:dismiss': [{ kind: string }, { ok: true; suppressed: boolean; opened?: boolean; until?: number } | Failure];
  'proactive:allow': [{ kind: string }, { ok: true; cleared: boolean } | Failure];
  'proactive:follow-ups': [{ enabled: boolean }, { ok: true; settings: { enabled: boolean } } | Failure];
  'mail-calendar:status': [undefined, import('../services/mailCalendar').MailStatus | Failure];
  'mail-calendar:set-client': [{ provider: import('../services/mailCalendar').MailProviderId; clientId: string; clientSecret?: string }, import('../services/mailCalendar').MailStatus | Failure];
  'mail-calendar:connect': [{ provider: import('../services/mailCalendar').MailProviderId }, import('../services/mailCalendar').MailStatus | Failure];
  'mail-calendar:disconnect': [{ provider: import('../services/mailCalendar').MailProviderId }, (import('../services/mailCalendar').MailStatus & { revoked: boolean | null }) | Failure];
  'mail-calendar:calendar': [{ from?: string; to?: string; max?: number; provider?: import('../services/mailCalendar').CalendarSourceId }, { ok: true; events: import('../services/mailCalendar').CalendarEvent[]; errors: import('../services/mailCalendar').ProviderProblem[]; connected: import('../services/mailCalendar').CalendarSourceId[]; from: string; to: string; notes?: import('../services/mailCalendar').CalendarNote[] } | Failure];
  'mail-calendar:add-event': [{ title: string; start: string; end: string; location?: string; notes?: string; provider?: import('../services/mailCalendar').MailProviderId }, { ok: true; provider: import('../services/mailCalendar').MailProviderId; event: import('../services/mailCalendar').CalendarEvent } | Failure];
  'mail-calendar:search': [{ query?: string; max?: number; provider?: import('../services/mailCalendar').MailProviderId }, { ok: true; messages: import('../services/mailCalendar').MailSummary[]; errors: import('../services/mailCalendar').ProviderProblem[] } | Failure];
  'mail-calendar:read': [{ id: string }, { ok: true; message: import('../services/mailCalendar').MailMessage } | Failure];
  'mail-calendar:ics-list': [undefined, import('../services/mailCalendar').IcsList | Failure];
  'mail-calendar:ics-add': [{ url: string; name?: string }, import('../services/mailCalendar').IcsList | Failure];
  'mail-calendar:ics-add-file': [{ name?: string } | undefined, import('../services/mailCalendar').IcsList | Failure];
  'mail-calendar:ics-remove': [{ id: string }, import('../services/mailCalendar').IcsList | Failure];
  'mail-calendar:ics-refresh': [{ id?: string } | undefined, import('../services/mailCalendar').IcsList | Failure];
  'notif-reader:status': [undefined, import('../services/notifReader').NotifStatus | Failure];
  'notif-reader:set': [{ enabled?: boolean; mode?: import('../services/notifReader').NotifMode; apps?: string[] }, import('../services/notifReader').NotifStatus | Failure];
  'notif-reader:apps': [undefined, { ok: true; apps: import('../services/notifReader').NotifApp[] } | Failure];
  'notif-reader:summary': [{ hours?: number; max?: number; markSeen?: boolean }, import('../services/notifReader').NotifSummary | Failure];
  'mail-calendar:draft': [import('../services/mailCalendar').OutgoingMail, { ok: true; provider: import('../services/mailCalendar').MailProviderId; account: string; draftId: string; to: string[]; subject: string } | Failure];
  'mail-calendar:send': [import('../services/mailCalendar').OutgoingMail, { ok: true; provider: import('../services/mailCalendar').MailProviderId; from: string; to: string[]; subject: string } | Failure];
  'mail-calendar:watch': [undefined, import('../services/mailCalendar').MailWatchState | Failure];
  'mail-calendar:watch-set': [{ vip?: { enabled?: boolean; senders?: string[]; intervalMin?: number }; work?: Partial<import('../services/mailCalendar').WorkHours> }, import('../services/mailCalendar').MailWatchState | Failure];
  'mail-calendar:follow-up': [{ who: string; subject?: string; due: number; since?: number; provider?: import('../services/mailCalendar').MailProviderId }, { ok: true; item: import('../services/mailCalendar').FollowUpItem } | Failure];
  'mail-calendar:snooze': [{ id: string; until: number }, { ok: true; item: import('../services/mailCalendar').SnoozeItem } | Failure];
  'mail-calendar:watch-cancel': [{ id: string }, import('../services/mailCalendar').MailWatchState | Failure];
  'context-reminders:list': [undefined, { ok: true; items: ContextReminderRaw[]; awareness: boolean } | Failure];
  'context-reminders:add': [{ kind: 'app' | 'back' | 'call_end'; text: string; app?: string }, { ok: true; item: ContextReminderRaw; awareness: boolean } | Failure];
  'context-reminders:delete': [{ id: string }, { ok: true } | Failure];
  'routines:list': [undefined, import('../services/routines').RoutineList | Failure];
  'routines:create': [{ routine: import('../services/routines').RoutineInput; source?: 'page' | 'tool' }, { ok: true; routine: import('../services/routines').Routine } | Failure];
  'routines:update': [{ id: string; patch: Record<string, unknown>; source?: 'page' | 'tool' }, { ok: true; routine: import('../services/routines').Routine } | Failure];
  'routines:delete': [{ id: string }, { ok: true } | Failure];
  'routines:run-now': [{ id: string }, { ok: true; started: boolean } | Failure];
  'routines:set-settings': [{ maxRunsPerDay?: number; sensorTriggers?: boolean }, { ok: true; settings: { maxRunsPerDay: number; sensorTriggers?: boolean } } | Failure];
  'cloud-account:sign-in': [{ email: string; password: string }, Loose & Partial<AccountState>];
  'cloud-account:sign-up': [{ email: string; password: string }, Loose & Partial<AccountState> & { needsConfirmation?: boolean }];
  'auth-get-profile': [undefined, { email?: string; name?: string; avatar?: string | null; avatarUrl?: string | null } | Failure];
  'cloud-account:sign-out': [undefined, Loose & Partial<AccountState>];
  'cloud-account:google': [undefined, Loose & Partial<AccountState>];
  /** D6: stop a Google sign-in that waits for the browser; the pending `cloud-account:google` answers code `cancelled`. */
  'cloud-account:google-cancel': [undefined, { ok: true; cancelled: boolean } | Failure];
  'cloud-account:upload-ask': [undefined, { ok: true; ask: false } | { ok: true; ask: true; id: string; notes: number; tasks: number } | { ok: false; code?: string }];
  'cloud-account:upload-answer': [{ id: string; yes: boolean }, { ok: true; answer: 'yes'; sent: Record<string, number> } | { ok: true; answer: 'no' } | { ok: false; code?: string; answer?: 'yes' }];

  // The floating window (features/presence)
  'presence:get-state': [undefined, import('../features/presence/protocol').PresenceState | Failure];
  'presence:go-desktop': [undefined, import('../features/presence/protocol').PresenceState | Failure];
  'presence:set-prefs': [{ enabled?: boolean; wallpaper?: boolean; stayOpen?: boolean; placement?: import('../features/presence/protocol').PresencePlacement; hideFromCapture?: boolean; showReplies?: boolean; keepReplies?: boolean }, import('../features/presence/protocol').PresenceState | Failure];

  // Memory page (features/memory)
  'memory:status': [undefined, MemoryStatusResult];
  'memory:list': [{ status?: MemoryStatus[]; pinned?: boolean; limit?: number; order?: 'recent' | 'type' }, { ok: true; items: MemoryRow[] } | MemoryOff | Failure];
  'memory:detail': [{ id: number }, { ok: true; memory: MemoryRow; evidence: MemoryEvidence[]; history: MemoryEvent[] } | MemoryOff | Failure];
  'memory:update': [{ id: number; patch: { text?: string; type?: string } }, { ok: true; id: number } | MemoryOff | Failure];
  'memory:pin': [{ id: number; pinned: boolean }, { ok: true } | MemoryOff | Failure];
  'memory:forget': [{ id: number; hard?: boolean }, { ok: true; hard?: boolean } | MemoryOff | Failure];
  'memory:set-paused': [{ paused: boolean }, { ok: true; paused: boolean } | MemoryOff | Failure];
  'memory:set-digest-cap': [{ usd: number }, { ok: true; monthlyCapUsd: number } | MemoryOff | Failure];
  'memory:set-review': [{ enabled: boolean }, { ok: true; enabled: boolean } | MemoryOff | Failure];
  'memory:set-option': [{ name: 'stateCard' | 'corrections'; enabled: boolean }, { ok: true; enabled: boolean } | MemoryOff | Failure];
  'memory:review-drafts': [undefined, { ok: true; enabled: boolean; items: ReviewDraft[] } | MemoryOff | Failure];
  'memory:review-approve': [{ id: string; text?: string }, { ok: true; id?: number; message?: string } | MemoryOff | Failure];
  'memory:review-dismiss': [{ id: string }, { ok: true } | MemoryOff | Failure];
  'memory:export': [undefined, { ok: true; file: string } | MemoryOff | Failure];
  'memory:backup': [undefined, { ok: true; file: string; size?: number } | MemoryOff | Failure];
  'memory:import': [undefined, { ok: true; added?: number; skipped?: number; file?: string } | MemoryOff | Failure];
  'memory:embed-model': [{ model: string }, { ok: true; model: string } | MemoryOff | Failure];
  'memory:embed-reindex': [undefined, { indexed?: number; reason?: string; ok?: boolean; error?: string }];
  // Plan R3: commitments (Memory page), behind their own switch
  'commitments:state': [undefined, { ok: true; settings: { enabled: boolean }; held: string } | Failure];
  'commitments:set': [{ enabled: boolean }, { ok: true; settings: { enabled: boolean } } | Failure];
  'commitments:list': [{ limit?: number }, { ok: true; items: Commitment[] } | CommitmentRefusal | Failure];
  'commitments:done': [{ id: number; uid: string }, { ok: true } | CommitmentRefusal | Failure];
  'commitments:time': [{ id: number; uid: string; dueTs: number }, { ok: true; id: number; dueTs: number } | CommitmentRefusal | Failure];
  'commitments:forget': [{ id: number; uid: string }, { ok: true; id: number } | CommitmentRefusal | Failure];

  // Skills page (features/skills)
  'skills-get-all': [undefined, { success: true; skills: SkillSummary[] } | SkillError];
  'skills-load-content': [{ name: string }, SkillContent | SkillError];
  'skills-save': [SkillSaveArgs, { success: true; skill?: SkillSummary; folderName?: string } | SkillError];
  'skills-delete': [{ name: string }, { success: true } | SkillError];
  'skills-toggle': [{ name: string; enabled: boolean }, { success: true } | SkillError];
  'skills-undo': [{ name: string }, { success: true; skill?: SkillSummary } | SkillError];
  'skills-open-folder': [{ name?: string }, { success: true } | SkillError];
  // Plan R14: install from a known name or a GitHub link (off by default)
  'skills-install-status': [undefined, { ok: true; enabled: boolean; localOnly: boolean; known: string[] } | Failure];
  'skills-install-enable': [{ enabled: boolean }, { ok: true; enabled: boolean } | Failure];
  'skills-install-preview': [{ source: string }, { ok: true; token: string; preview: SkillInstallPreview } | Failure];
  'skills-install': [{ token: string; name?: string }, { ok: true; skill: SkillSummary | null } | Failure];

  // Character page (features/character)

  // Chat history (features/history)
  'load-chats': [undefined, StoredChat[] | Failure];
  'save-chats': [StoredChat[] | unknown[], Loose];
  /** PS-02: one chat in, replaced by id or added first; main writes a moment later (chat-store.js upsert). */
  'chats:upsert': [StoredChat, Loose];
  /** BL-07: one chat taken out of the stored list in main (chat-store.js remove); `removed` false when it was not there. */
  'chats:delete': [{ id: string }, { success: true; removed: boolean } | { success: false; error: string } | Failure];
  /** BL-07: one stored chat renamed in main (chat-store.js rename); error `not_found` when the chat is gone. */
  'chats:rename': [{ id: string; title: string }, { success: true; title: string } | { success: false; error: string } | Failure];

  // Visual Hub (features/visual)
  'voice-beta:visual-run': [VisualRunArgs, { ok: true; run: string; route?: string } | Failure];
  'voice-beta:visual-stop': [{ run: string }, { ok: true; stopped: boolean } | Failure];

  // Info panel window (electron/main.js open-info-panel; features/windows/InfoPanelWindow)
  'open-info-panel': [{ panelId: string; title: string; content: string; theme?: string }, Loose];

  // Your world (features/world)
  'app-config:get': [undefined, Loose];
  'access-check': [undefined, Loose];
  'payment-claim-status': [undefined, Loose];
  'payment-claim-submit': [{ order: { kind: 'lifetime' }; method: string; image: { data: string; mediaType: string }; replace: boolean }, Loose];
  'weather:get': [{ lat: number; lon: number }, { ok: true; updatedAt: number | null; fetchedAt?: number; expires?: number; series: import('../services/weather/place').WeatherPoint[]; cached?: boolean; stale?: boolean } | { ok: false; error: string; retryAt?: number }];
  'world-feed:get': [{ force?: boolean }, WorldFeedResult];
  'world-feed:open': [string, Loose];
  'voice-beta:world-run': [{ run: string; system: string; prompt: string }, { ok: true; run: string; route?: string; memory?: boolean } | Failure];
  'voice-beta:world-stop': [{ run: string }, { ok: true; stopped: boolean } | Failure];
  /** A plain address for the app's own links; `{ url, text }` for a link a model wrote (main may ask first). */
  'open-external-link': [string | { url: string; text: string }, Loose];

  // First run (features/onboarding)
  'language:get': [undefined, { mode?: string }];
  'assistant-name:get': [undefined, { ok: true; name: string; default: string }];
  'assistant-name:set': [{ name: string }, { ok: true; name: string; changed: boolean } | { ok: false; code: 'bad_name' | 'not_saved' }];
  'language:set': [{ mode: 'auto' | 'en' | 'bn' }, { success: boolean; mode?: string; changed?: boolean; error?: string }];
  'load-user-profile': [undefined, Record<string, unknown> | null];
  'save-user-profile': [Record<string, unknown>, Loose];

  // Face Lock (features/facelock)
  'facelock:status': [undefined, FaceLockStatusRaw];
  'facelock:verify-pin': [{ pin: string; purpose: 'unlock' | 'manage' }, FaceLockReply];
  'facelock:change-pin': [{ pin: string; ticket: string }, FaceLockReply];
  'facelock:disable': [{ ticket: string }, FaceLockReply];
  'facelock:lock-now': [undefined, FaceLockReply];

  // People and identity (features/people)
  'identity:status': [undefined, IdentityStatusRaw];
  'identity:profiles': [undefined, IdentityProfilesReply];
  /** `lockPin`: the Face Lock PIN, asked (reason pin_needed, proof 'facelock') before the first Owner is made when Face Lock is set up. */
  'identity:set-enabled': [{ enabled: boolean; ownerName?: string; pin?: string; lockPin?: string }, IdentityReply & { ownerProof?: 'facelock' | 'none'; proof?: 'facelock' }];
  'identity:set-biometrics': [{ on: boolean }, IdentityReply];
  /** `log`: a rule that would block is recorded and the action goes on. `enforce`: the rules are followed. */
  'identity:set-policy-mode': [{ mode: 'log' | 'enforce' }, IdentityReply];
  'identity:profile-save': [{ id?: string; name: string; nickname?: string; relationship?: string; role?: IdentityRole; language?: string; style?: string; enabled?: boolean; pin?: string; privateWithOthers?: boolean }, IdentityReply];
  'identity:profile-delete': [{ id: string }, IdentityReply];
  'identity:permission-set': [{ profileId: string; action: string; effect: IdentityEffect | '' }, IdentityReply];
  'identity:consent-set': [{ profileId: string; modality: IdentityModality; granted: boolean; textVersion?: string }, IdentityReply];
  'identity:face-enroll': [{ profileId: string; templates: number[][]; condition?: string }, IdentityReply];
  'identity:biometric-clear': [{ profileId: string; modality: 'face' | 'voice' }, IdentityReply];
  /** On one's own profile `currentPin` is needed too. */
  'identity:pin-set': [{ profileId: string; pin: string; currentPin?: string }, IdentityReply];
  /** The camera watch, kept with the People set of this local account. `everySec`: 10, 15 or 20. */
  'identity:set-watch': [{ camera?: boolean; everySec?: 10 | 15 | 20 }, IdentityReply];
  /** Only while `keysLost`: starts People again from nothing. */
  'identity:reset': [{ confirm: true }, IdentityReply];
  'identity:authenticate': [{ profileId: string; pin: string }, IdentityReply];
  'identity:end-proof': [undefined, IdentityReply];
  'identity:observe-faces': [{ faces: number[][][] }, IdentityReply];
  'identity:camera-off': [undefined, { ok: boolean }];
  /** "Each person has their own memory" (off at first). A proven Owner or Admin. `reason`: disabled, prove_first. */
  'identity:set-person-memory': [{ on: boolean }, IdentityReply];
  /** Counts and the paused state only. The person themself, the Owner or an Admin. `reason`: disabled, not_found, not_yours, unavailable. */
  'identity:memory-info': [{ profileId: string }, { ok: boolean; reason?: string; info?: IdentityMemoryInfoRaw }];
  /** Only the person themself, proved. The file is chosen in a save dialog of the main process. `reason` also: prove_first, nothing_kept, cancelled, not_saved. */
  'identity:memory-export': [{ profileId: string }, { ok: boolean; reason?: string; file?: string; notes?: number }];
  /** Only the person themself: nothing new is kept while paused. */
  'identity:memory-pause': [{ profileId: string; paused: boolean }, { ok: boolean; reason?: string; paused?: boolean }];
  /** The person themself or the Owner, proved. The Owner's own memory is not deleted from here (`owner_memory`). `reason` also: prove_first, not_deleted. */
  'identity:memory-delete': [{ profileId: string }, { ok: boolean; reason?: string; removed?: boolean }];
  /** One voice recording (16-bit mono PCM, base64). The print stays in main; only checks and the count come back. */
  'identity:voice-sample': [{ profileId: string; pcm: string; sampleRate: 16000 | 24000 | 48000 }, IdentityVoiceReply];
  'identity:voice-finish': [{ profileId: string }, IdentityVoiceReply];
  'identity:voice-cancel': [{ profileId: string }, { ok: boolean }];
  /** Asks the system whether its own prompt can be used (nothing is shown). With People off nothing is asked. */
  'identity:os-proof-status': [undefined, { ok: boolean; reason?: string; osProof?: IdentityOsProofRaw }];
  /** The switch. Owner only, after the Owner's PIN. `reason`: disabled, prove_first, owner_only, pin_needed, not_offered. */
  'identity:set-os-proof': [{ on: boolean }, IdentityReply];
  /** Shows the system's prompt; a yes proves the Owner like a PIN. `reason`: disabled, os_proof_off, not_offered, not_found, other_person, busy, cancelled, timeout, unavailable, not_proved, interrupted. */
  'identity:prove-os': [undefined, IdentityReply];

  // Approvals, clipboard quick actions (features/approval, features/clipboard)
  'voice-beta:approve-answer': [{ id: string; approved: boolean }, { ok: boolean; delivered?: boolean; code?: string }];
  /** An ordinary Stop: the open questions asked for the tools this page runs are answered no (`stop`), until the stopped tools came back (`settled`). */
  'voice-beta:turn-stop': [{ phase: 'stop' | 'settled' }, { ok: boolean; declined?: number; code?: string }];
  'clipboard-actions:run': [{ action: string; text: string }, { ok: boolean; text?: string; direction?: string; message?: string; code?: string }];
  'clipboard-actions:copy': [{ text: string }, Loose];

  // Jarvis status (features/status)
  'voice-beta:usage': [{ days: number }, UsageResult];
  'voice-beta:token-use': [undefined, TokenUseResult];
  'system:metrics': [undefined, SystemMetrics | Failure];
  'get-wake-word-enabled': [undefined, boolean | Failure];
  'chrome:status': [undefined, import('../services/chromeControl').ChromeStatus | Failure];
  'chrome:set': [{ enabled: boolean }, import('../services/chromeControl').ChromeStatus | Failure];
  'chrome:add-site': [{ site: string }, import('../services/chromeControl').ChromeStatus | Failure];
  'chrome:remove-site': [{ site: string }, import('../services/chromeControl').ChromeStatus | Failure];
  'chrome:pair': [undefined, { ok: true; code: string; status: import('../services/chromeControl').ChromeStatus } | Failure];
  'chrome:unpair': [undefined, import('../services/chromeControl').ChromeStatus | Failure];
  'chrome:stop': [undefined, import('../services/chromeControl').ChromeStatus | Failure];
  'chrome:open-extension-folder': [undefined, { ok: true; path: string } | Failure];
  'connectors:list': [undefined, import('../services/connectors').ConnectorList | Failure];
  'connectors:preview': [{ draft: import('../services/connectors').ConnectorDraft }, import('../services/connectors').ConnectorPreview | Failure];
  'connectors:add': [{ draft: import('../services/connectors').ConnectorDraft; confirmLine?: string }, { ok: true; connector: import('../services/connectors').Connector; test: import('../services/connectors').TestResult } | Failure];
  'connectors:set': [{ id: string; enabled?: boolean; policy?: import('../services/connectors').ConnectorPolicy; name?: string }, { ok: true; connector: import('../services/connectors').Connector } | Failure];
  'connectors:remove': [{ id: string }, { ok: true } | Failure];
  'connectors:test': [{ id: string }, { ok: true; status: import('../services/connectors').ConnectorStatus; tools: import('../services/connectors').ConnectorTool[] } | Failure];
  'connectors:busy': [undefined, { ok: true; busy: import('../services/connectors').BusyConnector[] } | Failure];
  'meeting:status': [void, import('../services/meeting').MeetingStatus];
  'meeting:settings-set': [Partial<Pick<import('../services/meeting').MeetingSettings, 'offer' | 'keepAudio' | 'summary'>>, ({ ok: true } & import('../services/meeting').MeetingSettings) | import('../services/meeting').MeetingFail];
  'meeting:start': [{ app?: string; keepAudio?: boolean; summary?: boolean }, { ok: true; session: import('../services/meeting').MeetingSession } | import('../services/meeting').MeetingFail];
  'meeting:piece': [{ id: string; seq: number; audio: string; rate: number }, import('../services/meeting').MeetingPiece | import('../services/meeting').MeetingFail];
  'meeting:stop': [{ id: string }, { ok: true; session: import('../services/meeting').MeetingSession | null } | import('../services/meeting').MeetingFail];
  'meeting:finish': [{ id: string; summary?: boolean }, import('../services/meeting').MeetingResult | import('../services/meeting').MeetingFail];
  'meeting:close': [{ id: string; deleteAudio?: boolean }, { ok: true } | import('../services/meeting').MeetingFail];
  'meeting:reveal': [{ file: string }, { ok: true } | import('../services/meeting').MeetingFail];
  // Status → Problems (electron/services/problems.js).
  'problems:list': [{ since?: number } | undefined, { ok: true; items: ProblemItem[]; summary: ProblemSummary; file: string } | Failure];
  'problems:report': [{ since?: number; kinds?: ProblemKind[] } | undefined, { ok: true; text: string } | Failure];
  'problems:save': [{ since?: number } | undefined, { ok: true; path: string } | Failure];
  'problems:clear': [undefined, OkResult];
  'problems:resolve': [{ id: number }, { ok: true; removed: boolean } | Failure];
  'problems:add': [{ kind: ProblemKind; source: 'page' | 'tool' | 'conversation' | 'work'; title: string; detail?: string; ask?: string; where?: string }, OkResult | Failure];
  'app-control:ask': [{ action: 'press' | 'set'; label: string; where?: string; value?: string }, { ok: true; approved: boolean } | Failure];
  'home:status': [undefined, import('../services/homeAssistant').HomeStatus | Failure];
  'home:set-connection': [{ url: string; token?: string }, import('../services/homeAssistant').HomeStatus | Failure];
  'home:forget': [undefined, import('../services/homeAssistant').HomeStatus | Failure];
  'home:set-allow': [Partial<import('../services/homeAssistant').HomeAllow>, import('../services/homeAssistant').HomeStatus | Failure];
  'home:test': [undefined, import('../services/homeAssistant').HomeTest | Failure];
  'home:state': [{ query?: string; area?: string; domain?: string; entity?: string; max?: number }, { ok: true; entities: import('../services/homeAssistant').HomeEntity[]; matched: number; visible: number; areasKnown: boolean } | Failure];
  'home:action': [{ entity: string; action: string; value?: number; option?: string }, { ok: true; done: true; entity: import('../services/homeAssistant').HomeEntity | null; approved: boolean } | Failure];
  // Boards on USB (electron/main/ipc/boards-handlers.js, Arduino plan A5). No channel writes a pin.
  'boards:status': [undefined, import('../services/boards').BoardsStatus | Failure];
  'boards:ports': [undefined, { ok: true; ports: import('../services/boards').BoardPort[] } | Failure];
  'boards:set-enabled': [{ enabled: boolean }, import('../services/boards').BoardsStatus | Failure];
  'boards:set-home': [{ enabled: boolean }, import('../services/boards').BoardsStatus | Failure];
  'boards:add': [{ port: string; name?: string }, import('../services/boards').BoardsStatus | Failure];
  'boards:update': [{ id: string; name?: string; writable?: string[] }, import('../services/boards').BoardsStatus | Failure];
  'boards:forget': [{ id: string }, import('../services/boards').BoardsStatus | Failure];
  'boards:read-now': [{ id: string }, { ok: true; board: import('../services/boards').BoardView } | Failure];
  'set-wake-word-enabled': [boolean, { success?: boolean; enabled?: boolean; paused?: string | null } | Failure];
  'voice-beta:reminders': [undefined, { ok: true; items: Reminder[] } | Failure];
  'reminders:kept': [undefined, { ok: true; items: Reminder[] } | Failure];
  'reminders:forget': [string, { ok: true } | Failure];
  'user-blocked:get': [undefined, { ok: true; phrases: string[] } | Failure];
  'user-blocked:set': [string[], { ok: true; phrases: string[] } | Failure];
  'phone-link:info': [{ start?: boolean } | undefined, PhoneLinkInfo | Failure];
  'file-memory:list': [undefined, { ok: true; dir: string; notes: MemoryFile[] } | TextFailure];
  'file-memory:read': [{ path: string }, { ok: true; text: string } | TextFailure];
  'file-memory:save': [{ path: string; text: string }, { ok: true } | TextFailure];
  'file-memory:delete': [{ path: string }, { ok: true } | TextFailure];
  'file-memory:open-folder': [undefined, { ok: true } | TextFailure];
  'visual-memory:photos': [undefined, { ok: true; photos: PhotoMemory[] } | TextFailure];
  'visual-memory:thumb': [{ path: string; side?: number }, { ok: true; dataUrl: string } | TextFailure];
  'visual-memory:open': [{ path: string }, PhotoOpen | TextFailure];
  'visual-memory:forget': [{ path: string }, { ok: true } | TextFailure];
  'visual-memory:save': [{ image: { data: string }; title: string; story: string; source: string }, { ok: true } | TextFailure];
  'voice-beta:stage-files': [{ files: { name: string; data: string; mimeType: string }[] }, { ok: true; paths: string[] } | Failure];
  'pick-and-read-files': [{ more?: boolean } | undefined, { name: string; data: string; mimeType: string; path: string }[] | Failure];
  'gesture:get-state': [undefined, GestureState | Failure];
  'gesture:hud-init': [undefined, GestureHudInit | Failure];
  'gesture:start': [undefined, GestureState | Failure];
  'gesture:stop': [undefined, GestureState | Failure];
  'gesture:set-prefs': [Partial<GestureState['prefs']>, GestureState | Failure];
  'get-app-version': [undefined, string | Failure];
  'diagnostics:export': [undefined, { ok: true; path: string; bytes: number } | { ok: false; code?: string; message?: string }];
  'sidecars:status': [undefined, { ok: true; sidecars: SidecarStatus[]; emergencyStop?: EmergencyStopStatus | null } | Failure];
  'doctor:run': [undefined, { ok: true; at: number; checks: DoctorCheck[] } | Failure];
  'safe-mode:status': [undefined, { ok: true; on: boolean; crashes: number } | Failure];
  'safe-mode:leave': [undefined, { ok: true } | Failure];
  'notify:recent': [{ limit: number }, { ok: true; items: RecentNotification[] } | Failure];
  'platform:capabilities': [undefined, PlatformCapabilities | Failure];
  'platform:permissions': [undefined, OsPermissions | OsPermissionFailure];
  'platform:permission-request': [{ id: OsPermissionId }, { ok: true; id: OsPermissionId; state: OsPermissionState } | OsPermissionFailure];
  'platform:permission-settings': [{ id: OsPermissionId }, { ok: true; opened: string } | OsPermissionFailure];
  'phone:devices': [undefined, { ok: true; devices: PhoneDevice[] } | (Failure & { code?: string })];
  'phone:revoke': [string, { ok: boolean; code?: string }];
  'devices:list': [undefined, DeviceList | Failure];
  'devices:enrol-begin': [{ request: unknown; target: string }, { ok: true; reply: { deviceId: string; target: string; nonce: string }; code: string } | DeviceFailure | Failure];
  'devices:enrol-confirm': [string, { ok: true; device: TrustedDevice } | DeviceFailure | Failure];
  'devices:enrol-reject': [string, { ok: true } | DeviceFailure | Failure];
  'devices:revoke': [string, { ok: true } | DeviceFailure | Failure];
  'devices:set-permissions': [{ deviceId: string; permissions: DevicePermission[] }, { ok: true; device: TrustedDevice } | DeviceFailure | Failure];
  'devices:verify': [{ envelope: unknown; target: string }, DeviceVerified | DeviceFailure | Failure];
  /** A message for a phone, signed with this PC's key (`pcSig` added to the payload). */
  'devices:sign': [{ event: string; payload: Record<string, unknown>; pc: string }, { ok: true; payload: Record<string, unknown> } | DeviceFailure | Failure];
  'security:recent': [number, { ok: true; entries: SecurityEntry[] } | Failure];
  'security:verify': [undefined, { ok: true; intact: boolean; entries: number; chained: number; legacy: number; brokenAt?: number; ts?: string; reason?: 'edited' | 'missing_or_reordered' | 'unreadable' | 'unchained' | 'cut_at_end' } | Failure];
  'web-safety:get': [undefined, { ok: true; settings: { askBeforeImportant: boolean; redactPageText: boolean } } | Failure];
  'web-safety:set': [{ askBeforeImportant?: boolean; redactPageText?: boolean }, { ok: true; settings: { askBeforeImportant: boolean; redactPageText: boolean } } | Failure];
  // Local-only mode (electron/services/local-only.js, L01): off by default.
  'local-only:get': [undefined, { ok: true; on: boolean } | Failure];
  'local-only:set': [{ on: boolean }, { ok: true; on: boolean } | Failure];
  // Plans R2 / R8 (electron/services/area-select.js, cursor-ask.js): ask about an area, ask beside the mouse. Off by default.
  'ask-area:get': [undefined, import('../features/area-select/protocol').AskFeatureStatus | Failure];
  'ask-area:set': [{ on: boolean }, import('../features/area-select/protocol').AskFeatureStatus | Failure];
  'ask-area:open': [undefined, { ok: true; already?: boolean } | Failure];
  'cockpit-link:get': [undefined, CockpitLinkStatus | Failure];
  'cockpit-link:set': [{ on: boolean }, CockpitLinkStatus | Failure];
  'cockpit-link:renew': [undefined, CockpitLinkStatus | Failure];
  'cockpit-ui:page-closed': [undefined, { ok: true } | Failure];
  /** The home screen as it is now, for the cockpit; null only asks whether one is open. */
  'cockpit-ui:home': [import('../features/cockpit/protocol').CockpitHome | null, { ok: true; watch: boolean } | Failure];
  'cockpit-ui:said': [{ text: string }, { ok: true } | Failure];
  'cockpit-ui:get': [undefined, CockpitUiStatus | Failure];
  'cockpit-ui:set': [{ on: boolean }, CockpitUiStatus | Failure];
  /** "Restart now", only while `needsRestart`. */
  'cockpit-ui:restart': [undefined, { ok: true } | Failure];
  'cockpit-link:copy': [undefined, { ok: true; clearsInMs: number } | Failure];
  'ask-cursor:get': [undefined, import('../features/area-select/protocol').AskFeatureStatus | Failure];
  'ask-cursor:set': [{ on: boolean }, import('../features/area-select/protocol').AskFeatureStatus | Failure];
  'ask-overlay:page': [import('../features/area-select/protocol').OverlayMessage, import('../features/area-select/protocol').OverlayReply];
  'ask-relay:answer': [import('../features/area-select/protocol').RelayAnswer, { ok: true } | Failure];

  // Extra windows (features/windows)
  'get-info-panel-data': [string, InfoPanelData | null];
  'close-info-panel': [{ panelId: string }, Loose];
  'close-window': [undefined, Loose];
  'minimize-window': [undefined, Loose];

  // Jarvis Browser (electron/main/ipc/browser-handlers.js); every change also arrives as 'browser:event'
  'browser:list': [{ workspaceId?: string } | undefined, BrowserTabList];
  'browser:restore': [{ workspaceId: string }, BrowserTabList];
  'browser:new-tab': [{ workspaceId?: string; url?: string; activate?: boolean } | undefined, BrOk<{ tab: BrowserTab; activeId: string | null }>];
  'browser:close-tab': [{ tabId: string }, BrOk<{ tabId: string; activeId: string | null }>];
  'browser:switch-tab': [{ tabId: string }, BrOk<{ activeId: string; tab: BrowserTab }>];
  'browser:navigate': [{ tabId: string; input: string }, BrOk<{ tab: BrowserTab }>];
  'browser:back': [{ tabId: string }, BrOk<{ tabId: string }>];
  'browser:forward': [{ tabId: string }, BrOk<{ tabId: string }>];
  'browser:reload': [{ tabId: string }, BrOk<{ tabId?: string; tab?: BrowserTab }>];
  'browser:stop': [{ tabId: string }, BrOk<{ tabId: string }>];
  'browser:find': [{ tabId: string; text: string; forward?: boolean; findNext?: boolean }, BrOk<{ tabId: string; requestId: number }>];
  'browser:find-stop': [{ tabId: string }, BrOk<{ tabId: string }>];
  'browser:zoom': [{ tabId: string; level?: number; delta?: number; reset?: boolean }, BrOk<{ tabId: string; zoom: number }>];
  'browser:set-view': [{ workspaceId?: string; rect: BrowserRect | null; visible?: boolean }, BrOk<{ shown: boolean }>];
  'browser:overlay': [{ open: boolean; id?: string }, BrOk<{ hidden: boolean }>];
  'browser:release': [{ tabId: string }, BrOk<{ tabId: string; userControl: false }>];
  'browser:bookmarks': [{ folder?: string } | undefined, BrOk<{ bookmarks: BrowserBookmark[] }>];
  'browser:bookmark-add': [{ url: string; title?: string; folder?: string; workspaceId?: string }, BrOk<{ bookmark: BrowserBookmark; existed: boolean }>];
  'browser:bookmark-remove': [{ id: string }, BrOk<{ id: string }>];
  'browser:history': [{ query?: string; limit?: number; before?: number; workspaceId?: string } | undefined, BrOk<{ entries: BrowserHistoryEntry[] }>];
  'browser:history-clear': [{ since?: number } | undefined, BrOk<{ removed: number }>];
  'browser:downloads': [undefined, BrOk<{ downloads: BrowserDownload[] }>];
  'browser:download-cancel': [{ id: string }, BrOk<{ id: string }>];
  'browser:settings-get': [undefined, BrOk<{ settings: BrowserSettings }>];
  'browser:settings-set': [Partial<BrowserSettings>, BrOk<{ settings: BrowserSettings }>];
  'browser:clear-data': [{ history?: boolean } | undefined, BrOk<{ history: boolean }>];
  'browser:permission-answer': [{ id: string; allow: boolean }, BrOk<{ id: string; allow: boolean }>];
  'browser:permission-pending': [{ workspaceId?: string } | undefined, BrOk<{ asks: BrowserPermissionAsk[] }>];
  'browser:permissions': [undefined, BrOk<{ permissions: BrowserSitePermission[] }>];
  'browser:permission-revoke': [{ origin: string; permission?: BrowserPermissionName }, BrOk<{ removed: number }>];

  // Workspaces (electron/main/ipc/workspaces-handlers.js); every change also arrives as 'workspaces:event'
  'workspaces:list': [undefined, WsOk<{ activeId: string | null; workspaces: Workspace[]; closed: WorkspaceClosed[] }>];
  'workspaces:get': [{ id: string }, WsOk<{ workspace: Workspace }>];
  'workspaces:create': [{ title?: string; template?: WorkspaceTemplate; pinned?: boolean; activate?: boolean } | undefined, WsOk<{ workspace: Workspace; activeId: string | null }>];
  'workspaces:rename': [{ id: string; title: string }, WsOk<{ workspace: Workspace }>];
  'workspaces:close': [{ id: string }, WsOk<{ activeId: string | null; pruned: string[] }>];
  'workspaces:reopen': [{ id?: string } | undefined, WsOk<{ workspace: Workspace; activeId: string }>];
  'workspaces:duplicate': [{ id: string; title?: string }, WsOk<{ workspace: Workspace; activeId: string }>];
  'workspaces:reorder': [{ ids: string[] }, WsOk<{ order: string[] }>];
  'workspaces:pin': [{ id: string; pinned: boolean }, WsOk<{ order: string[] }>];
  'workspaces:switch': [{ id: string }, WsOk<{ activeId: string }>];
  'workspaces:open-panel': [{ workspaceId: string; type: string; title?: string; state?: Record<string, unknown>; position?: number }, WsOk<{ panel: WorkspacePanel }>];
  'workspaces:close-panel': [{ panelId: string }, WsOk<{ workspaceId: string }>];
  'workspaces:move-panel': [{ panelId: string; workspaceId?: string; position?: number }, WsOk<{ panel: WorkspacePanel }>];
  'workspaces:save': [{ workspaceId: string; layout?: Record<string, unknown>; activePanelId?: string | null; panels?: { id: string; title?: string; state?: Record<string, unknown> }[] }, WsOk<{ workspace: Workspace }>];
  // Visual Hub: save as a picture (electron/main/ipc/system-handlers.js); the answer is { success, path?, error? }
  'visual-hub-capture': [{ x: number; y: number; width: number; height: number }, VisualCaptureAnswer];
  'visual-hub-capture-page': [{ html: string; width?: number; height?: number; title?: string }, VisualCaptureAnswer];
  // SEC-03 step 3 (electron/services/hub-origin.js): the page kept in main for a frame of its own origin; `off` unless JARVIS_HUB_ORIGIN=1
  'visual-hub:page': [{ html: string }, { ok: true; url: string } | Failure];
  'workspaces:tasks': [{ workspaceId?: string } | undefined, WsOk<{ tasks: WorkspaceTaskLink[] }>];
  'workspaces:restore': [undefined, WsOk<{ activeId: string; recovered: boolean; healthy: boolean; problems: string[]; migrated: { from: number; to: number; applied: number } | null; workspaces: Workspace[]; closed: WorkspaceClosed[] }>];
}

export type InvokeChannel = keyof InvokeMap;

/** Events main → this page. */
/** A reminder tied to a situation (electron/services/context-reminders.js). */
export type ContextReminderRaw = { id: string; kind: 'app' | 'back' | 'call_end'; text: string; app?: string; createdAt: number };

export interface EventMap {
  /** An add-on's state changed, or install progress (electron/services/addons). */
  'addons:changed': AddonState;
  'geo:event': import('../services/geo').GeoEvent;
  'docindex:event': import('../services/docIndex').DocIndexEvent;
  'notes:event': import('../services/notesFolder').NotesEvent;
  'mail-calendar:event': import('../services/mailCalendar').MailEvent;
  'chrome:event': import('../services/chromeControl').ChromeEvent;
  'connectors:event': import('../services/connectors').ConnectorEvent;
  'notif-reader:event': import('../services/notifReader').NotifEvent;
  'meeting:event': import('../services/meeting').MeetingEvent;
  'home:event': import('../services/homeAssistant').HomeEvent;
  'boards:event': import('../services/boards').BoardsEvent;
  /** A self-awareness record was written or a proposal decided (main.js): the Self page reads again. Only the kind. */
  'self:event': { type: 'changed'; what: import('../services/selfAwareness').SelfRecordKind };
  'routines:event': import('../services/routines').RoutineEvent;
  // The floating window (features/presence, electron/services/desktop-presence.js).
  /** The whole-PC push-to-talk key (electron/services/push-to-talk.js `_emit`), sent to the main window only. */
  'ptt:event': { type?: string; at?: number };
  'presence:host-config': { frames?: boolean };
  'presence:command': { type: string; state?: 'down' | 'up'; held?: number; mode?: string; lane?: string };
  'presence:snapshot': import('../features/presence/protocol').PresenceSnapshot;
  'presence:frame': import('../features/presence/protocol').PresenceFrame;
  'presence:state': import('../features/presence/protocol').PresenceState;
  'gesture:state': GestureState;
  /** An urgent alert was just shown (electron/main.js `showNotification`): the window sounds the alarm. */
  'notify:urgent': { title: string };
  'gesture:to-hud': GestureHudMessage;
  'presence:visible': { visible?: boolean };
  /** The one emergency stop (electron/services/emergency-stop.js): 'stopping' at once, 'stopped' when every part answered. */
  'emergency-stop:event': { phase: 'stopping' | 'stopped'; reason: 'shortcut' | 'overlay' | 'floating' | 'voice' | 'app'; at: number; failed?: string[]; results?: Record<string, { ok?: boolean; skipped?: boolean; absent?: boolean; error?: string } & Record<string, unknown>> };
  /** Plan R6 teach by showing (electron/services/teach/recorder.js): the recording and its drafts changed. */
  'teach:event': { phase: 'state' | 'recording' | 'ready' | 'count' | 'stopped' | 'saved' | 'discarded'; steps?: number; reason?: string; draftId?: string | null; problem?: string; skill?: string; startedAt?: number };
  /** The wake word listener heard the name (main.js startWakeWord). */
  'wake-word-detected': { type?: string; text?: string; command?: string; mode?: string };
  /** The listener started or stopped without the switch being touched (pack installed or removed, Local-only switched): main.js announceWake. */
  'wake-word:state': { enabled: boolean; running: boolean; paused: 'no_pack' | 'local_only' | 'runtime' | null };
  'voice-beta:state': { state: EngineState; error: EngineError | null };
  /** A background task changed (voice-beta-manager `_onTask`). */
  'voice-beta:task': TaskSummary;
  /** The brain's provider health changed. */
  'voice-beta:brain-health': { changed?: string; state?: string };
  /** Freefall F16: Live mode started or stopped (voice-beta/live.js). */
  'voice-beta:live-state': { on: boolean; reason?: string; at: number };
  /** Roamies plan R11: a retired model was replaced and saved. */
  'voice-beta:model-replaced': { provider: string; from: string; to: string };
  /** Memory changed (memory-handlers.js broadcast): the Memory page refreshes. */
  'memory:event': { kind?: string; at?: number };
  /** A Visual Hub page being written (voice-beta-manager `_sendVisual`). */
  'voice-beta:visual': VisualEvent;
  /** A world brief's steps and result (voice-beta-manager `_sendWorld`). */
  'voice-beta:world': WorldEvent;
  /** The headlines were refreshed in the background (world-feed-handlers.js). */
  'world-feed:updated': WorldFeed & { changed?: boolean };
  /** Face Lock locked, unlocked or changed (facelock-manager `_emit`). */
  'facelock:event': FaceLockEvent;
  /** Who Jarvis is dealing with changed, or people were changed (identity/service.js `_emit`). */
  'identity:event': IdentityEvent;
  /** The engine asks before an irreversible action (voice-beta-manager `_onApprove`). */
  'voice-beta:approve': ApprovalAsk;
  /** A question was answered elsewhere, timed out or the engine went away (id null = all). */
  'voice-beta:approve-closed': { id?: string | null };
  /** A check refused one of the engine's screen actions (voice-beta/screen.js, overlay-marks.js cleanScreenMark). `part` >= 1: before a later part of a type / key call, so the earlier part(s) were sent. */
  'voice-beta:screen': { phase: 'check'; step: number; tool: string; check: 'fresh' | 'focus' | 'password' | 'refind' | 'effect' | 'stuck' | 'risky' | 'other'; ok: false; reason: string; at: number; part?: number };
  /** New copied text, offered while clipboard quick actions are on (main.js clipboard watcher). */
  'clipboard-actions:offer': { text?: string };
  /** The info panel's content changed (main.js open-info-panel). */
  'info-panel-updated': InfoPanelData;
  /** Trusted devices (electron/services/devices/index.js): the list or the waiting enrolment changed. */
  'devices:changed': Record<string, never>;
  /** Confirmed on this PC: tell the phone. */
  'devices:enrolled': { deviceId: string; target: string; permissions: DevicePermission[] };
  /** Refused on this PC, expired, or failed: tell the phone. */
  'devices:enrol-refused': { deviceId: string; target: string; code: string };
  /** Revoked: end its call, tell the phone. */
  'devices:revoked': { deviceId: string };
  /** Its permissions changed: end its call when `talk` went. */
  'devices:permissions': { deviceId: string; permissions: DevicePermission[] };
  /** A phone waits for the user to compare the code. */
  'devices:enrol-asked': { deviceId: string; name: string; platform: string };
  /** Plans R2 / R8: a question for the chat (area-select.js / cursor-ask.js relay), the selection window open or shut, the answer box's state. */
  'ask-relay:submit': import('../features/area-select/protocol').RelaySubmit;
  'ask-area:state': { open: boolean };
  /** This window stands in the cockpit and shows one page (electron/services/cockpit-pages.js); null: it has its own place again. */
  'cockpit:watch': { on: boolean };
  'cockpit:action': { id: string };
  'cockpit:tint': { colour: string };
  'cockpit:todo': import('../features/cockpit/protocol').CockpitTodoAct;
  'cockpit:page': { page: string | null; section?: string; colour?: string };
  'ask-overlay:update': import('../features/area-select/protocol').BubbleState;
  /** What the hand tracker sees (electron/services/gesture-control.js sanitizeTelemetry); null when it stops. Read by HandPanel.tsx readTelemetry. */
  'gesture:telemetry': unknown;
  /** One committed workspace change (electron/services/workspaces/events.js). */
  'workspaces:event': WorkspaceEvent;
  /** One Jarvis Browser change (electron/services/browser/controller.js). */
  'browser:event': BrowserEvent;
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

/** Status → Problems (electron/services/problems.js). */
export type ProblemKind = 'error' | 'failed' | 'unmet' | 'warning';
export interface ProblemItem {
  id: number;
  kind: ProblemKind;
  source: 'main' | 'engine' | 'page' | 'tool' | 'conversation' | 'work';
  title: string;
  detail: string;
  where: string;
  /** The likely cause, read from the message by the main process. */
  why: string;
  /** A first step to fix it ('' when unknown). */
  fix: string;
  asks: string[];
  count: number;
  firstAt: number;
  lastAt: number;
}
export type ProblemSummary = Record<ProblemKind, number>;
