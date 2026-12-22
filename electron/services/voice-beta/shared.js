'use strict';
// Limits, ids and small cleaners for the voice engine manager (../voice-beta-manager.js) and its
// parts in this folder. Split out of voice-beta-manager.js; it imports them all back.

const path = require('path');
const { pythonSpawnEnv } = require('../python-runtime');

const num = (name, dflt) => Number(process.env[name]) || dflt;
// Tag an engine start error as "retrying will not help" (supervisor gives up at once).
// Not enumerable, so the error object the renderer gets stays { code, message }.
const markFatal = (error) => Object.defineProperty(error, 'fatal', { value: true, enumerable: false });
// Engine ko uthne ke liye zyada se zyada itna waqt. Garam machine par ~8 s;
// thandi disk par (boot ke foran baad, antivirus scan) kai guna — naapa (15 Oct
// 2026): dev PC par bhi bina cache 60 s. Naye PC par pehli dafa antivirus
// runtime ki ~12,000 files parhta hai; 120 s wahan kam tha.
const START_TIMEOUT_MS = num('JARVIS_VOICE_START_TIMEOUT_MS', 5 * 60 * 1000);
// User Beta se nikle to engine itni der garam rahe.
const KEEP_WARM_MS = num('JARVIS_VOICE_KEEP_WARM_MS', 2 * 60 * 1000);
// Classic ki baat-cheet band hui: engine (aur desk ka dimagh — pichle kaam ki yaad)
// itni der garam, taake jaldi wapas aayein to pehla kaam foran shuru ho.
const WORK_KEEP_WARM_MS = num('JARVIS_VOICE_WORK_KEEP_WARM_MS', 10 * 60 * 1000);
// Classic ke kaam ke liye Cloud gateway ka "session" jawab (plan + model) itni der
// yaad: pehle HAR agent_task (chalte kaam mein hukm bhi) gateway tak jata tha (~1–3 s).
const WORK_CLOUD_TTL_MS = num('JARVIS_VOICE_WORK_CLOUD_TTL_MS', 5 * 60 * 1000);
const STDERR_TAIL_LINES = 40;
// Ghalti ke paigham mein stderr ki itni aakhri lines (poora Python traceback aa jaye).
const STDERR_REPORT_LINES = 20;
const STDERR_REPORT_CHARS = 4000;
const PROVIDERS = ['anthropic', 'gemini', 'groq', 'openrouter', 'ollama'];
// 14 Oct 2026: Custom API par dimagh SIRF Claude — Anthropic ki apni key
// par, ya OpenRouter par (sirf Claude ke models). Dono Claude SDK chalate hain, kaam
// bhi karte hain. Groq Settings se hata (engine us ke liye ab bhi tayyar hai).
// 7 Nov 2026: teesra dimagh Gemini — zyada tar customers muft Gemini key hi
// lagate hain. Wohi Claude Code harness (PC ka kaam, screen ke haath), model Gemini:
// engine ka pul (jarvis_voice/gemini_relay.py) Claude ki zubaan Google ki zubaan mein
// badalta hai. Ek hi Gemini key par sab: awaaz + dimagh.
const AVAILABLE_PROVIDERS = ['anthropic', 'openrouter', 'gemini'];
// Dec 2026 (roadmap W1): the owner's own Ollama server as the brain — the Claude Agent SDK
// talks to it directly (Ollama >= 0.14 speaks the Anthropic Messages API). The prebuilt
// Settings screen does not list it yet, so it is selectable through voice-beta:save-config
// ({provider: 'ollama', ollamaUrl, models: {ollama}}) without showing up in availableProviders.
const EXTRA_PROVIDERS = ['ollama'];
// Cross-provider fallback ladder: at most this many spare brains after the main one.
const MAX_FALLBACK = 3;
const THINKING = ['low', 'medium', 'high'];
// Raasta: 'cloud' = Jarvis Cloud, 'custom' = user ki apni keys.
const MODES = ['cloud', 'custom'];
// Custom API par awaaz: 'live' = Gemini Live (muft key par bhi, ada kam),
// 'tts' = Gemini 3.8 TTS (poori ada, key par requests ki tang hadd).
const VOICES = ['live', 'tts'];
// Speech path (engine offline_voice.py): cloud (default) / offline (sherpa-onnx on this PC) / auto.
const SPEECH = ['cloud', 'offline', 'auto'];
// Approvals (Settings > Safety, engine approval.py): 'full-trust' (default) = Jarvis's own on-screen questions
// are off, the hard-deny list and the after-untrusted-content questions stay; 'ask' = the earlier questions.
const APPROVALS = ['full-trust', 'ask'];
const EARS = ['base', 'small']; // offline Whisper: base (fast) / small (more accurate, slower)
// Pictures (engine images.py): the user's chosen picture model id; '' = the engine catalogue's default
// (jarvis_voice/model_catalog.py IMAGE_MODELS). Only the id's shape is checked here: the list lives in the engine.
const IMAGE_MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,79}$/;
const GATEWAY_TIMEOUT_MS = 15 * 1000;
// Har provider ka pehla model. User Settings mein badal sakta hai; list engine
// provider se khud laata hai (key ke saath), ye sirf shuruaat hai.
// Naapa hua (12 Oct 2026, poori baat-cheet ka median jawab): Claude Haiku 5.5
// 2.6 s, Gemini 3.5 Flash-Lite 2.3 s, Gemini 3.8 Flash 3.4 s.
const DEFAULT_MODELS = {
  anthropic: 'claude-haiku-5-5',
  gemini: 'gemini-3.5-flash-lite',
  groq: 'openai/gpt-oss-120b',
  // OpenRouter par wohi Claude Haiku (tez, sasta, aur PC par kaam bhi).
  openrouter: 'anthropic/claude-haiku-5.5',
  // A common Ollama tag; the owner picks his own from the server's list (check-provider).
  ollama: 'qwen3:4b-instruct',
};
// `openrouter` = OpenRouter dimagh ki key (Beta ki apni, warna app ki Settings wali).
const KEY_NAMES = ['gemini', 'geminiBackup', 'anthropic', 'groq', 'openrouter'];
// Screen control: 'off' = dimagh ko mouse / keyboard nahi milte; 'claude' =
// Claude pixel khud batata hai; 'uitars' = Claude cheez batata hai aur UI-TARS
// (OpenRouter key par) us ki jagah dhoondta hai.
const AIMS = ['off', 'claude', 'uitars'];
const MAX_KEY_CHARS = 400;
const MODEL_ID = /^[A-Za-z0-9._:/@-]{1,120}$/;
/** OpenRouter par sirf Claude ke models ("anthropic/…") — wohi Claude SDK chalata hai. */
const isOpenRouterClaude = (model) => String(model || '').toLowerCase().startsWith('anthropic/');
/** Ye model is provider par chal sakta hai? (Gemini par sirf Gemini ke naam — "gemini-…".) */
const allowedModel = (provider, model) => MODEL_ID.test(model)
  && (provider !== 'openrouter' || isOpenRouterClaude(model))
  && (provider !== 'gemini' || /^gemini-/i.test(model));
