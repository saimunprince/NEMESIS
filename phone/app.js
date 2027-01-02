// Jarvis on the phone.
//
// The phone and the PC sign in to the same account and meet on one private realtime channel,
// "remote-<user id>". The PC announces itself there (presence key "desktop"); this page announces
// the phone (presence key "phone"), offers a WebRTC call, and the PC answers. Audio then flows
// directly between the two: the phone's microphone becomes Jarvis's ears on the PC and Jarvis's
// voice comes back. A data channel carries photos. The words in EVENT below are the PC's protocol.
// Since 19 Dec 2026 only a phone linked to the PC is listened to, and every message to the PC is
// signed (see "this phone's link to the PC" below, and docs/DEVICE_PROTOCOL.md).
//
// The account service's client is the pinned copy next to this page (vendor/, loaded by
// index.html), not a library fetched from another site (remediation D01).
const { createClient } = window.supabase || {};

const EVENT = { offer: 'earbud-offer', answer: 'earbud-answer', ice: 'earbud-ice', hangup: 'earbud-hangup', state: 'earbud-state', settings: 'settings-set', session: 'session-set', jobs: 'agent-tasks' };
const PHOTO_CHANNEL = 'jarvis-photo';
const PHOTO_MAX_BYTES = 3 * 1024 * 1024;
const PHOTO_CHUNK = 16 * 1024;
const PHASES = { connecting: 'Connecting…', ringing: 'Connecting…', listening: 'Listening', thinking: 'Thinking…', speaking: 'Speaking', working: 'Working on it…', idle: 'Connected' };
const ENDED = {
  locked: 'Your PC is locked with Face Lock.', network: 'The connection dropped.', timeout: 'Your PC did not answer in time.', replaced: 'The call moved to another phone.', ended: 'Call ended.', no_beta: 'Jarvis Voice could not start on your PC.', hangup: 'Call ended.',
  revoked: 'This phone was removed on your PC. Link it again to call.',
  not_linked: 'This phone is not linked to this PC. Tap "Link this phone".',
  not_enrolled: 'This phone must be linked to your PC again. Tap "Link this phone".',
  not_permitted: 'This phone may not call this PC. Turn on "Talk and call" for it on your PC: Settings, Jarvis Remote.',
  stale: "This phone's clock is more than a minute off from your PC's. Set both to automatic time and try again.",
  no_answer: 'Your PC did not answer. Is Jarvis open there and signed in?',
};
// Trusted devices (docs/DEVICE_PROTOCOL.md): the phone's side of linking and signed requests.
const DEVICE = { enrol: 'device-enrol', request: 'device-request', enrolReply: 'device-enrol-reply', enrolled: 'device-enrolled', enrolRefused: 'device-enrol-refused', session: 'device-session', refused: 'device-refused', revoked: 'device-revoked', permissions: 'device-permissions', dataResult: 'device-data-result' };
// The messages that are signed, and their kind.
const KIND_OF = { [EVENT.offer]: 'offer', [EVENT.ice]: 'ice', [EVENT.hangup]: 'hangup', [EVENT.settings]: 'character', [EVENT.session]: 'chat' };

const $ = (id) => document.getElementById(id);
const say = (el, text, good = false) => { el.textContent = named(text || ''); el.classList.toggle('good', Boolean(good)); };

let config = null;
let supabase = null;
let channel = null;
let user = null;
let desktops = [];      // presence entries of the PCs on this account
let target = '';        // deviceId of the chosen PC
let call = null;        // { id, pc, stream, photo, outgoing: [] }
let dialing = null;     // { cancelled } while a call is being set up (microphone, relay list), before `call` exists
let leaving = false;    // the user tapped Sign out (not an expired / rejected sign-in)

// A sign-in on this phone lasts this long; after that the page signs out and says so.
const SESSION_MAX_DAYS = 30;
const SIGNED_IN_AT = 'jarvis-signed-in-at';
const REJECTED_CODES = new Set(['session_not_found', 'refresh_token_not_found', 'bad_jwt', 'user_not_found', 'session_expired', 'invalid_jwt']);
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
  drop(key) { try { localStorage.removeItem(key); } catch { /* private mode */ } },
};

// ── the assistant's name (plan R9) ───────────────────────────────────────────
// The PC sends the name chosen in its Settings (presence `app`); the page is written with
// "Jarvis" and shows that name instead. Remembered, so the next open starts with it.
const APP_NAME_KEY = 'jarvis-app-name';
const NAME_SHAPE = /^\p{L}[\p{L}\p{M}\p{N} '-]{1,23}$/u;
let appName = NAME_SHAPE.test(store.get(APP_NAME_KEY) || '') ? store.get(APP_NAME_KEY) : 'Jarvis';
function named(text) {
  return appName === 'Jarvis' || typeof text !== 'string' ? text : text.replace(/\bJarvis\b/g, appName);
}
// The page's own text as written, so a later name replaces the factory one, not the last name.
const ORIGINAL = [];
function collectOriginals() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/\bJarvis\b/.test(n.nodeValue)) ORIGINAL.push([n, 'text', n.nodeValue]);
  for (const el of document.querySelectorAll('[aria-label*="Jarvis"],[title*="Jarvis"]')) {
    for (const attr of ['aria-label', 'title']) if (/\bJarvis\b/.test(el.getAttribute(attr) || '')) ORIGINAL.push([el, attr, el.getAttribute(attr)]);
  }
  ORIGINAL.push([document, 'title', document.title]);
}
function applyName() {
  for (const [target, kind, text] of ORIGINAL) {
    if (target === document) document.title = named(text);
    else if (kind === 'text') target.nodeValue = named(text);
    else target.setAttribute(kind, named(text));
  }
}
function useAppName(raw) {
  const next = NAME_SHAPE.test(String(raw || '')) ? String(raw) : 'Jarvis';
  if (next === appName) return;
  appName = next;
  if (next === 'Jarvis') store.drop(APP_NAME_KEY); else store.set(APP_NAME_KEY, next);
  applyName();
}
collectOriginals();
applyName();

// ── start ──────────────────────────────────────────────────────────────────────────────────────
async function boot() {
  try {
    config = await (await fetch('./config.json', { cache: 'no-store' })).json();
  } catch { /* handled below */ }
  if (!config?.supabaseUrl || !config?.publishableKey) return say($('signin-note'), 'This page is not set up yet.');
  if (typeof createClient !== 'function') return say($('signin-note'), 'Part of this page did not load. Reload it.');
  supabase = createClient(config.supabaseUrl, config.publishableKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: 'pkce' } });
  await finishGoogle();
  supabase.auth.onAuthStateChange((event, session) => {
    supabase.realtime.setAuth(session?.access_token || null);
    // The server refused to refresh the sign-in (revoked, password changed, too old).
    if (event === 'SIGNED_OUT' && user && !leaving) setTimeout(() => expire('rejected'), 0);
  });
  const { data } = await supabase.auth.getSession();
  if (!data?.session) return show('signin');
  if (!store.get(SIGNED_IN_AT)) store.set(SIGNED_IN_AT, String(Date.now())); // signed in before this check existed
  if (tooOld()) return expire('expired');
  enter(data.session);
  checkSignIn();
}

/** True when this phone's sign-in is older than SESSION_MAX_DAYS. */
function tooOld() {
  const at = Number(store.get(SIGNED_IN_AT));
  return Number.isFinite(at) && at > 0 && Date.now() - at > SESSION_MAX_DAYS * 86400000;
}

/** Asks the server whether the saved sign-in still counts. No answer (offline) is not a "no". */
async function checkSignIn() {
  try {
    const { error } = await supabase.auth.getUser();
    if (error && (error.status === 401 || error.status === 403 || REJECTED_CODES.has(error.code))) expire('rejected');
  } catch { /* offline: try again next time */ }
}

