'use strict';
/**
 * "Hear from Jarvis": the PC sends a notification to the user's phone (Web Push), on the owner's
 * Supabase (supabase/push.sql).
 *
 *   keys           one VAPID pair per account in push_keys; made here on first use
 *   phones         push_subscriptions, written by the phone page when notifications are turned on
 *   send(text)     Jarvis's `message_phone` tool (engine event "phone") → every phone on the account
 *   devices()      the phones that get notifications, with a friendly label (Settings list)
 *   revoke(id)     stop one phone getting notifications (deletes its row; RLS: own rows only)
 *   broadcastTasks the background tasks that are running / waiting for an answer, sent to the open
 *                  phone page on the account's private channel "remote-<user id>" (event "agent-tasks")
 *
 * A phone whose subscription is gone (404 / 410) is removed.
 */
const crypto = require('crypto');
// web-push loads on first use (about 130 ms): this file is required at start-up, a push is rare.
const webpush = {
  generateVAPIDKeys: () => require('web-push').generateVAPIDKeys(),
  sendNotification: (...args) => require('web-push').sendNotification(...args),
};

const TIMEOUT_MS = 15000;
const MAX_TEXT = 300;
const SUBJECT = 'mailto:support@jarvis.local';
const TASK_EVENT = 'agent-tasks';
const TASK_SHOWN = new Set(['running', 'needs_input']);
const MAX_TASKS = 6;
// Newest first: supabase/push-devices.sql adds user_agent + last_seen; older tables have fewer columns.
const DEVICE_SELECTS = ['endpoint,label,created_at,user_agent,last_seen', 'endpoint,label,created_at', 'endpoint'];

/** A stable, short id for one subscription (the endpoint itself never leaves this module). */
const deviceId = (endpoint) => crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 16);

/** "Android phone · Chrome", "iPhone · Safari", … from a browser's user agent (or the saved label). */
function friendlyName(userAgent, label) {
  const ua = String(userAgent || '');
  let kind = '';
  if (/iPad/i.test(ua)) kind = 'iPad';
  else if (/iPhone|iPod/i.test(ua)) kind = 'iPhone';
  else if (/Android/i.test(ua)) kind = /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
  else if (/Windows/i.test(ua)) kind = 'Windows PC';
  else if (/Macintosh|Mac OS X/i.test(ua)) kind = 'Mac';
  else if (/CrOS/i.test(ua)) kind = 'Chromebook';
  else if (/Linux/i.test(ua)) kind = 'Linux';
  let browser = '';
  if (/SamsungBrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/EdgA?\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox';
  else if (/Chrome|CriOS/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua)) browser = 'Safari';
  const saved = String(label || '').trim().slice(0, 40);
  const base = kind || saved || 'Phone';
  return browser ? `${base} · ${browser}` : base;
}

