'use strict';
/**
 * Settings the owner changes without shipping a new build, kept in the project's Supabase table
 * `app_config` (key → JSON value; anyone can read, only the dashboard can write).
 *
 *   support      { email, whatsapp: { number, display } }   Settings → Support, "Help" mail
 *   channel_url  "https://…"                                  the community channel card
 *   feedback_voice  true                                      voice notes with feedback are kept
 *                   (set it only after running supabase/feedback-voice.sql)
 *
 * The last copy is kept in the profile folder, so the values are there from the first moment of
 * the next launch and when the PC is offline. A fresh copy is fetched in the background.
 */
const fs = require('fs');
const path = require('path');

const TIMEOUT_MS = 12000;
const KNOWN = new Set(['support', 'channel_url', 'payment', 'licence_required', 'plans', 'feedback_voice']);

function clean(key, value) {
  if (key === 'support') {
    const email = String(value?.email || '').trim();
    const number = String(value?.whatsapp?.number || '').replace(/\D/g, '');
    return {
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '',
      whatsapp: number.length >= 8 && number.length <= 15 ? { number, display: String(value?.whatsapp?.display || '').trim() || `+${number}` } : null,
    };
  }
  if (key === 'payment') return value && typeof value === 'object' ? value : null;
  if (key === 'licence_required') return value === true;
  if (key === 'feedback_voice') return value === true;
  if (key === 'plans') {
    // The original plans.json shape: { version, plans: [{ id, … }], voice?: { defaultLane } }.
    if (!value || typeof value !== 'object' || !Array.isArray(value.plans)) return null;
    const plans = value.plans.filter((plan) => plan && typeof plan === 'object' && /^[a-z0-9_-]{1,40}$/.test(String(plan.id || '')));
    return plans.length ? { ...value, plans } : null;
  }
  if (key === 'channel_url') {
    const url = String(value || '').trim();
    return /^https:\/\//i.test(url) ? url : '';
  }
  return null;
}

function createAppConfig({ cacheFile, getProject, log = console, isPackaged = true }) {
  let values = {};
  try { values = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) || {}; } catch { /* first launch */ }
  // Tests: AXE_SMOKE=1 with AXE_SMOKE_APP_CONFIG='{"payment":{...}}' uses these values instead of the server's.
  // Development builds only (like SMOKE in main.js): an environment variable must not change the
  // payment config of an installed copy. Callers that do not say are treated as installed.
  let fixed = false;
  if (isPackaged === false && process.env.AXE_SMOKE === '1' && process.env.AXE_SMOKE_APP_CONFIG) {
    try { const given = JSON.parse(process.env.AXE_SMOKE_APP_CONFIG); values = {}; for (const key of Object.keys(given)) if (KNOWN.has(key)) values[key] = clean(key, given[key]); fixed = true; } catch { /* ignore */ }
  }

  async function refresh() {
    if (fixed) return true;
    const project = getProject();
    if (!project) return false;
    // Local-only mode: the server is not contacted; the cached values stay.
    try { if (require('./local-only').refuses(project.url)) return false; } catch { /* no switch: go on */ }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${project.url}/rest/v1/app_config?select=key,value`, { headers: { apikey: project.key }, signal: controller.signal });
      if (!res.ok) { log.warn('[Config] app_config: HTTP', res.status); return false; }
      const fresh = {};
      for (const row of await res.json()) if (KNOWN.has(row?.key)) fresh[row.key] = clean(row.key, row.value);
      values = fresh;
      try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(values)); } catch { /* keep in memory */ }
      return true;
    } catch (err) {
      if (err?.name !== 'AbortError') log.warn('[Config] app_config:', err?.message || err);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  const support = () => values.support || { email: '', whatsapp: null };
  return {
    refresh,
    support,
    get: (key) => values[key],
    /** What the page may know, handed over before its code starts. */
    forPage: () => {
      const { pageConfig } = require('./billing');
      const payment = pageConfig(values.payment);
      return { supportEmail: support().email, hasSupport: Boolean(support().email || support().whatsapp), channelUrl: values.channel_url || '', payment, hasPayment: Boolean(payment), feedbackVoice: values.feedback_voice === true };
    },
  };
}

module.exports = { createAppConfig };