/** Signed out without the user asking: leave the account and say so clearly on the sign-in screen. */
async function expire(reason) {
  if (!supabase || leaving) return;
  leaving = true;
  try {
    endCall('hangup', true);
    if (reason === 'expired') await pushOff().catch(() => {}); // the sign-in still works: stop notifications too
    if (channel) { try { await supabase.removeChannel(channel); } catch { /* gone */ } channel = null; }
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  } finally {
    store.drop(SIGNED_IN_AT);
    desktops = []; user = null; jobs = { list: [], at: 0 }; sessions.clear(); finishEnrolling('');
    leaving = false;
  }
  $('signed-out-why').textContent = reason === 'expired'
    ? `This phone was signed in more than ${SESSION_MAX_DAYS} days ago.`
    : 'Your account no longer accepts this phone\'s sign-in.';
  $('signed-out').hidden = false;
  show('signin');
}

// A phone page can stay open for days: check again whenever it comes back to the front.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !user) return;
  if (tooOld()) expire('expired'); else checkSignIn();
  // Back from the PC after confirming the code: a session answers whether the link went through.
  if (enrolling?.code) ensureSession(enrolling.pc).catch(() => {});
});

// ── Google sign-in ───────────────────────────────────────────────────────────────────────────
// The button sends the phone to Google and back to this same address with a one-time code
// (`?code=`), which is exchanged here for the sign-in. The code works only in the browser that
// asked for it. On the Wi-Fi link the way back is not this page (the account server only returns
// to its listed web addresses), so there the button points to the page's web address instead.

/** Back from Google: take the code (or the reason it failed) out of the address and use it. */
async function finishGoogle() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const failed = params.get('error_description') || params.get('error');
  if (!code && !failed) return;
  history.replaceState(null, '', location.pathname);
  if (failed) return say($('signin-note'), 'Google sign-in did not finish: ' + String(failed).slice(0, 160));
  if (!/^[\w.-]{8,300}$/.test(code)) return;
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data?.session) return say($('signin-note'), 'Google sign-in did not finish. Try again.');
  store.set(SIGNED_IN_AT, String(Date.now()));
}

$('google').addEventListener('click', async () => {
  const note = $('signin-note');
  if (!supabase) return;
  if (isLocalAddress(location.hostname)) {
    const hosted = /^https:\/\//i.test(config?.hostedUrl || '') ? config.hostedUrl : '';
    say(note, hosted ? 'Google sign-in works on the web address of this page.' : 'Google sign-in is not available on the Wi-Fi link. Use your email and password here.');
    if (hosted) note.append(' ', node('a', { href: hosted, textContent: 'Open it there', rel: 'noopener' }));
    return;
  }
  say(note, 'Opening Google…', true);
  const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
  if (error) say(note, error.message || 'Could not open Google.');
});

function show(name) {
  $('view-signin').hidden = name !== 'signin';
  $('view-home').hidden = name !== 'home';
}

$('signin-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const note = $('signin-note');
  say(note, 'Signing in…', true);
  const { data, error } = await supabase.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  if (error || !data?.session) {
    const code = error?.code || '';
    return say(note, code === 'email_not_confirmed' ? 'Open the confirmation link in your email first.' : code === 'invalid_credentials' ? 'Wrong email or password.' : (error?.message || 'Could not sign in.'));
  }
  $('password').value = '';
  say(note, '');
  store.set(SIGNED_IN_AT, String(Date.now()));
  $('signed-out').hidden = true;
  enter(data.session);
});

$('signout').addEventListener('click', async () => {
  leaving = true;
  try {
    endCall('hangup', true);
    await pushOff().catch(() => {});
    if (channel) { try { await supabase.removeChannel(channel); } catch { /* gone */ } channel = null; }
    await supabase.auth.signOut();
  } finally {
    store.drop(SIGNED_IN_AT);
    desktops = []; user = null; jobs = { list: [], at: 0 }; sessions.clear(); finishEnrolling('');
    leaving = false;
  }
  drawJobs();
  show('signin');
});

// ── the shared channel ─────────────────────────────────────────────────────────────────────────────
async function enter(session) {
  user = session.user;
  $('account-email').textContent = user.email || '';
  show('home');
  drawPush('Checking…', null);
  setupPush().catch(() => drawPush('Notifications could not start in this browser.', null));
  await supabase.realtime.setAuth(session.access_token);
  loadIdentity().catch(() => {}); // replies from the PC are matched to this phone's id
  channel = supabase.channel(`remote-${user.id}`, { config: { private: true, broadcast: { self: false }, presence: { key: 'phone' } } });
  channel
    .on('presence', { event: 'sync' }, readPresence)
    .on('presence', { event: 'join' }, readPresence)
    .on('presence', { event: 'leave' }, readPresence)
    .on('broadcast', { event: EVENT.jobs }, ({ payload }) => fromPc(EVENT.jobs, payload, onJobs, ''));
  // Everything a PC says is checked first (fromPc, below): the call's messages must be from the PC
  // the call is with, a device message from the PC it names.
  const inCall = () => call?.target || '';
  for (const [event, handler] of [[EVENT.answer, onAnswer], [EVENT.ice, onIce], [EVENT.state, onState], [EVENT.hangup, onHangup]]) {
    channel.on('broadcast', { event }, ({ payload }) => fromPc(event, payload, handler, inCall()));
  }
  const pcNamed = (p) => (p && typeof p.target === 'string' ? p.target : '');
  for (const [event, handler] of [[DEVICE.enrolReply, onEnrolReply], [DEVICE.enrolled, onEnrolled], [DEVICE.enrolRefused, onEnrolRefused], [DEVICE.session, onSession],
    [DEVICE.refused, onRefused], [DEVICE.revoked, onRevoked], [DEVICE.permissions, onPermissions], [DEVICE.dataResult, onDataResult]]) {
    channel.on('broadcast', { event }, ({ payload }) => fromPc(event, payload, handler, pcNamed(payload)));
  }
  channel
    .subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.track({ role: 'phone', online_at: new Date().toISOString(), label: navigator.userAgentData?.platform || 'Phone' });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        say($('home-note'), 'Could not reach the Jarvis server. Check your internet connection.');
      }
    });
}

// Call, candidates, hang-up, character and conversation go signed (see below); anything else as is.
const send = (event, payload) => (KIND_OF[event] ? sendSigned(KIND_OF[event], payload) : channel?.send({ type: 'broadcast', event, payload }));

function readPresence() {
  const state = channel.presenceState();
  desktops = (state.desktop || []).filter((entry) => entry && entry.deviceId);
  if (!desktops.some((d) => d.deviceId === target)) target = desktops[0]?.deviceId || '';
  if (!desktops.length) jobs = { list: [], at: 0 }; // no PC: nothing is working
  drawHome();
  drawJobs();
}

// ── background tasks on the PC ("Working on"): the PC broadcasts the running / waiting ones ────────
// Event "agent-tasks", payload { tasks: [{ id, status, agent, goal, detail, done, total }], at }.
// The PC repeats the list every 30 s while something runs, so an old list is hidden after 90 s.
const JOBS_FRESH_MS = 90000;
let jobs = { list: [], at: 0 };

function onJobs(payload) {
  const list = Array.isArray(payload?.tasks) ? payload.tasks : [];
  const clip = (v, n) => String(v ?? '').slice(0, n);
  jobs = {
    at: Date.now(),
    list: list.slice(0, 6).filter((t) => t && (t.status === 'running' || t.status === 'needs_input')).map((t) => ({
      status: t.status, goal: clip(t.goal, 160) || clip(t.agent, 40) || 'A task', detail: clip(t.detail, 200),
      done: Number(t.done) || 0, total: Number(t.total) || 0,
    })),
  };
  drawJobs();
}

function drawJobs() {
  const box = $('jobs');
  const fresh = user && Date.now() - jobs.at < JOBS_FRESH_MS;
  const list = fresh ? jobs.list : [];
  box.hidden = !list.length;
  if (!list.length) return $('jobs-list').replaceChildren();
  const asking = list.filter((t) => t.status === 'needs_input').length;
  $('jobs-count').textContent = asking ? `${asking} need${asking === 1 ? 's' : ''} your answer` : `${list.length} running`;
  $('jobs-list').replaceChildren(...list.map((t) => {
    const ask = t.status === 'needs_input';
    const steps = t.total ? `Step ${Math.min(t.done + 1, t.total)} of ${t.total}` : 'Working…';
    const line = ask ? (t.detail ? `Needs your answer: ${t.detail}` : 'Needs your answer') : (t.detail || steps);
    return node('div', { className: 'job' + (ask ? ' ask' : '') }, [
      node('i', { className: 'job-dot' }),
      node('span', { className: 'text' }, [node('b', { textContent: t.goal }), node('small', { textContent: line })]),
    ]);
  }));
  $('jobs-hint').hidden = !asking;
}
setInterval(drawJobs, 30000);

