'use strict';
/**
 * The lifetime licence, bought by manual payment (bKash / Nagad / Rocket / Upay), on the owner's
 * Supabase (supabase/billing.sql):
 *
 *   payment config   app_config "payment"  → the page's payment screen (price, numbers)
 *   claim            the user's screenshot → storage "payment-proofs" + row in payment_claims
 *   review           the owner sets the claim to approved / rejected in the dashboard
 *   licence          approving writes licences; the access check reads it
 *   licence_required app_config "licence_required" true → the app stays locked until bought
 *
 * Everything the page expects back (shapes) follows the original payment screen.
 */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20000;
const METHOD_LABELS = { bkash: 'bKash', nagad: 'Nagad', rocket: 'Rocket', upay: 'Upay', bank: 'Bank transfer' };

const text = (value, limit) => String(value ?? '').replace(/[\x00-\x1F\x7F]/g, ' ').trim().slice(0, limit);

/** The owner's "payment" setting → what the payment screen reads (get-payment-config). */
function pageConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const price = text(raw.price, 24);
  const methods = (Array.isArray(raw.methods) ? raw.methods : []).slice(0, 8).map((m) => {
    const id = text(m?.id, 32).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const label = text(m?.label, 40) || METHOD_LABELS[id] || id;
    const number = text(m?.number, 120);
    if (!id || !number || !price) return null;
    const fields = [{ label: `${label} number`, value: number, copyId: `${id}-number`, mono: true }];
    if (m.type) fields.push({ label: 'Payment type', value: text(m.type, 120) });
    if (m.name) fields.push({ label: 'Account name', value: text(m.name, 120) });
    if (m.reference) fields.push({ label: 'Reference', value: text(m.reference, 120), copyId: `${id}-ref`, wide: true });
    return { id, iconId: 'wallet', enabled: m.enabled !== false, total: text(m.total, 24) || price, tabLabel: label, fields };
  }).filter(Boolean);
  if (!methods.some((m) => m.enabled)) return null;
  const notice = text(raw.notice, 200);
  return {
    whatsappNumber: '',
    card: { enabled: false },
    notice: notice ? { text: notice, tone: 'info' } : null,
    methods,
  };
}

