'use strict';
// Written from docs/cleanroom/voice-beta.md section 1 (clean-room, 24 Dec 2026).
//
// Constants, id patterns and small pure cleaners used by the voice manager, its parts and a few
// other services. Nothing in here touches the disk, keeps state or starts a timer.

const path = require('path');
const { pythonSpawnEnv } = require('../python-runtime');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const MIB = 1024 * 1024;

/** A number from the environment, or the default when unset, zero or not a number. */
function num(name, dflt) {
  return Number(process.env[name]) || dflt;
}

/** Text: never null, trimmed, at most `limit` characters. */
function clean(value, limit) {
  return String(value ?? '').trim().slice(0, limit);
}

/** Marks an error as one a restart will not cure, without changing how it serialises. */
function markFatal(err) {
  Object.defineProperty(err, 'fatal', { value: true, enumerable: false, configurable: true, writable: true });
  return err;
}

const endings = () => new Set(['stopped', 'failed', 'done']);
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

// ── allowed values (orders that are contracts are kept as given) ───────────

const LISTS = {
  AIMS: ['off', 'claude', 'uitars'],
  APPROVALS: ['full-trust', 'ask'],
  AVAILABLE_PROVIDERS: ['anthropic', 'openrouter', 'gemini'],
  CHARACTER_TOOL_WORDS: [
    ...['read', 'write'].map((verb) => `${verb}_files`),
    'shell', 'web', 'screen', 'memory', 'messages', 'none',
  ],
  EARS: ['base', 'small'],
  EXTRA_PROVIDERS: ['ollama'],
  KEY_NAMES: ['gemini', 'geminiBackup', 'anthropic', 'groq', 'openrouter'],
  MEETING_RATES: [16, 24, 48].map((k) => k * 1000),
  MODES: ['cloud', 'custom'],
  PROVIDERS: ['anthropic', 'gemini', 'groq', 'openrouter', 'ollama'],
  SPEECH: ['cloud', 'offline', 'auto'],
  THINKING: ['low', 'medium', 'high'],
  VOICES: ['live', 'tts'],
};

const SETS = {
  LOCAL_BRAIN_HELD: new Set(['local_brain_off', 'local_brain_busy']),
  RUN_MODES: new Set(['classic', 'new']),
  RUN_ROUTES: new Set(['ollama', 'gemini', 'openrouter', 'anthropic']),
  RUN_STATUSES: new Set(['stopped', 'failed', 'completed']),
  // How one execution attempt ended (engine agent_runs.py): the rows of a run record's `attempts`.
  RUN_ATTEMPT_STATES: new Set(['ok', 'failed', 'refused', 'held', 'cancelled', 'interrupted', 'unfinished']),
  RUN_TRIGGERS: new Set(['notice', 'cue', 'user']),
  SOUL_MODES: new Set(['sleep', 'moment']),
  SOUL_STATUSES: endings(),
  SOUL_STEP_TOOLS: new Set(['write', 'read']),
  TASK_ACTIONS: new Set(['steer', 'priority', 'wrap_up', 'list', 'get', 'pause', 'resume', 'stop', 'cancel']),
  TASK_OPEN: new Set(['needs_input', 'running', 'queued']),
  TASK_STATES: new Set(['interrupted', 'needs_input', 'paused', 'running', 'queued', 'done', 'failed', 'stopped', 'cancelled']),
  VISUAL_KINDS: new Set(['meeting', 'page']),
  VISUAL_STATUSES: endings(),
  WORK_EVENT_KINDS: new Set(['done', 'job', 'step_failed', 'step', 'started']),
  WORK_INTENTS: new Set(['update', 'task']),
  WORK_ORIGINS: new Set(['followup', 'notice', 'task']),
  WORLD_STATUSES: endings(),
  WORLD_STEP_TOOLS: new Set(['write', 'search', 'read']),
};