const currentPc = () => desktops.find((d) => d.deviceId === target) || null;

// ── this phone's link to the PC (trusted devices: docs/DEVICE_PROTOCOL.md) ─────────────────────────
// The phone makes a key pair once (WebCrypto, the private half cannot be read out) and keeps it in
// IndexedDB. It is linked to each PC once: the PC user compares a 6-digit code and confirms it on
// the PC. After that every message to the PC is signed, numbered and timed, inside a session the
// PC started for this phone. What the PC says back is signed with the PC's own key (see fromPc).
const COUNTER_KEY = 'jarvis-device-counter';
const LINKED_KEY = 'jarvis-device-linked';
const SESSION_WAIT_MS = 8000;      // first value: how long the PC has to answer a session request
const SESSION_EARLY_MS = 60000;    // a session is renewed this long before it ends
const ENROL_WAIT_MS = 15000;       // first value: how long the PC has to answer "link this phone"
const ENROL_CODE_MS = 5 * 60000;   // the PC forgets a waiting link after 5 minutes
let identity = null;               // { deviceId, privateKey, publicKey (SPKI, base64) }
let linked = readLinked();         // { [pcId]: { at, permissions } }
const sessions = new Map();        // pcId -> { id, expiresAt, permissions }
const waiters = new Map();         // pcId -> resolve({ ok, code })
const lastRefusal = new Map();     // pcId -> the PC's last refusal code
let enrolling = null;              // { pc, nonce, code, timer }
let outbox = Promise.resolve();    // signed messages go out one at a time, in counter order

function readLinked() {
  try { const v = JSON.parse(store.get(LINKED_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
function saveLinked() { store.set(LINKED_KEY, JSON.stringify(linked)); }
const isLinked = (pc) => Boolean(pc && linked[pc]);
const allowed = (pc, permission) => Boolean(pc && (sessions.get(pc)?.permissions || linked[pc]?.permissions || []).includes(permission));

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64std = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (text) => { const t = String(text).replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0)); };
const randomId = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

/** The exact text that is signed: keys sorted, no spaces, integers only (as the PC writes it). */
function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') { if (!Number.isSafeInteger(value)) throw new Error('not_integer'); return JSON.stringify(value); }
  if (Array.isArray(value)) return '[' + value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',') + ']';
  if (typeof value === 'object') return '{' + Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  throw new Error('not_json');
}