const CHARACTER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PROMPT_CHARS = 6000;
const MAX_URL_CHARS = 300;
// The "AI brain" card's Check button (ollamaModels): a quick answer or none.
const OLLAMA_TAGS_TIMEOUT_MS = 3000;
const MAX_OLLAMA_MODELS = 200;
/**
 * The Ollama server's base URL, cleaned — or null when it is not a plain server address:
 * http(s) only, no credentials (they would land in logs and the SDK's env), no query.
 * '' = not set. A pasted ".../v1" is dropped (the SDK adds /v1/messages itself).
 * Same rules as the engine (config.py `ollama_url`).
 */
function cleanOllamaUrl(value) {
  const text = String(value ?? '').trim().slice(0, MAX_URL_CHARS).replace(/\/+$/, '');
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || text.includes('@')) return null;
  if (url.search || url.hash || !url.hostname) return null;
  const pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  return `${url.protocol}//${url.host}${pathname}`;
}
// Agent (dimagh Claude ho to wo kaam bhi karta hai): renderer Jarvis ke apne
// tools ka naqsha aur yaadash ka card bhejta hai. Yahan sirf haddein; har cheez
// ki asli jaanch engine karta hai (jarvis_voice/config.py `_parse_agent`).
// In step with jarvis_voice/config.py MAX_TOOLS (the engine refuses more).
const MAX_AGENT_TOOLS = 48;
const MAX_AGENT_MEMORY_CHARS = 40000;
// Awareness ka block (is lamhe ka haal + diary) — engine bhi isi hadd par kat-ta hai (config.py).
const MAX_AWARENESS_CHARS = 8000;
// Khuli chat ki pichli baat (config.py MAX_HISTORY_* — wahan asli hadd).
const MAX_HISTORY_TURNS = 40;
const MAX_HISTORY_TURN_CHARS = 1500;
// Chat ki "notebook" (Claude Agent SDK ka session) — UUID hi. Engine isi naam se
// resume karta hai (agent.py); file JARVIS_VOICE_AGENT_HOME/projects/*/<id>.jsonl.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{1,48}$/;
// Classic ka kaam (engine work.py): desk / kaam ke naam aur hukm ki lambai.
const WORK_ID = /^[A-Za-z0-9_-]{1,64}$/;
// Engine refusal codes for a background job on a local (Ollama) brain (engine bg_gate.py):
// the user's turn comes first, so these are expected and logged as one plain "skipped" line.
const LOCAL_BRAIN_HELD = new Set(['local_brain_busy', 'local_brain_off']);
/** The one log line for a background job held back by the local brain (null = not held). */
function localBrainSkipLine(job, code) {
  if (!LOCAL_BRAIN_HELD.has(code)) return null;
  return `[VoiceBeta] background ${job} skipped — local brain ${code === 'local_brain_busy' ? 'busy' : 'slow'} (the user's turn comes first)`;
}
const MAX_WORK_TEXT_CHARS = 8000;
const WORK_EVENT_KINDS = new Set(['started', 'step', 'step_failed', 'job', 'done']);
// Kaam kahan se aaya: Gemini ka diya / peeche ka command khatam / aakhir mein joda hukm (work.py).
const WORK_ORIGINS = new Set(['task', 'notice', 'followup']);
const TASK_ACTIONS = new Set(['list', 'get', 'pause', 'resume', 'cancel', 'stop', 'wrap_up', 'steer', 'priority']);
const TASK_ID = /^[A-Za-z0-9_-]{4,64}$/;
// Correlation id of an engine turn / work task / background task (B5, engine logcid.py).
const CID = /^[A-Za-z0-9_.-]{1,40}$/;
const cidOf = (message) => (CID.test(String(message?.cid || '')) ? String(message.cid) : '');
// 'interrupted' (Phase H): left mid-work by a restart, waits for the user's resume (jarvis_voice/tasks/store.py).
const TASK_STATES = new Set(['queued', 'running', 'paused', 'done', 'failed', 'cancelled', 'stopped', 'needs_input', 'interrupted']);
// Phase G coordination fields (jarvis_voice/tasks/coordinator.py): shapes the page may receive.
const TASK_ROLES = new Set(['research', 'browser', 'map', 'coding', 'file', 'monitoring']);
const WORKSPACE_ID = /^w_[0-9a-f]{16}$/;
const LOCK_NAME = /^(workspace|tab):(active|[A-Za-z0-9_]{1,40})$/;
// Not finished and not parked by the user: what stops being true when the engine goes away.
const TASK_OPEN = new Set(['queued', 'running', 'needs_input']);
/**
 * A summary kept from while self-awareness was on, as it goes out once it is off: without the
 * extra fields (a step's `check`, `workflow`, `brain`). The same object when it has none of them.
 */