// Whole-string patterns made from a character class and a length range.
const ALNUM = 'A-Za-z0-9';
const whole = (chars, min, max) => new RegExp(`^[${chars}]{${min},${max}}$`);
const hexGroups = [8, 4, 4, 4, 12].map((n) => `[0-9a-f]{${n}}`).join('-');

const PATTERNS = {
  WORK_ID: whole(`${ALNUM}_-`, 1, 64),
  TASK_ID: whole(`${ALNUM}_-`, 4, 64),
  CHARACTER_ID: whole(`${ALNUM}_-`, 1, 64),
  RUN_TOOL: whole(`${ALNUM}_.-`, 1, 64),
  CID: whole(`${ALNUM}_.-`, 1, 40),
  RUN_CHAT: whole(`${ALNUM}_.:-`, 1, 80),
  MODEL_ID: whole(`${ALNUM}._:/@-`, 1, 120),
  RUN_KIND: whole('a-z0-9_', 1, 40),
  TOOL_NAME: /^[a-z][a-z0-9_]{1,48}$/,
  IMAGE_MODEL_ID: /^[a-z0-9][a-z0-9._-]{1,79}$/,
  SESSION_ID: new RegExp(`^${hexGroups}$`),
  SOUL_IMAGE: new RegExp(`^data:image/(${['jpeg', 'png', 'webp'].join('|')});base64,[${ALNUM}+/=]+$`),
};

// Sizes and times, alphabetical.
const LIMITS = {
  ATTACHMENT_KEEP_MS: 14 * DAY,
  BUSY_MAX_MS: 30 * MINUTE,
  GATEWAY_TIMEOUT_MS: 15 * SECOND,
  LEGACY_CACHE_SWEEP_DELAY_MS: MINUTE,
  MAX_AGENT_MEMORY_CHARS: 40000,
  MAX_AGENT_TOOLS: 48,
  MAX_ATTACHMENT_BYTES: 50 * MIB,
  MAX_ATTACHMENTS: 5,
  MAX_AWARENESS_CHARS: 8000,
  MAX_FALLBACK: 3,
  MAX_HISTORY_TURN_CHARS: 1500,
  MAX_HISTORY_TURNS: 40,
  MAX_KEY_CHARS: 400,
  // One minute of 48 kHz, 16-bit audio in four channels, as base64, plus a little room.
  MAX_MEETING_AUDIO_B64: Math.ceil((60 * 48000 * 2 * 4) / 3) + 16,
  MAX_OLLAMA_MODELS: 200,
  MAX_PROMPT_CHARS: 6000,
  MAX_SOUL_IMAGE_CHARS: 4 * 1000 * 1000,
  MAX_SOUL_IMAGES: 4,
  MAX_SOUL_PROMPT_CHARS: 60000,
  MAX_SOUL_SYSTEM_CHARS: 18000,
  MAX_SOUL_TEXT_CHARS: 24000,
  MAX_SPEAKER_SAMPLE_B64: 1400 * 1000,
  MAX_URL_CHARS: 300,
  MAX_VISUAL_DELTA_CHARS: 20000,
  MAX_VISUAL_PROMPT_CHARS: 160000,
  MAX_VISUAL_SYSTEM_CHARS: 20000,
  MAX_WORK_TEXT_CHARS: 8000,
  MAX_WORLD_BRIEF_CHARS: 24000,
  MAX_WORLD_PROMPT_CHARS: 60000,
  MAX_WORLD_SEARCHES: 5,
  MAX_WORLD_SOURCES: 60,
  MAX_WORLD_SYSTEM_CHARS: 20000,
  MEETING_PIECE_TIMEOUT_MS: MINUTE,
  MEETING_SUMMARY_TIMEOUT_MS: 4 * MINUTE,
  MEMORY_ABOUT_MAX: 80,
  MEMORY_QUERY_MAX: 300,
  MEMORY_RESULT_MAX: 6000,
  MEMORY_TEXT_MAX: 1000,
  OLLAMA_TAGS_TIMEOUT_MS: 3 * SECOND,
  RUN_MAX_TOOLS: 20,
  RUN_MAX_ATTEMPTS: 60,
  STDERR_REPORT_CHARS: 4000,
  STDERR_REPORT_LINES: 20,
  STDERR_TAIL_LINES: 40,
};