function keyStore(run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('jarvis-device', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('keys', 'readwrite');
      const req = run(tx.objectStore('keys'));
      tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

/** This phone's key: made once, the private half never leaves the browser. */
async function loadIdentity() {
  if (identity) return identity;
  let saved = null;
  try { saved = await keyStore((s) => s.get('self')); } catch { /* private mode: a key for this visit only */ }
  if (saved && saved.privateKey && saved.deviceId && saved.publicKey) return (identity = saved);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const made = { deviceId: randomId(), privateKey: pair.privateKey, publicKey: b64std(await crypto.subtle.exportKey('spki', pair.publicKey)) };
  try { await keyStore((s) => s.put(made, 'self')); } catch { /* kept for this visit only */ }
  // A new key: whatever this browser had linked belonged to the old one.
  linked = {};
  saveLinked();
  return (identity = made);
}

/** Always higher than the last one, even after this browser's storage was cleared. */
function nextCounter() {
  const next = Math.max((Number(store.get(COUNTER_KEY)) || 0) + 1, Date.now());
  store.set(COUNTER_KEY, String(next));
  return next;
}

async function signedRequest(kind, body, sessionId) {
  const me = await loadIdentity();
  const env = { v: 1, deviceId: me.deviceId, sessionId, counter: nextCounter(), ts: Date.now(), kind, body };
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, me.privateKey, new TextEncoder().encode(canonicalJson(env)));
  return { ...env, sig: b64url(sig) };
}

const rawSend = (event, payload) => channel?.send({ type: 'broadcast', event, payload });

/** A live session with this PC, asked for when there is none (or it ends within a minute). */
async function ensureSession(pc) {
  const live = sessions.get(pc);
  if (live && live.expiresAt - SESSION_EARLY_MS > Date.now()) return live;
  sessions.delete(pc);
  let timer = 0;
  const answer = new Promise((resolve) => {
    const done = (result) => { clearTimeout(timer); resolve(result); };
    waiters.set(pc, done);
    timer = setTimeout(() => { if (waiters.get(pc) === done) { waiters.delete(pc); resolve({ ok: false, code: 'no_answer' }); } }, SESSION_WAIT_MS);
  });
  await rawSend(DEVICE.request, await signedRequest('session', { target: pc }, randomId()));
  const got = await answer;
  if (!got.ok) lastRefusal.set(pc, got.code);
  return got.ok ? sessions.get(pc) || null : null;
}

const REFUSED_REASON = { unknown_device: 'not_linked', bad_signature: 'not_linked', revoked: 'revoked', not_permitted: 'not_permitted', stale: 'stale', no_answer: 'no_answer' };

/** A call, a candidate, a hang-up, a character or conversation change: signed, in order. */
function sendSigned(kind, payload) {
  const job = outbox.then(async () => {
    const pc = (payload && payload.target) || call?.target || target;
    if (!pc || !channel) return false;
    const session = await ensureSession(pc);
    if (!session) {
      if (kind === 'offer' && call && call.target === pc) endCall(REFUSED_REASON[lastRefusal.get(pc)] || 'no_answer', false);
      return false;
    }
    await rawSend(DEVICE.request, await signedRequest(kind, { ...payload, target: pc }, session.id));
    return true;
  }).catch(() => false);
  outbox = job.then(() => undefined);
  return job;
}

const mine = (p) => Boolean(identity && p && p.deviceId === identity.deviceId);

function onSession(p) {
  if (!mine(p) || typeof p.target !== 'string') return;
  const permissions = Array.isArray(p.permissions) ? p.permissions.filter((x) => typeof x === 'string') : [];
  sessions.set(p.target, { id: String(p.sessionId || ''), expiresAt: Number(p.expiresAt) || Date.now(), permissions });
  // A session means this PC knows the phone: linked, even if the "linked" message was missed.
  linked[p.target] = { at: linked[p.target]?.at || Date.now(), permissions, ...keptPcKey(p) };
  saveLinked();
  if (enrolling && enrolling.pc === p.target) finishEnrolling('This phone is linked. Tap to call.', true);
  const waiter = waiters.get(p.target);
  if (waiter) { waiters.delete(p.target); waiter({ ok: true }); }
  drawHome();
}

function onRefused(p) {
  if (!mine(p)) return;
  const pc = p.target;
  const waiter = waiters.get(pc);
  if (waiter && p.kind === 'session') { waiters.delete(pc); waiter({ ok: false, code: p.code }); }
  if (p.code === 'unknown_device' || p.code === 'bad_signature' || p.code === 'revoked') {
    forgetLink(pc, p.code === 'revoked' ? 'revoked' : 'not_linked');
    return;
  }
  if (p.code === 'no_session' || p.code === 'session_expired') sessions.delete(pc);
  if (p.code === 'rules_refused' && typeof p.kind === 'string' && p.kind) {
    if (!ruledOut.has(pc)) ruledOut.set(pc, new Set());
    ruledOut.get(pc).add(p.kind);
    if (p.kind !== 'todo' && p.kind !== 'note') say($('home-note'), RULED);   // a to-do or a note says it where it was asked
    drawHome();
  }
  if (p.kind === 'todo' || p.kind === 'note' || p.code === 'bad_request') endDataWaits(false);   // bad_request: a PC app from before these kinds
  if (p.kind === 'offer' && call && call.target === pc) return endCall(REFUSED_REASON[p.code] || 'network', false);
  if (p.code === 'not_permitted') say($('home-note'), 'This phone is not allowed to do that. Change it on your PC: Settings, Jarvis Remote.');
  else if (p.code === 'stale') say($('home-note'), ENDED.stale);
}

function forgetLink(pc, reason) {
  delete linked[pc];
  saveLinked();
  sessions.delete(pc);
  if (call && call.target === pc) endCall(reason, false);
  else if (pc === target) say($('home-note'), ENDED[reason] || ENDED.not_linked);
  drawHome();
}

function onRevoked(p) { if (mine(p)) forgetLink(p.target, 'revoked'); }

function onPermissions(p) {
  if (!mine(p) || !isLinked(p.target)) return;
  const permissions = Array.isArray(p.permissions) ? p.permissions.filter((x) => typeof x === 'string') : [];
  linked[p.target].permissions = permissions;
  saveLinked();
  const s = sessions.get(p.target);
  if (s) s.permissions = permissions;
  drawHome();
}

// ── what the PC says back: signed with the PC's own key ──────────────────────────────────────────
// A PC sends its public key with "linked" (device-enrolled) and with every session it starts. This
// phone keeps the key it got in answer to its own request (linked[pc].pcKey) and from then on acts
// only on messages from that PC that carry a good signature (`pcSig`), are less than a minute old
// and were not seen before. A new link replaces the key.
//
// A PC whose key this phone does not hold cannot be checked: a Jarvis app from before signing, and
// so every phone linked before it until its PC is updated. false: such a message is taken as
// before, with a warning in the console. true: it is dropped (only when every PC signs).
const REQUIRE_PC_SIGNATURE = false;
const PC_SIG_WINDOW_MS = 60000;    // as the PC's own window for this phone's requests
const PC_SEEN_MAX = 400;
const pcSeen = new Map();          // pcId -> the `n` of its messages taken in this visit
const pcKeys = new Map();          // public key (SPKI, base64) -> CryptoKey
const pcWarned = new Set();
const unverified = new Set();      // PCs whose messages failed the check: the link card comes back
let inbox = Promise.resolve();     // messages are checked and acted on one at a time, in order

async function pcKeyOf(spki) {
  if (!pcKeys.has(spki)) pcKeys.set(spki, await crypto.subtle.importKey('spki', fromB64(spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']));
  return pcKeys.get(spki);
}

/** The PC's key to keep with the link: the checked one in this message (a new link), else the one already held. */
function keptPcKey(p) {
  const key = (typeof p.pcKey === 'string' && p.pcKey) || linked[p.target]?.pcKey || '';
  return key ? { pcKey: key } : {};
}

/** Ignored. `relink`: the PC's key no longer fits the one kept here, so the link card comes back. */
function refusedFromPc(pc, why, relink = false) {
  console.warn('[Jarvis] a message from the PC was ignored: ' + why);
  if (relink && isLinked(pc) && !unverified.has(pc)) { unverified.add(pc); drawHome(); }
  return null;
}

/**
 * One message from a PC, checked: the payload to act on (without `pcSig`), or null to ignore it.
 * `pc`: the PC it must be from ('' = whoever signed it, else the chosen PC).
 */
async function checkedFromPc(event, payload, pc) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { pcSig: s, ...body } = payload;
  const signed = Boolean(s) && typeof s === 'object';
  const from = pc || (signed && typeof s.pc === 'string' ? s.pc : '') || target;
  if (signed && s.pc !== from) return null;   // another PC's message, not for this call or link
  const held = linked[from]?.pcKey || '';
  // A key is taken on first sight only in the answer to what this phone itself just asked.
  const linking = event === DEVICE.enrolled && Boolean(enrolling) && enrolling.pc === from;
  const asked = linking || (event === DEVICE.session && waiters.has(from));
  const offered = asked && typeof body.pcKey === 'string' && body.pcKey.length <= 400 ? body.pcKey : '';
  const key = linking ? offered || held : held || offered;
  if (!signed || !key) {
    if (held) return refusedFromPc(from, 'it is not signed');
    delete body.pcKey;   // a key that was not checked is never kept
    if (REQUIRE_PC_SIGNATURE) return null;
    if (!pcWarned.has(from)) { pcWarned.add(from); console.warn('[Jarvis] this PC does not sign its messages yet; they are taken as before'); }
    return body;
  }
  let good = false;
  if (s.v === 1 && Number.isSafeInteger(s.n) && Number.isSafeInteger(s.ts) && typeof s.sig === 'string' && s.sig.length <= 120) {
    try {
      const text = canonicalJson({ v: 1, event, pc: s.pc, n: s.n, ts: s.ts, payload: body });
      good = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await pcKeyOf(key), fromB64(s.sig), new TextEncoder().encode(text));
    } catch { good = false; }
  }
  if (!good) return refusedFromPc(from, 'its signature is wrong', true);
  const seen = pcSeen.get(from) || new Set();
  if (Math.abs(Date.now() - s.ts) > PC_SIG_WINDOW_MS || seen.has(s.n)) return refusedFromPc(from, 'it is old or was sent before');
  seen.add(s.n);
  if (seen.size > PC_SEEN_MAX) seen.delete(seen.values().next().value);
  pcSeen.set(from, seen);
  if (body.pcKey !== key) delete body.pcKey;
  return body;
}

/** Every message from a PC comes through here before its handler. */
function fromPc(event, payload, handler, pc) {
  inbox = inbox.then(async () => {
    const body = await checkedFromPc(event, payload, pc);
    if (body) await handler(body);
  }).catch(() => {});
  return inbox;
}

// ── to-dos and notes: read from the account, changed through the linked PC ───────────────────────
// A change goes to the PC as a signed request (kinds `todo` and `note`), like a call: the PC checks
// this phone's link, signature, session and permission, makes the change and says how it went.
const DATA_WAIT_MS = 12000;
const DATA_REFUSED = {
  no_pc: 'Your PC is not online. To-dos and notes can be changed from this phone while Jarvis is open on your PC.',
  not_linked: 'Link this phone to your PC first (Call tab), then try again.',
  no_answer: 'Your PC did not answer. Is Jarvis open there and signed in?',
};
const dataWaits = new Map();       // reqId -> resolve(ok)
// What a PC's safety rules refuse from a phone (code rules_refused: saving or deleting a note, changing the
// character), by PC, for this visit: the control is closed and the reason is said, instead of a try that fails.
const ruledOut = new Map();        // PC -> Set of request kinds
const RULED = "Your PC's safety rules do not allow this from a phone. Do it on the PC.";
const ruled = (pc, kind) => ruledOut.get(pc)?.has(kind) === true;

function endDataWaits(ok) {
  for (const done of [...dataWaits.values()]) done(ok);
}

/** One change, asked of the PC. → { ok } or { ok: false, why } with words for the user. */
async function askPc(kind, change) {
  const pc = target;
  if (!pc) return { ok: false, why: DATA_REFUSED.no_pc };
  if (!isLinked(pc)) return { ok: false, why: DATA_REFUSED.not_linked };
  if (ruled(pc, kind)) return { ok: false, why: RULED };
  const reqId = randomId();
  let timer = 0;
  const answer = new Promise((resolve) => {
    const done = (ok) => { clearTimeout(timer); dataWaits.delete(reqId); resolve(ok === true); };
    dataWaits.set(reqId, done);
    timer = setTimeout(() => done(false), DATA_WAIT_MS);
  });
  const sent = await sendSigned(kind, { ...change, reqId, target: pc });
  if (!sent) {
    dataWaits.get(reqId)?.(false);
    return { ok: false, why: isLinked(pc) ? DATA_REFUSED.no_answer : DATA_REFUSED.not_linked };
  }
  return (await answer) ? { ok: true } : { ok: false, why: ruled(pc, kind) ? RULED : '' };
}

function onDataResult(p) {
  if (!mine(p) || typeof p.reqId !== 'string') return;
  dataWaits.get(p.reqId)?.(p.ok === true);
}

// ── linking: the phone asks, the PC user compares the code and confirms on the PC ────────────────
function phoneName() {
  const ua = navigator.userAgent || '';
  const kind = /iPad/.test(ua) ? 'iPad' : /iPhone|iPod/.test(ua) ? 'iPhone' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet') : (navigator.userAgentData?.platform || 'Phone');
  const browser = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /EdgA?\//.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return (browser ? kind + ' · ' + browser : kind).slice(0, 60);
}

async function startLink() {
  const pc = target;
  if (!pc || !channel || enrolling) return;
  say($('home-note'), '');
  let me;
  try { me = await loadIdentity(); } catch { return say($('home-note'), 'This browser cannot keep a key for this phone. Try another browser.'); }
  const nonce = randomId();
  enrolling = { pc, nonce, code: '', timer: setTimeout(() => finishEnrolling('Your PC did not answer. Is Jarvis open there, signed in and unlocked?'), ENROL_WAIT_MS) };
  drawLink();
  await rawSend(DEVICE.enrol, { type: 'enrol', v: 1, deviceId: me.deviceId, name: phoneName(), platform: 'web', publicKey: me.publicKey, nonce, target: pc });
}

async function onEnrolReply(p) {
  if (!mine(p) || !enrolling || p.target !== enrolling.pc || typeof p.nonce !== 'string') return;
  const parts = [fromB64(identity.publicKey), fromB64(enrolling.nonce), fromB64(p.nonce)];
  const joined = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const part of parts) { joined.set(part, at); at += part.length; }
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', joined));
  if (!enrolling) return;
  enrolling.code = String((d[0] * 16777216 + d[1] * 65536 + d[2] * 256 + d[3]) % 1000000).padStart(6, '0');
  clearTimeout(enrolling.timer);
  enrolling.timer = setTimeout(() => finishEnrolling('The code was not confirmed in time. Try again.'), ENROL_CODE_MS);
  drawLink();
}

function onEnrolled(p) {
  if (!mine(p) || typeof p.target !== 'string') return;
  const permissions = Array.isArray(p.permissions) ? p.permissions.filter((x) => typeof x === 'string') : [];
  linked[p.target] = { at: Date.now(), permissions, ...keptPcKey(p) };
  unverified.delete(p.target);
  saveLinked();
  finishEnrolling('This phone is linked. Tap to call.', true);
  drawHome();
}

const ENROL_REFUSED = {
  rejected: 'Your PC refused to link this phone.',
  locked: 'Unlock Jarvis on your PC, then try again.',
  signed_out: 'Sign in to Jarvis on your PC with this account, then try again.',
  secure_storage_unprotected: 'Your PC has no protected place for secrets (on Linux: set up a keyring), so it cannot link phones.',
  expired: 'The code was not confirmed in time. Try again.',
};

function onEnrolRefused(p) {
  if (!mine(p) || !enrolling || p.target !== enrolling.pc) return;
  finishEnrolling(ENROL_REFUSED[p.code] || 'Linking did not work. Try again.');
}

function finishEnrolling(note, good = false) {
  if (enrolling) clearTimeout(enrolling.timer);
  enrolling = null;
  drawLink();
  if (note) say($('home-note'), note, good);
}

function drawLink() {
  const card = $('link-card');
  const pc = currentPc();
  const waiting = Boolean(enrolling && pc && enrolling.pc === pc.deviceId);
  const again = Boolean(pc && isLinked(pc.deviceId) && unverified.has(pc.deviceId));
  card.hidden = !(user && pc && (waiting || again || !isLinked(pc.deviceId)));
  if (card.hidden) return;
  $('link-title').textContent = named(waiting ? 'Confirm the code on your PC' : again ? 'Link this phone to your PC again' : 'Link this phone to your PC');
  $('link-text').textContent = named(waiting
    ? (enrolling.code ? 'Your PC shows a code under Settings, Jarvis Remote. Press "Codes match" there only if it is this one.' : 'Asking your PC…')
    : again ? 'This phone could not check that the last messages came from your PC, so it ignored them. Link it again; your PC must be unlocked and signed in.'
    : 'Only a linked phone can call Jarvis. A phone linked before 19 Dec 2026 must be linked again. Your PC must be unlocked and signed in.');
  $('link-code').hidden = !(waiting && enrolling.code);
  $('link-code').textContent = waiting && enrolling.code ? enrolling.code.slice(0, 3) + ' ' + enrolling.code.slice(3) : '';
  $('link-start').hidden = waiting;
  $('link-cancel').hidden = !waiting;
}

$('link-start').addEventListener('click', () => { startLink().catch(() => finishEnrolling('Linking did not work. Try again.')); });
$('link-cancel').addEventListener('click', () => finishEnrolling(''));

function drawHome() {
  const pc = currentPc();
  $('pc-dot').classList.toggle('on', Boolean(pc));
  $('pc-label').textContent = pc ? (pc.label || 'Your PC') : 'Looking for your PC…';
  $('pc-hint').hidden = Boolean(pc);
  const pick = $('pc-pick');
  pick.hidden = desktops.length < 2;
  pick.replaceChildren(...desktops.map((d) => new Option(d.label || d.deviceId, d.deviceId, false, d.deviceId === target)));
  // Only a phone linked to this PC can call it.
  $('orb').disabled = (!pc || !isLinked(target)) && !call;
  $('photo').hidden = !allowed(call?.target || target, 'send_photo');
  drawLink();

  if (pc) useAppName(pc.app);
  const soul = pc?.soul;
  $('call-name').textContent = soul?.active?.name || appName;
  const character = $('character');
  const list = soul?.characters || [];
  character.disabled = !list.length || Boolean(call) || !allowed(target, 'settings') || ruled(target, 'character');
  character.replaceChildren(...list.map((c) => new Option(c.name, c.id, false, c.id === soul?.active?.id)));

  const sessions = pc?.sessions;
  const session = $('session');
  session.disabled = !pc || Boolean(call) || !allowed(target, 'talk');
  session.replaceChildren(new Option('New conversation', '__new'), ...(sessions?.list || []).map((s) => new Option(s.title || 'Conversation', s.id, false, s.id === sessions.activeId)));
}

$('pc-pick').addEventListener('change', (event) => { target = event.target.value; drawHome(); });
$('character').addEventListener('change', (event) => { if (target) send(EVENT.settings, { target, characterId: event.target.value }); });
$('session').addEventListener('change', (event) => {
  if (!target) return;
  const value = event.target.value;
  send(EVENT.session, value === '__new' ? { target, action: 'new' } : { target, action: 'open', sessionId: value });
});

// ── the orb: a sphere of points that turns, and moves with the call ───────────────────────────────
// Drawn here on a canvas (no library, no picture). What it shows is real: `orb.phase` is what the
// PC says Jarvis is doing, `orb.level` is how loud the call is right now (startMeter).
//   off        waiting for a tap: dim, turning slowly
//   connecting the points gather from far out
//   listening  calm; swells with your voice
//   thinking   turns faster, a wave runs over the surface
//   speaking   the surface ripples with Jarvis's voice
//   working    as thinking, in amber
const orb = { phase: 'off', level: 0 };
(function runOrb() {
  const canvas = $('orb-canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const SHELL = 900, CORE = 170;
  const points = [];
  // Even points on a sphere (a spiral from pole to pole), then a dense small heart.
  for (let i = 0; i < SHELL; i++) {
    const y = 1 - (2 * (i + 0.5)) / SHELL;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.399963229728653;
    points.push({ x: Math.cos(a) * r, y, z: Math.sin(a) * r, k: 1, seed: (i * 0.618034) % 1 });
  }
  for (let i = 0; i < CORE; i++) {
    const u = ((i * 0.754877) % 1) * 2 - 1, a = i * 2.399963229728653, r = Math.sqrt(1 - u * u);
    const k = 0.05 + 0.2 * (((i * 0.5698403) % 1) ** 1.6);
    points.push({ x: Math.cos(a) * r, y: u, z: Math.sin(a) * r, k, seed: (i * 0.381966) % 1 });
  }
  const TINT = { working: [255, 196, 120], speaking: [224, 247, 255], thinking: [150, 205, 255] };
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let size = 0, dpr = 1, turn = 0, last = 0, gather = 1, energy = 0, speed = 0.12, tint = [170, 228, 255];
  const fit = () => {
    const box = canvas.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    size = Math.max(1, Math.round(box.width * dpr));
    if (canvas.width !== size) canvas.width = canvas.height = size;
  };
  new ResizeObserver(fit).observe(canvas);
  fit();
  const frame = (now) => {
    requestAnimationFrame(frame);
    if (document.hidden || !size) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    const phase = orb.phase;
    const busy = phase === 'thinking' || phase === 'working';
    const wantSpeed = (phase === 'off' ? 0.1 : busy ? 0.95 : phase === 'speaking' ? 0.42 : phase === 'connecting' ? 0.7 : 0.24) * (still ? 0.35 : 1);
    speed += (wantSpeed - speed) * Math.min(1, dt * 3);
    turn += speed * dt;
    // The points fly in when a call starts, and settle.
    gather += ((phase === 'connecting' ? 0.55 : 0) - gather) * Math.min(1, dt * (phase === 'connecting' ? 5 : 2.2));
    energy += ((phase === 'off' ? 0 : orb.level) - energy) * Math.min(1, dt * 14);
    const want = TINT[phase] || [170, 228, 255];
    for (let i = 0; i < 3; i++) tint[i] += (want[i] - tint[i]) * Math.min(1, dt * 4);
    const t = now / 1000;
    const R = size * 0.33 * (1 + energy * (phase === 'speaking' ? 0.1 : 0.16));
    const cy = Math.cos(turn), sy = Math.sin(turn), cx = Math.cos(0.38), sx = Math.sin(0.38);
    const dim = phase === 'off' ? 0.7 : 1;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = `rgb(${tint[0] | 0}, ${tint[1] | 0}, ${tint[2] | 0})`;
    for (const p of points) {
      // Each point rides its own small wave; a call's sound makes the waves taller.
      let wave = Math.sin(t * (1.1 + p.seed * 1.7) + p.seed * 40) * (0.012 + energy * (phase === 'speaking' ? 0.2 : 0.07));
      if (busy) wave += Math.sin(p.y * 7 - t * 3.2) * 0.045;
      const k = p.k * (1 + wave) + gather * (0.4 + p.seed * 1.5);
      let x = p.x * k, y = p.y * k, z = p.z * k;
      const x1 = x * cy + z * sy, z1 = z * cy - x * sy;
      const y2 = y * cx - z1 * sx, z2 = z1 * cx + y * sx;
      const depth = (z2 + 1.3) / 2.3;               // 0 far … 1 near
      const s = (p.k < 1 ? 2.1 : 1.7) * dpr * (0.5 + depth * 0.95);
      ctx.globalAlpha = Math.max(0, Math.min(1, (p.k < 1 ? 0.95 : 0.22 + depth * 0.78) * dim * (1 - gather * 0.5)));
      ctx.fillRect(size / 2 + x1 * R - s / 2, size / 2 + y2 * R - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
  };
  requestAnimationFrame(frame);
})();

// ── the call ─────────────────────────────────────────────────────────────────────────────────────
$('orb').addEventListener('click', () => { if (!call && !dialing) startCall(); });
$('hangup').addEventListener('click', () => endCall('hangup', true));
$('mute').addEventListener('click', () => {
  if (!call) return;
  const track = call.stream.getAudioTracks()[0];
  track.enabled = !track.enabled;
  $('mute').setAttribute('aria-pressed', String(!track.enabled));
  $('mute').querySelector('em').textContent = track.enabled ? 'Mute' : 'Muted';
});

/** STUN, plus a TURN relay when config.json has "turnUrl" (a Metered credentials link), so calls work on mobile data. */
async function relayServers() {
  const stun = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (Array.isArray(config.iceServers) && config.iceServers.length) return config.iceServers;
  if (!config.turnUrl) return stun;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const list = await (await fetch(config.turnUrl, { cache: 'no-store', signal: controller.signal })).json();
    clearTimeout(timer);
    return Array.isArray(list) && list.length ? [...stun, ...list] : stun;
  } catch {
    return stun; // no relay: same-WiFi calls still work
  }
}

/**
 * The voice line's settings in the call description: 64 kbit/s, repair data for lost packets, and
 * no silence cut out (which clips the first sound of a word). What this side writes is what the PC
 * sends; the PC writes the same for what the phone sends (src/renderer/services/remote/remoteLink.ts).
 */
function tuneVoice(sdp) {
  const opus = /a=rtpmap:(\d+) opus\/48000[^\r\n]*/i.exec(sdp || '');
  if (!opus) return sdp;
  const pt = opus[1];
  const want = { maxaveragebitrate: '64000', useinbandfec: '1', usedtx: '0', stereo: '0' };
  const found = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`).exec(sdp);
  if (!found) return sdp.replace(opus[0], `${opus[0]}\r\na=fmtp:${pt} ${Object.entries(want).map(([k, v]) => `${k}=${v}`).join(';')}`);
  const have = new Map(found[1].split(';').map((p) => p.trim()).filter(Boolean).map((p) => p.split('=')));
  for (const [k, v] of Object.entries(want)) have.set(k, v);
  return sdp.replace(found[0], `a=fmtp:${pt} ${[...have].map(([k, v]) => (v === undefined ? k : `${k}=${v}`)).join(';')}`);
}

async function startCall() {
  const note = $('home-note');
  if (call || dialing || !currentPc()) return;
  // Asking for the microphone and the relay list takes a while (up to 5 s): a second tap in that
  // time must not start a second call, and a hang-up (or the page closing) must stop this one.
  const attempt = { cancelled: false };
  dialing = attempt;
  say(note, '');
  let stream;
  let iceServers;
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000 } });
    } catch {
      if (!attempt.cancelled) say(note, 'Allow the microphone for this page, then tap again.');
      return;
    }
    if (!attempt.cancelled) iceServers = await relayServers();
  } finally {
    if (dialing === attempt) dialing = null;
  }
  if (attempt.cancelled || call) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
  call = { id: crypto.randomUUID(), target, pc, stream, photo: null, outgoing: [], flush: 0 };
  stream.getTracks().forEach((track) => pc.addTrack(track, stream));
  call.photo = pc.createDataChannel(PHOTO_CHANNEL);
  call.photo.binaryType = 'arraybuffer';
  call.photo.onmessage = onPhotoReply;

  pc.ontrack = (event) => {
    const voice = event.streams[0] || new MediaStream([event.track]);
    $('voice').srcObject = voice;
    $('voice').play().catch(() => {});
    startMeter([voice, stream]);
  };
  pc.onicecandidate = (event) => {
    if (!event.candidate || !call) return;
    call.outgoing.push({ candidate: event.candidate.candidate, sdpMid: event.candidate.sdpMid, sdpMLineIndex: event.candidate.sdpMLineIndex });
    clearTimeout(call.flush);
    call.flush = setTimeout(() => { if (call?.outgoing.length) send(EVENT.ice, { callId: call.id, from: 'phone', candidates: call.outgoing.splice(0, 50) }); }, 150);
  };
  pc.onconnectionstatechange = () => { if (call && pc === call.pc && pc.connectionState === 'failed') endCall('network', true); };

  setPhase('connecting');
  document.body.classList.add('in-call');
  $('call-bar').hidden = false;
  $('orb').classList.add('live');
  drawHome();
  try {
    const offer = await pc.createOffer({ offerToReceiveAudio: true });
    // Jarvis's voice comes with a fuller sound and repair data for lost packets (see tuneVoice).
    const sdp = tuneVoice(offer.sdp);
    await pc.setLocalDescription({ type: 'offer', sdp });
    if (call?.pc !== pc) return; // hung up while the offer was being made
    await send(EVENT.offer, { callId: call.id, sdp, target, iceServers });
  } catch {
    if (call?.pc === pc) endCall('network', false);
  }
}

async function onAnswer(payload) {
  if (!call || payload?.callId !== call.id || call.pc.signalingState !== 'have-local-offer') return;
  try { await call.pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp }); } catch { endCall('network', true); }
}

async function onIce(payload) {
  if (!call || payload?.callId !== call.id || payload.from !== 'desktop') return;
  for (const candidate of payload.candidates || []) {
    try { await call.pc.addIceCandidate(candidate); } catch { /* a late or duplicate candidate */ }
  }
}

function onState(payload) {
  if (!call || payload?.callId !== call.id) return;
  if (payload.name) $('call-name').textContent = payload.name;
  setPhase(payload.phase, payload.activity || payload.notice);
  $('call-heard').textContent = payload.asking || payload.heard || '';
}

function onHangup(payload) {
  if (!call || payload?.callId !== call.id || payload.from !== 'desktop') return;
  endCall(payload.reason || 'ended', false, payload.message);
}

function setPhase(phase, detail) {
  orb.phase = PHASES[phase] ? phase : 'idle';
  $('call-phase').dataset.phase = orb.phase;
  $('call-phase').textContent = detail || PHASES[phase] || 'Connected';
  $('orb').classList.toggle('talking', phase === 'speaking');
}

function endCall(reason, tellPc, message) {
  if (dialing) { dialing.cancelled = true; dialing = null; }
  if (!call) return;
  const ended = call;
  call = null;
  clearTimeout(ended.flush);
  if (tellPc) send(EVENT.hangup, { callId: ended.id, from: 'phone', target: ended.target });
  try { ended.photo?.close(); } catch { /* closed */ }
  try { ended.pc.close(); } catch { /* closed */ }
  ended.stream.getTracks().forEach((track) => track.stop());
  $('voice').srcObject = null;
  $('call-bar').hidden = true;
  $('orb').classList.remove('live', 'talking');
  $('mute').setAttribute('aria-pressed', 'false');
  $('mute').querySelector('em').textContent = 'Mute';
  stopMeter();
  $('call-phase').textContent = 'Tap to call';
  delete $('call-phase').dataset.phase;
  orb.phase = 'off';
  document.body.classList.remove('in-call');
  $('call-heard').textContent = '';
  say($('home-note'), reason === 'hangup' ? '' : (message || ENDED[reason] || ENDED.ended), reason === 'ended' && !message);
  drawHome();
}

// ── the emblem breathes with the call's sound (Jarvis's voice and yours) ────────────────────────────
let meter = null;
function startMeter(streams) {
  stopMeter();
  try {
    const context = new (window.AudioContext || window.webkitAudioContext)();
    const analysers = streams.map((stream) => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      return analyser;
    });
    const data = new Uint8Array(128);
    let level = 0;
    const tick = () => {
      let peak = 0;
      for (const analyser of analysers) {
        analyser.getByteTimeDomainData(data);
        for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i] - 128));
      }
      level += (Math.min(1, peak / 60) - level) * 0.3;
      orb.level = level;
      document.documentElement.style.setProperty('--level', level.toFixed(3));
      meter.frame = requestAnimationFrame(tick);
    };
    meter = { context, frame: 0 };
    tick();
  } catch { /* no meter: the call itself is unaffected */ }
}
function stopMeter() {
  if (!meter) return;
  cancelAnimationFrame(meter.frame);
  try { meter.context.close(); } catch { /* closed */ }
  meter = null;
  document.documentElement.style.setProperty('--level', '0');
  orb.level = 0;
}

// ── photos: shown to Jarvis during a call ────────────────────────────────────────────────────────────
$('photo').addEventListener('click', () => $('photo-file').click());
$('photo-file').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file || !call) return;
  // The call this photo is for. Every await below can outlive it (hang-up, a new call), so it is
  // checked again after each one and the photo is dropped rather than sent into another call.
  const sending = call;
  const live = () => call === sending && sending.photo?.readyState === 'open';
  const note = $('home-note');
  const failed = () => { if (call === sending) say(note, 'The photo could not be sent.'); }; // a call that ended already said why
  if (sending.photo?.readyState !== 'open') return say(note, 'The call is still connecting. Try again in a moment.');
  say(note, 'Sending the photo…', true);
  const blob = await shrink(file);
  if (call !== sending) return;
  if (!blob || blob.size > PHOTO_MAX_BYTES) return say(note, 'That photo is too large.');
  const id = crypto.randomUUID();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!live()) return failed();
  try {
    sending.photo.send(JSON.stringify({ t: 'photo', id, size: bytes.length, caption: '' }));
    for (let at = 0; at < bytes.length; at += PHOTO_CHUNK) {
      while (live() && sending.photo.bufferedAmount > 512 * 1024) await new Promise((resolve) => setTimeout(resolve, 40));
      if (!live()) return failed();
      sending.photo.send(bytes.subarray(at, at + PHOTO_CHUNK));
    }
    sending.photo.send(JSON.stringify({ t: 'end', id }));
  } catch {
    failed();
  }
});

function onPhotoReply(event) {
  if (typeof event.data !== 'string') return;
  let reply;
  try { reply = JSON.parse(event.data); } catch { return; }
  if (reply.t !== 'ack') return;
  const why = { busy: 'Jarvis is still looking at the last photo.', bad_image: 'That file is not a photo Jarvis can open.', too_large: 'That photo is too large.', timeout: 'The photo took too long to arrive.', no_voice: 'Start talking first, then send the photo.' };
  say($('home-note'), reply.ok ? 'Jarvis has the photo.' : (why[reply.reason] || 'The photo could not be sent.'), reply.ok);
}

/** Phone cameras make very large files: scale to at most 1600 px and re-encode as JPEG. */
async function shrink(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  } catch {
    return null;
  }
}

// ── tabs ───────────────────────────────────────────────────────────────────────────────────────────
let tab = 'call';
for (const button of document.querySelectorAll('.tabs button')) {
  button.addEventListener('click', () => {
    tab = button.dataset.tab;
    for (const other of document.querySelectorAll('.tabs button')) other.classList.toggle('on', other === button);
    for (const name of ['call', 'tasks', 'notes']) $(`tab-${name}`).hidden = name !== tab;
    if (tab === 'tasks') loadTasks();
    if (tab === 'notes') loadNotes();
  });
}
const node = (tag, props = {}, kids = []) => { const el = document.createElement(tag); Object.assign(el, props); el.append(...kids); return el; };

// ── to-do: the same rows the PC shows (table "tasks"); read here, changed through the PC (askPc) ───
let tasks = [];
async function loadTasks() {
  const { data, error } = await supabase.from('tasks').select('id, title, status, due_at, all_day, recurrence').is('archived_at', null).order('status', { ascending: false }).order('due_at', { ascending: true, nullsFirst: false }).order('position', { ascending: true }).limit(200);
  if (error) return say($('task-note'), 'Could not load your to-dos.');
  say($('task-note'), '');
  tasks = data || [];
  drawTasks();
}
function when(task) {
  if (!task.due_at) return { text: task.recurrence ? 'Repeats' : '', late: false };
  const due = new Date(task.due_at), now = new Date();
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(due) - day(now)) / 86400000);
  const date = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : due.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const time = task.all_day ? '' : ' ' + due.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return { text: date + time + (task.recurrence ? ' · repeats' : ''), late: task.status !== 'done' && (days < 0 || (!task.all_day && due.getTime() < now.getTime())) };
}
function drawTasks() {
  const list = $('task-list');
  if (!tasks.length) return list.replaceChildren(node('p', { className: 'empty', textContent: named('Nothing to do. Add one above, or just tell Jarvis.') }));
  list.replaceChildren(...tasks.map((task) => {
    const due = when(task);
    const row = node('button', { className: 'row' + (task.status === 'done' ? ' done' : '') }, [
      node('span', { className: 'check' }),
      node('span', { className: 'text' }, [node('b', { textContent: task.title }), ...(due.text ? [node('small', { className: due.late ? 'late' : '', textContent: due.text })] : [])]),
    ]);
    row.addEventListener('click', () => toggleTask(task));
    return row;
  }));
}
async function toggleTask(task) {
  const done = task.status !== 'done';
  task.status = done ? 'done' : 'open';
  drawTasks();
  const asked = await askPc('todo', { op: 'done', id: String(task.id), done });
  if (!asked.ok) { say($('task-note'), asked.why || 'That change was not saved.'); loadTasks(); }
}
$('task-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = $('task-title').value.trim().slice(0, 500);
  if (!title) return;
  const asked = await askPc('todo', { op: 'add', title });
  if (!asked.ok) return say($('task-note'), asked.why || 'Could not add it.');
  $('task-title').value = '';
  loadTasks();
});

// ── notes: the same rows the PC shows (table "notes") ───────────────────────────────────────────────
let notes = [];
let editing = null;
async function loadNotes() {
  const { data, error } = await supabase.from('notes').select('id, title, body, pinned, updated_at').order('pinned', { ascending: false }).order('updated_at', { ascending: false }).limit(200);
  if (error) return say($('note-note'), 'Could not load your notes.');
  say($('note-note'), ruled(target, 'note') ? RULED : '');
  $('note-new').hidden = ruled(target, 'note');
  notes = data || [];
  const list = $('note-list');
  if (!notes.length) return list.replaceChildren(node('p', { className: 'empty', textContent: 'No notes yet.' }));
  list.replaceChildren(...notes.map((note) => {
    const row = node('button', { className: 'row' }, [node('span', { className: 'text' }, [node('b', { textContent: note.title || 'Untitled' }), node('small', { textContent: note.body || '' })])]);
    row.addEventListener('click', () => openNote(note));
    return row;
  }));
}
function openNote(note) {
  editing = note;
  $('note-title').value = note?.title || '';
  $('note-body').value = note?.body || '';
  $('note-delete').hidden = !note || ruled(target, 'note');
  $('note-save').hidden = ruled(target, 'note');
  $('note-editor').hidden = false;
}
const closeNote = () => { $('note-editor').hidden = true; editing = null; };
$('note-new').addEventListener('click', () => openNote(null));
$('note-cancel').addEventListener('click', closeNote);
$('note-save').addEventListener('click', async () => {
  const row = { title: $('note-title').value.trim().slice(0, 200), body: $('note-body').value.slice(0, 20000) };
  if (!row.title && !row.body.trim()) return closeNote();
  const asked = await askPc('note', { op: 'save', ...(editing ? { id: String(editing.id) } : {}), ...row });
  if (!asked.ok) return say($('note-note'), asked.why || 'The note was not saved.');   // the editor stays open: nothing typed is lost
  closeNote();
  loadNotes();
});
$('note-delete').addEventListener('click', async () => {
  if (!editing) return;
  const asked = await askPc('note', { op: 'delete', id: String(editing.id) });
  closeNote();
  if (!asked.ok) say($('note-note'), asked.why || 'The note was not deleted.');
  loadNotes();
});

window.addEventListener('pagehide', () => endCall('hangup', true));
boot();

// ── Hear from Jarvis (notifications from the PC) ─────────────────────────────────────────────────
// The PC keeps one push key per account (table push_keys); this phone subscribes with it and saves
// the subscription (push_subscriptions). The PC's `message_phone` then reaches this phone.
let pushReg = null;
let pushKey = '';

const b64ToBytes = (text) => {
  const pad = '='.repeat((4 - (text.length % 4)) % 4);
  const raw = atob((text + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const bytesToB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function drawPush(state, on, link) {
  $('push-row').hidden = false;
  $('push-state').textContent = named(state);
  // A way on: the same page on the web, where notifications are allowed.
  if (link) $('push-state').append(' ', node('a', { href: link, textContent: 'Open it there', rel: 'noopener' }));
  const button = $('push-toggle');
  button.hidden = on === null;
  button.setAttribute('aria-checked', String(Boolean(on)));
}

/** An address on a home or office network (or this device itself), not a site on the web. */
function isLocalAddress(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(String(host || ''));
  if (!m) return /^(localhost|\[?::1\]?)$/i.test(String(host || '')) || /\.local$/i.test(String(host || ''));
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

async function setupPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    const ios = /iPhone|iPad/.test(navigator.userAgent);
    return drawPush(ios ? 'On iPhone: Share → Add to Home Screen, then open Jarvis from there to turn this on.' : 'This browser cannot show notifications.', null);
  }
  // Opened from the PC over Wi-Fi, the page has a certificate the PC made for itself. Calls work
  // with it, but no browser lets such a page receive notifications; that needs the page on the web.
  const overWifi = isLocalAddress(location.hostname);
  try {
    pushReg = await navigator.serviceWorker.register('./sw.js');
  } catch (err) {
    if (overWifi || err?.name === 'SecurityError') {
      const hosted = /^https:\/\//i.test(config?.hostedUrl || '') ? config.hostedUrl : '';
      return drawPush(hosted ? 'Notifications work on the web address of this page, not on the Wi-Fi link.' : 'Notifications are not available on the Wi-Fi link to your PC. Calls, to-dos and notes work here.', null, hosted);
    }
    return drawPush('Notifications could not start in this browser.', null);
  }
  const { data, error } = await supabase.from('push_keys').select('public_key').maybeSingle();
  if (error) return drawPush('Could not reach the Jarvis server. Pull down to reload.', null);
  pushKey = data?.public_key || await makePushKey();
  if (!pushKey) return drawPush('Could not set up notifications. Pull down to reload.', null);
  const current = await pushReg.pushManager.getSubscription();
  const same = current && current.options?.applicationServerKey && bytesToB64(current.options.applicationServerKey) === pushKey;
  if (current && same && Notification.permission === 'granted') {
    await saveSubscription(current);
    return drawPush('On — Jarvis can message this phone.', true);
  }
  if (Notification.permission === 'denied') return drawPush('Notifications are blocked for this page in your browser settings.', null);
  drawPush("When you're away from your PC, Jarvis can message this phone.", false);
}

/** No key yet on this account: make the VAPID pair here (P-256, the format the PC's web-push reads). */
async function makePushKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = bytesToB64(await crypto.subtle.exportKey('raw', pair.publicKey));
  const privateKey = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;
  await supabase.from('push_keys').upsert({ public_key: publicKey, private_key: privateKey }, { onConflict: 'user_id', ignoreDuplicates: true });
  // Read back: another device may have made one first.
  const { data } = await supabase.from('push_keys').select('public_key').maybeSingle();
  return data?.public_key || '';
}

async function saveSubscription(sub) {
  const json = sub.toJSON();
  const row = {
    endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth,
    label: navigator.userAgentData?.platform || (/iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Phone'),
  };
  // user_agent + last_seen (supabase/push-devices.sql) let the PC list this phone by name.
  const { error } = await supabase.from('push_subscriptions').upsert({ ...row, user_agent: navigator.userAgent.slice(0, 400), last_seen: new Date().toISOString() }, { onConflict: 'user_id,endpoint' });
  if (error) await supabase.from('push_subscriptions').upsert(row, { onConflict: 'user_id,endpoint' }); // table without those columns yet
}

async function pushOn() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return drawPush('Allow notifications for this page to turn this on.', permission === 'denied' ? null : false);
  const old = await pushReg.pushManager.getSubscription();
  if (old) await old.unsubscribe().catch(() => {});
  const sub = await pushReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(pushKey) });
  await saveSubscription(sub);
  drawPush('On — Jarvis can message this phone.', true);
}

async function pushOff() {
  const sub = pushReg ? await pushReg.pushManager.getSubscription() : null;
  if (!sub) return;
  await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe().catch(() => {});
}

$('push-toggle').addEventListener('click', async () => {
  const button = $('push-toggle');
  button.disabled = true;
  try {
    if (button.getAttribute('aria-checked') === 'true') { await pushOff(); drawPush("Off. Jarvis won't message this phone.", false); } else { await pushOn(); }
  } catch (err) {
    drawPush('Could not turn it on: ' + (err?.message || err), false);
  } finally {
    button.disabled = false;
  }
});