function plainTask(task) {
  if (!task || typeof task !== 'object') return task;
  const steps = Array.isArray(task.steps) ? task.steps : [];
  if (!('workflow' in task) && !('brain' in task) && !steps.some((st) => st && 'check' in st)) return task;
  const { workflow: _workflow, brain: _brain, ...rest } = task;
  return { ...rest, steps: steps.map((st) => { const { check: _check, ...plain } = st || {}; return plain; }) };
}

/**
 * Only known fields, plain types and capped text reach the page.
 * `self: true` (self-awareness is switched on, services/self): a step's `check` and a workflow's
 * `approved` are kept too. Without it the summary is exactly what it was before that feature, so
 * the page and the phone receive nothing new while the switch is off.
 */
function taskSummary(raw, { self = false } = {}) {
  if (!raw || typeof raw !== 'object' || !TASK_ID.test(String(raw.id || ''))) return null;
  const withSelf = self === true;
  const text = (v, n) => String(v ?? '').slice(0, n);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    id: String(raw.id),
    agent: text(raw.agent, 40),
    goal: text(raw.goal, 200),
    status: TASK_STATES.has(raw.status) ? raw.status : 'queued',
    reason: text(raw.reason, 120),
    priority: ['low', 'normal', 'high'].includes(raw.priority) ? raw.priority : 'normal',
    deadline: text(raw.deadline, 40),
    rounds: num(raw.rounds), maxRounds: num(raw.max_rounds),
    minutes: num(raw.minutes), maxMinutes: num(raw.max_minutes),
    // `check` (workflow.py: 'seen' when the step's effect was looked at afterwards) only where the engine sent one, and only with `self`.
    steps: Array.isArray(raw.steps) ? raw.steps.slice(0, 30).map((st) => ({ text: text(st?.text, 160), status: text(st?.status, 20), ...(withSelf && typeof st?.check === 'string' && st.check ? { check: text(st.check, 20) } : null) })) : [],
    // A workflow's plan: approved by the user or not yet (only where the engine sent it, and only with `self`).
    ...(withSelf && raw.workflow && typeof raw.workflow === 'object' && typeof raw.workflow.approved === 'boolean' ? { workflow: { approved: raw.workflow.approved } } : null),
    // The brain the task runs on, by its label (only where the engine named one, and only with `self`): for its decision record.
    ...(withSelf && typeof raw.brain === 'string' && raw.brain.trim() ? { brain: text(raw.brain.trim(), 80) } : null),
    evidence: num(raw.evidence) || 0,
    question: text(raw.question, 400),
    progress: text(raw.progress, 300),
    result: text(raw.result, 600),
    updated: num(raw.updated) ?? text(raw.updated, 40),
    ...coordinationOf(raw, text, num),
  };
}
/**
 * Self-awareness (services/self reflection.js): what the engine adds to a "run" event while its
 * switch is on (jarvis_voice/self_state.py `run_facts`). Counts, tool names and error classes
 * only; anything else is dropped. null when the engine sent nothing usable.
 */
