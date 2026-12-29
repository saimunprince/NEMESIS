'use strict';
/**
 * Problems: one place for everything that went wrong (Status → Problems).
 *
 *   error    an exception or an ERROR line: the main process, the engine, the page
 *   failed   something Jarvis tried and that did not work (a tool, a connection, the engine)
 *   unmet    Jarvis could not do what the user asked (a failed step in the turn, or a reply that says so)
 *   warning  a WARN line of the main process
 *
 * Kept on disk (logs/problems.json) across starts, at most MAX entries. The same problem again soon
 * after is one entry with a count, not a new line. Every text passes log-redact.js (keys, tokens) and
 * the user folder name is masked; what the user asked and the details also pass the memory's secret
 * rules (memory/secrets.js: PINs, OTPs, passwords, card numbers). The report (`report()`) is Markdown written for a coding agent:
 * what happened, where, how often, when, the details, and for "unmet" what the user asked.
 *
 * Nothing here ever writes to the console (the console feeds this): a failure to save is silent.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mask } = require('./log-redact');

const KINDS = Object.freeze(['error', 'failed', 'unmet', 'warning']);
const SOURCES = Object.freeze(['main', 'engine', 'page', 'tool', 'conversation', 'work']);
const MAX = 1000;
const MAX_TITLE = 300;
const MAX_DETAIL = 4000;
// SEC-15: enough of the request to see what was wanted, not the whole of what the user typed.
const MAX_ASK = 120;
/** The same problem within this time is counted on the entry it already has. */
const SAME_MS = 30 * 60 * 1000;
const SAVE_DELAY_MS = 1500;
/** Lines that look like problems but are not: Chromium's harmless notes. */
const NOT_PROBLEMS = [
  /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i,
  /net::ERR_CACHE_MISS/,
  // Local-only mode refusing a cloud address is the switch the user turned on, working; the
  // request it cancelled then shows as ERR_BLOCKED_BY_CLIENT.
  /^\[LocalOnly\] refused /,
  /net::ERR_BLOCKED_BY_CLIENT/,
];
/** The page's console lines that main also logs ("[Renderer] (file:line) …") are the page's. */
const RENDERER_LINE = /^\[Renderer\]\s*(?:\(([^)]*)\)\s*)?/;
/** The same page problem from the page and from main's copy of its console within this time is one. */
const ECHO_MS = 5000;

/**
 * HS-01: PINs, OTPs, passwords and card numbers by the memory's own rules (memory/secrets.js), for
 * the texts that can carry what the user typed ('ask', 'detail'). Never throws: on any error the
 * text is dropped rather than kept unmasked.
 */
function withoutSecrets(text) {
  if (!text) return text;
  try {
    return require('./memory/secrets').redactSecrets(text).text;
  } catch {
    return '';
  }
}

/**
 * SEC-15 (29 Dec 2026): what the user types in answer to a prompt for a PIN or a one-time code is a number
 * and little else ("7391", "it is 482 913"). The chat file masks it by the prompt before it (chat-pin-mask.js);
 * here there is no prompt to look at, so an ask that is only a number, with at most a short lead-in, has its
 * digits masked the same way. A real request with a number in it ("open channel 2048") stays as it is.
 */
