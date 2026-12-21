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
 * the user folder name is masked. The report (`report()`) is Markdown written for a coding agent:
 * what happened, where, how often, when, the details, and for "unmet" what the user asked.
 *
 * Nothing here ever writes to the console (the console feeds this): a failure to save is silent.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { redact } = require('./log-redact');

const KINDS = Object.freeze(['error', 'failed', 'unmet', 'warning']);
const SOURCES = Object.freeze(['main', 'engine', 'page', 'tool', 'conversation', 'work']);
const MAX = 1000;
const MAX_TITLE = 300;
const MAX_DETAIL = 4000;
const MAX_ASK = 400;
/** The same problem within this time is counted on the entry it already has. */
const SAME_MS = 30 * 60 * 1000;
const SAVE_DELAY_MS = 1500;
/** Lines that look like problems but are not: Chromium's harmless notes. */
const NOT_PROBLEMS = [
  /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i,
  /net::ERR_CACHE_MISS/,
];
/** The page's console lines that main also logs ("[Renderer] (file:line) …") are the page's. */
const RENDERER_LINE = /^\[Renderer\]\s*(?:\(([^)]*)\)\s*)?/;
/** The same page problem from the page and from main's copy of its console within this time is one. */
const ECHO_MS = 5000;

function clean(text, max) {
  let out = redact(String(text ?? ''));
  out = out
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"']+/gi, '$1<user>')
    .replace(/(\/(?:Users|home)\/)[^/\s"']+/g, '$1<user>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  out = out.replace(/\r\n?/g, '\n').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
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
      list = raw.items.filter((p) => p && KINDS.includes(p.kind) && typeof p.title === 'string').slice(-MAX);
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
      const detail = clean(input?.detail, MAX_DETAIL);
      const ask = clean(input?.ask, MAX_ASK);
      const where = clean(input?.where, 120) || echoWhere;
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
    return list.filter((p) => p.lastAt >= since).map(({ key, echo, ...rest }) => ({ ...rest, asks: [...rest.asks] }));
  }

  function clear() {
    list = [];
    if (timer) clearTimeout(timer);
    save();
    listeners.forEach((fn) => { try { fn(); } catch { /* */ } });
  }

  function summary({ since = 0 } = {}) {
    const counts = { error: 0, failed: 0, unmet: 0, warning: 0 };
    for (const p of list) if (p.lastAt >= since) counts[p.kind] += p.count;
    return counts;
  }

  /** Markdown for a coding agent (Copy / Download on Status → Problems). */
  function report({ since = 0, kinds = KINDS } = {}) {
    const chosen = items({ since }).filter((p) => kinds.includes(p.kind));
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
        out.push(`- Times: ${p.count}; first ${iso(p.firstAt)}, last ${iso(p.lastAt)} UTC${p.where ? `; where: ${p.where}` : ''}`);
        for (const ask of p.asks) out.push(`- Asked: "${ask.replace(/\n/g, ' ')}"`);
        if (p.detail) out.push('', '```', p.detail.replace(/```/g, "'''"), '```');
      });
    }
    return `${out.join('\n')}\n`;
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return { record, items, clear, summary, report, onChange, flush: save, file };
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

module.exports = { createProblems, createEngineLineReader, setCurrent, current, KINDS, SOURCES, MAX, keyOf };