const SELF_CHECKS = ['seen', 'receipt', 'asked', 'missing'];
const SELF_CLASS = /^[a-z][a-z0-9_]{0,39}$/;
const SELF_MAX_FAILS = 10;
function selfRunFacts(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const whole = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 10000) : null);
  const src = raw.checks && typeof raw.checks === 'object' && !Array.isArray(raw.checks) ? raw.checks : null;
  const checks = src ? Object.fromEntries(SELF_CHECKS.map((name) => [name, whole(src[name])])) : null;
  const failKinds = [];
  for (const item of Array.isArray(raw.fail_kinds) ? raw.fail_kinds : []) {
    if (failKinds.length >= SELF_MAX_FAILS) break;
    const tool = typeof item?.tool === 'string' && RUN_TOOL.test(item.tool) ? item.tool : '';
    if (!tool) continue;
    failKinds.push({ tool, kind: typeof item.kind === 'string' && SELF_CLASS.test(item.kind) ? item.kind : '' });
  }
  return {
    // null = the engine did not send every count: "not measured", never a zero.
    checks: checks && SELF_CHECKS.every((name) => checks[name] != null) ? checks : null,
    failKinds,
    claimsHeld: whole(raw.claims_held),
  };
}

/**
 * Self-awareness (services/self decisions.js): the engine's "self_fact" event
 * (jarvis_voice/self_state.py `fact`). Only the kinds listed here, and only their own fields.
 *   fallback  { where: 'turn' | 'task', failed, using, reason, task? }: a brain failed and the next one was taken
 */
function selfFact(raw) {
  if (!raw || typeof raw !== 'object' || raw.kind !== 'fallback') return null;
  const where = raw.where === 'task' ? 'task' : raw.where === 'turn' ? 'turn' : '';
  const failed = clean(raw.failed, 80);
  const using = clean(raw.using, 80);
  if (!where || !failed || !using) return null;
  const fact = { kind: 'fallback', where, failed, using, reason: typeof raw.reason === 'string' && SELF_CLASS.test(raw.reason) ? raw.reason : '' };
  if (where === 'task' && TASK_ID.test(String(raw.task || ''))) fact.task = String(raw.task);
  return fact;
}

/**
 * Phase G: role, workspace link, dependencies, why it waits, the locks it holds and its status
 * history — each only when the engine sent a non-empty value, so a task without them looks
 * exactly as before.
 */
