'use strict';
/**
 * "Hear from Jarvis": the PC sends a notification to the user's phone (Web Push), on the owner's
 * Supabase (supabase/push.sql).
 *
 *   keys           one VAPID pair per account in push_keys; made here on first use
 *   phones         push_subscriptions, written by the phone page when notifications are turned on
 *   send(text)     Jarvis's `message_phone` tool (engine event "phone") → every phone on the account
 *
 * A phone whose subscription is gone (404 / 410) is removed.
 */
const webpush = require('web-push');

const TIMEOUT_MS = 15000;
const MAX_TEXT = 300;
const SUBJECT = 'mailto:support@jarvis.local';

function createPhonePush({ account, log = console }) {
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
  };
}

module.exports = { createPhonePush };