// Read once at load; each can be tuned by an environment variable.
// The variable for X is JARVIS_VOICE_X.
const TUNABLE = Object.fromEntries(
  [['START_TIMEOUT_MS', 5], ['KEEP_WARM_MS', 2], ['WORK_KEEP_WARM_MS', 10], ['WORK_CLOUD_TTL_MS', 5]]
    .map(([name, minutes]) => [name, num(`JARVIS_VOICE_${name}`, minutes * MINUTE)]),
);

// Folder names under userData (they are on disk, so they never change).
const FOLDERS = { ATTACHMENTS_DIR: 'voice-beta-attachments', PYCACHE_DIR: 'voice-beta-pycache' };

const DEFAULT_MODELS = {
  ollama: 'qwen3:4b-instruct',
  groq: 'openai/gpt-oss-120b',
  gemini: 'gemini-3.5-flash-lite',
  openrouter: 'anthropic/claude-haiku-5.5',
  anthropic: 'claude-haiku-5-5',
};

const EXT_BY_MIME = Object.fromEntries(
  [['bmp', 'bmp'], ['gif', 'gif'], ['jpeg', 'jpg'], ['png', 'png'], ['webp', 'webp']]
    .map(([subtype, ext]) => [`image/${subtype}`, `.${ext}`]),
);

const WORLD_SEARCH_ASK = 'Give one story per line, saying what happened, the date, the place, and which site reported it.';

const { TASK_STATES } = SETS;
const { TASK_ID, RUN_TOOL, CID } = PATTERNS;
const FAIL_KIND = /^[a-z][a-z0-9_]{0,39}$/;

// ── providers, models, Ollama ──────────────────────────────────────────────

function isOpenRouterClaude(model) {
  return String(model).toLowerCase().startsWith('anthropic/');
}

function allowedModel(provider, model) {
  if (!PATTERNS.MODEL_ID.test(String(model ?? ''))) return false;
  const lower = String(model).toLowerCase();
  switch (provider) {
    case 'openrouter': return lower.startsWith('anthropic/');
    case 'gemini': return lower.startsWith('gemini-');
    default: return true;
  }
}