function coordinationOf(raw, text, num) {
  const out = {};
  if (TASK_ROLES.has(raw.role)) out.role = raw.role;
  if (WORKSPACE_ID.test(String(raw.workspace_id || ''))) out.workspaceId = String(raw.workspace_id);
  const deps = Array.isArray(raw.depends_on) ? raw.depends_on.filter((d) => TASK_ID.test(String(d || ''))).slice(0, 8).map(String) : [];
  if (deps.length) out.dependsOn = deps;
  if (raw.waiting) out.waiting = text(raw.waiting, 200);
  const locks = Array.isArray(raw.locks) ? raw.locks.filter((l) => LOCK_NAME.test(String(l || ''))).slice(0, 8).map(String) : [];
  if (locks.length) out.locks = locks;
  const history = Array.isArray(raw.history) ? raw.history.slice(-12).filter((h) => h && typeof h === 'object' && TASK_STATES.has(h.to)).map((h) => ({
    at: num(h.at), from: TASK_STATES.has(h.from) ? h.from : '', to: h.to, reason: text(h.reason, 120),
  })) : [];
  if (history.length) out.history = history;
  return out;
}
const WORK_INTENTS = new Set(['task', 'update', 'resume']);
// Visual Hub ka drawer (engine visual.py): wohi dimagh, bina tools ke, sirf likhai.
// 'meeting': the summary of a meeting the user recorded (meeting-notes.js) — answered here, never sent to the window.
const VISUAL_KINDS = new Set(['page', 'meeting']);
// Meeting notes (meeting-notes.js): one piece of audio (base64 PCM16, <= 60 s at 48 kHz) and the summary's waits.
const MAX_MEETING_AUDIO_B64 = Math.ceil((60 * 48000 * 2 * 4) / 3) + 16;
// One enrolment recording for a speaker print: the engine takes up to 1,400,000 base64 characters.
const MAX_SPEAKER_SAMPLE_B64 = 1_400_000;
const MEETING_RATES = [16000, 24000, 48000];
const MEETING_PIECE_TIMEOUT_MS = 60 * 1000;
const MEETING_SUMMARY_TIMEOUT_MS = 4 * 60 * 1000;
const VISUAL_STATUSES = new Set(['done', 'failed', 'stopped']);
const MAX_VISUAL_SYSTEM_CHARS = 20000;
const MAX_VISUAL_PROMPT_CHARS = 160000;
// Ek delta (engine 50 ms ke lafz jama karta hai) — is se lamba kuch aaye to kata hua.
const MAX_VISUAL_DELTA_CHARS = 20000;
// Your world ka brief (engine world.py): wohi dimagh — yaadein parhta, web par dhoondta, brief likhta.
const WORLD_STATUSES = new Set(['done', 'failed', 'stopped']);
const WORLD_STEP_TOOLS = new Set(['read', 'search', 'write']);
const MAX_WORLD_SYSTEM_CHARS = 20000;
const MAX_WORLD_PROMPT_CHARS = 60000;
const MAX_WORLD_BRIEF_CHARS = 24000;
const MAX_WORLD_SOURCES = 60;
// Ek brief mein web searches (engine ki apni sakht hadd bhi yehi: world.py MAX_SEARCHES).
const MAX_WORLD_SEARCHES = 5;
// Jarvis ki Ruh (engine soul.py): awareness ka dimagh Claude Agent SDK par.
const SOUL_MODES = new Set(['moment', 'sleep']);
const SOUL_STATUSES = new Set(['done', 'failed', 'stopped']);
const SOUL_STEP_TOOLS = new Set(['read', 'write']);
// Engine ki hadd 24k; yaadash ki official hidayat (rules) main process yahin jodta hai.
const MAX_SOUL_SYSTEM_CHARS = 18000;
const MAX_SOUL_PROMPT_CHARS = 60000;
const MAX_SOUL_IMAGES = 4;
const MAX_SOUL_IMAGE_CHARS = 4000000;
const MAX_SOUL_TEXT_CHARS = 24000;
const SOUL_IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
// Dimagh ke topic ke saath search ko ye hidayat: jawab khabar-ba-khabar aaye aur har khabar ke
// saath us ki site ka naam — warna dimagh ye nahi jaan sakta ke kaun si baat kis source ki hai
// (naapa 14 Nov 2026, asli chakkar: 5 khabrein, ek ka bhi link na mila).
const WORLD_SEARCH_ASK = 'List each separate story on its own line: what happened, the date, where, and the name of the site that reported it.';
// Kaam ka hisaab (engine agent.py `_run_end` → stdout "run" → `recordRun`): sirf
// jaane pehchane qeemat; jo fehrist se bahar ho wo gira diya jata hai, matn kabhi nahi.
const RUN_MODES = new Set(['new', 'classic']);
const RUN_STATUSES = new Set(['completed', 'failed', 'stopped']);
const RUN_TRIGGERS = new Set(['user', 'cue', 'notice']);
const RUN_ROUTES = new Set(['anthropic', 'openrouter', 'gemini', 'ollama']);
const RUN_KIND = /^[a-z0-9_]{1,40}$/;
const RUN_TOOL = /^[A-Za-z0-9_.-]{1,64}$/;
const RUN_MAX_TOOLS = 20;
// The page's chat id (useJarvis newChatId), as memory's chat feed keys that chat's turns.
const RUN_CHAT = /^[A-Za-z0-9_.:-]{1,80}$/;
// Chat box se aayi wo files jin ki disk par koi jagah nahi (paste ki gayi
// tasveer): dimagh unhein khol sake, is liye yahan rakhi jati hain. Har bhejne
// ka apna folder; purane folder agli dafa khud mit jate hain.
const ATTACHMENTS_DIR = 'voice-beta-attachments';
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024; // wohi hadd jo file chunne wale ki hai
const ATTACHMENT_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const EXT_BY_MIME = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp' };
/** Sirf file ka naam (koi folder nahi), Windows mein chalne wala; khali ho to "attachment". */
function safeFileName(name, mimeType) {
  let base = path.posix.basename(String(name || '').replace(/\\/g, '/'))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim();
  if (!base || /^\.+$/.test(base)) base = 'attachment';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) base = `_${base}`;
  if (!path.extname(base) && EXT_BY_MIME[mimeType]) base += EXT_BY_MIME[mimeType];
  if (base.length > 120) {
    const ext = path.extname(base).slice(0, 16);
    base = base.slice(0, 120 - ext.length) + ext;
  }
  return base;
}
const clean = (value, limit) => String(value ?? '').trim().slice(0, limit);
// Purane builds engine ki .pyc yahan banate the (user ke data folder mein).
const PYCACHE_DIR = 'voice-beta-pycache';
// Installer ki .pyc par chalte hue us purane cache ka is install wala hissa
// itni der baad mitaya jata hai (engine ke boot ke disk ke kaam se door).
const LEGACY_CACHE_SWEEP_DELAY_MS = 60 * 1000;
/**
 * Engine ko kaise chalana hai: Python ke arguments aur mahaul (environment).
 *
 * Do raaste, `runtime.bytecode` se (voice-runtime.js — installer ka nishan):
 *   installer ki .pyc  `-B`: Python kuch nahi likhta, sab .pyc installer ki
 *                      (build par bani, scripts/python-bytecode.py). Koi
 *                      PYTHONPYCACHEPREFIX nahi — wo hota to Python installer
 *                      ki .pyc ko dekhta hi nahi. `-B` flag hai, env nahi, is
 *                      liye agent ke chalaye user ke apne Python par asar nahi.
 *   nishan nahi        pehle jaisa: .pyc user ke data folder mein (dev, Mac,
 *                      purana build) — install folder mein kabhi kuch nahi likha jata.
 */