/** "2 Dec 2026" in English, whatever the PC's locale (the label is built here, not in the page). */
function shortDate(value) {
  const at = new Date(value);
  if (!value || Number.isNaN(at.getTime())) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${at.getDate()} ${months[at.getMonth()]} ${at.getFullYear()}`;
}

/** What the phone page shows for one task: small and text-only. Null for tasks it does not show. */
function phoneTask(task) {
  if (!task || typeof task !== 'object' || !TASK_SHOWN.has(task.status)) return null;
  const text = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const steps = Array.isArray(task.steps) ? task.steps : [];
  return {
    id: text(task.id, 64),
    status: task.status,
    agent: text(task.agent, 40),
    goal: text(task.goal, 160),
    detail: text(task.status === 'needs_input' ? task.question : task.progress, 200),
    done: steps.filter((st) => st && st.status === 'done').length,
    total: steps.length,
  };
}

// `sign(event, payload)`: this PC's signature for a message to the phone (services/devices); optional.
function createPhonePush({ account, log = console, sign = null }) {
  let keys = null;
  let keysFor = '';

  async function rest(pathname, { method = 'GET', body, headers = {}, token } = {}) {
    const project = account.publicConfig();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${project.url}${pathname}`, {
        method,
        headers: { apikey: project.key, Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
        // The account token never follows a redirect to another host.
        redirect: 'error',
        signal: controller.signal,
      });
      let data = null;
      try { data = await res.json(); } catch { /* empty */ }
      return { ok: res.ok, status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  /** The account's VAPID pair; made and stored the first time. */
  async function ensureKeys(token, userId) {
    if (keys && keysFor === userId) return keys;
    const found = await rest('/rest/v1/push_keys?select=public_key,private_key&limit=1', { token });
    if (!found.ok) throw new Error(`push_keys HTTP ${found.status}`);
    let row = found.data?.[0];
    if (!row) {
      const made = webpush.generateVAPIDKeys();
      const saved = await rest('/rest/v1/push_keys', {
        method: 'POST', token, headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
        body: { public_key: made.publicKey, private_key: made.privateKey },
      });
      row = saved.data?.[0];
      if (!row) {
        // Another PC made it at the same moment: read theirs.
        const again = await rest('/rest/v1/push_keys?select=public_key,private_key&limit=1', { token });
        row = again.data?.[0];
      }
      if (!row) throw new Error('could not store push keys');
    }
    keys = { publicKey: row.public_key, privateKey: row.private_key };
    keysFor = userId;
    return keys;
  }

  async function signedIn() {
    const token = await account.token();
    const state = account.status();
    return token && state.signedIn ? { token, userId: state.userId } : null;
  }

  /** The account's push_subscriptions rows, with as many columns as the table has. */
  async function listRows(token) {
    let last = null;
    for (const columns of DEVICE_SELECTS) {
      const order = columns.includes('created_at') ? '&order=created_at.desc' : '';
      last = await rest(`/rest/v1/push_subscriptions?select=${columns}${order}`, { token });
      if (last.ok) return { ok: true, rows: Array.isArray(last.data) ? last.data : [] };
      // 400 = a column this table does not have yet (push-devices.sql not run): try fewer.
      if (last.status !== 400) break;
    }
    return { ok: false, status: last?.status || 0 };
  }

  return {
    /** Make the keys early (after sign-in), so the phone page can turn notifications on. */
    async prepare() {
      const token = await account.token();
      const state = account.status();
      if (!token || !state.signedIn) return false;
      try { await ensureKeys(token, state.userId); return true; } catch (err) {
        log.warn('[PhonePush] keys:', err?.message || err);
        return false;
      }
    },

    /** Send one notification to every phone on the account. */
    async send(text, { title = 'Jarvis' } = {}) {
      // Plan R9: the assistant's chosen name in place of "Jarvis".
      title = require('./assistant-name').named(title);
      const body = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
      if (!body) return { ok: false, code: 'empty' };
      const token = await account.token();
      const state = account.status();
      if (!token || !state.signedIn) return { ok: false, code: 'signed_out' };
      try {
        const vapid = await ensureKeys(token, state.userId);
        const list = await rest('/rest/v1/push_subscriptions?select=endpoint,p256dh,auth', { token });
        const phones = list.ok && Array.isArray(list.data) ? list.data : [];
        if (!phones.length) return { ok: false, code: 'no_phone' };
        const payload = JSON.stringify({ title, body, at: Date.now() });
        let sent = 0;
        for (const phone of phones) {
          try {
            await webpush.sendNotification(
              { endpoint: phone.endpoint, keys: { p256dh: phone.p256dh, auth: phone.auth } },
              payload,
              { vapidDetails: { subject: SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 3600, urgency: 'high', timeout: TIMEOUT_MS },
            );
            sent += 1;
          } catch (err) {
            if (err?.statusCode === 404 || err?.statusCode === 410) {
              await rest(`/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(phone.endpoint)}`, { method: 'DELETE', token }).catch(() => {});
            } else {
              log.warn('[PhonePush] send:', err?.statusCode || '', err?.body || err?.message || err);
            }
          }
        }
        return sent ? { ok: true, sent } : { ok: false, code: 'not_delivered' };
      } catch (err) {
        log.warn('[PhonePush]', err?.message || err);
        return { ok: false, code: 'network' };
      }
    },

    /**
     * The phones (browsers) that get notifications on this account.
     * @returns {Promise<{ok: true, devices: Array<{id, name, label, addedAt, lastSeenAt}>} | {ok: false, code}>}
     */
    async devices() {
      const auth = await signedIn();
      if (!auth) return { ok: false, code: 'signed_out' };
      try {
        const list = await listRows(auth.token);
        if (!list.ok) return { ok: false, code: list.status === 401 || list.status === 403 ? 'signed_out' : 'network' };
        const devices = list.rows.filter((row) => row && row.endpoint).map((row) => {
          const name = friendlyName(row.user_agent, row.label);
          const added = shortDate(row.created_at);
          return {
            id: deviceId(row.endpoint),
            name,
            label: added ? `${name} · added ${added}` : name,
            addedAt: row.created_at || null,
            lastSeenAt: row.last_seen || null,
          };
        });
        return { ok: true, devices };
      } catch (err) {
        log.warn('[PhonePush] devices:', err?.message || err);
        return { ok: false, code: 'network' };
      }
    },

    /** Stop one phone getting notifications: its row is deleted (the account's own rows only, by RLS). */
    async revoke(id) {
      const wanted = String(id || '');
      if (!/^[0-9a-f]{16}$/.test(wanted)) return { ok: false, code: 'bad_request' };
      const auth = await signedIn();
      if (!auth) return { ok: false, code: 'signed_out' };
      try {
        const list = await listRows(auth.token);
        if (!list.ok) return { ok: false, code: 'network' };
        const row = list.rows.find((r) => r && r.endpoint && deviceId(r.endpoint) === wanted);
        if (!row) return { ok: false, code: 'not_found' };
        const gone = await rest(`/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(row.endpoint)}`, { method: 'DELETE', token: auth.token });
        return gone.ok ? { ok: true } : { ok: false, code: 'network' };
      } catch (err) {
        log.warn('[PhonePush] revoke:', err?.message || err);
        return { ok: false, code: 'network' };
      }
    },

    /**
     * Sends the running / waiting background tasks to the phone page (if one is open). Broadcast
     * over Supabase Realtime's REST endpoint on the account's own private channel; the page draws
     * the list. Nothing is stored.
     */
    async broadcastTasks(tasks) {
      const auth = await signedIn();
      if (!auth || !auth.userId) return { ok: false, code: 'signed_out' };
      const list = (Array.isArray(tasks) ? tasks : []).map(phoneTask).filter(Boolean).slice(0, MAX_TASKS);
      let payload = { tasks: list, at: Date.now() };
      // Signed with this PC's key when it has one: a phone that holds the key shows only a signed list.
      try {
        const signed = typeof sign === 'function' ? await sign(TASK_EVENT, payload) : null;
        if (signed && signed.ok === true && signed.payload) payload = signed.payload;
      } catch { /* sent unsigned */ }
      try {
        const res = await rest('/realtime/v1/api/broadcast', {
          method: 'POST', token: auth.token,
          body: { messages: [{ topic: `remote-${auth.userId}`, event: TASK_EVENT, payload, private: true }] },
        });
        return res.ok ? { ok: true, sent: list.length } : { ok: false, code: 'network' };
      } catch (err) {
        log.warn('[PhonePush] tasks:', err?.message || err);
        return { ok: false, code: 'network' };
      }
    },
  };
}

/**
 * Keeps the phone's task list up to date from 'voice-beta:task' updates: one broadcast shortly
 * after a change (bursts are merged), and a refresh every `heartbeatMs` while something is active,
 * so a phone page opened later still gets the list. When nothing is active, one empty list is sent.
 */
function createPhoneTaskFeed({ send, debounceMs = 1500, heartbeatMs = 30000, timers = { setTimeout, clearTimeout, setInterval, clearInterval } } = {}) {
  const tasks = new Map();
  let pending = null;
  let beat = null;
  let sentEmpty = true;

  const active = () => [...tasks.values()].filter((t) => TASK_SHOWN.has(t.status));

  function flush() {
    pending = null;
    const list = active();
    if (!list.length) {
      if (beat) { timers.clearInterval(beat); beat = null; }
      if (sentEmpty) return;
      sentEmpty = true;
    } else {
      sentEmpty = false;
      if (!beat) beat = timers.setInterval(() => { if (!pending) flush(); }, heartbeatMs);
    }
    Promise.resolve().then(() => send(list)).catch(() => {});
  }

  return {
    /** One task changed (a VoiceBetaManager task summary). */
    update(task) {
      if (!task || typeof task !== 'object' || !task.id) return;
      if (TASK_SHOWN.has(task.status)) tasks.set(task.id, task); else tasks.delete(task.id);
      if (tasks.size > 60) tasks.delete(tasks.keys().next().value);
      if (!pending) pending = timers.setTimeout(flush, debounceMs);
    },
    /** The engine stopped or the user signed out: the phone is told nothing is running. */
    clear() {
      tasks.clear();
      if (pending) { timers.clearTimeout(pending); pending = null; }
      sentEmpty = false; // always say so: a phone may still show a list from before
      flush();
    },
    stop() {
      if (pending) { timers.clearTimeout(pending); pending = null; }
      if (beat) { timers.clearInterval(beat); beat = null; }
    },
  };
}

module.exports = { createPhonePush, createPhoneTaskFeed, friendlyName, deviceId, phoneTask };