/** '' when empty, null when it may not be used, else `scheme://host[:port][/path]` without a trailing `/v1`. */
function cleanOllamaUrl(value) {
  const given = String(value ?? '').trim().slice(0, LIMITS.MAX_URL_CHARS).replace(/\/+$/, '');
  if (!given) return '';
  if (/[@?#]/.test(given)) return null;
  let parsed;
  try { parsed = new URL(given); } catch { return null; }
  const webScheme = ['http:', 'https:'].includes(parsed.protocol);
  if (!webScheme || !parsed.host || parsed.username || parsed.password) return null;
  const route = parsed.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
  return parsed.protocol + '//' + parsed.host + route;
}

function cleanFallback(value) {
  if (!Array.isArray(value)) return null;
  const picked = [];
  for (const entry of value) {
    const name = String(entry ?? '').trim().toLowerCase();
    if (!LISTS.PROVIDERS.includes(name)) return null;
    if (!picked.includes(name)) picked.push(name);
  }
  return picked.slice(0, LIMITS.MAX_FALLBACK);
}

const cleanKey = (value) => String(value ?? '').replace(/\s+/g, '').slice(0, LIMITS.MAX_KEY_CHARS);

const hint = (key) => (key ? '\u2026' + String(key).slice(-4) : '');

function localBrainSkipLine(job, code) {
  const why = { local_brain_busy: 'busy (it is answering someone)', local_brain_off: 'slow (not answering in time)' }[code];
  return why ? `[VoiceBeta] background ${job} skipped — local brain ${why}` : null;
}

function cidOf(message) {
  if (!message || message.cid === undefined) return '';
  const id = String(message.cid);
  return CID.test(id) ? id : '';
}

// ── background tasks ───────────────────────────────────────────────────────

const cut = (value, n) => String(value ?? '').slice(0, n);

function numberOrNull(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function stepOf(raw, self) {
  const step = isPlainObject(raw) ? raw : {};
  const out = { text: cut(step.text, 160), status: cut(step.status, 20) };
  if (self && typeof step.check === 'string' && step.check) out.check = cut(step.check, 20);
  return out;
}

const ROLES = new Set(['research', 'browser', 'map', 'coding', 'file', 'monitoring']);
const LOCK = /^(workspace|tab):(active|[A-Za-z0-9_]{1,40})$/;

function historyEntry(h) {
  return {
    at: typeof h.at === 'number' && Number.isFinite(h.at) ? h.at : null,
    from: TASK_STATES.has(h.from) ? h.from : '',
    to: h.to,
    reason: cut(h.reason, 120),
  };
}

function addCoordination(out, raw) {
  if (ROLES.has(raw.role)) out.role = raw.role;
  if (typeof raw.workspace_id === 'string' && /^w_[0-9a-f]{16}$/.test(raw.workspace_id)) out.workspaceId = raw.workspace_id;
  if (Array.isArray(raw.depends_on)) out.dependsOn = raw.depends_on.filter((d) => typeof d === 'string' && TASK_ID.test(d)).slice(0, 8);
  if (raw.waiting !== undefined && raw.waiting !== null) out.waiting = cut(raw.waiting, 200);
  if (Array.isArray(raw.locks)) out.locks = raw.locks.filter((l) => typeof l === 'string' && LOCK.test(l)).slice(0, 8);
  if (Array.isArray(raw.history)) {
    out.history = raw.history.filter((h) => isPlainObject(h) && TASK_STATES.has(h.to)).slice(-12).map(historyEntry);
  }
}

/** The part of an engine task the page may see; `self` adds the self-awareness extras. */
function taskSummary(raw, { self = false } = {}) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !TASK_ID.test(raw.id)) return null;
  const extras = self === true;
  const out = {
    id: raw.id,
    agent: cut(raw.agent, 40),
    goal: cut(raw.goal, 200),
    status: TASK_STATES.has(raw.status) ? raw.status : 'queued',
    reason: cut(raw.reason, 120),
    priority: ['low', 'normal', 'high'].includes(raw.priority) ? raw.priority : 'normal',
    deadline: cut(raw.deadline, 40),
    rounds: numberOrNull(raw.rounds),
    maxRounds: numberOrNull(raw.max_rounds),
    minutes: numberOrNull(raw.minutes),
    maxMinutes: numberOrNull(raw.max_minutes),
    steps: (Array.isArray(raw.steps) ? raw.steps.slice(0, 30) : []).map((s) => stepOf(s, extras)),
  };
  if (extras && isPlainObject(raw.workflow) && typeof raw.workflow.approved === 'boolean') out.workflow = { approved: raw.workflow.approved };
  if (extras && typeof raw.brain === 'string' && raw.brain.trim()) out.brain = raw.brain.trim().slice(0, 80);
  const updated = numberOrNull(raw.updated);
  Object.assign(out, {
    evidence: numberOrNull(raw.evidence) ?? 0,
    question: cut(raw.question, 400),
    progress: cut(raw.progress, 300),
    result: cut(raw.result, 600),
    updated: updated === null ? cut(raw.updated, 40) : updated,
  });
  addCoordination(out, raw);
  return out;
}

/** The task without the self-awareness extras (the same object when it has none). */
function plainTask(task) {
  if (!isPlainObject(task)) return task;
  const hasCheck = (s) => isPlainObject(s) && 'check' in s;
  const steps = Array.isArray(task.steps) ? task.steps : null;
  if (!('workflow' in task) && !('brain' in task) && !(steps && steps.some(hasCheck))) return task;
  const copy = { ...task };
  delete copy.workflow;
  delete copy.brain;
  if (steps) {
    copy.steps = steps.map((s) => {
      if (!hasCheck(s)) return s;
      const bare = { ...s };
      delete bare.check;
      return bare;
    });
  }
  return copy;
}

// ── self-awareness facts ───────────────────────────────────────────────────

function wholeCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.floor(value), 10000);
}