function engineLaunch({ runtime, userDataDir, baseEnv, token, parentPid, logPath, spawnedAt = Date.now() }) {
  const shipped = Boolean(runtime && runtime.bytecode);
  const env = {
    // runtime.env: venv ko kaise pehchanna hai — read-only install folder par
    // __PYVENV_LAUNCHER__ (python-runtime.js venvLaunch), warna khali.
    ...pythonSpawnEnv(baseEnv, runtime),
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    JARVIS_VOICE_TOKEN: token,
    JARVIS_VOICE_PARENT_PID: String(parentPid),
    JARVIS_VOICE_LOG: logPath,
    // Engine apne log mein likhta hai ke app ke chalane ke kitni der baad tayyar / garam hua.
    JARVIS_VOICE_SPAWNED_AT: String(spawnedAt),
    // Agent ke dimagh (Claude Agent SDK) ka apna ghar: user ke apne Claude
    // Code (~/.claude) se bilkul alag — na us ka login, na us ki settings.
    JARVIS_VOICE_AGENT_HOME: path.join(userDataDir, 'voice-beta-agent'),
  };
  if (shipped) {
    // User ke mahaul ka prefix / optimize installer ki .pyc ko be-kaar kar deta (Python doosri jagah / doosri .pyc dhoondta).
    delete env.PYTHONPYCACHEPREFIX;
    delete env.PYTHONOPTIMIZE;
  } else {
    // .pyc install folder mein nahi (wahan likhna update ke package ko
    // bigaarta hai aur kuch machines par ijazat hi nahi hoti) — user ke
    // data folder mein. Is ke baghair har dafa engine thanda uthta.
    env.PYTHONPYCACHEPREFIX = path.join(userDataDir, PYCACHE_DIR);
  }
  // Dev ka shell kabhi kabhi ye chhor jata hai; in ke saath Python ghalat jagah dekhta hai.
  delete env.PYTHONHOME;
  delete env.PYTHONPATH;
  // User ki machine par us ke apne Claude Code ki settings (koi aur server,
  // koi aur key) Jarvis ke dimagh tak na pohnchen. Engine khud bhi yehi karta hai.
  for (const name of Object.keys(env)) {
    if (/^(ANTHROPIC_|CLAUDE_|CLAUDECODE)/i.test(name)) delete env[name];
  }
  return { args: shipped ? ['-B', runtime.server] : [runtime.server], env, shipped };
}
/**
 * "Start" dabane se config tak ka hisaab (engine ise sirf log karta hai). `startedAt`
 * renderer ka bheja hua waqt (ms) — ajeeb ho (purani app, ghalat ghari) to chhor diya jata hai.
 */
