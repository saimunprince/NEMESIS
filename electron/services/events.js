'use strict';
/**
 * Usage records for the owner, in the project's `events` table (today: one `agent_run` per finished
 * brain run: counts, tool names, status, duration; never what was said).
 *
 * Consent first: nothing is sent unless the user turned on "Share anonymous usage statistics"
 * (services/usage-sharing.js, off by default). `allowed()` is asked for every record, before
 * anything is built; while it says no the record is dropped, not kept for later.
 * They are sent quietly in the background; when the PC is offline they are dropped, never retried
 * in a loop and never shown to the user. Local-only mode refuses the request as well.
 */
const MAX_DATA_CHARS = 4000;

function createEvents({ getProject, getToken, appVersion, deviceId, allowed = () => false, log = console, fetchImpl = (...a) => fetch(...a) }) {
  let warned = false;
  return function record(kind, data) {
    let ok = false;
    try { ok = allowed() === true; } catch { ok = false; }
    if (!ok) return;
    const project = getProject();
    if (!project) return;
    let payload = null;
    try {
      const text = JSON.stringify(data ?? null);
      payload = text && text.length <= MAX_DATA_CHARS ? JSON.parse(text) : { truncated: true };
    } catch { payload = null; }
    (async () => {
      const token = await getToken().catch(() => null);
      const res = await fetchImpl(`${project.url}/rest/v1/events`, {
        method: 'POST',
        headers: { apikey: project.key, 'Content-Type': 'application/json', Prefer: 'return=minimal', ...(token ? { Authorization: `Bearer ${token}` } : null) },
        body: JSON.stringify({ kind: String(kind).slice(0, 40), data: payload, device_id: deviceId() || null, app_version: appVersion, platform: process.platform }),
      });
      if (!res.ok && !warned) { warned = true; log.warn('[Events] not recorded: HTTP', res.status); }
    })().catch(() => { /* offline: nothing to do */ });
  };
}

module.exports = { createEvents };