function selfRunFacts(raw) {
  if (!isPlainObject(raw)) return null;
  let checks = null;
  if (isPlainObject(raw.checks)) {
    const four = ['seen', 'receipt', 'asked', 'missing'].map((k) => [k, wholeCount(raw.checks[k])]);
    if (four.every(([, v]) => v !== null)) checks = Object.fromEntries(four);
  }
  const failKinds = [];
  for (const item of Array.isArray(raw.fail_kinds) ? raw.fail_kinds : []) {
    if (failKinds.length >= 10) break;
    if (!isPlainObject(item) || typeof item.tool !== 'string' || !RUN_TOOL.test(item.tool)) continue;
    failKinds.push({ tool: item.tool, kind: typeof item.kind === 'string' && FAIL_KIND.test(item.kind) ? item.kind : '' });
  }
  return { checks, failKinds, claimsHeld: wholeCount(raw.claims_held) };
}

function selfFact(raw) {
  if (!isPlainObject(raw) || raw.kind !== 'fallback') return null;
  if (raw.where !== 'turn' && raw.where !== 'task') return null;
  const failed = clean(raw.failed, 80);
  const using = clean(raw.using, 80);
  if (!failed || !using) return null;
  const fact = {
    kind: 'fallback',
    where: raw.where,
    failed,
    using,
    reason: typeof raw.reason === 'string' && FAIL_KIND.test(raw.reason) ? raw.reason : '',
  };
  if (raw.where === 'task' && typeof raw.task === 'string' && TASK_ID.test(raw.task)) fact.task = raw.task;
  return fact;
}

// ── files ──────────────────────────────────────────────────────────────────

const RESERVED_NAMES = new Set(['aux', 'con', 'nul', 'prn']);
const NOT_IN_NAMES = new Set('<>:"/\\|?*'.split(''));

function reservedOnWindows(name) {
  const stem = name.split('.')[0].toLowerCase();
  return RESERVED_NAMES.has(stem) || /^(com|lpt)[0-9]$/.test(stem);
}

function safeFileName(name, mimeType) {
  const lastPart = String(name ?? '').split(/[\\/]/).pop();
  let base = Array.from(lastPart, (ch) => (ch.charCodeAt(0) < 32 || NOT_IN_NAMES.has(ch) ? '_' : ch)).join('');
  base = base.replace(/[. ]+$/, '').trim();
  if (base.replace(/\./g, '') === '') base = 'attachment';
  if (reservedOnWindows(base)) base = '_' + base;
  if (path.extname(base) === '' && EXT_BY_MIME[mimeType]) base += EXT_BY_MIME[mimeType];
  const MAX = 120;
  if (base.length <= MAX) return base;
  const ext = path.extname(base);
  const tail = ext.length <= 16 ? ext : '';
  return base.slice(0, MAX - tail.length) + tail;
}

// ── memory answers, character tools ────────────────────────────────────────

function pickMemory(out, keys) {
  if (!isPlainObject(out)) return { ok: false, code: 'memory_failed', message: 'Memory gave no usable answer.' };
  const picked = { ok: out.ok === true };
  if (!picked.ok) picked.code = clean(out.code || out.reason || 'memory_failed', 40);
  for (const key of keys || []) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) continue;
    const value = out[key];
    picked[key] = typeof value === 'string' ? value.slice(0, 400) : value === true;
  }
  return picked;
}