function startTiming({ startedAt, engineWaitMs, gatewayMs, now = Date.now() }) {
  const timing = { engine_wait_ms: Math.max(0, Math.round(engineWaitMs)) };
  if (Number.isFinite(gatewayMs)) timing.gateway_ms = Math.max(0, Math.round(gatewayMs));
  const since = now - Number(startedAt);
  if (Number.isFinite(since) && since >= 0 && since < 10 * 60 * 1000) timing.since_click_ms = Math.round(since);
  return timing;
}
/**
 * Purane cache (PYTHONPYCACHEPREFIX) mein is install ka hissa — Python har source
 * folder ka poora raasta (drive ke baghair) prefix ke neeche dohrata hai.
 * Sirf `sourceRoot` (installer ka resources folder) ka hissa; dev ya kisi aur
 * install ka cache nahi. Raasta prefix se bahar jaye to null.
 */
function legacyBytecodeDir(userDataDir, sourceRoot) {
  if (!userDataDir || !sourceRoot) return null;
  const prefix = path.join(userDataDir, PYCACHE_DIR);
  const stripped = path.resolve(sourceRoot).replace(/^[A-Za-z]:/, '').replace(/^[\\/]+/, '');
  if (!stripped) return null;
  const target = path.join(prefix, stripped);
  const rel = path.relative(prefix, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { prefix, target };
}
/** Chabi mein space ya nayi line nahi hoti; copy-paste ke saath aa jaye to hata do. */
/** A saved / sent fallback ladder: provider names, deduped, at most MAX_FALLBACK. null = not a list of providers. */
function cleanFallback(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    const name = String(item ?? '').trim().toLowerCase();
    if (!PROVIDERS.includes(name)) return null;
    if (!out.includes(name)) out.push(name);
  }
  return out.slice(0, MAX_FALLBACK);
}
const cleanKey = (value) => String(value ?? '').replace(/\s+/g, '').slice(0, MAX_KEY_CHARS);
const hint = (key) => (key ? `…${key.slice(-4)}` : '');
// Work-desk memory bridge (_onMemory): caps on what the engine may send and get back.
const MEMORY_TEXT_MAX = 1000;
const MEMORY_ABOUT_MAX = 80;
const MEMORY_QUERY_MAX = 300;
const MEMORY_RESULT_MAX = 6000;
/** Only plain fields of a memory service answer go back to the engine (ok, code, message, and `keys`). */
function pickMemory(out, keys) {
  if (!out || typeof out !== 'object') return { ok: false, code: 'memory_failed', message: 'Memory did not answer.' };
  const res = { ok: out.ok === true };
  if (!res.ok) res.code = clean(out.code || out.reason || 'memory_failed', 40);
  for (const key of keys) {
    if (out[key] === undefined) continue;
    res[key] = typeof out[key] === 'string' ? out[key].slice(0, 400) : out[key] === true;
  }
  return res;
}
/** The longest a conversation holds the memory store's background jobs off (see _memoryBusy). */
const BUSY_MAX_MS = 30 * 60 * 1000;
/** Plan A4: the permission words a character's tool limit may hold (engine skill_perms.PERMISSIONS). */
const CHARACTER_TOOL_WORDS = ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'none'];
function characterTools(raw) {
  if (!Array.isArray(raw)) return [];
  const words = CHARACTER_TOOL_WORDS.filter((word) => raw.includes(word));
  return words.length > 1 ? words.filter((word) => word !== 'none') : words;
}