function createBilling({ account, appConfig, base, device = () => ({ id: '', name: '' }), log = console }) {
  async function rest(pathname, { method = 'GET', body, headers = {}, token } = {}) {
    const project = account.publicConfig();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${project.url}${pathname}`, {
        method,
        headers: { apikey: project.key, Authorization: `Bearer ${token}`, ...headers },
        body,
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

  const claimView = (row) => (row ? {
    ref: row.ref,
    status: ['pending', 'approved', 'rejected'].includes(row.status) ? row.status : 'pending',
    order: { kind: row.order_kind === 'plan' ? 'plan' : 'lifetime' },
    method: row.method,
    methodLabel: METHOD_LABELS[row.method] || row.method,
    submittedAt: row.submitted_at || undefined,
    reviewedAt: row.reviewed_at || undefined,
    message: row.message || undefined,
  } : null);

  async function latestClaim(token) {
    const res = await rest('/rest/v1/payment_claims?select=*&order=submitted_at.desc&limit=1', { token });
    if (!res.ok) throw new Error(`claims HTTP ${res.status}`);
    return res.data?.[0] || null;
  }

  /** This PC takes (or keeps) a slot; returns how many are in use and whether this PC is left out. */
  async function deviceSlots(max) {
    const token = await account.token();
    const me = device();
    if (!token || !me.id) return { used: 1, max, full: false };
    try {
      const list = await rest('/rest/v1/licence_devices?select=device_id,first_seen&order=first_seen.asc', { token });
      const rows = list.ok && Array.isArray(list.data) ? list.data : [];
      const known = rows.some((r) => r.device_id === me.id);
      if (!known && rows.length >= max) return { used: rows.length, max, full: true };
      await rest('/rest/v1/licence_devices?on_conflict=user_id,device_id', {
        method: 'POST', token,
        headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ device_id: me.id, name: me.name || null, last_seen: new Date().toISOString() }),
      });
      return { used: known ? rows.length : rows.length + 1, max, full: false };
    } catch {
      return { used: 1, max, full: false }; // offline: never lock a paying user out
    }
  }

  async function licence() {
    const token = await account.token();
    if (!token) return null;
    const res = await rest('/rest/v1/licences?select=kind,devices,granted_at&limit=1', { token }).catch(() => null);
    return res?.ok ? res.data?.[0] || null : undefined; // undefined = could not tell (offline)
  }

  return {
    pageConfig: () => pageConfig(appConfig.get('payment')),

    /** The access envelope: free for everyone unless the owner requires a licence. */
    async access() {
      const envelope = { ...base(), checkedAt: Date.now() };
      const required = appConfig.get('licence_required') === true;
      const state = account.status();
      const owned = state.signedIn ? await licence() : null;
      if (owned) {
        const slots = await deviceSlots(owned.devices || 3);
        const bought = { ...envelope, authoritative: true, source: 'server', email: state.email, license: { byok: true, lifetime: true, kind: owned.kind || 'lifetime' }, devices: { used: slots.used, max: slots.max } };
        // Over the limit only matters when the owner requires a licence; otherwise the app is free anyway.
        if (slots.full && required) return { ...bought, approved: false, reason: 'device_limit' };
        return bought;
      }
      if (!required) return envelope;
      // Offline with a signed-in account: let them in rather than lock a paying user out.
      if (owned === undefined) return envelope;
      return { ...envelope, approved: false, authoritative: true, source: 'server', reason: 'no_subscription', email: state.email || envelope.email };
    },

    /** Sign-out of this PC: its device slot is freed for another PC. */
    async releaseDevice() {
      const token = await account.token();
      const me = device();
      if (!token || !me.id) return { success: true };
      try { await rest(`/rest/v1/licence_devices?device_id=eq.${encodeURIComponent(me.id)}`, { method: 'DELETE', token }); } catch { /* offline */ }
      return { success: true };
    },

    async claimStatus() {
      const token = await account.token();
      if (!token) return { success: false, code: 'sign_in_required', error: 'Sign in first: profile menu (top right) → Jarvis account.' };
      try { return { success: true, claim: claimView(await latestClaim(token)) }; } catch (err) {
        log.warn('[Billing] status:', err?.message || err);
        return { success: false, code: 'network' };
      }
    },

    async submitClaim(arg = {}) {
      const token = await account.token();
      const state = account.status();
      if (!token) return { success: false, code: 'sign_in_required', error: 'Sign in first: profile menu (top right) → Jarvis account.' };
      const data = String(arg?.image?.data || '').replace(/^data:[^,]+,/, '');
      const type = /^image\/(png|webp|jpeg)$/.test(arg?.image?.mediaType) ? arg.image.mediaType : 'image/jpeg';
      if (!data) return { success: false, code: 'bad_image', error: 'Please attach your payment screenshot.' };
      const bytes = Buffer.from(data, 'base64');
      if (!bytes.length) return { success: false, code: 'bad_image', error: 'Please attach your payment screenshot.' };
      if (bytes.length > MAX_IMAGE_BYTES) return { success: false, code: 'too_large', error: 'That image is too large. Please send a screenshot under 4 MB.' };
      const method = text(arg?.method, 32).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'other';
      try {
        const existing = await latestClaim(token);
        if (existing && existing.status === 'pending' && !arg.replace) return { success: true, existing: true, claim: claimView(existing) };
        const file = `${state.userId}/${Date.now()}.${type.split('/')[1].replace('jpeg', 'jpg')}`;
        const up = await rest(`/storage/v1/object/payment-proofs/${file}`, { method: 'POST', token, body: bytes, headers: { 'Content-Type': type, 'x-upsert': 'false' } });
        if (!up.ok) { log.warn('[Billing] upload:', up.status, up.data?.message); return { success: false, code: 'upload_failed', error: 'The screenshot could not be uploaded. Please try again.' }; }
        const made = await rest('/rest/v1/payment_claims', {
          method: 'POST', token,
          headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
          body: JSON.stringify({ method, email: state.email || null, order_kind: 'lifetime', image_path: file }),
        });
        if (!made.ok) { log.warn('[Billing] claim:', made.status, made.data?.message); return { success: false, code: 'server', error: 'The payment could not be recorded. Please try again.' }; }
        // Replacing: the earlier pending claim goes only now, with the new one stored. Taken away first, a
        // failed upload left the user with no claim at all while the page still showed the old one as waiting.
        if (existing && existing.status === 'pending' && arg.replace) {
          const gone = await rest(`/rest/v1/payment_claims?ref=eq.${encodeURIComponent(existing.ref)}`, { method: 'DELETE', token }).catch(() => null);
          if (!gone || !gone.ok) log.warn('[Billing] the earlier claim could not be removed:', gone ? gone.status : 'network');
        }
        return { success: true, claim: claimView(made.data?.[0]) };
      } catch (err) {
        log.warn('[Billing] submit:', err?.message || err);
        return { success: false, code: 'network', error: 'Could not reach Jarvis. Check your internet connection and try again.' };
      }
    },
  };
}

module.exports = { createBilling, pageConfig };
