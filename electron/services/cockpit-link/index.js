'use strict';
/**
 * The cockpit link: lets the separate cockpit interface on this PC show Jarvis and talk to it.
 *
 * Off by default (Settings → Interface). While on, a WebSocket listens on 127.0.0.1 only and answers nothing
 * until the first message brings the link's code. What it can do is what the person at the page can do by
 * hand, through the same doors:
 *   - questions go through the ask relay, as typed messages in the main window's own conversation
 *   - windows are read through the page's own handlers (page-calls.js): the same lock, sign-in and People rules
 *   - Stop and "No" always work, also behind Face Lock
 * It can never say Yes to an approval. A Yes counts only after a real click in Jarvis's own window
 * (approval-gesture.js), because Jarvis's own screen hands could press a button in any other one. "Approve"
 * here brings that window to the front.
 *
 * Messages: { id, method, params } → { id, result } or { id, error }; events: { event, data }.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { createWindows } = require('./windows');
const { words } = require('./strings');
const { named } = require('../assistant-name');

const FILE_NAME = 'cockpit-link.json';
const PORTS = [47931, 47941, 47951];
const HELLO_MS = 5000;
const MAX_MESSAGE = 20 * 1024 * 1024;   // a picture in a chat message; before the code was right only MAX_HELLO
const MAX_HELLO = 4096;
const MAX_FILES = 5;                    // the chat box's own limit
const MAX_CLIENTS = 4;
const MAX_OPEN = 12;
const MAX_WRONG = 8;           // wrong codes in a row before the link rests
const REST_MS = 60 * 1000;
const TICK_MS = 1000;
const OLD_MS = 60 * 1000;        // a line said longer ago than this isn't news
const MAX_QUESTION = 2000;     // the ask relay's own limit

const LISTENING = new Set(['listening', 'transcribing']);
const THINKING = new Set(['starting', 'thinking', 'memory', 'vision', 'tool']);
const moodOf = (core) => (core === 'speaking' ? 'speaking' : LISTENING.has(core) ? 'listening' : THINKING.has(core) ? 'thinking' : 'idle');
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();
const sameCode = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

/**
 * The cockpit's own page (a file, or served on this PC while it is developed), or a program (no Origin at all). A web page's
 * address is refused even with the code.
 *
 * N1: 'null' is refused too. It is what a page without an address of its own sends: a data: page, or a sandboxed frame, and
 * any web page can make one and reach 127.0.0.1 from it. Nobody of ours sends it: Jarvis's own cockpit window and the
 * cockpit's own program are files loaded into a window (Chromium names those 'file://' on a socket), a cockpit under
 * development is served on localhost, and a program sends no Origin.
 */
function originAllowed(origin) {
  if (!origin || origin === 'file://') return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin);
}
/**
 * Who is at the other end, by what the browser says of it: a program (no Origin), a file, or a page served on this PC.
 * Wrong codes are counted for each kind by itself, so one kind cannot make the link rest for the others.
 */
const kindOf = (origin) => (!origin ? 'program' : origin === 'file://' ? 'file' : 'local');
/** A web page can point its own host name at 127.0.0.1; the Host header then still names it. */
const hostAllowed = (host) => /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(String(host || ''));

/**
 * @param {object} o
 *   userDataDir, calls (page-calls.js), relay() → AskRelay | null, presence() → DesktopPresence | null,
 *   mayAct() (not locked, signed in), decline(id), stopAll(), revealMain(), answered(), openLink(url), getLanguage(),
 *   record(kind, fields) (security log), log; keyStore (key-store.js), ports, now for tests
 */
