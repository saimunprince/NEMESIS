'use strict';
// ═══════════════════════════════════════════════════════════════
//  VoiceBetaManager — Jarvis Voice (Beta) ke engine ka maalik
//
//  Beta ek alag voice assistant hai (Voice Lab wali pipeline: sunna → dimagh →
//  jazbaati awaaz). Asal voice assistant aur agents se is ka koi taalluq nahi —
//  na un ka code chhuta hai, na un ki settings. User do mein se ek raasta
//  chunta hai:
//
//    Jarvis Cloud   teeno hisse hamare gateway se, user ke plan ke andar. Koi
//                   key nahi; awaaz poori jazbaati. Shuru karne se pehle gateway
//                   se poochha jata hai (plan chalta hai? kaun se models?).
//    Custom API     user ki apni keys: dimagh Claude/Gemini/Groq, awaaz Gemini
//                   Live ("Standard", muft key par bhi) ya Gemini 3.8 TTS
//                   ("Expressive", key par requests ki tang hadd).
//
//  Is file ke do kaam:
//
//  1. Beta ki settings (voice_beta.json, DPAPI se encrypted — key-store.js):
//     raasta, chabiyan, dimagh ka provider/model, soch ki satah. Chabiyan
//     renderer ko kabhi wapas nahi jatin — sirf "lagi hai" aur aakhri 4 huroof.
//
//  2. Engine (jarvis-voice/server.py, Python) ki zindagi:
//       - User Beta kholta hai → engine uthta hai (pehli dafa ~10 s: Pipecat
//         aur models load hote hain). App ke boot par KUCH nahi chalta.
//       - Settings engine ko yaad-dasht mein di jati hain (POST /beta/config),
//         disk par nahi.
//       - User Beta chhorta hai → baat-cheet foran band, chabiyan engine ki
//         yaad-dasht se saaf; engine thori der garam rehta hai (wapas aaye to
//         intezar na ho), phir band.
//       - App band = engine band. `shutdown()` poora process tree maarta hai;
//         engine khud bhi app ke marne par nikal jata hai (parent watch).
//
//  3. Screen ka kaam (dimagh Claude ho aur user ne Screen control band na kiya
//     ho): engine khud screen dekhta aur mouse / keyboard chalata hai
//     (jarvis-voice/jarvis_voice/screen.py). Engine stdout par batata hai ke
//     kaam shuru hua / qadam / khatam; yahan us par do cheezein hoti hain:
//       - Jarvis ki apni window raaste se hat-ti hai (Beta ki screen poori app
//         ke upar khulti hai — warna dimagh ko screen par Jarvis hi dikhta).
//       - Wohi glow + HUD jo asal computer agent ka hai (ComputerOverlay ka
//         ALAG instance — asal agent ka apna hai), aur us ka Esc kaam rokta hai.
//
//  4. Classic voice ka kaam (5 Nov 2026): Classic mein baat Gemini Live karta
//     hai, magar PC ka har kaam (`agent_task`) isi engine ke Claude Agent SDK
//     dimagh par jata hai (jarvis-voice/jarvis_voice/work.py) — wohi jo New
//     chalata hai. Yahan se `workTask` / `workStop` / `workClose` / `workStatus`;
//     engine ki "work" khabrein (qadam, report) renderer ko `voice-beta:work` par.
//     Raasta aur chabi wohi jo Jarvis Voice ki Settings mein hai (Cloud ya apni
//     Claude / OpenRouter key) — har kaam ke saath engine ko jati hai, New ki
//     chalti baat-cheet ki settings ko chhuye baghair.
//
//  5. Kaam ka hisaab (8 Nov 2026): New aur Classic dono ka har kaam wala turn
//     engine stdout par ek "run" deta hai (sirf ginti + tool ke naam). `_onRun`
//     use saaf kar ke, raasta (Cloud / apni key) jor kar `recordRun` ko deta hai
//     (main.js apna deta hai). User ka koi matn is raaste se nahi jata.
//
//  Engine sirf 127.0.0.1 par sunta hai aur har request par ek token maangta
//  hai jo har dafa naya banta hai. Renderer ko sirf ek placeholder milta hai;
//  asal token main process session ke onBeforeSendHeaders mein, sirf engine ke
//  port aur app ke page ki requests par, lagata hai (engine-auth.js). Page
//  WebRTC ka offer phir bhi seedha engine ko deta hai (awaaz ka raasta main
//  process se nahi guzarta).
// ═══════════════════════════════════════════════════════════════

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pathKey } = require('../platform/paths');
const readline = require('readline');
const keyStore = require('./key-store');
const voiceRuntime = require('./voice-runtime');
const { killProcessTree } = require('./computer-runtime');
const { pythonSpawnEnv } = require('./python-runtime');
const webSearch = require('./web-search');
const engineAuth = require('./engine-auth');
const { createApprovalRequests, answerBody, parseAsk } = require('./approval-requests');
const { createSupervisor } = require('./supervisor');
// More speech languages (B8): the user's added languages beside Bangla and English.
const { cleanSpeechLanguages, validSpeechLanguages } = require('./speech-languages');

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
const REQUEST_TIMEOUT_MS = 20 * 1000;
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
const MAX_AGENT_TOOLS = 40;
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
const TASK_STATES = new Set(['queued', 'running', 'paused', 'done', 'failed', 'cancelled', 'stopped', 'needs_input']);
// Not finished and not parked by the user: what stops being true when the engine goes away.
const TASK_OPEN = new Set(['queued', 'running', 'needs_input']);
/** Only known fields, plain types and capped text reach the page. */
function taskSummary(raw) {
  if (!raw || typeof raw !== 'object' || !TASK_ID.test(String(raw.id || ''))) return null;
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
    steps: Array.isArray(raw.steps) ? raw.steps.slice(0, 30).map((st) => ({ text: text(st?.text, 160), status: text(st?.status, 20) })) : [],
    evidence: num(raw.evidence) || 0,
    question: text(raw.question, 400),
    progress: text(raw.progress, 300),
    result: text(raw.result, 600),
    updated: num(raw.updated) ?? text(raw.updated, 40),
  };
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

class VoiceBetaManager {
  /**
   * @param {object} opts
   * @param {string} opts.userDataDir       settings aur log yahin
   * @param {() => (string|null)} [opts.getAppGeminiKey]  app ki apni Gemini key (Lifetime user ne
   *        Settings → AI Engine mein lagayi ho) — Beta mein alag key na ho to wohi chalti hai
   * @param {() => (string|null)} [opts.getAppOpenRouterKey]  app ki apni OpenRouter key (Settings → AI Engine) —
   *        Beta mein alag key na ho to screen ka nishana (UI-TARS) usi se chalta hai
   * @param {() => boolean} [opts.isAllowed]  is user ke paas app ka access hai? (main process ki apni yaad se)
   * @param {() => {signedIn: boolean, active: boolean}} [opts.getCloudState]  Jarvis Cloud ka haal, main process
   *        ki apni yaad se (koi network nahi): login hai? plan chal raha hai?
   * @param {() => Promise<{ok: true, gateway: string, token: string} | {ok: false, code: string}>} [opts.getCloudAccess]
   *        gateway ka pata aur Jarvis ka token (device key, warna taaza login token)
   * @param {typeof fetch} [opts.fetchImpl]  test ke liye
   * @param {() => {ok: boolean, python: string|null, server: string|null, missing: string[]}} [opts.describeRuntime]
   */
  constructor({ userDataDir, getAppGeminiKey, getAppOpenRouterKey, isAllowed, describeRuntime, getCloudState, getCloudAccess, fetchImpl, availableProviders, recordRun, getLanguage, phoneReady, sendToPhone, onSecurity, onTask, webAgent, chromeControl, memory } = {}) {
    this._available = availableProviders || AVAILABLE_PROVIDERS;
    // Where each finished run's counts go. main.js passes its own; without one they are dropped.
    this._recordRun = typeof recordRun === 'function' ? recordRun : () => {};
    // The app's Language switch (main.js): auto | en | bn — the engine turns it into one prompt line.
    this._language = typeof getLanguage === 'function' ? getLanguage : () => 'auto';
    // "Hear from Jarvis": signed in → the brain gets `message_phone`; its engine event "phone" goes to phone-push.js.
    this._phoneReady = typeof phoneReady === 'function' ? phoneReady : () => false;
    this._sendToPhone = typeof sendToPhone === 'function' ? sendToPhone : null;
    // Engine security events (denied tools, approvals) → security.log in main (B7).
    this._onSecurity = typeof onSecurity === 'function' ? onSecurity : null;
    this._tasks = new Map(); // latest summary of each background task (Task panel)
    this._onTaskHook = typeof onTask === 'function' ? onTask : null; // phone task card
    // Wave E2: the controlled browser (web-agent.js) the brain drives through `browse_*` tools.
    this._webAgent = webAgent && typeof webAgent.run === 'function' ? webAgent : null;
    // B9: tabs of the user's own Chrome they handed over (chrome-control.js) for the brain's `chrome_*` tools.
    this._chrome = chromeControl && typeof chromeControl.run === 'function' ? chromeControl : null;
    // The app's memory store (memory/service.js) for the Classic work desk's memory_* tools.
    this._memory = memory && typeof memory.remember === 'function' ? memory : null;
    this.userDataDir = userDataDir;
    this.configPath = path.join(userDataDir, 'voice_beta.json');
    this.logPath = path.join(userDataDir, 'logs', 'voice-beta.log');
    this._getAppGeminiKey = getAppGeminiKey || (() => null);
    this._getAppOpenRouterKey = getAppOpenRouterKey || (() => null);
    this.isAllowed = isAllowed || (() => true);
    this._describeRuntime = describeRuntime || voiceRuntime.describeRuntime;
    this._getCloudState = getCloudState || (() => ({ signedIn: false, active: false }));
    this._getCloudAccess = getCloudAccess || (async () => ({ ok: false, code: 'cloud_signin' }));
    this._fetch = fetchImpl || ((...args) => fetch(...args));
    this.mainWindow = null;
    this.child = null;
    this.state = 'stopped';         // stopped | starting | ready | error
    this.error = null;              // { code, message } — sirf state 'error' par
    this.port = null;
    this.token = null;
    this._starting = null;          // chalte hue start ka promise (do dafa na uthe)
    this._idleTimer = null;
    this._stderrTail = [];
    this._shuttingDown = false;
    this.overlay = null;            // screen ke kaam ka glow + HUD (ComputerOverlay ka apna instance)
    this._screen = null;            // chalta hua screen ka kaam: { id, maxSteps } — warna null
    this._screenRuns = 0;
    this._computerBusy = false;     // asal computer agent is waqt mouse chala raha hai
    this._legacySweep = null;       // purane .pyc cache ki safai (ek hi dafa) — timer / chalta kaam
    this._session = null;           // chalti baat-cheet ka raasta { mode, provider } — web search usi par
    this._workTasks = new Map();    // Classic ke chalte kaam: task id -> desk (engine band ho to renderer ko "nakaam")
    this._classicLive = false;      // Classic (Gemini Live) ki baat-cheet chal rahi hai — engine garam rahe
    this._workCloud = null;         // { at, cloud } — kaam ke liye Cloud gateway ka taaza jawab (WORK_CLOUD_TTL_MS)
    this._visualRuns = new Set();   // Visual Hub ke chalte visuals (engine band ho to renderer ko "nakaam")
    this._soulRuns = new Set();     // Ruh ki chalti sochein (engine band ho to renderer ko "nakaam")
    this._worldRuns = new Set();    // Your world ke chalte briefs (engine band ho to renderer ko "nakaam")
    this._routineWaiters = new Map(); // routines.js: run id -> resolve(done event); these runs never reach the window
    this._approvals = createApprovalRequests(); // open "Ask before irreversible actions" questions (W9)
    // Sidecar supervision (B6): an unexpected engine exit brings it back with backoff.
    // A stop we asked for (stop / idle / sign-out / quit) never restarts it.
    this._supervisor = createSupervisor({
      name: 'voice-engine',
      start: () => this._restartEngine(),
      log: (msg) => console.warn(msg),
    });
  }

  /** Supervisor status of the engine process (for `sidecars:status`). */
  getSupervisorStatus() { return this._supervisor.status(); }

  /** Supervisor's restart: bring the engine back, then let it cool down like any idle start. */
  async _restartEngine() {
    if (this._shuttingDown) return;
    await this._ensureEngine();
    if (this.child && !this._session) this._scheduleIdleStop();
  }

  setWindow(win) { this.mainWindow = win; }

  /** Screen ke kaam ka HUD. Us ka Esc (aur koi bhi "stop") `interruptWork()` tak aata hai. */
  setOverlay(overlay) { this.overlay = overlay || null; }

  /**
   * Nayi yaadash (file-memory/service.js). Engine Claude Agent SDK ki auto
   * memory sirf ISI service ke us waqt ke account folder par chalata hai —
   * renderer ka bheja raasta isi se milaya jata hai (`_memoryDir`).
   */
  setFileMemory(service) { this.fileMemory = service || null; }

  /**
   * People, each person's own memory (identity/memory-scope.js). Not set, or its switch off:
   * nothing here changes. On: the work desk's memory tools and the notes folder are those of the
   * person at the screen, and a conversation starts with no memory text and no notes folder.
   */
  setMemoryScope(scope) { this._memoryScope = scope && typeof scope.active === 'function' ? scope : null; }
  /** A conversation is open (the New lane's or Classic's): its memory tools belong to whoever is speaking. */
  inConversation() { return Boolean(this._session || this._classicLive); }

  /** User ki skills (services/skills/library.js) — engine ko har session / kaam par taaza. */
  setSkills(library) { this.skills = library || null; }
  /** Plan S6: `() => Set<toolName>` of the app tools that cannot work now (tool-availability.js). */
  setToolAvailability(fn) { this._unavailableTools = typeof fn === 'function' ? fn : null; }
  /** User-added MCP connectors (electron/services/mcp/connectors.js, B1): main.js hands the service in. */
  setConnectors(service) { this.connectors = service && typeof service.forEngine === 'function' ? service : null; }

  /** Push-to-talk (services/push-to-talk.js): 'ptt' par engine baari khud nahi kaat-ta, app batati hai. */
  setListenMode(getMode) { this.listenMode = typeof getMode === 'function' ? getMode : null; }

  _listen() {
    try {
      return this.listenMode && this.listenMode() === 'ptt' ? 'ptt' : 'conversation';
    } catch {
      return 'conversation';
    }
  }