const NUMBER_ANSWER = /^(?:(?:it(?:'s| is)|its|here(?: it is)?|ok(?:ay)?|yes|sure|(?:the |my )?(?:pin|code|otp|passcode)(?: is)?|এটা|এটি|হলো|হল|কোড|পিন)[\s,:.-]*){0,3}[0-9\u09E6-\u09EF\u0966-\u096F][0-9\u09E6-\u09EF\u0966-\u096F\s.-]*[.!]?$/i;
function cleanAsk(text) {
  const out = clean(text, MAX_ASK, { secrets: true });
  try { return NUMBER_ANSWER.test(out) ? require('./chat-pin-mask').maskDigitRuns(out) : out; } catch { return ''; }
}

function clean(text, max, { secrets = false } = {}) {
  // Keys, tokens, the user folder name and e-mail addresses (log-redact.js, rules shared with the page).
  let out = mask(String(text ?? ''));
  if (secrets) out = withoutSecrets(out);
  out = out.replace(/\r\n?/g, '\n').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

/**
 * Why it went wrong and what to do, read from the title and details. The first rule that matches
 * wins, so the narrow ones come first. These are the known causes; anything else says so.
 */
const CAUSES = [
  [/screen sharing/i, "The desktop's screen sharing was stopped or not allowed, so Jarvis could not see or use the screen.", 'Ask Jarvis again and allow screen sharing when the desktop asks (Jarvis never answers that question itself).'],
  [/engine (?:stopped unexpectedly|kept stopping)/i, 'The engine process ended on its own (a crash or a killed process).', 'It restarts by itself with a growing wait; if it keeps happening, copy this report and look at the engine log lines in the details.'],
  [/local[_ -]?only/i, 'Local-only mode is on, so cloud services are blocked.', 'Turn Local-only off in Settings, or use a local brain (Ollama).'],
  // Before the AI-provider rule: the world feed's free news source limits requests too, and no key helps there.
  [/(?:\[WorldFeed\]|GDELT)[^\n]*(?:\b429\b|rate[ -]?limit|too many)/i, 'The free news source behind the world feed asked for fewer requests (too many in a short time).', 'Nothing to do: the feed waits and asks again later. If it happens every hour, make the feed ask less often.'],
  // Before the generic 'could not' rule: a global keyboard shortcut another program (or a second copy of the app) holds.
  [/(?:\b(?:Ctrl|Alt|Shift|Cmd|Command|Super|Meta)\+\S+|\[Ask\][^\n]*|shortcut|accelerator|hotkey)[^\n]*could not be registered|global shortcuts?/i, 'Another program, or a second running copy of the app, already holds this keyboard shortcut, or the desktop does not allow global shortcuts.', 'Close the other program or copy; the shortcut is claimed again the next time it is needed. Until then the on-screen Stop buttons work.'],
  // What the problem report of 21 Dec 2026 showed with no known cause (23 Dec 2026).
  [/free daily limit|GenerateRequestsPerDay|requests per day/i, "The AI key's free daily limit is used up; Google resets it at midnight Pacific time.", 'Wait for the reset, or set another brain (Claude, OpenRouter, a local Ollama) or a Gemini key on a paid project in Settings.'],
  [/\b402\b|insufficient credits|never purchased credits|no credits? left|purchase more/i, "The brain's account has no paid credit left (for example OpenRouter).", 'Add credit on that account, or pick another brain in Settings.'],
  [/brain_no_answer|brain stopped answering/i, 'The brain sent nothing for two minutes: a local model (Ollama) still loading or too big for its computer, or a stuck connection.', 'Check that the Ollama computer is on and the model is loaded; try a smaller model, or set a cloud brain as the backup.'],
  [/completed with no audio|returned no audio|gemini_voice_failed/i, 'The voice service sent no sound for one line, a passing fault on its side; the reply switched to the standard voice.', 'Nothing to do if it is rare; if it repeats, pick another voice in Settings → Voice.'],
  [/Unable to perform style diff|Style is not done loading/i, 'The map was asked for a new look while the old one was still loading, so it drew the new one from the start. Harmless.', 'Nothing to fix.'],
  [/ERR_ABORTED[^\n]*jarvis-tiles|jarvis-tiles[^\n]*ERR_ABORTED/i, 'The map stopped loading a tile it no longer needed, because the view moved or zoomed. Harmless.', 'Nothing to fix.'],
  [/memory is paused/i, 'Memory is paused, so nothing was saved, as the user asked.', 'Nothing to fix; turn memory back on in the Memory page to save again.'],
  [/fits more than one|which one they mean/i, 'More than one thing matched, so Jarvis asked which one was meant. This is a question, not a fault.', 'Nothing to fix.'],
  [/last run did not close (?:cleanly|properly)|did not close properly last time|after an unexpected close|workspaces store cleanly/i, 'The app was closed by force last time (ended from Task Manager, a crash, or the PC turned off); it brought back what was saved.', 'Nothing to do if you closed it by force; if not, copy the crash details from Status → Logs.'],
  [/\b429\b|quota|rate[ -]?limit|RESOURCE_EXHAUSTED|too many requests|কোটা|লিমিট|limit sesh|limit shesh/i, 'The AI provider refused: the free quota or rate limit is used up.', 'Wait a minute, add a backup key (Settings → Keys) or set a spare brain (Ollama or OpenRouter).'],
  [/\b40[13]\b|unauthori[sz]ed|forbidden|invalid[ _-]?(?:api[ _-]?)?key|API key not valid|PERMISSION_DENIED/i, 'The provider rejected the key: it is wrong, expired or not allowed for this service.', 'Check or replace the key in Settings → Keys.'],
  [/\b5\d\d\b.*(?:server|unavailable|gateway)|UNAVAILABLE|overloaded|service unavailable|bad gateway/i, 'The service was down or overloaded on its side.', 'Usually passes by itself; try again shortly.'],
  [/\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH)\b|fetch failed|\bnetwork\b|getaddrinfo|socket hang up|\boffline\b/i, 'Could not reach the service: no internet, a blocked port, or the service is not running.', 'Check the internet connection; if it is a local service (engine, Ollama), see that it is running.'],
  [/\btime(?:d)?[ -]?out|\bETIMEDOUT\b|did not finish in time|deadline exceeded|took too long/i, 'It took too long and was stopped.', 'Try again; if it keeps happening, the service or the step is too slow and the code should wait or split the work.'],
  [/ModuleNotFoundError|ImportError|No module named/i, 'A Python package the engine needs is missing.', 'Run `node tools/setup-runtimes.js voice` to install the engine packages.'],
  [/Cannot find module|MODULE_NOT_FOUND/i, 'A program file or package of the app is missing.', 'Reinstall the dependencies (`pnpm install`) or the app.'],
  [/\b(?:EACCES|EPERM)\b|permission denied|access is denied|not permitted/i, 'The system did not allow it: no permission for that file, device or action.', 'Grant the permission (file, microphone, screen) or run the action somewhere Jarvis may write.'],
  [/\bENOENT\b|no such file|not found|does not exist|command not found/i, 'Something it needed was not there: a file, folder, program or item.', 'Check that the file or program exists (and is installed on this system).'],
  [/\blocked\b|signed out|face lock|safe mode/i, 'The app was locked or signed out, so the action was held back on purpose.', 'Unlock or sign in, then try again.'],
  [/not available in this interface|not supported|unsupported|not implemented/i, 'This is not built for this system or this screen yet.', 'A missing feature: add support for it in the code.'],
  [/TypeError|ReferenceError|SyntaxError|RangeError|Cannot read propert|is not a function|is not defined|undefined is not|AttributeError|KeyError|IndexError|NameError|ValueError/i, 'A bug in the code: it used something that was missing or of the wrong kind.', 'Fix it in the code at the place shown under Where, and add a test.'],
  [/MemoryError|ENOMEM|out of memory|heap/i, 'The computer ran out of memory.', 'Close other programs; the code may be holding too much.'],
  [/ENOSPC|no space left|disk full/i, 'The disk is full.', 'Free some disk space.'],
  [/could not|couldn'?t|unable|can'?t|পারিনি|পারছি না|parini|parchi na/i, 'Jarvis did not have a way to do this, or the step it chose did not work.', 'See what was asked: give Jarvis a tool or skill for it, or fix the step that failed.'],
];
const UNKNOWN = ['The cause is not one of the known ones; the details below show what happened.', ''];

function explain(kind, title, detail) {
  const text = `${title}\n${String(detail || '').slice(0, 1500)}`;
  for (const [re, why, fix] of CAUSES) if (re.test(text)) return { why, fix };
  if (kind === 'unmet') return { why: CAUSES[CAUSES.length - 1][1], fix: CAUSES[CAUSES.length - 1][2] };
  return { why: UNKNOWN[0], fix: UNKNOWN[1] };
}

/** Where in the code: the first frame of the app's own in a JS stack, the last one of a Python traceback. */
function whereFrom(title, detail) {
  const text = String(detail || '');
  const py = [...text.matchAll(/File "([^"]+)", line (\d+)(?:, in (\S+))?/g)];
  if (py.length) {
    const [, file, line, fn] = py[py.length - 1];
    return `${shortPath(file)}:${line}${fn ? ` (${fn})` : ''}`;
  }
  for (const m of text.matchAll(/at (?:(\S+) \()?((?:file:\/\/)?[^\s()]+?):(\d+):\d+\)?/g)) {
    const file = m[2];
    if (/node_modules|node:|internal\//.test(file)) continue;
    return `${shortPath(file)}:${m[3]}${m[1] ? ` (${m[1]})` : ''}`;
  }
  const tag = /^\[([A-Za-z][\w .:-]{1,40})\]/.exec(String(title || ''));
  return tag ? tag[1] : '';
}

function shortPath(file) {
  const f = String(file).replace(/^file:\/\//, '').replace(/\\/g, '/');
  const m = /(?:\/NEMESIS\/|app\.asar\/|\/resources\/app\/)(.+)$/.exec(f) || /((?:jarvis_voice|jarvis-voice|electron|src)\/.+)$/.exec(f);
  return m ? m[1] : f.split('/').slice(-2).join('/');
}

/** Numbers, ids and times differ between repeats of one problem: the key leaves them out. */
/** "linux 7.0.0 x64, wayland, GNOME" — through the platform layer. */
function system() {
  try {
    const p = require('../platform').current();
    return [`${p.os} ${os.release()} ${p.arch}`, p.sessionType, p.desktop].filter(Boolean).join(', ');
  } catch {
    return os.release();
  }
}

function keyOf(kind, source, title) {
  const shape = String(title).toLowerCase().replace(/0x[0-9a-f]+|\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').trim();
  return `${kind}|${source}|${shape.slice(0, 200)}`;
}

/**
 * @param {object} o
 * @param {string} o.dir                     the logs folder
 * @param {() => number} [o.now]
 * @param {() => object} [o.appInfo]         { name, version, packaged } for the report
 */
function createProblems({ dir, now = () => Date.now(), appInfo = () => ({}) } = {}) {
  const file = dir ? path.join(dir, 'problems.json') : '';
  let list = [];
  let nextId = 1;
  let timer = null;
  const listeners = new Set();

  try {
    const raw = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    if (raw && Array.isArray(raw.items)) {
      list = raw.items.filter((p) => p && KINDS.includes(p.kind) && typeof p.title === 'string').slice(-MAX)
        // HS-01: a list saved by an older build may hold a PIN the user typed: the user's lines
        // ('asks', and the details of 'unmet' entries, which carry the reply) are cleaned again.
        .map((p) => ({
          ...p,
          asks: Array.isArray(p.asks) ? p.asks.map((a) => cleanAsk(a)).filter(Boolean) : [],
          ...(p.kind === 'unmet' && typeof p.detail === 'string' ? { detail: clean(p.detail, MAX_DETAIL, { secrets: true }) } : {}),
        }));
      nextId = list.reduce((n, p) => Math.max(n, Number(p.id) || 0), 0) + 1;
    }
  } catch { /* none yet, or unreadable: start empty */ }

  function save() {
    timer = null;
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, items: list }));
      fs.renameSync(tmp, file);
    } catch { /* disk: the list stays in memory */ }
  }
  const later = () => {
    if (!timer) {
      timer = setTimeout(save, SAVE_DELAY_MS);
      timer.unref?.();
    }
    listeners.forEach((fn) => { try { fn(); } catch { /* a listener never breaks recording */ } });
  };

  /**
   * @param {{ kind: string, source?: string, title: string, detail?: string, ask?: string, where?: string }} input
   * @returns {object|null} the entry (new or counted again)
   */
  function record(input) {
    try {
      const kind = KINDS.includes(input?.kind) ? input.kind : null;
      let title = clean(input?.title, MAX_TITLE).split('\n')[0];
      if (!kind || !title || NOT_PROBLEMS.some((re) => re.test(title))) return null;
      let source = SOURCES.includes(input?.source) ? input.source : 'main';
      let echoWhere = '';
      const page = source === 'main' && RENDERER_LINE.exec(title);
      if (page) {
        source = 'page';
        echoWhere = page[1] || '';
        title = title.slice(page[0].length).trim() || title;
      }
      const detail = clean(input?.detail, MAX_DETAIL, { secrets: true });
      const ask = cleanAsk(input?.ask);
      const where = clean(input?.where, 120) || echoWhere || clean(whereFrom(input?.title, input?.detail), 120);
      const at = now();
      const key = keyOf(kind, source, title);
      const same = list.findLast?.((p) => p.key === key) ?? [...list].reverse().find((p) => p.key === key);
      if (same && at - same.lastAt < SAME_MS) {
        // A page problem the page reported and main logged too: one event, counted once.
        if (source === 'page' && at - same.lastAt < ECHO_MS && same.echo !== at) {
          same.echo = at;
          if (detail && !same.detail) same.detail = detail;
          later();
          return same;
        }
        same.count += 1;
        same.lastAt = at;
        if (detail) same.detail = detail;
        if (where && !same.where) same.where = where;
        if (ask && !same.asks.includes(ask)) same.asks = [...same.asks, ask].slice(-5);
        later();
        return same;
      }
      const entry = { id: nextId++, key, kind, source, title, detail, where, asks: ask ? [ask] : [], count: 1, firstAt: at, lastAt: at };
      list = [...list, entry].slice(-MAX);
      later();
      return entry;
    } catch {
      return null;
    }
  }

  function items({ since = 0 } = {}) {
    return list.filter((p) => p.lastAt >= since).map(({ key, echo, ...rest }) => ({ ...rest, ...explain(rest.kind, rest.title, rest.detail), asks: [...rest.asks] }));
  }

  function clear() {
    list = [];
    if (timer) clearTimeout(timer);
    save();
    listeners.forEach((fn) => { try { fn(); } catch { /* */ } });
  }

  /** "Mark as fixed": the one entry leaves the list (the rest stay). @returns {boolean} whether it was there */
  function resolve(id) {
    const n = Number(id);
    if (!Number.isInteger(n)) return false;
    const before = list.length;
    list = list.filter((p) => p.id !== n);
    if (list.length === before) return false;
    later();
    return true;
  }

  function summary({ since = 0 } = {}) {
    const counts = { error: 0, failed: 0, unmet: 0, warning: 0 };
    for (const p of list) if (p.lastAt >= since) counts[p.kind] += p.count;
    return counts;
  }

  /** Markdown for a coding agent (Copy / Download on Status → Problems). */
  function report({ since = 0, kinds = KINDS } = {}) {
    // One problem seen in several separate runs (more than SAME_MS apart) is one entry here, with all its times.
    const merged = new Map();
    for (const p of items({ since }).filter((q) => kinds.includes(q.kind))) {
      const k = `${p.kind}|${p.source}|${p.title}`;
      const had = merged.get(k);
      if (!had) { merged.set(k, { ...p, runs: 1 }); continue; }
      had.count += p.count;
      had.runs += 1;
      had.firstAt = Math.min(had.firstAt, p.firstAt);
      if (p.lastAt > had.lastAt) { had.lastAt = p.lastAt; if (p.detail) had.detail = p.detail; }
      if (!had.where && p.where) had.where = p.where;
      had.asks = [...new Set([...had.asks, ...p.asks])].slice(-5);
    }
    const chosen = [...merged.values()];
    const info = appInfo() || {};
    const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
    const counts = summary({ since });
    const head = [
      `# ${info.name || 'Jarvis'} problem report`,
      '',
      `- App: ${info.name || 'Jarvis'} ${info.version || ''}${info.packaged === false ? ' (development copy)' : ''}`.trimEnd(),
      `- System: ${system()}`,
      `- Made: ${iso(now())} UTC`,
      chosen.length
        ? `- Covers: ${iso(Math.min(...chosen.map((p) => p.firstAt)))} to ${iso(Math.max(...chosen.map((p) => p.lastAt)))} UTC`
        : '- Covers: nothing recorded',
      `- Counts: ${counts.error} errors, ${counts.failed} failures, ${counts.unmet} times Jarvis could not do what was asked, ${counts.warning} warnings`,
      '',
      'For the coding agent: each entry below is one problem the app recorded by itself, with how often and when it happened.',
      '"Where" is the place it happened, "Why" the likely cause read from the message, "Fix" a first step.',
      '"Asked" is what the user wanted when Jarvis could not do it. Find the root cause in the code, fix it, and add a test;',
      'where Jarvis could not do something reasonable, improve it. Keys, tokens and the user folder name are masked.',
    ];
    if (!chosen.length) return `${head.join('\n')}\n\nNo problems recorded. Everything ran as expected.\n`;
    const titles = { error: 'Errors', failed: 'Failures', unmet: 'Jarvis could not do what was asked', warning: 'Warnings' };
    const out = [...head];
    for (const kind of KINDS) {
      const group = chosen.filter((p) => p.kind === kind).sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
      if (!group.length) continue;
      out.push('', `## ${titles[kind]} (${group.length})`);
      group.forEach((p, i) => {
        out.push('', `### ${i + 1}. [${p.source}] ${p.title}`);
        out.push(`- Times: ${p.count}${p.runs > 1 ? ` (in ${p.runs} separate stretches)` : ''}; first ${iso(p.firstAt)}, last ${iso(p.lastAt)} UTC`);
        out.push(`- Where: ${p.where || `${p.source} (no place in the code was given)`}`);
        for (const ask of p.asks) out.push(`- Asked: "${ask.replace(/\n/g, ' ')}"`);
        out.push(`- Why: ${p.why}`);
        if (p.fix) out.push(`- Fix: ${p.fix}`);
        if (p.detail) out.push('', '```', p.detail.replace(/```/g, "'''"), '```');
      });
    }
    return `${out.join('\n')}\n`;
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return { record, items, clear, resolve, summary, report, onChange, flush: save, file };
}

/**
 * The engine's stderr, line by line: ERROR / CRITICAL lines and Python tracebacks become problems.
 * A traceback is gathered until its last line (the exception), which becomes the title.
 */
function createEngineLineReader(record) {
  let trace = null;
  const level = /\|\s*(ERROR|CRITICAL)\s*\|/;
  const finishTrace = () => {
    if (!trace) return;
    const lines = trace;
    trace = null;
    const last = [...lines].reverse().find((l) => l.trim() && !/^\s/.test(l)) || lines[lines.length - 1];
    record({ kind: 'error', source: 'engine', title: last.trim(), detail: lines.join('\n') });
  };
  return function read(line) {
    const text = String(line ?? '');
    if (trace) {
      // Indented lines and the exception line belong to the traceback; the exception line ends it.
      trace.push(text);
      if (!/^\s/.test(text) && !/^Traceback|^During handling|^The above exception/.test(text) && text.trim()) finishTrace();
      else if (trace.length > 120) finishTrace();
      return;
    }
    if (/^Traceback \(most recent call last\)/.test(text)) {
      trace = [text];
      return;
    }
    if (level.test(text)) {
      const parts = text.split('|');
      const message = parts.slice(3).join('|').replace(/^\s*cid=\S*\s*-\s*/, '').trim() || text.trim();
      record({ kind: 'error', source: 'engine', title: message, detail: text, where: (parts[2] || '').trim() });
    }
  };
}

// The app's one list, for parts that have no handle on main.js (the engine reader, the console).
let shared = null;
function setCurrent(problems) {
  shared = problems || null;
}
function current() {
  return shared;
}

module.exports = { createProblems, createEngineLineReader, setCurrent, current, KINDS, SOURCES, MAX, MAX_ASK, keyOf, explain, whereFrom };