/** The chat file as the cockpit shows it: newest first, words only. */
function pastChats(raw) {
  return (Array.isArray(raw) ? raw : []).map((c) => {
    const messages = (Array.isArray(c?.messages) ? c.messages : []).filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
      .map((m, i) => ({ id: `m${i}`, role: m.role === 'user' ? 'owner' : 'cockpit', text: m.text.replace(/\n*\[(?:Attached from the chat box|Camera button)[\s\S]*$/, '').trim().slice(0, 20000), at: Number(m.timestamp) || 0 }));
    const title = String(c?.title || messages.find((m) => m.role === 'owner')?.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return { id: typeof c?.id === 'string' ? c.id.slice(0, 80) : '', title, messages, at: Math.max(0, ...messages.map((m) => m.at)) };
  }).filter((c) => c.id && c.messages.length).sort((a, b) => b.at - a.at);
}

function createCockpitLink({ userDataDir, calls, relay = () => null, presence = () => null, mayAct = () => false, keyStore = require('../key-store'), decline = async () => {}, stopAll = async () => {}, revealMain = () => {}, answered = () => {}, leaveCockpit = () => {}, unavailable = () => new Set(), pages = null, toPage = () => {}, openLink = () => null, getLanguage = () => 'en', record = () => {}, log = console, ports = PORTS, now = () => Date.now() }) {
  const file = path.join(userDataDir, FILE_NAME);
  let settings = { on: false, code: '' };
  let server = null; let wss = null; let port = 0; let starting = null; let timer = null; let lastError = '';
  const tries = new Map();                   // kindOf(origin) -> { wrong, restUntil }
  let held = '';                             // the code of Jarvis's own cockpit window (services/cockpit-ui.js), made anew each time it opens
  const clients = new Set();                 // those that brought the code
  const asks = new Map();                    // open approval questions, id -> ask
  let snap = {}; let lastReply = ''; let lastHeard = ''; let allowed = false; let chat = null; let mood = '';

  const w = () => words(getLanguage());
  const say = (key) => named(w()[key]);
  const may = () => { try { return mayAct() === true; } catch { return false; } };
  const windows = createWindows({ call: (c, a) => calls.call(c, a), getWords: w, getLanguage, openLink, now, health: () => ({ voice: snap.voice === 'on', working: snap.working === true }),
    abilities: () => { let off; try { off = unavailable(); } catch { /* it can't say: nothing is marked */ } return { tools: homeNow?.tools ?? [], unavailable: off instanceof Set ? off : new Set() }; } });

  // N4: the code is kept encrypted by the app's key store (key-store.js), as face_lock.json is. Both forms are read; a
  // plain file from an older build is put away encrypted the first time it is read (readObject does that), and only the
  // encrypted form is written. Where this PC has no key store that protects it, the file stays as it was: plain, owner only.
  let plainSaid = false;
  function plainNote() {
    if (plainSaid) return;
    let kept = false;
    try { const st = typeof keyStore.status === 'function' ? keyStore.status() : null; kept = st ? st.available === true && st.protected !== false : keyStore.encryptionAvailable() === true; } catch { kept = false; }
    if (kept) return;
    plainSaid = true;
    log.warn('[Cockpit] this PC has no protected key store: the link code is kept in a plain file that only this account can read');
  }
  function read() {
    let s = null;
    try { s = keyStore.readObject(file); } catch { s = null; }
    settings = { on: s?.on === true, code: /^[0-9a-f]{64}$/.test(s?.code) ? s.code : '' };
    if (settings.code) plainNote();
  }
  function write(next) {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      keyStore.writeObject(file, next);
      settings = next;
      if (next.code) plainNote();
      return true;
    } catch (err) { log.warn('[Cockpit] the setting could not be saved:', err?.code || err?.message || err); return false; }
  }

  const send = (c, message) => { try { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(message)); } catch { /* closing */ } };
  const tell = (event, data) => { for (const c of clients) send(c, { event, data }); };

  // ---- what Jarvis is doing ----
  function tellMood(force = false) {
    const next = may() ? moodOf(snap.core) : 'idle';
    if (next === mood && !force) return;
    mood = next;
    tell('mood', { mood });
    tell('mic', { open: may() && snap.voice === 'on' && (snap.listenMode !== 'ptt' || snap.holding === true) });
  }
  /** How it listens: an open conversation, or only while Talk is held. For Jarvis's own cockpit. */
  let voiceTold = '';
  const voiceNow = () => ({ modes: [{ id: 'conversation', label: say('openTalk') }, { id: 'ptt', label: say('holdTalk') }], on: snap.listenMode === 'ptt' ? 'ptt' : 'conversation', hold: snap.voice === 'on' && snap.listenMode === 'ptt' });
  function tellVoice(only = null) {
    if (!may()) return;
    const data = voiceNow(); const text = JSON.stringify(data);
    if (only) { send(only, { event: 'voice', data }); return; }
    if (text === voiceTold) return;
    voiceTold = text;
    for (const c of clients) if (c.own) send(c, { event: 'voice', data });
  }
  const tap = {
    wanted: () => clients.size > 0,
    snapshot(s) {
      const talking = snap.voice === 'on';
      snap = s && typeof s === 'object' ? s : {};
      const reply = snap.reply;
      const fresh = reply && reply.id && reply.id !== lastReply;
      if (fresh) lastReply = reply.id;
      // What was said before a cockpit was there, or before voice began, is not news.
      // Voice that has only just come on still carries the last conversation's line, so its first look is only remembered.
      const heard = snap.voice === 'on' ? snap.heard : null;
      const said = Boolean(heard && heard.id && heard.id !== lastHeard);
      if (said) lastHeard = heard.id;
      const news = said && talking && !(heard.at && now() - heard.at > OLD_MS);
      if (!clients.size) return;
      tellVoice();
      tellMood();
      if (news && may()) tell('caption', { who: 'owner', text: String(heard.text || '').slice(0, 300) });
      // A spoken or typed answer that is not already on its way into a chat window.
      if (fresh && !chat && may()) tell('caption', { who: 'assistant', text: String(reply.text || '').slice(0, 1200) });
    },
    frame(levels) { if (clients.size && may()) tell('level', { v: mood === 'speaking' ? levels.ai : levels.mic }); },
  };

  // ---- the home screen of the main window, as it is: for Jarvis's own cockpit only ----
  let homeNow = null; let spoken = '';
  // The Self page is only for whom the main window shows it to. In another language the English name still finds a page.
  const offered = (id) => id !== 'self' || homeNow?.self === true;
  const pageNames = () => pages.list.map((p) => (typeof p === 'string' ? { id: p } : p)).filter((p) => offered(p.id)).map((p) => {
    const title = pageTitle(p.id); const en = named(words('en').pages[p.id]);
    return { id: p.id, title, ...(p.group ? { group: named(w().groups[p.group]), icon: p.icon } : {}), ...(en !== title ? { words: en } : {}) };
  });
  const pageTitle = (id) => named(w().pages[id]);
  const cut = (v, n) => String(v ?? '').slice(0, n);
  const owned = () => [...clients].some((c) => c.own);
  function home(raw) {
    if (raw) {
      const selfWas = homeNow?.self === true; const didBefore = JSON.stringify(homeNow?.actions ?? []);
      const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
      homeNow = {
        self: raw.self === true,
        tools: list(raw.tools, 200).filter((x) => typeof x === 'string' && /^[a-z][a-z0-9_]{1,48}$/.test(x)),
        actions: list(raw.actions, 60).filter((a) => typeof a?.id === 'string' && /^[\w-]{1,60}$/.test(a.id) && a.label).map((a) => ({ id: a.id, title: cut(a.label, 60), group: cut(a.group, 30) })),
        state: cut(raw.state, 60), eye: cut(raw.eye, 60), note: cut(raw.note, 240), you: cut(raw.you, 300), say: cut(raw.say, 600), working: list(raw.working, 6).map((x) => cut(x, 60)), lane: raw.lane === 'classic' ? 'classic' : 'new',
        colour: /^#[0-9a-f]{6}$/i.test(raw.colour) ? raw.colour : '',
        quality: ['cinematic', 'balanced', 'lightweight'].includes(raw.quality) ? raw.quality : '',
        gauges: list(raw.gauges, 10).map((g) => ({ label: cut(g?.label, 40), value: cut(g?.value, 40), none: g?.none === true, fill: Math.min(1, Math.max(0, Number(g?.fill) || 0)), left: g?.left === true })),
        flags: list(raw.flags, 12).map((f) => ({ label: cut(f?.label, 40), note: cut(f?.note, 200), on: f?.on === true, tone: cut(f?.tone, 10) })),
        todos: list(raw.todos, 100).filter((t) => typeof t?.id === 'string' && t.id).map((t) => ({ id: cut(t.id, 80), title: cut(t.title, 200), at: Number.isFinite(t.at) ? t.at : null, allDay: t.allDay === true, focus: t.focus === true })),
      };
      if (pages && selfWas !== homeNow.self) for (const c of clients) if (c.own) send(c, { event: 'pages', data: { items: pageNames() } });
      if (JSON.stringify(homeNow.actions) !== didBefore) tellActions();
      tellHome();
      // This interface changed its language: the cockpit follows, and so do the names of the pages and windows it was given.
      const lang = getLanguage() === 'bn' ? 'bn' : 'en';
      if (spoken && lang !== spoken) for (const c of clients) if (c.own) {
        send(c, { event: 'look', data: { lang } });
        if (pages) send(c, { event: 'pages', data: { items: pageNames() } });
        send(c, { event: 'windows', data: { items: windows.offers(true) } });
      }
      spoken = lang;
    }
    return { ok: true, watch: owned() };
  }
  /** What the main window's own command launcher offers: run there, as if picked there. */
  function tellActions() { if (homeNow && may()) for (const c of clients) if (c.own) send(c, { event: 'actions', data: { items: homeNow.actions } }); }
  function tellHome() { if (homeNow && may()) for (const c of clients) if (c.own) { const { tools, actions, self, ...shown } = homeNow; send(c, { event: 'home', data: shown }); } }
  const said = (text) => { for (const c of clients) if (c.own) send(c, { event: 'notice', data: { id: 'todo', title: say('failed'), text, tone: 'warn' } }); };

  // ---- approvals: shown here, "No" taken here, "Yes" only in Jarvis's own window ----
  const askPart = (a) => ({ scene: { mode: 'ask', parts: [{ type: 'ask', approvalId: a.id, text: a.summary, ...(a.detail ? { detail: a.detail } : {}), why: say('confirm'), seconds: Math.max(5, Math.round((a.until - now()) / 1000)) }] } });
  function approval(kind, ask) {
    if (kind === 'open' && ask?.id) {
      const a = { id: ask.id, summary: String(ask.summary || ''), detail: ask.detail || '', until: now() + (Number(ask.timeoutSecs) || 90) * 1000 };
      asks.set(a.id, a);
      if (may()) tell('scene', askPart(a));
    } else if (kind === 'close') {
      const gone = ask?.id ? [ask.id] : [...asks.keys()];
      for (const id of gone) { asks.delete(id); tell('approval.close', { id }); }
      if (!asks.size) answered();
    }
  }
  function openAsks(c) { for (const [id, a] of asks) { if (a.until <= now()) asks.delete(id); else send(c, { event: 'scene', data: askPart(a) }); } }

  function notice({ title, body, urgent } = {}) {
    if (!clients.size || !may()) return;
    tell('notice', { title: named(String(title || '')).slice(0, 120), text: named(String(body || '')).slice(0, 500), tone: urgent ? 'warn' : 'normal' });
  }

  // ---- questions ----
  const failure = (code) => say({ no_window: 'noWindow', no_answer: 'noAnswer', locked: 'locked', lane: 'lane', timeout: 'timeout', replaced: 'replaced' }[code] || 'wentWrong');
  /** One at a time, like the box beside the mouse: both use the one relay to the page. */
  function question(text, { delta = () => {}, done, files = [], fresh = false }) {
    const r = relay();
    if (!r) throw new Error(say('noWindow'));
    if (chat || r.pending) throw new Error(say('busy'));
    const q = { id: '', text: '', done };
    chat = q;
    const end = (error) => { if (chat !== q) return; chat = null; done(q.text, error); };
    q.end = end;
    try { q.id = r.submit({ kind: 'cockpit', text, files, fresh }, (u) => {
      if (chat !== q) return;
      const next = typeof u.text === 'string' ? u.text : '';
      if (next && next !== q.text) { if (next.startsWith(q.text)) delta(next.slice(q.text.length)); q.text = next; }
      if (u.done) end(u.error);
    }); } catch (err) { chat = null; throw err; }   // or every later question would be told that this one is still going
    return q;
  }
  function stopQuestion() {
    const q = chat;
    if (!q) return false;
    if (relay()?.pending?.id === q.id) relay().cancel();
    q.end('stopped');
    try { presence()?.command({ type: 'stop-work' }); } catch { /* the page is closing */ }
    return true;
  }

  // ---- windows ----
  async function show(c, id, first = false) {
    const mark = c.open.get(id);
    if (!mark || mark.busy) return;
    mark.busy = true;
    try {
      const look = may() ? await windows.look(id, c.own === true && Boolean(pages)) : windows.lockedLook();
      if (c.open.get(id) !== mark) return;
      mark.at = now();
      const { title } = windows.spec(id, look);
      const text = title + JSON.stringify(look);
      if (first) send(c, { event: 'window.open', data: { window: windows.spec(id, may() ? look : windows.lockedLook()) } });
      else if (text !== mark.last) send(c, { event: 'window.patch', data: { id, title, ...(may() ? look : windows.lockedLook()) } });
      mark.last = text;
    } finally { mark.busy = false; }
  }
  function tick() {
    const ok = may();
    if (ok !== allowed) {
      allowed = ok;
      tellMood(true);
      if (ok) for (const c of clients) openAsks(c);
      else { windows.forget(); for (const id of asks.keys()) tell('approval.close', { id }); }
      if (ok) { tellHome(); tellActions(); voiceTold = ''; tellVoice(); }
      for (const c of clients) for (const [id, m] of c.open) { m.at = 0; void show(c, id); }
    }
    // The relay's question was dropped for a newer one (the box beside the mouse): say so instead of waiting for ever.
    if (chat && chat.id && relay()?.pending?.id !== chat.id) chat.end('replaced');
    if (ok) for (const c of clients) for (const [id, m] of c.open) if (now() - m.at >= windows.every(id)) void show(c, id);
  }

  /** Files from Jarvis's own cockpit window: pictures by what is in them, others by where they are on this PC. Null: one of them can't be sent. */
  function filesOf(c, list) {
    if (!Array.isArray(list) || !list.length) return [];
    if (!c.own || list.length > MAX_FILES) return null;
    const out = [];
    for (const f of list) {
      const name = String(f?.name || 'file').replace(/[\r\n]/g, ' ').slice(0, 200); const type = String(f?.type || ''); const at = typeof f?.path === 'string' ? f.path : '';
      if (/^image\/(png|jpeg|webp|gif)$/.test(type) && typeof f.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(f.data)) { out.push({ name, mimeType: type, data: `data:${type};base64,${f.data}` }); continue; }
      // No network address: opening one could send the owner's sign-in away.
      if (!at || !path.isAbsolute(at) || /[\0\r\n]/.test(at) || /^[\\/]{2}/.test(at)) return null;
      try { if (!fs.statSync(at).isFile()) return null; } catch { return null; }
      out.push({ name, path: path.normalize(at) });
    }
    return out;
  }
  const locked = () => new Error(say('locked'));
  const idOf = (v) => (typeof v === 'string' ? v.slice(0, 80) : '');
  const methods = {
    async settings() { return may() ? { 'voice.wake': (await calls.call('get-wake-word-enabled')) === true } : {}; },
    /** One setting, and only from Jarvis's own cockpit window: whether it listens for its name. */
    async 'settings.set'(c, p) {
      if (!c.own || p.key !== 'voice.wake') throw new Error('not available');
      if (!may()) throw locked();
      const on = String(p.value) === 'true';
      await calls.call('set-wake-word-enabled', on);
      if (((await calls.call('get-wake-word-enabled')) === true) !== on) throw new Error(say('failed'));
      return {};
    },
    warm: () => ({}), panels: () => ({}), deepLook: () => ({}), guide: () => ({}),
    async status() {
      if (!may()) return { connectors: [] };
      const [v, m] = await Promise.all([calls.call('voice-beta:status'), calls.call('mail-calendar:status')]);
      return { connectors: [{ id: named('Jarvis'), state: v?.state === 'ready' ? 'connected' : v?.state === 'stopped' ? 'standby' : String(v?.state || 'unknown') }, ...(m?.ok === true ? m.providers || [] : []).map((p) => ({ id: String(p.name || p.id || ''), state: p.connected ? 'connected' : 'off' }))] };
    },
    ask(_c, p) {
      if (!may()) throw locked();
      const text = String(p.text || '').trim().slice(0, MAX_QUESTION);
      if (!text) throw new Error('empty');
      question(text, { done: (answer, error) => { if (error !== 'stopped') tell('caption', { who: 'assistant', text: !may() ? say('locked') : answer ? answer.slice(0, 1200) : failure(error) }); } });
      return {};
    },
    'chat.send'(c, p) {
      if (!may()) throw locked();
      const id = idOf(p.id); const text = String(p.text || '').trim().slice(0, MAX_QUESTION);
      const finish = (data) => send(c, { event: 'chat.done', data: { id, ...data } });
      const files = filesOf(c, p.files);
      if (!files) { finish({ error: say('files') }); return {}; }
      if (!id || (!text && !files.length)) throw new Error('empty');
      const which = idOf(p.chat);
      if (c.past?.has(which)) { finish({ error: say('pastChat') }); return {}; }
      // A new chat here is a new chat in Jarvis too; one that goes on after a restart is not.
      const fresh = Boolean(c.own && which && which !== c.chat && !(Array.isArray(p.history) && p.history.length));
      c.chat = which;
      const q = question(text, {
        files, fresh,
        delta: (more) => send(c, { event: 'chat.delta', data: { id, text: more } }),
        done: (answer, error) => finish(!may() ? { error: say('locked') } : error === 'stopped' ? { stopped: true } : error ? { text: answer || undefined, error: failure(error) } : { text: answer }),
      });
      q.client = c; q.chat = id;
      return {};
    },
    /** Jarvis's own past chats, to read. The same People rule as its chat list. */
    async 'chat.list'(c) {
      if (!c.own) throw new Error('not available');
      if (!may()) throw locked();
      const l = pastChats(await calls.call('load-chats'));
      c.past = new Set(l.map((x) => x.id));
      return { items: l.slice(0, 500).map(({ id, title, at }) => ({ id, title, at })) };
    },
    async 'chat.open'(c, p) {
      if (!c.own) throw new Error('not available');
      if (!may()) throw locked();
      const one = pastChats(await calls.call('load-chats')).find((x) => x.id === idOf(p.chat));
      if (!one) throw new Error(say('gone'));
      return { messages: one.messages.slice(-400) };
    },
    /** Jarvis's own to-dos and its lane, done by the main window as if pressed there. */
    todo(c, p) {
      if (!c.own) throw new Error('not available');
      if (!may()) throw locked();
      const what = ['add', 'done', 'drop', 'lane', 'refresh'].includes(p.what) ? p.what : '';
      const title = cut(p.title, 200).trim(); const id = idOf(p.id);
      if (!what || (what === 'add' && !title) || ((what === 'done' || what === 'drop') && !id)) throw new Error('empty');
      toPage('cockpit:todo', what === 'add' ? { what, title, at: Number.isFinite(p.at) ? p.at : null, allDay: p.allDay === true } : id ? { what, id } : { what });
      return {};
    },
    'action.run'(c, p) {
      if (!c.own) throw new Error('not available');
      if (!may()) throw locked();
      const id = idOf(p.id);
      if (!homeNow?.actions.some((a) => a.id === id)) throw new Error('no such action');
      toPage('cockpit:action', { id });
      return {};
    },
    'chat.stop'(c, p) { if (chat && chat.client === c && chat.chat === idOf(p.id)) stopQuestion(); return {}; },
    listen() { if (!may()) throw locked(); presence()?.command({ type: 'toggle' }); return {}; },
    'voice.mode'(c, p) {
      if (!c.own || !['conversation', 'ptt'].includes(p.id)) throw new Error('not available');
      if (!may()) throw locked();
      // An open conversation keeps the way it listens (features/presence/usePresenceHost.ts).
      if (snap.voice === 'on') throw new Error(say('talkFirst'));
      presence()?.command({ type: 'listen', mode: p.id });
      return {};
    },
    /** Letting go always counts, also behind the lock. */
    ptt(c, p) {
      if (!c.own) throw new Error('not available');
      const down = p.down === true;
      if (down && !may()) throw locked();
      presence()?.command({ type: 'ptt', state: down ? 'down' : 'up' });
      return {};
    },
    /** A notice was pressed: what it is about opens. Most only tell something, and have nothing to open. */
    'notice.act'(c, p) {
      const id = idOf(p.id); const about = id.startsWith('window.') ? id.slice(7) : '';
      if (about && windows.has(about) && (c.own || !windows.ownOnly(about))) return methods['window.want'](c, { window: about });
      if (id === 'todo' && c.own && pages) send(c, { event: 'page.show', data: { id: 'todos', title: pageTitle('todos') } });
      return {};
    },
    async stop() { if (!stopQuestion()) { try { presence()?.command({ type: 'stop-work' }); } catch { /* closing */ } } await stopAll(); return {}; },
    /** Never a Yes from here (see the top of this file): Jarvis's own window comes forward with its question. */
    approve(_c, p) {
      if (!asks.has(idOf(p.id))) return { gone: true };
      if (!may()) throw locked();
      revealMain();
      return { confirm: true, title: say('confirmTitle'), text: say('confirmText') };
    },
    async decline(_c, p) {
      // Out of time, or too many in the cockpit's own line: Jarvis keeps its own clock and its own banner.
      if (p.by !== 'screen') return {};
      const id = idOf(p.id);
      if (asks.has(id)) { await decline(id); record('approval', { what: 'declined_from_cockpit' }); }
      return {};
    },
    /** Only Jarvis's own cockpit window stands in place of the present interface, so only it can hand back to it. */
    'ui.classic'(c) { if (!c.own) throw new Error('not available'); leaveCockpit(); return {}; },
    // Jarvis's own pages and settings, in its own window (services/cockpit-pages.js): a key or a PIN is only ever typed there.
    'page.open'(c, p) {
      if (!c.own || !pages) throw new Error('not available');
      if (!may()) throw locked();
      const id = idOf(p.id);
      if (!offered(id)) throw new Error(w().refused);
      pages.open(id, id === 'settings' ? /^n:([a-z]{2,20})$/.exec(idOf(p.section))?.[1] ?? 'interface' : '', String(p.look?.colour ?? ''));
      return { title: pageTitle(id) };
    },
    /** Its look is its own; only a page of ours that stands in it follows the colour. */
    'look.changed'(c, p) { return c.own && pages && p.colour ? methods['page.look'](c, p) : {}; },
    /** The cockpit's colour changed while a page of ours stands in it. */
    'page.look'(c, p) {
      if (!c.own || !pages) throw new Error('not available');
      const colour = String(p.colour ?? '');
      if (may() && /^#[0-9a-f]{6}$/i.test(colour)) toPage('cockpit:tint', { colour });
      return {};
    },
    'page.place'(c, p) {
      if (!c.own || !pages) throw new Error('not available');
      const r = p.rect; const ok = r && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(r[k])) && r.width >= 200 && r.height >= 150 && r.width <= 8000 && r.height <= 8000;
      pages.place(idOf(p.id), ok && may() ? r : null);
      return {};
    },
    'page.close'(c, p) { if (!c.own || !pages) throw new Error('not available'); pages.close(idOf(p.id)); return {}; },
    'window.want'(c, p) {
      const id = idOf(p.window);
      if (!windows.has(id) || (windows.ownOnly(id) && !c.own)) throw new Error('no such window');
      if (!c.open.has(id) && c.open.size >= MAX_OPEN) throw new Error('too many windows');
      c.open.set(id, { at: 0, last: '', busy: false });
      void show(c, id, true);
      return {};
    },
    'window.shut'(c, p) { c.open.delete(idOf(p.window)); return {}; },
    async 'window.act'(c, p) {
      const id = idOf(p.window);
      if (!windows.has(id) || !c.open.has(id)) throw new Error('no such window');
      if (!may()) throw locked();
      const r = await windows.press(id, idOf(p.block), idOf(p.item));
      const m = c.open.get(id); if (m) m.at = 0;
      void show(c, id);
      if (r.page && c.own && pages) send(c, { event: 'page.show', data: { id: r.page, title: pageTitle(r.page) } });
      if (!r.ok) tell('notice', { id: `window.${id}`, title: windows.offers(true).find((x) => x.id === id).title, text: r.message, tone: 'warn' });
      return {};
    },
  };

  function welcome(c) {
    clients.add(c);
    if (!timer) { allowed = may(); timer = setInterval(tick, TICK_MS); timer.unref?.(); }
    try { presence()?.linkChanged(); } catch { /* not started yet */ }
    send(c, { event: 'windows', data: { items: windows.offers(c.own === true) } });
    send(c, { event: 'mood', data: { mood: may() ? moodOf(snap.core) : 'idle' } });
    if (may()) openAsks(c);
    if (c.own) { toPage('cockpit:watch', { on: true }); tellHome(); tellActions(); tellVoice(c); }
  }
  /** A caller whose code was right may send a picture. The limit is the receiver's own; were it ever named otherwise, the small one stays. */
  function roomFor(ws) { const r = ws._receiver; if (r && typeof r._maxPayload === 'number') r._maxPayload = MAX_MESSAGE; }
  function connection(ws, req) {
    const c = { ws, open: new Map(), ok: false };
    const kind = kindOf(req?.headers?.origin);
    if (!tries.has(kind)) tries.set(kind, { wrong: 0, restUntil: 0 });
    const t = tries.get(kind);
    const late = setTimeout(() => { if (!c.ok) ws.terminate(); }, HELLO_MS);
    late.unref?.();
    ws.on('error', () => { /* close follows */ });
    ws.on('close', () => {
      clearTimeout(late);
      if (!clients.delete(c)) return;
      if (c.own && !owned()) { homeNow = null; toPage('cockpit:watch', { on: false }); }
      if (chat?.client === c) chat.client = null;   // the answer still lands in Jarvis's own conversation
      if (!clients.size) { clearInterval(timer); timer = null; mood = ''; windows.forget(); try { presence()?.linkChanged(); } catch { /* closing */ } }
    });
    ws.on('message', (data, binary) => {
      if (!c.ok && data.length > MAX_HELLO) return ws.terminate();
      let m = null;
      try { m = binary ? null : JSON.parse(data.toString()); } catch { /* refused below */ }
      if (!m || typeof m !== 'object' || typeof m.method !== 'string') return ws.terminate();
      const params = m.params && typeof m.params === 'object' ? m.params : {};
      const reply = (body) => send(c, { id: m.id, ...body });
      if (!c.ok) {
        const own = Boolean(held) && sameCode(params.token ?? '', held);
        if (m.method !== 'hello' || now() < t.restUntil || !(own || (settings.on && settings.code && sameCode(params.token ?? '', settings.code)))) {
          if (now() >= t.restUntil && ++t.wrong >= MAX_WRONG) { t.wrong = 0; t.restUntil = now() + REST_MS; record('risky_action', { what: 'cockpit_wrong_code', times: MAX_WRONG, from: kind }); }
          reply({ error: 'wrong token' });
          return ws.close(4001, 'wrong token');
        }
        if (clients.size >= MAX_CLIENTS) { reply({ error: 'too many' }); return ws.close(4002, 'too many'); }
        c.ok = true; c.own = own; t.wrong = 0; clearTimeout(late); roomFor(ws);
        reply({ result: { name: named('Jarvis'), ...(own ? { classic: true, look: { lang: getLanguage() === 'bn' ? 'bn' : 'en' } } : {}), ...(own ? { chats: true } : {}), ...(own && pages ? { pages: pageNames() } : {}) } });
        return welcome(c);
      }
      const run = Object.prototype.hasOwnProperty.call(methods, m.method) ? methods[m.method] : null;
      if (!run) return reply({ error: 'not available' });
      return Promise.resolve().then(() => run(c, params)).then((r) => reply({ result: r ?? {} }), (err) => reply({ error: String(err?.message || err).slice(0, 300) }));
    });
  }

  // ---- the server ----
  function start() {
    if (server) return Promise.resolve(true);
    if (starting) return starting;
    starting = new Promise((resolve) => {
      const { WebSocketServer } = require('ws');
      const web = http.createServer((_req, res) => { res.writeHead(426); res.end(); });
      // Until the code was right a caller's frame is refused at MAX_HELLO as it arrives, before any of it is kept (see roomFor).
      const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_HELLO, perMessageDeflate: false });
      web.on('upgrade', (req, socket, head) => {
        if (!hostAllowed(req.headers.host) || !originAllowed(req.headers.origin)) {
          record('risky_action', { what: 'cockpit_refused_origin', from: String(req.headers.origin || '').slice(0, 120) });
          return socket.destroy();
        }
        return sockets.handleUpgrade(req, socket, head, connection);
      });
      const left = [...ports];
      web.on('error', (err) => {
        if (!server && left.length && ['EADDRINUSE', 'EACCES'].includes(err?.code)) return web.listen(left.shift(), '127.0.0.1');
        lastError = String(err?.code || err?.message || err);
        log.warn('[Cockpit] the link could not start:', lastError);
        return resolve(false);
      });
      web.on('listening', () => {
        if (!settings.on && !held) { web.close(); return resolve(false); }
        server = web; wss = sockets; port = web.address().port; lastError = '';
        log.log(`[Cockpit] link on 127.0.0.1:${port}`);
        return resolve(true);
      });
      web.listen(left.shift(), '127.0.0.1');
    }).finally(() => { starting = null; });
    return starting;
  }
  function drop() { for (const s of wss?.clients || []) { try { s.terminate(); } catch { /* gone */ } } }
  function stop() {
    drop();
    try { server?.close(); } catch { /* closed */ }
    server = null; wss = null; port = 0;
  }

  const status = () => ({ ok: true, on: settings.on, running: Boolean(server), connected: clients.size, port, error: lastError });
  async function set(on) {
    if (typeof on !== 'boolean') return { ok: false, code: 'bad_request' };
    if (!may()) return { ok: false, code: 'locked' };
    if (!write({ on, code: settings.code || crypto.randomBytes(32).toString('hex') })) return { ok: false, code: 'save_failed' };
    record('risky_action', { what: on ? 'cockpit_link_on' : 'cockpit_link_off' });
    if (on) await start();
    else if (held) { for (const c of clients) if (!c.own) c.ws.terminate(); }   // Jarvis's own window goes on
    else stop();
    return status();
  }
  /** The address with the code, for the clipboard only; the page never gets it. */
  const address = () => (server && settings.code ? `ws://127.0.0.1:${port}/#${settings.code}` : '');
  /** A new code: every connected cockpit is dropped and has to be linked again. */
  function renew() {
    if (!may()) return { ok: false, code: 'locked' };
    if (!write({ ...settings, code: crypto.randomBytes(32).toString('hex') })) return { ok: false, code: 'save_failed' };
    drop();
    record('risky_action', { what: 'cockpit_link_new_code' });
    return status();
  }

  /** For Jarvis's own cockpit window: the link runs while it is open, also when the setting for others is off. */
  async function hold() {
    held = crypto.randomBytes(32).toString('hex');
    if (await start()) return { url: `ws://127.0.0.1:${port}`, token: held };
    held = '';
    return null;
  }
  function release() { held = ''; for (const c of clients) if (c.own) c.ws.terminate(); if (!settings.on) stop(); }

  read();
  /** The page was closed from inside, with its own button: its place in the cockpit goes too. */
  const pageClosed = (id) => { for (const c of clients) if (c.own) send(c, { event: 'page.hide', data: { id } }); };
  return { hold, release, pageClosed, home, said, begin: () => (settings.on ? start() : Promise.resolve(false)), stop, status, set, renew, address, tap, approval, notice, mayAct: may };
}

module.exports = { createCockpitLink, pastChats, originAllowed, hostAllowed, moodOf, PORTS, FILE_NAME };