  /**
   * Renderer ka bheja folder tab hi engine tak jata hai jab wo bilkul wohi ho
   * jo FileMemoryService abhi chala rahi hai (sign out / account badla / koi
   * aur raasta = khali). Wapsi CLI ki shakl mein: aakhir mein separator.
   */
  _memoryDir(requested) {
    const asked = clean(requested, 1024);
    if (!asked || !this.fileMemory || typeof this.fileMemory.folder !== 'function') return '';
    let actual = '';
    try { actual = String(this.fileMemory.folder() || ''); } catch { return ''; }
    if (!actual) return '';
    const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '');
    const same = pathKey(norm(asked)) === pathKey(norm(actual));
    return same ? `${norm(actual)}${path.sep}` : '';
  }

  // ── Settings ──────────────────────────────────────────────────────────────

  _read() {
    const stored = keyStore.readObject(this.configPath) || {};
    const keys = {};
    for (const name of KEY_NAMES) keys[name] = cleanKey(stored.keys?.[name]);
    const models = {};
    for (const provider of PROVIDERS) {
      const model = clean(stored.models?.[provider], 120);
      // Pehle (sab models khule the) OpenRouter par GPT waghera save hua ho to wapas Claude Haiku.
      models[provider] = allowedModel(provider, model) ? model : DEFAULT_MODELS[provider];
    }
    return {
      keys,
      provider: PROVIDERS.includes(stored.provider) ? stored.provider : null,
      models,
      thinking: THINKING.includes(stored.thinking) ? stored.thinking : 'low',
      // null = user ne abhi chuna nahi (neeche _mode tay karta hai).
      mode: MODES.includes(stored.mode) ? stored.mode : null,
      voice: VOICES.includes(stored.voice) ? stored.voice : 'live',
      // null = user ne abhi chuna nahi (neeche _aim tay karta hai).
      screen: AIMS.includes(stored.screen) ? stored.screen : null,
      captions: stored.captions !== false,
      // "Stay quiet" (baat kisi aur se ho to chup): default BAND — sirf user ke chalu karne par.
      stayQuiet: stored.stayQuiet === true,
      // "Ask before irreversible actions" (W9): OFF unless the user turned it on.
      askBeforeIrreversible: stored.askBeforeIrreversible === true,
      speech: SPEECH.includes(stored.speech) ? stored.speech : 'cloud',
      offlineEars: EARS.includes(stored.offlineEars) ? stored.offlineEars : 'base',
      imageModel: IMAGE_MODEL_ID.test(String(stored.imageModel || '')) ? stored.imageModel : '',
      // More speech languages (Settings > Voice): none until the user adds one.
      speechLanguages: cleanSpeechLanguages(stored.speechLanguages) || [],
      characterId: CHARACTER_ID.test(String(stored.characterId || '')) ? stored.characterId : null,
      // Ollama server ('' = not set) and the fallback ladder (provider names, in order).
      ollamaUrl: cleanOllamaUrl(stored.ollamaUrl) || '',
      fallback: cleanFallback(stored.fallback) || [],
    };
  }

  /** Can this provider be chosen as the brain (or a fallback rung)? */
  _selectable(provider) {
    return this._available.includes(provider) || EXTRA_PROVIDERS.includes(provider);
  }

  // 6 Nov 2026: Jarvis Voice ki alag Settings khatam — sab Settings → AI Engine
  // mein. Wahan Gemini aur OpenRouter ki EK EK key hai (app ki store), is liye
  // ab app wali key PEHLE: jo key screen par dikhti hai wahi chalti hai. Beta ki
  // purani apni key sirf tab jab app mein key hi na ho (warna purana setup
  // toot jata); AI Engine se key save hote hi wo bhi mita di jati hai.

  /** Wo Gemini key jo waqai chalegi: app (AI Engine) wali, warna Beta ki purani. */
  _geminiKey(config) {
    let appKey = '';
    try { appKey = cleanKey(this._getAppGeminiKey()); } catch { appKey = ''; }
    if (appKey) return { key: appKey, source: 'jarvis' };
    return config.keys.gemini ? { key: config.keys.gemini, source: 'beta' } : { key: '', source: null };
  }

  /** Wo OpenRouter key jo waqai chalegi: app (AI Engine) wali, warna Beta ki purani. */
  _openRouterKey(config) {
    let appKey = '';
    try { appKey = cleanKey(this._getAppOpenRouterKey()); } catch { appKey = ''; }
    if (appKey) return { key: appKey, source: 'jarvis' };
    return config.keys.openrouter ? { key: config.keys.openrouter, source: 'beta' } : { key: '', source: null };
  }

  /**
   * Screen par nishana: hamesha Claude ka apna. 14 Oct 2026 se Settings mein
   * Screen control ka chunao nahi (Off / UI-TARS hata) — pehle ka save hua
   * `screen` ab nazar-andaz hota hai. Haath phir bhi sirf us dimagh ko milte
   * hain jo kaam karta hai (neeche _enginePayload).
   */
  _aim() {
    return 'claude';
  }

  /**
   * Dimagh ka provider: user ka chuna hua (agar abhi chalta ho); na chuna ho to
   * Claude ki key ho to Claude, warna Gemini (muft key — zyada tar users isi par).
   * Sirf Claude chalta ho to hamesha Claude.
   */
  _provider(config) {
    if (config.provider && this._selectable(config.provider)) return config.provider;
    if (this._available.includes('anthropic') && (config.keys.anthropic || this._available.length === 1)) return 'anthropic';
    return this._available.includes('gemini') ? 'gemini' : this._available[0];
  }

  _brainKey(config, provider) {
    if (provider === 'gemini') return this._geminiKey(config).key;
    if (provider === 'openrouter') return this._openRouterKey(config).key;
    // Ollama takes no key: what it needs is its server address.
    if (provider === 'ollama') return config.ollamaUrl || '';
    return config.keys[provider] || '';
  }

  /**
   * Ye dimagh kaam bhi karta hai (agent, screen ke haath)? Claude — apni key par,
   * ya OpenRouter par Claude ka model (engine: config.openrouter_claude) — ya Gemini
   * (wohi Claude Code harness, engine ke pul se; engine: config.uses_agent).
   */
  _acts(config, provider) {
    if (provider === 'anthropic' || provider === 'gemini' || provider === 'ollama') return true;
    return provider === 'openrouter' && isOpenRouterClaude(config.models.openrouter);
  }

  /** Jarvis Cloud ka haal (login? plan?). Poochhne mein ghalti ho to "nahi". */
  _cloudState() {
    try {
      const state = this._getCloudState() || {};
      return { signedIn: Boolean(state.signedIn), active: Boolean(state.signedIn && state.active) };
    } catch {
      return { signedIn: false, active: false };
    }
  }

  /**
   * Wo raasta jo waqai chalega: user ka chuna hua; na chuna ho to plan chalta
   * ho to Jarvis Cloud, warna apni keys.
   */
  _mode(config) {
    if (config.mode) return config.mode;
    return this._cloudState().active ? 'cloud' : 'custom';
  }

  _missing(config) {
    // Jarvis Cloud par koi key nahi lagti (login aur plan start() par poochhe jate hain).
    if (this._mode(config) === 'cloud') return [];
    const provider = this._provider(config);
    const missing = [];
    // Offline / auto speech does not need the Gemini key for ears and voice (engine decides).
    if ((config.speech || 'cloud') === 'cloud' && !this._geminiKey(config).key) missing.push('gemini');
    if (!this._brainKey(config, provider) && !missing.includes(provider)) missing.push(provider);
    return missing;
  }

  /** Renderer ke liye settings — is mein koi chabi nahi. */
  /**
   * The saved key a Settings › AI keys row stands for (the same one `getConfig().keys[name]` says
   * is set), or '' when there is none. Only for "Show saved key" (electron/services/key-reveal.js),
   * which asks for it on the user's explicit, confirmed request. Never logged.
   */
  savedKey(name) {
    if (!KEY_NAMES.includes(name)) return '';
    const config = this._read();
    if (name === 'gemini') return this._geminiKey(config).key || '';
    if (name === 'openrouter') return this._openRouterKey(config).key || '';
    return config.keys[name] || '';
  }

  getConfig() {
    const config = this._read();
    const gemini = this._geminiKey(config);
    const missing = this._missing(config);
    const mode = this._mode(config);
    const cloud = this._cloudState();
    const openrouter = this._openRouterKey(config);
    return {
      ok: true,
      mode,
      modeChosen: config.mode !== null,
      voice: config.voice,
      // Screen control: sirf tab kaam aata hai jab dimagh Claude ho (wohi kaam karta hai).
      screen: { aim: this._aim(), chosen: false },
      cloud,
      keys: {
        gemini: { set: Boolean(gemini.key), hint: hint(gemini.key), source: gemini.source },
        geminiBackup: { set: Boolean(config.keys.geminiBackup), hint: hint(config.keys.geminiBackup) },
        anthropic: { set: Boolean(config.keys.anthropic), hint: hint(config.keys.anthropic) },
        groq: { set: Boolean(config.keys.groq), hint: hint(config.keys.groq) },
        openrouter: { set: Boolean(openrouter.key), hint: hint(openrouter.key), source: openrouter.source },
      },
      provider: this._provider(config),
      // Jo dimagh abhi chalte hain — baqi Settings mein "Coming soon".
      availableProviders: [...this._available],
      models: config.models,
      thinking: config.thinking,
      captions: config.captions,
      stayQuiet: config.stayQuiet,
      askBeforeIrreversible: config.askBeforeIrreversible,
      speech: config.speech,
      offlineEars: config.offlineEars,
      imageModel: config.imageModel,
      speechLanguages: [...config.speechLanguages],
      characterId: config.characterId,
      // Not secret (a LAN address); the key-like `set` mirrors the other providers.
      ollama: { url: config.ollamaUrl, set: Boolean(config.ollamaUrl) },
      fallback: [...config.fallback],
      missing,
      // Cloud par "tayyar" = login hai. Plan na ho to screen khud batati hai
      // (cloud.active) aur gateway start() par pakka jawab deta hai.
      ready: mode === 'cloud' ? cloud.signedIn : missing.length === 0,
    };
  }

  /**
   * Settings ka kuch hissa badlo. Jo field na bheji jaye wo waisi rehti hai;
   * chabi ke liye khali string = "hata do".
   */
  saveConfig(patch = {}) {
    const config = this._read();
    if (patch.keys && typeof patch.keys === 'object') {
      for (const name of KEY_NAMES) {
        if (typeof patch.keys[name] === 'string') config.keys[name] = cleanKey(patch.keys[name]);
      }
    }
    if (patch.provider !== undefined) {
      if (!this._selectable(patch.provider)) return { ok: false, code: 'bad_provider' };
      config.provider = patch.provider;
    }
    if (patch.ollamaUrl !== undefined) {
      const url = cleanOllamaUrl(patch.ollamaUrl);
      if (url === null) return { ok: false, code: 'bad_ollama_url' };
      config.ollamaUrl = url;
    }
    if (patch.fallback !== undefined) {
      const fallback = cleanFallback(patch.fallback);
      if (!fallback || fallback.some((provider) => !this._selectable(provider))) return { ok: false, code: 'bad_fallback' };
      config.fallback = fallback;
    }
    // Ollama as the main brain needs its server address (it takes no key). Checked only when this
    // save touches the brain or the address, so an unrelated save never fails on an old file.
    const touchesBrain = patch.provider !== undefined || patch.ollamaUrl !== undefined;
    if (touchesBrain && config.provider === 'ollama' && !config.ollamaUrl) return { ok: false, code: 'ollama_url_missing' };
    // The main brain is never its own spare: drop it from the ladder.
    if (config.provider) config.fallback = config.fallback.filter((name) => name !== config.provider);
    if (patch.models && typeof patch.models === 'object') {
      for (const provider of PROVIDERS) {
        if (patch.models[provider] === undefined) continue;
        const model = clean(patch.models[provider], 120);
        if (!allowedModel(provider, model)) return { ok: false, code: 'bad_model' };
        config.models[provider] = model;
      }
    }
    if (patch.thinking !== undefined) {
      if (!THINKING.includes(patch.thinking)) return { ok: false, code: 'bad_thinking' };
      config.thinking = patch.thinking;
    }
    if (patch.mode !== undefined) {
      if (!MODES.includes(patch.mode)) return { ok: false, code: 'bad_mode' };
      config.mode = patch.mode;
    }
    if (patch.voice !== undefined) {
      if (!VOICES.includes(patch.voice)) return { ok: false, code: 'bad_voice' };
      config.voice = patch.voice;
    }
    if (patch.screen !== undefined) {
      if (!AIMS.includes(patch.screen)) return { ok: false, code: 'bad_screen' };
      config.screen = patch.screen;
    }
    if (patch.captions !== undefined) config.captions = Boolean(patch.captions);
    if (patch.stayQuiet !== undefined) {
      if (typeof patch.stayQuiet !== 'boolean') return { ok: false, code: 'bad_stay_quiet' };
      config.stayQuiet = patch.stayQuiet;
    }
    if (patch.offlineEars !== undefined) {
      if (!EARS.includes(patch.offlineEars)) return { ok: false, code: 'bad_offline_ears' };
      config.offlineEars = patch.offlineEars;
    }
    if (patch.speechLanguages !== undefined) {
      if (!validSpeechLanguages(patch.speechLanguages)) return { ok: false, code: 'bad_speech_languages' };
      config.speechLanguages = [...patch.speechLanguages];
    }
    if (patch.imageModel !== undefined) {
      const model = typeof patch.imageModel === 'string' ? patch.imageModel.trim().toLowerCase() : null;
      if (model === null || (model && !IMAGE_MODEL_ID.test(model))) return { ok: false, code: 'bad_image_model' };
      config.imageModel = model;
    }
    if (patch.speech !== undefined) {
      if (!SPEECH.includes(patch.speech)) return { ok: false, code: 'bad_speech' };
      config.speech = patch.speech;
    }
    if (patch.askBeforeIrreversible !== undefined) {
      if (typeof patch.askBeforeIrreversible !== 'boolean') return { ok: false, code: 'bad_ask_before_irreversible' };
      config.askBeforeIrreversible = patch.askBeforeIrreversible;
    }
    if (patch.characterId !== undefined) {
      const id = String(patch.characterId || '');
      config.characterId = CHARACTER_ID.test(id) ? id : null;
    }
    try {
      keyStore.writeObject(this.configPath, { version: 1, updatedAt: Date.now(), ...config });
    } catch (err) {
      console.error('[VoiceBeta] settings could not be written:', err.message);
      return { ok: false, code: 'save_failed' };
    }
    return this.getConfig();
  }

  _characterPayload(character) {
    return {
      id: CHARACTER_ID.test(String(character?.id || '')) ? String(character.id).toLowerCase() : 'custom',
      name: clean(character?.name, 60),
      gender: character?.gender === 'female' ? 'female' : 'male',
      prompt: clean(character?.prompt, MAX_PROMPT_CHARS),
      // Plan R9: the app's own name (Settings > Interface > Assistant name); the engine's prompts use it.
      app_name: this._appName(),
      // Plan A4: what an own character may use (engine skill_perms words); none = no limit.
      ...(characterTools(character?.tools).length ? { tools: characterTools(character.tools) } : {}),
    };
  }

  /** Plan A4: the user's own "never run" phrases (Settings > Safety); the engine refuses them. */
  _blockedPhrases() {
    try {
      return require('./user-blocked').createUserBlocked({ userDataDir: this.userDataDir }).get();
    } catch {
      return [];
    }
  }

  _appName() {
    try {
      return require('./assistant-name').createAssistantName({ userDataDir: this.userDataDir }).get();
    } catch {
      return 'Jarvis';
    }
  }

  /** Renderer ka bheja hua agent wala hissa, saaf kiya hua. Kuch na ho to null. */
  _agentPayload(agent) {
    if (!agent || typeof agent !== 'object') return null;
    // People, each person's own memory: the speaker can change during a conversation, so it starts
    // with nobody's memory text and nobody's notes folder. Memory then comes per turn, from the tools.
    if (this._memoryScope?.active?.()) agent = { ...agent, memory: '', memory_dir: '' };
    // Plan S6: tools that cannot work now (mail not connected, no Home Assistant) are not offered.
    let unavailable = new Set();
    try { unavailable = this._unavailableTools?.() || new Set(); } catch { /* offer everything */ }
    const tools = (Array.isArray(agent.tools) ? agent.tools : [])
      .filter((tool) => tool && typeof tool === 'object' && TOOL_NAME.test(String(tool.name || '')) && clean(tool.description, 2000))
      .filter((tool) => !unavailable.has(String(tool.name)))
      .slice(0, MAX_AGENT_TOOLS)
      .map((tool) => ({
        name: String(tool.name),
        description: clean(tool.description, 2000),
        parameters: tool.parameters && typeof tool.parameters === 'object' ? tool.parameters : {},
      }));
    const history = (Array.isArray(agent.history) ? agent.history : [])
      .filter((turn) => turn && (turn.role === 'user' || turn.role === 'assistant') && clean(turn.text, MAX_HISTORY_TURN_CHARS))
      .slice(-MAX_HISTORY_TURNS)
      .map((turn) => ({ role: turn.role, text: clean(turn.text, MAX_HISTORY_TURN_CHARS) }));
    const awareness = clean(agent.awareness, MAX_AWARENESS_CHARS);
    // Plan F8: the trims stay, but they are no longer silent: logged, and the page is told.
    const trimmed = [];
    if (typeof agent.memory === 'string' && agent.memory.trim().length > MAX_AGENT_MEMORY_CHARS) trimmed.push('memory');
    if (typeof agent.awareness === 'string' && agent.awareness.trim().length > MAX_AWARENESS_CHARS) trimmed.push('awareness');
    if (trimmed.length) console.warn(`[VoiceBeta] trimmed for this conversation: ${trimmed.map((k) => `${k} (${String(agent[k]).length} > ${k === 'memory' ? MAX_AGENT_MEMORY_CHARS : MAX_AWARENESS_CHARS} chars)`).join(', ')}`);
    this._trimmed = trimmed;
    // Nayi yaadash: SDK ki auto memory ka folder — sirf jab FileMemoryService
    // ka asal folder ho. Na mile to field hi nahi (engine yaadash band rakhta hai).
    const memoryDir = this._memoryDir(agent.memory_dir);
    // Plan F4 (log-only): what is loaded into this conversation's prompt is scanned again, since
    // the brain's own file tools can write memory notes without passing the store.
    try {
      const scan = require('./injection-scan');
      if (typeof agent.memory === 'string') scan.scanAndLog('memory_load', agent.memory);
      if (memoryDir) scan.scanAndLog('memory_index_load', fs.readFileSync(path.join(memoryDir, 'MEMORY.md'), 'utf8').slice(0, 200000), { path: 'MEMORY.md' });
    } catch { /* no index yet */ }
    return {
      tools,
      memory: clean(agent.memory, MAX_AGENT_MEMORY_CHARS),
      ...(memoryDir ? { memory_dir: memoryDir } : null),
      user_name: clean(agent.user_name, 60),
      // Awareness band ho to field hi nahi jati (prompt pehle jaisa).
      ...(awareness ? { awareness } : null),
      // Baat-cheet Awareness ne kholi: salaam nahi (engine config.py `greet`).
      ...(agent.greet === false ? { greet: false } : null),
      // Nayi chat par field hi nahi jati (config pehle jaisa).
      ...(history.length > 0 ? { history } : null),
      ...(SESSION_ID.test(String(agent.session || '').toLowerCase()) ? { session: String(agent.session).toLowerCase() } : null),
    };
  }

  /**
   * Engine ke liye poora config. Sirf wohi cheezein jo is session ko chahiyen:
   * Custom API par user ki chabiyan, Jarvis Cloud par gateway ka pata + token
   * (`cloud` — _openCloudSession ka jawab) aur koi provider key nahi.
   */
  _enginePayload(config, character, cloud = null, agent = null) {
    const extra = this._agentPayload(agent);
    const skills = this._skillsPayload();
    const connectors = this._connectorsPayload();
    if (cloud) {
      // Cloud par haath sirf tab jab gateway dimagh Claude de (wohi kaam karta
      // hai). Nishana Claude ka apna: UI-TARS user ki OpenRouter key maangta hai.
      const cloudAim = cloud.brain_provider === 'anthropic' ? this._aim() : 'off';
      return {
        mode: 'cloud',
        cloud,
        brain: { thinking: config.thinking },
        character: this._characterPayload(character),
        screen: { aim: cloudAim },
        stay_quiet: config.stayQuiet,
        blocked_commands: this._blockedPhrases(),
        language: this._language(),
        phone: this._phoneOn(),
        // Optional on-screen approval before irreversible actions (engine approval.py) — only on `true`.
        approve_irreversible: config.askBeforeIrreversible === true,
        speech: config.speech || 'cloud',
        offline_ears: config.offlineEars || 'base',
        // More speech languages (engine speech_languages.py): hearing hints, unheard guard, the prompt.
        extra_languages: [...(config.speechLanguages || [])],
        listen: this._listen(),
        clip: this._clipEars(config, cloud),
        ...(extra ? { agent: extra } : null),
        ...(skills ? { skills } : null),
        ...(connectors ? { connectors } : null),
      };
    }
    const provider = this._provider(config);
    const gemini = this._geminiKey(config).key;
    // Screen ke haath sirf us dimagh ko jo kaam karta hai (Claude, OpenRouter par bhi).
    // Not on Ollama: local text models cannot see the screenshots the hands work from.
    const aim = this._acts(config, provider) && provider !== 'ollama' ? this._aim() : 'off';
    const fallback = this._fallbackPayload(config, provider);
    // A key goes to the engine only for a brain this session may use (main or a fallback rung).
    const uses = new Set([provider, ...fallback.map((rung) => rung.provider)]);
    return {
      mode: 'custom',
      voice: config.voice,
      keys: {
        gemini,
        // The user's own spare Gemini key (Settings > AI keys > Gemini (backup)): the live voice moves to it when the
        // main key hits its limit (engine live_keys.py). Only beside a main key.
        gemini_backup: gemini ? config.keys.geminiBackup : '',
        anthropic: uses.has('anthropic') ? config.keys.anthropic : '',
        groq: uses.has('groq') ? config.keys.groq : '',
        openrouter: uses.has('openrouter') ? this._openRouterKey(config).key : '',
      },
      brain: {
        provider,
        model: config.models[provider],
        thinking: config.thinking,
        ...(provider === 'ollama' ? { url: config.ollamaUrl } : null),
      },
      // Spare brains, tried in order when the main one fails before answering (engine brain_ladder.py).
      ...(fallback.length > 0 ? { fallback } : null),
      character: this._characterPayload(character),
      screen: { aim },
      // User ki "Stay quiet" setting — engine (config.py `uses_floor`) sirf `true` par chalu karta hai.
      stay_quiet: config.stayQuiet,
      blocked_commands: this._blockedPhrases(),
      language: this._language(),
      phone: this._phoneOn(),
      approve_irreversible: config.askBeforeIrreversible === true,
      speech: config.speech || 'cloud',
      offline_ears: config.offlineEars || 'base',
      // More speech languages (engine speech_languages.py): hearing hints, unheard guard, the prompt.
      extra_languages: [...(config.speechLanguages || [])],
      // Push-to-talk: engine (config.py `listen`) baari app ke "shuru / khatam" par kaat-ta hai.
      listen: this._listen(),
      // Push-to-talk ki baari clip se likhi jaye (engine clip_ears.py) — `_clipEars`.
      clip: this._clipEars(config, null),
      // Pictures (engine images.py) on the Gemini key above: the model chosen in Settings ('' = catalogue default).
      images: { model: config.imageModel || '' },
      ...(extra ? { agent: extra } : null),
      ...(skills ? { skills } : null),
      // User-added MCP connectors (engine connectors.py): switched on and tested in Settings → Connectors.
      ...(connectors ? { connectors } : null),
    };
  }

  /**
   * The fallback ladder for the engine: the saved spare providers that can actually run
   * now (agent brain, key / server set, not the main brain), each with its saved model.
   */
  _fallbackPayload(config, provider) {
    return (config.fallback || [])
      .filter((name) => name !== provider && this._selectable(name) && this._acts(config, name) && this._brainKey(config, name))
      .slice(0, MAX_FALLBACK)
      .map((name) => ({
        provider: name,
        model: config.models[name],
        ...(name === 'ollama' ? { url: config.ollamaUrl } : null),
      }));
  }

  /**
   * User ki skills (Skills card) — dono voices ka Claude dimagh (New ki baat-cheet
   * aur Classic ka kaam) inhein Claude Code ke plugin raaste se parhta hai. Raasta
   * yahin main process mein banta hai (services/skills/library.js), renderer se
   * kabhi nahi. Kuch na ho / ghalti ho to field hi nahi (engine pehle jaisa).
   */
  _skillsPayload() {
    if (!this.skills || typeof this.skills.forEngine !== 'function') return null;
    try {
      const payload = this.skills.forEngine() || null;
      // Plan F5 (flag, off by default): the brain saves skills through the app's checked save and its dialog.
      if (payload && process.env.JARVIS_SKILLS_VIA_APP === '1') payload.saveViaApp = true;
      return payload;
    } catch (err) {
      console.warn('[VoiceBeta] skills could not be prepared:', err?.message || err);
      return null;
    }
  }

  // ── Jarvis Cloud ──────────────────────────────────────────────────────────

  /**
   * Gateway se poochho: is user ka plan chalta hai, aur dimagh ka kaun sa
   * model? Baat shuru hone se PEHLE — taake "plan nahi" ya "hadd bhar gayi"
   * ka saaf paigham dikhe, beech guftagu mein khamoshi nahi.
   *
   * @returns {Promise<{ok: true, cloud: object} | {ok: false, code: string, message?: string}>}
   */
  async _openCloudSession(config) {
    let access;
    try {
      access = await this._getCloudAccess();
    } catch (err) {
      return { ok: false, code: 'cloud_unavailable', message: err?.message || String(err) };
    }
    if (!access?.ok || !access.gateway || !access.token) {
      return { ok: false, code: access?.code || 'cloud_signin' };
    }

    const url = String(access.gateway).replace(/^ws(s?):/, 'http$1:').replace(/\/+$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GATEWAY_TIMEOUT_MS);
    let response;
    let body = {};
    try {
      response = await this._fetch(`${url}/v1/voice-beta/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${access.token}` },
        // Body lazmi: Google ka edge bina body ke POST par 411 deta hai.
        body: '{}',
        signal: controller.signal,
      });
      body = await response.json().catch(() => ({}));
    } catch (err) {
      return { ok: false, code: 'cloud_unavailable', message: err?.message || String(err) };
    } finally {
      clearTimeout(timer);
    }

    if (response.status !== 200) {
      const error = body?.error && typeof body.error === 'object' ? body.error : {};
      // 404 = gateway par ye raasta abhi laga hi nahi (purana revision).
      const code =
        response.status === 401 || response.status === 403 ? 'cloud_signin' :
        response.status === 402 ? 'cloud_no_plan' :
        response.status === 429 ? 'cloud_limit' :
        response.status === 404 ? 'cloud_not_live' :
        'cloud_unavailable';
      return { ok: false, code, message: code === 'cloud_limit' && error.resets_at ? `resets_at=${error.resets_at}` : '' };
    }

    const model = clean(body?.brain?.model, 120);
    if (!MODEL_ID.test(model)) return { ok: false, code: 'cloud_unavailable', message: 'the gateway did not name a model' };
    return {
      ok: true,
      cloud: {
        url,
        token: access.token,
        brain_model: model,
        // 'anthropic' = gateway Claude deta hai (dimagh kaam bhi karta hai);
        // purana gateway ye batata hi nahi = 'openai' (sirf baat, jaisa pehle).
        brain_provider: body?.brain?.provider === 'anthropic' ? 'anthropic' : 'openai',
        reasoning: clean(body?.brain?.reasoning?.[config.thinking], 20),
        purpose: clean(body?.brain?.purpose, 40) || 'voice_beta_brain',
        // Gateway push-to-talk ki clip likhta hai (/v1/voice-beta/transcribe). Purana = field hi nahi.
        ...(MODEL_ID.test(clean(body?.transcribe?.model, 120)) ? { transcribe: true } : null),
      },
    };
  }

  /**
   * Push-to-talk ke kaan clip wale hon (engine clip_ears.py): har baari ki poori clip
   * ek dafa — koi Live line nahi, is liye baat-cheet "tayyar" khadi reh sakti hai
   * (renderer ka standby) aur key dabate hi sunti hai. Sirf push-to-talk mein, aur
   * jab raasta ho: Cloud par gateway ne bataya ho, apni key par Gemini key ho.
   * `JARVIS_VOICE_PTT_CLIP=0` (sirf dev) = purane Live kaan.
   */
  _clipEars(config, cloud) {
    if (this._listen() !== 'ptt') return false;
    if (String(process.env.JARVIS_VOICE_PTT_CLIP || '').trim() === '0') return false;
    if (cloud) return cloud.transcribe === true;
    return Boolean(this._geminiKey(config).key);
  }

  // ── Engine ────────────────────────────────────────────────────────────────

  getStatus() {
    return { ok: true, state: this.state, error: this.error, running: Boolean(this.child) };
  }

  /**
   * Port and token of the running engine, for main's header step only (engine-auth.js).
   * Never sent to the page. Both null while no engine is up.
   */
  engineAuth() {
    if (!this.child || !this.port || !this.token) return { port: null, token: null };
    return { port: this.port, token: this.token };
  }

  /** Engine health for the diagnostics export: state plus GET /beta/health when it is up. Never throws. */
  async health() {
    const base = { state: this.state, running: Boolean(this.child), error: this.error || null };
    if (!this.child || this.state !== 'ready') return base;
    try {
      const res = await this._request('GET', '/beta/health');
      return { ...base, httpStatus: res.status, health: res.data };
    } catch (err) {
      return { ...base, health: { error: err?.code || err?.message || String(err) } };
    }
  }

  /**
   * Is a voice conversation (the brain's harness, which fires reminders) live right now?
   * Engine not running → false. Engine running but not answering → throws (state unknown).
   */
  async conversationLive() {
    if (!this.child || this.state !== 'ready') return false;
    const res = await this._request('GET', '/beta/health');
    if (res.status !== 200) throw new Error(`engine health ${res.status}`);
    return Number(res.data?.sessions) > 0;
  }

  /**
   * Installer ki .pyc par engine chal raha hai: purane builds ka banaya cache
   * (user ke data folder mein, ~50 MB) ab kabhi nahi parha jata. Sirf is install
   * ka hissa mitao — dev ya kisi aur install ka nahi — ek dafa, thori der baad,
   * peeche. Na mit sake to bhi kuch nahi tootta (agli dafa phir koshish).
   */
  _scheduleLegacyCacheSweep(runtime) {
    if (this._legacySweep || !runtime || !runtime.root) return;
    const dirs = legacyBytecodeDir(this.userDataDir, path.dirname(runtime.root));
    if (!dirs) return;
    this._legacySweep = setTimeout(() => {
      this._legacySweep = this._sweepLegacyCache(dirs).catch((err) => {
        console.warn('[VoiceBeta] the old .pyc cache could not be cleared:', err?.message || err);
      });
    }, LEGACY_CACHE_SWEEP_DELAY_MS);
    if (typeof this._legacySweep.unref === 'function') this._legacySweep.unref();
  }

  async _sweepLegacyCache({ prefix, target }) {
    if (!fs.existsSync(target)) return false;
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 2 });
    // Upar ke khali folder bhi (prefix samet) — jo kisi aur ke kaam ke hon wo khali nahi, is liye bach jate hain.
    let dir = path.dirname(target);
    while (dir.length >= prefix.length && path.relative(prefix, dir).split(path.sep)[0] !== '..') {
      try {
        if (fs.readdirSync(dir).length > 0) break;
        fs.rmdirSync(dir);
      } catch {
        break;
      }
      if (dir === prefix) break;
      dir = path.dirname(dir);
    }
    console.log('[VoiceBeta] old .pyc cache cleared (the engine now uses the installer .pyc):', target);
    return true;
  }

  _setState(state, error = null) {
    this.state = state;
    this.error = error;
    this._broadcast({ state, error });
  }

  _broadcast(payload) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:state', payload);
    } catch { /* window ja chuki */ }
  }

  /** Engine ko uthao (agar utha na ho) aur us ke tayyar hone tak ruko. */
  _ensureEngine() {
    if (this.child && this.state === 'ready') return Promise.resolve();
    if (this._starting) return this._starting;
    this._starting = this._spawn().finally(() => { this._starting = null; });
    return this._starting;
  }

  _spawn() {
    return new Promise((resolve, reject) => {
      const runtime = this._describeRuntime();
      if (!runtime.ok) {
        console.warn('[VoiceBeta] runtime not found:', runtime.missing.join(' | '));
        const error = { code: 'runtime_missing', message: runtime.missing.join(' ') };
        markFatal(error);
        this._setState('error', error);
        reject(error);
        return;
      }

      try { fs.mkdirSync(path.dirname(this.logPath), { recursive: true }); } catch { /* log ke baghair bhi chalta hai */ }
      const token = crypto.randomBytes(32).toString('hex');
      const launch = engineLaunch({
        runtime,
        userDataDir: this.userDataDir,
        baseEnv: process.env,
        token,
        parentPid: process.pid,
        logPath: this.logPath,
      });
      const { env } = launch;
      // The engine offers the brain `browse_*` tools only when the app has a browser to run them.
      if (this._webAgent) env.JARVIS_VOICE_BROWSER = '1';
      if (this._chrome) env.JARVIS_VOICE_CHROME = '1';
      // The work desk gets memory_remember / memory_recall / memory_forget only when there is a memory store.
      if (this._memory) env.JARVIS_VOICE_MEMORY = '1';

      this._stderrTail = [];
      this.token = token;
      this.port = null;
      this._setState('starting');
      console.log(`[VoiceBeta] engine starting (${launch.shipped ? "installer's .pyc" : '.pyc in the data folder'}${runtime.launchMode === 'launcher' ? ', venv straight from the bundled Python' : ''}):`, runtime.python);

      let settled = false;
      let timer = null;
      let child = null;

      // `fatal` = a configuration problem (engine said "fatal") — the supervisor must not retry it.
      const fail = (code, message, fatal = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const error = { code, message };
        if (fatal) markFatal(error);
        if (this.child === child) {
          this.child = null;
          if (child && child.pid) killProcessTree(child.pid);
          this._setState('error', error);
        }
        reject(error);
      };

      try {
        child = spawn(runtime.python, launch.args, {
          // Install folder ke bahar: engine us folder ko "pakar" kar na baithe
          // jise update ke waqt naam badalna hota hai.
          cwd: this.userDataDir,
          env,
          windowsHide: true,
          // stdin 'ignore': engine stdin nahi parhta (Windows par pipe wali
          // stdin + DLL load ka purana jam yahan ho hi nahi sakta).
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        this.child = null;
        fail('engine_failed', `Engine could not start: ${err.message}`);
        return;
      }
      this.child = child;

      timer = setTimeout(() => {
        fail('engine_timeout', `Engine was not ready in ${Math.round(START_TIMEOUT_MS / 1000)} s. ${this._tail()}`);
      }, START_TIMEOUT_MS);

      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.event === 'ready' && Number.isInteger(message.port)) {
          if (settled || this.child !== child) return;
          settled = true;
          clearTimeout(timer);
          this.port = message.port;
          console.log(`[VoiceBeta] engine ready — port ${message.port}, pipecat ${message.pipecat}`);
          this._setState('ready');
          this._supervisor.started();
          if (launch.shipped) this._scheduleLegacyCacheSweep(runtime);
          // People: a new engine starts with speaker prints off; the app's switch is sent again.
          if (this._speakerWanted) void this._pushSpeakerSwitch();
          if (this._identityGate?.enabled) void this._pushIdentityGate();
          // A new engine knows nobody: while People is on, who it is talking to is sent again.
          if (this._speakerState?.on) void this._pushSpeakerState();
          resolve();
        } else if (message.event === 'fatal') {
          fail('engine_failed', String(message.message || message.code || 'engine fatal'), true);
        } else if (message.event === 'identity_ask') {
          // People: "may the person Jarvis is dealing with do this?" (engine identity_gate.py).
          // The identity service answers; the engine waits a few seconds, then falls back by itself.
          if (this.child === child) void this._answerIdentity(message);
        } else if (message.event === 'speaker') {
          // Who is speaking (engine speaker.py): prints of one stretch of speech, for the identity
          // service only. Never logged, never sent to a window.
          if (this.child === child && typeof this.onSpeaker === 'function') { try { this.onSpeaker(message); } catch { /* never break the reader */ } }
        } else if (message.event === 'screen') {
          if (this.child === child) this._onScreen(message);
        } else if (message.event === 'pointer') {
          if (this.child === child) this._onPointer(message);
        } else if (message.event === 'work') {
          if (this.child === child) this._onWork(message);
        } else if (message.event === 'visual') {
          if (this.child === child) this._onVisual(message);
        } else if (message.event === 'world') {
          if (this.child === child) this._onWorld(message);
        } else if (message.event === 'soul') {
          if (this.child === child) this._onSoul(message);
        } else if (message.event === 'run') {
          if (this.child === child) this._onRun(message);
        } else if (message.event === 'phone') {
          if (this.child === child) this._onPhone(message);
        } else if (message.event === 'approve') {
          if (this.child === child) this._onApprove(message);
        } else if (message.event === 'task') {
          if (this.child === child) this._onTask(message);
        } else if (message.event === 'browser') {
          if (this.child === child) void this._onBrowser(message);
        } else if (message.event === 'chrome') {
          if (this.child === child) void this._onChrome(message);
        } else if (message.event === 'connector') {
          if (this.child === child) void this._onConnector(message);
        } else if (message.event === 'memory') {
          if (this.child === child) void this._onMemory(message);
        } else if (message.event === 'model_resolved') {
          // A retired model was swapped for the newest of its family (engine model_catalog.py).
          if (this.child === child) {
            console.warn(`[VoiceBeta] model ${clean(message.wanted, 120)} -> ${clean(message.using, 120)} (${clean(message.provider, 20)})`);
            this._sendToWindow('voice-beta:model-resolved', { provider: clean(message.provider, 20), wanted: clean(message.wanted, 120), using: clean(message.using, 120) });
          }
        } else if (message.event === 'brain_health') {
          if (this.child === child) this._sendToWindow('voice-beta:brain-health', { changed: clean(message.changed, 80), state: clean(message.state, 20), providers: message.providers && typeof message.providers === 'object' ? message.providers : {} });
        } else if (message.event === 'security') {
          // Only the kinds the engine may report; it cannot write sign_in and the like.
          if (this.child === child && this._onSecurity && ['tool_denied', 'command_blocked', 'approval'].includes(message.kind)) {
            const { event: _event, kind, ...fields } = message;
            const cid = cidOf(message);
            if (fields.cid !== undefined) delete fields.cid;
            if (cid) fields.cid = cid;
            console.warn(`[VoiceBeta] security ${kind}${fields.tool ? ` tool=${clean(fields.tool, 60)}` : ''}${cid ? ` cid=${cid}` : ''}`);
            try { this._onSecurity(kind, { source: 'engine', ...fields }); } catch { /* never break the reader */ }
          }
        }
      });
      readline.createInterface({ input: child.stderr }).on('line', (line) => {
        if (!line.trim()) return;
        this._stderrTail.push(line);
        if (this._stderrTail.length > STDERR_TAIL_LINES) this._stderrTail.shift();
      });

      child.on('error', (err) => fail('engine_failed', `Engine could not start: ${err.message}`));
      child.on('exit', (code, signal) => {
        const wasCurrent = this.child === child;
        if (wasCurrent) {
          this.child = null;
          this.port = null;
          this.token = null;
          this._endScreen('stopped');
          this._overlayEvent({ event: 'pointer_clear' });
          this._failOpenWork('The engine stopped before the work finished.');
          this._failOpenVisuals();
          this._failOpenWorlds();
          this._failOpenSouls();
          this._endOpenTasks();
          this._closeBrowser('engine_stopped');
          this._approvals.clear();
          this._sendApprovalClosed(null);
          // That also closed the app's own questions (askUser) on the banner: they count as no.
          for (const settle of [...(this._localAsks?.values() || [])]) settle(false);
        }
        if (!settled) {
          fail('engine_failed', `Engine stopped right after starting (code ${code ?? signal}). ${this._tail()}`);
          return;
        }
        if (!wasCurrent || this._shuttingDown) return;
        // Hum ne khud band kiya ho to state pehle hi 'stopped' hai.
        if (this.state === 'ready') {
          console.warn(`[VoiceBeta] engine stopped unexpectedly (code ${code ?? signal}). ${this._tail()}`);
          this._setState('error', { code: 'engine_exited', message: `Engine stopped (code ${code ?? signal}). ${this._tail()}`.trim() });
          // Unexpected exit of a running engine: the supervisor brings it back (backoff, gives up on a crash loop).
          this._supervisor.exited({ code: code ?? signal });
        }
      });
    });
  }

  // ── Screen ka kaam (engine ke haath: mouse / keyboard) ────────────────────

  /**
   * Engine ki khabar: screen ka kaam shuru hua / ek qadam / khatam.
   * `task` user ka apna jumla hai — sirf us ki apni screen ke HUD par jata hai, log mein nahi.
   */
  _onScreen(message) {
    const phase = String(message.phase || '');
    if (phase === 'start') {
      this._endScreen('stopped');
      this._screenRuns += 1;
      const maxSteps = Number.isInteger(message.max_steps) && message.max_steps > 0 ? message.max_steps : undefined;
      this._screen = { id: `beta-${this._screenRuns}`, maxSteps };
      // Jarvis ki window apni jagah rehti hai: dimagh khud taskbar / Alt+Tab se
      // doosri app par jata hai (config.py ki screen hidayat).
      this._overlayEvent({
        event: 'task_queued', id: this._screen.id, source: 'voice', max_steps: maxSteps,
        task: clean(message.task, 200) || 'Working on your screen',
      });
      this._overlayEvent({ event: 'task_started', id: this._screen.id, max_steps: maxSteps });
    } else if (phase === 'step' && this._screen) {
      this._overlayEvent({
        event: 'step', id: this._screen.id, step: Number(message.step) || 0, max_steps: this._screen.maxSteps,
        thought: clean(message.label, 120), action: '',
      });
    } else if (phase === 'end') {
      this._endScreen(['done', 'stopped', 'interrupted'].includes(message.status) ? message.status : 'done', Number(message.steps) || undefined);
    }
  }

  /**
   * "Show me how" (engine screen.py point_at): ring + label at each step, drawn by the
   * HUD process (computer-overlay.js -> overlay_hud.py). Nothing is clicked. `clear` when
   * the hands act, or the conversation ends.
   */
  _onPointer(message) {
    if (message.phase === 'show') {
      this._overlayEvent({ event: 'pointer', steps: Array.isArray(message.steps) ? message.steps.slice(0, 8) : [] });
    } else {
      this._overlayEvent({ event: 'pointer_clear' });
    }
  }

  /**
   * Asal computer agent (chat / phone / asal voice ka diya hua kaam) ki khabar.
   * Mouse ek hai: jab wo chale to Beta ke haath screen nahi chherte, aur Beta
   * beech mein ho to ruk jata hai (us ka dimagh agle qadam par wajah sunta hai).
   * main.js is manager ko wohi events deta hai jo us agent ka overlay leta hai —
   * computer-manager.js ko haath nahi lagta.
   */
  onComputerEvent(ev) {
    const busy =
      ev?.event === 'task_queued' || ev?.event === 'task_starting' || ev?.event === 'task_started' || ev?.event === 'step' || ev?.event === 'stopping' ? true :
      ev?.event === 'task_done' || ev?.event === 'process_exit' ? false :
      null;
    if (busy === null || busy === this._computerBusy) return;
    this._computerBusy = busy;
    void this._pushMouse();
    if (busy && this._screen) void this.interruptWork();
  }

  async _pushMouse() {
    if (!this.child || this.state !== 'ready') return;
    try { await this._request('POST', '/beta/mouse', { busy: this._computerBusy }); } catch { /* engine ja chuka: agli baat-cheet par dobara jata hai */ }
  }

  _endScreen(status, steps) {
    const screen = this._screen;
    if (!screen) return;
    this._screen = null;
    this._overlayEvent({ event: 'task_done', id: screen.id, status, steps, summary: '' });
  }

  _overlayEvent(event) {
    try { this.overlay?.event(event); } catch (err) { console.warn('[VoiceBeta] overlay:', err?.message || err); }
  }

  /** Chalta kaam roko (HUD ka Esc). Baat-cheet chalti rehti hai. */
  async interruptWork() {
    // "Roko" (HUD ka Esc, Jarvis ka lock): "show me how" ki ring bhi hat jaye.
    this._overlayEvent({ event: 'pointer_clear' });
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const result = await this._request('POST', '/beta/interrupt');
      return { ok: true, stopped: Boolean(result.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  // ── Classic voice ka kaam (engine work.py — wohi Claude Agent SDK dimagh) ──

  /**
   * Classic ka kaam kis raaste par chalega, ya kyun nahi chal sakta. Kaam Claude
   * Code harness karta hai: Jarvis Cloud, apni Anthropic key, OpenRouter par Claude
   * ka model, ya muft Gemini key (engine ka pul — gemini_relay.py).
   */
  _workRoute(config) {
    const mode = this._mode(config);
    if (mode === 'cloud') return { ok: true, mode };
    const provider = this._provider(config);
    if (!this._acts(config, provider)) return { ok: false, code: 'brain_not_claude' };
    if (!this._brainKey(config, provider)) return { ok: false, code: `${provider}_key_missing` };
    return { ok: true, mode, provider };
  }

  /**
   * Kaam ke liye Cloud gateway ka jawab (plan chalta hai? dimagh ka model?) — taaza
   * ho to yaad se (WORK_CLOUD_TTL_MS). Sirf kamyab jawab yaad rehta hai: "plan nahi"
   * / "hadd bhar gayi" har dafa gateway se taaza.
   */
  async _workCloudSession(config) {
    const cached = this._workCloud;
    if (cached && Date.now() - cached.at < WORK_CLOUD_TTL_MS) return { ok: true, cloud: cached.cloud };
    const opened = await this._openCloudSession(config);
    this._workCloud = opened.ok ? { at: Date.now(), cloud: opened.cloud } : null;
    return opened;
  }

  /**
   * Classic (Gemini Live) ki baat-cheet judi: engine abhi se garam — pehla PC ka kaam
   * ~1 s mein shuru (pehle thanda engine ~10 s + gateway ~3 s leta tha, aur user is
   * khamoshi mein "karo" keh kar wohi kaam dobara bhejwa deta tha). Kaam ka raasta hi
   * na ho (Claude ki chabi / Cloud nahi) to kuch nahi uthta. Kabhi throw nahi karta.
   */
  async workWarm() {
    this._classicLive = true;
    this._memoryUserActive();
    const config = this._read();
    const route = this._workRoute(config);
    if (!route.ok) return { ok: true, warmed: false, code: route.code };
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return { ok: true, warmed: true, cloud: false, code: opened.code };
      }
      return { ok: true, warmed: true };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed' };
    }
  }

  /**
   * Classic ki baat-cheet band: thori der (WORK_KEEP_WARM_MS) baad engine bhi band —
   * magar New voice chal rahi ho ya koi kaam chal raha ho to nahi.
   */
  workIdle() {
    this._classicLive = false;
    if (this.child && !this._session) this._scheduleIdleStop(WORK_KEEP_WARM_MS);
    return { ok: true };
  }

  /**
   * Gemini Live (Classic) ka `agent_task`: kaam engine ke dimagh ko. Foran lautta
   * hai ("shuru hua" / "chalte kaam mein gaya" / "dohraya — kuch naya nahi"); qadam
   * aur report `voice-beta:work` par aate hain. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, task: string, joined: boolean, duplicate?: boolean} | {ok: false, code: string, message?: string}>}
   */
  async workTask({ desk, task, text, userName, intent } = {}) {
    const deskId = String(desk || '');
    const body = clean(text, MAX_WORK_TEXT_CHARS);
    if (!WORK_ID.test(deskId) || !body) return { ok: false, code: 'bad_request' };
    this._memoryUserActive();
    const taskId = WORK_ID.test(String(task || '')) ? String(task) : `task-${crypto.randomBytes(5).toString('hex')}`;
    const config = this._read();
    const route = this._workRoute(config);
    if (!route.ok) return route;
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return { ok: false, code: opened.code, message: opened.message || '' };
        // Purana gateway jo dimagh Claude nahi deta: wahan kaam nahi hota (sirf baat).
        if (opened.cloud.brain_provider !== 'anthropic') return { ok: false, code: 'cloud_no_agent' };
        cloud = opened.cloud;
      }
      // Wohi config jo New ko jata hai — magar kirdar / yaadash ke baghair, aur
      // Gemini ki chabi bhi nahi (kaam ko us ki zaroorat nahi) — siwaye jab dimagh
      // khud Gemini ho: tab wohi chabi kaam karti hai.
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      payload.agent = { user_name: clean(userName, 60) };
      // Gemini ka kaun sa tool: naya kaam / chalte kaam mein tabdeeli / roka hua kaam wapas.
      const kind = WORK_INTENTS.has(intent) ? intent : 'task';
      // Plan F9: the task id doubles as the turn id. When the answer is lost on the way (the engine
      // was unreachable), the same request is sent once more; the engine runs it only once.
      const request = { desk: deskId, task: taskId, text: body, config: payload, intent: kind, turn_id: taskId };
      let res;
      try {
        res = await this._request('POST', '/work/task', request);
      } catch (err) {
        if (err?.code !== 'engine_unreachable') throw err;
        await this._ensureEngine();
        res = await this._request('POST', '/work/task', request);
      }
      if (res.status !== 200 || !res.data?.ok) {
        return { ok: false, code: res.data?.code || 'work_rejected', message: res.data?.message || '' };
      }
      const started = String(res.data.task || taskId);
      this._workTasks.set(started, deskId);
      // Naya (ya garam) engine: use pata ho ke mouse abhi kis ke paas hai.
      await this._pushMouse();
      return { ok: true, task: started, joined: Boolean(res.data.joined), ...(res.data.duplicate || res.data.repeat ? { duplicate: true } : null) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
    }
  }

  /** Classic ka chalta kaam roko (dimagh zinda rehta hai). */
  async workStop({ desk } = {}) {
    const deskId = String(desk || '');
    if (!WORK_ID.test(deskId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/work/stop', { desk: deskId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /** Classic ki baat-cheet khatam aur koi kaam nahi chal raha: dimagh (Claude Code ka process) band. */
  async workClose({ desk } = {}) {
    const deskId = String(desk || '');
    if (!WORK_ID.test(deskId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, closed: false };
    try {
      const res = await this._request('POST', '/work/close', { desk: deskId });
      return { ok: true, closed: Boolean(res.data?.closed) };
    } catch {
      return { ok: true, closed: false };
    }
  }

  /** Classic ka kaam kahan tak pohncha (Gemini ka `agent_task_status`). */
  async workStatus({ desk } = {}) {
    const deskId = String(desk || '');
    if (!WORK_ID.test(deskId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] };
    try {
      const res = await this._request('POST', '/work/status', { desk: deskId });
      const data = res.data || {};
      return {
        ok: true,
        open: Boolean(data.open),
        busy: Boolean(data.busy),
        task: String(data.task || ''),
        steps: Number(data.steps) || 0,
        jobs: Array.isArray(data.jobs) ? data.jobs.map((job) => clean(job, 160)).filter(Boolean) : [],
        ...(data.starting ? { starting: true } : null),
        ...(data.stopping ? { stopping: true } : null),
      };
    } catch {
      return { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] };
    }
  }

  // ── Visual Hub ka drawer (engine visual.py — wohi Claude Agent SDK dimagh) ──

  /**
   * Visual Hub ka HTML page user ke APNE dimagh par: wohi raasta jo Classic ke
   * kaam ka hai — Jarvis Cloud, apni Claude / OpenRouter key, ya muft Gemini key.
   * Drawer ke paas koi tool nahi (engine `tools=[]`), wo sirf likhta hai.
   * Foran lautta hai; lafz `voice-beta:visual` par aate hain. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, run: string} | {ok: false, code: string, message?: string}>}
   */
  async visualRun({ run, kind, system, prompt } = {}) {
    const runId = String(run || '');
    const visualKind = String(kind || '');
    const systemText = typeof system === 'string' ? system.trim() : '';
    const promptText = typeof prompt === 'string' ? prompt.trim() : '';
    if (!WORK_ID.test(runId) || !VISUAL_KINDS.has(visualKind) || !systemText || !promptText) return { ok: false, code: 'bad_request' };
    if (systemText.length > MAX_VISUAL_SYSTEM_CHARS) return { ok: false, code: 'bad_request', message: 'system prompt too long' };
    const config = this._read();
    const route = this._visualRoute(config);
    if (!route.ok) return route;
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return { ok: false, code: opened.code, message: opened.message || '' };
        // Purana gateway jo dimagh Claude nahi deta: drawer wahan nahi chalta (app ka purana designer).
        if (opened.cloud.brain_provider !== 'anthropic') return { ok: false, code: 'cloud_no_agent' };
        cloud = opened.cloud;
      }
      // Wohi config jo Classic ke kaam ko jata hai — kirdar / yaadash ke baghair, aur
      // Gemini ki chabi sirf tab jab dimagh khud Gemini ho.
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      const res = await this._request('POST', '/visual/run', {
        run: runId,
        kind: visualKind,
        system: systemText,
        prompt: promptText.slice(0, MAX_VISUAL_PROMPT_CHARS),
        config: payload,
      });
      if (res.status !== 200 || !res.data?.ok) {
        const held = localBrainSkipLine('visual page', res.data?.code);
        if (held) console.log(held);
        return { ok: false, code: res.data?.code || 'visual_rejected', message: res.data?.message || '' };
      }
      this._visualRuns.add(runId);
      // Raasta bhi: Custom API par nakaami ka card user ki usi chabi ka naam leta hai.
      return { ok: true, run: runId, route: route.mode === 'cloud' ? 'cloud' : route.provider };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
    } finally {
      this._idleAfterVisual();
    }
  }

  /**
   * Voice judi: Visual Hub ka drawer peeche se garam (pehla page bhi foran — thanda
   * Claude Code process ~2–3 s leta hai, garam ~0.1 s). Engine pehle se chal raha ho
   * tabhi; sirf is ke liye engine nahi uthaya jata. Kabhi throw nahi karta.
   */
  async visualWarm({ kind, system } = {}) {
    const visualKind = String(kind || '');
    const systemText = typeof system === 'string' ? system.trim() : '';
    if (!VISUAL_KINDS.has(visualKind) || !systemText || systemText.length > MAX_VISUAL_SYSTEM_CHARS) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, warmed: false };
    const config = this._read();
    const route = this._visualRoute(config);
    if (!route.ok) return { ok: true, warmed: false, code: route.code };
    try {
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok || opened.cloud.brain_provider !== 'anthropic') return { ok: true, warmed: false };
        cloud = opened.cloud;
      }
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      const res = await this._request('POST', '/visual/warm', { kind: visualKind, system: systemText, config: payload });
      return { ok: true, warmed: res.status === 200 && Boolean(res.data?.ok) };
    } catch {
      return { ok: true, warmed: false };
    }
  }

  /** Chalta visual roko (Visual Hub ka Stop, ya naya visual). Hamesha khula. */
  async visualStop({ run } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/visual/stop', { run: runId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /**
   * Drawer kis raaste par chalega, ya kyun nahi. Wohi raaste jo Classic ke kaam ke
   * hain (_workRoute) — drawer bhi Claude Code harness hi hai, bas bina tools ke.
   */
  _visualRoute(config) {
    return this._workRoute(config);
  }

  /** Visual ke baad: koi aur engine ko nahi chala raha to thori der baad band. */
  _idleAfterVisual() {
    if (this.child && !this._session && !this._classicLive) this._scheduleIdleStop(WORK_KEEP_WARM_MS);
  }

  /** Engine ki "visual" khabar (stdout) — saaf kar ke renderer ko. */
  _onVisual(message) {
    const run = String(message.run || '');
    const kind = String(message.kind || '');
    if (!WORK_ID.test(run)) return;
    const waiter = this._meetingWaiters?.get(run);
    if (waiter) {
      if (kind === 'delta' && typeof message.text === 'string') waiter.text += message.text;
      if (kind === 'done') {
        this._meetingWaiters.delete(run);
        this._visualRuns.delete(run);
        waiter.resolve({ status: VISUAL_STATUSES.has(message.status) ? message.status : 'failed', error: clean(message.error, 40), text: waiter.text });
        this._idleAfterVisual();
      }
      return;
    }
    if (kind === 'delta') {
      const text = typeof message.text === 'string' ? message.text.slice(0, MAX_VISUAL_DELTA_CHARS) : '';
      if (text) this._sendVisual({ run, kind, text });
    } else if (kind === 'started') {
      this._sendVisual({ run, kind, warm: Boolean(message.warm) });
    } else if (kind === 'done') {
      this._visualRuns.delete(run);
      const status = VISUAL_STATUSES.has(message.status) ? message.status : 'failed';
      this._sendVisual({
        run,
        kind,
        status,
        error: clean(message.error, 40),
        detail: clean(message.detail, 300),
        truncated: Boolean(message.truncated),
        outputTokens: Number(message.output_tokens) || 0,
        ms: Number(message.ms) || 0,
        firstMs: Number(message.first_ms) || 0,
        warm: Boolean(message.warm),
      });
      this._idleAfterVisual();
    }
  }

  _sendVisual(event) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:visual', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalte visuals renderer mein "atke" na rahein. */
  _failOpenVisuals() {
    // A meeting summary waiting on the engine: answered "failed" (meeting-notes.js keeps the transcript).
    for (const [run, waiter] of this._meetingWaiters || []) {
      this._visualRuns.delete(run);
      waiter.resolve({ status: 'failed', error: 'engine_stopped', text: waiter.text });
    }
    this._meetingWaiters?.clear();
    for (const run of this._visualRuns) {
      this._sendVisual({ run, kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', truncated: false, outputTokens: 0, ms: 0, firstMs: 0, warm: false });
    }
    this._visualRuns.clear();
  }

  // ── Your world ka brief (engine world.py — wohi Claude Agent SDK dimagh) ──

  /**
   * Baayan panel "Your world": user ka APNA dimagh (wohi raasta jo Classic ke kaam
   * ka hai) yaadash ka folder parhta hai, web par dhoondta hai aur brief likhta hai.
   * Dimagh ke paas sirf parhne ke tools hain, aur wo bhi sirf yaadash ke folder par
   * (engine ka pehra); web search yahin main process mein chalti hai (`_onWorld`).
   * Foran lautta hai; qadam aur brief `voice-beta:world` par aate hain. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, run: string, route: string, memory: boolean} | {ok: false, code: string, message?: string}>}
   */
  async worldRun({ run, system, prompt } = {}) {
    const runId = String(run || '');
    const systemText = typeof system === 'string' ? system.trim() : '';
    const promptText = typeof prompt === 'string' ? prompt.trim() : '';
    if (!WORK_ID.test(runId) || !systemText || !promptText) return { ok: false, code: 'bad_request' };
    if (systemText.length > MAX_WORLD_SYSTEM_CHARS) return { ok: false, code: 'bad_request', message: 'system prompt too long' };
    const config = this._read();
    const route = this._workRoute(config);
    // Har nakaami log mein (jarvis_main.log): panel sirf "na ho saka" dikhata hai, wajah yahan.
    const refuse = (code, message = '') => {
      const held = localBrainSkipLine('world brief', code);
      if (held) console.log(held);
      else console.warn(`[VoiceBeta] world brief could not start: ${code}${message ? ` — ${String(message).slice(0, 200)}` : ''}`);
      return { ok: false, code, ...(message ? { message } : null) };
    };
    if (!route.ok) return refuse(route.code);
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return refuse(opened.code, opened.message);
        if (opened.cloud.brain_provider !== 'anthropic') return refuse('cloud_no_agent');
        cloud = opened.cloud;
      }
      // Wohi config jo Classic ke kaam ko jata hai — kirdar ke baghair, aur Gemini ki
      // chabi sirf tab jab dimagh khud Gemini ho (search ki chabiyan engine tak jati hi nahi).
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      // Yaadash ka folder renderer se nahi: seedha FileMemoryService ka is waqt ka account
      // folder (sign out / yaadash band = khali, aur dimagh ko file tools milte hi nahi).
      const memoryDir = this._worldMemoryDir();
      // Jawab se pehle hi yaad: engine ki pehli khabar (stdout) is jawab se pehle bhi aa sakti hai.
      this._worldRuns.add(runId);
      const res = await this._request('POST', '/world/run', {
        run: runId,
        system: systemText,
        prompt: promptText.slice(0, MAX_WORLD_PROMPT_CHARS),
        config: payload,
        max_searches: MAX_WORLD_SEARCHES,
        ...(memoryDir ? { memory_dir: memoryDir } : null),
      });
      if (res.status !== 200 || !res.data?.ok) {
        this._worldRuns.delete(runId);
        return refuse(res.data?.code || 'world_rejected', res.data?.message || '');
      }
      const via = route.mode === 'cloud' ? 'cloud' : route.provider;
      console.log(`[VoiceBeta] world brief started — route ${via}, memory folder ${res.data.memory ? 'found' : 'not found'}`);
      return { ok: true, run: runId, route: via, memory: Boolean(res.data.memory) };
    } catch (err) {
      this._worldRuns.delete(runId);
      return refuse(err?.code || 'engine_failed', err?.message || String(err));
    } finally {
      this._idleAfterVisual();
    }
  }

  // ── Meeting notes (meeting-notes.js; engine meeting.py + visual.py kind "meeting") ──

  /**
   * Which speech path writes a meeting down, decided like the voice's own (Settings > Voice > speech),
   * and which brain writes the summary. No engine, no network. Never throws.
   * route: 'google' (own Gemini key) | 'cloud' (Jarvis Cloud) | 'offline' (this PC) | 'auto' (offline
   * when there is no way online, else google / cloud) | '' with `code`.
   */
  meetingRoute() {
    try {
      const config = this._read();
      const mode = this._mode(config);
      const speech = config.speech || 'cloud';
      const work = this._workRoute(config);
      const brain = work.ok ? (work.mode === 'cloud' ? 'cloud' : work.provider) : '';
      const base = { brain, brainCode: work.ok ? '' : work.code, mode, speech, languages: [...config.speechLanguages] };
      if (speech === 'offline') return { ...base, route: 'offline' };
      const online = mode === 'cloud' ? (this._cloudState().signedIn ? 'cloud' : '') : (this._geminiKey(config).key ? 'google' : '');
      if (speech === 'auto') return { ...base, route: online ? 'auto' : 'offline', online };
      if (!online) return { ...base, route: '', code: mode === 'cloud' ? 'cloud_signin' : 'gemini_key_missing' };
      return { ...base, route: online, online };
    } catch {
      return { route: '', code: 'unavailable' };
    }
  }

  // ── People: the may-they question before a tool call (engine identity_gate.py) ──

  /** People is on or off, and whether its answers are followed (`enforce`) or only recorded (`log`). Re-sent on every engine start. */
  setIdentityGate({ enabled, mode } = {}) {
    this._identityGate = { enabled: Boolean(enabled), mode: mode === 'enforce' ? 'enforce' : 'log' };
    return this._pushIdentityGate();
  }

  async _pushIdentityGate() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/beta/identity', this._identityGate || { enabled: false, mode: 'log' });
      return res.status === 200 && res.data?.ok ? { ok: true, enabled: res.data.enabled === true } : { ok: false, code: clean(res.data?.code, 40) || 'identity_failed' };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  async _answerIdentity(message) {
    const id = clean(message.id, 40);
    if (!id) return;
    let answer = { effect: 'deny', mode: this._identityGate?.mode || 'log' };
    try {
      if (typeof this.onIdentityAsk === 'function') {
        const given = this.onIdentityAsk({ action: clean(message.action, 40), channel: message.channel === 'typed' ? 'typed' : 'voice', tool: clean(message.tool, 80) });
        if (given && typeof given.effect === 'string') answer = { effect: given.effect, mode: given.mode === 'enforce' ? 'enforce' : 'log' };
      }
    } catch { /* the deny above stands */ }
    try { await this._request('POST', '/beta/identity/answer', { id, ...answer }); } catch { /* the engine stopped: nobody is waiting */ }
  }

  // ── People: who the engine is talking to (identity/memory-scope.js) ────────

  /**
   * The speaker state: who is speaking, who is at the screen, and whether their memory may be used
   * right now. Names and preferences only, never an id. Kept here and sent again whenever the
   * engine starts; `{ on: false }` (People off) makes the engine behave as it did before.
   */
  setSpeakerState(state) {
    const one = (p) => ({ known: p?.known === true, name: clean(p?.name, 60), language: clean(p?.language, 16), style: clean(p?.style, 200), private: p?.private === true });
    this._speakerState = state && state.on === true ? { on: true, voice: one(state.voice), typed: one(state.typed) } : { on: false };
    return this._pushSpeakerState();
  }

  async _pushSpeakerState() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/beta/identity/speaker', this._speakerState || { on: false });
      return res.status === 200 && res.data?.ok ? { ok: true } : { ok: false, code: clean(res.data?.code, 40) || 'speaker_state_failed' };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  // ── People: speaker prints (engine speaker.py) ─────────────────────────────

  /**
   * The app's switch for speaker prints. Kept here and sent again whenever the engine starts.
   * Resolves the engine's answer `{ ok, enabled, available, model }`, or `{ ok: false, code }`
   * while no engine runs (the switch is then applied when one does).
   */
  setSpeakerPrints(on) {
    this._speakerWanted = Boolean(on);
    return this._pushSpeakerSwitch();
  }

  async _pushSpeakerSwitch() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/beta/speaker', { enabled: this._speakerWanted === true });
      if (res.status !== 200 || !res.data?.ok) return { ok: false, code: clean(res.data?.code, 40) || 'speaker_failed' };
      return { ok: true, enabled: res.data.enabled === true, available: res.data.available === true, model: clean(res.data.model, 80) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  /**
   * One enrolment recording (16-bit mono PCM, base64) in, its speaker print and sound checks out.
   * Starts the engine if it is not running. The print is for the identity service only.
   * Resolves `{ ok, probes, model, quality }` or `{ ok: false, code, quality? }`. Never throws.
   */
  async speakerPrint({ pcm, sampleRate } = {}) {
    if (typeof pcm !== 'string' || !pcm || pcm.length > MAX_SPEAKER_SAMPLE_B64 || !Number.isInteger(sampleRate)) return { ok: false, code: 'bad_request' };
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      this._speakerWanted = true;
      const on = await this._pushSpeakerSwitch();
      if (!on.ok) return on;
      if (!on.available) return { ok: false, code: 'no_model' };
      const res = await this._request('POST', '/beta/speaker/embed', { pcm, sample_rate: sampleRate });
      const data = res.data || {};
      if (res.status !== 200) return { ok: false, code: clean(data.code, 40) || 'speaker_failed' };
      if (!data.ok) return { ok: false, code: clean(data.reason, 40) || 'no_print', quality: data.quality };
      return { ok: true, probes: data.probes, model: data.model, quality: data.quality };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed' };
    } finally {
      this._idleAfterVisual();
    }
  }

  /**
   * One piece of a meeting written down (engine POST /meeting/transcribe). Resolves
   * { ok, text, route, silent? } or { ok: false, code }. Never throws.
   * People, who said what (identity/meeting-speakers.js, set as `this.meetingSpeakers` by main.js):
   * when that wants it for this `meeting`, the engine is asked to tell the speakers apart and
   * `text` comes back as lines "Name: …" / "Speaker 2: …". The engine's voice prints stop here.
   */
  async meetingTranscribe({ audio, rate, meeting } = {}) {
    if (typeof audio !== 'string' || !audio || audio.length > MAX_MEETING_AUDIO_B64 || !MEETING_RATES.includes(rate)) {
      return { ok: false, code: 'bad_request' };
    }
    const config = this._read();
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      const speech = config.speech || 'cloud';
      // Only what writing a meeting down needs: the speech path, never the brain's keys.
      const common = {
        character: { id: 'meeting', name: 'Jarvis', gender: 'male', prompt: 'Jarvis' },
        speech,
        offline_ears: config.offlineEars || 'base',
        language: this._language(),
        extra_languages: [...(config.speechLanguages || [])],
      };
      let payload = null;
      if (speech !== 'offline' && this._mode(config) === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (opened.ok) payload = { mode: 'cloud', cloud: opened.cloud, brain: { thinking: 'low' }, ...common };
        else if (speech === 'cloud') return { ok: false, code: opened.code };
      }
      if (!payload) {
        const gemini = speech === 'offline' ? '' : this._geminiKey(config).key;
        // The engine's config wants a brain; this one is never called (meeting.py only reads the speech path).
        payload = { mode: 'custom', voice: 'live', keys: { gemini }, brain: { provider: 'gemini', model: 'meeting-notes', thinking: 'low' }, ...common };
        if (speech === 'auto' && !gemini) payload.speech = 'offline';
      }
      // Off unless main.js wired it, People and recognition are on, and the piece belongs to a known meeting.
      const who = this.meetingSpeakers?.wanted(meeting) ? this.meetingSpeakers : null;
      let timer;
      const res = await Promise.race([
        this._request('POST', '/meeting/transcribe', { audio, rate, config: payload, ...(who ? { speakers: true } : null) }),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 504, data: { code: 'timeout' } }), MEETING_PIECE_TIMEOUT_MS); }),
      ]).finally(() => clearTimeout(timer));
      if (res.status !== 200 || !res.data?.ok) return { ok: false, code: clean(res.data?.code, 40) || 'meeting_failed' };
      // null when the piece came back whole (a cloud path, no models, nothing to label): the plain text stays.
      const said = who ? who.label({ meeting, lines: res.data.lines, speakers: res.data.speakers, model: res.data.model }) : null;
      return { ok: true, text: String(said?.text || res.data.text || '').slice(0, 20000), route: clean(res.data.route, 20), silent: Boolean(res.data.silent) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed' };
    } finally {
      this._idleAfterVisual();
    }
  }

  /** The meeting is over: what was kept to tell its speakers apart is dropped (identity/meeting-speakers.js). Never throws. */
  meetingEnded(meeting) {
    try { return this.meetingSpeakers?.end(meeting) === true; } catch { return false; }
  }

  /**
   * The meeting's summary on the user's own brain: the tool-less visual drawer (kind "meeting"),
   * answered here instead of on the window. Resolves { ok, text } or { ok: false, code }. Never throws.
   */
  async meetingSummary({ system, prompt, timeoutMs = MEETING_SUMMARY_TIMEOUT_MS } = {}) {
    const run = `meeting-${crypto.randomBytes(6).toString('hex')}`;
    if (!WORK_ID.test(run)) return { ok: false, code: 'bad_request' };
    if (!this._meetingWaiters) this._meetingWaiters = new Map();
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    // Before the run starts: the engine's first event may come before visualRun answers.
    this._meetingWaiters.set(run, { text: '', resolve: resolveDone });
    const started = await this.visualRun({ run, kind: 'meeting', system, prompt });
    if (!started.ok) {
      this._meetingWaiters.delete(run);
      return { ok: false, code: started.code || 'engine_failed' };
    }
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const event = await Promise.race([done, timeout]);
    clearTimeout(timer);
    if (!event) {
      this._meetingWaiters.delete(run);
      void this.visualStop({ run });
      return { ok: false, code: 'timeout' };
    }
    if (event.status !== 'done') return { ok: false, code: event.error || event.status || 'failed' };
    return { ok: true, text: event.text.slice(0, 40000) };
  }

  /**
   * A routine (electron/services/routines.js) on the brief's brain: the same route, tools and guard
   * as "Write my brief" (memory folder read-only + the app's web search; no screen, no shell, no
   * files elsewhere), but run by the main process and answered here instead of on the World page.
   * Resolves { ok: true, text, sources } or { ok: false, code, message }. Never throws.
   */
  async runRoutine({ run, system, prompt, timeoutMs = 6 * 60 * 1000 } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    // Before the run starts: the engine's first event may come before worldRun answers.
    this._routineWaiters.set(runId, resolveDone);
    const started = await this.worldRun({ run: runId, system, prompt });
    if (!started.ok) {
      this._routineWaiters.delete(runId);
      return { ok: false, code: started.code || 'engine_failed', message: started.message || '' };
    }
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const event = await Promise.race([done, timeout]);
    clearTimeout(timer);
    if (!event) {
      this._routineWaiters.delete(runId);
      void this.worldStop({ run: runId });
      return { ok: false, code: 'timeout', message: 'The routine took too long and was stopped.' };
    }
    if (event.status !== 'done') return { ok: false, code: event.error || event.status || 'failed', message: event.detail || '' };
    return { ok: true, text: String(event.text || ''), sources: Array.isArray(event.sources) ? event.sources : [] };
  }

  /** Chalta brief roko. Hamesha khula. */
  async worldStop({ run } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/world/stop', { run: runId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /** FileMemoryService ka is waqt ka account folder (na ho to ''). */
  _worldMemoryDir() {
    // People, each person's own memory: the notes of the person at the screen, or none.
    if (this._memoryScope?.active?.()) { try { return this._memoryScope.notesDir('typed'); } catch { return ''; } }
    if (!this.fileMemory || typeof this.fileMemory.folder !== 'function') return '';
    try {
      const actual = String(this.fileMemory.folder() || '');
      return actual ? this._memoryDir(actual) : '';
    } catch {
      return '';
    }
  }

  /** Engine ki "world" khabar (stdout): search yahin chalti hai, baqi saaf ho kar renderer ko. */
  _onWorld(message) {
    const run = String(message.run || '');
    const kind = String(message.kind || '');
    if (!WORK_ID.test(run) || !this._worldRuns.has(run)) return;
    if (kind === 'search') {
      void this._worldSearch(run, String(message.id || ''), message.query, Number(message.n) || 0);
    } else if (kind === 'started') {
      this._sendWorld({ run, kind, memory: Boolean(message.memory) });
    } else if (kind === 'step') {
      const tool = String(message.tool || '');
      if (!WORLD_STEP_TOOLS.has(tool)) return;
      this._sendWorld({ run, kind, tool, detail: clean(message.detail, 120), n: Number(message.n) || 0 });
    } else if (kind === 'done') {
      this._worldRuns.delete(run);
      const status = WORLD_STATUSES.has(message.status) ? message.status : 'failed';
      // Sirf ginti aur code — brief ka matn / yaadon ke naam log mein kabhi nahi.
      console.log(`[VoiceBeta] world brief ${status}${message.error ? ` (${clean(message.error, 40)}${message.detail ? `: ${clean(message.detail, 200)}` : ''})` : ''} — ${Number(message.reads) || 0} memories, ${Number(message.searches) || 0} searches, ${Math.round((Number(message.ms) || 0) / 1000)} s`);
      const sources = (Array.isArray(message.sources) ? message.sources : [])
        .filter((s) => s && /^https:\/\//i.test(String(s.uri || '')))
        .slice(0, MAX_WORLD_SOURCES)
        .map((s) => ({ uri: String(s.uri).slice(0, 2000), title: clean(s.title, 160) }));
      this._sendWorld({
        run,
        kind,
        status,
        error: clean(message.error, 40),
        detail: clean(message.detail, 300),
        text: typeof message.text === 'string' ? message.text.slice(0, MAX_WORLD_BRIEF_CHARS) : '',
        sources,
        searches: Number(message.searches) || 0,
        reads: Number(message.reads) || 0,
        ms: Number(message.ms) || 0,
        ...(Number.isFinite(message.cost_usd) ? { costUsd: Number(message.cost_usd) } : null),
      });
      this._idleAfterVisual();
    }
  }

  /**
   * Brief ke dimagh ne web search maangi: wohi raaste jo dimagh ke `web_search` tool
   * ke hain (Cloud = gateway; Custom API = user ki chabiyan). Natija engine ko wapas
   * (matn + asli links); renderer ko sirf "kya dhoonda aur mila ya nahi".
   */
  async _worldSearch(run, id, rawQuery, n) {
    const query = webSearch.cleanQuery(rawQuery);
    this._sendWorld({ run, kind: 'step', tool: 'search', detail: clean(query, 120), n });
    const result = query ? await this._searchRaw(`${query}. ${WORLD_SEARCH_ASK}`) : { ok: false, code: 'bad_request' };
    if (!result.ok) console.warn(`[VoiceBeta] world search failed: ${result.code}${result.reason ? ` — ${result.reason}` : ''}`);
    this._sendWorld({ run, kind: 'searched', ok: Boolean(result.ok), code: result.ok ? '' : clean(result.code, 40), n });
    const body = result.ok
      ? { ok: true, text: String(result.text || '').slice(0, 6000), sources: (result.sources || []).filter((s) => s && s.uri).slice(0, 10) }
      : { ok: false, text: `The web search is not available right now (${result.code || 'error'}). Carry on with what you already found.`, sources: [] };
    try {
      await this._request('POST', '/world/search-result', { run, id, ...body });
    } catch { /* engine ja chuka: brief "engine_stopped" ban kar khatam hota hai */ }
  }

  // ── Browser (Wave E2): the engine asks, web-agent.js acts, the result goes back ──

  /**
   * Engine event `{"event":"browser","id","action","args"}`: run it in the web agent and POST the
   * result to `/browser/result`. Page content is passed through as data; the engine wraps it as
   * untrusted before the brain sees it. Never throws.
   */
  async _onBrowser(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    if (!this._webAgent) {
      result = { ok: false, code: 'unavailable', message: 'The browser is not available in this app.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this._webAgent.run(String(message.action || ''), args);
      } catch (err) {
        result = { ok: false, code: 'browser_failed', message: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/browser/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  // ── Memory for the work desk: the engine asks, memory/service.js acts, the result goes back ──

  /**
   * Engine event `{"event":"memory","id","action","args"}` (jarvis_voice/app_memory.py): run it on the
   * memory store and POST the result to `/memory/result`. Only remember / recall / forget; fields are
   * checked and capped here. Never throws.
   */
  async _onMemory(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    try {
      result = await this._runMemory(String(message.action || ''), message.args);
    } catch (err) {
      result = { ok: false, code: 'memory_failed', message: String(err?.message || err).slice(0, 300) };
    }
    try {
      await this._request('POST', '/memory/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  async _runMemory(action, rawArgs) {
    // People, each person's own memory (identity/memory-scope.js): the store is the one of the person
    // at the screen; with nobody known there the tool answers one plain sentence and uses no memory.
    // The rest of this method then runs unchanged on that store.
    if (!this._memoryRouted && this._memoryScope?.active?.()) {
      let mine = null;
      try { mine = this._memoryScope.workMemory(); } catch { mine = null; }
      if (!mine || mine.ok !== true || !mine.store) return { ok: false, code: clean(mine?.code, 40) || 'unavailable', message: clean(mine?.message, 300) || 'Memory is not available right now.' };
      return this._runMemory.call(Object.create(this, { _memory: { value: mine.store }, _memoryRouted: { value: true } }), action, rawArgs);
    }
    if (!this._memory) return { ok: false, code: 'unavailable', message: 'Memory is not available in this app.' };
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const line = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
    if (action === 'remember') {
      const text = line(args.text);
      if (!text) return { ok: false, code: 'empty', message: 'Nothing to remember.' };
      if (text.length > MEMORY_TEXT_MAX) {
        return { ok: false, code: 'too_long', message: `Not saved: one memory holds at most ${MEMORY_TEXT_MAX} characters. Save it as two or more memories.` };
      }
      const about = line(args.about).slice(0, MEMORY_ABOUT_MAX);
      // Same provenance as the New lane's remember tool (renderer tools/remember.ts): source 'voice', no
      // session key, so the store marks it as written by the assistant. sourceRef names the work desk.
      const out = await this._memory.remember({ text, source: 'voice', sourceRef: 'remember:work', ...(about ? { about } : null) });
      return pickMemory(out, ['message', 'duplicate']);
    }
    if (action === 'recall' || action === 'forget') {
      const query = line(args.query).slice(0, MEMORY_QUERY_MAX);
      if (!query) return { ok: false, code: 'empty', message: 'Say what to look for.' };
      if (action === 'forget') {
        if (typeof this._memory.forgetByQuery !== 'function') return { ok: false, code: 'unavailable', message: 'Forgetting is not available.' };
        return pickMemory(await this._memory.forgetByQuery({ query, mind: 'voice' }), ['message']);
      }
      const recall = typeof this._memory.recallHybrid === 'function' ? 'recallHybrid' : typeof this._memory.recall === 'function' ? 'recall' : '';
      if (!recall) return { ok: false, code: 'unavailable', message: 'Memory search is not available.' };
      const out = await this._memory[recall]({ query, mind: 'voice' });
      if (!out || out.ok === false) return { ok: false, code: out && out.enabled === false ? 'off' : 'memory_failed', message: 'Memory is off or could not be searched.' };
      return { ok: true, status: clean(out.status, 20), text: String(out.text || '').slice(0, MEMORY_RESULT_MAX) };
    }
    return { ok: false, code: 'bad_action', message: 'Unknown memory action.' };
  }

  /**
   * The switched-on, tested connectors with their tool lists (no secrets, no command lines). Nothing
   * while locked or signed out (the service checks) or when there are none: the field is left out.
   */
  _connectorsPayload() {
    if (!this.connectors) return null;
    try {
      const list = this.connectors.forEngine();
      return Array.isArray(list) && list.length > 0 ? list : null;
    } catch (err) {
      console.warn('[VoiceBeta] connectors not ready:', err?.message || err);
      return null;
    }
  }

  /**
   * Engine event `{"event":"connector","id","connector","tool","args"}` (jarvis_voice/connectors.py, B1):
   * run the call in the connectors service (it checks the lock, that the connector is on and the tool
   * known, shows the privacy flag, cuts the answer) and POST the result to `/connector/result`. The
   * engine already asked the user per the connector's permission. Never throws; args are never logged.
   */
  async _onConnector(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    if (!this.connectors) {
      result = { ok: false, code: 'unavailable', text: 'Connectors are not available in this app.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this.connectors.call(String(message.connector || '').slice(0, 16), String(message.tool || '').slice(0, 64), args);
      } catch (err) {
        result = { ok: false, code: 'connector_failed', text: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/connector/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  /**
   * Engine event `{"event":"chrome","id","action","args"}` (jarvis_voice/chrome.py, B9): run it in Chrome
   * control (chrome-control.js asks the user, redacts, checks the allowlist) and POST the result to
   * `/chrome/result`. Never throws.
   */
  async _onChrome(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    if (!this._chrome) {
      result = { ok: false, code: 'unavailable', message: 'Chrome control is not available in this app.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this._chrome.run(String(message.action || ''), args);
      } catch (err) {
        result = { ok: false, code: 'chrome_failed', message: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/chrome/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  _closeBrowser(reason) {
    try { this._webAgent?.close(reason); } catch { /* ignore */ }
  }

  _sendWorld(event) {
    // A routine's run (routines.js) is answered here and never shown on the World page.
    const waiter = this._routineWaiters.get(event?.run);
    if (waiter) {
      if (event.kind === 'done') {
        this._routineWaiters.delete(event.run);
        waiter(event);
      }
      return;
    }
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:world', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalte briefs renderer mein "atke" na rahein. */
  _failOpenWorlds() {
    for (const run of this._worldRuns) {
      this._sendWorld({ run, kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', text: '', sources: [], searches: 0, reads: 0, ms: 0 });
    }
    this._worldRuns.clear();
  }

  // ── Jarvis ki Ruh (engine soul.py — awareness ka dimagh, Claude Agent SDK) ──

  /**
   * Awareness ki ek soch Ruh se: user ka apna dimagh-raasta (Cloud / apni Claude ya
   * OpenRouter key / muft Gemini — wohi jo Classic ke kaam ka), halka Claude, aur
   * tools sirf yaadash ke folder ke (engine ka pehra). Yaadash Claude Code ki OFFICIAL
   * auto memory hai — wohi folder aur wohi "# Memory" hidayat jo New voice ki hai
   * (FileMemoryService.agentSetup). Foran lautta hai; qadam aur jawab `voice-beta:soul`
   * par. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, run: string, route: string} | {ok: false, code: string, message?: string}>}
   */
  async soulThink({ run, mode, system, prompt, images } = {}) {
    const runId = String(run || '');
    const kind = SOUL_MODES.has(mode) ? mode : '';
    const systemText = typeof system === 'string' ? system.trim() : '';
    const promptText = typeof prompt === 'string' ? prompt.trim() : '';
    if (!WORK_ID.test(runId) || !kind || !systemText || !promptText) return { ok: false, code: 'bad_request' };
    if (systemText.length > MAX_SOUL_SYSTEM_CHARS) return { ok: false, code: 'bad_request', message: 'system prompt too long' };
    const pictures = (Array.isArray(images) ? images : [])
      .filter((url) => typeof url === 'string' && url.length <= MAX_SOUL_IMAGE_CHARS && SOUL_IMAGE.test(url))
      .slice(0, MAX_SOUL_IMAGES);
    const config = this._read();
    const route = this._workRoute(config);
    // Nakaami ki wajah log mein; renderer chupke se purane halke dimagh par soch leta hai.
    const refuse = (code, message = '') => {
      const held = localBrainSkipLine(`soul ${kind}`, code);
      if (held) console.log(held);
      else if (code !== 'busy') console.warn(`[VoiceBeta] soul thought could not start: ${code}${message ? ` — ${String(message).slice(0, 200)}` : ''}`);
      return { ok: false, code, ...(message ? { message } : null) };
    };
    if (!route.ok) return refuse(route.code);
    // People, each person's own memory: these thoughts live in the Owner's notes, so they run only
    // while the Owner is the one at the screen and nobody else may be there.
    if (this._memoryScope?.active?.()) { let own = false; try { own = this._memoryScope.ownerAtScreen() === true; } catch { own = false; } if (!own) return refuse('no_memory'); }
    if (!this.fileMemory || typeof this.fileMemory.agentSetup !== 'function') return refuse('no_memory');
    let setup = null;
    try { setup = await this.fileMemory.agentSetup(); } catch { setup = null; }
    const memoryDir = setup && setup.ok && setup.dir ? this._memoryDir(setup.dir) : '';
    // Yaadash nahi (sign out / band) = ruh nahi: us ka poora wujood yaadash hai.
    if (!memoryDir) return refuse('no_memory');
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return refuse(opened.code, opened.message);
        if (opened.cloud.brain_provider !== 'anthropic') return refuse('cloud_no_agent');
        cloud = opened.cloud;
      }
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      this._soulRuns.add(runId);
      const res = await this._request('POST', '/soul/think', {
        run: runId,
        mode: kind,
        // App ka prompt + Claude Code ki official "# Memory" hidayat (custom prompt par SDK khud nahi bhejta).
        system: `${systemText}\n\n${String(setup.rules || '')}`.trim(),
        prompt: promptText.slice(0, MAX_SOUL_PROMPT_CHARS),
        images: pictures,
        config: payload,
        memory_dir: memoryDir,
      });
      if (res.status !== 200 || !res.data?.ok) {
        this._soulRuns.delete(runId);
        return refuse(res.data?.code || 'soul_rejected', res.data?.message || '');
      }
      const via = route.mode === 'cloud' ? 'cloud' : route.provider;
      return { ok: true, run: runId, route: via };
    } catch (err) {
      this._soulRuns.delete(runId);
      return refuse(err?.code || 'engine_failed', err?.message || String(err));
    } finally {
      this._idleAfterVisual();
    }
  }

  /** Chalti soch roko (awareness band hui). Hamesha khula. */
  async soulStop({ run } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/soul/stop', { run: runId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /** Engine ki "soul" khabar (stdout) — saaf kar ke renderer ko. Note ka matn kabhi log mein nahi. */
  _onSoul(message) {
    const run = String(message.run || '');
    const kind = String(message.kind || '');
    if (!WORK_ID.test(run) || !this._soulRuns.has(run)) return;
    if (kind === 'started') {
      this._sendSoul({ run, kind, images: Number(message.images) || 0 });
    } else if (kind === 'step') {
      const tool = String(message.tool || '');
      if (!SOUL_STEP_TOOLS.has(tool)) return;
      this._sendSoul({ run, kind, tool, file: clean(message.file, 120), action: clean(message.action, 12), n: Number(message.n) || 0 });
    } else if (kind === 'done') {
      this._soulRuns.delete(run);
      const status = SOUL_STATUSES.has(message.status) ? message.status : 'failed';
      const writes = (Array.isArray(message.writes) ? message.writes : [])
        .filter((w) => w && typeof w.file === 'string')
        .slice(0, 20)
        .map((w) => ({ file: clean(w.file, 120), action: w.action === 'created' ? 'created' : 'updated' }));
      console.log(`[VoiceBeta] soul (${clean(message.mode, 8)}) ${status}${message.error ? ` (${clean(message.error, 40)}${message.detail ? `: ${clean(message.detail, 200)}` : ''})` : ''} — ${Number(message.reads) || 0} read, ${writes.length} written, ${Math.round((Number(message.ms) || 0) / 100) / 10} s`);
      this._sendSoul({
        run,
        kind,
        status,
        error: clean(message.error, 40),
        detail: clean(message.detail, 300),
        text: typeof message.text === 'string' ? message.text.slice(0, MAX_SOUL_TEXT_CHARS) : '',
        writes,
        reads: Number(message.reads) || 0,
        ms: Number(message.ms) || 0,
        model: clean(message.model, 80),
        ...(Number.isFinite(message.cost_usd) ? { costUsd: Number(message.cost_usd) } : null),
      });
      this._idleAfterVisual();
    }
  }

  _sendSoul(event) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:soul', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalti sochein renderer mein "atki" na rahein. */
  _failOpenSouls() {
    for (const run of this._soulRuns) {
      this._sendSoul({ run, kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', text: '', writes: [], reads: 0, ms: 0, model: '' });
    }
    this._soulRuns.clear();
  }

  /** Engine ki "work" khabar (stdout) — saaf kar ke renderer ko. */
  _onWork(message) {
    const kind = String(message.kind || '');
    if (!WORK_EVENT_KINDS.has(kind)) return;
    const desk = String(message.desk || '');
    const task = String(message.task || '');
    if (!WORK_ID.test(desk) || !WORK_ID.test(task)) return;
    const event = { desk, task, kind };
    const cid = cidOf(message);
    if (cid) event.cid = cid;
    if (kind === 'started' || kind === 'done') {
      console.log(`[VoiceBeta] work ${kind} desk=${desk} task=${task}${kind === 'done' ? ` status=${clean(message.status, 20)}` : ''}${cid ? ` cid=${cid}` : ''}`);
    }
    if (kind === 'started') {
      this._workTasks.set(task, desk);
      event.origin = WORK_ORIGINS.has(message.origin) ? message.origin : 'task';
      // "followup": kaam ke aakhir mein joda hukm — Gemini ko batana hai ke kis baat ka jawab hai.
      if (event.origin === 'followup') event.text = clean(message.text, 300);
    } else if (kind === 'step') {
      event.step = Number(message.step) || 0;
      // The tool's name only (no arguments): the page lights its Screen flag for a screen tool.
      event.tool = clean(message.tool, 80);
      event.label = clean(message.label, 160);
    } else if (kind === 'step_failed') {
      event.step = Number(message.step) || 0;
      event.output = clean(message.output, 400);
    } else if (kind === 'job') {
      event.status = clean(message.status, 20);
      event.label = clean(message.label, 160);
      event.running = Number(message.running) || 0;
    } else if (kind === 'done') {
      this._workTasks.delete(task);
      event.origin = WORK_ORIGINS.has(message.origin) ? message.origin : 'task';
      // Cloud ne chabi / plan par roka: yaad wala gateway jawab purana — agla kaam taaza poochhe.
      if (message.status === 'failed' && /auth|billing|401|402|403|sign.?in|plan/i.test(`${message.error_kind || ''} ${message.error || ''}`)) {
        this._workCloud = null;
      }
      event.status = ['completed', 'failed', 'stopped'].includes(message.status) ? message.status : 'failed';
      event.report = clean(message.report, 6000);
      event.steps = Number(message.steps) || 0;
      event.jobs = Array.isArray(message.jobs) ? message.jobs.map((job) => clean(job, 160)).filter(Boolean) : [];
      if (message.error) event.error = clean(message.error, 600);
      if (message.error_kind) event.errorKind = clean(message.error_kind, 40);
      // Apni keys par kaam kis dimagh par tha — renderer ka card (ApiIssueModal) sahi
      // provider ka naam aur hal dikhaye. Cloud par nahi (wahan andar ka naam raaz hai).
      if (message.error) {
        try {
          const config = this._read();
          if (this._mode(config) === 'custom') event.provider = this._provider(config);
        } catch { /* config na parhi ja saki: card provider ke baghair */ }
      }
    }
    this._sendWork(event);
  }

  /**
   * Engine ka "run" (ek kaam wale turn ka hisaab, New ya Classic) — saaf kar ke
   * `recordRun` ko. Sirf fehrist wali qeemat aur ginti; raasta (Cloud / apni key)
   * isi waqt ki settings se. Kuch bhi ghalat ho to chup chaap gira do — ye kabhi
   * throw nahi karta, na engine ke stdout ko rokta hai.
   */
  _phoneOn() {
    try { return Boolean(this._sendToPhone && this._phoneReady()); } catch { return false; }
  }

  _onPhone(message) {
    const text = typeof message.text === 'string' ? message.text.slice(0, 300) : '';
    if (!text || !this._sendToPhone) return;
    Promise.resolve(this._sendToPhone(text))
      .then((result) => console.log('[VoiceBeta] phone:', result?.ok ? `sent (${result.sent})` : result?.code || 'not sent'))
      .catch((err) => console.warn('[VoiceBeta] phone:', err?.message || err));
  }

  /**
   * The engine asks before an irreversible action ("Ask before irreversible actions" is on).
   * The banner is drawn by preload.js; with no window to ask in, the answer is no right away.
   */
  _sendToWindow(channel, payload) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    } catch { /* window gone */ }
  }

  /** Background task changed in the engine (tasks/): keep the latest copy and tell the Task panel. */
  _onTask(message) {
    const task = taskSummary(message.task);
    if (!task) return;
    const before = this._tasks.get(task.id);
    if (!before || before.status !== task.status) {
      const cid = cidOf(message);
      console.log(`[VoiceBeta] task ${task.id} ${task.status}${cid ? ` cid=${cid}` : ''}`);
    }
    this._tasks.set(task.id, task);
    if (this._tasks.size > 60) this._tasks.delete(this._tasks.keys().next().value);
    this._sendToWindow('voice-beta:task', task);
    try { this._onTaskHook?.(task); } catch { /* phone is optional */ }
  }

  /**
   * The engine is gone, so none of its background tasks is running now: the phone's task card is
   * told so through the same hook, or it would go on showing them as live. The Task panel's copy
   * (`_tasks`) is left as it is — the engine keeps these tasks on disk and takes them up again at
   * its next start (tasks/runner.py), and reports them again then.
   */
  _endOpenTasks() {
    if (!this._onTaskHook) return;
    for (const task of this._tasks.values()) {
      if (!TASK_OPEN.has(task.status)) continue;
      try { this._onTaskHook({ ...task, status: 'stopped', reason: 'engine_stopped' }); } catch { /* phone is optional */ }
    }
  }

  /** Usage totals and provider health for the status panel (engine /usage). */
  async usage(args = {}) {
    if (!this.child || this.state !== 'ready') return { ok: false, code: 'engine_off', message: 'The voice engine is not running.' };
    const days = Math.max(1, Math.min(Number(args?.days) || 30, 366));
    try {
      const res = await this._request('GET', `/usage?days=${days}`);
      return res.data?.ok ? { ok: true, usage: res.data.usage, health: res.data.health } : { ok: false, code: 'engine_error' };
    } catch (err) {
      return { ok: false, code: 'engine_error', message: clean(err?.message, 200) };
    }
  }

  /** The Task panel's commands: list / get / pause / resume / cancel / stop / wrap_up / steer / priority. */
  async tasksCommand(args = {}) {
    const action = String(args?.action || '').toLowerCase();
    if (!TASK_ACTIONS.has(action)) return { ok: false, code: 'bad_request' };
    const id = String(args?.id || '');
    if (action !== 'list' && !TASK_ID.test(id)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') {
      return action === 'list' ? { ok: true, offline: true, tasks: [...this._tasks.values()] } : { ok: false, code: 'engine_off' };
    }
    const body = { action, ...(id ? { id } : null) };
    if (action === 'steer') body.note = clean(args?.note, 2000);
    if (action === 'priority') body.priority = ['low', 'normal', 'high'].includes(args?.priority) ? args.priority : 'normal';
    try {
      const res = await this._request('POST', '/tasks/command', body);
      const data = res.data || {};
      if (Array.isArray(data.tasks)) {
        const tasks = data.tasks.map(taskSummary).filter(Boolean);
        for (const task of tasks) this._tasks.set(task.id, task);
        return { ok: Boolean(data.ok), tasks };
      }
      const task = taskSummary(data.task);
      if (task) this._tasks.set(task.id, task);
      return { ok: Boolean(data.ok), message: clean(data.message || data.error, 300), task };
    } catch (err) {
      return { ok: false, code: 'engine_error', message: clean(err?.message, 200) };
    }
  }

  _onApprove(message) {
    const ask = this._approvals.add(message);
    if (!ask) return;
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) {
      this.answerApproval({ id: ask.id, approved: false }).catch(() => {});
      return;
    }
    console.log('[VoiceBeta] approval asked');
    win.webContents.send('voice-beta:approve', ask);
    try { if (!win.isFocused()) win.flashFrame(true); } catch { /* cosmetic */ }
  }

  /** Tell the banner to close (answered elsewhere, timed out or engine gone). null = all. */
  _sendApprovalClosed(id) {
    const win = this.mainWindow;
    if (win && !win.isDestroyed()) win.webContents.send('voice-beta:approve-closed', { id });
  }

  /**
   * A question from the app itself (mail-calendar: an email to send, an event to add) on the same
   * banner. Answered here in main: never forwarded to the engine, and no brain can answer it.
   * Resolves true only for Approve in time; no window, a timeout, an engine stop or anything else is no.
   */
  askUser({ summary, detail = '', timeoutSecs = 120 } = {}) {
    if (!this._localAsks) this._localAsks = new Map();
    const ask = parseAsk({ id: crypto.randomBytes(16).toString('hex'), summary, detail, timeout: timeoutSecs });
    const win = this.mainWindow;
    if (!ask || !win || win.isDestroyed()) return Promise.resolve(false);
    return new Promise((resolve) => {
      const settle = (approved) => {
        if (!this._localAsks.delete(ask.id)) return;
        clearTimeout(timer);
        this._sendApprovalClosed(ask.id);
        resolve(approved === true);
      };
      const timer = setTimeout(() => settle(false), ask.timeoutSecs * 1000 + 2000);
      timer.unref?.();
      this._localAsks.set(ask.id, settle);
      console.log('[VoiceBeta] app approval asked');
      win.webContents.send('voice-beta:approve', ask);
      try { if (!win.isFocused()) win.flashFrame(true); } catch { /* cosmetic */ }
    });
  }

  /** The user's answer from the banner: forwarded only for an id the engine itself asked about. */
  async answerApproval(args = {}) {
    const body = answerBody(args);
    const local = this._localAsks?.get(body.id);
    if (local) {
      try { this.mainWindow?.flashFrame?.(false); } catch { /* cosmetic */ }
      local(body.approved);
      return { ok: true, delivered: true };
    }
    if (!this._approvals.take(body.id)) return { ok: false, code: 'unknown_approval' };
    this._sendApprovalClosed(body.id);
    try { this.mainWindow?.flashFrame?.(false); } catch { /* cosmetic */ }
    try {
      const res = await this._request('POST', '/beta/approve', body);
      return { ok: res.status === 200, delivered: Boolean(res.data?.delivered) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  _onRun(message) {
    try {
      if (!RUN_MODES.has(message?.mode) || !RUN_STATUSES.has(message?.status)) return;
      const count = (value, max) => {
        const n = Number(value);
        return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : 0;
      };
      const tools = [];
      for (const item of Array.isArray(message.tools) ? message.tools : []) {
        if (tools.length >= RUN_MAX_TOOLS) break;
        const name = typeof item?.name === 'string' ? item.name : '';
        if (!RUN_TOOL.test(name) || tools.some((tool) => tool.name === name)) continue;
        tools.push({ name, calls: count(item.calls, 10000), errors: count(item.errors, 10000), ms: count(item.ms, 24 * 60 * 60 * 1000) });
      }
      const errorKind = typeof message.error_kind === 'string' && RUN_KIND.test(message.error_kind) ? message.error_kind : '';
      const run = {
        mode: message.mode,
        route: this._runRoute(),
        trigger: RUN_TRIGGERS.has(message.trigger) ? message.trigger : 'user',
        status: message.status,
        errorKind: message.status === 'failed' ? (errorKind || 'unknown') : '',
        steps: count(message.steps, 10000),
        toolCalls: count(message.tool_calls, 10000),
        toolErrors: count(message.tool_errors, 10000),
        held: count(message.held, 10000),
        refused: count(message.refused, 10000),
        durationMs: count(message.duration_ms, 24 * 60 * 60 * 1000),
        tools,
      };
      if (run.mode === 'classic') run.origin = WORK_ORIGINS.has(message.origin) ? message.origin : 'task';
      // A New-lane run belongs to the chat its conversation was opened for (only for memory's look back:
      // main's telemetry keeps a fixed list of fields, and this is not one).
      else if (this._session?.chat) run.chat = this._session.chat;
      this._recordRun(run);
    } catch (err) {
      console.warn('[VoiceBeta] run accounting failed (ignored):', err?.message || err);
    }
  }

  /** Kaam kis raaste par chala: "cloud" | "anthropic" | "openrouter" | "gemini" | "unknown". */
  _runRoute() {
    try {
      const config = this._read();
      if (this._mode(config) === 'cloud') return 'cloud';
      const provider = this._provider(config);
      return RUN_ROUTES.has(provider) ? provider : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  _sendWork(event) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:work', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalte kaam renderer mein "atke" na rahein. */
  _failOpenWork(reason) {
    for (const [task, desk] of this._workTasks) {
      this._sendWork({ desk, task, kind: 'done', origin: 'task', status: 'failed', report: '', steps: 0, jobs: [], error: reason });
    }
    this._workTasks.clear();
  }

  /**
   * Engine ki stderr ki aakhri lines — app ke Logs panel tak jati hain. Asal
   * ghalti (Python ka "ImportError: DLL load failed …") hamesha AAKHIR mein
   * hoti hai, is liye kaatna ho to shuru se katta hai, aakhir se nahi.
   */
  _tail() {
    const lines = this._stderrTail.slice(-STDERR_REPORT_LINES).join('\n');
    return lines ? `Last lines:\n${lines.slice(-STDERR_REPORT_CHARS)}` : '';
  }

  async _request(method, route, body) {
    if (!this.child || !this.port || !this.token) throw { code: 'engine_stopped', message: 'Engine is not running.' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-jarvis-voice-token': this.token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      return { status: response.status, data };
    } catch (err) {
      throw { code: 'engine_unreachable', message: err?.message || String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Beta khula: engine uthao, settings do. Jawab mein wo pata jis par renderer
   * WebRTC ka offer bhejta hai.
   */
  /**
   * The user started talking or typing: the memory store's look back after a task (plan D4), if one
   * is running, stops now and waits for quiet again. The digest already waits on _memoryBusy.
   */
  _memoryUserActive() {
    try { this._memory?.userActive?.(); } catch { /* memory is optional */ }
  }

  /**
   * While a conversation is open the memory store's digest and indexer wait, so a background model
   * call never competes with the turn the user is waiting for (NEXT_LEVEL_PLAN F1). A call that is
   * never hung up (the window crashed) does not hold them off for good: after BUSY_MAX_MS it lets go.
   */
  _memoryBusy(on) {
    if (this._busyTimer) { clearTimeout(this._busyTimer); this._busyTimer = null; }
    try { this._memory?.setBusy?.(on); } catch { /* memory is optional */ }
    if (on) {
      this._busyTimer = setTimeout(() => { this._busyTimer = null; try { this._memory?.setBusy?.(false); } catch { /* */ } }, BUSY_MAX_MS);
      if (typeof this._busyTimer.unref === 'function') this._busyTimer.unref();
    }
  }

  async start({ character, agent, startedAt } = {}) {
    // A conversation opening, or the warm-up on the first keystroke: the user is here (plan D4).
    this._memoryUserActive();
    this._cancelIdleStop();
    const config = this._read();
    const missing = this._missing(config);
    try {
      const waitFrom = Date.now();
      await this._ensureEngine();
      const engineWaitMs = Date.now() - waitFrom;
      // Kirdar ke baghair (sirf engine garam karna ho) config nahi bheja jata —
      // aur gateway se bhi nahi poochha jata.
      const starting = Boolean(clean(character?.prompt, MAX_PROMPT_CHARS));
      // Warm-up only (the user has begun to type): the engine rests again by itself if no conversation follows.
      if (!starting && !this._session && !this._classicLive) this._scheduleIdleStop(WORK_KEEP_WARM_MS);
      let cloud = null;
      let gatewayMs = null;
      if (starting && this._mode(config) === 'cloud') {
        const gatewayFrom = Date.now();
        const opened = await this._openCloudSession(config);
        gatewayMs = Date.now() - gatewayFrom;
        if (!opened.ok) return { ok: false, code: opened.code, message: opened.message || '', missing };
        cloud = opened.cloud;
      }
      const payload = this._enginePayload(config, character, cloud, agent);
      // "Start" ka hisaab engine ke log mein (voice-beta.log) — kis qadam ne kitna waqt liya.
      if (starting) payload.timing = startTiming({ startedAt, engineWaitMs, gatewayMs });
      // Engine ka faisla: dimagh kaam bhi karega (Claude) ya sirf baat. App ki
      // chat isi se jaanti hai ke ek "baari" kab poori hui.
      let agentOn = false;
      if (starting) {
        // A conversation is opening: the memory store's background jobs wait (plan F1).
        this._memoryBusy(true);
        const pushed = await this._request('POST', '/beta/config', payload);
        if (pushed.status !== 200) {
          return { ok: false, code: pushed.data?.code || 'config_rejected', message: pushed.data?.message || '' };
        }
        agentOn = pushed.data?.config?.agent?.on === true;
        // Web search (aur aage koi bhi tool jo key maange) isi raaste par chale
        // jis par ye baat-cheet shuru hui — beech mein Settings badlein to bhi.
        this._session = { mode: cloud ? 'cloud' : 'custom', provider: cloud ? null : this._provider(config) };
        // The chat this conversation was opened for (the page hangs up on a chat switch): its runs name
        // it, so the memory's look back (plan D4) reads that chat. Never sent to the engine.
        const chat = typeof agent?.chat === 'string' ? agent.chat.trim() : '';
        if (RUN_CHAT.test(chat)) this._session.chat = chat;
        // Naya (ya garam) engine: use pata ho ke mouse abhi kis ke paas hai.
        await this._pushMouse();
      }
      // `clip`: is baat-cheet ke kaan clip wale hain — renderer ise "tayyar" (standby) rakh sakta hai.
      // `token` is a placeholder (engine-auth.js): main adds the real one on the way out.
      return { ok: true, url: `http://127.0.0.1:${this.port}`, token: engineAuth.pageToken(this.token), missing, agent: agentOn, clip: starting && payload.clip === true, ...(this._trimmed?.length ? { trimmed: [...this._trimmed] } : null) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err), missing };
    }
  }

  /** Provider se models ki list — yehi chabi ki jaanch bhi hai. `key` na ho to mehfooz wali. */
  async checkProvider({ provider, key, url } = {}) {
    // The spare Gemini key is checked as a Gemini key (typed: that key; saved: the saved spare).
    if (provider === 'geminiBackup') {
      const spare = cleanKey(key) || this._read().keys.geminiBackup;
      if (!spare) return { ok: false, code: 'gemini_key_missing' };
      return this.checkProvider({ provider: 'gemini', key: spare });
    }
    if (!PROVIDERS.includes(provider)) return { ok: false, code: 'bad_provider' };
    const config = this._read();
    if (provider === 'ollama') {
      // Ollama: no key — the check is its model list (GET /api/tags) at the given or saved server.
      const draftUrl = cleanOllamaUrl(url || key);
      if (draftUrl === null) return { ok: false, code: 'ollama_bad_url' };
      const useUrl = draftUrl || config.ollamaUrl;
      if (!useUrl) return { ok: false, code: 'ollama_url_missing' };
      this._cancelIdleStop();
      try {
        await this._ensureEngine();
        const result = await this._request('POST', '/beta/models', { provider, url: useUrl });
        return result.data && typeof result.data === 'object' ? result.data : { ok: false, code: 'engine_failed' };
      } catch (err) {
        return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
      }
    }
    const draft = cleanKey(key);
    const useKey = draft || this._brainKey(config, provider);
    if (!useKey) return { ok: false, code: `${provider}_key_missing` };
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      const result = await this._request('POST', '/beta/models', { provider, key: useKey });
      return result.data && typeof result.data === 'object' ? result.data : { ok: false, code: 'engine_failed' };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
    }
  }

  /**
   * The model names on an Ollama server (GET {url}/api/tags), straight from the main process:
   * no engine start, no key, 3 s timeout. `url` = the address being typed (LAN allowed, same
   * rules as cleanOllamaUrl); empty = the saved one. Never throws.
   *
   * @returns {Promise<{ok: true, url: string, models: string[]} | {ok: false, code: string, message?: string}>}
   */
  async ollamaModels({ url } = {}) {
    const draft = cleanOllamaUrl(url);
    if (draft === null) return { ok: false, code: 'ollama_bad_url' };
    const useUrl = draft || this._read().ollamaUrl;
    if (!useUrl) return { ok: false, code: 'ollama_url_missing' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OLLAMA_TAGS_TIMEOUT_MS);
    try {
      const response = await this._fetch(`${useUrl}/api/tags`, { method: 'GET', signal: controller.signal, redirect: 'error' });
      if (!response.ok) return { ok: false, code: 'ollama_http', message: `The server answered ${response.status}.` };
      const data = await response.json().catch(() => null);
      if (!data || !Array.isArray(data.models)) return { ok: false, code: 'ollama_not_ollama', message: 'That address did not answer like an Ollama server.' };
      const models = [];
      for (const item of data.models) {
        const name = clean(item?.name ?? item?.model, 120);
        // Embedding-only models (nomic-embed-text, mxbai-embed-large, ...) cannot chat: not offered.
        if (MODEL_ID.test(name) && !/embed/i.test(name) && !models.includes(name)) models.push(name);
        if (models.length >= MAX_OLLAMA_MODELS) break;
      }
      return { ok: true, url: useUrl, models };
    } catch (err) {
      const timedOut = err?.name === 'AbortError';
      return { ok: false, code: timedOut ? 'ollama_timeout' : 'ollama_unreachable', message: timedOut ? 'No answer within 3 seconds.' : 'Could not reach that address.' };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Dimagh ka `web_search` tool (renderer lib/beta/agent.ts se). Raasta wohi
   * jis par baat-cheet chal rahi hai: Jarvis Cloud = gateway; Custom API =
   * user ki Gemini key, phir Claude ki apni search (dimagh wali key par).
   * Tafseel web-search.js mein. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: boolean, text: string, via?: string}>}  `text` seedha dimagh ko jata hai.
   */
  async webSearch({ query } = {}) {
    const q = webSearch.cleanQuery(query);
    if (!q) return { ok: false, text: 'query parameter is required and must be a non-empty string.' };
    const result = await this._searchRaw(q);
    if (result.ok) {
      console.log(`[VoiceBeta] web search (${result.mode}) → ${result.via}`);
      return { ok: true, via: result.via, text: webSearch.formatResult(result) || 'No results found.' };
    }
    console.warn(`[VoiceBeta] web search (${result.mode}) failed: ${result.code}${result.reason ? ` — ${result.reason}` : ''}`);
    return { ok: false, code: result.code, text: webSearch.failureText(result) };
  }

  /**
   * Ek web search, kachcha natija (matn + sources alag) — `webSearch` (dimagh ka tool)
   * aur Your world ka brief dono isi se. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: boolean, mode: string, via?: string, text?: string, sources?: Array<{title: string, uri: string}>, code?: string, reason?: string}>}
   */
  async _searchRaw(q) {
    const config = this._read();
    const mode = this._session?.mode || this._mode(config);
    let result;
    try {
      if (mode === 'cloud') {
        const access = await this._getCloudAccess().catch(() => null);
        if (!access?.ok || !access.gateway || !access.token) {
          result = { ok: false, code: access?.code === 'cloud_unavailable' ? 'search_network' : 'cloud_signin' };
        } else {
          const url = String(access.gateway).replace(/^ws(s?):/, 'http$1:').replace(/\/+$/, '');
          result = await webSearch.searchCloud({ url, token: access.token, query: q, fetchImpl: this._fetch });
        }
      } else {
        const provider = this._session?.provider || this._provider(config);
        result = await webSearch.searchWithOwnKeys({
          query: q,
          fetchImpl: this._fetch,
          keys: {
            gemini: this._geminiKey(config).key,
            // Claude ki search sirf us key par jis se dimagh chalta hai (user ka apna bill).
            anthropic: provider === 'anthropic' ? config.keys.anthropic : '',
            openrouter: provider === 'openrouter' ? this._openRouterKey(config).key : '',
          },
          log: (line) => console.warn(`[VoiceBeta] web search: ${line}`),
        });
      }
    } catch (err) {
      result = { ok: false, code: 'search_network', reason: err?.message || String(err) };
    }
    return { ...result, mode };
  }

  /** Chalti baat-cheet band (engine chalta rehta hai). */
  async hangup() {
    this._memoryBusy(false);
    // A run that ends after this is not tied to the chat any more (memory falls back to its own guess).
    if (this._session) delete this._session.chat;
    this._endScreen('stopped');
    if (!this.child || this.state !== 'ready') return { ok: true };
    try { await this._request('POST', '/beta/hangup'); } catch { /* engine ja chuka */ }
    return { ok: true };
  }

  /**
   * User Beta se nikla: baat-cheet band, chabiyan engine ki yaad-dasht se
   * saaf, aur thori der baad engine bhi band.
   */
  async leave() {
    this._memoryBusy(false);
    this._endScreen('stopped');
    this._session = null;
    if (!this.child) return { ok: true };
    if (this.state === 'ready') {
      try { await this._request('POST', '/beta/forget'); } catch { /* engine ja chuka */ }
    }
    this._scheduleIdleStop();
    return { ok: true };
  }

  /**
   * Thori der baad engine band — magar Classic ka koi kaam chal raha ho to us ke
   * khatam hone tak nahi, aur Classic ki baat-cheet chal rahi ho to bilkul nahi
   * (us ka desk — pichle kaam ki yaad — aur garam engine usi ke liye hain).
   */
  _scheduleIdleStop(ms = KEEP_WARM_MS) {
    this._cancelIdleStop();
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      // A conversation that began after the timer was set (a warm-up, then the first message) is never cut by it.
      if (this._classicLive || this._session) return;
      if (this._workTasks.size > 0 || this._visualRuns.size > 0 || this._worldRuns.size > 0 || this._soulRuns.size > 0) this._scheduleIdleStop(ms);
      else this.stop();
    }, ms);
    if (typeof this._idleTimer.unref === 'function') this._idleTimer.unref();
  }

  _cancelIdleStop() {
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = null;
  }

  /**
   * User ne chat mitayi: us ki Beta notebook (SDK session ki file, aur us ke
   * sub-agents ka folder) bhi PC se mit jaye. Engine chal raha ho ya nahi —
   * sirf files. Ghalat / anjaan id par kuch nahi hota.
   */
  forgetSession({ id } = {}) {
    const sessionId = String(id || '').toLowerCase();
    if (!SESSION_ID.test(sessionId)) return { ok: false, code: 'bad_session' };
    const projects = path.join(this.userDataDir, 'voice-beta-agent', 'projects');
    let removed = 0;
    let folders = [];
    try { folders = fs.readdirSync(projects, { withFileTypes: true }).filter((entry) => entry.isDirectory()); } catch { /* koi notebook nahi */ }
    for (const folder of folders) {
      for (const name of [`${sessionId}.jsonl`, sessionId]) {
        const target = path.join(projects, folder.name, name);
        try {
          if (!fs.existsSync(target)) continue;
          fs.rmSync(target, { recursive: true, force: true });
          removed += 1;
        } catch (err) {
          console.warn('[VoiceBeta] notebook could not be deleted:', err.message);
        }
      }
    }
    return { ok: true, removed };
  }

  /**
   * Chat box ki wo files jo disk par nahi (paste ki gayi tasveer): PC par rakh
   * kar raasta lautao. Dimagh (Claude Agent SDK) inhein khud kholta hai — jaise
   * Claude Code mein file ka raasta de do. Chuni gayi files ka apna raasta
   * pehle se hota hai, wo yahan nahi aatin.
   */
  stageFiles({ files } = {}) {
    if (!Array.isArray(files) || files.length === 0 || files.length > MAX_ATTACHMENTS) return { ok: false, code: 'bad_files' };
    const decoded = [];
    for (const file of files) {
      const raw = String((file && file.data) || '');
      const buffer = Buffer.from(raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw, 'base64');
      if (!buffer.length || buffer.length > MAX_ATTACHMENT_BYTES) return { ok: false, code: 'bad_files' };
      decoded.push({ name: safeFileName(file.name, String(file.mimeType || '')), buffer });
    }
    const root = path.join(this.userDataDir, ATTACHMENTS_DIR);
    this._sweepAttachments(root);
    const dir = path.join(root, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const used = new Set();
      const paths = decoded.map(({ name, buffer }) => {
        // Do files ka ek hi naam ("image.png" do dafa paste): doosri "image (2).png".
        const ext = path.extname(name);
        let unique = name;
        for (let n = 2; used.has(unique.toLowerCase()); n += 1) unique = `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
        used.add(unique.toLowerCase());
        const target = path.join(dir, unique);
        fs.writeFileSync(target, buffer);
        return target;
      });
      return { ok: true, paths };
    } catch (err) {
      console.warn('[VoiceBeta] file could not be kept:', err.message);
      return { ok: false, code: 'stage_failed', message: err.message };
    }
  }

  /** Purani rakhi hui files (ATTACHMENT_KEEP_MS se purani) — jo mit na sake wo agli dafa. */
  _sweepAttachments(root) {
    let folders = [];
    try { folders = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()); } catch { return; }
    const cutoff = Date.now() - ATTACHMENT_KEEP_MS;
    for (const folder of folders) {
      const target = path.join(root, folder.name);
      try {
        if (fs.statSync(target).mtimeMs < cutoff) fs.rmSync(target, { recursive: true, force: true });
      } catch { /* band file: agli dafa */ }
    }
  }

  /** Engine band. */
  stop() {
    this._supervisor.stop();   // intentional: no restart
    this._cancelIdleStop();
    this._endScreen('stopped');
    this._failOpenWork('The engine was stopped before the work finished.');
    this._failOpenVisuals();
    this._failOpenWorlds();
    this._failOpenSouls();
    this._endOpenTasks();
    this._closeBrowser('engine_stopped');
    this._memoryBusy(false);
    this._session = null;
    this._workCloud = null;
    const child = this.child;
    this.child = null;
    this.port = null;
    this.token = null;
    if (child && child.pid) killProcessTree(child.pid);
    if (this.state !== 'stopped') this._setState('stopped');
    return { ok: true };
  }

  /** App band ho rahi hai: poora tree, abhi (sync). */
  shutdown() {
    this._shuttingDown = true;
    this._supervisor.dispose();
    this._cancelIdleStop();
    const child = this.child;
    this.child = null;
    if (child && child.pid) killProcessTree(child.pid, { sync: true });
    this.state = 'stopped';
  }
}

module.exports = {
  VoiceBetaManager, PROVIDERS, AVAILABLE_PROVIDERS, EXTRA_PROVIDERS, cleanOllamaUrl, cleanFallback, THINKING, MODES, VOICES, AIMS, DEFAULT_MODELS, engineLaunch, legacyBytecodeDir, startTiming,
  localBrainSkipLine,
};