module.exports = {
  num,
  markFatal,
  START_TIMEOUT_MS,
  KEEP_WARM_MS,
  WORK_KEEP_WARM_MS,
  WORK_CLOUD_TTL_MS,
  STDERR_TAIL_LINES,
  STDERR_REPORT_LINES,
  STDERR_REPORT_CHARS,
  PROVIDERS,
  AVAILABLE_PROVIDERS,
  EXTRA_PROVIDERS,
  MAX_FALLBACK,
  THINKING,
  MODES,
  VOICES,
  SPEECH,
  APPROVALS,
  EARS,
  IMAGE_MODEL_ID,
  GATEWAY_TIMEOUT_MS,
  DEFAULT_MODELS,
  KEY_NAMES,
  AIMS,
  MAX_KEY_CHARS,
  MODEL_ID,
  isOpenRouterClaude,
  allowedModel,
  CHARACTER_ID,
  MAX_PROMPT_CHARS,
  MAX_URL_CHARS,
  OLLAMA_TAGS_TIMEOUT_MS,
  MAX_OLLAMA_MODELS,
  cleanOllamaUrl,
  MAX_AGENT_TOOLS,
  MAX_AGENT_MEMORY_CHARS,
  MAX_AWARENESS_CHARS,
  MAX_HISTORY_TURNS,
  MAX_HISTORY_TURN_CHARS,
  SESSION_ID,
  TOOL_NAME,
  WORK_ID,
  LOCAL_BRAIN_HELD,
  localBrainSkipLine,
  MAX_WORK_TEXT_CHARS,
  WORK_EVENT_KINDS,
  WORK_ORIGINS,
  TASK_ACTIONS,
  TASK_ID,
  CID,
  cidOf,
  TASK_STATES,
  TASK_OPEN,
  taskSummary,
  plainTask,
  selfRunFacts,
  selfFact,
  WORK_INTENTS,
  VISUAL_KINDS,
  MAX_MEETING_AUDIO_B64,
  MAX_SPEAKER_SAMPLE_B64,
  MEETING_RATES,
  MEETING_PIECE_TIMEOUT_MS,
  MEETING_SUMMARY_TIMEOUT_MS,
  VISUAL_STATUSES,
  MAX_VISUAL_SYSTEM_CHARS,
  MAX_VISUAL_PROMPT_CHARS,
  MAX_VISUAL_DELTA_CHARS,
  WORLD_STATUSES,
  WORLD_STEP_TOOLS,
  MAX_WORLD_SYSTEM_CHARS,
  MAX_WORLD_PROMPT_CHARS,
  MAX_WORLD_BRIEF_CHARS,
  MAX_WORLD_SOURCES,
  MAX_WORLD_SEARCHES,
  SOUL_MODES,
  SOUL_STATUSES,
  SOUL_STEP_TOOLS,
  MAX_SOUL_SYSTEM_CHARS,
  MAX_SOUL_PROMPT_CHARS,
  MAX_SOUL_IMAGES,
  MAX_SOUL_IMAGE_CHARS,
  MAX_SOUL_TEXT_CHARS,
  SOUL_IMAGE,
  WORLD_SEARCH_ASK,
  RUN_MODES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  RUN_ROUTES,
  RUN_KIND,
  RUN_TOOL,
  RUN_MAX_TOOLS,
  RUN_CHAT,
  ATTACHMENTS_DIR,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  ATTACHMENT_KEEP_MS,
  EXT_BY_MIME,
  safeFileName,
  clean,
  PYCACHE_DIR,
  LEGACY_CACHE_SWEEP_DELAY_MS,
  engineLaunch,
  startTiming,
  legacyBytecodeDir,
  cleanFallback,
  cleanKey,
  hint,
  MEMORY_TEXT_MAX,
  MEMORY_ABOUT_MAX,
  MEMORY_QUERY_MAX,
  MEMORY_RESULT_MAX,
  pickMemory,
  BUSY_MAX_MS,
  CHARACTER_TOOL_WORDS,
  characterTools,
};