function characterTools(raw) {
  if (!Array.isArray(raw)) return [];
  const words = LISTS.CHARACTER_TOOL_WORDS.filter((w) => raw.includes(w));
  return words.length > 1 ? words.filter((w) => w !== 'none') : words;
}

// ── engine start ───────────────────────────────────────────────────────────

/** Variables of the user's own Claude Code setup; the engine must never inherit them. */
const isClaudeSetting = (name) => /^(anthropic_|claude_|claudecode)/i.test(name);

function engineLaunch({ runtime, userDataDir, baseEnv, token, parentPid, logPath, spawnedAt = Date.now() }) {
  const shipped = Boolean(runtime.bytecode);
  const ours = {
    JARVIS_VOICE_AGENT_HOME: path.join(userDataDir, 'voice-beta-agent'),
    JARVIS_VOICE_LOG: logPath,
    JARVIS_VOICE_PARENT_PID: String(parentPid),
    JARVIS_VOICE_SPAWNED_AT: String(spawnedAt),
    JARVIS_VOICE_TOKEN: token,
    PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  const env = Object.assign(pythonSpawnEnv(baseEnv, runtime), ours);
  const dropped = ['PYTHONPATH', 'PYTHONHOME', ...Object.keys(env).filter(isClaudeSetting)];
  if (shipped) dropped.push('PYTHONOPTIMIZE', 'PYTHONPYCACHEPREFIX');
  for (const name of dropped) delete env[name];
  if (!shipped) env.PYTHONPYCACHEPREFIX = path.join(userDataDir, FOLDERS.PYCACHE_DIR);
  return { shipped, env, args: shipped ? ['-B', runtime.server] : [runtime.server] };
}

function startTiming({ startedAt, engineWaitMs, gatewayMs, now = Date.now() }) {
  const ms = (v) => Math.max(0, Math.round(v));
  const timing = { engine_wait_ms: Number.isFinite(engineWaitMs) ? ms(engineWaitMs) : 0 };
  if (Number.isFinite(gatewayMs)) timing.gateway_ms = ms(gatewayMs);
  const sinceClick = now - startedAt;
  if (Number.isFinite(sinceClick) && sinceClick >= 0 && sinceClick < 10 * MINUTE) timing.since_click_ms = sinceClick;
  return timing;
}

/** Where builds before the shipped bytecode left .pyc files for this source folder, or null. */
function legacyBytecodeDir(userDataDir, sourceRoot) {
  if (!userDataDir || !sourceRoot) return null;
  const cacheRoot = path.join(userDataDir, FOLDERS.PYCACHE_DIR);
  // The source folder's absolute path, with no drive letter and no leading slashes, mirrored under it.
  let mirrored = path.resolve(sourceRoot);
  if (/^[A-Za-z]:/.test(mirrored)) mirrored = mirrored.slice(2);
  while (mirrored.startsWith('/') || mirrored.startsWith('\\')) mirrored = mirrored.slice(1);
  if (mirrored === '') return null;
  const spot = path.join(cacheRoot, mirrored);
  const fromRoot = path.relative(cacheRoot, spot);
  if (fromRoot === '' || fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) return null;
  return { prefix: cacheRoot, target: spot };
}

module.exports = Object.assign(
  {},
  TUNABLE,
  LIMITS,
  LISTS,
  SETS,
  PATTERNS,
  FOLDERS,
  {
    DEFAULT_MODELS,
    EXT_BY_MIME,
    WORLD_SEARCH_ASK,
    allowedModel,
    characterTools,
    cidOf,
    clean,
    cleanFallback,
    cleanKey,
    cleanOllamaUrl,
    engineLaunch,
    hint,
    isOpenRouterClaude,
    legacyBytecodeDir,
    localBrainSkipLine,
    markFatal,
    num,
    pickMemory,
    plainTask,
    safeFileName,
    selfFact,
    selfRunFacts,
    startTiming,
    taskSummary,
  },
);
